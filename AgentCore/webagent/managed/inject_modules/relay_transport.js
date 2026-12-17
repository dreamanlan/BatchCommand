// ============================================================================
// RelayTransport - page-js transport through the browser process relay.
//
//   js --cefQuery--> browser dsl (on_browser_cef_query "agent_register"/"agent_send")
//        --> wsclient --> standalone AgentCore (script_agent.dsl)
//   push back: AgentCore --> browser dsl on_wsclient_message
//        --> send_javascript_code --> window.onAgentEvent(clientId, message)
//
// Replaces the metadslWorker WebSocket Worker transport (ws_manager.js /
// ws_worker.js) with the same public surface, so bridge.js / main.js /
// adapters switch by binding `metadslWorker` to this module:
//   isConnected / isRunning / queueMessage / queueReply / dequeueMessage /
//   getReceiveQueueCount / getSendQueueCount / start(port) / stop()
//
// Envelope dispatch (agent_result / agent_command / agent_callback) is moved
// here from ws_manager.js; raw MetaDSL result texts keep the "请简要复述"
// suffix semantics and land in the same reply queue.
//
// NOTE: not yet wired into the on_renderer_load_end injection bundle; it goes
// live together with the first migration bundle (bridge.js switching to the
// relay), so current behavior is unchanged.
// ============================================================================

// Creates the relay transport. `urlKey` identifies the page for push routing
// (browser dsl find_browser_id_by_url_key), e.g. "evaluation.woa.com/chat".
class RelayTransport {
  constructor() {
    this.logger = (typeof logger !== 'undefined' && logger)
      ? logger.createLogger('RelayTransport')
      : { info: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
    this.clientId = null;
    this.urlKey = (typeof CONFIG !== 'undefined' && CONFIG && CONFIG.relayUrlKey)
      ? CONFIG.relayUrlKey
      : (typeof location !== 'undefined' ? location.host : 'unknown');
    this.isRunning = false;      // registered with the browser relay
    this.isConnected = false;    // underlying wsclient connected to AgentCore
    this.relayAvailable = true;  // false only when the transport is absent
    this.registerTimeoutMs = 12000;  // safety net for a lost state event
    // Reply queue (raw MetaDSL results), same shape as metadslWorker's
    this.fromWorkerQueue = [];
    this.maxReplyQueue = 100;       // bound: see _pushReply
    this.reconnectDelay = 2000;
    this._reconnectTimer = null;
    this._registerTimer = null;
    // Promise-based agent_call support (relayTransport.callAgent): id -> cb
    this.callId = 0;
    this.pendingCalls = new Map();
    if (!window.agent_page_instance_id) {
      const bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      Object.defineProperty(window, 'agent_page_instance_id', {
        value: Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''),
        writable: false,
        configurable: false
      });
    }
  }

  captureRequestIdentity() {
    return {
      agentId: typeof window.agentId === 'string' ? window.agentId : '',
      page_instance_id: window.agent_page_instance_id || '',
      page_url: window.location.href
    };
  }

  createPageBinding(agentId) {
    return {
      type: 'agent_bind',
      agentId: agentId,
      page_instance_id: window.agent_page_instance_id,
      page_url: window.location.href
    };
  }

  _bindControlPage() {
    const identity = this.captureRequestIdentity();
    if (!this.clientId || !identity.agentId.trim()) {
      return false;
    }
    return this._cefQuery({
      action: 'agent_send',
      clientId: this.clientId,
      message: JSON.stringify({ type: 'agent_bind', ...identity })
    }, () => { }, (code, msg) => {
      this.isConnected = false;
      this.logger.warn('relay page binding failed (' + code + '): ' + msg);
      this._giveUpOrRetry();
    });
  }

  // ---- registration ----------------------------------------------------

  // Register this page with the browser relay. Returns true when the
  // request was sent (the clientId arrives asynchronously in onSuccess).
  register(urlKey) {
    if (!this.relayAvailable) {
      return false;
    }
    // Already registered or a register is in flight: nothing to do.
    if (this.isRunning || this._registerTimer) {
      return true;
    }
    if (urlKey) {
      this.urlKey = urlKey;
    }
    const sent = this._cefQuery({
      action: 'agent_register',
      urlKey: this.urlKey,
      agentId: ''  // Page-side binding also carries instance identity and URL.
    }, (clientId) => {
      this._clearRegisterTimer();
      this.clientId = clientId;
      this.isRunning = true;
      this.isConnected = true;
      this._bindControlPage();
      this.logger.info('relay registered: ' + clientId + ' (' + this.urlKey + ')');
    }, (code, msg) => {
      this._clearRegisterTimer();
      this.isConnected = false;
      this.logger.warn('relay register failed (' + code + '): ' + msg);
      this._giveUpOrRetry();
    });
    if (sent) {
      // Safety net: the browser side completes the query on connected/failed
      // (C# connect timeout 10s); if that event is ever lost, fail here.
      this._registerTimer = setTimeout(() => {
        this._registerTimer = null;
        this.isConnected = false;
        this.logger.warn('relay register timed out after ' + this.registerTimeoutMs + 'ms');
        this._giveUpOrRetry();
      }, this.registerTimeoutMs);
    } else {
      // cefQuery / relay transport absent: permanent, do not spin.
      this.relayAvailable = false;
    }
    return sent;
  }

