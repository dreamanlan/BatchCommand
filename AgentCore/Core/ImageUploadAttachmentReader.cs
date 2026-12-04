using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Playwright;

namespace AgentCore.Core
{
    internal static class ImageUploadAttachmentReader
    {
        internal static async Task<JsonElement> ReadAsync(IPage page, string selector,
            JsonElement rule, CancellationToken cancellationToken)
        {
            string Field(string name) => ImageUploadRules.RequiredString(rule, name);
            string group = "image_upload_" + Guid.NewGuid().ToString("N");
            cancellationToken.ThrowIfCancellationRequested();
            var session = await page.Context.NewCDPSessionAsync(page);
            async Task<JsonElement> Send(string method, Dictionary<string, object> args)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var result = await session.SendAsync(method, args);
                cancellationToken.ThrowIfCancellationRequested();
                if (!result.HasValue ||
                    result.Value.TryGetProperty("exceptionDetails", out _)) {
                    throw new InvalidOperationException("Attachment state CDP read failed.");
                }
                return result.Value;
            }
            Task<JsonElement> Properties(string id) =>
                Send("Runtime.getProperties", new Dictionary<string, object> {
                    ["objectId"] = id, ["ownProperties"] = true
                });
            try {
                string args = JsonSerializer.Serialize(new {
                    selector, event_name = Field("event")
                });
                var evaluated = await Send("Runtime.evaluate", new Dictionary<string, object> {
                    ["expression"] = @"(() => {
                        const args = " + args + @";
                        const inputs = document.querySelectorAll(args.selector);
                        if (inputs.length !== 1) throw new Error('File input is not unique');
                        const listeners = getEventListeners(inputs[0])[args.event_name] || [];
                        if (listeners.length !== 1) throw new Error('File listener is not unique');
                        return listeners[0].listener.value || listeners[0].listener;
                    })()",
                    ["includeCommandLineAPI"] = true,
                    ["objectGroup"] = group
                });
                var handler = evaluated.GetProperty("result");
                if (handler.GetProperty("type").GetString() != "function") {
                    throw new InvalidOperationException("Attachment listener is not a function.");
                }
                var details = await Properties(handler.GetProperty("objectId").GetString()!);
                string? scopesId = null;
                foreach (var property in details.GetProperty("internalProperties").EnumerateArray()) {
                    if (property.GetProperty("name").GetString() == "[[Scopes]]") {
                        scopesId = property.GetProperty("value").GetProperty("objectId").GetString();
                    }
                }
                if (scopesId == null) {
                    throw new InvalidOperationException("Attachment listener scopes unavailable.");
                }
                var scopes = await Properties(scopesId);
                var candidates = new List<string>();
                foreach (var scope in scopes.GetProperty("result").EnumerateArray()) {
                    if (!int.TryParse(scope.GetProperty("name").GetString(), out _) ||
                        !scope.TryGetProperty("value", out var value) ||
                        !value.TryGetProperty("description", out var description) ||
                        description.GetString() != Field("scope_description")) continue;
                    var entries = await Properties(value.GetProperty("objectId").GetString()!);
                    string? referenceId = null;
                    bool markerFound = false;
                    foreach (var entry in entries.GetProperty("result").EnumerateArray()) {
                        if (!entry.TryGetProperty("value", out var entryValue)) continue;
                        string? name = entry.GetProperty("name").GetString();
                        if (name == Field("reference_name") &&
                            entryValue.TryGetProperty("objectId", out var reference)) {
                            referenceId = reference.GetString();
                        }
                        if (name == Field("marker_function") &&
                            entryValue.GetProperty("type").GetString() == "function") {
                            markerFound = true;
                        }
                    }
                    if (markerFound && referenceId != null) candidates.Add(referenceId);
                }
                if (candidates.Count != 1) {
                    throw new InvalidOperationException("Attachment reference is not unique.");
                }
                var snapshot = await Send("Runtime.callFunctionOn", new Dictionary<string, object> {
                    ["objectId"] = candidates[0],
                    ["functionDeclaration"] = Field("snapshot_function"),
                    ["returnByValue"] = true,
                    ["objectGroup"] = group
                });
                if (!snapshot.GetProperty("result").TryGetProperty("value", out var files) ||
                    files.ValueKind != JsonValueKind.Array) {
                    throw new InvalidOperationException("Attachment snapshot must be an array.");
                }
                return files.Clone();
            }
            finally {
                try {
                    await session.SendAsync("Runtime.releaseObjectGroup", new Dictionary<string, object> {
                        ["objectGroup"] = group
                    });
                }
                finally {
                    await session.DetachAsync();
                }
            }
        }
    }
}
