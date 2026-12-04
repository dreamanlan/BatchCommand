using System;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace AgentCore.Core
{
    internal sealed class ImageUploadSource
    {
        private const int MaxBytes = 20 * 1024 * 1024;
        private static readonly HttpClient Client = new HttpClient {
            Timeout = TimeSpan.FromSeconds(30)
        };

        private ImageUploadSource(byte[] bytes, string mimeType, string extension)
        {
            Bytes = bytes;
            MimeType = mimeType;
            FileName = "image" + extension;
        }

        internal byte[] Bytes { get; }
        internal string MimeType { get; }
        internal string FileName { get; }
        internal string ToDataUri()
        {
            return "data:" + MimeType + ";base64," + Convert.ToBase64String(Bytes);
        }

        internal static async Task<ImageUploadSource> ResolveAsync(
            string source, CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(source)) {
                throw new ArgumentException("Image source is required.");
            }
            byte[] bytes;
            string? declaredMime = null;
            if (source.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) {
                int comma = source.IndexOf(',');
                if (comma < 0 || comma > 128 ||
                    source.Length - comma - 1 > ((MaxBytes + 2) / 3) * 4) {
                    throw new InvalidDataException("Invalid or oversized image data URI.");
                }
                string header = source.Substring(5, comma - 5);
                if (!header.EndsWith(";base64", StringComparison.OrdinalIgnoreCase)) {
                    throw new InvalidDataException("Only base64 image data URIs are supported.");
                }
                declaredMime = header.Substring(0, header.Length - 7).ToLowerInvariant();
                bytes = Convert.FromBase64String(source.Substring(comma + 1));
            }
            else if (Path.IsPathFullyQualified(source)) {
                using var stream = new FileStream(source, FileMode.Open, FileAccess.Read,
                    FileShare.Read, 81920, FileOptions.Asynchronous);
                bytes = await ReadBoundedAsync(stream, cancellationToken);
            }
            else if (Uri.TryCreate(source, UriKind.Absolute, out var uri) &&
                (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)) {
                using var response = await Client.GetAsync(uri,
                    HttpCompletionOption.ResponseHeadersRead, cancellationToken);
                response.EnsureSuccessStatusCode();
                if (response.Content.Headers.ContentLength > MaxBytes) {
                    throw new InvalidDataException("Remote image exceeds the size limit.");
                }
                using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                timeout.CancelAfter(TimeSpan.FromSeconds(30));
                bytes = await ReadBoundedAsync(stream, timeout.Token);
            }
            else {
                throw new ArgumentException("Use an absolute file path, data URI, or HTTP(S) URL.");
            }
            cancellationToken.ThrowIfCancellationRequested();
            if (bytes.Length == 0 || bytes.Length > MaxBytes) {
                throw new InvalidDataException("Image is empty or exceeds the size limit.");
            }
            var type = DetectType(bytes);
            if (declaredMime != null && declaredMime != type.mime) {
                throw new InvalidDataException("Image data URI MIME type does not match its signature.");
            }
            return new ImageUploadSource(bytes, type.mime, type.extension);
        }

        private static async Task<byte[]> ReadBoundedAsync(
            Stream stream, CancellationToken cancellationToken)
        {
            using var output = new MemoryStream();
            var buffer = new byte[81920];
            int count;
            while ((count = await stream.ReadAsync(buffer.AsMemory(), cancellationToken)) > 0) {
                if (output.Length + count > MaxBytes) {
                    throw new InvalidDataException("Image exceeds the size limit.");
                }
                await output.WriteAsync(buffer.AsMemory(0, count), cancellationToken);
            }
            return output.ToArray();
        }

        private static (string mime, string extension) DetectType(byte[] b)
        {
            var s = b.AsSpan();
            if (s.StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 })) {
                return ("image/png", ".png");
            }
            if (s.StartsWith(new byte[] { 255, 216, 255 })) {
                return ("image/jpeg", ".jpg");
            }
            if (s.StartsWith("GIF87a"u8) || s.StartsWith("GIF89a"u8)) {
                return ("image/gif", ".gif");
            }
            if (s.Length >= 12 && s.Slice(0, 4).SequenceEqual("RIFF"u8) &&
                s.Slice(8, 4).SequenceEqual("WEBP"u8)) {
                return ("image/webp", ".webp");
            }
            throw new InvalidDataException("Unsupported image signature; expected PNG, JPEG, GIF, or WebP.");
        }
    }
}
