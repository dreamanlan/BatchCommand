using System.Collections;
using System.Threading.Tasks;

using System.Collections.Generic;

using DotnetStoryScript;
using DotnetStoryScript.DslExpression;
using ScriptableFramework;

namespace AgentCore.ScriptApi
{
    /// <summary>
    /// llm_set_provider(provider_id, type, url, api_key, model)
    /// Configures an LLM provider. Unified params for all types:
    /// type="openai": url=baseUrl, api_key=Bearer token, model=model name
    /// type="claude": url=API endpoint (empty=default Anthropic), api_key=x-api-key, model=model name
    /// type="knot": url=baseUrl, api_key=token (optional), model=ignored
    /// Returns true/false; errors go to the api error info.
    /// </summary>
    sealed class LlmSetProviderExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 5) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_set_provider requires (provider_id, type, url, api_key, model)");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string type = operands[1].AsString;
            string url = operands[2].AsString;
            string apiKey = operands[3].AsString;
            string model = operands[4].AsString;
            // apiKey may contain %var% placeholders (e.g. %person_token%).
            // It is stored as a template; actual value is resolved at HTTP request time.
            return BoxedValue.From(Core.LlmClientService.Instance.SetProvider(providerId, type, url, apiKey, model));
        }
    }

    /// <summary>
    /// llm_set_provider_option(provider_id, key, value)
    /// Sets a provider-specific option. Supported keys: max_tokens (claude only),
    /// max_queue_len (per-session chat waiting-queue depth, default 10).
    /// Returns true/false; errors go to the api error info.
    /// </summary>
    sealed class LlmSetProviderOptionExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 3) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_set_provider_option requires (provider_id, key, value)");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string key = operands[1].AsString;
            string value = operands[2].ToString();
            return BoxedValue.From(Core.LlmClientService.Instance.SetProviderOption(providerId, key, value));
        }
    }

    /// <summary>
    /// llm_chat_callback(provider_id, tag, topic, message)
    /// Sends a message to the specified provider+session.
    /// Returns true when queued, false when the session queue is full or the send failed (api error info).
    /// Full reply arrives via llm_callback(provider_id, tag, topic, reply) CEF message.
    /// </summary>
    sealed class LlmChatCallbackExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 4) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_chat_callback requires (provider_id, tag, topic, message)");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            string topic = operands[2].AsString;
            string message = operands[3].AsString;
            return BoxedValue.From(Core.LlmClientService.Instance.ChatCallback(providerId, tag, topic, message));
        }
    }

    /// <summary>
    /// llm_chat_with_images_callback(provider_id, tag, topic, message [, image_url1, image_url2, ...])
    /// Sends a message with attached image URLs to the specified provider+session.
    /// Images must be URLs starting with http://, https:// or data: (base64 data URI).
    /// Returns true when queued, false when the session queue is full or the send failed (api error info).
    /// Full reply arrives via llm_callback(provider_id, tag, topic, reply) CEF message.
    /// </summary>
    sealed class LlmChatWithImagesCallbackExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 4) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_chat_with_images_callback requires (provider_id, tag, topic, message [, image_url1, image_url2, ...])");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            string topic = operands[2].AsString;
            string message = operands[3].AsString;
            // collect variadic image URLs from operands[4..]
            var imageUrls = new List<string>();
            for (int i = 4; i < operands.Count; i++) {
                string url = operands[i].AsString;
                if (string.IsNullOrWhiteSpace(url)) continue;
                if (!url.StartsWith("http://") && !url.StartsWith("https://") && !url.StartsWith("data:")) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"llm_chat_with_images_callback: image must be a URL (http/https/data), got: {url}");
                    return BoxedValue.From(false);
                }
                imageUrls.Add(url);
            }
            return BoxedValue.From(Core.LlmClientService.Instance.ChatWithImagesCallback(providerId, tag, topic, message, imageUrls.ToArray()));
        }
    }

    /// <summary>
    /// llm_clear_history(provider_id, tag)
    /// Clears conversation history for the given provider+session.
    /// Returns true/false; errors go to the api error info.
    /// </summary>
    sealed class LlmClearHistoryExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 2) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_clear_history requires (provider_id, tag)");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            return BoxedValue.From(Core.LlmClientService.Instance.ClearHistory(providerId, tag));
        }
    }

    /// <summary>
    /// llm_add_chat_extra(provider_id, tag, key, values...)
    /// Adds a chat_extra entry for the given provider+session.
    /// key: "agent_client_uuid" (single value), "extra_headers" (key,val,key,val,...), or other custom keys.
    /// Returns true/false; errors go to the api error info.
    /// </summary>
    sealed class LlmAddChatExtraExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 3) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_add_chat_extra requires (provider_id, tag, key [, value1, value2, ...])");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            string key = operands[2].AsString;
            // collect variadic values from operands[3..]
            var values = new List<string>();
            for (int i = 3; i < operands.Count; i++) {
                values.Add(operands[i].AsString);
            }
            return BoxedValue.From(Core.LlmClientService.Instance.AddChatExtra(providerId, tag, key, values.ToArray()));
        }
    }

    /// <summary>
    /// llm_clear_chat_extras(provider_id, tag)
    /// Clears all chat_extra entries for the given provider+session.
    /// Returns true/false; errors go to the api error info.
    /// </summary>
    sealed class LlmClearChatExtrasExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 2) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_clear_chat_extras requires (provider_id, tag)");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            return BoxedValue.From(Core.LlmClientService.Instance.ClearChatExtras(providerId, tag));
        }
    }

    /// <summary>
    /// llm_is_busy(provider_id, tag)
    /// Returns true if the session is currently waiting for a reply.
    /// </summary>
    sealed class LlmIsBusyExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 2) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_is_busy requires (provider_id, tag)");
                return BoxedValue.FromBool(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            return BoxedValue.FromBool(Core.LlmClientService.Instance.IsBusy(providerId, tag));
        }
    }

    /// <summary>
    /// llm_get_busy_duration(provider_id, tag)
    /// Returns how many seconds the session has been busy (0 if not busy).
    /// </summary>
    sealed class LlmGetBusyDurationExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 2) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_get_busy_duration requires (provider_id, tag)");
                return BoxedValue.From(0);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            return BoxedValue.From(Core.LlmClientService.Instance.GetBusyDuration(providerId, tag));
        }
    }

    /// <summary>
    /// llm_cancel(provider_id, tag)
    /// Cancels an active LLM request for the given session.
    /// Returns true/false; errors go to the api error info.
    /// </summary>
    sealed class LlmCancelExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 2) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_cancel requires (provider_id, tag)");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            return BoxedValue.From(Core.LlmClientService.Instance.Cancel(providerId, tag));
        }
    }

    /// <summary>
    /// llm_get_providers_config()
    /// Returns a human-readable summary of all configured LLM providers.
    /// Excludes sensitive fields (token, api_key, username).
    /// Format: one key:value per line, providers separated by blank lines.
    /// </summary>
    sealed class LlmGetProvidersConfigExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            return BoxedValue.FromString(Core.LlmClientService.Instance.GetProvidersConfig());
        }
    }

    /// <summary>
    /// llm_set_system_prompt(provider_id, tag, prompt)
    /// Sets a system prompt for the given provider+session.
    /// For openai/claude/ollama: prepended to every request as a system message.
    /// For knot: prepended to the message every context_rounds sends (default 12).
    /// Returns true/false; errors go to the api error info.
    /// </summary>
    sealed class LlmSetSystemPromptExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 3) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_set_system_prompt requires (provider_id, tag, prompt)");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            string prompt = operands[2].AsString;
            return BoxedValue.From(Core.LlmClientService.Instance.SetSystemPrompt(providerId, tag, prompt));
        }
    }

    /// <summary>
    /// llm_set_mutable_system_prompt(provider_id, tag, prompt)
    /// Sets a mutable system prompt for the given provider+session.
    /// Its content may change between rounds:
    /// For knot: prepended to the current message as [system]: ... (server session
    /// mode and local history mode); the stable part still travels in
    /// chat_extra.background_knowledge.
    /// For openai/claude/ollama: appended after the stable system prompt.
    /// Returns true/false; errors go to the api error info.
    /// </summary>
    sealed class LlmSetMutableSystemPromptExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 3) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_set_mutable_system_prompt requires (provider_id, tag, prompt)");
                return BoxedValue.From(false);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            string prompt = operands[2].AsString;
            return BoxedValue.From(Core.LlmClientService.Instance.SetMutableSystemPrompt(providerId, tag, prompt));
        }
    }

    /// <summary>
    /// llm_chat_async(provider_id, tag, topic, message) - async version that waits for LLM reply.
    /// Returns the LLM reply string directly (no CEF callback).
    /// Must be used inside an async script context (startasync/tickasync).
    /// </summary>
    internal sealed class LlmChatAsyncExp : SimpleAsyncExpressionBase
    {
        protected override IEnumerator OnCalc(DslCalculator calculator, IList<BoxedValue> operands, AsyncCalcResult result)
        {
            if (operands.Count < 4) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_chat_async requires 4 args: provider_id, tag, topic, message");
                result.Value = BoxedValue.FromString(string.Empty);
                yield break;
            }
            string providerId = operands[0].GetString();
            string tag = operands[1].GetString();
            string topic = operands[2].GetString();
            string message = operands[3].GetString();

            var task = Core.LlmClientService.Instance.ChatAsync(providerId, tag, topic, message);
            while (!task.IsCompleted)
                yield return null;

            if (task.IsFaulted) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"llm_chat_async error: {task.Exception?.InnerException?.Message ?? task.Exception?.Message}");
                result.Value = BoxedValue.FromString(string.Empty);
            }
            else
                result.Value = BoxedValue.FromString(task.Result);
        }
    }

    /// <summary>
    /// llm_chat_with_images_async(provider_id, tag, topic, message, img1, img2, ...) - async version with images.
    /// Returns the LLM reply string directly (no CEF callback).
    /// Must be used inside an async script context (startasync/tickasync).
    /// </summary>
    internal sealed class LlmChatWithImagesAsyncExp : SimpleAsyncExpressionBase
    {
        protected override IEnumerator OnCalc(DslCalculator calculator, IList<BoxedValue> operands, AsyncCalcResult result)
        {
            if (operands.Count < 5) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_chat_with_images_async requires at least 5 args: provider_id, tag, topic, message, image_url...");
                result.Value = BoxedValue.FromString(string.Empty);
                yield break;
            }
            string providerId = operands[0].GetString();
            string tag = operands[1].GetString();
            string topic = operands[2].GetString();
            string message = operands[3].GetString();
            var imageUrls = new List<string>();
            for (int i = 4; i < operands.Count; i++) {
                string url = operands[i].GetString();
                if (string.IsNullOrWhiteSpace(url)) continue;
                if (!url.StartsWith("http://") && !url.StartsWith("https://") && !url.StartsWith("data:")) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"llm_chat_with_images_async: image must be a URL (http/https/data), got: {url}");
                    result.Value = BoxedValue.FromString(string.Empty);
                    yield break;
                }
                imageUrls.Add(url);
            }

            var task = Core.LlmClientService.Instance.ChatWithImagesAsync(providerId, tag, topic, message, imageUrls.ToArray());
            while (!task.IsCompleted)
                yield return null;

            if (task.IsFaulted) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"llm_chat_with_images_async error: {task.Exception?.InnerException?.Message ?? task.Exception?.Message}");
                result.Value = BoxedValue.FromString(string.Empty);
            }
            else
                result.Value = BoxedValue.FromString(task.Result);
        }
    }

    /// <summary>
    /// llm_chat(provider_id, tag, topic, message)
    /// Synchronously sends a message and blocks until the LLM reply is received.
    /// Returns the reply string directly.
    /// </summary>
    sealed class LlmChatExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 4) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_chat requires (provider_id, tag, topic, message)");
                return BoxedValue.FromString(string.Empty);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            string topic = operands[2].AsString;
            string message = operands[3].AsString;
            try {
                string result = Core.LlmClientService.Instance.ChatAsync(providerId, tag, topic, message).GetAwaiter().GetResult();
                return BoxedValue.FromString(result);
            }
            catch (System.Exception ex) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"llm_chat error: {ex.Message}");
                return BoxedValue.FromString(string.Empty);
            }
        }
    }

    /// <summary>
    /// llm_chat_with_images(provider_id, tag, topic, message [, image_url1, image_url2, ...])
    /// Synchronously sends a message with images and blocks until the LLM reply is received.
    /// Returns the reply string directly.
    /// </summary>
    sealed class LlmChatWithImagesExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 4) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("llm_chat_with_images requires (provider_id, tag, topic, message [, image_url1, ...])");
                return BoxedValue.FromString(string.Empty);
            }
            string providerId = operands[0].AsString;
            string tag = operands[1].AsString;
            string topic = operands[2].AsString;
            string message = operands[3].AsString;
            var imageUrls = new List<string>();
            for (int i = 4; i < operands.Count; i++) {
                string url = operands[i].AsString;
                if (string.IsNullOrWhiteSpace(url)) continue;
                if (!url.StartsWith("http://") && !url.StartsWith("https://") && !url.StartsWith("data:")) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"llm_chat_with_images: image must be a URL (http/https/data), got: {url}");
                    return BoxedValue.FromString(string.Empty);
                }
                imageUrls.Add(url);
            }
            try {
                string result = Core.LlmClientService.Instance.ChatWithImagesAsync(providerId, tag, topic, message, imageUrls.ToArray()).GetAwaiter().GetResult();
                return BoxedValue.FromString(result);
            }
            catch (System.Exception ex) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"llm_chat_with_images error: {ex.Message}");
                return BoxedValue.FromString(string.Empty);
            }
        }
    }


    /// <summary>
    /// Registers all LLM DSL APIs.
    /// </summary>
    public static class LlmApi
    {
        public static void RegisterApis()
        {
            BatchCommand.BatchScript.Register("llm_set_provider",
                "llm_set_provider(provider_id, type, url, api_key, model) - configure LLM provider (type: openai/claude/knot)",
                new ExpressionFactoryHelper<LlmSetProviderExp>());
            BatchCommand.BatchScript.Register("llm_set_provider_option",
                "llm_set_provider_option(provider_id, key, value) - set provider option (e.g. max_tokens for claude, max_queue_len for chat queue depth)",
                new ExpressionFactoryHelper<LlmSetProviderOptionExp>());
            BatchCommand.BatchScript.Register("llm_chat_callback",
                "llm_chat_callback(provider_id, tag, topic, message) - send message to LLM, full reply via llm_callback CEF message",
                new ExpressionFactoryHelper<LlmChatCallbackExp>());
            BatchCommand.BatchScript.Register("llm_chat_with_images_callback",
                "llm_chat_with_images_callback(provider_id, tag, topic, message [, image_url1, ...]) - send message with images (COS URLs) to LLM, full reply via llm_callback CEF message",
                new ExpressionFactoryHelper<LlmChatWithImagesCallbackExp>());
            BatchCommand.BatchScript.Register("llm_clear_history",
                "llm_clear_history(provider_id, tag) - clear conversation history for session",
                new ExpressionFactoryHelper<LlmClearHistoryExp>());
            BatchCommand.BatchScript.Register("llm_add_chat_extra",
                "llm_add_chat_extra(provider_id, tag, key [, val1, val2, ...]) - add chat_extra entry (e.g. agent_client_uuid, extra_headers)",
                new ExpressionFactoryHelper<LlmAddChatExtraExp>());
            BatchCommand.BatchScript.Register("llm_clear_chat_extras",
                "llm_clear_chat_extras(provider_id, tag) - clear all chat_extra entries for session",
                new ExpressionFactoryHelper<LlmClearChatExtrasExp>());
            BatchCommand.BatchScript.Register("llm_is_busy",
                "llm_is_busy(provider_id, tag) - check if session is currently waiting for reply",
                new ExpressionFactoryHelper<LlmIsBusyExp>());
            BatchCommand.BatchScript.Register("llm_get_busy_duration",
                "llm_get_busy_duration(provider_id, tag) - returns seconds the session has been busy (0 if not busy)",
                new ExpressionFactoryHelper<LlmGetBusyDurationExp>());
            BatchCommand.BatchScript.Register("llm_cancel",
                "llm_cancel(provider_id, tag) - cancel an active LLM request for the session",
                new ExpressionFactoryHelper<LlmCancelExp>());
            BatchCommand.BatchScript.Register("llm_get_providers_config",
                "llm_get_providers_config() - return all configured providers config (excludes sensitive fields)",
                new ExpressionFactoryHelper<LlmGetProvidersConfigExp>());
            BatchCommand.BatchScript.Register("llm_set_system_prompt",
                "llm_set_system_prompt(provider_id, tag, prompt) - set stable system prompt for session (knot: sent as chat_extra.background_knowledge; others: system message)",
                new ExpressionFactoryHelper<LlmSetSystemPromptExp>());
            BatchCommand.BatchScript.Register("llm_set_mutable_system_prompt",
                "llm_set_mutable_system_prompt(provider_id, tag, prompt) - set mutable system prompt for session (knot: prepended to message as [system]: ...; others: appended after the stable system prompt)",
                new ExpressionFactoryHelper<LlmSetMutableSystemPromptExp>());
            BatchCommand.BatchScript.Register("llm_chat_async",
                "llm_chat_async(provider_id, tag, topic, message) - async chat, returns LLM reply directly (use inside startasync/tickasync)",
                new ExpressionFactoryHelper<LlmChatAsyncExp>());
            BatchCommand.BatchScript.Register("llm_chat_with_images_async",
                "llm_chat_with_images_async(provider_id, tag, topic, message, img1, ...) - async chat with images, returns LLM reply directly (use inside startasync/tickasync)",
                new ExpressionFactoryHelper<LlmChatWithImagesAsyncExp>());
            BatchCommand.BatchScript.Register("llm_chat",
                "llm_chat(provider_id, tag, topic, message) - synchronous chat, blocks until LLM reply is received and returns it directly",
                new ExpressionFactoryHelper<LlmChatExp>());
            BatchCommand.BatchScript.Register("llm_chat_with_images",
                "llm_chat_with_images(provider_id, tag, topic, message [, image_url1, ...]) - synchronous chat with images, blocks until LLM reply is received and returns it directly",
                new ExpressionFactoryHelper<LlmChatWithImagesExp>());


        }
    }
}