  _clearRegisterTimer() {
    if (this._registerTimer) {
      clearTimeout(this._registerTimer);
      this._registerTimer = null;
    }
  }

  _giveUpOrRetry() {
    // Never give up while the transport exists: an AgentCore outage must not
    // kill the page relay forever. Transient drops are absorbed by the C#
    // link layer (same client id); a failure here means the logical
    // connection is dead, so re-register (fresh connection, fresh budget).
    this._scheduleReconnect();
  }

  // Compat shim for metadslWorker.start(port)
  start() {
    return this.register();
  }

  stop() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._clearRegisterTimer();
    if (this.clientId) {
      this._cefQuery({
        action: 'agent_unregister',
        clientId: this.clientId
      }, () => { }, () => { });
      this.clientId = null;
    }
    this.isRunning = false;
    this.isConnected = false;
  }

  _scheduleReconnect() {
    if (this._reconnectTimer) {
      return;
    }
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this.register();
    }, this.reconnectDelay);
  }

  // Pull-based self-heal: a lost relay_state push can leave isConnected
  // false although the link layer already reconnected. Ask the browser dsl
  // for the true wsclient state and heal (or re-register when dead).
  _resyncIfNeeded() {
    if (!this.isRunning || this.isConnected || !this.clientId || !this.relayAvailable) {
      return;
    }
    this._cefQuery({
      action: 'agent_state',
      clientId: this.clientId
    }, (state) => {
      if (!this.isRunning || this.isConnected) {
        return;
      }
      if (state === 'connected') {
        this.isConnected = true;
        this._bindControlPage();
        this.logger.info('relay resync: link is up, healed');
      } else if (state === 'failed' || state === 'unknown') {
        this.isConnected = false;
        this.isRunning = false;
        this.clientId = null;
        this._scheduleReconnect();
      }
      // reconnecting / connecting: the link layer is still healing, wait.
    }, () => { /* query failed: the next watchdog tick retries */ });
  }

  // ---- sending ---------------------------------------------------------

  // Send a text message (envelope JSON or raw MetaDSL code) through the
  // relay. Fire-and-forget like the worker path: responses/pushes arrive
  // through window.onAgentEvent.
  queueMessage(message) {
    if (!this.isConnected || !this.clientId) {
      this.logger.warn('relay not connected, message dropped (length: ' + (message ? message.length : 0) + ')');
      return false;
    }
    return this._cefQuery({
      action: 'agent_send',
      clientId: this.clientId,
      message: message
    }, () => {
      this.logger.info('relay message sent (length: ' + message.length + ')');
    }, (code, msg) => {
      this.logger.warn('relay send failed (' + code + '): ' + msg);
      this.isConnected = false;
      this._giveUpOrRetry();
    });
  }

  // ---- agent envelopes (single-page adapters + promise calls) -----------
  //
  // Shared sender with the same wait/retry policy as bridge.js: the relay
  // auto-registers on load; a fresh browser needs ~15s to boot the standalone
  // AgentCore, so messages wait (up to ~18s) instead of being dropped.

  _sendAgentEnvelope(type, id, func, args, attempt, identity) {
    // Capture once; reconnect retries must retain the request owner.
    if (!identity) {
      identity = this.captureRequestIdentity();
    }
    if (this.isConnected && this.clientId) {
      const envelope = JSON.stringify({ type: type, id: id, func: func, args: args, ...identity });
      if (this.queueMessage(envelope)) {
        return true;
      }
      // Relay dropped the message (disconnect race): retry below.
    }
    if (attempt < 60 && this.relayAvailable) {
      const self = this;
      setTimeout(function () {
        self._sendAgentEnvelope(type, id, func, args, attempt + 1, identity);
      }, 300);
      return false;
    }
    this.logger.warn('relay unavailable, envelope dropped: ' + func);
    return false;
  }

  // Fire-and-forget handle_agent_command for the single-page adapters
  // (msgJson: {id, command, params}); the reply arrives via
  // window.onAgentResponse (agent_result envelope routed in
  // _dispatchAgentEnvelope below).
  // Even wire IDs belong to commands; restore the caller's ID on receipt.
  createAgentCommandEnvelope(msgJson) {
    const message = JSON.parse(msgJson);
    const wireId = Number(message.id || 0) * 2;
    if (!Number.isSafeInteger(wireId) || wireId < 0) {
      throw new Error('Invalid agent command ID');
    }
    message.id = wireId;
    return {
      type: 'agent_call',
      // This branch has no explicit business reply; retain its automatic reply.
      id: message.command === 'handle_thread_queue' ? wireId : 0,
      func: 'handle_agent_command',
      args: [JSON.stringify(message)]
    };
  }

  sendAgentCommandJson(msgJson) {
    const envelope = this.createAgentCommandEnvelope(msgJson);
    return this._sendAgentEnvelope(envelope.type, envelope.id, envelope.func, envelope.args, 0);
  }

  // Fire-and-forget handle_agent_notification for the single-page adapters.
  sendAgentNotificationJson(msgJson) {
    return this._sendAgentEnvelope('agent_notify', 0, 'handle_agent_notification', [msgJson], 0);
  }

  // Promise-based agent_call (replaces the old synchronous
  // callMetaDSL('get_plan', ...) style getters in the adapters). Resolves
  // with the data string, rejects on failure/timeout.
  // Dedicated reports use odd reply IDs, independent of adapter callbacks.
  reportImageUploadState(task, status, error) {
    if (!['accepted', 'running', 'succeeded', 'failed', 'indeterminate'].includes(status)) {
      return Promise.reject(new Error('Invalid image upload report state'));
    }
    return this._requestImageUploadState(task, 'ai_image_upload_report',
      { task_id: task && task.task_id, status: status, error: error || '' });
  }

  claimImageUploadExecution(task) {
    return this._requestImageUploadState(task, 'ai_image_upload_claim',
      { task_id: task && task.task_id });
  }

  startImageUploadExecution(task) {
    return this._requestImageUploadState(task, 'ai_image_upload_start',
      { task_id: task && task.task_id });
  }

  getImageUploadStatus(task) {
    return this._requestImageUploadState(task, 'ai_image_upload_status',
      { task_id: task && task.task_id });
  }

  // Confirmation timeout does not cancel delivery or retry the task.
  _requestImageUploadState(task, command, params) {
    const self = this;
    if (!this.isImageUploadTaskTarget(task) ||
        typeof task.task_id !== 'string' || !task.task_id.trim()) {
      return Promise.reject(new Error('Image upload report origin rejected'));
    }
    const identity = this.captureRequestIdentity();
    return new Promise(function (resolve, reject) {
      const id = ++self.callId * 2 - 1;
      if (!Number.isSafeInteger(id) || id <= 0) {
        reject(new Error('Image upload report ID exhausted'));
        return;
      }
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        self.pendingCalls.delete(id);
        reject(new Error('Image upload report confirmation timeout; delivery unknown'));
      }, 30000);
      self.pendingCalls.set(id, function (success, data, replyError) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        self.pendingCalls.delete(id);
        if (success) resolve(data == null ? '' : String(data));
        else reject(new Error(replyError || 'Image upload report rejected'));
      });
      try {
        const message = JSON.stringify({
          id: id,
          command: command,
          params: params
        });
        // The DSL sends the explicit business reply with the odd message ID.
        self._sendAgentEnvelope('agent_call', 0, 'handle_agent_command',
          [message], 0, identity);
      } catch (sendError) {
        settled = true;
        clearTimeout(timer);
        self.pendingCalls.delete(id);
        reject(sendError);
      }
    });
  }

  callAgent(funcName, args, timeoutMs) {
    const self = this;
    timeoutMs = timeoutMs || 8000;
    return new Promise(function (resolve, reject) {
      // Odd wire IDs are reserved for Promise calls.
      const id = ++self.callId * 2 - 1;
      if (!Number.isSafeInteger(id) || id <= 0) {
        reject(new Error('Agent call ID exhausted'));
        return;
      }
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        self.pendingCalls.delete(id);
        reject(new Error('relay callAgent timeout: ' + funcName));
      }, timeoutMs);
      self.pendingCalls.set(id, function (success, data, error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        self.pendingCalls.delete(id);
        if (success) {
          resolve(data == null ? '' : String(data));
        } else {
          reject(new Error(error || ('relay callAgent failed: ' + funcName)));
        }
      });
      self._sendAgentEnvelope('agent_call', id, funcName, args || [], 0);
    });
  }

  // ---- reply queue (metadslWorker compatible surface) ------------------

  queueReply(message, noAgentMarker = false, channelId = null, images = null) {
    return this._pushReply({ message: message, noAgentMarker: noAgentMarker, channelId: channelId, images: images });
  }

  // Match all binding fields; missing identity must never imply broadcast.
  isImageUploadTaskTarget(task) {
    return !!task &&
      typeof task.agentId === 'string' && task.agentId.trim().length > 0 &&
      typeof window.agentId === 'string' && task.agentId === window.agentId &&
      typeof task.page_instance_id === 'string' && task.page_instance_id.length > 0 &&
      task.page_instance_id === window.agent_page_instance_id &&
      typeof task.page_url === 'string' && task.page_url.length > 0 &&
      task.page_url === window.location.href;
  }

  // Dedicated tasks retain their identity and never merge with text replies.
  queueImageUploadTask(task) {
    if (!task || typeof task.task_id !== 'string' || !task.task_id.trim()) {
      this.logger.error('Invalid image upload task');
      return false;
    }
    if (!this.isImageUploadTaskTarget(task)) {
      this.logger.error('Image upload task rejected: page identity mismatch or missing');
      return false;
    }
    return this._pushReply({ kind: 'image_upload_task', task: task });
  }

  // Bounded push: while the agent cannot drain the queue (relay down, page
  // stuck) it would otherwise grow without limit and flood the LLM on
  // recovery. Oldest first, so the freshest result survives.
  _pushReply(item) {
    if (this.fromWorkerQueue.length >= this.maxReplyQueue) {
      if (item.kind === 'image_upload_task' ||
          this.fromWorkerQueue.some(entry => entry.kind === 'image_upload_task')) {
        this.logger.error('relay reply queue full, rejected incoming item to preserve image tasks');
        return false;
      }
      this.fromWorkerQueue.shift();
      this.logger.warn('relay reply queue full (' + this.maxReplyQueue + '), dropped oldest');
    }
    this.fromWorkerQueue.push(item);
    return true;
  }

  dequeueMessage() {
    if (this.fromWorkerQueue.length > 0) {
      return this.fromWorkerQueue.shift();
    }
    return null;
  }

  dequeueImageUploadTask() {
    const first = this.fromWorkerQueue[0];
    if (!first || first.kind !== 'image_upload_task') {
      return null;
    }
    return this.fromWorkerQueue.shift();
  }

  // Merge drain: dequeue queued replies merged into one item, so the state
  // machine delivers one LLM round instead of a burst of consecutive rounds
  // (each item sent alone piles up the conversation). Whole entries only:
  // an entry that alone exceeds maxLen is still delivered alone (never
  // truncated, never held back). The merge stops at an entry with a
  // different channelId (remote-mode routing) or once the budget is spent;
  // how many entries merge is therefore decided by the length limit alone.
  dequeueMergedMessage(maxLen) {
    if (this.fromWorkerQueue.length === 0) {
      return null;
    }
    const first = this.fromWorkerQueue.shift();
    if (first.kind === 'image_upload_task') {
      return first;
    }
    const parts = [first];
    let total = String(first.message || '').length;
    while (this.fromWorkerQueue.length > 0) {
      const next = this.fromWorkerQueue[0];
      if (next.kind === 'image_upload_task') {
        break;
      }
      const nextLen = String(next.message || '').length;
      if (total + nextLen + 2 > maxLen) {
        break;
      }
      if ((next.channelId || null) !== (first.channelId || null)) {
        break;
      }
      this.fromWorkerQueue.shift();
      parts.push(next);
      total += nextLen + 2;
    }
    const messages = parts.map((p) => String(p.message || ''));
    const images = [];
    for (const p of parts) {
      if (Array.isArray(p.images)) {
        for (const img of p.images) {
          if (img) images.push(img);
        }
      }
    }
    return {
      message: messages.join('\n\n'),
      // Any entry that wants the agent reply marker makes the merged
      // message carry it once.
      noAgentMarker: parts.every((p) => p.noAgentMarker),
      channelId: first.channelId || null,
      images: images.length > 0 ? images : null,
      rawMessage: first.rawMessage,
      rawMessages: parts.map((p) => p.rawMessage),
      mergedCount: parts.length
    };
  }

  getReceiveQueueCount() {
    return this.fromWorkerQueue.length;
  }

  getSendQueueCount() {
    return 0;  // cefQuery is fire-and-forget, no send queue
  }

  // ---- push dispatch (called by the browser via send_javascript_code) --

  // Entry point installed on window; routes everything the relay pushes:
  // relay state changes, agent envelopes and raw MetaDSL result texts.
  onAgentEvent(clientId, message) {
    if (clientId !== this.clientId) {
      this.logger.warn('onAgentEvent dropped: clientId mismatch (got ' + clientId + ', own ' + this.clientId + ')');
      return;  // push for another page sharing this renderer
    }
    if (typeof message !== 'string' || message.length === 0) {
      return;
    }
    if (this._dispatchRelayState(message)) {
      return;
    }
    if (this._dispatchAgentEnvelope(message)) {
      return;
    }
    // Raw MetaDSL result text: same queue semantics as the worker transport.
    this.logger.info('onAgentEvent raw result queued (length: ' + message.length + ')');
    this._pushReply({
      rawMessage: message,
      message: message + "\n\n请简要复述本次执行要点以留存；如有新的MetaDSL代码同一轮发出（有才发，不要重复发），避免下轮结果遗忘傻眼。",
      noAgentMarker: false
    });
  }

  _dispatchRelayState(message) {
    if (message.charAt(0) !== '{') {
      return false;
    }
    let msg = null;
    try {
      msg = JSON.parse(message);
    } catch (e) {
      return false;
    }
    if (!msg || msg.type !== 'relay_state') {
      return false;
    }
    if (msg.state === 'connected') {
      this.isConnected = true;
      this._bindControlPage();
      this.logger.info('relay connected');
    } else if (msg.state === 'reconnecting' || msg.state === 'connecting') {
      // Link-layer retry on the SAME connection (same client id): keep the
      // id, just mark the link unusable; senders fail fast and re-send.
      this.isConnected = false;
      this.logger.warn('relay ' + msg.state + ', waiting for link recovery');
    } else {
      // failed / disconnected: the connection is dead and will not return.
      this.isConnected = false;
      // The logical connection is gone: clear isRunning too, otherwise
      // register() short-circuits on it forever and no new agent_register is
      // ever sent (isRunning is only cleared by stop()). This was a permanent
      // dead channel that only a page reload could recover from.
      this.isRunning = false;
      this.clientId = null;  // the wsclient id is dead, a register gets a new one
      this.logger.warn('relay ' + msg.state + ', will re-register');
      this._scheduleReconnect();
    }
    return true;
  }

  // Envelope dispatch, moved here from ws_manager.js dispatchAgentEnvelope.
  _dispatchAgentEnvelope(text) {
    if (!text || text.charAt(0) !== '{') {
      return false;
    }
    let msg = null;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      return false;
    }
    if (!msg || typeof msg !== 'object' || !msg.type) {
      return false;
    }
    if (msg.type === 'agent_result') {
      // Odd IDs are Promise replies, including late or duplicate replies.
      // Even IDs are command replies and must bypass pendingCalls.
      if (Number.isSafeInteger(msg.id) && msg.id > 0 && msg.id % 2 === 1) {
        const cb = this.pendingCalls.get(msg.id);
        if (cb) {
          cb(msg.success !== false, msg.data, msg.error || '');
        }
        return true;
      }
      if (Number.isSafeInteger(msg.id) && msg.id > 0 && msg.id % 2 === 0) {
        msg.id = msg.id / 2;
        text = JSON.stringify(msg);
      }
      if (typeof bridge !== 'undefined' && bridge && typeof bridge.handleResponse === 'function') {
        bridge.handleResponse(text);
        return true;
      }
      if (typeof window !== 'undefined' && typeof window.onAgentResponse === 'function') {
        window.onAgentResponse(text);
        return true;
      }
      return true;
    }
    if (msg.type === 'agent_command') {
      if (msg.command === 'ai_image_upload_task') {
        try {
          if (typeof window !== 'undefined' && window.AgentImageUpload &&
              typeof window.AgentImageUpload.receiveTask === 'function') {
            window.AgentImageUpload.receiveTask(msg.params || {}, this);
          } else {
            this.logger.error('Image upload receiver unavailable; task not executed');
          }
        } catch (e) {
          this.logger.error('Image upload receiver failed: ' + String(e));
        }
        return true;
      }
      if (msg.command === 'chat_to_agent') {
        const params = msg.params || {};
        const target = String(params.target || '').trim();
        const content = (params.content === undefined || params.content === null) ? '' : String(params.content);
        const relayWs = (typeof window !== 'undefined' && window.Relay) ? window.Relay.ws : null;
        if (!target || !relayWs || typeof relayWs.sendAgentMessage !== 'function') {
          this.logger.warn('chat_to_agent not dispatched: target or relay client unavailable');
          return true;
        }
        const logger = this.logger;
        relayWs.sendAgentMessage(target, content).then((reply) => {
          if (reply && reply.ok === false) {
            logger.warn('chat_to_agent not delivered to ' + target + ': ' + (reply.error || 'unknown'));
          } else {
            logger.info('chat_to_agent delivered to ' + target + (reply && reply.fallback ? ' (meeting room fallback)' : ''));
          }
        }, (e) => {
          logger.warn('chat_to_agent failed for ' + target + ': ' + String(e && e.message ? e.message : e));
        });
        return true;
      }

      if (msg.command === 'async_list_groups' || msg.command === 'async_list_group_members') {
        const params = msg.params || {};
        const kind = msg.command === 'async_list_groups' ? 'group_list' : 'group_members';
        const content = kind === 'group_list' ? '' : String(params.group || params.content || '').trim();
        const relayWs = (typeof window !== 'undefined' && window.Relay) ? window.Relay.ws : null;
        if (!relayWs || typeof relayWs.sendAgentQuery !== 'function') {
          this.logger.warn(msg.command + ' not dispatched: relay client unavailable');
          return true;
        }
        if (kind === 'group_members' && !content) {
          this.logger.warn('async_list_group_members not dispatched: group is empty');
          return true;
        }
        const sent = relayWs.sendAgentQuery('AiClaw', kind, content);
        if (!sent) {
          this.logger.warn(msg.command + ' not dispatched: relay not connected');
        } else {
          this.logger.info(msg.command + ' sent to AiClaw (kind=' + kind + ')');
        }
        return true;
      }

      if (typeof window !== 'undefined' && typeof window.onAgentCommand === 'function') {
        const payload = { command: msg.command, params: msg.params || {} };
        window.onAgentCommand(JSON.stringify(payload));
      }
      return true;
    }
    if (msg.type === 'agent_callback') {
      if (typeof window !== 'undefined' && typeof window.onAgentCallback === 'function') {
        window.onAgentCallback(msg.msg, msg.args || []);
      }
      return true;
    }
    return false;
  }

  // ---- cefQuery plumbing -----------------------------------------------

  _cefQuery(request, onSuccess, onFailure) {
    if (typeof window === 'undefined' || typeof window.cefQuery !== 'function') {
      this.logger.warn('cefQuery unavailable, request dropped: ' + request.action);
      if (onFailure) {
        onFailure(-1, 'cefQuery unavailable');
      }
      return false;
    }
    window.cefQuery({
      request: JSON.stringify(request),
      onSuccess: function (response) {
        if (onSuccess) {
          onSuccess(response);
        }
      },
      onFailure: function (code, msg) {
        if (onFailure) {
          onFailure(code, msg);
        }
      }
    });
    return true;
  }
}

