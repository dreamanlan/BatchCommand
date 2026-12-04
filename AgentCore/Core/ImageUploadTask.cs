using System;
using System.Collections.Generic;
using System.Text.Json;

namespace AgentCore.Core
{
    internal enum ImageUploadTaskState
    {
        Created,
        Dispatched,
        Accepted,
        Running,
        Succeeded,
        Failed,
        Indeterminate
    }

    internal sealed class ImageUploadTask
    {
        private readonly object _gate = new object();
        private ImageUploadTaskState _state = ImageUploadTaskState.Created;
        private bool _executionClaimed;
        private string _error = "";
        private DateTimeOffset _updatedAt = DateTimeOffset.UtcNow;

        internal ImageUploadTask(DslContext context, JsonElement configuration,
            string text, string[] sources)
        {
            if (context == null ||
                string.IsNullOrWhiteSpace(context.AgentId) ||
                string.IsNullOrWhiteSpace(context.PageInstanceId) ||
                string.IsNullOrWhiteSpace(context.PageUrl)) {
                throw new ArgumentException("Complete originating page identity is required.");
            }
            if (configuration.ValueKind != JsonValueKind.Object) {
                throw new ArgumentException("Configuration must be a JSON object.");
            }
            if (sources == null || sources.Length == 0) {
                throw new ArgumentException("At least one image source is required.");
            }
            foreach (string source in sources) {
                if (string.IsNullOrWhiteSpace(source)) {
                    throw new ArgumentException("Image sources must not be empty.");
                }
            }
            Rules = ImageUploadRules.Parse(configuration, context.PageUrl);
            TaskId = Guid.NewGuid().ToString("N");
            Context = context;
            Configuration = configuration.Clone();
            Text = text ?? "";
            Sources = Array.AsReadOnly((string[])sources.Clone());
        }

        internal string TaskId { get; }
        internal DslContext Context { get; }
        internal JsonElement Configuration { get; }
        internal ImageUploadRules Rules { get; }
        internal string Text { get; }
        internal IReadOnlyList<string> Sources { get; }

        internal bool MatchesOrigin(DslContext? context)
        {
            return context != null &&
                string.Equals(Context.AgentId, context.AgentId, StringComparison.Ordinal) &&
                string.Equals(Context.PageInstanceId, context.PageInstanceId, StringComparison.Ordinal) &&
                string.Equals(Context.PageUrl, context.PageUrl, StringComparison.Ordinal);
        }

        private ImageUploadTaskState _stateBeforeIndeterminate = ImageUploadTaskState.Created;
        private bool _executionStarted;
        private JsonElement? _localExecution;

        internal bool TrySetLocalPayload(JsonElement message)
        {
            lock (_gate) {
                if (Rules.Transport != "local-agent" || !_executionStarted ||
                    _state != ImageUploadTaskState.Running ||
                    _localExecution.HasValue ||
                    message.ValueKind != JsonValueKind.Object) {
                    return false;
                }
                _localExecution = JsonSerializer.SerializeToElement(new {
                    command = ImageUploadRules.RequiredString(Rules.Site, "command"),
                    message = message.Clone()
                });
                _updatedAt = DateTimeOffset.UtcNow;
                return true;
            }
        }

        internal bool TryClaimExecution()
        {
            lock (_gate) {
                if (_executionClaimed) {
                    return false;
                }
                if (!TryTransition(ImageUploadTaskState.Accepted, ImageUploadTaskState.Running)) {
                    return false;
                }
                _executionClaimed = true;
                return true;
            }
        }

        internal bool TryStartExecution()
        {
            lock (_gate) {
                if (!_executionClaimed || _executionStarted ||
                    _state != ImageUploadTaskState.Running) {
                    return false;
                }
                _executionStarted = true;
                return true;
            }
        }

        internal bool TryTransition(ImageUploadTaskState expected,
            ImageUploadTaskState next, string error = "")
        {
            lock (_gate) {
                if (_state != expected || !IsAllowed(expected, next)) {
                    return false;
                }
                if (next == ImageUploadTaskState.Indeterminate) {
                    _stateBeforeIndeterminate = _state;
                }
                _state = next;
                _error = error ?? "";
                _updatedAt = DateTimeOffset.UtcNow;
                return true;
            }
        }

        private bool IsAllowed(ImageUploadTaskState current, ImageUploadTaskState next)
        {
            if (current == ImageUploadTaskState.Indeterminate) {
                return next != ImageUploadTaskState.Indeterminate &&
                    IsAllowed(_stateBeforeIndeterminate, next);
            }
            if (current == ImageUploadTaskState.Succeeded ||
                current == ImageUploadTaskState.Failed) {
                return false;
            }
            if (next == ImageUploadTaskState.Indeterminate) {
                return current == ImageUploadTaskState.Dispatched ||
                    current == ImageUploadTaskState.Accepted ||
                    current == ImageUploadTaskState.Running;
            }
            if (next == ImageUploadTaskState.Failed) {
                return true;
            }
            return (current == ImageUploadTaskState.Created && next == ImageUploadTaskState.Dispatched) ||
                (current == ImageUploadTaskState.Dispatched && next == ImageUploadTaskState.Accepted) ||
                (current == ImageUploadTaskState.Accepted && next == ImageUploadTaskState.Running) ||
                (current == ImageUploadTaskState.Running && next == ImageUploadTaskState.Succeeded);
        }

        internal bool TryReportPageState(ImageUploadTaskState next, string error)
        {
            if (next != ImageUploadTaskState.Accepted &&
                next != ImageUploadTaskState.Running &&
                next != ImageUploadTaskState.Succeeded &&
                next != ImageUploadTaskState.Failed &&
                next != ImageUploadTaskState.Indeterminate) {
                return false;
            }
            lock (_gate) {
                if (_state == next) {
                    return true;
                }
                return TryTransition(_state, next, error);
            }
        }

        internal string GetStatusJson()
        {
            lock (_gate) {
                return JsonSerializer.Serialize(new {
                    task_id = TaskId,
                    status = _state.ToString().ToLowerInvariant(),
                    error = _error,
                    updated_at = _updatedAt,
                    local_execution = _state == ImageUploadTaskState.Running
                        ? _localExecution : null
                });
            }
        }
    }
}
