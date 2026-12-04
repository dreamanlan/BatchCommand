// ============================================================================
// AgentBridge - Communication Bridge with C#
// ============================================================================
class AgentBridge {
  constructor() {
    this.logger = logger.createLogger('AgentBridge');
    this.commandId = 0;
    this.callbacks = new Map();
    this.autoPlanEnabled = true; // Auto plan enabled by default
    this._lockUntil = 0; // Lock deadline timestamp (ms); 0 means not locked
    // Duplicate trigger_decision suppression: same last scanned message is
    // dropped only inside this window. Without an expiry the suppression was
    // permanent whenever the scanned message never changed (e.g. a collapsed
    // "[Agent reply omitted]"), which deadlocked the planning loop.
    this.duplicateDecisionWindowMs = 60000;
    this._lastTriggerDecisionMsg = '';
    this._lastTriggerDecisionAt = 0;

    // Initialize CEF native API
    this.initNativeApi();
  }

  // Lock agent state is driven by a deadline. It stays locked only until
  // _lockUntil; reading it after the deadline auto-clears the lock.
  get lockAgentEnabled() {
    if (this._lockUntil > 0 && Date.now() >= this._lockUntil) {
      this._lockUntil = 0;
    }
    return this._lockUntil > 0;
  }

  // Setting true locks for lockTimeMin minutes from now; false unlocks.
  set lockAgentEnabled(val) {
    if (val) {
      const min = CONFIG.lockTimeMin || 0;
      this._lockUntil = Date.now() + min * 60000;
    } else {
      this._lockUntil = 0;
    }
  }

  get lockUntil() {
    if (this._lockUntil > 0 && Date.now() >= this._lockUntil) {
      this._lockUntil = 0;
    }
    return this._lockUntil;
  }

  // Restores a deadline saved before a page reload. Unlike the
  // lockAgentEnabled setter this keeps the original end time instead of
  // starting a fresh lockTimeMin window. An already expired value is dropped.
  set lockUntil(ts) {
    const n = Number(ts) || 0;
    this._lockUntil = n > Date.now() ? n : 0;
  }

  initNativeApi() {
    // Check if CEF native API is available
    this.logger.debug('Checking native API...');
    this.logger.debug('typeof window.cefQuery:', { type: typeof window.cefQuery });
    this.logger.debug('typeof callMetaDSL:', { type: typeof callMetaDSL });

    if (typeof window.cefQuery === 'undefined' && typeof callMetaDSL === 'undefined') {
      this.logger.warn('CEF native API not found, using mock mode');
      this.nativeMode = false;
    } else {
      this.nativeMode = true;
      this.logger.info('Native API available, nativeMode = true');
    }
  }

  getUserName() {
    if (this.nativeMode && typeof callMetaDSL !== 'undefined') {
      return callMetaDSL('get_user_name');
    } else {
      return 'unknown';
    }
  }

  // Send command to agent backend. Channel priority: the relay transport
  // (browser process -> standalone AgentCore, see relay_transport.js), then
  // the legacy websocket worker, then the legacy callMetaDSL path (old
  // in-process deployments). The relay registers lazily on first use; until
  // it is up the previous behavior is unchanged.
  _isRelayReady() {
    return typeof relayTransport !== 'undefined' && relayTransport
      && relayTransport.isRunning && relayTransport.isConnected;
  }

  // Relay registration in flight (auto-registers on bundle load): the message
  // should wait for it instead of falling through to callMetaDSL, which is
  // broken in the new deployment (the renderer process has no agent apis).
  _isRelayPending() {
    return typeof relayTransport !== 'undefined' && relayTransport
      && relayTransport.relayAvailable && !relayTransport.isRunning;
  }

  _maybeStartRelay() {
    if (this._relayTried) {
      return;
    }
    this._relayTried = true;
    if (typeof relayTransport !== 'undefined' && relayTransport && relayTransport.relayAvailable) {
      relayTransport.register();
    }
  }