// Global instance; bind metadslWorker to this (or keep both and switch in
// bridge.js) when the first migration bundle activates the relay.
const relayTransport = new RelayTransport();

// ============================================================================
// RelaySlot - WebSocket-compatible execution slot over the relay.
//
// The single-page adapters (hyarena/venus/...) run per-slot execution
// connections: raw MetaDSL code in, result text out, slot identity implied
// by the connection. Over the relay each slot gets its own registration
// (its own wsclient connection on the browser side), so results come back
// on the slot's own clientId. This class mimics the WebSocket API surface
// the adapters use (readyState/onopen/onmessage/onclose/send/close) so the
// adapters only swap the constructor call.
//
// After registering, the slot sends an agent_bind envelope so the raw
// MetaDSL worker path resolves its AgentInstance by the slot's agent id
// (context injection etc.) instead of the server default.
// ============================================================================

const relaySlotRegistry = new Map();  // clientId -> RelaySlot

class RelaySlot {
  constructor(agentId, urlKey) {
    this.agentId = agentId || 'webagent';
    this.urlKey = urlKey || relayTransport.urlKey;
    this.clientId = null;
    this.readyState = RelaySlot.CONNECTING;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    this._registerTimer = null;
    this._reconnectTimer = null;
    this._closedByUser = false;
    this._register();
  }

