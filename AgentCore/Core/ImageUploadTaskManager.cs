using System;
using System.Collections.Generic;

namespace AgentCore.Core
{
    internal static class ImageUploadTaskManager
    {
        private const int MaxRetainedTasks = 128;
        private static readonly object Gate = new object();
        private static readonly Dictionary<string, ImageUploadTask> Tasks =
            new Dictionary<string, ImageUploadTask>(StringComparer.Ordinal);

        internal static ImageUploadTask? Create(DslContext? context,
            string text, string[] sources)
        {
            if (!ImageUploadConfiguration.TryCapture(context, out var configuration)) {
                return null;
            }
            try {
                var task = new ImageUploadTask(context!, configuration, text, sources);
                lock (Gate) {
                    if (Tasks.Count >= MaxRetainedTasks) {
                        MetaDslExecutor.AppendApiErrorInfoLine(
                            "Image upload task capacity reached; no task was dispatched.");
                        return null;
                    }
                    Tasks.Add(task.TaskId, task);
                }
                return task;
            }
            catch (Exception ex) {
                MetaDslExecutor.AppendApiErrorInfoLine(
                    "Image upload task creation failed: " + ex.Message);
                return null;
            }
        }

        internal static string CreateAndDispatch(DslContext? context,
            string text, string[] sources)
        {
            var task = Create(context, text, sources);
            if (task == null) {
                return "";
            }
            string payload;
            try {
                payload = System.Text.Json.JsonSerializer.Serialize(new {
                    task_id = task.TaskId,
                    agentId = task.Context.AgentId,
                    page_instance_id = task.Context.PageInstanceId,
                    page_url = task.Context.PageUrl
                });
            }
            catch (Exception ex) {
                task.TryTransition(ImageUploadTaskState.Created,
                    ImageUploadTaskState.Failed, ex.Message);
                MetaDslExecutor.AppendApiErrorInfoLine(
                    "Image upload task serialization failed: " + ex.Message);
                return task.GetStatusJson();
            }
            // Record dispatch before sending so a fast page report cannot race it.
            if (!task.TryTransition(ImageUploadTaskState.Created,
                ImageUploadTaskState.Dispatched)) {
                MetaDslExecutor.AppendApiErrorInfoLine(
                    "Image upload task dispatch transition rejected.");
                return task.GetStatusJson();
            }
            if (!AgentPush.SendCommandToPageContext(task.Context,
                "ai_image_upload_task", payload)) {
                // A send error does not prove that the page received nothing.
                task.TryTransition(ImageUploadTaskState.Dispatched,
                    ImageUploadTaskState.Indeterminate,
                    "Dispatch failed; delivery is unknown. Do not retry automatically.");
            }
            return task.GetStatusJson();
        }

        internal static bool TryGetForOrigin(DslContext? context,
            string taskId, out ImageUploadTask? task)
        {
            task = null;
            if (string.IsNullOrWhiteSpace(taskId)) {
                MetaDslExecutor.AppendApiErrorInfoLine("Image upload task_id is required.");
                return false;
            }
            lock (Gate) {
                if (!Tasks.TryGetValue(taskId, out var found) ||
                    !found.MatchesOrigin(context)) {
                    MetaDslExecutor.AppendApiErrorInfoLine(
                        "Image upload task is unavailable for the originating page.");
                    return false;
                }
                task = found;
                return true;
            }
        }

        internal static bool TryClaimForOrigin(DslContext? context,
            string taskId, out ImageUploadTask? task)
        {
            if (!TryGetForOrigin(context, taskId, out task)) {
                return false;
            }
            if (!task!.TryClaimExecution()) {
                task = null;
                MetaDslExecutor.AppendApiErrorInfoLine(
                    "Image upload execution claim rejected; do not retry automatically.");
                return false;
            }
            return true;
        }

        internal static bool TryStartForOrigin(DslContext? context,
            string taskId, out ImageUploadTask? task)
        {
            if (!TryGetForOrigin(context, taskId, out task)) {
                return false;
            }
            if (task!.Rules.Transport != "cdp" &&
                task.Rules.Transport != "local-agent") {
                MetaDslExecutor.AppendApiErrorInfoLine(
                    "Unsupported image upload transport.");
                return false;
            }
            if (!task.TryStartExecution()) {
                MetaDslExecutor.AppendApiErrorInfoLine(
                    "Image upload execution start rejected; do not retry automatically.");
                return false;
            }
            var executionTask = task;
            try {
                _ = System.Threading.Tasks.Task.Run(() =>
                    executionTask.Rules.Transport == "cdp"
                        ? ExecuteClaimedCdpAsync(executionTask,
                            System.Threading.CancellationToken.None)
                        : PrepareClaimedLocalAsync(executionTask));
                return true;
            }
            catch (Exception ex) {
                executionTask.TryTransition(ImageUploadTaskState.Running,
                    ImageUploadTaskState.Failed, ex.Message);
                MetaDslExecutor.AppendApiErrorInfoLine(
                    "Image upload execution scheduling failed: " + ex.Message);
                return false;
            }
        }

        private static async System.Threading.Tasks.Task PrepareClaimedLocalAsync(
            ImageUploadTask task)
        {
            try {
                var message = await ImageUploadMessageTemplate.BuildAsync(
                    task, System.Threading.CancellationToken.None);
                if (!task.TrySetLocalPayload(message)) {
                    task.TryTransition(ImageUploadTaskState.Running,
                        ImageUploadTaskState.Failed,
                        "Local image upload payload publication rejected.");
                }
            }
            catch (Exception ex) {
                task.TryTransition(ImageUploadTaskState.Running,
                    ImageUploadTaskState.Failed, ex.Message);
            }
        }

        private static async System.Threading.Tasks.Task ExecuteClaimedCdpAsync(
            ImageUploadTask task, System.Threading.CancellationToken cancellationToken)
        {
            try {
                await ImageUploadExecutor.ExecuteCdpAsync(task, cancellationToken);
                task.TryTransition(ImageUploadTaskState.Running,
                    ImageUploadTaskState.Succeeded);
            }
            catch (ImageUploadExecutor.SubmissionUnknownException ex) {
                task.TryTransition(ImageUploadTaskState.Running,
                    ImageUploadTaskState.Indeterminate, ex.Message);
            }
            catch (Exception ex) {
                task.TryTransition(ImageUploadTaskState.Running,
                    ImageUploadTaskState.Failed, ex.Message);
            }
        }

        internal static string ReportPageState(DslContext? context,
            string taskId, string status, string error)
        {
            if (!TryGetForOrigin(context, taskId, out var task)) {
                return "";
            }
            ImageUploadTaskState next;
            switch (status) {
                case "accepted": next = ImageUploadTaskState.Accepted; break;
                case "running": next = ImageUploadTaskState.Running; break;
                case "succeeded": next = ImageUploadTaskState.Succeeded; break;
                case "indeterminate": next = ImageUploadTaskState.Indeterminate; break;
                case "failed": next = ImageUploadTaskState.Failed; break;
                default:
                    MetaDslExecutor.AppendApiErrorInfoLine("Unsupported image upload page status.");
                    return "";
            }
            if (!task!.TryReportPageState(next, error)) {
                MetaDslExecutor.AppendApiErrorInfoLine("Image upload page status transition rejected.");
                return "";
            }
            return task.GetStatusJson();
        }

        internal static string GetStatus(DslContext? context, string taskId)
        {
            return TryGetForOrigin(context, taskId, out var task)
                ? task!.GetStatusJson() : "";
        }
    }
}
