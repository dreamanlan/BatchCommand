// ============================================================================
// RelayPanel - Floating configuration & chat test panel for Relay
// ============================================================================
class RelayPanel {
  static STORAGE_KEY = 'relay_panel_config';

  constructor() {
    this.visible = false;
    this.panel = null;
    this.chatLog = null;
    this.chatInput = null;
    this.statusDot = null;
    this.statusText = null;
    this.connectBtn = null;
    // config fields
    this.cfgWsUrl = null;
    this.cfgApiKey = null;
    this.cfgSession = null;
    this.onVisibilityChange = null;
    // Remote mode: forward relay messages to LLM and LLM responses to relay
    this.remoteEnabled = false;
    this.echoEnabled = false;
    // Reference to metadslWorker (set by main.js)
    this.metadslWorker = null;
    this.createPanel();
    // _restoreConfig is async, called explicitly from main.js after SecretStore is ready
    this._bindWsEvents();
  }

  _inputStyle() {
    return `
        flex: 1;
        background: #1e1e1e;
        color: #d4d4d4;
        border: 1px solid #444;
        border-radius: 4px;
        padding: 5px 8px;
        font-size: 12px;
        outline: none;
        min-width: 0;
      `;
  }

  _makeInput(type, placeholder, value) {
    const el = document.createElement('input');
    el.type = type;
    el.placeholder = placeholder;
    el.value = value || '';
    el.style.cssText = this._inputStyle();
    return el;
  }

  _makeLabel(text) {
    const el = document.createElement('span');
    el.textContent = text;
    el.style.cssText = 'color:#aaa;font-size:11px;white-space:nowrap;min-width:60px;';
    return el;
  }

  _makeRow() {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;align-items:center;';
    return row;
  }

  _makeBtn(text, bg, onClick) {
    const btn = document.createElement('button');
    btn.textContent = text;
    btn.style.cssText = `
        padding: 4px 12px;
        background: ${bg};
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
        white-space: nowrap;
      `;
    btn.onclick = onClick;
    return btn;
  }