  // WebSocket readyState constants.
  get CONNECTING() { return 0; }
  get OPEN() { return 1; }
  get CLOSING() { return 2; }
  get CLOSED() { return 3; }

  _register() {
    if (this._closedByUser) {
      return;
    }
    this.readyState = RelaySlot._CONNECTING;
    const self = this;
    const sent = relayTransport._cefQuery({
      action: 'agent_register',
      urlKey: this.urlKey,
      agentId: this.agentId  // browser dsl re-sends agent_bind on (re)connects
    }, function (clientId) {
      self._clearRegisterTimer();
      self.clientId = clientId;
      relaySlotRegistry.set(clientId, self);
      // Bind the connection to this slot's agent id for the raw code path.
      relayTransport._cefQuery({
        action: 'agent_send',
        clientId: clientId,
        message: JSON.stringify(relayTransport.createPageBinding(self.agentId))
      }, function () { }, function () { });
      if (self.readyState !== RelaySlot._OPEN) {
        self.readyState = RelaySlot._OPEN;
        if (typeof self.onopen === 'function') self.onopen();
      }
    }, function (code, msg) {
      self._clearRegisterTimer();
      self.loggerWarn('register failed (' + code + '): ' + msg);
      self._retryOrGiveUp();
    });
    if (!sent) {
      // cefQuery / relay transport absent: permanent, stop retrying.
      self.loggerWarn('relay transport unavailable, slot closed');
      this.readyState = RelaySlot._CLOSED;
      return;
    }
    this._registerTimer = setTimeout(function () {
      self._registerTimer = null;
      self.loggerWarn('register timed out');
      self._retryOrGiveUp();
    }, 12000);
  }

