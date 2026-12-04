using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Playwright;

namespace AgentCore.Core
{
    internal static class ImageUploadExecutor
    {
        internal sealed class SubmissionUnknownException : Exception
        {
            internal SubmissionUnknownException(Exception innerException)
                : base("Image submission outcome is unknown; do not retry automatically.",
                    innerException)
            {
            }
        }

        internal static async Task<string> PrepareLocalAgentPayloadAsync(
            ImageUploadTask task, CancellationToken cancellationToken)
        {
            if (task.Rules.Transport != "local-agent") {
                throw new InvalidOperationException("Local-agent transport is required.");
            }
            var message = await ImageUploadMessageTemplate.BuildAsync(
                task, cancellationToken);
            return message.GetRawText();
        }

        internal static async Task ExecuteCdpAsync(ImageUploadTask task,
            CancellationToken cancellationToken)
        {
            if (task.Rules.Transport != "cdp") {
                throw new InvalidOperationException("CDP transport is required.");
            }
            var rule = task.Rules.Site;
            string Field(string name) => ImageUploadRules.RequiredString(rule, name);
            string Optional(string name) => ImageUploadRules.OptionalString(rule, name);
            string uploadReady = Optional("upload_ready_expression");
            string submitted = Optional("submitted_expression");
            string sendGuard = Optional("send_guard_expression");
            var files = new List<FilePayload>();
            foreach (string source in task.Sources) {
                var image = await ImageUploadSource.ResolveAsync(source, cancellationToken);
                files.Add(new FilePayload {
                    Name = task.TaskId + "_" + files.Count + "_" + image.FileName,
                    MimeType = image.MimeType,
                    Buffer = image.Bytes
                });
            }

            PlaywrightService.EnsureDriverPath();
            using var playwright = await Playwright.CreateAsync();
            // Dispose the independent client; never close the attached browser.
            var browser = await playwright.Chromium.ConnectOverCDPAsync(
                Field("cdp_endpoint"),
                new BrowserTypeConnectOverCDPOptions { Timeout = 10000 });
            IPage? page = null;
            foreach (var context in browser.Contexts) {
                foreach (var candidate in context.Pages) {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (candidate.Url != task.Context.PageUrl) continue;
                    bool matches = await candidate.EvaluateAsync<bool>(
                        @"identity => window.agentId === identity.agentId &&
                          window.agent_page_instance_id === identity.page_instance_id &&
                          window.location.href === identity.page_url",
                        new {
                            agentId = task.Context.AgentId,
                            page_instance_id = task.Context.PageInstanceId,
                            page_url = task.Context.PageUrl
                        });
                    if (!matches) continue;
                    if (page != null) {
                        throw new InvalidOperationException("Ambiguous originating CDP page.");
                    }
                    page = candidate;
                }
            }
            if (page == null) {
                throw new InvalidOperationException("Originating CDP page unavailable.");
            }

            async Task Guard(bool requireSend = true)
            {
                cancellationToken.ThrowIfCancellationRequested();
                bool allowed = await page.EvaluateAsync<bool>(
                    @"identity => window.agentId === identity.agentId &&
                      window.agent_page_instance_id === identity.page_instance_id &&
                      window.location.href === identity.page_url &&
                      (!identity.require_send || (!!window.AgentImageUpload &&
                      typeof window.AgentImageUpload.canExecuteTask === 'function' &&
                      window.AgentImageUpload.canExecuteTask(identity.task_id) === true))",
                    new {
                        task_id = task.TaskId,
                        require_send = requireSend,
                        agentId = task.Context.AgentId,
                        page_instance_id = task.Context.PageInstanceId,
                        page_url = task.Context.PageUrl
                    });
                if (!allowed ||
                        (requireSend && sendGuard.Length > 0 &&
                          !await page.EvaluateAsync<bool>(sendGuard))) {
                    throw new InvalidOperationException("Image upload send guard rejected.");
                }
            }

            async Task WaitFor(string expression, bool requireSend = true)
            {
                var deadline = DateTimeOffset.UtcNow.AddSeconds(20);
                while (DateTimeOffset.UtcNow < deadline) {
                    await Guard(requireSend);
                    if (await page.EvaluateAsync<bool>(expression)) return;
                    await Task.Delay(200, cancellationToken);
                }
                throw new TimeoutException("Image upload confirmation timed out.");
            }

            bool hasAttachmentReader = rule.TryGetProperty(
                "attachment_state_reader", out var attachmentReader);
            string attachmentSnapshot = string.Empty;
            async Task<string> ReadAttachments()
            {
                if (!hasAttachmentReader) {
                    throw new InvalidOperationException(
                        "A reliable attachment state reader or upload predicate is required.");
                }
                var attachments = await ImageUploadAttachmentReader.ReadAsync(
                    page, Field("file_input_selector"), attachmentReader, cancellationToken);
                if (attachments.GetArrayLength() != files.Count) return string.Empty;
                var byName = new Dictionary<string, System.Text.Json.JsonElement>(
                    StringComparer.Ordinal);
                foreach (var attachment in attachments.EnumerateArray()) {
                    if (attachment.ValueKind != System.Text.Json.JsonValueKind.Object ||
                        !attachment.TryGetProperty("name", out var name) ||
                        name.ValueKind != System.Text.Json.JsonValueKind.String ||
                        string.IsNullOrEmpty(name.GetString()) ||
                        !byName.TryAdd(name.GetString()!, attachment)) return string.Empty;
                }
                var snapshot = new List<object>();
                foreach (var file in files) {
                    if (!byName.TryGetValue(file.Name, out var attachment) ||
                        !attachment.TryGetProperty("size", out var size) ||
                        size.ValueKind != System.Text.Json.JsonValueKind.Number ||
                        !size.TryGetInt64(out long length) || length != file.Buffer.LongLength ||
                        !attachment.TryGetProperty("loading", out var loading) ||
                        loading.ValueKind != System.Text.Json.JsonValueKind.False ||
                        !attachment.TryGetProperty("url", out var urlValue) ||
                        urlValue.ValueKind != System.Text.Json.JsonValueKind.String ||
                        !Uri.TryCreate(urlValue.GetString(), UriKind.Absolute, out var url) ||
                        (url.Scheme != Uri.UriSchemeHttp && url.Scheme != Uri.UriSchemeHttps) ||
                        string.IsNullOrEmpty(url.Host) ||
                        url.AbsolutePath.Trim('/') == "undefined" ||
                        url.AbsolutePath.Trim('/') == "null") return string.Empty;
                    snapshot.Add(new { name = file.Name, size = length, url = url.AbsoluteUri });
                }
                return System.Text.Json.JsonSerializer.Serialize(snapshot);
            }

            async Task ConfirmAttachments(bool wait)
            {
                if (uploadReady.Length > 0) {
                    if (wait) await WaitFor(uploadReady);
                    else if (!await page.EvaluateAsync<bool>(uploadReady)) {
                        throw new InvalidOperationException("Image attachments no longer ready.");
                    }
                    if (!hasAttachmentReader) return;
                }
                var deadline = DateTimeOffset.UtcNow.AddSeconds(wait ? 20 : 0);
                do {
                    await Guard();
                    string snapshot = await ReadAttachments();
                    if (snapshot.Length > 0) {
                        if (attachmentSnapshot.Length > 0 &&
                            attachmentSnapshot != snapshot) {
                            throw new InvalidOperationException("Image attachment batch changed.");
                        }
                        attachmentSnapshot = snapshot;
                        return;
                    }
                    if (!wait) break;
                    await Task.Delay(200, cancellationToken);
                } while (DateTimeOffset.UtcNow < deadline);
                throw new InvalidOperationException(
                    "Image attachment readiness unavailable; no text-only fallback.");
            }

            await Guard();
            var input = page.Locator(Field("file_input_selector"));
            var text = page.Locator(Field("text_input_selector"));
            var submit = page.Locator(Field("submit_selector"));
            if (await input.CountAsync() != 1 ||
                await text.CountAsync() != 1 ||
                await submit.CountAsync() != 1) {
                throw new InvalidOperationException("Image upload selectors must be unique.");
            }
            string existingText = await text.EvaluateAsync<string>(
                "element => ('value' in element ? element.value : element.textContent) || ''");
            if (!string.IsNullOrWhiteSpace(existingText)) {
                throw new InvalidOperationException("Existing user text must not be overwritten.");
            }
            if (hasAttachmentReader) {
                var existingAttachments = await ImageUploadAttachmentReader.ReadAsync(
                    page, Field("file_input_selector"), attachmentReader, cancellationToken);
                bool inputEmpty = await input.EvaluateAsync<bool>(
                    "element => !(element.files && element.files.length)");
                if (!inputEmpty || existingAttachments.GetArrayLength() != 0) {
                    throw new InvalidOperationException(
                        "Existing user attachments must not be overwritten.");
                }
            }
            else if (uploadReady.Length == 0) {
                throw new InvalidOperationException(
                    "A reliable attachment state reader or upload predicate is required.");
            }
            if ((uploadReady.Length > 0 &&
                      await page.EvaluateAsync<bool>(uploadReady)) ||
                    (submitted.Length > 0 &&
                      await page.EvaluateAsync<bool>(submitted))) {
                throw new InvalidOperationException("Stale attachment or submission confirmation.");
            }

            await Guard();
            await input.SetInputFilesAsync(files,
                new LocatorSetInputFilesOptions { Timeout = 10000 });
            await ConfirmAttachments(true);
            await Guard();
            // Use a task-marked event without pausing real user input monitoring.
            await text.EvaluateAsync<bool>(
              @"(element, args) => {
                const api = window.AgentImageUpload;
                if (!api || typeof api.canExecuteTask !== 'function' ||
                  typeof api.prepareTaskInput !== 'function' ||
                  typeof api.dispatchTaskInputEvent !== 'function' ||
                  api.canExecuteTask(args.task_id) !== true ||
                  !element.isConnected || element.ownerDocument !== document) {
                  throw new Error('Task text write guard rejected');
                }
                const existing = ('value' in element ?
                  element.value : element.textContent) || '';
                if (existing.trim().length !== 0) {
                  throw new Error('Existing user text must not be overwritten');
                }
                api.prepareTaskInput(args.task_id, element, args.text);
                if ('value' in element) {
                  element.value = args.text;
                } else if (element.isContentEditable) {
                  element.textContent = args.text;
                } else {
                  throw new Error('Task text input mode does not match element');
                }
                api.dispatchTaskInputEvent(args.task_id, element);
                return true;
              }",
              new {
                task_id = task.TaskId, text = task.Text
              });
            await Guard();
            await ConfirmAttachments(false);
            bool ownsText = await text.EvaluateAsync<bool>(
                @"(element, taskId) => !!window.AgentImageUpload &&
                  window.AgentImageUpload.ownsTaskInput(taskId, element) === true",
                task.TaskId);
            if (!ownsText) {
                throw new InvalidOperationException("Task text ownership lost before submission.");
            }
            await Guard();
            // No automatic retry: a failed click acknowledgement can hide a real send.
            try {
                await submit.ClickAsync(new LocatorClickOptions { Timeout = 10000 });
                if (submitted.Length > 0) {
                  await WaitFor(submitted, false);
                }
                // Without a submission predicate, only pre-submit attachment readiness is confirmed.
            }
            catch (Exception ex) {
                // Once submission is attempted, an exception does not prove failure.
                throw new SubmissionUnknownException(ex);
            }
        }
    }
}