  createPanel() {
    this.panel = document.createElement('div');
    this.panel.id = 'relay-panel';
    this.panel.style.cssText = `
        position: fixed;
        right: 20px;
        bottom: 120px;
        width: 420px;
        background: #2d2d2d;
        border: 1px solid #555;
        border-radius: 8px;
        display: none;
        flex-direction: column;
        z-index: 10002;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
        padding: 0;
        gap: 0;
        max-height: 520px;
      `;

    // Prevent events from bubbling out
    ['input', 'change', 'paste', 'cut', 'keydown', 'keyup', 'keypress', 'beforeinput'].forEach(t => {
      this.panel.addEventListener(t, (e) => { e.stopPropagation(); }, false);
    });

    // ---- Header (draggable) ----
    const header = document.createElement('div');
    header.style.cssText = `
        padding: 8px 12px;
        background: #1a1a1a;
        border-bottom: 1px solid #444;
        border-radius: 8px 8px 0 0;
        display: flex;
        justify-content: space-between;
        align-items: center;
        cursor: move;
      `;
    const titleBox = document.createElement('div');
    titleBox.style.cssText = 'display:flex;align-items:center;gap:8px;';
    const title = document.createElement('span');
    title.textContent = 'Relay';
    title.style.cssText = 'color:#fff;font-weight:600;font-size:13px;';
    // Status indicator
    this.statusDot = document.createElement('span');
    this.statusDot.style.cssText = 'width:8px;height:8px;border-radius:50%;background:#666;display:inline-block;';
    this.statusText = document.createElement('span');
    this.statusText.textContent = 'disconnected';
    this.statusText.style.cssText = 'color:#999;font-size:11px;';
    titleBox.appendChild(title);
    titleBox.appendChild(this.statusDot);
    titleBox.appendChild(this.statusText);
    const closeBtn = document.createElement('button');
    closeBtn.innerHTML = '&times;';
    closeBtn.style.cssText = 'background:none;border:none;color:#999;font-size:18px;cursor:pointer;padding:0 4px;';
    closeBtn.onclick = () => this.hide();
    header.appendChild(titleBox);
    header.appendChild(closeBtn);
    this.panel.appendChild(header);

    // ---- Config area ----
    const configArea = document.createElement('div');
    configArea.style.cssText = 'display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-bottom:1px solid #444;';


    // WS URL
    const r2 = this._makeRow();
    this.cfgWsUrl = this._makeInput('text', 'ws://localhost:3000/ws', '');
    r2.appendChild(this._makeLabel('WS:'));
    r2.appendChild(this.cfgWsUrl);
    configArea.appendChild(r2);

    // API Key
    const r3 = this._makeRow();
    this.cfgApiKey = this._makeInput('password', 'API Key (optional)', '');
    r3.appendChild(this._makeLabel('API Key:'));
    r3.appendChild(this.cfgApiKey);
    configArea.appendChild(r3);

    // Session + buttons
    const r4 = this._makeRow();
    this.cfgSession = this._makeInput('text', 'session-id', '');
    this.cfgSession.style.cssText += 'max-width:120px;';
    r4.appendChild(this._makeLabel('Session:'));
    r4.appendChild(this.cfgSession);
    this.connectBtn = this._makeBtn('Connect', '#2196f3', () => this._toggleConnect());
    r4.appendChild(this.connectBtn);
    r4.appendChild(this._makeBtn('Status', '#555', () => this._testStatus()));

    // Remote checkbox - forward relay<->LLM
    const remoteLabel = document.createElement('label');
    remoteLabel.style.cssText = 'display:flex;align-items:center;gap:3px;color:#aaa;font-size:11px;cursor:pointer;white-space:nowrap;';
    this.remoteChk = document.createElement('input');
    this.remoteChk.type = 'checkbox';
    this.remoteChk.style.cssText = 'margin:0;cursor:pointer;';
    this.remoteChk.onchange = () => { this.remoteEnabled = this.remoteChk.checked; };
    remoteLabel.appendChild(this.remoteChk);
    remoteLabel.appendChild(document.createTextNode('Remote'));
    r4.appendChild(remoteLabel);

    // Echo checkbox - show forwarded messages in chat log
    const echoLabel = document.createElement('label');
    echoLabel.style.cssText = 'display:flex;align-items:center;gap:3px;color:#aaa;font-size:11px;cursor:pointer;white-space:nowrap;';
    this.echoChk = document.createElement('input');
    this.echoChk.type = 'checkbox';
    this.echoChk.style.cssText = 'margin:0;cursor:pointer;';
    this.echoChk.onchange = () => { this.echoEnabled = this.echoChk.checked; };
    echoLabel.appendChild(this.echoChk);
    echoLabel.appendChild(document.createTextNode('Echo'));
    r4.appendChild(echoLabel);

    configArea.appendChild(r4);

    this.panel.appendChild(configArea);

    // ---- Chat test area ----
    this.chatLog = document.createElement('textarea');
    this.chatLog.readOnly = true;
    this.chatLog.style.cssText = `
        flex: 1;
        min-height: 140px;
        background: #1e1e1e;
        color: #d4d4d4;
        border: none;
        border-bottom: 1px solid #444;
        padding: 8px 10px;
        font-family: 'Consolas', 'Monaco', monospace;
        font-size: 12px;
        resize: none;
        outline: none;
      `;
    this.panel.appendChild(this.chatLog);

    // Chat input row
    const chatRow = document.createElement('div');
    chatRow.style.cssText = 'display:flex;gap:6px;padding:8px 10px;align-items:flex-start;';
    this.chatInput = document.createElement('textarea');
    this.chatInput.placeholder = 'Type a message to test... (Shift+Enter for newline)';
    this.chatInput.rows = 3;
    this.chatInput.style.cssText = `
        flex: 1;
        background: #1e1e1e;
        color: #d4d4d4;
        border: 1px solid #444;
        border-radius: 4px;
        padding: 5px 8px;
        font-size: 12px;
        outline: none;
        min-width: 0;
        resize: vertical;
        line-height: 1.4;
        font-family: 'Consolas', 'Monaco', monospace;
      `;
    this.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this._sendChat(); }
    });
    chatRow.appendChild(this.chatInput);
    const btnCol = document.createElement('div');
    btnCol.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
    btnCol.appendChild(this._makeBtn('Send', '#2196f3', () => this._sendChat()));
    btnCol.appendChild(this._makeBtn('Clear', '#ff9800', () => { this.chatLog.value = ''; }));
    btnCol.appendChild(this._makeBtn('Save', '#4caf50', () => this._saveConfig()));
    chatRow.appendChild(btnCol);
    this.panel.appendChild(chatRow);

    document.body.appendChild(this.panel);
    this._initDrag(header);
  }

  // ---- Config persistence ----

  async _saveConfig() {
    const cfg = {
      wsUrl: this.cfgWsUrl.value.trim(),
      apiKey: this.cfgApiKey.value,
      session: this.cfgSession.value.trim(),
      remoteEnabled: this.remoteEnabled,
      echoEnabled: this.echoEnabled
    };
    // Save sensitive fields (apiKey, session) to SecretStore
    try {
      await secretStore.setItem(RelayPanel.STORAGE_KEY, JSON.stringify(cfg));
    } catch (_) { }
    // Push to CONFIG so RelayWs picks it up
    CONFIG.set('relay.wsUrl', cfg.wsUrl);
    CONFIG.set('relay.apiKey', cfg.apiKey);
    CONFIG.set('relay.session', cfg.session);
    this._chatLog('[config] Saved');
  }

  async _restoreConfig() {
    // Restore from SecretStore
    try {
      const raw = await secretStore.getItem(RelayPanel.STORAGE_KEY);
      if (raw) {
        const cfg = JSON.parse(raw);
        this.cfgWsUrl.value = cfg.wsUrl || '';
        this.cfgApiKey.value = cfg.apiKey || '';
        this.cfgSession.value = cfg.session || '';
        // Restore checkbox states
        if (cfg.remoteEnabled) { this.remoteEnabled = true; this.remoteChk.checked = true; }
        if (cfg.echoEnabled) { this.echoEnabled = true; this.echoChk.checked = true; }
        // Push to CONFIG
        if (cfg.wsUrl) CONFIG.set('relay.wsUrl', cfg.wsUrl);
        if (cfg.apiKey) CONFIG.set('relay.apiKey', cfg.apiKey);
        if (cfg.session) CONFIG.set('relay.session', cfg.session);
      }
    } catch (_) { }
  }

  // Auto-connect if config is complete (called after agent_ready)
  tryAutoConnect() {
    const wsUrl = this.cfgWsUrl.value.trim();
    if (!wsUrl) return;
    const ws = window.Relay && window.Relay.ws;
    if (!ws || ws.connected) return;
    this._chatLog('[auto] Config complete, connecting...');
    ws.connect();
  }

  // ---- WebSocket events ----

  _bindWsEvents() {
    const ws = window.Relay && window.Relay.ws;
    if (!ws) return;
    ws.onStatus((status) => {
      this._updateStatus(status);
    });
    ws.onMessage((data) => {
      // WeChat QR code push: render floating image panel on page body
      if (data.type === 'wx_qrcode') {
        this._showWxQrcode(data.data);
        return;
      }
      // WeChat status push: log with [wx] prefix
      if (data.type === 'wx_status') {
        const wxStatus = data.data || {};
        this._chatLog('[wx] ' + wxStatus.status + (wxStatus.message ? ' ' + wxStatus.message : ''));
        return;
      }
      // Agent-to-agent message (type=agent_message): only webagent wraps it
          // as an LLM prompt; the reply then goes through the normal relay path.
          if (data.type === 'agent_message') {
            const fromName = String(data.sender || 'unknown');
            const agentText = String(data.content || data.text || '');
            this._chatLog('[agent] from ' + fromName + ': ' + agentText);
            if (agentText && this.remoteEnabled && this.metadslWorker) {
              const agentPrompt = '[agent message from ' + fromName + ']\n' + agentText +
                '\nIf you want to reply, use chat_to_agent("' + fromName + '", your reply). ' +
                'If no reply is needed, just reply "收到" in normal conversation without calling chat_to_agent.';
              this.metadslWorker.queueReply(agentPrompt, true, null);
            }
            return;
          }

          // Display server-push messages in chat log
      const msgText = data.content || data.text;
      if (data.type === 'message' && msgText) {
        // Check for /stop, /clrhist, /clearhistory commands (possibly with sender prefix like "[name] /cmd")
        const trimmed = String(msgText).trim();
        const cmdMatch = /^\[[^\]]*\]\s*(\/\S+)\s*$/.exec(trimmed) || [null, trimmed];
        const cmd = cmdMatch[1];
        if (cmd === '/stop') {
          this._chatLog('[stop] Received /stop command, clicking stop button');
          this._clickStopButton();
          return;
        }
        if (cmd === '/clrhist' || cmd === '/clearhistory') {
          this._chatLog('[clrhist] Received ' + cmd + ' command, clicking clear history button');
          this._clickClearHistoryButton();
          return;
        }
        if (cmd === '/wx_login' || cmd === '/wx_logout') {
          this._chatLog('[wx] Received ' + cmd + ' command, sending to bridge');
          const wsApi = window.Relay && window.Relay.ws;
          if (wsApi && wsApi.sendCommand) {
            wsApi.sendCommand(cmd === '/wx_login' ? 'wx_login' : 'wx_logout');
          } else {
            this._chatLog('[wx] sendCommand not available, bridge command ignored');
          }
          return;
        }
        this._chatLog('[server] ' + msgText);
        // Remote mode: forward relay message to LLM (no agent marker)
        if (this.remoteEnabled && this.metadslWorker) {
          this.metadslWorker.queueReply(msgText, true, data.channelId);
          if (this.echoEnabled) {
            this._chatLog('[remote->LLM] ' + msgText);
          }
        }
      } else {
        this._chatLog('[server] ' + JSON.stringify(data));
      }
    });
  }

  _showWxQrcode(payload) {
    let imgData = (payload && (payload.qrcode_img || payload.qrcodeimg)) || '';
    if (!imgData) {
      this._chatLog('[wx] QR code push received but image data is empty');
      return;
    }
    if (imgData.indexOf('data:image') !== 0) {
      imgData = 'data:image/png;base64,' + imgData;
    }
    let overlay = document.getElementById('wx-qrcode-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'wx-qrcode-overlay';
      overlay.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);' +
        'z-index:99999;background:#fff;padding:16px;border-radius:8px;' +
        'box-shadow:0 4px 24px rgba(0,0,0,0.35);font-family:sans-serif;text-align:center;';
      const title = document.createElement('div');
      title.textContent = 'WeChat Login QR Code';
      title.style.cssText = 'margin-bottom:8px;font-size:14px;color:#333;';
      const img = document.createElement('img');
      img.id = 'wx-qrcode-img';
      img.style.cssText = 'max-width:280px;max-height:280px;display:block;';
      const btn = document.createElement('button');
      btn.textContent = 'Close';
      btn.style.cssText = 'margin-top:10px;padding:4px 16px;border:1px solid #ccc;' +
        'border-radius:4px;background:#f5f5f5;cursor:pointer;';
      btn.onclick = function () { overlay.remove(); };
      overlay.appendChild(title);
      overlay.appendChild(img);
      overlay.appendChild(btn);
      document.body.appendChild(overlay);
    }
    overlay.querySelector('#wx-qrcode-img').src = imgData;
    this._chatLog('[wx] QR code received, shown in floating panel');
  }

  _updateStatus(status) {
    const colors = {
      'connecting': '#ff9800',
      'connected': '#4caf50',
      'disconnected': '#666',
      'error': '#f44336',
      'auth_ok': '#2196f3'
    };
    this.statusDot.style.background = colors[status] || '#666';
    this.statusText.textContent = status;
    // Update connect button text
    if (status === 'connected' || status === 'auth_ok') {
      this.connectBtn.textContent = 'Disconnect';
      this.connectBtn.style.background = '#f44336';
    } else if (status === 'disconnected' || status === 'error') {
      this.connectBtn.textContent = 'Connect';
      this.connectBtn.style.background = '#2196f3';
    }
  }

  async _toggleConnect() {
    const ws = window.Relay && window.Relay.ws;
    if (!ws) return;
    if (ws.connected) {
      ws.disconnect();
      this._chatLog('[ws] Disconnected');
    } else {
      // Push latest config to CONFIG before connecting
      await this._saveConfig();
      ws.connect();
      this._chatLog('[ws] Connecting...');
    }
  }

  // ---- Chat test ----

  async _sendChat() {
    const text = this.chatInput.value.trim();
    if (!text) return;
    this.chatInput.value = '';
    this._chatLog('[you] ' + text);

    const ws = window.Relay && window.Relay.ws;
    if (ws && ws.connected) {
      // Use WebSocket
      try {
        const resp = await ws.sendMessage(text);
        const wsText = resp && (resp.content || resp.text);
        if (wsText) {
          this._chatLog('[claw] ' + wsText);
        } else {
          this._chatLog('[claw] ' + JSON.stringify(resp));
        }
      } catch (e) {
        this._chatLog('[error] ' + e.message);
      }
    } else {
      this._chatLog('[error] WebSocket not connected');
    }
  }

  async _testStatus() {
    const ws = window.Relay && window.Relay.ws;
    const connected = !!(ws && ws.connected);
    this._chatLog('[status] WebSocket ' + (connected ? 'connected' : 'disconnected'));
  }

  _chatLog(msg) {
    const ts = new Date().toLocaleTimeString();
    this.chatLog.value += '[' + ts + '] ' + msg + '\n';
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  // Click the page stop button to abort LLM generation.
  // local-agent: text button #stop-btn
  // custom-llm: SVG icon button, stop = red el-icon (power-off)
  _clickStopButton() {
    const stopBtn = document.querySelector('#stop-btn:not(.stop-disabled)')
      || document.querySelector('.vac-svg-button i.el-icon[style*="red"]');
    if (stopBtn) {
      stopBtn.click();
      this._chatLog('[stop] Stop button clicked');
    } else {
      this._chatLog('[stop] Stop button not found or disabled');
    }
  }

  // Click the page clear history / clear context button.
  // local-agent: #clear-history-btn (has a confirm() dialog, suppressed below)
  // custom-llm: SVG icon button, clear = blue el-icon (#409EFC)
  _clickClearHistoryButton() {
    const clearBtn = document.querySelector('#clear-history-btn')
      || document.querySelector('.vac-svg-button i.el-icon[style*="409EFC"]');
    if (clearBtn) {
      // Newer local-agent builds answer the in-page confirm dialog through
      // this flag; window.confirm is still suppressed for older pages whose
      // handleClearHistory calls the native dialog synchronously.
      window.__clearHistoryAutoConfirm = true;
      const origConfirm = window.confirm;
      window.confirm = function () { return true; };
      try {
        clearBtn.click();
      } finally {
        window.confirm = origConfirm;
        window.__clearHistoryAutoConfirm = false;
      }

      this._chatLog('[clrhist] Clear history button clicked');
    } else {
      this._chatLog('[clrhist] Clear history button not found');
    }
  }

  // ---- Drag ----

  _initDrag(header) {
    const panel = this.panel;
    let dragging = false;
    let startX, startY, startLeft, startTop;
    header.addEventListener('mousedown', (e) => {
      const tag = e.target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'button') return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = panel.getBoundingClientRect();
      startLeft = rect.left;
      startTop = rect.top;
      panel.style.right = '';
      panel.style.bottom = '';
      panel.style.left = startLeft + 'px';
      panel.style.top = startTop + 'px';
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      panel.style.left = (startLeft + e.clientX - startX) + 'px';
      panel.style.top = (startTop + e.clientY - startY) + 'px';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
  }

  // ---- Show / hide ----

  show() {
    this.visible = true;
    this.panel.style.display = 'flex';
    if (this.onVisibilityChange) this.onVisibilityChange(true);
  }

  hide() {
    this.visible = false;
    this.panel.style.display = 'none';
    if (this.onVisibilityChange) this.onVisibilityChange(false);
  }

  toggle() {
    if (this.visible) this.hide(); else this.show();
  }

  // Forward LLM response to Relay via WebSocket.
  // Not connected is not a reason to drop: RelayWs.pushMessage queues the
  // text and flushes it after reconnect + auth.
  forwardToRelay(text) {
    if (!this.remoteEnabled) return;
    const ws = window.Relay && window.Relay.ws;
    if (ws) {
      const delivered = ws.pushMessage(text);
      if (this.echoEnabled && delivered) {
        this._chatLog('[LLM->remote] ' + text.substring(0, 200) + (text.length > 200 ? '...' : ''));
      }
    }
  }
}