  _clearRegisterTimer() {
    if (this._registerTimer) {
      clearTimeout(this._registerTimer);
      this._registerTimer = null;
    }
  }

  _retryOrGiveUp() {
    if (this._closedByUser) {
      return;
    }
    // Never give up while the transport exists: retry the logical
    // registration forever (2s period); transient link drops are absorbed
    // by the C# link layer, a failure here means the logical connection
    // is dead.
    const self = this;
    if (!this._reconnectTimer) {
      this._reconnectTimer = setTimeout(function () {
        self._reconnectTimer = null;
        self._register();
      }, 2000);
    }
  }

  loggerWarn(msg) {
    if (typeof logger !== 'undefined' && logger) {
      logger.createLogger('RelaySlot[' + this.agentId + ']').warn(msg);
    }
  }
  loggerInfo(msg) {
    if (typeof logger !== 'undefined' && logger) {
      logger.createLogger('RelaySlot[' + this.agentId + ']').info(msg);
    }
  }

  // WebSocket-style send: raw MetaDSL code text.
  send(text) {
    if (this.readyState !== RelaySlot._OPEN || !this.clientId) {
      this.loggerWarn('send dropped, slot not open');
      return false;
    }
    return relayTransport._cefQuery({
      action: 'agent_send',
      clientId: this.clientId,
      message: text
    }, function () { }, (function (self) {
      return function (code, msg) {
        self.loggerWarn('send failed (' + code + '): ' + msg);
        self._handleDisconnect();
      };
    })(this));
  }

