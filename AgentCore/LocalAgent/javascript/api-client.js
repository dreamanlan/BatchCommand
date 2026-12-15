/**
 * API Client Module
 * Handles communication with OpenAI and Claude APIs
 */

// Create logger instance for this module
const apiLogger = window.logger ? window.logger.createLogger('APIClient') : null;

class APIClient {
    constructor() {
        this.loadConfig();
        this.abortController = null;
        this.conversationId = ''; // For knot conversation management
        // knot conversation mode state: the settings key the current session
        // was opened with, and the largest prompt_tokens seen in it.
        this.conversationKey = '';
        this.conversationPromptTokens = 0;
        this.conversationRound = 0;
        this.knotRunInfo = null;
        this.lastRunInfo = null;
        // Runtime metadata returned by the Knot model-list API.
        this.knotModelDetails = [];
        this.knotDefaultModel = '';
        this.knotSpecifiedModel = '';
        // knot conversation mode settings: runtime only (NOT persisted, reset
        // to these defaults after page reload, same as the context config).
        // A session is reopened once prompt_tokens reaches the reset
        // threshold; conversationResetTokens 0 = auto (see
        // getConversationResetTokens), a positive value overrides it.
        this.runtimeConfig = { conversationMode: true, conversationResetTokens: 0 };
    }

    getRuntimeConfig() {
        return { ...this.runtimeConfig };
    }

    setRuntimeConfig(patch) {
        if (patch.conversationMode !== undefined) {
            this.runtimeConfig.conversationMode = !!patch.conversationMode;
        }
        if (patch.conversationResetTokens !== undefined && patch.conversationResetTokens >= 0) {
            this.runtimeConfig.conversationResetTokens = patch.conversationResetTokens;
        }
        if (apiLogger) apiLogger.info('Updated runtime config:', this.runtimeConfig);
    }

    /**
     * Session reset threshold (prompt tokens) for knot conversation mode.
     * Auto mode derives it from the model context window: claude models
     * (all Anthropic models: opus/sonnet/haiku) use 40% (expensive on a
     * cache miss and knot compresses the context early), other models 80%.
     * Without a context window setting the defaults are 80000 for claude
     * and 160000 for the others.
     */
    getConversationResetTokens() {
        const manual = this.runtimeConfig.conversationResetTokens;
        if (manual > 0) return manual;
        const isClaude = /claude/i.test(this.config.model || '');
        const window = this.config.maxContextTokens || 0;
        if (window > 0) {
            return Math.floor(window * (isClaude ? 0.4 : 0.8));
        }
        return isClaude ? 80000 : 160000;
    }

    resetConversation() {
        this.conversationId = '';
        this.conversationKey = '';
        this.conversationPromptTokens = 0;
        this.conversationRound = 0;
        if (apiLogger) apiLogger.info('Conversation reset');
    }

    /**
     * Errors that must not tear down the Knot server session: a user abort
     * or a transient network/HTTP failure leaves the cached prefix reusable
     * on the next round.
     */
    isTransientKnotError(error) {
        if (!error) return false;
        if (error.name === 'AbortError' || error.message === 'Request cancelled') return true;
        if (error instanceof TypeError) return true;
        const status = error.knotHttpStatus || 0;
        return status === 429 || (status >= 500 && status < 600);
    }

    /**
     * knot conversation mode: the server keeps the session (conversation_id),
     * only the first message of a session carries the system prompt and the
     * recent history; later rounds send just the new message so the prompt
     * cache prefix only grows.
     */
    isConversationMode() {
        return this.config.apiType === 'knot' && !!this.runtimeConfig.conversationMode;
    }

    getConversationSettingsKey(backgroundKnowledge) {
        const c = this.config;
        // Only fields that change the cached prompt prefix or session behaviour
        // belong here: enableThinking/reasoningEffort only affect output tokens.
        // background_knowledge is part of the stable prefix, so any change to
        // it must reopen the session.
        const bg = backgroundKnowledge || '';
        let bgHash = 0;
        for (let i = 0; i < bg.length; i++) {
            bgHash = ((bgHash << 5) - bgHash + bg.charCodeAt(i)) | 0;
        }
        return [c.apiEndpoint, c.agentId, c.model, c.enableWebSearch ? 1 : 0,
            c.maxContextTokens || 0, bg.length, bgHash].join('|');
    }

    /**
     * Config storage layout (localStorage 'llm_api_config'):
     * {
     *   apiType: 'knot',            // currently selected API type
     *   perType: {                          // per-API-type settings
     *     openai:       { apiKey, apiEndpoint, model, ... },
     *     claude:       { apiKey, apiEndpoint, model, ... },
     *     knot: { apiKey, authMode, username, stream, enableWebSearch,
     *                     apiEndpoint, agentId, model,
     *                     modelSettings: {                    // per-model settings
     *                       '<model>': { enableThinking, reasoningEffort, maxContextTokens },
     *                       ...
     *                     } },
     *     local_openai: { ... }, ollama: { ... }
     *   }
     * }
     * this.config stays a flat "effective view" (current type + current
     * model's settings) so senders/validators need no changes.
     */
    static get TYPE_LEVEL_KEYS() {
        return ['apiKey', 'apiEndpoint', 'model', 'agentId', 'authMode', 'username', 'stream', 'enableWebSearch', 'numCtx'];
    }

    static get LEGACY_KNOT_MODEL_KEYS() {
        return ['knotModelsEndpoint', 'knotModelsToken', 'knotModelsUser', 'knotModelsAgentId'];
    }

    static get MODEL_LEVEL_KEYS() {
        return ['enableThinking', 'reasoningEffort', 'maxContextTokens'];
    }

    static get DEFAULT_KNOT_MODELS_ENDPOINT() {
        return 'https://knot.woa.com/apigw/openapi/v1/agents/models/list';
    }

    static get DEFAULT_OLLAMA_NUM_CTX() {
        // Default ollama context window (tokens), sent as options.num_ctx.
        // Ollama's built-in default window is far smaller and truncates the
        // input prompt from the front, silently dropping the system prompt.
        return 65536;
    }

    static get DEFAULT_AUTH_MODE() {
        return 'personal';
    }

    static get DEFAULT_STREAM() {
        return true;
    }

    loadConfig() {
        const stored = localStorage.getItem('llm_api_config');
        let parsed = null;
        if (stored) {
            try {
                parsed = JSON.parse(stored);
            } catch (e) {
                if (apiLogger) apiLogger.error('Failed to parse stored config:', e);
            }
        }

        if (parsed && parsed.perType) {
            // New per-type layout
            this.store = parsed;
            this.store.apiType = this.store.apiType || 'openai';
            this.ensureType(this.store.apiType);
        } else if (parsed) {
            // Legacy flat config: migrate into the per-type layout
            this.store = { apiType: parsed.apiType || 'openai', perType: {} };
            const t = this.ensureType(this.store.apiType);
            t.apiKey = parsed.apiKey || '';
            t.apiEndpoint = parsed.apiEndpoint || '';
            t.model = parsed.model || '';
            t.agentId = parsed.agentId || '';
            t.authMode = parsed.authMode || APIClient.DEFAULT_AUTH_MODE;
            t.username = parsed.username || '';
            t.stream = parsed.stream !== undefined ? parsed.stream : APIClient.DEFAULT_STREAM;
            t.enableWebSearch = !!parsed.enableWebSearch;
            if (t.model) {
                t.modelSettings[t.model] = {
                    enableThinking: !!parsed.enableThinking,
                    reasoningEffort: parsed.reasoningEffort || '',
                    maxContextTokens: parsed.maxContextTokens || 0
                };
            }
            this.persist();
        } else {
            this.store = { apiType: 'openai', perType: {} };
            this.ensureType(this.store.apiType);
        }
        const cleaned = this.stripLegacyKnotModelFields();
        if (cleaned) this.persist();
        this.rebuildView();
    }