  sendCommand(cmd, params, callback) {
    this.logger.debug('sendCommand called', { cmd, params });

    if (!callback) {
      callback = () => { };
    }

    const commandId = ++this.commandId;
    this.callbacks.set(commandId, callback);

    // Timeout backstop (design doc §3.5): if the agent_result never arrives
    // (message dropped, relay connection lost mid-flight), fail the callback
    // instead of leaving it pending forever. handleResponse deletes the
    // entry on success, so an answered command never hits this.
    const self = this;
    setTimeout(function () {
      const cb = self.callbacks.get(commandId);
      if (cb) {
        self.callbacks.delete(commandId);
        self.logger.warn('sendCommand timed out', { cmd: cmd, commandId: commandId });
        try {
          cb(false, null, 'timeout: no agent_result within 30s');
        } catch (e) {
          self.logger.error('timeout callback error', { error: e.toString() });
        }
      }
    }, 30000);

    this._dispatchCommand(commandId, {
      id: commandId,
      command: cmd,
      params: params || {}
    }, 0);

    return commandId;
  }

  _dispatchCommand(commandId, message, attempt, identity) {
    if (!identity) {
      identity = relayTransport.captureRequestIdentity();
    }
    if (this._isRelayReady()) {
      const envelope = relayTransport.createAgentCommandEnvelope(JSON.stringify(message));
      Object.assign(envelope, identity);
      if (relayTransport.queueMessage(JSON.stringify(envelope))) {
        return;
      }
      // Relay dropped the message (disconnect race): fall through.
    } else {
      this._maybeStartRelay();
    }

    // Relay still connecting: wait and retry instead of dropping. A fresh
    // browser needs up to ~30s to boot the standalone AgentCore (observed
    // 29s after a reopen), so the window must exceed that: 200 x 300ms.
    // The 30s timeout backstop above may fire first for late deliveries;
    // that is fine - the agent-side effect still runs, only the callback
    // is gone (update_project_config sends no meaningful callback anyway).
    if (attempt < 200 && this._isRelayPending()) {
      const self = this;
      setTimeout(function () {
        self._dispatchCommand(commandId, message, attempt + 1, identity);
      }, 300);
      return;
    }

    // No channel available: fail the callback (the renderer has no agent
    // apis in this architecture, there is no callMetaDSL fallback).
    this.logger.warn('No channel available - command not sent', { message });
    const cb = this.callbacks.get(commandId);
    if (cb) {
      this.callbacks.delete(commandId);
      setTimeout(function () {
        cb(false, null, 'No channel available');
      }, 100);
    }
  }

  // Send notification (no response expected)
  sendNotification(type, data) {
    // P2: attach the js state block so the agent side (standalone AgentCore)
    // can read queue counts / llm category from the notification instead of
    // the old CallJavascriptFuncInRenderer queries (agent-side renderer api).
    data = data || {};
    if (data.jsState === undefined) {
      try {
        const api = (typeof window !== 'undefined') ? window.AgentAPI : null;
        data.jsState = {
          metaDslOperationCount: (api && api.getMetaDslOperationCount) ? api.getMetaDslOperationCount() : 0,
          sendQueueCount: (api && api.getSendQueueCount) ? api.getSendQueueCount() : 0,
          receiveQueueCount: (api && api.getReceiveQueueCount) ? api.getReceiveQueueCount() : 0,
          llmCategory: (api && api.getLLMCategory) ? api.getLLMCategory() : '',
          conversationMode: (api && api.getConversationMode && api.getConversationMode()) ? 1 : 0
        };
      } catch (e) {
        data.jsState = { metaDslOperationCount: 0, sendQueueCount: 0, receiveQueueCount: 0, llmCategory: '', conversationMode: 0 };
      }
    }

    const message = {
      type: type,
      data: data
    };

    this._dispatchNotification(message, 0);
  }

  _dispatchNotification(message, attempt, identity) {
    if (!identity) {
      identity = relayTransport.captureRequestIdentity();
    }
    if (this._isRelayReady()) {
      const envelope = {
        type: 'agent_notify',
        func: 'handle_agent_notification',
        args: [JSON.stringify(message)],
        ...identity
      };
      if (relayTransport.queueMessage(JSON.stringify(envelope))) {
        return;
      }
      // Relay dropped the message (disconnect race): fall through.
    } else {
      this._maybeStartRelay();
    }

    // Mirrors _dispatchCommand: the relay can take ~30s to come up after a
    // reopen-triggered agent process restart, so notifications (notably
    // agent_ready) must survive that window: 200 x 300ms = 60s.
    if (attempt < 200 && this._isRelayPending()) {
      const self = this;
      setTimeout(function () {
        self._dispatchNotification(message, attempt + 1, identity);
      }, 300);
      return;
    }

    this.logger.warn('No channel available - notification dropped', { message });
  }

