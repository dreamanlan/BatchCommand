/**
 * UI Controller Module
 * Manages UI interactions and updates
 */

// Create logger instance for this module
const uiLogger = window.logger ? window.logger.createLogger('UIController') : null;

class UIController {
    constructor(messageHandler, apiClient) {
        this.messageHandler = messageHandler;
        this.apiClient = apiClient;
        this.isProcessing = false;

        // Initialize marked.js for Markdown rendering
        this.initializeMarkdown();

        this.elements = {
            messagesArea: document.getElementById('messages-area'),
            editableContent: document.getElementById('editable-content'),
            sendBtn: document.getElementById('send-btn'),
            stopBtn: document.getElementById('stop-btn'),
            loadingIndicator: document.getElementById('loading-indicator'),
            apiTypeSelect: document.getElementById('api-type'),
            configBtn: document.getElementById('config-btn'),
            configModal: document.getElementById('config-modal'),
            configApiType: document.getElementById('config-api-type'),
            apiKeyInput: document.getElementById('api-key'),
            authModeSelect: document.getElementById('auth-mode'),
            authModeGroup: document.getElementById('auth-mode-group'),
            usernameInput: document.getElementById('username'),
            usernameGroup: document.getElementById('username-group'),
            apiEndpointInput: document.getElementById('api-endpoint'),
            agentIdInput: document.getElementById('agent-id'),
            agentIdGroup: document.getElementById('agent-id-group'),
            modelSelect: document.getElementById('model'),
            configModelManage: document.getElementById('config-model-manage'),
            configModelStatus: document.getElementById('config-model-status'),
            configModelAddInput: document.getElementById('config-model-add-input'),
            configModelAddBtn: document.getElementById('config-model-add-btn'),
            configModelDetectBtn: document.getElementById('config-model-detect-btn'),
            configModelCopyBtn: document.getElementById('config-model-copy-btn'),
            streamCheckbox: document.getElementById('stream-enabled'),
            streamGroup: document.getElementById('stream-group'),
            numCtxInput: document.getElementById('num-ctx'),
            numCtxGroup: document.getElementById('num-ctx-group'),
            enableWebSearchCheckbox: document.getElementById('enable-web-search'),
            webSearchGroup: document.getElementById('web-search-group'),
            conversationModeCheckbox: document.getElementById('conversation-mode'),
            conversationResetTokensInput: document.getElementById('conversation-reset-tokens'),
            conversationModeGroup: document.getElementById('conversation-mode-group'),
            conversationResetTokensGroup: document.getElementById('conversation-reset-tokens-group'),
            conversationResetTokensEffective: document.getElementById('conversation-reset-tokens-effective'),
            enableThinkingCheckbox: document.getElementById('enable-thinking'),
            thinkingGroup: document.getElementById('thinking-group'),
            reasoningEffortSelect: document.getElementById('reasoning-effort'),
            reasoningEffortGroup: document.getElementById('reasoning-effort-group'),
            maxContextTokensSelect: document.getElementById('max-context-tokens'),
            maxContextTokensGroup: document.getElementById('max-context-tokens-group'),
            contextRoundsInput: document.getElementById('context-rounds'),
            maxContextCharsInput: document.getElementById('max-context-chars'),
            maxHistoryMessagesInput: document.getElementById('max-history-messages'),
            saveBtn: document.getElementById('save-btn'),
            cancelBtn: document.getElementById('cancel-btn'),
            errorMessage: document.getElementById('error-message'),
            imageUrlsList: document.getElementById('image-urls-list'),
            addImageUrlBtn: document.getElementById('add-image-url-btn'),
            clearImageUrlsBtn: document.getElementById('clear-image-urls-btn'),
            uploadImageBtn: document.getElementById('upload-image-btn'),
            imageFileInput: document.getElementById('image-file-input'),
            imgbbUploadToggle: document.getElementById('imgbb-upload-toggle'),
            imgbbTimeSelect: document.getElementById('imgbb-time-select'),
            imgbbKeyBtn: document.getElementById('imgbb-key-btn'),
            imgbbKeyRow: document.getElementById('imgbb-key-row'),
            imgbbKeyInput: document.getElementById('imgbb-key-input'),
            imgbbKeySaveBtn: document.getElementById('imgbb-key-save-btn'),
            imgbbKeyCancelBtn: document.getElementById('imgbb-key-cancel-btn'),
            imageUploadStatus: document.getElementById('image-upload-status'),
            modelQuickBar: document.getElementById('model-quick-bar'),
            modelQuickBtn: document.getElementById('model-quick-btn'),
            modelQuickPanel: document.getElementById('model-quick-panel'),
            modelQuickListSection: document.getElementById('model-quick-list-section'),
            modelQuickList: document.getElementById('model-quick-list'),
            ollamaManageSection: document.getElementById('ollama-manage-section'),
            ollamaStatus: document.getElementById('ollama-status'),
            ollamaAddInput: document.getElementById('ollama-add-input'),
            ollamaAddBtn: document.getElementById('ollama-add-btn'),
            ollamaRefreshBtn: document.getElementById('ollama-refresh-btn'),
            quickModelCopyBtn: document.getElementById('quick-model-copy-btn'),
            modelFlyout: document.getElementById('model-flyout')
        };

        // Cached auto-detection state per local API type (ollama / local_openai)
        this._localState = {};
        this._flyoutHideTimer = null;
        this._flyoutModelValue = null;

        this.initializeEventListeners();
        this.loadExistingMessages();
        this.updateSendButtonState();
        this.updateModelQuickBar();
    }