  // Manual close (adapter ws_stop / reconnect API): does NOT fire onclose,
  // matching the adapters' expectation that close()+recreate is immediate.
  close() {
    this._closedByUser = true;
    this._clearRegisterTimer();
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this.clientId) {
      const cid = this.clientId;
      relaySlotRegistry.delete(cid);
      relayTransport._cefQuery({
        action: 'agent_unregister',
        clientId: cid
      }, function () { }, function () { });
      this.clientId = null;
    }
    this.readyState = RelaySlot._CLOSED;
  }

  _handleDisconnect() {
    if (this._closedByUser) {
      return;
    }
    if (this.clientId) {
      relaySlotRegistry.delete(this.clientId);
      this.clientId = null;
    }
    if (this.readyState !== RelaySlot._CLOSED) {
      this.readyState = RelaySlot._CLOSED;
      if (typeof this.onclose === 'function') this.onclose();
    }
    this._retryOrGiveUp();
  }

  // Pull-based self-heal: a lost relay_state(connected) push leaves the slot
  // in CONNECTING forever while the link is actually up. The browser dsl
  // has already re-sent agent_bind on its connected event; only the local
  // readyState needs healing.
  _resyncIfNeeded() {
    if (this._closedByUser || this.readyState !== RelaySlot._CONNECTING || !this.clientId) {
      return;
    }
    const self = this;
    relayTransport._cefQuery({
      action: 'agent_state',
      clientId: this.clientId
    }, function (state) {
      if (self._closedByUser || self.readyState !== RelaySlot._CONNECTING) {
        return;
      }
      if (state === 'connected') {
        self.readyState = RelaySlot._OPEN;
        if (typeof self.onopen === 'function') self.onopen();
      } else if (state === 'failed' || state === 'unknown') {
        self._handleDisconnect();
      }
      // reconnecting / connecting: the link layer is still healing, wait.
    }, function () { });
  }

  // Push entry: called by the window.onAgentEvent dispatcher when the
  // clientId matches this slot.
  _onPush(message) {
    if (typeof message !== 'string' || message.length === 0) {
      return;
    }
    if (message.charAt(0) === '{') {
      let msg = null;
      try {
        msg = JSON.parse(message);
      } catch (e) {
        msg = null;
      }
      if (msg && msg.type === 'relay_state') {
        if (msg.state === 'connected') {
          // The link layer (re)connected: the server-side connection is
          // brand new, so (re-)send agent_bind - AgentCore lost the
          // per-connection binding on the reconnect.
          if (this.clientId) {
            relayTransport._cefQuery({
              action: 'agent_send',
              clientId: this.clientId,
              message: JSON.stringify(relayTransport.createPageBinding(this.agentId))
            }, function () { }, function () { });
          }
          if (this.readyState !== RelaySlot._OPEN) {
            this.readyState = RelaySlot._OPEN;
            if (typeof this.onopen === 'function') this.onopen();
          }
        } else if (msg.state === 'reconnecting' || msg.state === 'connecting') {
          // Link healing on the same client id: not sendable, not dead.
          this.readyState = RelaySlot._CONNECTING;
        } else {
          this._handleDisconnect();
        }
        return;
      }
      // Commands also arrive on the originating raw DSL connection.
      if (msg && msg.type === 'agent_command') {
        relayTransport._dispatchAgentEnvelope(message);
        return;
      }
      // Other envelopes are not expected on slot connections; log and drop.
      if (msg && msg.type) {
        this.loggerWarn('unexpected envelope on slot connection: ' + msg.type);
        return;
      }
      // Fall through: JSON-looking raw code result.
    }
    // Raw MetaDSL result text, delivered as-is (the "请简要复述" suffix is a
    // main-page state machine convention, the adapters have their own).
    this.loggerInfo('result ' + message.length + 'B');
    if (typeof this.onmessage === 'function') {
      this.onmessage({ data: message });
    }
  }
}