    stripLegacyKnotModelFields() {
        let changed = false;
        const remove = obj => {
            if (!obj || typeof obj !== 'object') return;
            APIClient.LEGACY_KNOT_MODEL_KEYS.forEach(key => {
                if (Object.prototype.hasOwnProperty.call(obj, key)) {
                    delete obj[key];
                    changed = true;
                }
            });
        };
        remove(this.store);
        if (this.store && this.store.perType && typeof this.store.perType === 'object') {
            Object.keys(this.store.perType).forEach(apiType => remove(this.store.perType[apiType]));
        }
        return changed;
    }

    persist() {
        localStorage.setItem('llm_api_config', JSON.stringify(this.store));
    }

    /**
     * Get (or create) the settings object of an API type.
     */
    ensureType(apiType) {
        this.store.perType = this.store.perType || {};
        if (!this.store.perType[apiType]) {
            this.store.perType[apiType] = {
                apiKey: '',
                apiEndpoint: '',
                model: '',
                agentId: '',
                authMode: APIClient.DEFAULT_AUTH_MODE,
                username: '',
                stream: APIClient.DEFAULT_STREAM,
                enableWebSearch: false,
                modelSettings: {}
            };
        }
        const t = this.store.perType[apiType];
        if (!t.modelSettings) {
            t.modelSettings = {};
        }
        return t;
    }

    /**
     * Rebuild this.config as the flat effective view for the currently
     * selected API type and model (type-level fields merged with that
     * model's settings).
     */
    rebuildView() {
        const t = this.getTypeConfig(this.store.apiType);
        const ms = this.getModelSettings(this.store.apiType, t.model);
        this.config = { ...t, ...ms, apiType: this.store.apiType };
    }

    saveConfig(config) {
        const patch = { ...config };
        APIClient.LEGACY_KNOT_MODEL_KEYS.forEach(key => delete patch[key]);
        this.stripLegacyKnotModelFields();
        // 1) API type switch: subsequent fields belong to the target type
        if (patch.apiType !== undefined) {
            this.store.apiType = patch.apiType;
            delete patch.apiType;
        }
        const t = this.ensureType(this.store.apiType);
        // 2) Type-level fields first (model must be known before model fields)
        for (const key of Object.keys(patch)) {
            if (APIClient.TYPE_LEVEL_KEYS.includes(key)) {
                t[key] = patch[key];
                delete patch[key];
            }
        }
        // 3) Model-level fields go to the type's current model
        for (const key of Object.keys(patch)) {
            if (APIClient.MODEL_LEVEL_KEYS.includes(key)) {
                if (t.model) {
                    t.modelSettings[t.model] = t.modelSettings[t.model] || {};
                    t.modelSettings[t.model][key] = patch[key];
                } else {
                    // No model selected (free-text empty): keep globally
                    this.store[key] = patch[key];
                }
                delete patch[key];
            }
        }
        // 4) Anything else stays global (forward compatibility)
        for (const key of Object.keys(patch)) {
            this.store[key] = patch[key];
        }
        this.persist();
        this.rebuildView();
    }

    getConfig() {
        return { ...this.config };
    }

    /**
     * Type-level settings of an API type (independent per type).
     */
    getTypeConfig(apiType) {
        const t = (this.store.perType && this.store.perType[apiType]) || {};
        return {
            apiKey: t.apiKey || '',
            apiEndpoint: t.apiEndpoint || '',
            model: t.model || '',
            agentId: t.agentId || '',
            authMode: t.authMode || APIClient.DEFAULT_AUTH_MODE,
            username: t.username || '',
            stream: t.stream !== undefined ? t.stream : APIClient.DEFAULT_STREAM,
            enableWebSearch: !!t.enableWebSearch,
            numCtx: t.numCtx || APIClient.DEFAULT_OLLAMA_NUM_CTX
        };
    }

    /**
     * Settings of a specific model within an API type (knot
     * thinking / reasoning effort / context window), with defaults.
     */
    getModelSettings(apiType, modelValue) {
        const t = (this.store.perType && this.store.perType[apiType]) || {};
        const ms = (modelValue && t.modelSettings && t.modelSettings[modelValue]) || {};
        return {
            enableThinking: !!ms.enableThinking,
            reasoningEffort: ms.reasoningEffort || '',
            maxContextTokens: ms.maxContextTokens || 0
        };
    }

    /**
     * Update settings of a specific model without changing the currently
     * selected model (used by the quick-panel hover flyout).
     */
    setModelSettings(apiType, modelValue, patch) {
        if (!modelValue) return;
        const t = this.ensureType(apiType);
        t.modelSettings[modelValue] = {
            ...this.getModelSettings(apiType, modelValue),
            ...patch
        };
        this.persist();
        this.rebuildView();
    }

    /**
     * Set the selected model of an API type without switching the current
     * API type (used when auto-detection retires the selected model).
     */
    setModelForType(apiType, modelValue) {
        const t = this.ensureType(apiType);
        t.model = modelValue || '';
        this.persist();
        this.rebuildView();
    }

    validateConfig() {
        // knot, local_openai and ollama may not require API key
        if (this.config.apiType !== 'knot' &&
            this.config.apiType !== 'local_openai' &&
            this.config.apiType !== 'ollama' &&
            !this.config.apiKey) {
            throw new Error('API key is required');
        }
        // local_openai/ollama endpoints are optional: when empty we fall back to
        // http://localhost:11434 and append the proper suffix automatically.
        // knot requires either an explicit endpoint or an agent id
        // (checked in validateConfig).
        if (this.config.apiType === 'knot' &&
            !this.config.apiEndpoint && !this.config.agentId) {
            throw new Error('For knot, either API endpoint or agent id must be specified');
        }
        if (this.config.apiType === 'knot' && !this.config.model) {
            throw new Error('For knot, a model must be selected from the live model list');
        }
        return true;
    }

    getDefaultEndpoint() {
        if (this.config.apiType === 'openai') {
            return 'https://api.openai.com/v1/chat/completions';
        } else if (this.config.apiType === 'claude') {
            return 'https://api.anthropic.com/v1/messages';
        } else if (this.config.apiType === 'knot') {
            // Either an explicit endpoint or an agent id must be configured
            // (checked in validateConfig).
            return this.config.agentId
                ? 'https://knot.woa.com/apigw/api/v1/agents/agui/' + this.config.agentId
                : '';
        } else if (this.config.apiType === 'local_openai') {
            // Default to Ollama's standard local address. The OpenAI-compatible
            // suffix '/v1/chat/completions' will be appended automatically by
            // resolveLocalOpenAIEndpoint() if the user only provides the base URL.
            return 'http://localhost:11434';
        } else if (this.config.apiType === 'ollama') {
            // Default to Ollama's standard local address. The native Ollama
            // suffix '/api/chat' will be appended automatically by
            // resolveOllamaEndpoint() if the user only provides the base URL.
            return 'http://localhost:11434';
        }
        return '';
    }

    getEndpoint() {
        return this.config.apiEndpoint || this.getDefaultEndpoint();
    }

    /**
     * Normalize a local OpenAI-compatible endpoint URL.
     * Accepts either a base URL (e.g. http://localhost:11434) or a full URL
     * (e.g. http://localhost:11434/v1/chat/completions). When only the base
     * URL is supplied, '/v1/chat/completions' is appended automatically.
     */
    resolveLocalOpenAIEndpoint(rawUrl) {
        let url = (rawUrl || '').trim();
        if (!url) return url;
        // Strip trailing slashes for consistent suffix detection
        url = url.replace(/\/+$/, '');
        // If user already provided the chat completions path, keep as-is
        if (/\/v1\/chat\/completions$/i.test(url)) {
            return url;
        }
        // If user provided '/v1' only, append the rest
        if (/\/v1$/i.test(url)) {
            return url + '/chat/completions';
        }
        // Otherwise treat as base URL and append the standard suffix
        return url + '/v1/chat/completions';
    }

