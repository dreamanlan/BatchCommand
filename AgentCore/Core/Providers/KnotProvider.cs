using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using BatchCommand.Utils;

namespace AgentCore.Core
{
    /// <summary>
    /// Knot provider (AGUI protocol: http://knot.woa.com/apigw/api/v1/agents/agui/{agent_id})
    /// </summary>
    internal class KnotProvider : ILlmProvider
    {
        private readonly string _baseUrl;
        private readonly string _apiKeyTemplate;
        private readonly Func<string, string> _keyEnvResolver;
        private readonly string _model;
        private readonly int _maxRetries;
        // auth_mode: "personal" uses x-knot-api-token; "agent" uses x-knot-token + X-Username
        private string _authMode = "personal";
        private string _username = "";
        private bool _stream = true;
        private bool _keepSession = false;
        private int _contextRounds = 16;
        private int _maxContextChars = 180 * 1024; // 180KB default
        // AGUI extended options
        private bool _enableWebSearch = false;
        private bool _enableThinking = false;
        private string _reasoningEffort = ""; // empty = not set; values: low/medium/high/xhigh/max
        private int _maxContextTokens = 0; // 0 = do not send; AGUI chat_extra.max_context_tokens
        // system prompts per tag (stable prefix, sent as chat_extra.background_knowledge)
        private readonly ConcurrentDictionary<string, string> _systemPrompts = new();
        // mutable system prompts per tag (change between rounds; prepended to current message)
        private readonly ConcurrentDictionary<string, string> _mutableSystemPrompts = new();
        // send count per tag for periodic system prompt injection
        private readonly ConcurrentDictionary<string, int> _sendCounts = new();
        // conversation_id per tag, updated from response to inherit history (only used when _keepSession=true)
        private readonly ConcurrentDictionary<string, string> _conversationIds = new();
        // local history per tag: standard messages list (aligned with OpenAI/Claude providers)
        private readonly ConcurrentDictionary<string, List<(string role, string content)>> _sessions = new();
        private readonly ConcurrentDictionary<string, bool> _busySessions = new();
        // chat_extra entries per tag: tag -> (key -> values[])
        private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, string[]>> _chatExtras = new();
        private int _timeoutSeconds = 600;
        private static readonly HttpClient s_http = CreateHttpClient();

        public KnotProvider(string baseUrl, string apiKeyTemplate, string model, Func<string, string> keyEnvResolver, int maxRetries = 3)
        {
            _baseUrl = baseUrl.TrimEnd('/');
            _apiKeyTemplate = apiKeyTemplate;
            _keyEnvResolver = keyEnvResolver;
            _model = model.ToLowerInvariant();
            _maxRetries = maxRetries;
        }

        public void SetOption(string key, string value)
        {
            if (key == "auth_mode") _authMode = value;
            else if (key == "username") _username = value;
            else if (key == "stream") _stream = value == "true" || value == "1";
            else if (key == "keep_session") _keepSession = value == "true" || value == "1";
            else if (key == "context_rounds" && int.TryParse(value, out var cr) && cr > 0) _contextRounds = cr;
            else if (key == "max_context_chars" && int.TryParse(value, out var mcc) && mcc > 0) _maxContextChars = mcc;
            else if (key == "timeout" && int.TryParse(value, out var ts) && ts > 0) _timeoutSeconds = ts;
            else if (key == "enable_web_search") _enableWebSearch = value == "true" || value == "1";
            else if (key == "enable_thinking") _enableThinking = value == "true" || value == "1";
            else if (key == "reasoning_effort") _reasoningEffort = value ?? "";
            else if (key == "max_context_tokens" && int.TryParse(value, out var mct) && mct > 0) _maxContextTokens = mct;
        }

        public void SetSystemPrompt(string tag, string prompt)
        {
            _systemPrompts[tag] = prompt;
            _sendCounts[tag] = 0;
        }