// Numeric constants accessible without an instance (adapter code compares
// against the global WebSocket.OPEN == 1 etc.).
RelaySlot._CONNECTING = 0;
RelaySlot._OPEN = 1;
RelaySlot._CLOSING = 2;
RelaySlot._CLOSED = 3;

// Factory used by the adapters: relayTransport.createSlot(AGENT_ID) returns
// a WebSocket-compatible slot bound to that agent.
RelayTransport.prototype.createSlot = function (agentId, urlKey) {
  return new RelaySlot(agentId, urlKey);
};

// The browser pushes with: window.onAgentEvent('<clientId>', '<message>')
if (typeof window !== 'undefined') {
  // Always install, and chain to a pre-existing handler: skipping the install
  // when the name is already taken would silently drop every relay push.
  const previousHandler = typeof window.onAgentEvent === 'function' ? window.onAgentEvent : null;
  window.onAgentEvent = function (clientId, message) {
    if (clientId === relayTransport.clientId) {
      relayTransport.onAgentEvent(clientId, message);
      return;
    }
    const slot = relaySlotRegistry.get(clientId);
    if (slot) {
      slot._onPush(message);
      return;
    }
    if (previousHandler) {
      previousHandler(clientId, message);
      return;
    }
    // Stale client id (registration died / re-registered): ignore.
  };
}