    /**
     * Normalize an Ollama native endpoint URL.
     * Accepts either a base URL (e.g. http://localhost:11434) or a full URL
     * (e.g. http://localhost:11434/api/chat). When only the base URL is
     * supplied, '/api/chat' is appended automatically.
     */
    resolveOllamaEndpoint(rawUrl) {
        let url = (rawUrl || '').trim();
        if (!url) return url;
        // Strip trailing slashes for consistent suffix detection
        url = url.replace(/\/+$/, '');
        // If user already provided the chat path, keep as-is
        if (/\/api\/chat$/i.test(url)) {
            return url;
        }
        // If user provided '/api' only, append the rest
        if (/\/api$/i.test(url)) {
            return url + '/chat';
        }
        // Otherwise treat as base URL and append the standard suffix
        return url + '/api/chat';
    }

    /**
     * Stateful splitter that extracts reasoning segments from a streaming
     * text fragment. Recognises three tag styles emitted by reasoning
     * models (qwen3, gpt-oss, deepseek-r1, glm, ...):
     *     <think>...</think>
     *     <thinking>...</thinking>
     *     <reasoning>...</reasoning>
     * Tags are case-insensitive and may span chunk boundaries.
     *
     * Returns { reasoning, text }:
     *   - reasoning: portion of the new fragment that belongs inside a
     *                reasoning tag
     *   - text:      portion that belongs to the visible answer
     *
     * State is carried via the `state` object the caller owns:
     *   { inThink: bool, pending: string, closeTag: string }
     *  - inThink:  whether we are currently inside a reasoning block
     *  - pending:  small carry-over buffer holding a possibly-incomplete
     *              tag at the tail of the previous fragment (e.g. '<thi')
     *  - closeTag: when inThink, the exact close tag we are waiting for
     *              (matches the open tag that started the block, lower-cased)
     */
    splitThinkFragment(fragment, state) {
        // All recognised open/close tag pairs (lower-case for matching).
        const OPENS = ['<think>', '<thinking>', '<reasoning>'];
        const CLOSES = ['</think>', '</thinking>', '</reasoning>'];

        let buf = (state.pending || '') + (fragment || '');
        state.pending = '';
        let reasoning = '';
        let text = '';

        // Find the earliest occurrence of any candidate in buf, doing a
        // case-insensitive search. Returns { idx, length, matchedLower }
        // or null when none of the candidates appear in buf.
        const findEarliest = (haystack, candidates) => {
            const lower = haystack.toLowerCase();
            let best = null;
            for (const cand of candidates) {
                const i = lower.indexOf(cand);
                if (i !== -1 && (best === null || i < best.idx)) {
                    best = { idx: i, length: cand.length, matchedLower: cand };
                }
            }
            return best;
        };

        // Maximum chars we may need to retain at tail to detect a partial
        // tag that straddles the chunk boundary. Equals (longestTag - 1).
        const maxTagLen = Math.max(
            ...OPENS.map(s => s.length),
            ...CLOSES.map(s => s.length)
        );

        while (buf.length > 0) {
            if (state.inThink) {
                // Wait for the specific close tag matching the open tag.
                const closeTag = state.closeTag || '</think>';
                const lower = buf.toLowerCase();
                const idx = lower.indexOf(closeTag);
                if (idx === -1) {
                    // No close tag yet; keep last few chars as pending in
                    // case a partial close tag is straddling the boundary.
                    const keep = Math.min(buf.length, closeTag.length - 1);
                    const tail = buf.slice(buf.length - keep);
                    if (keep > 0 && closeTag.startsWith(tail.toLowerCase())) {
                        reasoning += buf.slice(0, buf.length - keep);
                        state.pending = tail;
                    } else {
                        reasoning += buf;
                    }
                    buf = '';
                } else {
                    reasoning += buf.slice(0, idx);
                    buf = buf.slice(idx + closeTag.length);
                    state.inThink = false;
                    state.closeTag = '';
                }
            } else {
                const hit = findEarliest(buf, OPENS);
                if (hit === null) {
                    // No open tag found. Watch for a partial open tag at
                    // the tail that could be the prefix of any candidate.
                    const keep = Math.min(buf.length, maxTagLen - 1);
                    const tail = buf.slice(buf.length - keep);
                    const tailLower = tail.toLowerCase();
                    let isPrefix = false;
                    for (let k = tailLower.length; k > 0 && !isPrefix; k--) {
                        const sub = tailLower.slice(tailLower.length - k);
                        for (const cand of OPENS) {
                            if (cand.startsWith(sub)) {
                                // Carry the matching suffix only; flush
                                // everything before it as visible text.
                                text += buf.slice(0, buf.length - k);
                                state.pending = buf.slice(buf.length - k);
                                isPrefix = true;
                                break;
                            }
                        }
                    }
                    if (!isPrefix) text += buf;
                    buf = '';
                } else {
                    text += buf.slice(0, hit.idx);
                    buf = buf.slice(hit.idx + hit.length);
                    state.inThink = true;
                    // Derive the matching close tag from the open tag,
                    // e.g. '<thinking>' -> '</thinking>'.
                    state.closeTag = '</' + hit.matchedLower.slice(1);
                }
            }
        }
        return { reasoning, text };
    }

