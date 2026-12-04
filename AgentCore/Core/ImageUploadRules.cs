using System;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AgentCore.Core
{
    internal sealed class ImageUploadRules
    {
        private ImageUploadRules(JsonElement site)
        {
            Site = site.Clone();
            Transport = RequiredString(site, "transport");
            if (Transport == "cdp") {
                string endpoint = RequiredString(site, "cdp_endpoint");
                if (!Uri.TryCreate(endpoint, UriKind.Absolute, out var uri) ||
                    (uri.Scheme != "http" && uri.Scheme != "https" &&
                     uri.Scheme != "ws" && uri.Scheme != "wss")) {
                    throw new ArgumentException("Invalid cdp_endpoint.");
                }
                RequiredString(site, "file_input_selector");
                RequiredString(site, "text_input_selector");
                RequiredString(site, "submit_selector");
                OptionalString(site, "upload_ready_expression");
                OptionalString(site, "submitted_expression");
                OptionalString(site, "send_guard_expression");
                OptionalString(site, "attachment_container_selector");
                OptionalString(site, "attachment_item_selector");
                OptionalString(site, "attachment_image_selector");
                OptionalString(site, "attachment_loading_selector");
                if (site.TryGetProperty("attachment_state_reader", out var reader)) {
                    if (reader.ValueKind != JsonValueKind.Object) {
                        throw new ArgumentException("attachment_state_reader must be an object.");
                    }
                    RequiredString(reader, "event");
                    RequiredString(reader, "scope_description");
                    RequiredString(reader, "reference_name");
                    RequiredString(reader, "marker_function");
                    RequiredString(reader, "snapshot_function");
                }
            }
            else if (Transport == "local-agent") {
                RequiredString(site, "command");
                if (!site.TryGetProperty("message_template", out var template) ||
                    template.ValueKind != JsonValueKind.Object) {
                    throw new ArgumentException("message_template must be a JSON object.");
                }
                if (!template.TryGetProperty("text", out var text) ||
                    text.ValueKind != JsonValueKind.String ||
                    text.GetString() != "{{text}}" ||
                    !template.TryGetProperty("images", out var images) ||
                    images.ValueKind != JsonValueKind.String ||
                    images.GetString() != "{{images}}") {
                    throw new ArgumentException(
                        "message_template requires top-level text={{text}} and images={{images}}.");
                }
            }
            else {
                throw new ArgumentException("Unsupported image upload transport.");
            }
        }

        internal JsonElement Site { get; }
        internal string Transport { get; }

        internal static ImageUploadRules Parse(JsonElement configuration, string pageUrl)
        {
            if (string.IsNullOrWhiteSpace(pageUrl)) {
                throw new ArgumentException("Originating page URL is required.");
            }
            if (configuration.ValueKind != JsonValueKind.Object ||
                !configuration.TryGetProperty("sites", out var sites) ||
                sites.ValueKind != JsonValueKind.Array) {
                throw new ArgumentException("Image upload configuration requires a sites array.");
            }
            JsonElement selected = default;
            int matches = 0;
            foreach (var site in sites.EnumerateArray()) {
                if (site.ValueKind != JsonValueKind.Object) {
                    throw new ArgumentException("Each site rule must be a JSON object.");
                }
                string pattern = RequiredString(site, "page_url_pattern");
                if (Regex.IsMatch(pageUrl, pattern, RegexOptions.CultureInvariant,
                    TimeSpan.FromMilliseconds(250))) {
                    selected = site;
                    ++matches;
                }
            }
            if (matches != 1) {
                throw new ArgumentException(
                    "Originating page must match exactly one image upload site rule.");
            }
            return new ImageUploadRules(selected);
        }

        internal static string OptionalString(JsonElement value, string name)
        {
            if (!value.TryGetProperty(name, out var property)) {
                return string.Empty;
            }
            if (property.ValueKind != JsonValueKind.String) {
                throw new ArgumentException("Invalid image upload field: " + name);
            }
            return property.GetString()?.Trim() ?? string.Empty;
        }

        internal static string RequiredString(JsonElement value, string name)
        {
            if (!value.TryGetProperty(name, out var property) ||
                property.ValueKind != JsonValueKind.String ||
                string.IsNullOrWhiteSpace(property.GetString())) {
                throw new ArgumentException("Missing or invalid image upload field: " + name);
            }
            return property.GetString()!;
        }
    }
}