// Register as soon as the bundle loads: bridge.js then has the relay before
// its first sendCommand/sendNotification, instead of falling through to the
// legacy callMetaDSL path during the registration window (in the new
// deployment the renderer has no agent apis, that path is broken by design).
if (typeof window !== 'undefined') {
  setTimeout(function () {
    relayTransport.register();
  }, 0);

  // Link-state watchdog (every 10s): relay_state pushes can be lost
  // (renderer busy, js not ready); pull the true wsclient state for
  // anything stuck and heal it - the raw MetaDSL channel must never
  // stay broken silently.
  setInterval(function () {
    try {
      relayTransport._resyncIfNeeded();
      relaySlotRegistry.forEach(function (slot) {
        try { slot._resyncIfNeeded(); } catch (e) { /* best effort */ }
      });
    } catch (e) { /* best effort */ }
  }, 10000);

  // Zombie-connection cleanup (graceful path): on refresh/navigation/close
  // unregister the control connection and close every relay slot, so the
  // browser side drops the wsclient connections immediately. Renderer crash
  // (no pagehide) is covered by the browser dsl reaper.
  window.addEventListener('pagehide', function () {
    try {
      const slots = [];
      relaySlotRegistry.forEach(function (slot) { slots.push(slot); });
      slots.forEach(function (slot) {
        try { slot.close(); } catch (e) { /* best effort */ }
      });
      relayTransport.stop();
    } catch (e) { /* best effort */ }
  });
}
