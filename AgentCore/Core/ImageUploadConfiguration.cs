using System;
using System.Collections.Concurrent;
using System.IO;
using System.Text.Json;

namespace AgentCore.Core
{
    internal static class ImageUploadConfiguration
    {
        private static readonly ConcurrentDictionary<string, JsonElement> Configurations =
            new ConcurrentDictionary<string, JsonElement>(StringComparer.Ordinal);

        internal static bool Set(DslContext? context, string json, bool onlyIfMissing = false)
        {
            if (!HasIdentity(context)) {
                MetaDslExecutor.AppendApiErrorInfoLine("Image upload configuration requires a complete originating page identity.");
                return false;
            }

            try {
                using var document = JsonDocument.Parse(json);
                if (document.RootElement.ValueKind != JsonValueKind.Object) {
                    MetaDslExecutor.AppendApiErrorInfoLine("Image upload configuration must be a JSON object.");
                    return false;
                }
                if (onlyIfMissing) {
                    Configurations.TryAdd(context!.AgentId, document.RootElement.Clone());
                }
                else {
                    Configurations[context!.AgentId] = document.RootElement.Clone();
                }
                return true;
            }
            catch (Exception ex) {
                MetaDslExecutor.AppendApiErrorInfoLine("Image upload configuration failed: " + ex.Message);
                return false;
            }
        }

        internal static bool SetFile(DslContext? context, string path, bool onlyIfMissing = false)
        {
            if (!HasIdentity(context)) {
                MetaDslExecutor.AppendApiErrorInfoLine("Image upload configuration requires a complete originating page identity.");
                return false;
            }
            if (onlyIfMissing && Configurations.ContainsKey(context!.AgentId)) {
                return true;
            }
            try {
                if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path)) {
                    MetaDslExecutor.AppendApiErrorInfoLine("Image upload configuration file requires an absolute path.");
                    return false;
                }
                return Set(context, File.ReadAllText(path), onlyIfMissing);
            }
            catch (Exception ex) {
                MetaDslExecutor.AppendApiErrorInfoLine("Image upload configuration file failed: " + ex.Message);
                return false;
            }
        }

        internal static bool TryCapture(DslContext? context, out JsonElement snapshot)
        {
            snapshot = default;
            if (!HasIdentity(context)) {
                MetaDslExecutor.AppendApiErrorInfoLine("Image upload requires a complete originating page identity.");
                return false;
            }
            if (!Configurations.TryGetValue(context!.AgentId, out var configuration)) {
                MetaDslExecutor.AppendApiErrorInfoLine("Image upload configuration is missing for the originating agent.");
                return false;
            }
            snapshot = configuration.Clone();
            return true;
        }

        private static bool HasIdentity(DslContext? context)
        {
            return context != null &&
                !string.IsNullOrWhiteSpace(context.AgentId) &&
                !string.IsNullOrWhiteSpace(context.PageInstanceId) &&
                !string.IsNullOrWhiteSpace(context.PageUrl);
        }
    }
}