  // Handle response from C#
  handleResponse(message) {
    try {
      const response = JSON.parse(message);
      const callback = this.callbacks.get(response.id);
      if (callback) {
        // Remove first: a throwing callback must not be retried by the 30s
        // timeout fallback (that would deliver the same result twice).
        this.callbacks.delete(response.id);
        try {
          callback(response.success, response.data, response.error);
        } catch (e) {
          this.logger.error('Error in command callback', { error: e.toString() });
        }
      }
    } catch (e) {
      this.logger.error('Error parsing response', { error: e.toString() });
    }
  }

  // Send agent decision notification (encapsulated for reuse)
  // JS-side decider filters easy cases; 'trigger_decision' falls through to DSL.
  dispatchAgentDecision(state, panel, force) {
    // panel is null when CONFIG.panel.enabled is false: the callers (state
    // machine planning, monitor init) must not throw, or the agent silently
    // stops planning / never enables command execution.
    let pageAdapter = panel ? panel.pageAdapter : null;
    let metadslWorker = panel ? panel.metadslWorker : null;
    const data = {
      state: state,
      timestamp: Date.now(),
      lastFromLLM: pageAdapter ? pageAdapter.isLastMessageFromLLM() : false,
      lastScannedMessage: pageAdapter ? (pageAdapter.getLastScannedResponse() ?? '') : '',
      isLastResponse: pageAdapter ? pageAdapter.isLastResponseCurrent() : false,
      pageType: pageAdapter ? pageAdapter.pageType : 'unknown',
      count: CONFIG.llmContextCountModuloForAlign,
      autoPlan: this.autoPlanEnabled,
      lockAgent: this.lockAgentEnabled,
      force: force === true
    };

    // Lazy-init ResponseDecider
    if (!this._responseDecider && typeof ResponseDecider !== 'undefined') {
      this._responseDecider = new ResponseDecider(this.logger);
    }

    let decision = { action: 'trigger_decision' };
    if (this._responseDecider) {
      try {
        decision = this._responseDecider.decide(data, panel) || { action: 'none' };
      } catch (e) {
        this.logger.error('ResponseDecider.decide failed, fallback to trigger_decision', { error: e.toString() });
        decision = { action: 'trigger_decision' };
      }
    }

    this.logger.info('Agent decision', { state, action: decision.action, reason: decision.reason });

    // Returns whether anything was actually sent to the agent side: the state
    // machine must not treat a suppressed decision as "operation executed",
    // otherwise it waits for a reply that will never be produced.
    switch (decision.action) {
      case 'skip':
      case 'none':
        return false;
      case 'reply':
        if (decision.text && typeof metadslWorker !== 'undefined'
          && metadslWorker && typeof metadslWorker.queueReply === 'function') {
          metadslWorker.queueReply(decision.text);
          return true;
        }
        return false;
      case 'command':
        if (decision.command === 'start_auto_plan' && typeof window !== 'undefined'
          && window.AgentAPI && typeof window.AgentAPI.startAutoPlan === 'function') {
          window.AgentAPI.startAutoPlan();
          return true;
        } else if (decision.command === 'stop_auto_plan' && typeof window !== 'undefined'
          && window.AgentAPI && typeof window.AgentAPI.stopAutoPlan === 'function') {
          window.AgentAPI.stopAutoPlan();
          return true;
        }
        return false;
      case 'trigger_decision':
      default: {
        const curMsg = data.lastScannedMessage || '';
        const now = Date.now();
        // The suppression expires: an unchanged scanned message (e.g. a
        // collapsed reply) must not silence planning forever.
        const withinWindow = this._lastTriggerDecisionAt > 0
          && now - this._lastTriggerDecisionAt < this.duplicateDecisionWindowMs;
        if (!force && curMsg && this._lastTriggerDecisionMsg === curMsg && withinWindow) {
          this.logger.info('Skip duplicate trigger_decision (same message)', {
            state,
            msgPrefix: curMsg.substring(0, 30),
            ageMs: now - this._lastTriggerDecisionAt
          });
          return false;
        }
        this._lastTriggerDecisionMsg = curMsg;
        this._lastTriggerDecisionAt = now;
        this.logger.info('Sending agent_need_to_decide notification to DSL', { state, force: !!force });
        this.sendNotification('agent_need_to_decide', data);
        return true;
      }
    }
  }
}
