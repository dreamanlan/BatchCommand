// ============================================================================
// Base Page Adapter
// ============================================================================
class PageAdapter {
  constructor(bridge) {
    this.logger = logger.createLogger('PageAdapter');
    this.bridge = bridge;
    this.pageType = this.detectPageType();
    this.lastResponse = null;
    this.onPageTypeChanged = null; // Callback for page type changes

    // Last scanned response: set after code block scan completes
    this.lastScannedResponse = null;
    this.lastScannedElement = null;

    // If detection failed, keep retrying until the page renders its input
    // element - SPA pages build the DOM after the document is loaded.
    if (this.pageType === 'unknown') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
          this.pageType = this.detectPageType();
          this.logger.debug('Re-detected page type after DOMContentLoaded', { pageType: this.pageType });
          if (this.onPageTypeChanged) {
            this.onPageTypeChanged(this.pageType);
          }
          // Still unknown: the app may fill the DOM later than this event, so
          // do not give up after this single attempt.
          if (this.pageType === 'unknown') {
            this.startPageTypeRetry();
          }
        });
      } else {
        this.startPageTypeRetry();
      }
    }
  }

  // Poll detectPageType until a page type is recognized; stops polling on the
  // first recognized type. Fires onPageTypeChanged when one is wired.
  startPageTypeRetry() {
    // DOM already loaded, retry after a short delay
    const f = () => {
      const newType = this.detectPageType();
      if (newType !== 'unknown') {
        this.pageType = newType;
        this.logger.debug('Re-detected page type after delay', { pageType: this.pageType });
        if (this.onPageTypeChanged) {
          this.onPageTypeChanged(this.pageType);
        }
      }
      else {
        setTimeout(f, 500);
      }
    };
    setTimeout(f, 500);
  }

  detectPageType() {
    // Detect current page type based on URL or DOM
    // Priority: DOM-based detection first (more specific), then URL-based
    const hostname = window.location.hostname;
    const pathname = window.location.pathname;
    const href = window.location.href;

    // 1. Check for local agent (agent.html)
    // Detect by specific DOM structure: has both #editable-content and #messages-area
    if (document.querySelector('#editable-content[contenteditable="true"]') &&
      document.querySelector('#messages-area')) {
      return 'local-agent';
    }

    // 2. Check for custom LLM interface by DOM (simplified selector)
    // Try multiple selectors to be more flexible
    if (document.querySelector('#editable-content[contenteditable="true"]') ||
      document.querySelector('#editable-content.editable-content') ||
      document.querySelector('.editable-content[contenteditable="true"]')) {
      return 'custom-llm';
    }

    // 3. Fallback to unknown
    return 'unknown';
  }

  sendMessage(text) {
    throw new Error('sendMessage must be implemented by subclass');
  }

  getLastScannedResponse() {
    return this.lastScannedResponse;
  }

  setLastScannedResponse(text, element) {
    this.lastScannedResponse = text;
    this.lastScannedElement = element || null;
  }

  isLastResponseCurrent() {
    // Check if the last scanned response element is still the latest LLM message on page
    if (!this.lastScannedElement) return false;
    const msgBoxes = document.querySelectorAll('.vac-message-box:not(.vac-offset-current)');
    if (msgBoxes.length === 0) return false;
    const lastMsgBox = msgBoxes[msgBoxes.length - 1];
    // Walk up from lastScannedElement to find its message box
    let scannedMsgBox = this.lastScannedElement;
    while (scannedMsgBox && !scannedMsgBox.classList.contains('vac-message-box')) {
      scannedMsgBox = scannedMsgBox.parentElement;
    }
    return scannedMsgBox === lastMsgBox;
  }

  // Message wrappers in document order (oldest first). The page rebuilds the
  // message DOM at will (Vue re-render, history reload), so nothing written
  // into it can be used to recognize a message again - the sequence below is
  // rebuilt from content on every scan instead.
  getMessageWrappers() {
    return Array.from(document.querySelectorAll('.vac-message-wrapper'));
  }

  // Fingerprint of one message: role + hash of its body text. Used to align
  // the message sequence so newly arrived replies can be told from re-loaded
  // history. Uniqueness is NOT required - two identical short replies get the
  // same fingerprint and are told apart by their position in the sequence.
  // Decoration (token tag, action links, avatar) is stripped: it is not part
  // of the message content and may be missing or different between renders.
  getMessageFingerprint(wrapper) {
    if (!wrapper) return null;
    switch (this.pageType) {
      case 'local-agent': return this.getMessageFingerprint_LocalAgent(wrapper);
      default: return this.getMessageFingerprint_CustomLLM(wrapper);
    }
  }

  getMessageFingerprint_CustomLLM(wrapper) {
    const box = wrapper.querySelector('.vac-message-box');
    if (!box) return null;
    const role = box.classList.contains('vac-offset-current') ? 'user' : 'ai';
    // .message is the body container on the LLM page; .message-content is the
    // one our own local-agent page builds. Accept both so a page type that has
    // not been detected yet still yields a fingerprint instead of none.
    const body = box.querySelector('.message') || box.querySelector('.message-content');
    // A message collapsed by collapseHistoryAgentMessages() has no body
    // element left, only its "[Agent reply omitted]" placeholder. Hash that
    // instead of dropping the message: it still has to take part in the
    // sequence alignment, and the placeholder is stable anyway.
    const text = body ? this.messageBodyText(body) : (box.textContent || '').trim().slice(0, 256);
    if (!text) return null;
    return role + '|' + this.hashString(text);
  }

  // local-agent flags user messages with a "user" class on the wrapper itself
  // and renders the body into .message-content.
  getMessageFingerprint_LocalAgent(wrapper) {
    const box = wrapper.querySelector('.vac-message-box');
    const role = wrapper.classList.contains('user') ? 'user' : 'ai';
    const body = wrapper.querySelector('.message-content') || wrapper.querySelector('.message');
    const text = body ? this.messageBodyText(body)
      : ((box ? box.textContent : wrapper.textContent) || '').trim().slice(0, 256);
    if (!text) return null;
    return role + '|' + this.hashString(text);
  }

  // Body text of a message, decoration excluded. Walks text nodes instead of
  // cloning the subtree: a long reply holds thousands of nodes and this runs
  // for every message on every scan. Stops as soon as the prefix is long
  // enough, because only the head of a message is hashed.
  messageBodyText(body) {
    const DECO = '.el-tag, a.el-link, .el-avatar';
    let text = '';
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, null);
    let node = walker.nextNode();
    while (node && text.length < 256) {
      let parent = node.parentElement;
      let decorated = false;
      while (parent && parent !== body) {
        if (parent.matches && parent.matches(DECO)) {
          decorated = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (!decorated) {
        text += node.nodeValue;
      }
      node = walker.nextNode();
    }
    return text.trim().slice(0, 256);
  }

  hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash = hash | 0; // Convert to 32-bit integer
    }
    return hash.toString();
  }

  observeResponseChanges(callback) {
    throw new Error('observeResponseChanges must be implemented by subclass');
  }

  getHistory(count) {
    // Get the last N conversation pairs (question-answer)
    // Returns a formatted string with plain text (no HTML/Markdown)
    try {
      const conversations = this.extractConversations(count);
      if (conversations.length === 0) {
        return '';
      }

      // Format conversations as plain text
      const formatted = conversations.map((conv, index) => {
        const userText = this.cleanText(conv.user);
        const assistantText = this.cleanText(conv.assistant);
        return `[Conversation ${index + 1}]\nUser:\n${userText}\n\nAssistant:\n${assistantText}`;
      }).join('\n\n' + '='.repeat(80) + '\n\n');

      return formatted;
    } catch (e) {
      this.logger.error('Error getting history', { error: e.toString() });
      return '';
    }
  }

  // Collect visible text from an element subtree (skip display:none /
  // visibility:hidden), collapsing every MetaDSL code block into a fixed
  // placeholder "[...metadsl...]". Used when building conversation
  // snapshots destined for SQLite history storage AND for the "recent
  // conversations" section injected into the main LLM prompt via
  // agent_get_history(port), so the persisted / re-injected prose does not
  // accumulate stale generated code.
  // Detection: <code data-metadsl-status="..."> (attached synchronously by
  // metadsl_monitor); a <pre> that contains such a code element is also
  // treated as a whole block.
  // Collapse a MetaDSL code block for history/context: keep the first 30 lines
  // (enough for the LLM to recall what it did) and append a "..." line when the
  // code is longer, wrapped in a fenced code block (``` on their own lines).
  // Replaces the old fixed "[...metadsl...]" placeholder, which starved the LLM
  // of context and made it noticeably less effective across rounds.
  collapseMetaDSLForHistory(codeText) {
    if (!CONFIG.get('panel.keepMetaDslLines')) return '[...metadsl...]';
    const lines = String(codeText || '').replace(/\r\n?/g, '\n').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const MAX_LINES = 30;
    const kept = lines.slice(0, MAX_LINES);
    if (lines.length > MAX_LINES) kept.push('...');
    return '```\n' + kept.join('\n') + '\n```';
  }

  getVisibleTextForHistory(el) {
    let text = '';
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent;
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.style && node.style.display === 'none') continue;
      if (node.style && node.style.visibility === 'hidden') continue;
      // The reasoning block (model thinking) lives in a <details> whose
      // closed state is NOT style.display:none, so exclude it explicitly -
      // thinking must never leak into history records.
      if (node.classList && node.classList.contains('reasoning-block')) continue;
      const tag = node.tagName;
      const isMetadslCode = tag === 'CODE' && node.dataset && node.dataset.metadslStatus;
      const isMetadslPre = tag === 'PRE' && node.querySelector('code[data-metadsl-status]');
      if (isMetadslCode || isMetadslPre) {
        const codeEl = isMetadslCode ? node : node.querySelector('code[data-metadsl-status]');
        const codeText = codeEl ? codeEl.textContent : node.textContent;
        const status = codeEl && codeEl.dataset.metadslStatus;
        const canCollapse = status === 'executed' || status === 'history';
        text += '\n' + (canCollapse
          ? this.collapseMetaDSLForHistory(codeText) : codeText) + '\n';
        continue;
      }
      text += this.getVisibleTextForHistory(node);
    }
    return text;
  }

  extractConversations(count) {
    // Extract conversation pairs based on page type
    // Should be overridden by subclasses for specific implementations
    switch (this.pageType) {
      case 'local-agent':
        return this.extractLocalAgentConversations(count);
      case 'custom-llm':
        return this.extractCustomLLMConversations(count);
      default:
        this.logger.warn('Unsupported page type for history extraction', { pageType: this.pageType });
        return [];
    }
  }

  extractNewConversations() {
    // Extract only unsaved conversation pairs by checking data-agent-saved marker on wrappers
    const messageWrappers = Array.from(document.querySelectorAll('.vac-message-wrapper'));
    const newConversations = [];
    let currentPair = null;
    let currentUserWrapper = null;
    let currentAssistantWrapper = null;

    for (const wrapper of messageWrappers) {
      const messageBox = wrapper.querySelector('.vac-message-box');
      if (!messageBox) continue;

      const isUser = messageBox.classList.contains('vac-offset-current');

      if (isUser) {
        // Save previous complete pair if both wrappers are unsaved
        if (currentPair && currentPair.assistant &&
          currentUserWrapper && !currentUserWrapper.dataset.agentSaved &&
          currentAssistantWrapper && !currentAssistantWrapper.dataset.agentSaved) {
          newConversations.push(currentPair);
          currentUserWrapper.dataset.agentSaved = '1';
          currentAssistantWrapper.dataset.agentSaved = '1';
        }
        // Use the [Agent reply omitted] placeholder for agent-injected messages,
        // real text for human user messages. getVisibleTextForHistory collapses
        // MetaDSL code bodies into a fixed "[...metadsl...]" placeholder so
        // SQLite history stays lean.
        const userText = messageBox.dataset.agentCollapsed ? '[Agent reply omitted]' : this.cleanText(this.getVisibleTextForHistory(wrapper));
        currentPair = { user: userText, assistant: '' };
        currentUserWrapper = wrapper;
        currentAssistantWrapper = null;
      } else if (currentPair) {
        currentPair.assistant = this.cleanText(this.getVisibleTextForHistory(wrapper));
        currentAssistantWrapper = wrapper;
      }
    }

    // Handle last pair
    if (currentPair && currentPair.assistant &&
      currentUserWrapper && !currentUserWrapper.dataset.agentSaved &&
      currentAssistantWrapper && !currentAssistantWrapper.dataset.agentSaved) {
      newConversations.push(currentPair);
      currentUserWrapper.dataset.agentSaved = '1';
      currentAssistantWrapper.dataset.agentSaved = '1';
    }

    return newConversations;
  }

  extractLocalAgentConversations(count) {
    // Extract local agent conversations
    // Look for .vac-message-wrapper which contains each message
    const messageWrappers = Array.from(document.querySelectorAll('.vac-message-wrapper'));

    const conversations = [];
    let currentPair = null;

    // Process messages in order
    for (const wrapper of messageWrappers) {
      // Check if this is a user message by looking for .vac-offset-current class in .vac-message-box
      const messageBox = wrapper.querySelector('.vac-message-box');
      if (!messageBox) continue;

      const isUser = messageBox.classList.contains('vac-offset-current');

      if (isUser) {
        // Start new conversation pair
        if (currentPair && currentPair.user && currentPair.assistant) {
          conversations.push(currentPair);
        }
        // Use placeholder for agent-injected messages, real text for human user messages.
        // Use getVisibleTextForHistory so MetaDSL bodies are collapsed to a fixed
        // "[...metadsl...]" placeholder; this is the same data source that
        // feeds SQLite history via extractNewConversations, so both must match.
        const userText = messageBox.dataset.agentCollapsed ? '[Agent reply omitted]' : this.getVisibleTextForHistory(wrapper);
        currentPair = { user: userText, assistant: '' };
      } else if (currentPair) {
        // Assistant message - LLM reply, read visible text (MetaDSL collapsed)
        currentPair.assistant = this.getVisibleTextForHistory(wrapper);
      }
    }

    // Add last pair if complete
    if (currentPair && currentPair.user && currentPair.assistant) {
      conversations.push(currentPair);
    }

    // Return last N conversations
    return conversations.slice(-count);
  }

  extractCustomLLMConversations(count) {
    // Extract custom LLM conversations
    // Look for .vac-message-wrapper which contains each message
    const messageWrappers = Array.from(document.querySelectorAll('.vac-message-wrapper'));

    const conversations = [];
    let currentPair = null;

    // Process messages in order
    for (const wrapper of messageWrappers) {
      // Check if this is a user message by looking for .vac-offset-current class in .vac-message-box
      const messageBox = wrapper.querySelector('.vac-message-box');
      if (!messageBox) continue;

      const isUser = messageBox.classList.contains('vac-offset-current');

      if (isUser) {
        // Start new conversation pair
        if (currentPair && currentPair.user && currentPair.assistant) {
          conversations.push(currentPair);
        }
        // Use placeholder for agent-injected messages, real text for human user messages.
        // Use getVisibleTextForHistory so MetaDSL bodies are collapsed to a fixed
        // "[...metadsl...]" placeholder; this is the same data source that
        // feeds SQLite history via extractNewConversations, so both must match.
        const userText = messageBox.dataset.agentCollapsed ? '[Agent reply omitted]' : this.getVisibleTextForHistory(wrapper);
        currentPair = { user: userText, assistant: '' };
      } else if (currentPair) {
        // Assistant message - LLM reply, read visible text (MetaDSL collapsed)
        currentPair.assistant = this.getVisibleTextForHistory(wrapper);
      }
    }

    // Add last pair if complete
    if (currentPair && currentPair.user && currentPair.assistant) {
      conversations.push(currentPair);
    }

    // Return last N conversations
    return conversations.slice(-count);
  }

  /**
   * Check if the last message in the conversation is from LLM (assistant)
   * @returns {boolean} true if last message is from LLM, false if from user or unknown
   */
  isLastMessageFromLLM() {
    switch (this.pageType) {
      case 'local-agent':
        return this.isLastMessageFromLLM_LocalAgent();
      case 'custom-llm':
        return this.isLastMessageFromLLM_CustomLLM();
      default:
        return false;
    }
  }

  isLastMessageFromLLM_LocalAgent() {
    const messageWrappers = document.querySelectorAll('.vac-message-wrapper');
    if (messageWrappers.length === 0) return false;

    const lastWrapper = messageWrappers[messageWrappers.length - 1];
    const messageBox = lastWrapper.querySelector('.vac-message-box');
    if (!messageBox) return false;

    // If it has vac-offset-current, it's a user message
    const isUser = messageBox.classList.contains('vac-offset-current');
    return !isUser;
  }

  isLastMessageFromLLM_CustomLLM() {
    const messageWrappers = document.querySelectorAll('.vac-message-wrapper');
    if (messageWrappers.length === 0) return false;

    const lastWrapper = messageWrappers[messageWrappers.length - 1];
    const messageBox = lastWrapper.querySelector('.vac-message-box');
    if (!messageBox) return false;

    // If it has vac-offset-current, it's a user message
    const isUser = messageBox.classList.contains('vac-offset-current');
    return !isUser;
  }

  cleanText(text) {
    if (!text) return '';

    // Remove HTML tags
    let cleaned = text.replace(/<[^>]*>/g, '');

    // Remove Markdown formatting
    // Remove bold/italic: **text** or __text__ or *text* or _text_
    cleaned = cleaned.replace(/(\*\*|__)(.*?)\1/g, '$2');
    cleaned = cleaned.replace(/(\*|_)(.*?)\1/g, '$2');

    // Remove headers: # Header
    cleaned = cleaned.replace(/^#{1,6}\s+/gm, '');

    // Remove inline code: `code`
    cleaned = cleaned.replace(/`([^`]+)`/g, '$1');

    // Remove code blocks: ```code```
    cleaned = cleaned.replace(/```[\s\S]*?```/g, (match) => {
      // Keep code block content but remove markers
      return match.replace(/```[^\n]*\n?/g, '').replace(/```$/g, '');
    });

    // Remove links: [text](url)
    cleaned = cleaned.replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1');

    // Remove images: ![alt](url)
    cleaned = cleaned.replace(/!\[([^\]]*)\]\([^\)]+\)/g, '$1');

    // Normalize whitespace but preserve newlines
    // Replace multiple spaces with single space
    cleaned = cleaned.replace(/ +/g, ' ');

    // Replace tabs with 2 spaces
    cleaned = cleaned.replace(/\t/g, '  ');

    // Remove leading/trailing whitespace from each line
    cleaned = cleaned.split('\n').map(line => line.trim()).join('\n');

    // Remove excessive blank lines (more than 2 consecutive)
    cleaned = cleaned.replace(/\n{3,}/g, '\n\n');

    // Trim overall
    cleaned = cleaned.trim();

    return cleaned;
  }
}

// ============================================================================
// LLM Page Adapter (for local agent and custom LLM interfaces)
// ============================================================================
class LLMPageAdapter extends PageAdapter {
  constructor(bridge) {
    super(bridge);
    this.logger = logger.createLogger('LLMPageAdapter');
    this.observer = null;
    this.responseCallbacks = [];
    // Agent-to-LLM messages held while the user has an unsent draft. Sending
    // overwrites the input element (sendLocalAgentMessage assigns textContent),
    // so an agent reply would silently discard what the user was typing.
    // FIFO order is preserved; drained once the input is empty again.
    this.pendingSends = [];
    this.maxPendingSends = 20;
    this.pendingSendTimer = null;
    this.pendingSendRetryMs = 500;
  }

  // Text currently sitting in the input box, typed by the user and not sent yet.
  getInputDraft() {
    const el = document.getElementById('editable-content');
    if (!el) return '';
    return (el.textContent || el.value || '').trim();
  }

  // Whether agent traffic to the LLM must wait. Never true for the test page:
  // its input is the simulated prompt, not a user draft.
  hasUserDraft() {
    if (this.pageType === 'test') return false;
    if (window.agent_auto_send_owner) return true;
    return this.getInputDraft().length > 0;
  }

  sendMessage(text, images) {
    // One choke point for every path that pushes text to the LLM (execution
    // results, decider replies, continue nudges): hold it while the user is
    // composing, so their input is not wiped.
    if (this.hasUserDraft()) {
      if (this.pendingSends.length >= this.maxPendingSends) {
        const dropped = this.pendingSends.shift();
        this.logger.warn('Pending agent sends full, dropped oldest', { text: String(dropped.text).substring(0, 80) });
      }
      this.pendingSends.push({ text: String(text), images: images || null });
      this.logger.info('User draft in input, holding agent message', {
        held: this.pendingSends.length,
        draftLength: this.getInputDraft().length
      });
      this.schedulePendingSends();
      return false;
    }
    this.dispatchMessage(text, images);
    return true;
  }

  dispatchMessage(text, images) {
    switch (this.pageType) {
      case 'local-agent':
        this.sendLocalAgentMessage(text, images);
        break;
      case 'custom-llm':
        this.sendCustomLLMMessage(text, images);
        break;
      case 'test':
        this.sendTestMessage(text);
        break;
      default:
        this.logger.warn('Unsupported page type', { pageType: this.pageType });
    }
  }

  schedulePendingSends() {
    if (this.pendingSendTimer) return;
    this.pendingSendTimer = setTimeout(() => {
      this.pendingSendTimer = null;
      this.flushPendingSends();
    }, this.pendingSendRetryMs);
  }

  // Send held messages one at a time, oldest first, only once the input is
  // empty. One per flush: sendLocalAgentMessage assigns textContent now and
  // clicks send later, so the next send has to wait for the box to clear.
  flushPendingSends() {
    if (this.pendingSends.length === 0) return;
    if (this.hasUserDraft()) {
      this.schedulePendingSends();
      return;
    }
    const next = this.pendingSends.shift();
    this.logger.info('User draft cleared, sending held agent message', { remaining: this.pendingSends.length });
    this.dispatchMessage(next.text, next.images);
    if (this.pendingSends.length > 0) this.schedulePendingSends();
  }

  sendTestMessage(text) {
    // Test page specific implementation
    const inputArea = document.getElementById('userInput');
    const outputArea = document.getElementById('simulatedResponse');

    if (inputArea && outputArea) {
      inputArea.value = text;

      // Simulate response
      setTimeout(() => {
        const response = document.createElement('div');
        response.innerHTML = `<p><strong>Simulated AI:</strong> ${text}</p>`;
        outputArea.appendChild(response);
        this.lastResponse = text;
        this.notifyResponseChange(text);
      }, 500);
    }
  }

  sendLocalAgentMessage(text, images) {
    return this._prepareAutomaticMessage(text, images);
  }

  isAutomaticInputEvent(event) {
    return !!event && event.isTrusted === false && event.type === 'input' &&
      !!this._automaticInputEvents && this._automaticInputEvents.has(event);
  }

  _beginAutomaticSend(input) {
    if (window.agent_auto_send_owner) throw new Error('Automatic send lock occupied');
    const monitor = this.monitor;
    const generation = monitor && monitor._runGeneration;
    const identity = {
      agentId: window.agentId,
      instance: window.agent_page_instance_id,
      url: window.location.href
    };
    const owner = Object.freeze({ adapter: this });
    let revoked = false;
    let released = false;
    const onUserEvent = event => {
      if (!this.isAutomaticInputEvent(event)) revoked = true;
    };
    const read = () => String(('value' in input ? input.value : input.textContent) || '');
    const ready = expected => !released && !revoked &&
      window.agent_auto_send_owner === owner &&
      window.agentId === identity.agentId &&
      window.agent_page_instance_id === identity.instance &&
      window.location.href === identity.url &&
      this.monitor === monitor &&
      (!monitor || (monitor.started && monitor._runGeneration === generation)) &&
      input.isConnected && document.getElementById('editable-content') === input &&
      !document.querySelector('.el-icon.is-loading, #loading-indicator.active') &&
      read() === expected;
    window.agent_auto_send_owner = owner;
    input.addEventListener('focus', onUserEvent, true);
    input.addEventListener('input', onUserEvent, true);
    input.addEventListener('keydown', onUserEvent, true);
    return {
      ready,
      write: text => {
        if (!ready('')) throw new Error('Automatic input guard rejected');
        if ('value' in input) input.value = text;
        else input.textContent = text;
        const event = new Event('input', { bubbles: true });
        if (!this._automaticInputEvents) this._automaticInputEvents = new WeakSet();
        this._automaticInputEvents.add(event);
        try { input.dispatchEvent(event); }
        finally { this._automaticInputEvents.delete(event); }
      },
      release: () => {
        released = true;
        input.removeEventListener('focus', onUserEvent, true);
        input.removeEventListener('input', onUserEvent, true);
        input.removeEventListener('keydown', onUserEvent, true);
        if (window.agent_auto_send_owner === owner) window.agent_auto_send_owner = null;
      }
    };
  }

  async _prepareAutomaticMessage(text, images) {
    const input = document.getElementById('editable-content');
    if (!input) {
      this.logger.warn('Local Agent input element #editable-content not found');
      return false;
    }
    let guard;
    try {
      const message = String(text);
      const attachments = Array.isArray(images) ? images.slice() : images;
      guard = this._beginAutomaticSend(input);
      if (!guard.ready('')) throw new Error('Automatic send preparation rejected');
      await this.addPageAttachments(attachments);
      if (!guard.ready('')) throw new Error('Page changed during attachment preparation');
      guard.write(message);
      return await this._sendWithDeliveryRetry(input, message, guard);
    } catch (error) {
      this.logger.warn('Automatic send stopped; no automatic retry', {
        error: String(error)
      });
      return false;
    } finally {
      if (guard) guard.release();
    }
  }

  sendCustomLLMMessage(text, images) {
    return this._prepareAutomaticMessage(text, images);
  }

  // Wait only before submission. A click attempt never triggers another click.
  async _sendWithDeliveryRetry(input, text, guard) {
    const startedAt = Date.now();
    await new Promise(resolve => setTimeout(resolve, CONFIG.sendMessageDelay));
    while (true) {
      if (!guard.ready(text)) throw new Error('Automatic submission guard rejected');
      const buttons = document.querySelectorAll('.vac-icon-textarea .vac-svg-button:last-child');
      const btn = buttons.length === 1 ? buttons[0] : null;
      const enabled = btn && btn.isConnected && btn.getClientRects().length > 0 &&
        !btn.disabled && btn.getAttribute('aria-disabled') !== 'true' &&
        !btn.classList.contains('vac-send-disabled');
      if (enabled) {
        if (!guard.ready(text)) throw new Error('Final submission guard rejected');
        try {
          btn.click();
        } catch (error) {
          this.logger.warn('Submission outcome unknown; no retry', { error: String(error) });
          return false;
        }
        this.logger.info('Submission click attempted; delivery unconfirmed; no retry');
        return false;
      }
      if (Date.now() - startedAt >= CONFIG.llmResponseTimeoutMin * 60000) {
        throw new Error('Send button readiness timed out; no click attempted');
      }
      await new Promise(resolve => setTimeout(resolve, CONFIG.sendRetryDelay));
    }
  }

  // Attachment failures must not fall back to a text-only submission.
  async addPageAttachments(images) {
    if (images === null || images === undefined) return;
    if (!Array.isArray(images)) throw new Error('Images must be an array');
    if (images.length === 0) return;
    if (typeof window.addImageAttachments !== 'function') {
      throw new Error('Page has no addImageAttachments API');
    }
    const result = await window.addImageAttachments(images);
    if (result === false) throw new Error('Page rejected image attachments');
  }

  // Remove the agent-added attachment rows after the message was sent.
  clearPageAttachments(images) {
    if (!Array.isArray(images) || images.length === 0) return;
    if (typeof window.clearAgentAttachments !== 'function') return;
    try {
      window.clearAgentAttachments();
    } catch (e) {
      this.logger.warn('clearAgentAttachments failed', { error: e.toString() });
    }
  }

  observeResponseChanges(callback) {
    this.responseCallbacks.push(callback);

    if (this.observer) return; // Already observing

    // Use MutationObserver to detect new messages
    const targetNode = document.body;
    const config = { childList: true, subtree: true };

    this.observer = new MutationObserver((mutations) => {
      // One extraction per batch, not per mutation record: extractLatestResponse()
      // queries the whole message list and converts DOM to markdown, so running
      // it for every record (dozens per batch while the LLM streams) is
      // quadratic in the size of the answer.
      let hasAddedNodes = false;
      for (const mutation of mutations) {
        if (mutation.addedNodes.length > 0) {
          hasAddedNodes = true;
          break;
        }
      }
      if (!hasAddedNodes) {
        return;
      }

      // Check if new response elements were added
      const newResponse = this.extractLatestResponse();
      if (newResponse && newResponse !== this.lastResponse) {
        this.lastResponse = newResponse;
        this.notifyResponseChange(newResponse);
      }
    });

    this.observer.observe(targetNode, config);
  }

  extractLatestResponse() {
    switch (this.pageType) {
      case 'local-agent':
        return this.extractLocalAgentResponse();
      case 'custom-llm':
        return this.extractCustomLLMResponse();
      case 'test':
        return this.extractTestResponse();
      default:
        return null;
    }
  }

  extractTestResponse() {
    const outputArea = document.getElementById('simulatedResponse');
    if (outputArea) {
      return outputArea.textContent;
    }
    return null;
  }

  extractLocalAgentResponse() {
    // Extract latest response from local agent interface
    const messagesArea = document.getElementById('messages-area');
    if (!messagesArea) return null;
    const messages = messagesArea.querySelectorAll('.vac-message-wrapper');
    if (messages.length === 0) return null;
    // Iterate from last to first, find the latest assistant message
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      // User messages have the 'user' class on the wrapper
      if (msg.classList.contains('user')) continue;
      // Get text from .message-content to avoid including timestamps
      const content = msg.querySelector('.message-content');
      if (content) {
        try {
          const md = this._domToMarkdown(content);
          if (md && md.trim()) return md.trim();
        } catch (e) {
          this.logger && this.logger.warn && this.logger.warn('[domToMarkdown] failed, fallback to textContent', { error: e.toString() });
        }
        const text = content.textContent.trim();
        if (text) return text;
      }
    }
    return null;
  }

  extractCustomLLMResponse() {
    // Extract latest response from custom LLM interface
    // Look for message containers in the chat area
    const messages = document.querySelectorAll('.vac-message-wrapper, .message-wrapper, [class*="message"]');

    if (messages.length > 0) {
      // Get the last message that's not from the user
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        // Skip user messages (usually have specific classes)
        if (!msg.classList.contains('user-message') &&
          !msg.classList.contains('vac-message-current')) {
          // Dump raw innerHTML for sampling (truncated)
          try {
            const raw = (msg.innerHTML || '').slice(0, 2000);
            this.logger && this.logger.debug && this.logger.debug('[domDump] msg.innerHTML', { raw: raw });
          } catch (e) { }
          // Try DOM->Markdown conversion, fallback to textContent
          try {
            const md = this._domToMarkdown(msg);
            if (md && md.trim()) return md.trim();
          } catch (e) {
            this.logger && this.logger.warn && this.logger.warn('[domToMarkdown] failed, fallback to textContent', { error: e.toString() });
          }
          return msg.textContent;
        }
      }
    }

    return null;
  }

  _makeFence(content) {
    // CommonMark fenced code block rule: a closing fence must use the SAME
    // char as the opening fence AND be at least as long as it. So to safely
    // wrap content that itself contains backtick runs (e.g. a rendered block
    // whose text has ``` inside), the outer fence must be LONGER than the
    // longest backtick run in the content. We keep using backticks (never
    // switch to ~~~): a 4+ backtick fence still contains the "```" substring,
    // so downstream loose checks like containsAll('```') keep working and
    // never need to also detect ~~~.
    let max = 0;
    const runs = String(content).match(/`+/g);
    if (runs) {
      for (const r of runs) {
        if (r.length > max) max = r.length;
      }
    }
    return '`'.repeat(Math.max(3, max + 1));
  }

  _domToMarkdown(node) {
    if (!node) return '';
    const NL = '\n';
    const walk = (n) => {
      if (!n) return '';
      if (n.nodeType === 3) return n.nodeValue || '';
      if (n.nodeType !== 1) return '';
      // Model thinking rendered in a collapsed <details>.reasoning-block is
      // never part of the answer; callers may convert a whole message
      // wrapper, so skip it here as well.
      if (n.classList && n.classList.contains('reasoning-block')) return '';
      const tag = n.tagName ? n.tagName.toLowerCase() : '';
      const inner = () => Array.from(n.childNodes).map(walk).join('');
      switch (tag) {
        case 'br': return NL;
        case 'hr': return NL + '---' + NL;
        case 'strong': case 'b': return '**' + inner() + '**';
        case 'em': case 'i': return '*' + inner() + '*';
        case 'del': case 's': case 'strike': return '~~' + inner() + '~~';
        case 'code':
          if (n.parentNode && n.parentNode.tagName && n.parentNode.tagName.toLowerCase() === 'pre') return inner();
          return '`' + (n.textContent || '') + '`';
        case 'pre': {
          let lang = '';
          const codeEl = n.querySelector && n.querySelector('code');
          if (codeEl && codeEl.className) {
            const cls = codeEl.className || '';
            let m = cls.match(/language-([\w-]+)/i);
            if (m) {
              lang = m[1];
            } else {
              // hljs/ChatGPT style: "hljs code-block-body <lang>" — pick non-generic class
              const generic = new Set(['hljs', 'code-block-body', 'highlight', 'highlighted']);
              const tokens = cls.split(/\s+/).filter(t => t && !generic.has(t));
              if (tokens.length) lang = tokens[tokens.length - 1];
            }
          }
          const text = (codeEl ? codeEl.textContent : n.textContent) || '';
          // Heuristic fallback: when lang is still empty, sniff first line for mermaid keywords.
          if (!lang) {
            const firstLine = (text || '').trim().split('\n')[0].trim();
            if (/^(graph|flowchart|sequenceDiagram|classDiagram|erDiagram|stateDiagram|gantt|pie|journey|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|sankey|xychart|block-beta)\b/i.test(firstLine)) {
              lang = 'mermaid';
            }
          }
          const body = text.replace(/\n+$/, '');
          const fence = this._makeFence(body);
          // Info string on a backtick fence must not itself contain backticks.
          const safeLang = (lang || '').replace(/`/g, '');
          return NL + fence + safeLang + NL + body + NL + fence + NL;
        }
        case 'svg': {
          const svgBody = n.outerHTML || '';
          const svgFence = this._makeFence(svgBody);
          return NL + svgFence + 'svg' + NL + svgBody + NL + svgFence + NL;
        }
        case 'a': {
          const href = n.getAttribute('href') || '';
          const txt = inner() || href;
          return href ? '[' + txt + '](' + href + ')' : txt;
        }
        case 'img': {
          const src = n.getAttribute('src') || '';
          const alt = n.getAttribute('alt') || '';
          return src ? '![' + alt + '](' + src + ')' : '';
        }
        case 'h1': return NL + '# ' + inner() + NL;
        case 'h2': return NL + '## ' + inner() + NL;
        case 'h3': return NL + '### ' + inner() + NL;
        case 'h4': return NL + '#### ' + inner() + NL;
        case 'h5': return NL + '##### ' + inner() + NL;
        case 'h6': return NL + '###### ' + inner() + NL;
        case 'p': case 'div': case 'section': case 'article':
          return NL + inner() + NL;
        case 'blockquote': {
          const t = inner().trim().split(/\n/).map(l => '> ' + l).join(NL);
          return NL + t + NL;
        }
        case 'ul': case 'ol': {
          const ordered = tag === 'ol';
          let idx = 0;
          const items = Array.from(n.children).filter(c => c.tagName && c.tagName.toLowerCase() === 'li').map(li => {
            idx++;
            const prefix = ordered ? (idx + '. ') : '- ';
            return prefix + walk(li).trim().replace(/\n/g, NL + '  ');
          });
          return NL + items.join(NL) + NL;
        }
        case 'li': return inner();
        case 'table': {
          const rows = Array.from(n.querySelectorAll('tr'));
          if (!rows.length) return inner();
          const cellsOf = (tr) => Array.from(tr.children).map(c => walk(c).trim().replace(/\|/g, '\\|'));
          const head = cellsOf(rows[0]);
          const sep = head.map(() => '---');
          const body = rows.slice(1).map(cellsOf);
          const fmt = r => '| ' + r.join(' | ') + ' |';
          return NL + [fmt(head), fmt(sep)].concat(body.map(fmt)).join(NL) + NL;
        }
        default:
          return inner();
      }
    };
    let out = walk(node);
    out = out.replace(/\n{3,}/g, '\n\n');
    return out;
  }

  notifyResponseChange(response) {
    this.responseCallbacks.forEach(callback => {
      try {
        callback(response);
      } catch (e) {
        this.logger.error('Error in response callback', { error: e.toString() });
      }
    });
  }

  setSystemPrompt(promptText, backgroundKnowledge, mutablePrompt) {
    try {
      // Check if this is local-agent page
      if (this.pageType === 'local-agent') {
        // Call window.setDialogPrompt if available
        if (typeof window.setDialogPrompt === 'function') {
          window.setDialogPrompt(promptText, backgroundKnowledge, mutablePrompt);
          this.logger.debug('System prompt set via window.setDialogPrompt', {
            length: promptText.length,
            backgroundLength: backgroundKnowledge ? backgroundKnowledge.length : 0,
            mutableLength: mutablePrompt ? mutablePrompt.length : 0
          });
          return true;
        } else {
          this.logger.warn('window.setDialogPrompt not available on local-agent page');
          return false;
        }
      }

      // Original logic for other page types
      // Find the label with text 'system prompt:'
      const label = [...document.querySelectorAll('label.el-form-item__label')]
        .find(l => l.textContent.trim() === 'system prompt:');

      if (!label) {
        this.logger.warn('System prompt label not found');
        return false;
      }

      // Get the textarea ID from the label's 'for' attribute
      const textareaId = label.getAttribute('for');
      if (!textareaId) {
        this.logger.warn('Textarea ID not found in label');
        return false;
      }

      // Get the textarea element
      const textarea = document.getElementById(textareaId);
      if (!textarea) {
        this.logger.warn('System prompt textarea not found', { textareaId });
        return false;
      }

      // Set the value and trigger input event
      textarea.value = promptText;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));

      this.logger.debug('System prompt set successfully', { length: promptText.length });
      return true;
    } catch (e) {
      this.logger.error('Failed to set system prompt', { error: e.toString() });
      return false;
    }
  }

  // local-agent only: true when the page talks to knot in conversation_id
  // mode (server-side session, system prompt sent only when a session opens).
  getConversationMode() {
    try {
      if (this.pageType === 'local-agent' && typeof window.getConversationMode === 'function') {
        return !!window.getConversationMode();
      }
    } catch (e) {
      this.logger.error('Failed to get conversation mode', { error: e.toString() });
    }
    return false;
  }

  getLLMCategory() {
    try {
      if (this.pageType === 'local-agent') {
        // Read category from the agent page's window API
        if (typeof window.getLLMCategory === 'function') {
          const category = window.getLLMCategory();
          this.logger.debug('LLM category from window.getLLMCategory', { category });
          return category;
        }
        this.logger.warn('window.getLLMCategory not available on local-agent page');
        return null;
      }
      if (this.pageType === 'custom-llm') {
        return 'custom';
      }
      this.logger.warn('Unsupported page type for LLM category', { pageType: this.pageType });
      return null;
    } catch (e) {
      this.logger.error('Failed to get LLM category', { error: e.toString() });
      return null;
    }
  }
}