    initializeMarkdown() {
        // Configure marked.js
        if (typeof marked !== 'undefined') {
            marked.setOptions({
                highlight: function (code, lang) {
                    if (typeof hljs !== 'undefined' && lang && hljs.getLanguage(lang)) {
                        try {
                            return hljs.highlight(code, { language: lang }).value;
                        } catch (e) {
                            if (uiLogger) uiLogger.error('Highlight error:', e);
                        }
                    }
                    return code;
                },
                breaks: true,
                gfm: true
            });
        }
        // Initialize mermaid (figures rendered after streaming completes)
        if (typeof mermaid !== 'undefined') {
            try {
                mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'loose' });
            } catch (e) {
                if (uiLogger) uiLogger.error('Mermaid init error:', e);
            }
        }

    }


    processCodeBlocks(container) {
        if (!container) return;
        if (typeof mermaid !== 'undefined') {
            const mermaidBlocks = container.querySelectorAll('pre code.language-mermaid');
            mermaidBlocks.forEach((codeEl, idx) => {
                const code = codeEl.textContent;
                const host = document.createElement('div');
                host.className = 'mermaid-rendered';
                const id = 'mmd-' + Date.now() + '-' + idx + '-' + Math.floor(Math.random() * 10000);
                mermaid.render(id, code).then(function (result) {
                    host.innerHTML = result.svg;
                }).catch(function (e) {
                    if (uiLogger) uiLogger.error('Mermaid render error:', e);
                    host.textContent = 'Mermaid render error: ' + (e && e.message ? e.message : String(e));
                });
                const pre = codeEl.closest('pre');
                if (pre && pre.parentNode) {
                    pre.parentNode.replaceChild(host, pre);
                }
            });
        }
        if (typeof DOMPurify !== 'undefined') {
            const svgBlocks = container.querySelectorAll('pre code.language-svg');
            svgBlocks.forEach(function (codeEl) {
                const raw = codeEl.textContent;
                const clean = DOMPurify.sanitize(raw, { USE_PROFILES: { svg: true, svgFilters: true } });
                const host = document.createElement('div');
                host.className = 'svg-rendered';
                host.innerHTML = clean;
                const pre = codeEl.closest('pre');
                if (pre && pre.parentNode) {
                    pre.parentNode.replaceChild(host, pre);
                }
            });
        }
    }

    renderMarkdown(content) {
        // Render Markdown to HTML
        if (typeof marked !== 'undefined') {
            try {
                return marked.parse(content);
            } catch (e) {
                if (uiLogger) uiLogger.error('Markdown parsing error:', e);
                return this.escapeHtml(content);
            }
        }
        // Fallback: escape HTML and preserve line breaks
        return this.escapeHtml(content).replace(/\n/g, '<br>');
    }

    /**
     * Lightweight text renderer for streaming display.
     * Only does HTML escaping and line-break preservation — no Markdown parsing.
     * This avoids blocking the main thread with expensive marked.parse() calls
     * on every single token, which causes the "freeze then all-at-once" effect.
     */
    renderStreamingText(content) {
        return this.escapeHtml(content).replace(/\n/g, '<br>');
    }

    /**
     * Update the assistant message's reasoning ("thinking") block.
     * Reasoning is rendered as plain pre-wrapped text (never as Markdown)
     * so it can never interfere with code-block detection in the answer.
     * The block is shown auto-expanded while streaming and auto-collapsed
     * once the answer streaming starts/finishes.
     */
    updateAssistantReasoning(messageId, reasoningText) {
        const wrapper = this.elements.messagesArea.querySelector(`[data-message-id="${messageId}"]`);
        if (!wrapper) return;
        // Reasoning display was already finalized (answer started or stream
        // ended): ignore late reasoning chunks so they cannot reopen or
        // re-create the collapsed block.
        if (wrapper.dataset.reasoningFinalized === '1') return;
        let block = wrapper.querySelector('.reasoning-block');
        if (!block) {
            block = document.createElement('details');
            block.className = 'reasoning-block';
            block.open = true; // expanded while reasoning is streaming
            const summary = document.createElement('summary');
            summary.className = 'reasoning-summary';
            summary.textContent = '💭 思考中…';
            const body = document.createElement('div');
            body.className = 'reasoning-body';
            block.appendChild(summary);
            block.appendChild(body);
            // Insert reasoning block before message-content so it appears above
            const messageContent = wrapper.querySelector('.message-content');
            if (messageContent && messageContent.parentNode) {
                messageContent.parentNode.insertBefore(block, messageContent);
            } else {
                wrapper.querySelector('.vac-message-box')?.appendChild(block);
            }
        }
        const body = block.querySelector('.reasoning-body');
        if (body) {
            body.textContent = reasoningText; // plain text only, no HTML / no Markdown
            this.scrollToBottom();
        }
    }

    /**
     * Called once the assistant starts producing its real answer (or when
     * streaming finishes). Collapses the reasoning block into an expandable
     * "thought" summary that stays with the message until the display limit
     * removes the whole wrapper. The wrapper is marked so late reasoning
     * chunks cannot reopen or re-create the block.
     */
    finalizeAssistantReasoning(messageId) {
        const wrapper = this.elements.messagesArea.querySelector(`[data-message-id="${messageId}"]`);
        if (!wrapper) return;
        wrapper.dataset.reasoningFinalized = '1';
        const block = wrapper.querySelector('.reasoning-block');
        if (!block) return;
        if (block.dataset.finalized === '1') return;
        block.dataset.finalized = '1';
        block.open = false;
        const summary = block.querySelector('.reasoning-summary');
        if (summary) summary.textContent = '💭 已思考（点击展开）';
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    getEditableText(element) {
        // Extract plain text from contenteditable div, preserving line breaks
        let text = '';
        const childNodes = element.childNodes;
        for (let i = 0; i < childNodes.length; i++) {
            const node = childNodes[i];
            if (node.nodeType === Node.TEXT_NODE) {
                text += node.textContent;
            } else if (node.nodeName === 'BR') {
                text += '\n';
            } else if (node.nodeType === Node.ELEMENT_NODE) {
                // Block-level elements (div, p) add a newline before their content
                // unless it's the first child
                if (i > 0 && (node.nodeName === 'DIV' || node.nodeName === 'P')) {
                    text += '\n';
                }
                text += this.getEditableText(node);
            }
        }
        return text;
    }

    initializeEventListeners() {
        // Input content changes
        this.elements.editableContent.addEventListener('input', () => {
            this.updateSendButtonState();
        });

        // Send button click
        this.elements.sendBtn.addEventListener('click', () => {
            this.handleSendMessage();
        });

        // Enter key to send (Shift+Enter for new line)
        this.elements.editableContent.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!this.elements.sendBtn.classList.contains('vac-send-disabled')) {
                    this.handleSendMessage();
                }
            }
        });

        // API type selector: only switch the type, the target type keeps
        // its own saved settings (loaded by the effective view)
        this.elements.apiTypeSelect.addEventListener('change', (e) => {
            this.apiClient.saveConfig({ apiType: e.target.value });
            this.closeModelQuickPanel();
            this.updateModelQuickBar();
        });

        // Stop button
        this.elements.stopBtn.addEventListener('click', () => {
            this.handleStopGeneration();
        });

        // Config button
        this.elements.configBtn.addEventListener('click', () => {
            this.showConfigModal();
        });

        // Clear history button
        const clearHistoryBtn = document.getElementById('clear-history-btn');
        if (clearHistoryBtn) {
            clearHistoryBtn.addEventListener('click', () => {
                this.handleClearHistory();
            });
        }

        // Config modal buttons
        this.elements.saveBtn.addEventListener('click', () => {
            this.saveConfiguration();
        });

        this.elements.cancelBtn.addEventListener('click', () => {
            this.hideConfigModal();
        });

        // Config API type change: reload the whole form from that type's
        // saved settings so each API type has independent configuration
        this.elements.configApiType.addEventListener('change', (e) => {
            this.updateConfigFormForType(e.target.value);
        });

        // Config modal: add a model to the user-configured list
        this.elements.configModelAddBtn.addEventListener('click', () => {
            this.handleConfigAddModel();
        });
        this.elements.configModelAddInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                this.handleConfigAddModel();
            }
        });
        // Config modal: auto-detect the model list of the selected type
        this.elements.configModelDetectBtn.addEventListener('click', () => {
            this.handleConfigAutoDetect();
        });

        this.elements.configModelCopyBtn.addEventListener('click', () => {
            this.copyModelResponse(this.elements.configApiType.value, this.elements.configModelCopyBtn);
        });
        this.elements.quickModelCopyBtn.addEventListener('click', () => {
            this.copyModelResponse(this.apiClient.getConfig().apiType, this.elements.quickModelCopyBtn);
        });

        // Model selection change (knot model-dependent options)
        this.elements.modelSelect.addEventListener('change', (e) => {
            this.updateModelDependentOptions(e.target.value);
        });

        // Auth mode change
        this.elements.authModeSelect.addEventListener('change', (e) => {
            this.updateUsernameFieldVisibility(e.target.value);
        });

        // Close modal on background click
        this.elements.configModal.addEventListener('click', (e) => {
            if (e.target === this.elements.configModal) {
                this.hideConfigModal();
            }
        });

        // Image URL rows: add first empty row and bind buttons
        this.addImageUrlRow();
        if (this.elements.addImageUrlBtn) {
            this.elements.addImageUrlBtn.addEventListener('click', () => {
                this.addImageUrlRow();
            });
        }
        if (this.elements.clearImageUrlsBtn) {
            this.elements.clearImageUrlsBtn.addEventListener('click', () => {
                this.clearImageUrls();
            });
        }

        // Local image upload: pick files, read as base64 data URIs
        if (this.elements.uploadImageBtn && this.elements.imageFileInput) {
            this.elements.uploadImageBtn.addEventListener('click', () => {
                this.elements.imageFileInput.click();
            });
            this.elements.imageFileInput.addEventListener('change', (e) => {
                this.addImageFiles(e.target.files);
                e.target.value = '';
            });
        }

        // ImgBB upload: toggle + auto-delete duration + API key management
        if (this.elements.imgbbUploadToggle) {
            this.elements.imgbbUploadToggle.addEventListener('change', () => {
                if (this.elements.imgbbUploadToggle.checked && !this.getImgbbApiKey()) {
                    this.showImgbbKeyInput();
                    this.showUploadStatus('ImgBB API key is required', true);
                }
                this.persistImgbbSettings();
            });
        }
        if (this.elements.imgbbTimeSelect) {
            this.elements.imgbbTimeSelect.addEventListener('change', () => {
                this.persistImgbbSettings();
            });
        }
        if (this.elements.imgbbKeyBtn) {
            this.elements.imgbbKeyBtn.addEventListener('click', () => {
                this.showImgbbKeyInput();
            });
        }
        if (this.elements.imgbbKeySaveBtn) {
            this.elements.imgbbKeySaveBtn.addEventListener('click', () => {
                this.saveImgbbKey();
            });
        }
        if (this.elements.imgbbKeyCancelBtn) {
            this.elements.imgbbKeyCancelBtn.addEventListener('click', () => {
                this.hideImgbbKeyInput();
            });
        }
        if (this.elements.imgbbKeyInput) {
            this.elements.imgbbKeyInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.saveImgbbKey();
                } else if (e.key === 'Escape') {
                    this.hideImgbbKeyInput();
                }
            });
        }
        this.restoreImgbbSettings();

        // Paste image (e.g. screenshot) into the message box: attach as base64
        if (this.elements.editableContent) {
            this.elements.editableContent.addEventListener('paste', (e) => {
                const files = [];
                if (e.clipboardData && e.clipboardData.items) {
                    for (const item of e.clipboardData.items) {
                        if (item.kind === 'file' && item.type.startsWith('image/')) {
                            const f = item.getAsFile();
                            if (f) files.push(f);
                        }
                    }
                }
                if (files.length > 0) {
                    e.preventDefault();
                    this.addImageFiles(files);
                }
            });
        }

        // Quick model settings panel (chat area)
        this.elements.modelQuickBtn.addEventListener('click', () => {
            this.toggleModelQuickPanel();
        });

        // Close the quick panel when clicking outside of it
        document.addEventListener('click', (e) => {
            if (!this.elements.modelQuickPanel.classList.contains('active')) return;
            if (this.elements.modelQuickPanel.contains(e.target)) return;
            if (this.elements.modelQuickBtn.contains(e.target)) return;
            this.closeModelQuickPanel();
        });

        this.elements.ollamaAddBtn.addEventListener('click', () => {
            this.handleAddLocalModel(this.apiClient.getConfig().apiType);
        });

        this.elements.ollamaAddInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                this.handleAddLocalModel(this.apiClient.getConfig().apiType);
            }
        });

        this.elements.ollamaRefreshBtn.addEventListener('click', () => {
            this.renderLocalModelList(this.apiClient.getConfig().apiType, true);
        });

        // Keep the hover flyout open while the pointer is inside it
        this.elements.modelFlyout.addEventListener('mouseenter', () => {
            clearTimeout(this._flyoutHideTimer);
        });
        this.elements.modelFlyout.addEventListener('mouseleave', () => {
            this.scheduleHideModelFlyout();
        });
        // A click inside the flyout must never close it
        this.elements.modelFlyout.addEventListener('click', () => {
            clearTimeout(this._flyoutHideTimer);
        });

        // Load current API type
        const config = this.apiClient.getConfig();
        this.elements.apiTypeSelect.value = config.apiType;
    }

    addImageUrlRow(initialValue = '', imageUrl = null) {
        if (!this.elements.imageUrlsList) return;
        const row = document.createElement('div');
        row.className = 'image-url-row';
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = 'https://... or data:image/png;base64,...';
        if (imageUrl) {
            this.setImageRowUploaded(input, initialValue, imageUrl);
        } else {
            input.value = initialValue;
        }
        // Manual edit drops a stored uploaded data URI so the typed text
        // becomes the source of truth again (e.g. pasted base64 string).
        input.addEventListener('input', () => {
            if (input.dataset.imageUrl) {
                delete input.dataset.imageUrl;
                input.classList.remove('uploaded-image');
                input.title = '';
            }
            // ImgBB mode: auto-upload a pasted/typed data URI and replace
            // the row value with the returned public URL.
            if (this.elements.imgbbUploadToggle && this.elements.imgbbUploadToggle.checked
                && this.isImageDataUri(input.value)) {
                this.convertRowDataUriToImgbb(input);
            }
        });
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'remove-btn';
        removeBtn.textContent = '\u00D7';
        removeBtn.title = 'Remove this URL';
        removeBtn.addEventListener('click', () => {
            const list = this.elements.imageUrlsList;
            if (list.children.length > 1) {
                row.remove();
            } else {
                input.value = '';
                delete input.dataset.imageUrl;
                input.classList.remove('uploaded-image');
                input.title = '';
            }
        });
        row.appendChild(input);
        row.appendChild(removeBtn);
        this.elements.imageUrlsList.appendChild(row);
    }

    /**
     * Fill an image row input with an uploaded local file: the input shows
     * the file name while the real data URI is kept in data-image-url.
     */
    setImageRowUploaded(input, fileName, dataUrl) {
        input.value = fileName;
        input.dataset.imageUrl = dataUrl;
        input.classList.add('uploaded-image');
        input.title = dataUrl.substring(0, 96) + (dataUrl.length > 96 ? '...' : '');
    }

    /**
     * Read local image files as base64 data URIs and attach them as image
     * rows. Non-image files are ignored.
     */
    addImageFiles(files) {
        if (!files || !files.length || !this.elements.imageUrlsList) return;
        const images = Array.from(files).filter((f) => f && f.type && f.type.startsWith('image/'));
        if (images.length === 0) return;
        // ImgBB mode: upload to get a public URL (for APIs that cannot
        // fetch base64 data, e.g. knot). Otherwise inline as data URI.
        if (this.elements.imgbbUploadToggle && this.elements.imgbbUploadToggle.checked) {
            this.uploadImagesToImgbb(images);
            return;
        }
        for (const file of images) {
            const reader = new FileReader();
            reader.onload = () => {
                if (reader.result) this.addUploadedImageRow(file.name, String(reader.result));
            };
            reader.readAsDataURL(file);
        }
    }

    getImgbbApiKey() {
        return (localStorage.getItem('imgbb_api_key') || '').trim();
    }

    showImgbbKeyInput() {
        if (!this.elements.imgbbKeyRow || !this.elements.imgbbKeyInput) return;
        this.elements.imgbbKeyInput.value = this.getImgbbApiKey();
        this.elements.imgbbKeyRow.hidden = false;
        this.elements.imgbbKeyInput.focus();
    }

    hideImgbbKeyInput() {
        if (!this.elements.imgbbKeyRow) return;
        this.elements.imgbbKeyRow.hidden = true;
        if (this.elements.imgbbKeyInput) this.elements.imgbbKeyInput.value = '';
    }

    saveImgbbKey() {
        if (!this.elements.imgbbKeyInput) return;
        const key = this.elements.imgbbKeyInput.value.trim();
        if (key) {
            localStorage.setItem('imgbb_api_key', key);
            this.showUploadStatus('ImgBB API key saved');
        }
        this.hideImgbbKeyInput();
    }

    persistImgbbSettings() {
        const settings = {
            enabled: !!(this.elements.imgbbUploadToggle && this.elements.imgbbUploadToggle.checked),
            hours: this.elements.imgbbTimeSelect ? this.elements.imgbbTimeSelect.value : '3600'
        };
        localStorage.setItem('imgbb_settings', JSON.stringify(settings));
    }

    restoreImgbbSettings() {
        let settings = null;
        try {
            settings = JSON.parse(localStorage.getItem('imgbb_settings') || 'null');
        } catch (e) {
            settings = null;
        }
        if (!settings) {
            // Default: ImgBB upload enabled for all API types (URL-only
            // APIs like knot cannot fetch base64 image data).
            if (this.elements.imgbbUploadToggle) {
                this.elements.imgbbUploadToggle.checked = true;
            }
            return;
        }
        if (this.elements.imgbbUploadToggle) {
            this.elements.imgbbUploadToggle.checked = !!settings.enabled;
        }
        if (this.elements.imgbbTimeSelect && settings.hours) {
            this.elements.imgbbTimeSelect.value = String(settings.hours);
        }
    }

    showUploadStatus(message, isError) {
        if (!this.elements.imageUploadStatus) return;
        this.elements.imageUploadStatus.textContent = message;
        this.elements.imageUploadStatus.classList.toggle('error', !!isError);
        clearTimeout(this._uploadStatusTimer);
        this._uploadStatusTimer = setTimeout(() => {
            this.elements.imageUploadStatus.textContent = '';
        }, isError ? 8000 : 4000);
    }

    /**
     * Upload local images to ImgBB and attach the returned public URLs as
     * image rows. Uploaded files are auto-deleted after the selected
     * duration (expiration parameter).
     */
    async uploadImagesToImgbb(files) {
        const apiKey = this.getImgbbApiKey();
        if (!apiKey) {
            this.showUploadStatus('ImgBB API key is not set (click Key)', true);
            return;
        }
        const expiration = this.elements.imgbbTimeSelect
            ? parseInt(this.elements.imgbbTimeSelect.value, 10) : 3600;
        let ok = 0;
        for (const file of files) {
            this.showUploadStatus('Uploading ' + file.name + ' to ImgBB...');
            try {
                const url = await this.uploadToImgbb(file, apiKey, expiration);
                this.addUploadedImageRow(file.name, url);
                ok++;
            } catch (e) {
                if (uiLogger) uiLogger.error('ImgBB upload failed:', e);
                this.showUploadStatus('ImgBB upload failed (' + file.name + '): ' + e.message, true);
            }
        }
        if (ok > 0) {
            this.showUploadStatus(ok + ' image(s) uploaded to ImgBB');
        }
    }

    /**
     * Upload one image to ImgBB. The payload is either a File/Blob from a
     * local pick/paste, or a raw base64 string extracted from a data URI
     * (the API accepts both).
     */
    async uploadToImgbb(payload, apiKey, expiration) {
        const form = new FormData();
        if (typeof payload === 'string') {
            form.append('image', payload);
        } else {
            form.append('image', payload, payload.name || 'image');
        }
        form.append('expiration', String(expiration || 3600));
        const resp = await fetch('https://api.imgbb.com/1/upload?key=' + encodeURIComponent(apiKey), {
            method: 'POST',
            body: form
        });
        let data = null;
        try {
            data = await resp.json();
        } catch (e) {
            data = null;
        }
        if (!resp.ok || !data || !data.success) {
            const msg = data && data.error && data.error.message ? data.error.message : ('HTTP ' + resp.status);
            throw new Error(msg);
        }
        return data.data.url;
    }

    isImageDataUri(value) {
        return /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test((value || '').trim());
    }

    /**
     * ImgBB mode: upload the data URI currently in the given image row and
     * replace it with the returned public URL (the row then shows the file
     * name like other uploaded rows).
     */
    async convertRowDataUriToImgbb(input) {
        const apiKey = this.getImgbbApiKey();
        if (!apiKey) {
            this.showUploadStatus('ImgBB API key is not set (click Key)', true);
            return;
        }
        const dataUri = input.value.trim();
        const comma = dataUri.indexOf(',');
        const base64 = dataUri.substring(comma + 1);
        const mime = dataUri.substring(5, dataUri.indexOf(';'));
        const ext = (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
        const fileName = 'pasted.' + ext;
        const expiration = this.elements.imgbbTimeSelect
            ? parseInt(this.elements.imgbbTimeSelect.value, 10) : 3600;
        this.showUploadStatus('Uploading pasted image data to ImgBB...');
        try {
            const url = await this.uploadToImgbb(base64, apiKey, expiration);
            // Replace only if the user did not edit the row meanwhile.
            if (input.value.trim() === dataUri) {
                this.setImageRowUploaded(input, fileName, url);
                this.showUploadStatus('Image data uploaded to ImgBB');
            }
        } catch (e) {
            if (uiLogger) uiLogger.error('ImgBB upload failed:', e);
            this.showUploadStatus('ImgBB upload failed: ' + e.message, true);
        }
    }

    /**
     * Append an uploaded image row, reusing the trailing empty row if any.
     */
    addUploadedImageRow(fileName, dataUrl) {
        const rows = this.elements.imageUrlsList.children;
        if (rows.length > 0) {
            const lastInput = rows[rows.length - 1].querySelector('input');
            if (lastInput && !lastInput.value && !lastInput.dataset.imageUrl) {
                this.setImageRowUploaded(lastInput, fileName, dataUrl);
                return;
            }
        }
        this.addImageUrlRow(fileName, dataUrl);
    }

    /**
     * Program API for inject.js: attach images to the next outgoing message
     * (send_message with an images array). Each entry is a data URI or an
     * http(s) URL. Data URIs go through ImgBB when the toggle is on and a
     * key is set (raw value kept on upload error); for knot the upload is
     * forced whenever a key exists and failed/unkeyed data URIs are dropped
     * (knot rejects them server-side). URLs are attached as-is. Rows carry
     * the 'agent-attachment' class so they can be removed after the message
     * is sent.
     */
    async addImageAttachments(images) {
        if (!Array.isArray(images) || images.length === 0 || !this.elements.imageUrlsList) return 0;
        // knot cannot fetch base64 data URIs (the server rejects the whole
        // request with "附加图片处理失败"): for knot, force an ImgBB upload
        // for data URIs when a key exists (toggle-independent), and drop the
        // image instead of attaching a guaranteed-to-fail value.
        const isKnot = !!(this.apiClient && this.apiClient.getConfig()
            && this.apiClient.getConfig().apiType === 'knot');
        let added = 0;
        for (const entry of images) {
            const value = typeof entry === 'string' ? entry.trim() : '';
            if (!value) continue;
            let rowValue = value;
            const rowLabel = this.attachmentLabel(value);
            const dataUri = this.isImageDataUri(value);
            const tryUpload = dataUri
                && (isKnot || (this.elements.imgbbUploadToggle && this.elements.imgbbUploadToggle.checked));
            if (tryUpload && this.getImgbbApiKey()) {
                try {
                    const comma = value.indexOf(',');
                    const expiration = this.elements.imgbbTimeSelect
                        ? parseInt(this.elements.imgbbTimeSelect.value, 10) : 3600;
                    const url = await this.uploadToImgbb(value.substring(comma + 1), this.getImgbbApiKey(), expiration);
                    rowValue = url;
                } catch (e) {
                    if (uiLogger) uiLogger.error('ImgBB attachment upload failed:', e);
                    if (isKnot) {
                        // A raw data URI would fail the whole knot request:
                        // drop the image instead of keeping it.
                        this.showUploadStatus('Image attachment dropped (ImgBB failed, knot cannot take base64 data)', true);
                        continue;
                    }
                    // Keep the raw data URI so the message still carries the image.
                }
            } else if (isKnot && dataUri) {
                // No ImgBB key: the data URI cannot reach knot either way.
                this.showUploadStatus('Image attachment dropped (no ImgBB key, knot cannot take base64 data)', true);
                continue;
            }
            this.addAgentAttachmentRow(rowLabel, rowValue);
            added++;
        }
        return added;
    }

    async prepareStrictImages(images, canProceed) {
        if (!Array.isArray(images) || images.length === 0) {
            throw new Error('Strict image preparation requires attachments');
        }
        if (typeof canProceed !== 'function') {
            throw new Error('Strict image preparation requires a send guard');
        }
        const sources = images.slice();
        const apiType = this.apiClient.getConfig().apiType;
        const apiKey = this.getImgbbApiKey();
        const uploadEnabled = apiType === 'knot'
            || !!(this.elements.imgbbUploadToggle && this.elements.imgbbUploadToggle.checked);
        const expiration = this.elements.imgbbTimeSelect
            ? parseInt(this.elements.imgbbTimeSelect.value, 10) : 3600;
        const guard = () => {
            if (canProceed() !== true || this.apiClient.getConfig().apiType !== apiType) {
                throw new Error('Strict image preparation is no longer safe');
            }
        };
        const requireUrl = (value) => {
            if (typeof value !== 'string' || !value || value !== value.trim()) {
                throw new Error('Invalid strict image URL');
            }
            let url;
            try { url = new URL(value); } catch (error) {
                throw new Error('Invalid strict image URL');
            }
            if (!['http:', 'https:'].includes(url.protocol)) {
                throw new Error('Strict image URL requires HTTP(S)');
            }
            return value;
        };
        const prepared = [];
        for (const source of sources) {
            guard();
            if (typeof source !== 'string' || !source || source !== source.trim()) {
                throw new Error('Invalid strict image source');
            }
            const dataUri = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/]+={0,2})$/i.exec(source);
            let value = source;
            if (dataUri) {
                try {
                    if (!atob(dataUri[1]).length) throw new Error('Empty image');
                } catch (error) {
                    throw new Error('Invalid image base64 payload');
                }
                if (uploadEnabled) {
                    if (!apiKey) throw new Error('Strict image upload requires an ImgBB key');
                    value = requireUrl(await this.uploadToImgbb(dataUri[1], apiKey, expiration));
                    guard();
                }
            } else {
                requireUrl(source);
            }
            prepared.push(value);
        }
        guard();
        this.apiClient.validateStrictImages([{ role: 'user', content: 'image validation' }], prepared);
        return prepared;
    }

    attachmentLabel(value) {
        if (this.isImageDataUri(value)) {
            const semi = value.indexOf(';');
            const mime = value.substring(5, semi > 5 ? semi : 5);
            const ext = (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
            return 'attachment.' + ext;
        }
        try {
            const u = new URL(value);
            const seg = decodeURIComponent(u.pathname.split('/').pop() || '');
            if (seg && seg.length <= 40) return seg;
        } catch (e) {
            // not a URL
        }
        return 'attachment';
    }

    /**
     * Append one attachment row marked 'agent-attachment' (display: label,
     * real value in data-image-url). Reuses the trailing empty row if any.
     */
    addAgentAttachmentRow(label, value) {
        if (!this.elements.imageUrlsList) return;
        const rows = this.elements.imageUrlsList.children;
        if (rows.length > 0) {
            const lastInput = rows[rows.length - 1].querySelector('input');
            if (lastInput && !lastInput.value && !lastInput.dataset.imageUrl) {
                this.setImageRowUploaded(lastInput, label, value);
                rows[rows.length - 1].classList.add('agent-attachment');
                return;
            }
        }
        this.addImageUrlRow(label, value);
        const all = this.elements.imageUrlsList.children;
        if (all.length > 0) all[all.length - 1].classList.add('agent-attachment');
    }

    /**
     * Program API for inject.js: remove all agent-added attachment rows so
     * later pushes do not resend stale images.
     */
    clearAgentAttachments() {
        if (!this.elements.imageUrlsList) return;
        this.elements.imageUrlsList.querySelectorAll('.agent-attachment').forEach((row) => row.remove());
        if (this.elements.imageUrlsList.children.length === 0) {
            this.addImageUrlRow();
        }
    }

    getImageUrls() {
        if (!this.elements.imageUrlsList) return [];
        const inputs = this.elements.imageUrlsList.querySelectorAll('input');
        const urls = [];
        inputs.forEach((el) => {
            // Uploaded rows keep the data URI in data-image-url; manual rows
            // (typed or pasted base64/URL text) use the input text itself.
            const v = (el.dataset && el.dataset.imageUrl) || (el.value || '').trim();
            if (v) urls.push(v);
        });
        return urls;
    }

    clearImageUrls() {
        if (!this.elements.imageUrlsList) return;
        this.elements.imageUrlsList.innerHTML = '';
        this.addImageUrlRow();
    }

    updateSendButtonState() {
        const content = this.elements.editableContent.textContent.trim();
        if (content && !this.isProcessing) {
            this.elements.sendBtn.classList.remove('vac-send-disabled');
        } else {
            this.elements.sendBtn.classList.add('vac-send-disabled');
        }
    }

    handleStopGeneration() {
        if (!this.isProcessing || this.elements.stopBtn.classList.contains('stop-disabled')) {
            return;
        }
        if (uiLogger) uiLogger.info('Stop button clicked, aborting request');
        this.apiClient.abort();
    }

    async handleSendMessage(strictRequest) {
        const strict = !!strictRequest && strictRequest.strictImages === true;
        const submissionState = strict ? { submitted: false } : null;
        if (this.isProcessing) {
            if (strict) throw new Error('LocalAgent is processing another request');
            return;
        }

        const currentInput = this.getEditableText(this.elements.editableContent).trim();
        const content = strict
            ? (typeof strictRequest.text === 'string' ? strictRequest.text.trim() : '')
            : currentInput;
        if (!content) {
            if (strict) throw new Error('Strict image send requires text');
            return;
        }

        let strictImages = null;
        if (strict) {
            if (typeof strictRequest.canProceed !== 'function' ||
                strictRequest.canProceed() !== true) {
                throw new Error('Strict image request is no longer safe');
            }
            if (currentInput || this.getImageUrls().length > 0) {
                throw new Error('Existing input or attachments prevent strict image send');
            }
            strictImages = Array.isArray(strictRequest.images) ? strictRequest.images.slice() : [];
            this.apiClient.validateConfig();
            this.apiClient.validateStrictImages([{ role: 'user', content }], strictImages);
        }

        // Check if API is configured
        const config = this.apiClient.getConfig();
        const requiresKey = config.apiType !== 'knot'
            && config.apiType !== 'local_openai'
            && config.apiType !== 'ollama';
        if (requiresKey && !config.apiKey) {
            if (strict) throw new Error('Please configure your API key first');
            this.showError('Please configure your API key first');
            this.showConfigModal();
            return;
        }

        this.isProcessing = true;
        this.updateSendButtonState();
        this.elements.stopBtn.classList.remove('stop-disabled');

        // Add user message
        this.messageHandler.addMessage('user', content);
        this.displayMessage('user', content);

        // Clear input
        this.elements.editableContent.textContent = '';
        this.updateSendButtonState();

        // Strict requests show loading only after submission guards pass.
        if (!strict) this.showLoading();

        let fullResponse = '';
        let assistantMessageId = null;

        try {
            // Get API type for context optimization
            const config = this.apiClient.getConfig();

            // Get conversation context (optimized for knot)
            const messages = this.messageHandler.getConversationContext(undefined, config.apiType);

            // Create assistant message placeholder
            assistantMessageId = this.createAssistantMessagePlaceholder();

            // Send to API with streaming
            fullResponse = '';
            let fullReasoning = '';
            const contextRounds = this.messageHandler.getContextConfig().contextRounds;
            const imageUrls = strict ? strictImages : this.getImageUrls();
            const sendOptions = strict ? {
                strictImages: true,
                submissionState: submissionState,
                onSubmitting: () => this.showLoading(),
                canProceed: () => {
                    return strictRequest.canProceed() === true &&
                        !this.getEditableText(this.elements.editableContent).trim() &&
                        this.getImageUrls().length === 0;
                }
            } : {};
            if (config.apiType === 'knot') {
                sendOptions.backgroundKnowledge = this.messageHandler.getBackgroundKnowledge();
                sendOptions.mutableSystemPrompt = this.messageHandler.getMutablePrompt();
            }
            await this.apiClient.sendMessage(messages, (chunk, accumulated, kind) => {
                if (kind === 'reasoning') {
                    fullReasoning = accumulated;
                    this.updateAssistantReasoning(assistantMessageId, accumulated);
                } else {
                    fullResponse = accumulated;
                    this.updateAssistantMessage(assistantMessageId, accumulated);
                }
            }, contextRounds, imageUrls, Object.keys(sendOptions).length > 0 ? sendOptions : undefined);

            // Make sure the reasoning block ends up collapsed even if no
            // answer text arrived (rare edge case).
            this.finalizeAssistantReasoning(assistantMessageId);

            // Finalize: full Markdown render + code blocks after streaming is done
            this.finalizeAssistantMessage(assistantMessageId, fullResponse);
            this.updateAssistantRunInfo(assistantMessageId, this.apiClient.lastRunInfo);

            // Save assistant response
            this.messageHandler.addMessage('assistant', fullResponse);
            if (strict) return { success: true, submitted: submissionState.submitted };

        } catch (error) {
            if (strict) {
                const failure = new Error(
                    error instanceof Error ? error.message : String(error),
                    { cause: error });
                failure.submitted = submissionState.submitted;
                failure.imageUploadStatus = submissionState.submitted
                    ? 'indeterminate' : 'failed';
                throw failure;
            }
            if (error.message === 'Request cancelled') {
                // User clicked Stop: save partial response if any
                if (uiLogger) uiLogger.info('Generation stopped by user, partial response length:', { length: fullResponse.length });
                this.finalizeAssistantReasoning(assistantMessageId);
                if (fullResponse) {
                    this.messageHandler.addMessage('assistant', fullResponse);
                    this.finalizeAssistantMessage(assistantMessageId, fullResponse);
                }

            } else {
                if (uiLogger) uiLogger.error('Error sending message:', error);
                this.showError(error.message);
                this.displayMessage('assistant', `Error: ${error.message}`);
            }
        } finally {
            this.hideLoading();
            this.isProcessing = false;
            this.elements.stopBtn.classList.add('stop-disabled');
            this.updateSendButtonState();
        }
    }

    displayMessage(role, content) {
        // Check if we need to remove old messages to maintain display limit
        const displayLimit = this.messageHandler.getContextConfig().contextRounds * 2;
        const currentVisibleMessages = this.elements.messagesArea.querySelectorAll('.vac-message-wrapper').length;

        // Remove oldest message if we exceed the display limit
        if (currentVisibleMessages >= displayLimit) {
            const oldestMessage = this.elements.messagesArea.querySelector('.vac-message-wrapper');
            if (oldestMessage) {
                oldestMessage.remove();
                if (uiLogger) uiLogger.debug('Removed oldest message from display (limit: ' + displayLimit + ')');
            }
        }

        const wrapper = document.createElement('div');
        wrapper.className = 'vac-message-wrapper';
        if (role === 'user') {
            wrapper.classList.add('user');
        }

        const box = document.createElement('div');
        box.className = 'vac-message-box';
        if (role === 'user') {
            box.classList.add('vac-offset-current');
        }

        const messageContent = document.createElement('div');
        messageContent.className = 'message-content';
        // Render Markdown for assistant messages, plain text for user messages
        if (role === 'assistant') {
            messageContent.innerHTML = this.renderMarkdown(content);
        } else {
            messageContent.classList.add('user-message');
            messageContent.textContent = content;
        }

        const messageTime = document.createElement('div');
        messageTime.className = 'message-time';
        messageTime.textContent = new Date().toLocaleTimeString();

        box.appendChild(messageContent);
        box.appendChild(messageTime);
        wrapper.appendChild(box);

        this.elements.messagesArea.appendChild(wrapper);
        this.scrollToBottom();

        if (role === 'assistant') {
            try {
                this.processCodeBlocks(messageContent);
            } catch (e) {
                if (uiLogger) uiLogger.error('Finalize codeblocks error (displayMessage):', e);
            }
        }

        return wrapper;
    }

    createAssistantMessagePlaceholder() {
        const wrapper = document.createElement('div');
        wrapper.className = 'vac-message-wrapper';
        wrapper.dataset.messageId = 'assistant-' + Date.now();

        const box = document.createElement('div');
        box.className = 'vac-message-box';

        const messageContent = document.createElement('div');
        messageContent.className = 'message-content';
        messageContent.textContent = '';

        const messageTime = document.createElement('div');
        messageTime.className = 'message-time';
        messageTime.textContent = new Date().toLocaleTimeString();

        box.appendChild(messageContent);
        box.appendChild(messageTime);
        wrapper.appendChild(box);

        this.elements.messagesArea.appendChild(wrapper);
        this.scrollToBottom();

        return wrapper.dataset.messageId;
    }

    updateAssistantMessage(messageId, content) {
        const wrapper = this.elements.messagesArea.querySelector(`[data-message-id="${messageId}"]`);
        if (wrapper) {
            const messageContent = wrapper.querySelector('.message-content');
            if (messageContent) {
                // Use lightweight text rendering during streaming to avoid
                // expensive Markdown parsing on every single token chunk
                messageContent.innerHTML = this.renderStreamingText(content);
                this.scrollToBottom();
            }
            // First real answer chunk arrived — collapse the thinking block
            this.finalizeAssistantReasoning(messageId);
        }
    }

    /**
     * Finalize an assistant message after streaming completes.
     * Re-renders with full Markdown parsing and processes code blocks.
     *
     * IMPORTANT: rawText must be the original streamed text. We cannot recover
     * it from DOM.textContent because the streaming renderer converted "\n"
     * into "<br>" tags, and textContent does not turn <br> back into "\n".
     */
    finalizeAssistantMessage(messageId, rawText) {
        if (!messageId) return;
        const wrapper = this.elements.messagesArea.querySelector(`[data-message-id="${messageId}"]`);
        if (!wrapper) return;
        const messageContent = wrapper.querySelector('.message-content');
        if (!messageContent) return;

        // Re-render with full Markdown now that streaming is done.
        // Fall back to empty string when rawText is missing (e.g. cancelled
        // before any token arrived) so we don't feed undefined to marked.
        const text = (typeof rawText === 'string') ? rawText : '';
        messageContent.innerHTML = this.renderMarkdown(text);
        this.scrollToBottom();

        // Process code blocks (mermaid, svg, etc.)
        try {
            this.processCodeBlocks(messageContent);
        } catch (e) {
            if (uiLogger) uiLogger.error('Finalize codeblocks error:', e);
        }
    }

    /**
     * Append the knot session / token usage summary after the message time:
     * a short form inline, the full breakdown in the tooltip.
     */
    updateAssistantRunInfo(messageId, info) {
        if (!messageId || !info) return;
        const wrapper = this.elements.messagesArea.querySelector(`[data-message-id="${messageId}"]`);
        if (!wrapper) return;
        const messageTime = wrapper.querySelector('.message-time');
        if (!messageTime) return;

        const k = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n || 0));
        const num = (n) => (n || 0).toLocaleString();
        const cachedKnown = info.cachedTokens !== null && info.cachedTokens !== undefined;
        const cacheWriteKnown = info.cacheWriteTokens !== null && info.cacheWriteTokens !== undefined;
        const hitPct = cachedKnown && info.promptTokens > 0
            ? Math.round(info.cachedTokens * 100 / info.promptTokens)
            : null;

        const parts = [];
        if (info.conversationMode) {
            parts.push(info.continueSession ? `S#${info.sessionRound}` : `S#1 new`);
        }
        parts.push(`in ${k(info.promptTokens)}`);
        parts.push(cachedKnown ? `hit ${hitPct}%` : 'hit n/a');
        if (info.runError) parts.push('ERR');

        const lines = [];
        if (info.conversationMode) {
            lines.push(`Session: ${info.conversationId || '(none)'}`);
            lines.push(`Round in session: ${info.sessionRound}` + (info.continueSession ? '' : ` (opened: ${info.reopenReason || 'new'})`));
            lines.push(`Reset threshold: ${num(info.resetTokens)} prompt tokens`);
        } else {
            lines.push('Session: off (full context each round)');
        }
        lines.push(`Prompt tokens: ${num(info.promptTokens)}`);
        lines.push(`Cache read: ${cachedKnown ? num(info.cachedTokens) + ' (' + hitPct + '%)' : 'n/a'}`);
        lines.push(`Cache write: ${cacheWriteKnown ? num(info.cacheWriteTokens) : 'n/a'}`);
        if (info.steps > 1) {
            lines.push(`LLM steps: ${info.steps} (total prompt ${num(info.totalPromptTokens)}, read ${num(info.totalCachedTokens)}, write ${num(info.totalCacheWriteTokens)})`);
        }
        lines.push(`Completion tokens: ${num(info.completionTokens)}`);
        if (info.runError) lines.push('Run error: yes (session will reopen)');

        let span = messageTime.querySelector('.message-run-info');
        if (!span) {
            span = document.createElement('span');
            span.className = 'message-run-info';
            messageTime.appendChild(span);
        }
        span.textContent = ' · ' + parts.join(' · ');
        span.title = lines.join('\n');
    }

    showLoading() {
        this.elements.loadingIndicator.classList.add('active');
    }

    hideLoading() {
        this.elements.loadingIndicator.classList.remove('active');
    }

    scrollToBottom() {
        this.elements.messagesArea.scrollTop = this.elements.messagesArea.scrollHeight;
    }

    loadExistingMessages() {
        const messages = this.messageHandler.messages;
        // Only display the last N rounds on the page
        // Older messages are still stored in localStorage but not displayed
        const displayLimit = this.messageHandler.getContextConfig().contextRounds * 2;
        const messagesToDisplay = messages.slice(-displayLimit);

        if (messagesToDisplay.length < messages.length) {
            if (uiLogger) uiLogger.info('Displaying last ' + messagesToDisplay.length + ' of ' + messages.length + ' messages');
        }

        messagesToDisplay.forEach(msg => {
            this.displayMessage(msg.role, msg.content);
        });
    }

    showConfigModal() {
        const config = this.apiClient.getConfig();
        this.elements.configApiType.value = config.apiType;

        // Load the saved settings of the current API type into the form
        this.updateConfigFormForType(config.apiType);

        // Load context configuration
        const contextConfig = this.messageHandler.getContextConfig();
        this.elements.contextRoundsInput.value = contextConfig.contextRounds;
        this.elements.maxContextCharsInput.value = contextConfig.maxContextChars;
        this.elements.maxHistoryMessagesInput.value = contextConfig.maxHistoryMessages;

        // Load knot conversation runtime configuration (not persisted)
        const runtimeConfig = this.apiClient.getRuntimeConfig();
        this.elements.conversationModeCheckbox.checked = !!runtimeConfig.conversationMode;
        this.elements.conversationResetTokensInput.value = runtimeConfig.conversationResetTokens;
        if (this.elements.conversationResetTokensEffective) {
            this.elements.conversationResetTokensEffective.textContent =
                '(current effective: ' + this.apiClient.getConversationResetTokens().toLocaleString() + ')';
        }

        this.elements.configModal.classList.add('active');
        this.hideError();
    }

    /**
     * Fill the config modal form with the saved settings of the given
     * API type (each type stores its settings independently).
     */
    updateConfigFormForType(apiType) {
        const t = this.apiClient.getTypeConfig(apiType);
        this.elements.apiKeyInput.value = t.apiKey || '';
        this.elements.authModeSelect.value = t.authMode || 'personal';
        this.elements.usernameInput.value = t.username || '';
        this.elements.streamCheckbox.checked = !!t.stream;
        this.elements.enableWebSearchCheckbox.checked = !!t.enableWebSearch;
        this.elements.apiEndpointInput.value = t.apiEndpoint || '';
        this.elements.agentIdInput.value = t.agentId || '';
        this.elements.numCtxInput.value = t.numCtx || APIClient.DEFAULT_OLLAMA_NUM_CTX;
        this.updateUsernameFieldVisibility(t.authMode || 'personal');
        this.updateModelOptions(apiType);
        // All supported API types now have a runtime model list.
        const isRuntimeList = ['openai', 'claude', 'knot', 'ollama', 'local_openai'].includes(apiType);
        this.elements.configModelManage.style.display = isRuntimeList ? 'block' : 'none';
        if (isRuntimeList) {
            this.updateConfigModelStatus(apiType);
        }
        this.updateKnotFields(apiType);
        // Restore the model-dependent options of the type's saved model
        this.updateModelDependentOptions(this.elements.modelSelect.value);
    }

    /**
     * Update the model manage status hint in the config modal.
     */
    updateConfigModelStatus(apiType) {
        const state = this.ensureLocalState(apiType);
        let text;
        if (state.querying) {
            text = 'Querying model list...';
        } else if (state.error) {
            text = 'Auto-detect failed: ' + state.error;
        } else if (state.fetched) {
            text = 'Auto-detected ' + (state.models || []).length + ' model(s).';
        } else {
            text = 'Model list not detected yet. Click Auto Detect or add model names.';
        }
        this.elements.configModelStatus.textContent = text;
        this.updateModelCopyButton(apiType, state, this.elements.configModelCopyBtn);
    }

    updateModelCopyButton(apiType, state, button) {
        button.hidden = apiType !== 'knot';
        button.disabled = button.hidden || state.querying || !state.responseBody;
        button.textContent = 'Copy Response';
    }

    async copyModelResponse(apiType, button) {
        const state = this.ensureLocalState(apiType);
        const body = state.responseBody;
        if (apiType !== 'knot' || state.querying || !body) return;
        let copied = false;
        try {
            await navigator.clipboard.writeText(body);
            copied = true;
        } catch {
            const field = document.createElement('textarea');
            const active = document.activeElement;
            field.value = body;
            field.readOnly = true;
            field.style.position = 'fixed';
            field.style.opacity = '0';
            document.body.appendChild(field);
            try {
                field.select();
                copied = document.execCommand('copy');
            } catch {
                copied = false;
            } finally {
                field.remove();
                if (active) active.focus();
            }
        }
        if (!button.disabled && state.responseBody === body) {
            button.textContent = copied ? 'Copied' : 'Copy Failed - Retry';
        }
    }

    /**
     * Auto-detect the model list of the type selected in the config
     * modal, using the (possibly unsaved) endpoint / key form values.
     */
    async handleConfigAutoDetect() {
        const apiType = this.elements.configApiType.value;
        const endpoint = this.elements.apiEndpointInput.value.trim();
        const apiKey = this.elements.apiKeyInput.value.trim();
        let modelOptions = null;
        if (apiType === 'knot') {
            modelOptions = {
                endpoint: endpoint,
                token: apiKey,
                user: this.elements.usernameInput.value.trim(),
                agentId: this.elements.agentIdInput.value.trim()
            };
        }
        const detection = this.autoDetectModels(apiType, endpoint, apiKey, modelOptions);
        this.updateConfigModelStatus(apiType);
        await detection;
        if (this.elements.configApiType.value !== apiType) return;
        // Keep the current dropdown selection when still available
        this.updateModelOptions(apiType, true);
        this.updateModelDependentOptions(this.elements.modelSelect.value);
        this.updateConfigModelStatus(apiType);
    }

    /**
     * Add a model name to the user-configured list of the type selected
     * in the config modal and select it in the dropdown.
     */
    handleConfigAddModel() {
        const apiType = this.elements.configApiType.value;
        const name = (this.elements.configModelAddInput.value || '').trim();
        if (!name) return;
        const list = this.apiClient.getUserModelList(apiType);
        if (!list.includes(name)) {
            list.push(name);
            this.apiClient.saveUserModelList(apiType, list);
        }
        this.elements.configModelAddInput.value = '';
        this.updateModelOptions(apiType, true);
        this.elements.modelSelect.value = name;
        this.updateConfigModelStatus(apiType);
    }

    hideConfigModal() {
        this.elements.configModal.classList.remove('active');
    }

    handleClearHistory() {
        // In-page confirmation replaces the native confirm(): the native dialog
        // blocks the renderer through CEF's synchronous JS dialog callback and
        // can stop responding after long runs.
        this.showConfirmDialog('Are you sure you want to clear all conversation history? This action cannot be undone.')
            .then(ok => {
                if (ok) this.clearHistoryNow();
            });
    }

    // Runs the actual clear-history work after the user confirmed.
    clearHistoryNow() {
        this.messageHandler.clearHistory();
        this.apiClient.resetConversation();
        this.elements.messagesArea.innerHTML = '';
        if (uiLogger) uiLogger.info('Conversation history cleared');
    }

    // In-page confirm dialog, resolves to true when confirmed.
    // window.__clearHistoryAutoConfirm lets injected automation answer it.
    showConfirmDialog(message) {
        return new Promise(resolve => {
            if (window.__clearHistoryAutoConfirm) {
                window.__clearHistoryAutoConfirm = false;
                resolve(true);
                return;
            }
            const overlay = document.createElement('div');
            overlay.className = 'config-modal active';
            const content = document.createElement('div');
            content.className = 'config-content';
            const text = document.createElement('div');
            text.textContent = message;
            text.style.margin = '0 0 20px';
            text.style.color = '#2c3e50';
            text.style.lineHeight = '1.6';
            const actions = document.createElement('div');
            actions.className = 'config-actions';
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'btn-cancel';
            cancelBtn.textContent = 'Cancel';
            const okBtn = document.createElement('button');
            okBtn.className = 'btn-save';
            okBtn.textContent = 'OK';
            actions.appendChild(cancelBtn);
            actions.appendChild(okBtn);
            content.appendChild(text);
            content.appendChild(actions);
            overlay.appendChild(content);
            document.body.appendChild(overlay);
            let done = false;
            const cleanup = result => {
                if (done) return;
                done = true;
                document.removeEventListener('keydown', onKey);
                if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
                resolve(result);
            };
            function onKey(e) {
                if (e.key === 'Escape') cleanup(false);
            }
            cancelBtn.addEventListener('click', () => cleanup(false));
            okBtn.addEventListener('click', () => cleanup(true));
            overlay.addEventListener('click', e => {
                if (e.target === overlay) cleanup(false);
            });
            document.addEventListener('keydown', onKey);
            okBtn.focus();
        });
    }


    /**
     * Update the visibility and label of the quick model chip in the chat
     * footer. The chip is only shown for API types backed by a selectable
     * model list (openai / claude / knot) or ollama (auto-detected
     * or user-configured list).
     */
    updateModelQuickBar() {
        const config = this.apiClient.getConfig();
        const supported = ['openai', 'claude', 'knot', 'ollama', 'local_openai'].includes(config.apiType);
        this.elements.modelQuickBar.classList.toggle('visible', supported);
        if (!supported) {
            this.closeModelQuickPanel();
            return;
        }
        const models = this.apiClient.getAvailableModels(config.apiType);
        const current = models.find(m => m.value === config.model);
        let label = current ? current.label : (config.model || '(model not set)');
        if (config.apiType === 'knot') {
            const parts = [];
            if (current && current.thinking && config.enableThinking) parts.push('Thinking');
            if (config.reasoningEffort) parts.push(config.reasoningEffort);
            if (config.maxContextTokens && config.maxContextTokens > 0) {
                parts.push(this.formatContextTokens(config.maxContextTokens));
            }
            if (parts.length > 0) label += ' \u00B7 ' + parts.join(' \u00B7 ');
        }
        this.elements.modelQuickBtn.textContent = label;
    }

    toggleModelQuickPanel() {
        const panel = this.elements.modelQuickPanel;
        if (panel.classList.contains('active')) {
            this.closeModelQuickPanel();
        } else {
            this.renderModelQuickPanel();
            panel.classList.add('active');
        }
    }

    closeModelQuickPanel() {
        this.elements.modelQuickPanel.classList.remove('active');
        this.hideModelFlyout();
    }

    renderModelQuickPanel() {
        // Always start from the model list without a hover flyout
        this.hideModelFlyout();
        const config = this.apiClient.getConfig();
        this.renderLocalModelList(config.apiType);
    }

    /**
     * Get (or create) the auto-detection state of an API type.
     */
    ensureLocalState(apiType) {
        if (!this._localState[apiType]) {
            // models: null = never queried
            this._localState[apiType] = { models: null, fetched: false, error: '', querying: false };
        }
        return this._localState[apiType];
    }

    /**
     * Query the model list of an API type via its standard protocol.
     * Knot uses the dedicated model-list endpoint; optional values let
     * callers probe unsaved form values.
     */
    async fetchModelsForType(apiType, endpoint, apiKey, modelOptions) {
        if (apiType === 'knot') return await this.apiClient.fetchKnotModels(modelOptions || {});
        if (apiType === 'ollama') return await this.apiClient.fetchOllamaModels(endpoint);
        if (apiType === 'local_openai') return await this.apiClient.fetchLocalOpenAIModels(endpoint);
        if (apiType === 'openai') return await this.apiClient.fetchOpenAIModels(endpoint, apiKey);
        if (apiType === 'claude') return await this.apiClient.fetchClaudeModels(endpoint, apiKey);
        return [];
    }

    /**
     * Shared auto-detection core: queries the model list of an API type
     * and stores the result (or error) in the per-type state cache used
     * by both the quick panel and the config modal.
     *
     * The detected list (plus the user-configured list) is the full model
     * list: when the selected model is no longer in it (e.g. the vendor
     * retired it), the selection switches to the server-preferred model
     * or the first available model.
     */
    async autoDetectModels(apiType, endpoint, apiKey, modelOptions) {
        const state = this.ensureLocalState(apiType);
        state.models = [];
        state.fetched = false;
        state.error = '';
        state.responseBody = '';
        state.querying = true;
        if (apiType === 'knot') {
            modelOptions = { ...modelOptions, onResponseBody: body => { state.responseBody = body; } };
        }
        try {
            state.models = await this.fetchModelsForType(apiType, endpoint, apiKey, modelOptions);
            state.fetched = true;
        } catch (e) {
            if (uiLogger) uiLogger.warn('Model auto-detect failed:', e);
            state.error = (e && e.message) ? e.message : String(e);
        }
        state.querying = false;
        // Auto-switch when the selected model was retired or missing
        if (state.fetched && state.models.length > 0) {
            const t = this.apiClient.getTypeConfig(apiType);
            const custom = this.apiClient.getUserModelList(apiType);
            const full = [];
            state.models.concat(custom).forEach(name => {
                if (name && !full.includes(name)) full.push(name);
            });
            const preferred = apiType === 'knot'
                ? (this.apiClient.knotSpecifiedModel || this.apiClient.knotDefaultModel || '')
                : '';
            const target = full.includes(preferred) ? preferred : full[0];
            if (full.length > 0 && (!t.model || !full.includes(t.model))) {
                if (uiLogger) uiLogger.info('Selected model unavailable, switching:', { from: t.model, to: target });
                this.apiClient.setModelForType(apiType, target);
            }
        }
    }

    /**
     * Render the runtime model list of an API type. Auto-detects models
     * on first open (or when forceFetch is true); on failure falls back
     * only to the user-configured list. No builtin model table is used.
     */
    async renderLocalModelList(apiType, forceFetch) {
        const state = this.ensureLocalState(apiType);
        if (forceFetch === true || !state.fetched) {
            this.elements.ollamaManageSection.style.display = 'block';
            const detection = this.autoDetectModels(apiType);
            this.renderLocalModelItems(apiType);
            await detection;
            if (this.apiClient.getConfig().apiType === apiType) this.renderLocalModelItems(apiType);
            return;
        }
        this.renderLocalModelItems(apiType);
    }

    renderLocalModelItems(apiType) {
        const config = this.apiClient.getConfig();
        const state = this.ensureLocalState(apiType);
        const custom = this.apiClient.getUserModelList(apiType);
        const fetched = (state.models || []).slice();
        const knotInfo = {};
        if (apiType === 'knot') {
            this.apiClient.getAvailableModels('knot').forEach(model => { knotInfo[model.value] = model; });
        }
        const title = this.elements.modelQuickListSection.querySelector('.model-quick-section-title');
        const titles = {
            knot: 'Knot Models',
            ollama: 'Ollama Models',
            local_openai: 'Local Models',
            openai: 'OpenAI Models',
            claude: 'Claude Models'
        };
        title.textContent = titles[apiType] || 'Models';
        const list = this.elements.modelQuickList;
        list.innerHTML = '';

        const seen = [];
        const addItem = (name, removable) => {
            if (seen.includes(name)) return;
            seen.push(name);
            const info = knotInfo[name];
            const row = document.createElement('div');
            row.className = 'model-quick-item-row';
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'model-quick-item' + (name === config.model ? ' active' : '');
            btn.textContent = (info && info.label) || name;
            btn.title = (info && info.desc) || 'Use this model';
            btn.addEventListener('click', () => {
                // Clicking a model selects it and closes the panel
                this.apiClient.saveConfig({ model: name });
                this.updateModelQuickBar();
                this.closeModelQuickPanel();
            });
            row.appendChild(btn);
            if (this.modelHasQuickOptions(apiType, name)) {
                row.addEventListener('mouseenter', () => {
                    this.showModelFlyout(name, row);
                });
                row.addEventListener('mouseleave', () => {
                    this.scheduleHideModelFlyout();
                });
            }
            if (removable) {
                const rm = document.createElement('button');
                rm.type = 'button';
                rm.className = 'model-item-remove';
                rm.textContent = '\u00D7';
                rm.title = 'Remove from custom list';
                rm.addEventListener('click', () => {
                    const updated = this.apiClient.getUserModelList(apiType).filter(m => m !== name);
                    this.apiClient.saveUserModelList(apiType, updated);
                    this.renderLocalModelItems(apiType);
                });
                row.appendChild(rm);
            }
            list.appendChild(row);
        };

        fetched.forEach(name => addItem(name, false));
        custom.forEach(name => addItem(name, !fetched.includes(name)));

        if (seen.length === 0) {
            const hint = document.createElement('div');
            hint.className = 'model-quick-hint';
            hint.textContent = 'No models yet. Click Auto Detect or add model names below.';
            list.appendChild(hint);
        }

        if (state.querying) {
            this.elements.ollamaStatus.textContent = 'Querying model list...';
        } else if (state.error) {
            this.elements.ollamaStatus.textContent =
                'Auto-detect failed: ' + state.error + ' Add model names manually below.';
        } else if (!state.fetched) {
            this.elements.ollamaStatus.textContent =
                'Model list not detected yet. Click Auto Detect or add model names below.';
        } else {
            this.elements.ollamaStatus.textContent =
                'Auto-detected ' + fetched.length + ' model(s).';
        }
        this.updateModelCopyButton(apiType, state, this.elements.quickModelCopyBtn);
    }

    /**
     * Add a model name to the custom list of an API type and select it
     * for use.
     */
    handleAddLocalModel(apiType) {
        const name = (this.elements.ollamaAddInput.value || '').trim();
        if (!name) return;
        const list = this.apiClient.getUserModelList(apiType);
        if (!list.includes(name)) {
            list.push(name);
            this.apiClient.saveUserModelList(apiType, list);
        }
        this.elements.ollamaAddInput.value = '';
        this.apiClient.saveConfig({ model: name });
        this.updateModelQuickBar();
        this.closeModelQuickPanel();
    }

    /**
     * Whether a model has quick options to configure (knot models
     * with thinking support, reasoning efforts or context windows).
     */
    modelHasQuickOptions(apiType, modelValue) {
        if (apiType !== 'knot') return false;
        const models = this.apiClient.getAvailableModels('knot');
        const model = models.find(m => m.value === modelValue);
        if (!model) return false;
        return !!(model.thinking
            || (Array.isArray(model.reasoningEfforts) && model.reasoningEfforts.length > 0)
            || (Array.isArray(model.contextWindows) && model.contextWindows.length > 0));
    }

    /**
     * Show the hover flyout with the given model's options, vertically
     * aligned with the hovered row (fixed positioning relative to the
     * viewport so the panel's scrolling does not clip it).
     */
    showModelFlyout(modelValue, row) {
        clearTimeout(this._flyoutHideTimer);
        this.renderFlyoutContent(modelValue);
        const flyout = this.elements.modelFlyout;
        flyout.classList.add('active');
        const rowRect = row.getBoundingClientRect();
        const panelRect = this.elements.modelQuickPanel.getBoundingClientRect();
        const left = panelRect.right + 8;
        let top = rowRect.top;
        const maxTop = window.innerHeight - flyout.offsetHeight - 8;
        if (maxTop > 0) top = Math.min(Math.max(top, 8), maxTop);
        flyout.style.left = left + 'px';
        flyout.style.top = top + 'px';
    }

    scheduleHideModelFlyout() {
        clearTimeout(this._flyoutHideTimer);
        // Small delay so moving the pointer from row to flyout keeps it open
        this._flyoutHideTimer = setTimeout(() => this.hideModelFlyout(), 150);
    }

    hideModelFlyout() {
        clearTimeout(this._flyoutHideTimer);
        this.elements.modelFlyout.classList.remove('active');
    }

    /**
     * Build the flyout content for a model: title, Thinking toggle (when
     * supported), Context list and Effort list with check marks on the
     * active entries. Reads/writes that model's own saved settings.
     */
    renderFlyoutContent(modelValue) {
        // Remember which model the flyout currently shows (for in-place
        // check mark updates that must not change the selected model)
        this._flyoutModelValue = modelValue;
        const config = this.apiClient.getConfig();
        const ms = this.apiClient.getModelSettings(config.apiType, modelValue);
        const models = this.apiClient.getAvailableModels('knot');
        const model = models.find(m => m.value === modelValue) || null;
        const flyout = this.elements.modelFlyout;
        flyout.innerHTML = '';

        const title = document.createElement('div');
        title.className = 'model-flyout-title';
        title.textContent = (model && model.label) || modelValue;
        flyout.appendChild(title);

        const supportsThinking = !!(model && model.thinking);
        const efforts = (model && Array.isArray(model.reasoningEfforts)) ? model.reasoningEfforts : [];
        const windows = (model && Array.isArray(model.contextWindows)) ? model.contextWindows : [];

        // Thinking toggle (only for models that support it)
        if (supportsThinking) {
            const label = document.createElement('label');
            label.className = 'model-quick-toggle';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = !!ms.enableThinking;
            cb.addEventListener('change', () => {
                this.apiClient.setModelSettings(config.apiType, modelValue, { enableThinking: cb.checked });
                this.updateModelQuickBar();
            });
            label.appendChild(cb);
            label.appendChild(document.createTextNode('Thinking'));
            flyout.appendChild(label);
        }

        // Context window: Default (do not send) + model-specific options
        if (windows.length > 0) {
            flyout.appendChild(this.createFlyoutSectionTitle('Context'));
            const list = document.createElement('div');
            list.className = 'model-flyout-list';
            const items = [{ value: '0', label: 'Default' }].concat(windows.map(w => ({
                value: String(w),
                label: this.formatContextTokens(w)
            })));
            const saved = String(ms.maxContextTokens || 0);
            items.forEach(item => {
                list.appendChild(this.createFlyoutItem(item.label, 'context', item.value, item.value === saved, () => {
                    this.apiClient.setModelSettings(config.apiType, modelValue, { maxContextTokens: parseInt(item.value, 10) || 0 });
                    this.updateModelQuickBar();
                    this.refreshFlyoutActiveStates();
                }));
            });
            flyout.appendChild(list);
        }

        // Reasoning effort: Default (not set) + model-specific options
        if (efforts.length > 0) {
            flyout.appendChild(this.createFlyoutSectionTitle('Effort'));
            const list = document.createElement('div');
            list.className = 'model-flyout-list';
            const items = [{ value: '', label: 'Default' }].concat(efforts.map(level => ({
                value: level,
                label: level
            })));
            const saved = ms.reasoningEffort || '';
            items.forEach(item => {
                list.appendChild(this.createFlyoutItem(item.label, 'effort', item.value, item.value === saved, () => {
                    this.apiClient.setModelSettings(config.apiType, modelValue, { reasoningEffort: item.value });
                    this.updateModelQuickBar();
                    this.refreshFlyoutActiveStates();
                }));
            });
            flyout.appendChild(list);
        }
    }

    /**
     * Update the check marks in the flyout after an option click without
     * rebuilding the DOM — rebuilding removes the element under the
     * pointer, which can disturb the hover state and close the flyout.
     */
    refreshFlyoutActiveStates() {
        if (!this._flyoutModelValue) return;
        const config = this.apiClient.getConfig();
        const ms = this.apiClient.getModelSettings(config.apiType, this._flyoutModelValue);
        this.elements.modelFlyout.querySelectorAll('.model-flyout-item').forEach(btn => {
            let active = false;
            if (btn.dataset.group === 'context') {
                active = btn.dataset.value === String(ms.maxContextTokens || 0);
            } else if (btn.dataset.group === 'effort') {
                active = btn.dataset.value === (ms.reasoningEffort || '');
            }
            btn.classList.toggle('active', active);
        });
    }

    createFlyoutSectionTitle(text) {
        const el = document.createElement('div');
        el.className = 'model-quick-section-title model-flyout-section-title';
        el.textContent = text;
        return el;
    }

    createFlyoutItem(text, group, value, active, onClick) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'model-flyout-item' + (active ? ' active' : '');
        btn.dataset.group = group;
        btn.dataset.value = value;
        const label = document.createElement('span');
        label.textContent = text;
        const check = document.createElement('span');
        check.className = 'check';
        check.textContent = '\u2713';
        btn.appendChild(label);
        btn.appendChild(check);
        btn.addEventListener('click', onClick);
        return btn;
    }

    formatContextTokens(tokens) {
        if (tokens >= 1000000 && tokens % 1000000 === 0) return (tokens / 1000000) + 'M';
        if (tokens >= 1000 && tokens % 1000 === 0) return (tokens / 1000) + 'K';
        return String(tokens);
    }

    /**
     * Populate the config modal model dropdown. Knot uses runtime
     * metadata only; all other types use the merged list of
     * auto-detected and user-configured models. When preferCurrent
     * is true the current dropdown selection is kept if still present.
     */
    updateModelOptions(apiType, preferCurrent) {
        const config = this.apiClient.getTypeConfig(apiType);
        const select = this.elements.modelSelect;
        const prevSelected = preferCurrent ? select.value : '';
        select.innerHTML = '';
        const values = [];

        if (apiType === 'knot') {
            const models = this.apiClient.getAvailableModels('knot');
            if (models.length === 0) {
                const option = document.createElement('option');
                option.value = '';
                option.textContent = '(no models yet - detect or add below)';
                select.appendChild(option);
                return;
            }
            models.forEach(model => {
                const option = document.createElement('option');
                option.value = model.value;
                option.textContent = model.label;
                option.title = model.desc || '';
                select.appendChild(option);
                values.push(model.value);
            });
        } else {
            // Full model list: auto-detected models + user-configured
            // models (nothing else - retired models disappear from here)
            const state = this.ensureLocalState(apiType);
            const detected = state.models || [];
            const custom = this.apiClient.getUserModelList(apiType);
            const merged = [];
            detected.concat(custom).forEach(name => {
                if (name && !merged.includes(name)) merged.push(name);
            });
            if (merged.length === 0) {
                const option = document.createElement('option');
                option.value = '';
                option.textContent = '(no models yet - detect or add below)';
                select.appendChild(option);
                return;
            }
            merged.forEach(name => {
                const option = document.createElement('option');
                option.value = name;
                option.textContent = name;
                select.appendChild(option);
                values.push(name);
            });
        }

        // Selection priority: current selection > saved model > first
        if (values.includes(prevSelected)) {
            select.value = prevSelected;
        } else if (values.includes(config.model)) {
            select.value = config.model;
        } else if (values.length > 0) {
            select.value = values[0];
        }
    }

    updateKnotFields(apiType) {
        // Show knot-specific fields only for knot
        if (apiType === 'knot') {
            this.elements.authModeGroup.style.display = 'block';
            this.elements.usernameGroup.style.display = 'block';
            this.elements.agentIdGroup.style.display = 'block';
            this.elements.streamGroup.style.display = 'block';
            this.elements.webSearchGroup.style.display = 'block';
            this.elements.conversationModeGroup.style.display = 'block';
            this.elements.conversationResetTokensGroup.style.display = 'block';
            this.elements.thinkingGroup.style.display = 'block';
            this.elements.reasoningEffortGroup.style.display = 'block';
            this.elements.maxContextTokensGroup.style.display = 'block';
            this.elements.numCtxGroup.style.display = 'none';
        } else {
            this.elements.authModeGroup.style.display = 'none';
            this.elements.usernameGroup.style.display = 'none';
            this.elements.agentIdGroup.style.display = 'none';
            this.elements.streamGroup.style.display = 'none';
            this.elements.webSearchGroup.style.display = 'none';
            this.elements.conversationModeGroup.style.display = 'none';
            this.elements.conversationResetTokensGroup.style.display = 'none';
            this.elements.thinkingGroup.style.display = 'none';
            this.elements.reasoningEffortGroup.style.display = 'none';
            this.elements.maxContextTokensGroup.style.display = 'none';
            this.elements.numCtxGroup.style.display = (apiType === 'ollama') ? 'block' : 'none';
        }
    }

    // Update model-dependent fields (thinking toggle, reasoning effort options,
    // context window options) based on the selected knot model.
    // Each model keeps its own saved settings.
    updateModelDependentOptions(modelValue) {
        const apiType = this.elements.configApiType.value;
        if (apiType !== 'knot') return;
        const ms = this.apiClient.getModelSettings(apiType, modelValue);
        const models = this.apiClient.getAvailableModels('knot');
        const model = models.find(m => m.value === modelValue) || null;

        // Thinking toggle: only models with thinking=true
        const supportsThinking = !!(model && model.thinking);
        this.elements.thinkingGroup.style.display = supportsThinking ? 'block' : 'none';
        if (supportsThinking) {
            this.elements.enableThinkingCheckbox.checked = !!ms.enableThinking;
        }

        // Reasoning effort dropdown: rebuild options from model.reasoningEfforts
        const efforts = (model && Array.isArray(model.reasoningEfforts)) ? model.reasoningEfforts : [];
        if (efforts.length > 0) {
            this.elements.reasoningEffortSelect.innerHTML = '';
            efforts.forEach(level => {
                const option = document.createElement('option');
                option.value = level;
                option.textContent = level;
                this.elements.reasoningEffortSelect.appendChild(option);
            });
            // Restore this model's saved effort when valid, otherwise pick first
            this.elements.reasoningEffortSelect.value =
                efforts.includes(ms.reasoningEffort) ? ms.reasoningEffort : efforts[0];
            this.elements.reasoningEffortGroup.style.display = 'block';
        } else {
            this.elements.reasoningEffortGroup.style.display = 'none';
        }

        // Context window dropdown: rebuild options from model.contextWindows
        const windows = (model && Array.isArray(model.contextWindows)) ? model.contextWindows : [];
        if (windows.length > 0) {
            this.elements.maxContextTokensSelect.innerHTML = '';
            const zeroOption = document.createElement('option');
            zeroOption.value = '0';
            zeroOption.textContent = '0 (do not send)';
            this.elements.maxContextTokensSelect.appendChild(zeroOption);
            windows.forEach(w => {
                const option = document.createElement('option');
                option.value = String(w);
                option.textContent = String(w);
                this.elements.maxContextTokensSelect.appendChild(option);
            });
            // Restore this model's saved value when present, otherwise default 0
            const saved = ms.maxContextTokens > 0 ? String(ms.maxContextTokens) : '0';
            this.elements.maxContextTokensSelect.value =
                windows.some(w => String(w) === saved) ? saved : '0';
            this.elements.maxContextTokensGroup.style.display = 'block';
        } else {
            this.elements.maxContextTokensGroup.style.display = 'none';
        }
    }

    updateUsernameFieldVisibility(authMode) {
        // Update username field label and requirement based on auth mode
        const usernameLabel = this.elements.usernameGroup.querySelector('label');
        const usernameHint = this.elements.usernameGroup.querySelector('small');

        if (authMode === 'agent') {
            usernameLabel.textContent = 'Username (Required):';
            usernameHint.textContent = 'Required for agent token mode and Knot model detection.';
        } else {
            usernameLabel.textContent = 'Username (Required for Knot model detection):';
            usernameHint.textContent = 'Required for Knot model detection; optional for chat requests.';
        }
    }

    saveConfiguration() {
        const apiType = this.elements.configApiType.value;
        const apiKey = this.elements.apiKeyInput.value.trim();
        const authMode = this.elements.authModeSelect.value;
        const username = this.elements.usernameInput.value.trim();
        const apiEndpoint = this.elements.apiEndpointInput.value.trim();
        const agentId = this.elements.agentIdInput ? this.elements.agentIdInput.value.trim() : '';
        // Read model from the runtime list
        const model = this.elements.modelSelect.value;
        const contextRounds = parseInt(this.elements.contextRoundsInput.value, 10);
        const maxContextChars = parseInt(this.elements.maxContextCharsInput.value, 10);
        const maxHistoryMessages = parseInt(this.elements.maxHistoryMessagesInput.value, 10);

        // API key is optional for knot, local_openai and ollama
        if (apiType !== 'knot' && apiType !== 'local_openai' && apiType !== 'ollama' && !apiKey) {
            this.showError('API key is required');
            return;
        }

        // local_openai/ollama endpoint is optional: defaults to http://localhost:11434
        // and the proper suffix is appended automatically when missing.

        // Username is required for Knot model-list detection.
        if (apiType === 'knot' && !username) {
            this.showError('Username is required for Knot model detection');
            return;
        }

        // knot requires either an endpoint or an agent id
        if (apiType === 'knot' && !apiEndpoint && !agentId) {
            this.showError('For knot, either API endpoint or agent id must be specified');
            return;
        }

        // Validate context configuration
        if (isNaN(contextRounds) || contextRounds < 1 || contextRounds > 50) {
            this.showError('Context rounds must be between 1 and 50');
            return;
        }

        if (isNaN(maxContextChars) || maxContextChars < 1024 || maxContextChars > 1048576) {
            this.showError('Max context characters must be between 1024 and 1048576');
            return;
        }

        if (isNaN(maxHistoryMessages) || maxHistoryMessages < 10 || maxHistoryMessages > 200) {
            this.showError('Max history messages must be between 10 and 200');
            return;
        }

        const stream = this.elements.streamCheckbox.checked;
        const enableWebSearch = this.elements.enableWebSearchCheckbox.checked;
        const conversationMode = this.elements.conversationModeCheckbox.checked;
        const conversationResetTokensRaw = parseInt(this.elements.conversationResetTokensInput.value, 10);
        // 0 = auto threshold from the model context window, otherwise 10000..1000000
        if (apiType === 'knot' && (isNaN(conversationResetTokensRaw) || (conversationResetTokensRaw !== 0
            && (conversationResetTokensRaw < 10000 || conversationResetTokensRaw > 1000000)))) {
            this.showError('Session reset prompt tokens must be 0 (auto) or between 10000 and 1000000');
            return;
        }
        const conversationResetTokens = isNaN(conversationResetTokensRaw) ? 0 : conversationResetTokensRaw;
        const enableThinking = this.elements.enableThinkingCheckbox.checked;
        const reasoningEffort = this.elements.reasoningEffortSelect.value;
        const maxContextTokensRaw = parseInt(this.elements.maxContextTokensSelect.value, 10);
        const maxContextTokens = (isNaN(maxContextTokensRaw) || maxContextTokensRaw < 0) ? 0 : maxContextTokensRaw;
        const config = {
            apiType: apiType,
            apiKey: apiKey,
            authMode: authMode,
            username: username,
            stream: stream,
            enableWebSearch: enableWebSearch,
            enableThinking: enableThinking,
            reasoningEffort: reasoningEffort,
            maxContextTokens: maxContextTokens,
            apiEndpoint: apiEndpoint,
            agentId: agentId,
            model: model
        };

        // Ollama context window: sent as options.num_ctx so long system
        // prompts are not truncated by Ollama's small default window.
        if (apiType === 'ollama') {
            const numCtxRaw = parseInt(this.elements.numCtxInput.value, 10);
            if (isNaN(numCtxRaw) || numCtxRaw < 1024 || numCtxRaw > 1048576) {
                this.showError('Context window must be between 1024 and 1048576');
                return;
            }
            config.numCtx = numCtxRaw;
        }

        this.apiClient.saveConfig(config);
        if (apiType === 'knot') {
            this.apiClient.knotModelDetails = [];
            this.apiClient.knotDefaultModel = '';
            this.apiClient.knotSpecifiedModel = '';
            delete this._localState.knot;
        }
        this.elements.apiTypeSelect.value = apiType;

        // Save context configuration
        this.messageHandler.setContextConfig({
            contextRounds: contextRounds,
            maxContextChars: maxContextChars,
            maxHistoryMessages: maxHistoryMessages
        });

        // Save knot conversation runtime configuration (not persisted)
        this.apiClient.setRuntimeConfig({
            conversationMode: conversationMode,
            conversationResetTokens: conversationResetTokens
        });

        if (uiLogger) uiLogger.info('Configuration saved:', {
            api: config,
            context: { contextRounds, maxContextChars, maxHistoryMessages },
            runtime: { conversationMode, conversationResetTokens }
        });

        this.hideConfigModal();
        this.updateModelQuickBar();
        this.showSuccess('Configuration saved successfully');
    }

    showError(message) {
        this.elements.errorMessage.textContent = message;
        this.elements.errorMessage.classList.add('active');
    }

    hideError() {
        this.elements.errorMessage.classList.remove('active');
    }

    showSuccess(message) {
        // Could implement a success toast notification here
        if (uiLogger) uiLogger.info('Success:', { message });
    }
}

// Export for use in other modules
window.UIController = UIController;