    validateStrictImages(messages, imageUrls) {
        if (!Array.isArray(imageUrls) || imageUrls.length === 0) {
            throw new Error('Strict image send requires attachments');
        }
        if (!Array.isArray(messages) || !messages.some((m) => m && m.role === 'user')) {
            throw new Error('Strict image send requires a user message');
        }
        const apiType = this.config.apiType;
        if (!['openai', 'local_openai', 'claude', 'knot', 'ollama'].includes(apiType)) {
            throw new Error('Unsupported strict image backend');
        }
        for (const value of imageUrls) {
            if (typeof value !== 'string' || !value || value !== value.trim()) {
                throw new Error('Invalid strict image attachment');
            }
            const dataUri = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/]+={0,2})$/i.exec(value);
            if (dataUri) {
                if (apiType === 'knot') throw new Error('Knot requires uploaded image URLs');
                try {
                    if (!atob(dataUri[1]).length) throw new Error('Empty image');
                } catch (error) {
                    throw new Error('Invalid image base64 payload');
                }
                continue;
            }
            let url;
            try { url = new URL(value); } catch (error) {
                throw new Error('Invalid image URL');
            }
            if (!['http:', 'https:'].includes(url.protocol) || apiType === 'ollama') {
                throw new Error('Image format is unsupported by this backend');
            }
        }
    }

    async submitChatRequest(endpoint, init, options) {
        if (!options || options.strictImages !== true) {
            return await fetch(endpoint, init);
        }
        const state = options.submissionState;
        if (typeof options.canProceed !== 'function' ||
            !state || typeof state !== 'object' ||
            state.submitted !== false) {
            throw new Error('Invalid or already submitted strict image request');
        }
        if (options.canProceed() !== true) {
            throw new Error('Strict image request is no longer safe to submit');
        }
        if (init.signal && init.signal.aborted) {
            throw new Error('Strict image request was cancelled before submission');
        }
        if (typeof options.onSubmitting === 'function') {
            options.onSubmitting();
        }
        // A fetch failure cannot prove that the server did not receive the request.
        state.submitted = true;
        return await fetch(endpoint, init);
    }

    async sendMessage(messages, onChunk, contextRounds, imageUrls, options) {
        this.validateConfig();
        if (options && options.strictImages === true) {
            this.validateStrictImages(messages, imageUrls);
        }

        // Create new abort controller for this request
        this.abortController = new AbortController();
        // Run summary is knot-only; clear it so other API types show nothing.
        this.lastRunInfo = null;

        if (this.config.apiType === 'openai' || this.config.apiType === 'local_openai') {
            return await this.sendOpenAIMessage(messages, onChunk, imageUrls, options);
        } else if (this.config.apiType === 'claude') {
            return await this.sendClaudeMessage(messages, onChunk, imageUrls, options);
        } else if (this.config.apiType === 'knot') {
            return await this.sendKnotMessage(messages, onChunk, imageUrls, options);
        } else if (this.config.apiType === 'ollama') {
            return await this.sendOllamaMessage(messages, onChunk, imageUrls, options);
        } else {
            throw new Error('Unsupported API type: ' + this.config.apiType);
        }
    }

    /**
     * Attach image URLs to the LAST user message in the given messages
     * array, using the wire format required by 'format'. The messages
     * array is copied (last user entry is replaced) so callers do not
     * mutate the shared history.
     *
     * format ∈ {'openai','claude','ollama'}
     *   openai: content becomes [{type:'text',text},{type:'image_url',image_url:{url}}, ...]
     *   claude: content becomes [{type:'text',text},{type:'image',source:{...}}, ...]
     *           - data:*;base64,YYYY  -> source.type='base64' + media_type + data
     *           - http(s)://...       -> source.type='url' + url
     *   ollama: content stays a plain string; a sibling 'images' array is
     *           added carrying raw base64 payloads. Non-data URLs are
     *           skipped because Ollama cannot fetch remote images.
     *
     * Returns the new messages array. When imageUrls is empty or no user
     * message exists, returns the input array unchanged.
     */
    attachImagesToLastUserMessage(messages, imageUrls, format) {
        if (!Array.isArray(imageUrls) || imageUrls.length === 0) return messages;
        if (!Array.isArray(messages) || messages.length === 0) return messages;

        // Find the last user message.
        let lastUserIdx = -1;
        for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i] && messages[i].role === 'user') { lastUserIdx = i; break; }
        }
        if (lastUserIdx === -1) return messages;

        const text = messages[lastUserIdx].content || '';
        let replacement = null;

        if (format === 'openai') {
            const parts = [{ type: 'text', text }];
            for (const url of imageUrls) {
                if (!url) continue;
                parts.push({ type: 'image_url', image_url: { url } });
            }
            replacement = { role: 'user', content: parts };
        } else if (format === 'claude') {
            const blocks = [{ type: 'text', text }];
            for (const url of imageUrls) {
                if (!url) continue;
                if (/^data:/i.test(url)) {
                    // data:image/xxx;base64,YYYY
                    const semi = url.indexOf(';');
                    const comma = url.indexOf(',');
                    if (semi > 5 && comma > semi) {
                        const mediaType = url.substring(5, semi);
                        const data = url.substring(comma + 1);
                        blocks.push({
                            type: 'image',
                            source: { type: 'base64', media_type: mediaType, data }
                        });
                    }
                } else {
                    blocks.push({ type: 'image', source: { type: 'url', url } });
                }
            }
            replacement = { role: 'user', content: blocks };
        } else if (format === 'ollama') {
            const images = [];
            for (const url of imageUrls) {
                if (!url) continue;
                if (/^data:/i.test(url)) {
                    const comma = url.indexOf(',');
                    if (comma > 0) images.push(url.substring(comma + 1));
                }
                // Non-data URLs are skipped: Ollama does not fetch remote images.
            }
            if (images.length === 0) return messages;
            replacement = { role: 'user', content: text, images };
        } else {
            return messages;
        }

        const out = messages.slice();
        out[lastUserIdx] = replacement;
        return out;
    }

    async sendOpenAIMessage(messages, onChunk, imageUrls, options) {
        // For 'openai' the endpoint is used as-is. For 'local_openai' we accept
        // either a base URL (http://localhost:11434) or a full URL and normalize
        // it to '<base>/v1/chat/completions' automatically.
        let endpoint = this.getEndpoint();
        if (this.config.apiType === 'local_openai') {
            endpoint = this.resolveLocalOpenAIEndpoint(endpoint);
        }

        // Attach images (if any) to the last user message using OpenAI's
        // multipart content format (text + image_url parts).
        const outMessages = this.attachImagesToLastUserMessage(messages, imageUrls, 'openai');

        const requestBody = {
            model: this.config.model || 'gpt-4.1',
            messages: outMessages,
            stream: true
        };

        const headers = {
            'Content-Type': 'application/json'
        };
        // Authorization is optional for local_openai (Ollama / LM Studio usually
        // don't require auth). Only attach the header when an API key is set.
        if (this.config.apiKey) {
            headers['Authorization'] = `Bearer ${this.config.apiKey}`;
        }

        const response = await this.submitChatRequest(endpoint, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(requestBody),
            signal: this.abortController.signal
        }, options);

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`OpenAI API error: ${response.status} - ${error}`);
        }

        return await this.handleStreamResponse(response, onChunk, 'openai');
    }

    /**
     * Send a chat request to a local Ollama server using its native
     * '/api/chat' endpoint. The endpoint accepts either a base URL or a
     * full URL; '/api/chat' is appended automatically when missing.
     *
     * The response is NDJSON: one JSON object per line, each containing
     * { message: { role, content }, done } until 'done' is true.
     */
    async sendOllamaMessage(messages, onChunk, imageUrls, options) {
        let endpoint = this.getEndpoint();
        endpoint = this.resolveOllamaEndpoint(endpoint);

        // Attach images (if any) to the last user message using Ollama's
        // native format (sibling 'images' array of base64 payloads). Only
        // data: URIs are supported; http(s) URLs are skipped because
        // Ollama cannot fetch remote images.
        const outMessages = this.attachImagesToLastUserMessage(messages, imageUrls, 'ollama');

        // Ollama's /api/chat accepts the same role/content shape used by
        // OpenAI, so we can pass the messages array directly. options.num_ctx
        // raises the context window (Ollama default 4096 truncates the input
        // prompt from the front, silently dropping the system prompt).
        const requestBody = {
            model: this.config.model || 'llama3',
            messages: outMessages,
            stream: true,
            options: {
                num_ctx: this.config.numCtx || APIClient.DEFAULT_OLLAMA_NUM_CTX
            }
        };

        const headers = {
            'Content-Type': 'application/json'
        };
        // Ollama normally has no auth, but allow an optional bearer token
        // for users who put it behind a reverse proxy.
        if (this.config.apiKey) {
            headers['Authorization'] = `Bearer ${this.config.apiKey}`;
        }

        const response = await this.submitChatRequest(endpoint, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(requestBody),
            signal: this.abortController.signal
        }, options);

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`Ollama API error: ${response.status} - ${error}`);
        }

        return await this.handleOllamaStreamResponse(response, onChunk);
    }

    /**
     * Parse an Ollama NDJSON streaming response. Each line is a standalone
     * JSON object: { message: { content }, done }. We accumulate content
     * fragments and invoke onChunk for each new piece.
     */
    async handleOllamaStreamResponse(response, onChunk) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let fullResponse = '';
        let fullReasoning = '';
        let buffer = '';
        // State for inline <think>...</think> extraction across chunks
        const thinkState = { inThink: false, pending: '', closeTag: '' };

        const emitContent = (content) => {
            if (!content) return;
            const { reasoning, text } = this.splitThinkFragment(content, thinkState);
            if (reasoning) {
                fullReasoning += reasoning;
                if (onChunk) onChunk(reasoning, fullReasoning, 'reasoning');
            }
            if (text) {
                fullResponse += text;
                if (onChunk) onChunk(text, fullResponse, 'text');
            }
        };

        const emitReasoning = (reasoning) => {
            if (!reasoning) return;
            fullReasoning += reasoning;
            if (onChunk) onChunk(reasoning, fullReasoning, 'reasoning');
        };

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                // Keep the last (possibly incomplete) line in the buffer
                buffer = lines.pop() || '';

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed) continue;
                    try {
                        const data = JSON.parse(trimmed);
                        if (data.error) {
                            throw new Error(`Ollama API error: ${data.error}`);
                        }
                        // Ollama-native thinking field (gpt-oss / qwen3 / r1, etc.)
                        const thinking = data.message?.thinking || '';
                        if (thinking) emitReasoning(thinking);
                        const content = data.message?.content || '';
                        if (content) emitContent(content);
                        if (data.done) {
                            return fullResponse;
                        }
                    } catch (e) {
                        if (apiLogger) apiLogger.error('Error parsing Ollama stream line:', { error: e, trimmed });
                    }
                }
            }
            // Flush any remaining buffered line
            const tail = buffer.trim();
            if (tail) {
                try {
                    const data = JSON.parse(tail);
                    const thinking = data.message?.thinking || '';
                    if (thinking) emitReasoning(thinking);
                    const content = data.message?.content || '';
                    if (content) emitContent(content);
                } catch (e) {
                    if (apiLogger) apiLogger.error('Error parsing trailing Ollama chunk:', { error: e, tail });
                }
            }
        } catch (error) {
            if (error.name === 'AbortError') {
                if (apiLogger) apiLogger.info('Request aborted');
                throw new Error('Request cancelled');
            }
            throw error;
        }

        return fullResponse;
    }

    async sendClaudeMessage(messages, onChunk, imageUrls, options) {
        const endpoint = this.getEndpoint();

        // Convert OpenAI format to Claude format
        const claudeMessages = this.convertToClaudeFormat(messages);

        // Attach images (if any) to the last user message using Claude's
        // content-blocks format (text + image blocks). Both data:base64
        // and http(s) URLs are supported.
        const outMessages = this.attachImagesToLastUserMessage(claudeMessages, imageUrls, 'claude');

        const requestBody = {
            model: this.config.model || 'claude-sonnet-4-20250514',
            messages: outMessages,
            max_tokens: 8192,
            stream: true
        };

        const response = await this.submitChatRequest(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': this.config.apiKey,
                'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify(requestBody),
            signal: this.abortController.signal
        }, options);

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`Claude API error: ${response.status} - ${error}`);
        }

        return await this.handleStreamResponse(response, onChunk, 'claude');
    }

    async sendKnotMessage(messages, onChunk, imageUrls, options) {
        const endpoint = this.getEndpoint();

        // Conversation mode: continue the server-side session with only the
        // current message while the session settings are unchanged and the
        // prompt stays under the reset threshold; otherwise (re)open a session
        // whose first message carries the latest system prompt + history.
        const conversationMode = this.isConversationMode();
        const backgroundKnowledge = options && typeof options.backgroundKnowledge === 'string'
            ? options.backgroundKnowledge : '';
        const mutableSystemPrompt = options && typeof options.mutableSystemPrompt === 'string'
            ? options.mutableSystemPrompt : '';
        const settingsKey = this.getConversationSettingsKey(backgroundKnowledge);
        const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
        let continueSession = false;
        let reopenReason = '';
        const resetTokens = this.getConversationResetTokens();
        if (conversationMode) {
            continueSession = !!this.conversationId
                && this.conversationKey === settingsKey
                && this.conversationPromptTokens < resetTokens
                && !!lastMsg && lastMsg.role === 'user';
            if (!continueSession) {
                if (!this.conversationId) reopenReason = 'new';
                else if (this.conversationKey !== settingsKey) reopenReason = 'settings changed';
                else if (this.conversationPromptTokens >= resetTokens) reopenReason = 'token limit';
                else reopenReason = 'other';
            }
            if (!continueSession && this.conversationId) {
                if (apiLogger) apiLogger.info('Reopening knot conversation:', {
                    settingsChanged: this.conversationKey !== settingsKey,
                    promptTokens: this.conversationPromptTokens,
                    resetTokens: resetTokens
                });
            }
            if (!continueSession) {
                this.resetConversation();
            }
        } else if (this.conversationId) {
            this.resetConversation();
        }

        // Build full context message in the same format as C# KnotProvider
        // Format: [role]: content\n for each message
        let messageContent = '';

        if (continueSession) {
            // The mutable system prompt changes between rounds; send it as part
            // of the new message so the cached prefix stays intact.
            messageContent = mutableSystemPrompt
                ? '[system]: ' + mutableSystemPrompt + '\n'
                : '';
            messageContent += lastMsg.content || '';
        } else {
            // New request/session: prepend system prompt (frontend manages context)
            const systemMessages = messages.filter(m => m.role === 'system');
            if (systemMessages.length > 0) {
                const systemContext = systemMessages.map(m => m.content).join('\n\n');
                messageContent += '[system]: ' + systemContext + '\n';
            }

            // Append all user/assistant history messages (already cleaned by getConversationContext)
            const conversationMessages = messages.filter(m => m.role !== 'system');
            for (const m of conversationMessages) {
                messageContent += '[' + m.role + ']: ' + m.content + '\n';
            }
        }

        if (!messageContent.trim()) {
            throw new Error('No message content to send');
        }

        // knot cannot fetch base64 data URIs (the server rejects the whole
        // request with "附加图片处理失败"): drop them instead of failing the
        // round, and tell the model why so it can self-correct.
        let attachedImages = Array.isArray(imageUrls) ? imageUrls.slice() : [];
        const dataUriImages = attachedImages.filter((u) => typeof u === 'string' && u.startsWith('data:'));
        if (dataUriImages.length > 0) {
            attachedImages = attachedImages.filter((u) => !(typeof u === 'string' && u.startsWith('data:')));
            messageContent = '【注意】' + dataUriImages.length + ' 张图片因 Knot 不支持 base64 数据 URI 未随消息发送，'
                + '请改用可公网访问的图片 URL，或先在页面配置 ImgBB。\n' + messageContent;
        }

        // Build chat_extra dynamically so optional fields are omitted when not
        // enabled (AGUI protocol: do not send fields the model does not support).
        const chatExtra = {
            attached_images: attachedImages,
            extra_headers: {}
        };
        // Stable prompt prefix: must not change within one conversation,
        // otherwise the server prompt cache is invalidated.
        if (backgroundKnowledge) {
            chatExtra.background_knowledge = backgroundKnowledge;
        }
        if (this.config.enableThinking) {
            chatExtra.enable_thinking = true;
        }
        if (this.config.reasoningEffort) {
            chatExtra.reasoning_effort = this.config.reasoningEffort;
        }
        if (this.config.maxContextTokens && this.config.maxContextTokens > 0) {
            chatExtra.max_context_tokens = this.config.maxContextTokens;
        }

        // Build request body in knot format.
        // Conversation mode keeps the session on the server (conversation_id)
        // so the prompt cache prefix only grows; otherwise conversation_id
        // stays empty and the frontend sends the full context every round.
        const requestBody = {
            input: {
                message: messageContent,
                conversation_id: continueSession ? this.conversationId : '',
                model: this.config.model,
                stream: !!this.config.stream,
                enable_web_search: !!this.config.enableWebSearch,
                chat_extra: chatExtra,
                temperature: 0.5
            }
        };

        const headers = {
            'Content-Type': 'application/json'
        };

        // Add authentication headers
        if (this.config.apiKey) {
            const authMode = this.config.authMode || APIClient.DEFAULT_AUTH_MODE;

            if (authMode === 'agent') {
                // Agent token mode: requires x-knot-token + X-Username
                headers['x-knot-token'] = this.config.apiKey;
                headers['X-Username'] = this.config.username || '';
                if (apiLogger) apiLogger.info('Using agent token mode with username:', { username: this.config.username });
            } else {
                // Personal token mode: uses x-knot-api-token, username is optional
                headers['x-knot-api-token'] = this.config.apiKey;

                if (this.config.username) {
                    headers['X-Username'] = this.config.username;
                    if (apiLogger) apiLogger.info('Using personal token mode with username:', { username: this.config.username });
                } else {
                    if (apiLogger) apiLogger.info('Using personal token mode without username');
                }
            }
        }

        if (apiLogger) apiLogger.debug('Request details:', {
            endpoint,
            headers: { ...headers, 'x-knot-api-token': headers['x-knot-api-token'] ? '***' : undefined },
            body: requestBody
        });

        // Debug: Log actual headers being sent (remove in production)
        if (apiLogger) apiLogger.debug('DEBUG - Actual headers:', {
            'x-knot-api-token': headers['x-knot-api-token'] ? `${headers['x-knot-api-token'].substring(0, 10)}...` : 'NOT SET',
            'x-knot-token': headers['x-knot-token'] ? `${headers['x-knot-token'].substring(0, 10)}...` : 'NOT SET',
            'X-Username': headers['X-Username'] || 'NOT SET',
            'Content-Type': headers['Content-Type']
        });

        this.knotRunInfo = {
            conversationId: '', promptTokens: 0, cachedTokens: null, cacheWriteTokens: null, runError: false,
            steps: 0, totalPromptTokens: 0, totalCachedTokens: 0, totalCacheWriteTokens: 0, completionTokens: 0
        };
        // Per-run summary for the UI (message footer): filled after the run.
        this.lastRunInfo = null;
        const sessionRound = continueSession ? this.conversationRound + 1 : 1;
        try {
            const fullResponse = await this.sendKnotRequest(endpoint, headers, requestBody, onChunk, options);
            const info = this.knotRunInfo;
            if (apiLogger) apiLogger.info('Knot run usage:', {
                continueSession: continueSession,
                promptTokens: info.promptTokens,
                cachedTokens: info.cachedTokens,
                cacheWriteTokens: info.cacheWriteTokens
            });
            this.lastRunInfo = {
                conversationMode: conversationMode,
                continueSession: continueSession,
                reopenReason: reopenReason,
                sessionRound: conversationMode ? sessionRound : 0,
                conversationId: info.conversationId,
                resetTokens: conversationMode ? resetTokens : 0,
                ...info
            };
            if (conversationMode) {
                if (info.runError || !info.conversationId) {
                    // A failed run may leave a half-written round in the
                    // server session: start over on the next request.
                    this.resetConversation();
                } else {
                    this.conversationId = info.conversationId;
                    this.conversationKey = settingsKey;
                    this.conversationRound = sessionRound;
                    if (info.promptTokens > this.conversationPromptTokens) {
                        this.conversationPromptTokens = info.promptTokens;
                    }
                }
            }
            return fullResponse;
        } catch (error) {
            // Abort or transient failure: keep the server session and its
            // cached prefix; only real API errors reopen the session.
            if (conversationMode && !this.isTransientKnotError(error)) this.resetConversation();
            throw error;
        }
    }

    async sendKnotRequest(endpoint, headers, requestBody, onChunk, options) {
        const response = await this.submitChatRequest(endpoint, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(requestBody),
            signal: this.abortController.signal
        }, options);

        // Check for HTTP errors
        if (!response.ok) {
            let errorMessage = `HTTP ${response.status}`;
            let errorText = null;
            try {
                errorText = await response.text();
            } catch (e) {
                // Body read failed; keep the HTTP status message.
            }
            if (apiLogger) apiLogger.debug('HTTP error response:', {
                status: response.status,
                body: errorText
            });
            if (errorText) {
                try {
                    const errorJson = JSON.parse(errorText);
                    if (errorJson.msg) {
                        errorMessage = `${errorJson.msg} (code: ${errorJson.code || 'unknown'})`;
                    } else {
                        errorMessage = errorText;
                    }
                } catch (e) {
                    errorMessage = errorText;
                }
            }
            const httpError = new Error(`Knot API error: ${errorMessage}`);
            httpError.knotHttpStatus = response.status;
            throw httpError;
        }

        // Check if response is a stream or an error JSON
        // Some APIs return 200 with error JSON instead of proper HTTP error codes
        const contentType = response.headers.get('content-type');
        if (apiLogger) apiLogger.debug('Response content-type:', { contentType });
        if (apiLogger) apiLogger.debug('Response status:', { status: response.status });

        if (contentType && contentType.includes('application/json')) {
            // Peek at the response to check if it's an error
            const clonedResponse = response.clone();
            try {
                const firstChunk = await clonedResponse.text();
                if (apiLogger) apiLogger.debug('First chunk received:', { chunk: firstChunk.substring(0, 200) });

                // Check if it's a complete JSON error (not a stream)
                if (firstChunk.length < 500) { // Error messages are usually short
                    try {
                        const errorJson = JSON.parse(firstChunk);
                        if (apiLogger) apiLogger.debug('Parsed JSON:', errorJson);

                        if (errorJson.code && errorJson.msg) {
                            throw new Error(`Knot API error: ${errorJson.msg} (code: ${errorJson.code})`);
                        }
                    } catch (parseError) {
                        if (apiLogger) apiLogger.debug('Not a JSON error, continue with stream processing');
                        // Not a JSON error, continue with stream processing
                    }
                }
            } catch (e) {
                if (apiLogger) apiLogger.debug('Error checking response:', e);
                // Continue with stream processing
            }
        }
        return await this.handleStreamResponse(response, onChunk, 'knot');
    }

    convertToClaudeFormat(messages) {
        // Claude doesn't support system messages in the same way
        // Extract system message if present
        const systemMessage = messages.find(m => m.role === 'system');
        const userMessages = messages.filter(m => m.role !== 'system');

        // If there's a system message, prepend it to the first user message
        if (systemMessage && userMessages.length > 0) {
            const firstUserMsg = userMessages.find(m => m.role === 'user');
            if (firstUserMsg) {
                firstUserMsg.content = `${systemMessage.content}\n\n${firstUserMsg.content}`;
            }
        }

        return userMessages;
    }

    async handleStreamResponse(response, onChunk, apiType) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let fullResponse = '';
        let fullReasoning = '';
        let buffer = '';
        // State for inline <think>...</think> extraction across chunks
        const thinkState = { inThink: false, pending: '', closeTag: '' };

        const emitContent = (content) => {
            if (!content) return;
            const { reasoning, text } = this.splitThinkFragment(content, thinkState);
            if (reasoning) {
                fullReasoning += reasoning;
                if (onChunk) onChunk(reasoning, fullReasoning, 'reasoning');
            }
            if (text) {
                fullResponse += text;
                if (onChunk) onChunk(text, fullResponse, 'text');
            }
        };

        const emitReasoning = (reasoning) => {
            if (!reasoning) return;
            fullReasoning += reasoning;
            if (onChunk) onChunk(reasoning, fullReasoning, 'reasoning');
        };

        try {
            while (true) {
                const { done, value } = await reader.read();

                if (done) {
                    break;
                }

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');

                // Keep the last incomplete line in buffer
                buffer = lines.pop() || '';

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed === 'data: [DONE]') {
                        continue;
                    }

                    if (trimmed.startsWith('data:')) {
                        try {
                            const jsonStr = trimmed.substring(5).trim();
                            const data = JSON.parse(jsonStr);

                            let content = '';
                            let reasoning = '';
                            if (apiType === 'openai') {
                                const delta = data.choices?.[0]?.delta || {};
                                content = delta.content || '';
                                // DeepSeek-R1 / o1 / many vendors: reasoning_content
                                // Some Ollama OpenAI-compat builds: reasoning
                                reasoning = delta.reasoning_content || delta.reasoning || '';
                            } else if (apiType === 'claude') {
                                if (data.type === 'content_block_delta') {
                                    const dt = data.delta || {};
                                    if (dt.type === 'thinking_delta') {
                                        reasoning = dt.thinking || '';
                                    } else {
                                        content = dt.text || '';
                                    }
                                }
                            } else if (apiType === 'knot') {
                                // Handle knot response format
                                if (apiLogger) apiLogger.debug('Received data:', data);

                                // AGUI event enum values arrive as upper-case
                                // (TEXT_MESSAGE_CONTENT / THINKING_TEXT_MESSAGE_CONTENT);
                                // normalize case for defensive matching.
                                const eventType = String(data.type || '').toUpperCase();
                                const runInfo = this.knotRunInfo;
                                if (runInfo) {
                                    const raw = data.rawEvent || {};
                                    if (raw.conversation_id) runInfo.conversationId = raw.conversation_id;
                                    if (eventType === 'STEP_FINISHED' && raw.token_usage) {
                                        // Several call_llm steps per run (tool use): the
                                        // largest prompt is the session size to watch.
                                        const u = raw.token_usage;
                                        const d = u.prompt_tokens_details || {};
                                        // Keep null when the model does not report cache
                                        // usage so the UI shows unknown instead of 0%.
                                        const hasCached = d.cached_tokens !== undefined && d.cached_tokens !== null;
                                        const hasCacheWrite = d.cache_write_tokens !== undefined && d.cache_write_tokens !== null;
                                        runInfo.steps++;
                                        runInfo.totalPromptTokens += u.prompt_tokens || 0;
                                        runInfo.totalCachedTokens += hasCached ? d.cached_tokens : 0;
                                        runInfo.totalCacheWriteTokens += hasCacheWrite ? d.cache_write_tokens : 0;
                                        runInfo.completionTokens += u.completion_tokens || 0;
                                        if ((u.prompt_tokens || 0) >= runInfo.promptTokens) {
                                            runInfo.promptTokens = u.prompt_tokens || 0;
                                            runInfo.cachedTokens = hasCached ? d.cached_tokens : null;
                                            runInfo.cacheWriteTokens = hasCacheWrite ? d.cache_write_tokens : null;
                                        }
                                    } else if (eventType === 'RUN_ERROR') {
                                        runInfo.runError = true;
                                    }
                                }
                                if (eventType === 'TEXT_MESSAGE_CONTENT') {
                                    content = data.rawEvent?.content || '';
                                    if (apiLogger) apiLogger.debug('Text content:', { content });
                                } else if (eventType === 'THINKING_TEXT_MESSAGE_CONTENT') {
                                    // Thinking stream: same rawEvent.content field,
                                    // emitted as reasoning so it never mixes into
                                    // the visible answer or saved history.
                                    reasoning = data.rawEvent?.content || '';
                                    if (apiLogger) apiLogger.debug('Thinking content:', { reasoning });
                                } else {
                                    if (apiLogger) apiLogger.debug('Non-text message type:', { type: data.type });
                                }
                            }

                            if (reasoning) emitReasoning(reasoning);
                            if (content) emitContent(content);
                        } catch (e) {
                            if (apiLogger) apiLogger.error('Error parsing stream data:', { error: e, trimmed });
                        }
                    }
                }
            }
        } catch (error) {
            if (error.name === 'AbortError') {
                if (apiLogger) apiLogger.info('Request aborted');
                throw new Error('Request cancelled');
            }
            throw error;
        }

        return fullResponse;
    }

    abort() {
        if (this.abortController) {
            this.abortController.abort();
            this.abortController = null;
        }
    }

    /**
     * Read the user-configured model list of an API type from
     * localStorage. Used as a fallback when auto-detection is
     * unavailable. Storage key: '<apiType>_model_list'.
     */
    getUserModelList(apiType) {
        try {
            const raw = localStorage.getItem(apiType + '_model_list');
            const arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr.filter(m => typeof m === 'string' && m.trim()) : [];
        } catch (e) {
            if (apiLogger) apiLogger.error('Failed to parse model list:', e);
            return [];
        }
    }

    saveUserModelList(apiType, models) {
        const list = Array.isArray(models)
            ? models.filter(m => typeof m === 'string' && m.trim())
            : [];
        localStorage.setItem(apiType + '_model_list', JSON.stringify(list));
    }

    /**
     * Resolve the Ollama base URL (e.g. http://localhost:11434) from the
     * configured endpoint, stripping any known API path suffixes. The
     * endpoint argument (optional) lets callers probe unsaved form values.
     */
    getOllamaBaseUrl(endpoint) {
        let base = (endpoint || this.config.apiEndpoint || '').trim() || 'http://localhost:11434';
        base = base.replace(/\/+$/, '');
        base = base.replace(/\/api\/chat$/i, '');
        base = base.replace(/\/api$/i, '');
        base = base.replace(/\/v1\/chat\/completions$/i, '');
        base = base.replace(/\/v1$/i, '');
        return base;
    }

    /**
     * Fetch helper with an optional timeout (AbortSignal.timeout when
     * supported), shared by the model-list auto-detection calls.
     */
    async fetchJsonWithTimeout(url, init, timeoutMs, onResponseBody) {
        const options = { ...init };
        if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
            options.signal = AbortSignal.timeout(timeoutMs);
        }
        const response = await fetch(url, options);
        let body;
        if (onResponseBody) {
            body = await response.text();
            onResponseBody(body);
        }
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} from ${url}`);
        }
        return body === undefined ? await response.json() : JSON.parse(body);
    }

    /**
     * Query a local Ollama server for installed models via GET /api/tags.
     * Returns an array of model names. Throws on network / HTTP errors so
     * callers can fall back to the user-configured model list.
     */
    async fetchOllamaModels(endpoint) {
        const base = this.getOllamaBaseUrl(endpoint);
        const data = await this.fetchJsonWithTimeout(base + '/api/tags', undefined, 5000);
        const models = (data.models || []).map(m => m.name).filter(Boolean);
        if (apiLogger) apiLogger.info('Ollama models fetched:', { count: models.length });
        return models;
    }

    /**
     * Resolve the base URL of a local OpenAI-compatible server (e.g.
     * http://localhost:11434) from the configured endpoint, stripping the
     * '/v1/chat/completions' suffix if present.
     */
    getLocalOpenAIBaseUrl(endpoint) {
        let base = (endpoint || this.config.apiEndpoint || '').trim() || 'http://localhost:11434';
        base = base.replace(/\/+$/, '');
        base = base.replace(/\/v1\/chat\/completions$/i, '');
        base = base.replace(/\/v1$/i, '');
        return base;
    }

    /**
     * Query a local OpenAI-compatible server for available models via
     * GET /v1/models (LM Studio, Ollama's OpenAI-compat endpoint, ...).
     * Returns an array of model ids. Throws on network / HTTP errors so
     * callers can fall back to the user-configured model list.
     */
    async fetchLocalOpenAIModels(endpoint) {
        const base = this.getLocalOpenAIBaseUrl(endpoint);
        const data = await this.fetchJsonWithTimeout(base + '/v1/models', undefined, 5000);
        const models = (data.data || []).map(m => m.id).filter(Boolean);
        if (apiLogger) apiLogger.info('Local OpenAI models fetched:', { count: models.length });
        return models;
    }

    /**
     * Resolve the OpenAI API base URL (e.g. https://api.openai.com/v1)
     * from the configured endpoint, stripping '/chat/completions'.
     */
    getOpenAIBaseUrl(endpoint) {
        let base = (endpoint || this.config.apiEndpoint || '').trim() || 'https://api.openai.com/v1/chat/completions';
        base = base.replace(/\/+$/, '');
        base = base.replace(/\/chat\/completions$/i, '');
        return base;
    }

    /**
     * Query the OpenAI API for available models via GET /v1/models
     * (standard OpenAI protocol). Returns an array of model ids. Throws
     * on errors so callers can fall back to the user-configured list.
     */
    async fetchOpenAIModels(endpoint, apiKey) {
        const base = this.getOpenAIBaseUrl(endpoint);
        const key = (apiKey !== undefined) ? apiKey : this.config.apiKey;
        const init = {};
        if (key) {
            init.headers = { 'Authorization': `Bearer ${key}` };
        }
        const data = await this.fetchJsonWithTimeout(base + '/models', init, 10000);
        const models = (data.data || []).map(m => m.id).filter(Boolean);
        if (apiLogger) apiLogger.info('OpenAI models fetched:', { count: models.length });
        return models;
    }

    /**
     * Resolve the Claude (Anthropic) API base URL (e.g.
     * https://api.anthropic.com/v1) from the configured endpoint,
     * stripping '/messages'.
     */
    getClaudeBaseUrl(endpoint) {
        let base = (endpoint || this.config.apiEndpoint || '').trim() || 'https://api.anthropic.com/v1/messages';
        base = base.replace(/\/+$/, '');
        base = base.replace(/\/messages$/i, '');
        return base;
    }

    /**
     * Query the Anthropic API for available models via GET /v1/models
     * (standard Anthropic protocol, same auth headers as /v1/messages).
     * Returns an array of model ids. Throws on errors so callers can
     * fall back to the user-configured list.
     */
    async fetchClaudeModels(endpoint, apiKey) {
        const base = this.getClaudeBaseUrl(endpoint);
        const key = (apiKey !== undefined) ? apiKey : this.config.apiKey;
        const headers = { 'anthropic-version': '2023-06-01' };
        if (key) {
            headers['x-api-key'] = key;
        }
        const data = await this.fetchJsonWithTimeout(base + '/models', { headers }, 10000);
        const models = (data.data || []).map(m => m.id).filter(Boolean);
        if (apiLogger) apiLogger.info('Claude models fetched:', { count: models.length });
        return models;
    }

    /**
     * Derive the model-list endpoint from the configured AGUI endpoint.
     * The fixed default is used when no /apigw prefix is available.
     */
    getKnotModelsEndpoint(endpoint) {
        const raw = (endpoint || '').trim();
        const marker = '/apigw';
        const index = raw.toLowerCase().indexOf(marker);
        if (index < 0) return APIClient.DEFAULT_KNOT_MODELS_ENDPOINT;
        return raw.substring(0, index + marker.length).replace(/\/+$/, '')
            + '/openapi/v1/agents/models/list';
    }

    /**
     * Query the Knot agent model-list API. Use eligible tier model values
     * as input.model when present, otherwise use the outer model_name.
     */
    async fetchKnotModels(options) {
        const opts = options || {};
        this.knotModelDetails = [];
        this.knotDefaultModel = '';
        this.knotSpecifiedModel = '';
        const pick = (...values) => {
            for (const value of values) {
                if (value !== undefined && value !== null) return String(value).trim();
            }
            return '';
        };
        const chatEndpoint = pick(opts.endpoint, this.config.apiEndpoint);
        const endpoint = this.getKnotModelsEndpoint(chatEndpoint);
        const token = pick(opts.token, this.config.apiKey);
        const user = pick(opts.user, this.config.username);
        const agentId = pick(opts.agentId, this.config.agentId);
        if (!token) throw new Error('Knot model list token is required (x-knot-api-token)');
        if (!user) throw new Error('Knot model list user is required (x-knot-api-user)');
        if (!agentId) throw new Error('Knot model list agent id is required (agent_id)');
        const init = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-knot-api-token': token,
                'x-knot-api-user': user
            },
            body: JSON.stringify({ agent_id: agentId })
        };
        const data = await this.fetchJsonWithTimeout(endpoint, init, 10000, opts.onResponseBody);
        if (!data || Number(data.code) !== 0) {
            const msg = data && data.msg ? String(data.msg) : 'Invalid Knot model list response';
            throw new Error('Knot model list failed: ' + msg);
        }
        const payload = data.data || {};
        const rawModels = Array.isArray(payload.models) ? payload.models : [];
        const parseWindows = values => values.map(Number)
            .filter(value => Number.isFinite(value) && value >= 1)
            .map(Math.floor);
        const getContextWindows = model => {
            const windows = parseWindows(Array.isArray(model.max_context_token_list) ? model.max_context_token_list : []);
            const costMap = model.max_context_token_cost_rate_map;
            return windows.length === 0 && costMap && typeof costMap === 'object'
                ? parseWindows(Object.keys(costMap)) : windows;
        };
        const modelsToParse = rawModels.flatMap(raw => {
            if (!raw || typeof raw !== 'object') return [];
            const tiers = Array.isArray(raw.tier_option) ? raw.tier_option.filter(tier =>
                tier && typeof tier.model === 'string' && tier.model.trim()) : [];
            if (tiers.length === 0) return [raw];
            const costMap = raw.max_context_token_cost_rate_map;
            const costKeys = costMap && typeof costMap === 'object' ? Object.keys(costMap) : [];
            return tiers.map(tier => {
                const modelName = tier.model.trim();
                const prefix = modelName + '-';
                let windows = getContextWindows(tier);
                if (windows.length === 0) {
                    windows = parseWindows(costKeys.filter(key => key.startsWith(prefix) && /^\d+$/.test(key.slice(prefix.length)))
                        .map(key => key.slice(prefix.length))).sort((a, b) => a - b);
                }
                if (windows.length === 0 && modelName === String(raw.model_name || '').trim()) {
                    windows = getContextWindows(raw);
                }
                return {
                    ...raw,
                    ...tier,
                    model_name: modelName,
                    display_name: tier.display_name,
                    desc: tier.tip || raw.desc,
                    is_support_thinking: tier.is_support_thinking,
                    reasoning_effort: Array.isArray(tier.reasoning_effort) ? tier.reasoning_effort : raw.reasoning_effort,
                    max_context_token_list: windows,
                    max_context_token_cost_rate_map: tier.max_context_token_cost_rate_map,
                    token_cost_rate: tier.token_cost_rate,
                    peak_config: tier.peak_config
                };
            });
        });
        const seen = {};
        for (const raw of modelsToParse) {
            const value = String(raw.model_name || '').trim();
            if (!value || seen[value]) continue;
            seen[value] = true;
            const rawEfforts = Array.isArray(raw.reasoning_effort) ? raw.reasoning_effort : [];
            const efforts = rawEfforts.map(entry => {
                if (typeof entry === 'string') return entry.trim();
                if (entry && (entry.name || entry.display_name)) return String(entry.name || entry.display_name).trim();
                return '';
            }).filter(Boolean);
            const windows = [...new Set(getContextWindows(raw))];
            const descParts = [];
            if (raw.desc) descParts.push(String(raw.desc).trim());
            if (raw.token_cost_rate) descParts.push('Cost x' + String(raw.token_cost_rate));
            if (raw.is_support_multimodal) descParts.push('Multimodal');
            if (raw.is_peak_time) descParts.push('Peak time');
            const label = String(raw.display_name || value).trim() || value;
            this.knotModelDetails.push({
                value: value,
                label: label,
                desc: descParts.filter(Boolean).join(' | '),
                thinking: !!raw.is_support_thinking,
                reasoningEfforts: efforts,
                contextWindows: windows,
                isOuterModel: !!raw.is_outer_model,
                isCustomModel: !!raw.is_custom_model,
                isSupportMultimodal: !!raw.is_support_multimodal,
                isRecommended: !!raw.is_recommand,
                tokenCostRate: raw.token_cost_rate || '',
                fastOption: raw.fast_option || null,
                tierOption: Array.isArray(raw.tier_option) ? raw.tier_option : [],
                peakConfig: raw.peak_config || null,
                isPeakTime: !!raw.is_peak_time,
                error: raw.error || null,
                isExternalModelRestricted: !!payload.is_external_model_restricted
            });
        }
        this.knotDefaultModel = String(payload.default_model || '').trim();
        this.knotSpecifiedModel = String(payload.specified_model || '').trim();
        const models = this.knotModelDetails.map(model => model.value);
        if (apiLogger) apiLogger.info('Knot models fetched:', { count: models.length });
        return models;
    }

    getKnotModelInfo(modelValue) {
        return this.getAvailableModels('knot').find(model => model.value === modelValue) || null;
    }

    /**
     * Knot models come only from the runtime API and user-added list.
     * No builtin model table is maintained.
     */
    getAvailableModels(apiType) {
        if (apiType !== 'knot') return [];
        const t = this.getTypeConfig('knot');
        const runtime = Array.isArray(this.knotModelDetails) ? this.knotModelDetails : [];
        const values = [];
        const byValue = {};
        const add = entry => {
            const value = typeof entry === 'string'
                ? entry.trim()
                : (entry && entry.value ? String(entry.value).trim() : '');
            if (!value || byValue[value]) return;
            const detail = typeof entry === 'string' ? {
                value: value,
                label: value,
                desc: '',
                thinking: false,
                reasoningEfforts: [],
                contextWindows: []
            } : { ...entry, value: value };
            byValue[value] = detail;
            values.push(value);
        };
        runtime.forEach(add);
        this.getUserModelList('knot').forEach(add);
        if (t.model) add(t.model);
        return values.map(value => byValue[value]);
    }
}

// Export for use in other modules
window.APIClient = APIClient;
