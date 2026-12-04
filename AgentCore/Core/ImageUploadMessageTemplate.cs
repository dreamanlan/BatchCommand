using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace AgentCore.Core
{
    internal static class ImageUploadMessageTemplate
    {
        internal static async Task<JsonElement> BuildAsync(ImageUploadTask task,
            CancellationToken cancellationToken)
        {
            if (task.Rules.Transport != "local-agent") {
                throw new ArgumentException("Local-agent transport is required.");
            }
            var images = new List<ImageUploadSource>(task.Sources.Count);
            foreach (string source in task.Sources) {
                cancellationToken.ThrowIfCancellationRequested();
                images.Add(await ImageUploadSource.ResolveAsync(
                    source, cancellationToken));
            }
            cancellationToken.ThrowIfCancellationRequested();
            return Build(task, images);
        }

        internal static JsonElement Build(ImageUploadTask task,
            IReadOnlyList<ImageUploadSource> images)
        {
            if (task.Rules.Transport != "local-agent" ||
                string.IsNullOrWhiteSpace(task.Text) || images.Count == 0 ||
                images.Count != task.Sources.Count) {
                throw new ArgumentException("Invalid local image upload message inputs.");
            }
            var template = task.Rules.Site.GetProperty("message_template");
            int textCount = 0;
            int imagesCount = 0;
            using var stream = new MemoryStream();
            using (var writer = new Utf8JsonWriter(stream)) {
                Expand(writer, template, task, images, ref textCount, ref imagesCount);
                writer.Flush();
            }
            if (textCount != 1 || imagesCount != 1) {
                throw new ArgumentException(
                    "message_template requires exactly one {{text}} and one {{images}} value.");
            }
            using var document = JsonDocument.Parse(stream.ToArray());
            return document.RootElement.Clone();
        }

        private static void Expand(Utf8JsonWriter writer, JsonElement value,
            ImageUploadTask task, IReadOnlyList<ImageUploadSource> images,
            ref int textCount, ref int imagesCount)
        {
            if (value.ValueKind == JsonValueKind.Object) {
                writer.WriteStartObject();
                foreach (var property in value.EnumerateObject()) {
                    writer.WritePropertyName(property.Name);
                    Expand(writer, property.Value, task, images,
                        ref textCount, ref imagesCount);
                }
                writer.WriteEndObject();
            }
            else if (value.ValueKind == JsonValueKind.Array) {
                writer.WriteStartArray();
                foreach (var item in value.EnumerateArray()) {
                    Expand(writer, item, task, images, ref textCount, ref imagesCount);
                }
                writer.WriteEndArray();
            }
            else if (value.ValueKind == JsonValueKind.String) {
                switch (value.GetString()) {
                    case "{{text}}":
                        ++textCount;
                        writer.WriteStringValue(task.Text);
                        break;
                    case "{{images}}":
                        ++imagesCount;
                        writer.WriteStartArray();
                        foreach (var image in images) {
                            writer.WriteStringValue(image.ToDataUri());
                        }
                        writer.WriteEndArray();
                        break;
                    case "{{task_id}}":
                        writer.WriteStringValue(task.TaskId);
                        break;
                    default:
                        value.WriteTo(writer);
                        break;
                }
            }
            else {
                value.WriteTo(writer);
            }
        }
    }
}
