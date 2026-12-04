/**
 * Main Entry Point
 * Initializes the application
 */

// Create logger instance for this module
const mainLogger = window.logger ? window.logger.createLogger('Main') : null;

(function () {
    'use strict';

    // Wait for DOM to be ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    function init() {
        if (mainLogger) mainLogger.info('Initializing...');

        // Create instances
        const apiClient = new APIClient();
        const messageHandler = new MessageHandler();
        const uiController = new UIController(messageHandler, apiClient);

        // Expose messageHandler globally so the inject panel's "Keep DSL"
        // toggle (panel.js) can call messageHandler.setKeepMetaDslLines(on).
        window.messageHandler = messageHandler;

        // Expose API for inject.js PageAdapter compatibility
        window.AgentLLM = {
            apiClient: apiClient,
            messageHandler: messageHandler,
            uiController: uiController,

            // PageAdapter compatible methods
            sendMessage: function (text) {
                const editableContent = document.getElementById('editable-content');
                if (editableContent) {
                    editableContent.textContent = text;
                    // Trigger send
                    setTimeout(() => {
                        uiController.handleSendMessage();
                    }, 100);
                }
            },

            sendStrictImageMessage: async function (request, canProceed) {
                if (!request || typeof request.text !== 'string' || !request.text.trim() ||
                    !Array.isArray(request.images) || request.images.length === 0 ||
                    typeof canProceed !== 'function') {
                    throw new Error('Invalid strict image message request');
                }
                const text = request.text;
                const sources = request.images.slice();
                const guard = () => {
                    if (canProceed() !== true || uiController.isProcessing ||
                        uiController.getEditableText(uiController.elements.editableContent).trim() ||
                        uiController.getImageUrls().length > 0) {
                        throw new Error('LocalAgent strict image send is no longer safe');
                    }
                    return true;
                };
                guard();
                apiClient.validateConfig();
                const images = await uiController.prepareStrictImages(sources, guard);
                guard();
                return await uiController.handleSendMessage({
                    strictImages: true,
                    text: text,
                    images: images,
                    canProceed: canProceed
                });
            },

            getLastResponse: function () {
                const lastMsg = messageHandler.getLastMessage();
                return lastMsg && lastMsg.role === 'assistant' ? lastMsg.content : null;
            },

            getHistory: function (count) {
                // Always return full history for external API consumers
                // Pass 'openai' as apiType to ensure full history (not optimized for knot)
                const messages = messageHandler.getConversationContext(count || 10, 'openai');
                return messages.map(m => `${m.role}: ${m.content}`).join('\n\n');
            },

            isLastMessageFromLLM: function () {
                return messageHandler.isLastMessageFromAssistant();
            },

            clearHistory: function () {
                messageHandler.clearHistory();
                apiClient.resetConversation();
                const messagesArea = document.getElementById('messages-area');
                if (messagesArea) {
                    messagesArea.innerHTML = '';
                }
            },

            // Context configuration methods
            setContextConfig: function (config) {
                messageHandler.setContextConfig(config);
            },

            getContextConfig: function () {
                return messageHandler.getContextConfig();
            },

            // System prompt management methods
            setDialogPrompt: function (prompt) {
                messageHandler.setDialogPrompt(prompt);
                apiClient.knotRoundCount = 0; // Reset so next message injects system context
                if (mainLogger) mainLogger.info('Set dialog prompt via window API');
            },

            getDialogPrompt: function () {
                return messageHandler.getDialogPrompt();
            },

            clearDialogPrompt: function () {
                messageHandler.clearDialogPrompt();
                if (mainLogger) mainLogger.info('Cleared dialog prompt via window API');
            },

            // Image attachments for inject.js agent pushes (send_message
            // with an images array of data URIs / URLs)
            addImageAttachments: async function (images) {
                return await uiController.addImageAttachments(images);
            },

            clearAgentAttachments: function () {
                uiController.clearAgentAttachments();
            }
        };

        // Dedicated command map; never fall back to ordinary text sending.
        window.AgentLLM.strictImageCommands = Object.freeze(Object.assign(
            Object.create(null), {
                send_message: (request, canProceed) =>
                    window.AgentLLM.sendStrictImageMessage(request, canProceed),
                send_strict_image_message: (request, canProceed) =>
                    window.AgentLLM.sendStrictImageMessage(request, canProceed)
            }));

        // Also expose setDialogPrompt directly on window for inject.js compatibility
        window.setDialogPrompt = function (prompt) {
            messageHandler.setDialogPrompt(prompt);
            apiClient.knotRoundCount = 0; // Reset so next message injects system context
            if (mainLogger) mainLogger.info('Set dialog prompt via window.setDialogPrompt');
        };

        // Get current LLM category (header API type dropdown value) for inject.js compatibility
        window.getLLMCategory = function () {
            return apiClient.getConfig().apiType;
        };

        // knot conversation_id mode flag, read by inject.js into jsState so the
        // agent turns on plan/context injection for this page.
        window.getConversationMode = function () {
            return apiClient.isConversationMode();
        };

        // Image attachment API for inject.js page_adapter (agent send_message
        // with images): add rows now, clear them after the message is sent.
        window.addImageAttachments = async function (images) {
            return await uiController.addImageAttachments(images);
        };
        window.clearAgentAttachments = function () {
            uiController.clearAgentAttachments();
        };

        if (mainLogger) mainLogger.info('Initialization complete');
        if (mainLogger) mainLogger.info('Page type should be detected as: custom-llm');
        if (mainLogger) mainLogger.info('API available at: window.AgentLLM');
    }
})();