        public void SetMutableSystemPrompt(string tag, string prompt)
        {
            _mutableSystemPrompts[tag] = prompt;
        }

        public bool IsBusy(string tag) => _busySessions.TryGetValue(tag, out var b) && b;

        public void ClearHistory(string tag)
        {
            _conversationIds.TryRemove(tag, out _);
            _sessions.TryRemove(tag, out _);
            _sendCounts.TryRemove(tag, out _);
        }

        public void AddChatExtra(string tag, string key, string[] values)
        {
            var extras = _chatExtras.GetOrAdd(tag, _ => new ConcurrentDictionary<string, string[]>());
            extras[key] = values;
        }

        public void ClearChatExtras(string tag)
        {
            _chatExtras.TryRemove(tag, out _);
        }

        public async Task<string> ChatAsync(string tag, string topic, string message, CancellationToken cancellationToken)
        {
            return await ChatInternalAsync(tag, topic, message, Array.Empty<string>(), cancellationToken);
        }

        public async Task<string> ChatWithImagesAsync(string tag, string topic, string message, string[] imageUrls, CancellationToken cancellationToken)
        {
            return await ChatInternalAsync(tag, topic, message, imageUrls ?? Array.Empty<string>(), cancellationToken);
        }

        private async Task<string> ChatInternalAsync(string tag, string topic, string message, string[] imageUrls, CancellationToken cancellationToken)
        {
            string convId = _keepSession ? _conversationIds.GetOrAdd(tag, _ => "") : "";
            bool useStream = _stream;

            // build message with history and system prompt
            string finalMessage;
            if (!_keepSession)
            {
                // local history mode: build full context like OpenAI/Claude providers
                var history = _sessions.GetOrAdd(tag, _ => new List<(string, string)>());
                lock (history) { history.Add(("user", message)); }

                var sb = new StringBuilder();
                // System prompt travels in chat_extra.background_knowledge
                // (stable prefix), so the message keeps only the history.

                // Send only the last _contextRounds * 2 messages (aligned with OpenAI/Claude behavior)
                // Note: the last user message (current round) is NOT cleaned so the model can see execution results
                int maxMessages = _contextRounds * 2;
                lock (history)
                {
                    int start = Math.Max(0, history.Count - maxMessages);
                    int lastIdx = history.Count - 1;

                    // Apply maxContextChars limit: walk backwards through history (excluding last msg)
                    // to find the start index where total chars fit within limit
                    if (_maxContextChars > 0 && start < lastIdx)
                    {
                        int totalChars = 0;
                        for (int i = lastIdx - 1; i >= start; i--)
                        {
                            var (_, c) = history[i];
                            totalChars += c.Length;
                            if (totalChars > _maxContextChars)
                            {
                                start = i + 1;
                                break;
                            }
                        }
                    }

                    for (int i = start; i < history.Count; i++)
                    {
                        var (role, content) = history[i];
                        // Clean historical user messages that are execution results (keep current round intact)
                        if (role == "user" && i < lastIdx && content.StartsWith("\u3010Agent\u56de\u590d\u3011"))
                            content = "[Agent reply omitted]";
                        if (i == lastIdx && role == "user" &&
                            _mutableSystemPrompts.TryGetValue(tag, out var mutablePrompt) && !string.IsNullOrEmpty(mutablePrompt))
                            sb.Append("[system]: ").Append(mutablePrompt).Append('\n');
                        sb.Append('[').Append(role).Append("]: ").Append(content).Append('\n');
                    }
                }
                finalMessage = sb.ToString();
            }
            else
            {
                // server session mode: the stable system prompt is carried by
                // chat_extra.background_knowledge, the message stays untouched.
                // The mutable system prompt changes between rounds, so it is
                // prepended to the current message to keep the cached prefix intact.
                finalMessage = (_mutableSystemPrompts.TryGetValue(tag, out var mutablePrompt) && !string.IsNullOrEmpty(mutablePrompt))
                    ? "[system]: " + mutablePrompt + "\n" + message
                    : message;
                _sendCounts.AddOrUpdate(tag, 1, (_, count) => count + 1);
            }

            var input = new Dictionary<string, object>
            {
                ["message"] = finalMessage,
                ["conversation_id"] = convId,
                ["model"] = _model,
                ["stream"] = useStream,
                ["enable_web_search"] = _enableWebSearch,
                ["chat_extra"] = BuildChatExtra(tag, imageUrls),
                ["temperature"] = 0.5
            };
            // Explicit POCO instead of anonymous type: lets System.Text.Json
            // cache the serialization metadata and avoids anonymous-type
            // reflection cost on every request.
            var body = new KnotRequest { Input = input };
            string json = System.Text.Json.JsonSerializer.Serialize(body);

            string reply = "";
            string newConvId = convId;

            reply = await HttpRetryHelper.RetryAsync(async () =>
            {
                using var timeoutCts = new CancellationTokenSource(TimeSpan.FromSeconds(_timeoutSeconds));
                using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, timeoutCts.Token);
                using var req = new HttpRequestMessage(HttpMethod.Post, _keyEnvResolver(_baseUrl));
                AddAuthHeaders(req);
                req.Content = new StringContent(json, Encoding.UTF8, "application/json");

                // always use ResponseHeadersRead to support SSE line-by-line reading
                using var resp = await s_http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, linkedCts.Token);
                await HttpResponseHelper.EnsureSuccessOrThrowDetailedAsync(resp);

                var sb = new StringBuilder();
                using var stream = await resp.Content.ReadAsStreamAsync();
                using var reader = new System.IO.StreamReader(stream);
                while (!reader.EndOfStream)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    // Wrap ReadLineAsync with timeout to prevent indefinite blocking
                    var readTask = reader.ReadLineAsync();
                    using var delayCts = new CancellationTokenSource();
                    var delayTask = Task.Delay(TimeSpan.FromSeconds(120), delayCts.Token);
                    var completed = await Task.WhenAny(readTask, delayTask);
                    if (completed == readTask)
                        delayCts.Cancel(); // cancel unused delay to avoid Task leak
                    else
                        throw new TimeoutException("KnotProvider: SSE read timed out (120s per line)");
                    string? line = await readTask;
                    if (string.IsNullOrEmpty(line)) continue;
                    // strip "data:" prefix
                    string data = line.StartsWith("data:") ? line.Substring(5).Trim() : line.Trim();
                    if (data == "[DONE]") break;
                    try
                    {
                        using var doc = System.Text.Json.JsonDocument.Parse(data);
                        var root = doc.RootElement;
                        // update conversation_id from any event that carries it
                        if (root.TryGetProperty("rawEvent", out var rawEvent))
                        {
                            if (rawEvent.TryGetProperty("conversation_id", out var cid))
                            {
                                string cidStr = cid.GetString() ?? "";
                                if (!string.IsNullOrEmpty(cidStr))
                                    newConvId = cidStr;
                            }
                            if (root.TryGetProperty("type", out var typeEl) &&
                                typeEl.GetString() == "TEXT_MESSAGE_CONTENT" &&
                                rawEvent.TryGetProperty("content", out var content))
                            {
                                sb.Append(content.GetString());
                            }
                        }
                    }
                    catch { /* skip malformed lines */ }
                }
                // Strip any in-band <think>/<thinking>/<reasoning> tags so
                // only the user-facing answer is returned. AGUI's event
                // filter (TEXT_MESSAGE_CONTENT only) already excludes most
                // out-of-band reasoning events; this catches anything the
                // upstream agent embedded directly in the text payload.
                return ThinkingFilter.StripThink(sb.ToString());
            }, _maxRetries, "KnotProvider", cancellationToken);

            // persist updated conversation_id for history continuation
            if (_keepSession)
                _conversationIds[tag] = newConvId;

            // record assistant reply in local history (kept intact, model needs to see its own code)
            if (!_keepSession)
            {
                var hist = _sessions.GetOrAdd(tag, _ => new List<(string, string)>());
                lock (hist)
                {
                    hist.Add(("assistant", reply));
                    // keep local history bounded (contextRounds * 2 messages)
                    int maxMessages = _contextRounds * 2;
                    if (hist.Count > maxMessages)
                        hist.RemoveRange(0, hist.Count - maxMessages);
                }
            }
            return reply;
        }

        private void AddAuthHeaders(HttpRequestMessage req)
        {
            // Resolve apiKey at request time; plaintext exists only during this call
            string resolvedKey = _keyEnvResolver(_apiKeyTemplate);
            if (_authMode == "agent")
            {
                if (!string.IsNullOrEmpty(resolvedKey))
                    req.Headers.Add("x-knot-token", resolvedKey);
                if (!string.IsNullOrEmpty(_username))
                    req.Headers.Add("X-Username", _username);
            }
            else
            {
                // default: personal token
                if (!string.IsNullOrEmpty(resolvedKey))
                    req.Headers.Add("x-knot-api-token", resolvedKey);
            }
        }

        private static HttpClient CreateHttpClient() => new HttpClient(
            RedirectHandler.Create(new SocketsHttpHandler
            {
                PooledConnectionLifetime = TimeSpan.FromMinutes(2),
                PooledConnectionIdleTimeout = TimeSpan.FromMinutes(1),
                ConnectTimeout = TimeSpan.FromSeconds(10)
            }))
        { Timeout = TimeSpan.FromMinutes(10) };

        /// <summary>Build the chat_extra object from cached extras and image URLs.</summary>
        private object BuildChatExtra(string tag, string[] imageUrls)
        {
            string agentClientUuid = "";
            var extraHeaders = new Dictionary<string, string>();
            if (_chatExtras.TryGetValue(tag, out var extras))
            {
                // agent_client_uuid: single value
                if (extras.TryGetValue("agent_client_uuid", out var uuidVals) && uuidVals.Length > 0)
                    agentClientUuid = uuidVals[0];
                // extra_headers: key,val,key,val,...
                if (extras.TryGetValue("extra_headers", out var hdrs) && hdrs.Length >= 2)
                {
                    for (int i = 0; i + 1 < hdrs.Length; i += 2)
                        extraHeaders[hdrs[i]] = hdrs[i + 1];
                }
            }
            var chatExtra = new Dictionary<string, object>
            {
                ["agent_client_uuid"] = agentClientUuid,
                ["attached_images"] = imageUrls,
                ["extra_headers"] = extraHeaders
            };
            // Stable system prompt: sent as background_knowledge so the prompt
            // prefix stays cacheable across rounds.
            if (_systemPrompts.TryGetValue(tag, out var sysPrompt) && !string.IsNullOrEmpty(sysPrompt))
                chatExtra["background_knowledge"] = sysPrompt;
            // Only inject optional fields when explicitly enabled, so unsupported
            // models won't reject the request per AGUI protocol guidance.
            if (_enableThinking)
                chatExtra["enable_thinking"] = true;
            if (!string.IsNullOrEmpty(_reasoningEffort))
                chatExtra["reasoning_effort"] = _reasoningEffort;
            if (_maxContextTokens > 0)
                chatExtra["max_context_tokens"] = _maxContextTokens;
            return chatExtra;
        }

        // -----------------------------------------------------------------
        // Wire-format DTOs. Explicit POCOs let System.Text.Json cache the
        // serialization metadata and skip anonymous-type reflection. The
        // 'input' payload keeps the Dictionary<string, object> shape because
        // its fields are dynamic (optional keys omitted per AGUI protocol).
        // -----------------------------------------------------------------

        private sealed class KnotRequest
        {
            [System.Text.Json.Serialization.JsonPropertyName("input")]
            public Dictionary<string, object> Input { get; set; } = new();
        }
    }
}
