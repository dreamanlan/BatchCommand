// ============================================================================
// AgentPanel - Visual Control Panel
// ============================================================================
class AgentPanel {
  // Runtime state that has to survive a page reload. Kept out of the
  // Export/Import key list on purpose: that one carries configuration, this
  // one carries what the agent was doing (auto plan, lock, panel visibility).
  // sessionStorage, not localStorage: the point is to get through a reload,
  // not to remember it for the next session - otherwise yesterday's
  // "auto plan off" would silently apply to a page opened tomorrow.
  static RUNTIME_STATE_KEY = 'inject_runtime_state';
  // The agent lock also survives a window recreation (the memory guard
  // restart reopens the browser; sessionStorage does not survive that) via
  // this localStorage backup, consumed by applyRuntimeState while the
  // deadline is still unexpired. See _applyLockBackup.
  static LOCK_STATE_KEY = 'inject_lock_state';

  constructor(bridge, metadslMonitor, pageAdapter, metadslWorker) {
    this.bridge = bridge;
    this.metadslMonitor = metadslMonitor;
    this.pageAdapter = pageAdapter;
    this.metadslWorker = metadslWorker;
    this.visible = false;
    this.panel = null;
    this.logArea = null;
    this.metadslButton = null;
    this.llmTypeLabel = null;
    this.stateUpdateTimer = null;
    // Renderer memory shown next to the LLM type (see setRendererMemory)
    this._llmBaseText = null;
    this._llmBaseColor = null;
    this._memText = '';
    this._memOver = false;

    this.createPanel();
    this.updateLLMType();
  }

  createPanel() {
    const userName = this.bridge.getUserName();
    const itsMe = userName == "dreamanlan" || userName == "dreaman" || userName == "lanxiang";
    // Create panel element
    this.panel = document.createElement('div');
    this.panel.id = 'agent-control-panel';
    this.panel.style.cssText = `
        position: fixed;
        ${CONFIG.panelPosition === 'bottom-right' ? 'right: 20px; bottom: 20px;' : 'left: 20px; top: 20px;'}
        width: ${CONFIG.panelWidth}px;
        height: ${CONFIG.panelHeight}px;
        background: #2d2d2d;
        border: 1px solid #444;
        border-radius: 8px;
        display: none;
        flex-direction: column;
        z-index: 10000;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
        resize: both;
        overflow: hidden;
        min-width: ${CONFIG.panelMinWidth}px;
        min-height: ${CONFIG.panelMinHeight}px;
      `;

    // Prevent all events from bubbling out of the panel
    // This ensures panel operations don't trigger external MutationObserver
    ['input', 'change', 'paste', 'cut', 'keydown', 'keyup', 'keypress', 'beforeinput'].forEach(eventType => {
      this.panel.addEventListener(eventType, (e) => {
        // Do not block input/change on range sliders; they need the event
        // to reach their own listeners (capturing here would prevent that).
        if ((eventType === 'input' || eventType === 'change') && e.target && e.target.type === 'range') {
          return;
        }
        e.stopPropagation();
      }, true);
    });

    // Create header
    const header = document.createElement('div');
    header.style.cssText = `
        padding: 10px 15px;
        background: #1a1a1a;
        border-bottom: 1px solid #444;
        border-radius: 8px 8px 0 0;
        display: flex;
        justify-content: space-between;
        align-items: center;
        cursor: move;
      `;

    const titleContainer = document.createElement('div');
    titleContainer.style.cssText = `
        display: flex;
        flex-direction: column;
        gap: 4px;
      `;

    const title = document.createElement('span');
    title.textContent = 'Agent Control Panel';
    title.style.cssText = `
        color: #fff;
        font-weight: 600;
        font-size: 14px;
      `;

    this.llmTypeLabel = document.createElement('span');
    this.llmTypeLabel.textContent = 'LLM: unknown';
    this.llmTypeLabel.style.cssText = `
        color: #999;
        font-size: 11px;
        font-weight: normal;
      `;

    titleContainer.appendChild(title);
    titleContainer.appendChild(this.llmTypeLabel);

    const closeBtn = document.createElement('button');
    closeBtn.innerHTML = '&times;';
    closeBtn.style.cssText = `
        background: none;
        border: none;
        color: #999;
        font-size: 20px;
        cursor: pointer;
        padding: 0 5px;
      `;
    closeBtn.onclick = () => this.hide();

    header.appendChild(titleContainer);
    header.appendChild(closeBtn);
    this.panel.appendChild(header);

    // Create state display bar
    this.stateBar = document.createElement('div');
    this.stateBar.style.cssText = `
        padding: 6px 8px;
        background: #1e1e1e;
        border-bottom: 1px solid #444;
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11px;
        gap: 5px;
      `;

    this.stateLabel = document.createElement('span');
    this.stateLabel.style.cssText = `
        color: #fff;
        font-weight: 500;
        padding: 3px 7px;
        border-radius: 4px;
        background: #555;
      `;

    this.stateInfo = document.createElement('span');
    this.stateInfo.style.cssText = `
        color: #999;
        font-size: 11px;
        flex: 1;
      `;

    // Create log level filter buttons (compact icon style)
    const logFilterContainer = document.createElement('div');
    logFilterContainer.style.cssText = `
        display: flex;
        gap: 5px;
        align-items: center;
      `;

    // Console output toggle button
    const consoleBtn = document.createElement('button');
    consoleBtn.textContent = 'C';
    consoleBtn.title = 'Toggle console.log output';
    const consoleBtnColor = '#795548';
    consoleBtn.style.cssText = `
        background: ${CONFIG.consoleOutput ? consoleBtnColor : '#555'};
        border: 1px solid ${consoleBtnColor};
        color: #fff;
        cursor: pointer;
        padding: 3px 7px;
        border-radius: 4px;
        font-size: 11px;
        font-weight: bold;
        transition: all 0.2s;
        opacity: ${CONFIG.consoleOutput ? '1' : '0.4'};
      `;
    consoleBtn.onclick = () => {
      CONFIG.consoleOutput = !CONFIG.consoleOutput;
      consoleBtn.style.background = CONFIG.consoleOutput ? consoleBtnColor : '#555';
      consoleBtn.style.opacity = CONFIG.consoleOutput ? '1' : '0.4';
      this.log(`Console output ${CONFIG.consoleOutput ? 'enabled' : 'disabled'}`);
    };
    logFilterContainer.appendChild(consoleBtn);

    const logLevels = [
      { key: 'debug', icon: '🔍', color: '#2196f3', title: 'Debug' },
      { key: 'info', icon: '📝', color: '#4caf50', title: 'Info' },
      { key: 'warn', icon: '⚠️', color: '#ff9800', title: 'Warn' },
      { key: 'error', icon: '❌', color: '#f44336', title: 'Error' }
    ];

    logLevels.forEach(level => {
      const btn = document.createElement('button');
      btn.textContent = level.icon;
      btn.title = `Toggle ${level.title} logs`;
      btn.style.cssText = `
          background: ${CONFIG.logLevels[level.key] ? level.color : '#555'};
          border: 1px solid ${level.color};
          color: #fff;
          cursor: pointer;
          padding: 3px 7px;
          border-radius: 4px;
          font-size: 11px;
          transition: all 0.2s;
          opacity: ${CONFIG.logLevels[level.key] ? '1' : '0.4'};
        `;
      btn.onclick = () => {
        CONFIG.logLevels[level.key] = !CONFIG.logLevels[level.key];
        btn.style.background = CONFIG.logLevels[level.key] ? level.color : '#555';
        btn.style.opacity = CONFIG.logLevels[level.key] ? '1' : '0.4';
        this.log(`${level.icon} ${level.title} logs ${CONFIG.logLevels[level.key] ? 'enabled' : 'disabled'}`);
      };
      logFilterContainer.appendChild(btn);
    });

    this.stateBar.appendChild(this.stateLabel);
    this.stateBar.appendChild(this.stateInfo);
    this.stateBar.appendChild(logFilterContainer);

    // Export config button
    const exportBtn = document.createElement('button');
    exportBtn.textContent = 'Export';
    exportBtn.style.cssText = `
        padding: 3px 7px;
        background: #00796b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.stateBar.appendChild(exportBtn);

    // Import config button + hidden file input
    const importBtn = document.createElement('button');
    importBtn.textContent = 'Import';
    importBtn.style.cssText = `
        padding: 3px 7px;
        background: #00796b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    // Shared inline dialog for Export (password only) and Import (file + password)
    let _dlgCallback = null;
    let _dlgMode = null; // 'export' or 'import'
    const dlgOverlay = document.createElement('div');
    dlgOverlay.style.cssText = `
        display:none; position:fixed; top:0; left:0; width:100%; height:100%;
        background:rgba(0,0,0,0.5); z-index:999999; align-items:center; justify-content:center;
      `;
    const dlgBox = document.createElement('div');
    dlgBox.style.cssText = `
        background:#333; padding:16px; border-radius:8px; min-width:280px; text-align:center;
      `;
    const dlgTitle = document.createElement('div');
    dlgTitle.style.cssText = 'color:#eee; margin-bottom:10px; font-size:14px; font-weight:bold;';
    // File chooser row (import only)
    const fileRow = document.createElement('div');
    fileRow.style.cssText = 'margin-bottom:10px; display:none;';
    const fileChooseBtn = document.createElement('button');
    fileChooseBtn.textContent = 'Choose File...';
    fileChooseBtn.style.cssText = `
        padding:4px 12px; background:#555; color:white; border:none;
        border-radius:4px; cursor:pointer; font-size:12px;
      `;
    const fileNameLabel = document.createElement('span');
    fileNameLabel.style.cssText = 'color:#aaa; margin-left:8px; font-size:12px;';
    fileNameLabel.textContent = 'No file selected';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.enc';
    fileInput.style.display = 'none';
    fileChooseBtn.onclick = () => { fileInput.value = ''; fileInput.click(); };
    fileInput.addEventListener('change', () => {
      if (fileInput.files[0]) {
        fileNameLabel.textContent = fileInput.files[0].name;
        fileNameLabel.style.color = '#8f8';
      } else {
        fileNameLabel.textContent = 'No file selected';
        fileNameLabel.style.color = '#aaa';
      }
    });
    fileRow.appendChild(fileChooseBtn);
    fileRow.appendChild(fileNameLabel);
    fileRow.appendChild(fileInput);
    // Password row
    const pwdLabel = document.createElement('div');
    pwdLabel.style.cssText = 'color:#ccc; margin-bottom:4px; font-size:12px; text-align:left;';
    const pwdInput = document.createElement('input');
    pwdInput.type = 'password';
    pwdInput.style.cssText = `
        width:90%; padding:5px; margin-bottom:10px; border:1px solid #666;
        border-radius:4px; background:#222; color:#eee; font-size:13px;
      `;
    // Button bar
    const dlgBtnBar = document.createElement('div');
    dlgBtnBar.style.cssText = 'display:flex; gap:8px; justify-content:center;';
    const dlgOk = document.createElement('button');
    dlgOk.textContent = 'OK';
    dlgOk.style.cssText = `
        padding:4px 16px; background:#00796b; color:white; border:none;
        border-radius:4px; cursor:pointer; font-size:12px;
      `;
    const dlgCancel = document.createElement('button');
    dlgCancel.textContent = 'Cancel';
    dlgCancel.style.cssText = `
        padding:4px 16px; background:#666; color:white; border:none;
        border-radius:4px; cursor:pointer; font-size:12px;
      `;
    dlgBtnBar.appendChild(dlgOk);
    dlgBtnBar.appendChild(dlgCancel);
    dlgBox.appendChild(dlgTitle);
    dlgBox.appendChild(fileRow);
    dlgBox.appendChild(pwdLabel);
    dlgBox.appendChild(pwdInput);
    dlgBox.appendChild(dlgBtnBar);
    dlgOverlay.appendChild(dlgBox);
    document.body.appendChild(dlgOverlay);
    const showDialog = (mode, callback) => {
      _dlgMode = mode;
      _dlgCallback = callback;
      pwdInput.value = '';
      fileInput.value = '';
      fileNameLabel.textContent = 'No file selected';
      fileNameLabel.style.color = '#aaa';
      if (mode === 'import') {
        dlgTitle.textContent = 'Import Config';
        pwdLabel.textContent = 'Decryption password:';
        fileRow.style.display = 'block';
      } else {
        dlgTitle.textContent = 'Export Config';
        pwdLabel.textContent = 'Encryption password:';
        fileRow.style.display = 'none';
      }
      dlgOverlay.style.display = 'flex';
      pwdInput.focus();
    };
    const hideDialog = () => {
      dlgOverlay.style.display = 'none';
      _dlgCallback = null;
      _dlgMode = null;
    };
    dlgOk.onclick = () => {
      const pwd = pwdInput.value;
      if (!pwd) { pwdInput.focus(); return; }
      if (_dlgMode === 'import' && (!fileInput.files || !fileInput.files[0])) {
        fileChooseBtn.focus();
        return;
      }
      const cb = _dlgCallback;
      const file = _dlgMode === 'import' ? fileInput.files[0] : null;
      hideDialog();
      if (cb) cb(pwd, file);
    };
    dlgCancel.onclick = () => { hideDialog(); };
    pwdInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') dlgOk.click();
      if (e.key === 'Escape') hideDialog();
    });
    exportBtn.onclick = () => {
      console.log('[Export] Export button clicked');
      showDialog('export', (pwd) => {
        console.log('[Export] Password confirmed');
        this._exportData(pwd);
      });
    };
    importBtn.onclick = () => {
      console.log('[Import] Import button clicked');
      showDialog('import', (pwd, file) => {
        console.log('[Import] Confirmed, file:', file.name, 'size:', file.size);
        this._importData(file, pwd);
      });
    };
    this.stateBar.appendChild(importBtn);

    this.panel.appendChild(this.stateBar);

    // Create button bar
    const buttonBar = document.createElement('div');
    buttonBar.style.cssText = `
        padding: 6px 8px;
        background: #252525;
        border-bottom: 1px solid #444;
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
      `;

    // Test connection button
    const testBtn = document.createElement('button');
    testBtn.textContent = 'Test';
    testBtn.style.cssText = `
        padding: 3px 7px;
        background: #2196f3;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    testBtn.onclick = () => this.testConnection();

    // MetaDSL toggle button
    this.metadslButton = document.createElement('button');
    this.metadslButton.textContent = 'Start';
    this.metadslButton.style.cssText = `
        padding: 3px 7px;
        background: #4caf50;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.metadslButton.onclick = () => this.toggleMetaDSL();

    // MeetingRoom button - open meeting room in new window
    const meetingRoomBtn = document.createElement('button');
    meetingRoomBtn.textContent = 'Meeting';
    meetingRoomBtn.style.cssText = `
        padding: 3px 7px;
        background: #00897b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    meetingRoomBtn.onclick = () => this.openMeetingRoom();

    // Proxy button - open Online Proxy in new window
    const proxyBtn = document.createElement('button');
    proxyBtn.textContent = 'Proxy';
    proxyBtn.style.cssText = `
        padding: 3px 7px;
        background: #00897b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    proxyBtn.onclick = () => window.open('https://www.gamexyz.net:8080');

    // Clear log button
    const clearBtn = document.createElement('button');
    clearBtn.textContent = 'Clear Log';
    clearBtn.style.cssText = `
        padding: 3px 7px;
        background: #ff9800;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    clearBtn.onclick = () => this.clearLog();

    // Copy page HTML button
    const copyHtmlBtn = document.createElement('button');
    copyHtmlBtn.textContent = 'Copy Sel';
    copyHtmlBtn.style.cssText = `
        padding: 3px 7px;
        background: #9c27b0;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    copyHtmlBtn.onclick = () => this.copyPageHTML();

    // Execute MetaDSL button
    const execMetaDslBtn = document.createElement('button');
    execMetaDslBtn.textContent = 'Exec DSL(r)';
    execMetaDslBtn.style.cssText = `
        padding: 3px 7px;
        background: #673ab7;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    execMetaDslBtn.onclick = () => this.runMetaDSL();

    // Execute Browser-process DSL button (this one asks the browser process to run the snippet via the
    // exec_bdsl cefQuery action, see script.dsl on_browser_cef_query).
    const execBdslBtn = document.createElement('button');
    execBdslBtn.textContent = 'Exec DSL(b)';
    execBdslBtn.style.cssText = `
        padding: 3px 7px;
        background: #e65100;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    execBdslBtn.onclick = () => this.runBrowserDSL();

    // Execute Agent MetaDSL button (standalone AgentCore via the relay)
    const execAgentMetaDslBtn = document.createElement('button');
    execAgentMetaDslBtn.textContent = 'Exec DSL(a)';
    execAgentMetaDslBtn.style.cssText = `
        padding: 3px 7px;
        background: #009688;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    execAgentMetaDslBtn.onclick = () => this.runAgentMetaDSL();

    // Execute JavaScript button
    const execJsBtn = document.createElement('button');
    execJsBtn.textContent = 'Exec JS';
    execJsBtn.style.cssText = `
        padding: 3px 7px;
        background: #f44336;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    execJsBtn.onclick = () => this.executeJavascript();

    // Clear operation queue button
    const clearQueueBtn = document.createElement('button');
    clearQueueBtn.textContent = 'Clr Queue';
    clearQueueBtn.style.cssText = `
        padding: 3px 7px;
        background: #ff5722;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    clearQueueBtn.onclick = () => this.clearOperationQueue();

    // Auto Plan toggle button
    this.autoPlanButton = document.createElement('button');
    this.autoPlanButton.textContent = '✓ Auto Plan';
    this.autoPlanButton.style.cssText = `
        padding: 3px 7px;
        background: #4caf50;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.autoPlanButton.onclick = () => this.toggleAutoPlan();

    // Hyarena button - open Hyarena chat in new window
    const hyarenaBtn = document.createElement('button');
    hyarenaBtn.textContent = 'Hyarena';
    hyarenaBtn.style.cssText = `
        padding: 3px 7px;
        background: #00897b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    hyarenaBtn.onclick = () => window.open('https://hyarena.woa.com/chat');

    // Venus button - open Venus chat in new window
    const venusBtn = document.createElement('button');
    venusBtn.textContent = 'Venus';
    venusBtn.style.cssText = `
        padding: 3px 7px;
        background: #00897b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    venusBtn.onclick = () => window.open('https://ai.woa.com/#/chat');

    // GoogleAi button - open Google AI in new window
    const geminiBtn = document.createElement('button');
    geminiBtn.textContent = 'Gemini';
    geminiBtn.style.cssText = `
        padding: 3px 7px;
        background: #6b807d;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    geminiBtn.onclick = () => window.open('https://gemini.google.com/app');

    // GeminiProxy button - open Gemini AI via a web proxy in new window
    const geminiProxyBtn = document.createElement('button');
    geminiProxyBtn.textContent = 'Gemini(can\'t login)';
    geminiProxyBtn.style.cssText = `
        padding: 3px 7px;
        background: #636363;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    geminiProxyBtn.onclick = () => window.open('https://gemini.google.com/app');

    // OpenAi button - open OpenAi AI in new window
    const openAiBtn = document.createElement('button');
    openAiBtn.textContent = 'OpenAi';
    openAiBtn.style.cssText = `
        padding: 3px 7px;
        background: #00897b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    openAiBtn.onclick = () => window.open('https://chatgpt.com');

    // iMate button - open iMate chat in new window
    const imateBtn = document.createElement('button');
    imateBtn.textContent = 'iMate';
    imateBtn.style.cssText = `
        padding: 3px 7px;
        background: #00897b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    imateBtn.onclick = () => window.open('https://imate.woa.com/chat');

    // With button - open With chat in new window
    const withBtn = document.createElement('button');
    withBtn.textContent = 'With';
    withBtn.style.cssText = `
        padding: 3px 7px;
        background: #00897b;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    withBtn.onclick = () => window.open('https://with.woa.com/chats');

    // GoogleAi button - open Google AI in new window
    const googleAiBtn = document.createElement('button');
    googleAiBtn.textContent = 'GoogleAi';
    googleAiBtn.style.cssText = `
        padding: 3px 7px;
        background: #798886;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    googleAiBtn.onclick = () => window.open('https://www.google.com/ai');

    // Second button row for AI site entries
    const aiBar = document.createElement('div');
    aiBar.style.cssText = `
        padding: 6px 8px;
        background: #252525;
        border-bottom: 1px solid #444;
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
      `;
    if (itsMe) {
      aiBar.appendChild(hyarenaBtn);
    }
    aiBar.appendChild(venusBtn);
    aiBar.appendChild(geminiBtn);
    aiBar.appendChild(geminiProxyBtn);
    aiBar.appendChild(openAiBtn);
    aiBar.appendChild(imateBtn);
    aiBar.appendChild(withBtn);
    aiBar.appendChild(googleAiBtn);

    buttonBar.appendChild(testBtn);
    buttonBar.appendChild(this.metadslButton);
    if (itsMe) {
      buttonBar.appendChild(meetingRoomBtn);
      buttonBar.appendChild(proxyBtn);
    }
    buttonBar.appendChild(clearQueueBtn);
    buttonBar.appendChild(clearBtn);
    buttonBar.appendChild(copyHtmlBtn);
    buttonBar.appendChild(execMetaDslBtn);
    buttonBar.appendChild(execBdslBtn);
    buttonBar.appendChild(execAgentMetaDslBtn);
    buttonBar.appendChild(execJsBtn);

    // Option bar: Auto Plan + toggle options
    const optionBar = document.createElement('div');
    optionBar.style.cssText = `
        padding: 6px 8px;
        background: #252525;
        border-bottom: 1px solid #444;
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
      `;

    // Collapse Agent Reply toggle button
    this.collapseReplyButton = document.createElement('button');
    this.collapseReplyButton.textContent = CONFIG.config.panel.collapseAgentReply ? '✓ Collapse Reply' : '✗ Collapse Reply';
    this.collapseReplyButton.style.cssText = `
        padding: 3px 7px;
        background: ${CONFIG.config.panel.collapseAgentReply ? '#4caf50' : '#666'};
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.collapseReplyButton.onclick = () => this.toggleCollapseReply();

    // Hide MetaDSL Block toggle button
    this.hideBlockButton = document.createElement('button');
    this.hideBlockButton.textContent = CONFIG.config.panel.hideMetaDslBlock ? '✓ Hide DSL Block' : '✗ Hide DSL Block';
    this.hideBlockButton.style.cssText = `
        padding: 3px 7px;
        background: ${CONFIG.config.panel.hideMetaDslBlock ? '#4caf50' : '#666'};
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.hideBlockButton.onclick = () => this.toggleHideBlock();

    optionBar.appendChild(this.autoPlanButton);
    optionBar.appendChild(this.collapseReplyButton);
    optionBar.appendChild(this.hideBlockButton);

    // Streaming Page toggle button
    this.streamingPageButton = document.createElement('button');
    this.streamingPageButton.textContent = CONFIG.config.panel.streamingPage ? '\u2713 Streaming' : '\u2717 Streaming';
    this.streamingPageButton.style.cssText = `
        padding: 3px 7px;
        background: ${CONFIG.config.panel.streamingPage ? '#4caf50' : '#666'};
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.streamingPageButton.onclick = () => this.toggleStreamingPage();
    optionBar.appendChild(this.streamingPageButton);

    // Toggle Chat Input Panel button (default hidden)
    this.toggleChatButton = document.createElement('button');
    this.toggleChatButton.textContent = '\u2717 Chat Panel';
    this.toggleChatButton.style.cssText = `
        padding: 3px 7px;
        background: #666;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.toggleChatButton.onclick = () => this.toggleChatPanel();
    optionBar.appendChild(this.toggleChatButton);

    // Toggle Relay Panel button (default hidden)
    this.toggleClawButton = document.createElement('button');
    this.toggleClawButton.textContent = '\u2717 Relay';
    this.toggleClawButton.style.cssText = `
        padding: 3px 7px;
        background: #666;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.toggleClawButton.onclick = () => this.toggleClawPanel();
    if (itsMe) {
      optionBar.appendChild(this.toggleClawButton);
    }

    // Toggle Project Panel button (default visible)
    this.toggleProjectButton = document.createElement('button');
    this.toggleProjectButton.textContent = '\u2713 Project';
    this.toggleProjectButton.style.cssText = `
        padding: 3px 7px;
        background: #4caf50;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.toggleProjectButton.onclick = () => this.toggleProjectPanel();
    optionBar.appendChild(this.toggleProjectButton);

    // JS Hot Reload toggle button
    this.jsHotReloadButton = document.createElement('button');
    this.jsHotReloadButton.textContent = CONFIG.config.panel.jsHotReload ? '\u2713 JS Reload' : '\u2717 JS Reload';
    this.jsHotReloadButton.style.cssText = `
        padding: 3px 7px;
        background: ${CONFIG.config.panel.jsHotReload ? '#4caf50' : '#666'};
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.jsHotReloadButton.onclick = () => this.toggleJsHotReload();
    optionBar.appendChild(this.jsHotReloadButton);

    // Keep MetaDSL Lines toggle button (default off: use [...metadsl...] placeholder)
    this.keepMetaDslLinesButton = document.createElement('button');
    this.keepMetaDslLinesButton.textContent = CONFIG.config.panel.keepMetaDslLines ? '\u2713 Keep DSL' : '\u2717 Keep DSL';
    this.keepMetaDslLinesButton.style.cssText = `
        padding: 3px 7px;
        background: ${CONFIG.config.panel.keepMetaDslLines ? '#4caf50' : '#666'};
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
      `;
    this.keepMetaDslLinesButton.onclick = () => this.toggleKeepMetaDslLines();
    optionBar.appendChild(this.keepMetaDslLinesButton);

    // Sync the persisted state to the local-agent MessageHandler once it exists
    // (script init order between the injected panel and the page app varies).
    const _syncKeepMetaDsl = () => {
      if (window.messageHandler && typeof window.messageHandler.setKeepMetaDslLines === 'function') {
        window.messageHandler.setKeepMetaDslLines(CONFIG.config.panel.keepMetaDslLines);
        return true;
      }
      return false;
    };
    if (!_syncKeepMetaDsl()) setTimeout(_syncKeepMetaDsl, 2000);

    this.panel.appendChild(optionBar);

    // LLM response timeout slider bar
    const timeoutBar = document.createElement('div');
    timeoutBar.style.cssText = `
        padding: 6px 8px;
        background: #252525;
        border-bottom: 1px solid #444;
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        color: #ccc;
      `;

    const timeoutLabel = document.createElement('span');
    timeoutLabel.textContent = 'LLM Timeout';
    timeoutLabel.style.cssText = `white-space: nowrap;`;
    timeoutBar.appendChild(timeoutLabel);

    const timeoutSlider = document.createElement('input');
    timeoutSlider.type = 'range';
    timeoutSlider.min = '1';
    timeoutSlider.max = '30';
    timeoutSlider.step = '1';
    timeoutSlider.value = String(CONFIG.config.panel.llmResponseTimeoutMin);
    timeoutSlider.style.cssText = `
        flex: 1;
        cursor: pointer;
        accent-color: #4caf50;
      `;
    timeoutBar.appendChild(timeoutSlider);

    const timeoutValue = document.createElement('span');
    timeoutValue.textContent = CONFIG.config.panel.llmResponseTimeoutMin + ' min';
    timeoutValue.style.cssText = `min-width: 48px; text-align: right; white-space: nowrap;`;
    timeoutBar.appendChild(timeoutValue);

    timeoutSlider.addEventListener('input', () => {
      const v = parseInt(timeoutSlider.value, 10);
      timeoutValue.textContent = v + ' min';
      // Update config live so timeout takes effect immediately
      CONFIG.config.panel.llmResponseTimeoutMin = v;
      CONFIG.saveConfig();
    });
    timeoutSlider.addEventListener('change', () => {
      const val = parseInt(timeoutSlider.value, 10);
      CONFIG.set('panel.llmResponseTimeoutMin', val);
      this.log('LLM response timeout set to ' + val + ' min');
    });

    // Lock Agent toggle button (default off) - shares the timeout row
    this.lockAgentButton = document.createElement('button');
    this.lockAgentButton.textContent = '\u2717 Lock Agent';
    this.lockAgentButton.style.cssText = `
        padding: 3px 7px;
        background: #666;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
        white-space: nowrap;
      `;
    this.lockAgentButton.onclick = () => this.toggleLockAgent();
    timeoutBar.appendChild(this.lockAgentButton);

    // Lock Time label
    const lockTimeLabel = document.createElement('span');
    lockTimeLabel.textContent = 'Lock Time';
    lockTimeLabel.style.cssText = `white-space: nowrap;`;
    timeoutBar.appendChild(lockTimeLabel);

    // Lock Time slider (1 ~ 7200 minutes)
    const lockTimeSlider = document.createElement('input');
    lockTimeSlider.type = 'range';
    lockTimeSlider.min = '1';
    lockTimeSlider.max = '7200';
    lockTimeSlider.step = '1';
    lockTimeSlider.value = String(CONFIG.config.panel.lockTimeMin);
    lockTimeSlider.style.cssText = `
        flex: 1;
        cursor: pointer;
        accent-color: #ff5722;
      `;
    timeoutBar.appendChild(lockTimeSlider);

    const lockTimeValue = document.createElement('span');
    lockTimeValue.textContent = CONFIG.config.panel.lockTimeMin + ' min';
    lockTimeValue.style.cssText = `min-width: 60px; text-align: right; white-space: nowrap;`;
    timeoutBar.appendChild(lockTimeValue);

    lockTimeSlider.addEventListener('input', () => {
      const v = parseInt(lockTimeSlider.value, 10);
      lockTimeValue.textContent = v + ' min';
      // Update config live so a new lock uses the latest value
      CONFIG.config.panel.lockTimeMin = v;
      CONFIG.saveConfig();
    });
    lockTimeSlider.addEventListener('change', () => {
      const val = parseInt(lockTimeSlider.value, 10);
      CONFIG.set('panel.lockTimeMin', val);
      this.log('Lock time set to ' + val + ' min');
    });

    this.panel.appendChild(timeoutBar);

    this.panel.appendChild(buttonBar);

    this.panel.appendChild(aiBar);

    // Create MetaDSL input area
    this.scriptInput = document.createElement('textarea');
    this.scriptInput.placeholder = 'Enter MetaDSL/Javascript here to execute...';
    this.scriptInput.value = 'format("base_path:{0}\\napp_dir:\\n{1}\\nis_mac:{2}\\nuser:{3}",basepath,appdir,ismac,@UserName);';
    this.scriptInput.style.cssText = `
        height: 100px;
        background: #2d2d2d;
        color: #d4d4d4;
        border: 1px solid #444;
        border-left: 3px solid #673ab7;
        padding: 10px;
        font-family: 'Consolas', 'Monaco', monospace;
        font-size: 12px;
        resize: vertical;
        outline: none;
        margin-bottom: 5px;
      `;

    // Prevent MutationObserver from triggering during input operations
    // Use throttling to reduce disconnect/reconnect frequency
    let metadslInputThrottleTimer = null;
    this.scriptInput.addEventListener('beforeinput', (e) => {
      e.stopPropagation();

      if (this.metadslMonitor && this.metadslMonitor.enabled) {
        // Only disconnect once at the start of input session
        if (!metadslInputThrottleTimer) {
          this.metadslMonitor.enabled = false;
          if (this.metadslMonitor.observer) {
            this.metadslMonitor.observer.disconnect();
          }
        }

        // Reset timer on each input (throttle)
        if (metadslInputThrottleTimer) {
          clearTimeout(metadslInputThrottleTimer);
        }

        metadslInputThrottleTimer = setTimeout(() => {
          if (this.metadslMonitor) {
            this.metadslMonitor.enabled = true;
            if (this.metadslMonitor.observer && this.metadslMonitor.chatContainer) {
              // Same options as the initial observe() in startCodeBlockObserver:
              // characterData is required, otherwise streaming text updates are
              // no longer seen after a re-attach.
              this.metadslMonitor.observer.observe(this.metadslMonitor.chatContainer, {
                childList: true,
                subtree: true,
                characterData: true
              });
            }
          }
          metadslInputThrottleTimer = null;
        }, CONFIG.mutationObserverRestartDelay);
      }
    }, true);

    this.scriptInput.addEventListener('paste', (e) => {
      e.stopPropagation();
    }, true);

    this.scriptInput.addEventListener('input', (e) => {
      e.stopPropagation();
    }, true);

    this.panel.appendChild(this.scriptInput);

    // Create log area
    this.logArea = document.createElement('textarea');
    this.logArea.readOnly = true;
    this.logArea.style.cssText = `
        flex: 1;
        background: #1e1e1e;
        color: #d4d4d4;
        border: none;
        padding: 10px;
        font-family: 'Consolas', 'Monaco', monospace;
        font-size: 12px;
        resize: none;
        outline: none;
      `;
    this.panel.appendChild(this.logArea);

    // Add to document
    document.body.appendChild(this.panel);

    // Make panel draggable
    this.makeDraggable(header, this.panel);

    // Make panel resizable
    this.makeResizable(this.panel);

    // Update button state based on actual monitor status
    this.updateMetaDSLButtonState();
  }

  updateMetaDSLButtonState() {
    if (this.metadslMonitor.started) {
      this.metadslButton.textContent = 'Stop';
      this.metadslButton.style.background = '#ff9800';
    } else {
      this.metadslButton.textContent = 'Start';
      this.metadslButton.style.background = '#4caf50';
    }
  }

  updateStateDisplay() {
    if (!this.stateLabel || !this.stateInfo) {
      return;
    }

    // Refresh lock agent button so auto-expiry is reflected in the UI
    this.updateLockAgentButtonState();

    if (!this.metadslMonitor) {
      return;
    }

    const state = this.metadslMonitor.currentStateName;
    const stateColors = {
      'USER_INPUT': '#2196f3',           // Blue
      'LLM_RESPONDING': '#ff9800',       // Orange
      'SCANNING_CODE_BLOCKS': '#9c27b0', // Purple
      'AGENT_EXECUTING': '#4caf50'       // Green
    };

    const stateNames = {
      'USER_INPUT': 'User Input',
      'LLM_RESPONDING': 'LLM Responding',
      'SCANNING_CODE_BLOCKS': 'Scanning Blocks',
      'AGENT_EXECUTING': 'Agent Executing'
    };

    // Update state label
    this.stateLabel.textContent = stateNames[state] || state;
    this.stateLabel.style.background = stateColors[state] || '#555';

    // Calculate state duration
    const history = this.metadslMonitor.stateHistory;
    let duration = 0;
    let lastTransitionTime = 0;
    if (history && history.length > 0) {
      const lastTransition = history[history.length - 1];
      if (lastTransition && lastTransition.timestamp) {
        lastTransitionTime = lastTransition.timestamp;
        duration = Math.floor((Date.now() - lastTransition.timestamp) / 1000);
      }
    }

    // Get operation queue length and send/receive queue length
    const queueLength = this.metadslMonitor.operationQueue ? this.metadslMonitor.operationQueue.length : 0;
    const sendQueueLength = this.metadslWorker ? this.metadslWorker.getSendQueueCount() : 0;
    const receiveQueueLength = this.metadslWorker ? this.metadslWorker.getReceiveQueueCount() : 0;

    // Get context counter from LLM_RESPONDING state
    let contextCounterForKeep = 0;
    let contextCounterForAlign = 0;
    if (this.metadslMonitor.states && this.metadslMonitor.states['LLM_RESPONDING']) {
      contextCounterForKeep = this.metadslMonitor.states['LLM_RESPONDING'].contextCounterForKeep || 0;
      contextCounterForAlign = this.metadslMonitor.states['LLM_RESPONDING'].contextCounterForAlign || 0;
    }

    // Get operation executed flag from AGENT_EXECUTING state
    let operationExecuted = false;
    if (this.metadslMonitor.states && this.metadslMonitor.states['AGENT_EXECUTING']) {
      operationExecuted = this.metadslMonitor.states['AGENT_EXECUTING'].operationExecuted || false;
    }

    // Update info text
    const execStatus = operationExecuted ? 'Yes' : 'No';
    this.stateInfo.textContent = `Duration: ${duration}s | Queue: ${queueLength} ${sendQueueLength} ${receiveQueueLength} | Counter: ${contextCounterForKeep} ${contextCounterForAlign} | Executed: ${execStatus}`;
  }

  updateLLMType() {
    if (this.pageAdapter && this.llmTypeLabel) {
      const llmType = this.pageAdapter.pageType || 'unknown';
      const llmTypeMap = {
        'local-agent': 'Local Agent',
        'custom-llm': 'Custom LLM',
        'test': 'Test Page',
        'unknown': 'Unknown'
      };
      const displayName = llmTypeMap[llmType] || llmType;
      // Update color based on type
      const colorMap = {
        'local-agent': '#27ae60',
        'custom-llm': '#2196f3',
        'test': '#9c27b0',
        'unknown': '#999'
      };
      this._llmBaseText = `LLM: ${displayName}`;
      this._llmBaseColor = colorMap[llmType] || '#999';
      this._refreshLlmTypeLabel();
    }
  }

  // Memory guard display (see checkProcessMemory in metadsl_monitor.js): the
  // latest renderer footprint is appended to the LLM type label in the header
  // (the state bar is already crowded) and highlighted when over the limit.
  setRendererMemory(usedMB, over) {
    if (!Number.isFinite(usedMB) || usedMB <= 0) {
      this._memText = '';
      this._memOver = false;
    } else {
      this._memText = ` | Mem ${usedMB.toFixed(0)}MB`;
      this._memOver = !!over;
    }
    this._refreshLlmTypeLabel();
  }

  _refreshLlmTypeLabel() {
    if (!this.llmTypeLabel) return;
    this.llmTypeLabel.textContent = (this._llmBaseText || 'LLM: unknown') + (this._memText || '');
    this.llmTypeLabel.style.color = this._memOver ? '#ff5722' : (this._llmBaseColor || '#999');
    this.llmTypeLabel.style.fontWeight = this._memOver ? 'bold' : 'normal';
  }

  makeDraggable(header, panel) {
    let isDragging = false;
    let offsetX, offsetY;

    header.addEventListener('mousedown', (e) => {
      isDragging = true;
      offsetX = e.clientX - panel.offsetLeft;
      offsetY = e.clientY - panel.offsetTop;
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      panel.style.left = (e.clientX - offsetX) + 'px';
      panel.style.top = (e.clientY - offsetY) + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    });

    document.addEventListener('mouseup', () => {
      isDragging = false;
    });
  }

  makeResizable(panel) {
    const resizeHandles = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw'];
    const handleSize = CONFIG.panelResizeHandleSize;

    resizeHandles.forEach(direction => {
      const handle = document.createElement('div');
      handle.className = `resize-handle resize-${direction}`;

      let cursorStyle = '';
      let positionStyle = '';

      switch (direction) {
        case 'n':
          cursorStyle = 'ns-resize';
          positionStyle = 'top: 0; left: 0; right: 0; height: ' + handleSize + 'px;';
          break;
        case 'e':
          cursorStyle = 'ew-resize';
          positionStyle = 'top: 0; right: 0; bottom: 0; width: ' + handleSize + 'px;';
          break;
        case 's':
          cursorStyle = 'ns-resize';
          positionStyle = 'bottom: 0; left: 0; right: 0; height: ' + handleSize + 'px;';
          break;
        case 'w':
          cursorStyle = 'ew-resize';
          positionStyle = 'top: 0; left: 0; bottom: 0; width: ' + handleSize + 'px;';
          break;
        case 'ne':
          cursorStyle = 'nesw-resize';
          positionStyle = 'top: 0; right: 0; width: ' + handleSize + 'px; height: ' + handleSize + 'px;';
          break;
        case 'se':
          cursorStyle = 'nwse-resize';
          positionStyle = 'bottom: 0; right: 0; width: ' + handleSize + 'px; height: ' + handleSize + 'px;';
          break;
        case 'sw':
          cursorStyle = 'nesw-resize';
          positionStyle = 'bottom: 0; left: 0; width: ' + handleSize + 'px; height: ' + handleSize + 'px;';
          break;
        case 'nw':
          cursorStyle = 'nwse-resize';
          positionStyle = 'top: 0; left: 0; width: ' + handleSize + 'px; height: ' + handleSize + 'px;';
          break;
      }

      handle.style.cssText = `
          position: absolute;
          ${positionStyle}
          cursor: ${cursorStyle};
          z-index: 10;
        `;

      panel.appendChild(handle);

      let isResizing = false;
      let startX, startY, startWidth, startHeight, startLeft, startTop;

      handle.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        isResizing = true;
        startX = e.clientX;
        startY = e.clientY;
        startWidth = panel.offsetWidth;
        startHeight = panel.offsetHeight;
        startLeft = panel.offsetLeft;
        startTop = panel.offsetTop;

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
      });

      const onMouseMove = (e) => {
        if (!isResizing) return;

        const deltaX = e.clientX - startX;
        const deltaY = e.clientY - startY;

        const minWidth = parseInt(panel.style.minWidth) || 400;
        const minHeight = parseInt(panel.style.minHeight) || 300;

        if (direction.includes('e')) {
          const newWidth = Math.max(minWidth, startWidth + deltaX);
          panel.style.width = newWidth + 'px';
        }
        if (direction.includes('w')) {
          const newWidth = Math.max(minWidth, startWidth - deltaX);
          if (newWidth > minWidth) {
            panel.style.width = newWidth + 'px';
            panel.style.left = (startLeft + deltaX) + 'px';
          }
        }
        if (direction.includes('s')) {
          const newHeight = Math.max(minHeight, startHeight + deltaY);
          panel.style.height = newHeight + 'px';
        }
        if (direction.includes('n')) {
          const newHeight = Math.max(minHeight, startHeight - deltaY);
          if (newHeight > minHeight) {
            panel.style.height = newHeight + 'px';
            panel.style.top = (startTop + deltaY) + 'px';
          }
        }
      };

      const onMouseUp = () => {
        isResizing = false;
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
      };
    });
  }

  show() {
    this.panel.style.display = 'flex';
    this.visible = true;

    // Start state display update timer
    this.startStateUpdateTimer();
  }

  hide() {
    this.panel.style.display = 'none';
    this.visible = false;

    // Stop state display update timer
    this.stopStateUpdateTimer();
  }

  startStateUpdateTimer() {
    // Clear existing timer if any
    this.stopStateUpdateTimer();

    // Update immediately
    try {
      this.updateStateDisplay();
    } catch (e) {
      console.error('[AgentPanel] Error in initial updateStateDisplay:', e);
    }

    // Update every second
    this.stateUpdateTimer = setInterval(() => {
      try {
        this.updateStateDisplay();
      } catch (e) {
        console.error('[AgentPanel] Error in updateStateDisplay:', e);
      }
    }, 1000);
  }

  stopStateUpdateTimer() {
    if (this.stateUpdateTimer) {
      clearInterval(this.stateUpdateTimer);
      this.stateUpdateTimer = null;
    }
  }

  toggle() {
    if (this.visible) {
      this.hide();
    } else {
      this.show();
    }
    this.saveRuntimeState();
  }

  log(message) {
    const timestamp = new Date().toLocaleTimeString();
    this.logArea.value += `[${timestamp}] ${message}\n`;
    this._logLineCount = (this._logLineCount || 0) + 1;

    // Limit log area to max configured lines to prevent memory issues.
    // Splitting the whole value on every line is O(n) per line (it grows to
    // ~100KB in a long session), so count lines instead and trim by half only
    // when the cap is exceeded - amortized O(1) per line.
    if (this._logLineCount > CONFIG.maxLogLines) {
      const keep = Math.floor(CONFIG.maxLogLines / 2);
      const lines = this.logArea.value.split('\n');
      this.logArea.value = lines.slice(-keep).join('\n');
      this._logLineCount = keep;
    }

    // Reading scrollHeight forces a synchronous layout: skip it while hidden.
    if (this.visible) {
      this.logArea.scrollTop = this.logArea.scrollHeight;
    }
  }

  clearLog() {
    this.logArea.value = '';
    this._logLineCount = 0;
  }

  openMeetingRoom() {
    if (!meetingRoomWindow || meetingRoomWindow.closed) {
      this.log('Opening MeetingRoom...');
      meetingRoomWindow = window.open('http://localhost:8082', '_blank');
    } else {
      this.log('MeetingRoom already open, focusing...');
      meetingRoomWindow.focus();
    }
  }

  testConnection() {
    this.log('Testing connection to C# Agent...');
    this.bridge.sendCommand('ping', {}, (success, data, error) => {
      if (success) {
        this.log('✓ Connection successful!');
      } else {
        this.log('✗ Connection failed: ' + error);
      }
    });
  }

  toggleMetaDSL() {
    if (this.metadslMonitor.enabled) {
      this.log('Stopping MetaDSL monitor...');
      this.metadslMonitor.stop();
      this.metadslButton.textContent = 'Start';
      this.metadslButton.style.background = '#4caf50';
      this.log('✓ MetaDSL monitor stopped');
    } else {
      this.log('Starting MetaDSL monitor...');
      this.metadslMonitor.start();
      this.metadslButton.textContent = 'Stop';
      this.metadslButton.style.background = '#ff9800';
      this.log('✓ MetaDSL monitor started');
      this.log('  Watching for // @execute or # @execute comment markers');
    }
  }

  toggleAutoPlan() {
    this.bridge.autoPlanEnabled = !this.bridge.autoPlanEnabled;
    if (this.bridge.autoPlanEnabled) {
      this.autoPlanButton.textContent = '✓ Auto Plan';
      this.autoPlanButton.style.background = '#4caf50';
      this.log('✓ Auto plan enabled');
    } else {
      this.autoPlanButton.textContent = '✗ Auto Plan';
      this.autoPlanButton.style.background = '#666';
      this.log('✗ Auto plan disabled');
    }
    this.saveRuntimeState();
  }

  // ---- Runtime state across a page reload ----
  //
  // A reload rebuilds the whole JS world, so anything held in memory is lost.
  // autoPlan and the agent lock are the two that matter: without them a reload
  // would silently flip auto plan back on (the constructor default) and drop a
  // lock the user had set.

  saveRuntimeState() {
    const state = {
      autoPlan: this.bridge.autoPlanEnabled,
      lockUntil: this.bridge.lockUntil || 0,
      panelVisible: this.visible,
      savedAt: Date.now()
    };
    try {
      sessionStorage.setItem(AgentPanel.RUNTIME_STATE_KEY, JSON.stringify(state));
    } catch (e) {
      // Storage unavailable (private mode, quota): a reload then falls back to
      // the defaults, which is the previous behaviour anyway.
    }
    // The lock is the one runtime state whose silent loss on a recreated
    // window would override a user decision (stop_auto_plan would no longer
    // be rejected), so it also gets a localStorage backup. autoPlan and the
    // panel visibility deliberately stay session-only (constructor defaults).
    try {
      if (state.lockUntil > Date.now()) {
        localStorage.setItem(AgentPanel.LOCK_STATE_KEY, JSON.stringify({
          lockUntil: state.lockUntil
        }));
      } else {
        localStorage.removeItem(AgentPanel.LOCK_STATE_KEY);
      }
    } catch (e) { /* storage unavailable */ }
  }

  applyRuntimeState() {
    let state = null;
    try {
      const raw = sessionStorage.getItem(AgentPanel.RUNTIME_STATE_KEY);
      if (raw) state = JSON.parse(raw);
    } catch (e) {
      state = null;
    }
    if (!state) {
      // No session state: this is a recreated window (the memory guard
      // restart reopens the browser). Only the agent lock is carried over
      // from its localStorage backup, while its deadline is unexpired.
      this._applyLockBackup();
      return;
    }
    if (typeof state.autoPlan === 'boolean' && state.autoPlan !== this.bridge.autoPlanEnabled) {
      // Set the flag directly: toggleAutoPlan() would flip it and log.
      this.bridge.autoPlanEnabled = state.autoPlan;
      this.autoPlanButton.textContent = state.autoPlan ? '✓ Auto Plan' : '✗ Auto Plan';
      this.autoPlanButton.style.background = state.autoPlan ? '#4caf50' : '#666';
      this.log(`Restored auto plan: ${state.autoPlan ? 'on' : 'off'}`);
    }
    if (state.lockUntil) {
      this.bridge.lockUntil = state.lockUntil;
      if (this.bridge.lockAgentEnabled) {
        const until = new Date(this.bridge.lockUntil).toLocaleTimeString();
        this.log(`✓ Restored agent lock (until ${until})`);
      }
    }
    if (state.panelVisible && !this.visible) {
      this.show();
    }
  }

  // Restores the agent lock from the localStorage backup written by
  // saveRuntimeState. Only the deadline decides: an unexpired lock is the
  // user's still-standing decision (it may have been set hours ago with a
  // long lockTimeMin - a savedAt freshness window would wrongly drop it after
  // a restart), an expired one is yesterday's session and is dropped. The
  // lockUntil setter drops an already expired value, and the button text
  // catches up on the next state display refresh (updateLockAgentButtonState).
  _applyLockBackup() {
    let backup = null;
    try {
      const raw = localStorage.getItem(AgentPanel.LOCK_STATE_KEY);
      if (raw) backup = JSON.parse(raw);
    } catch (e) {
      backup = null;
    }
    if (!backup) return;
    if (!backup.lockUntil || backup.lockUntil <= Date.now()) {
      try {
        localStorage.removeItem(AgentPanel.LOCK_STATE_KEY);
      } catch (e) { /* storage unavailable */ }
      return;
    }
    this.bridge.lockUntil = backup.lockUntil;
    if (this.bridge.lockAgentEnabled) {
      const until = new Date(this.bridge.lockUntil).toLocaleTimeString();
      this.log(`✓ Restored agent lock from backup (until ${until})`);
    }
  }

  toggleLockAgent() {
    if (this.bridge.lockAgentEnabled) {
      this.bridge.lockAgentEnabled = false;
      this.log('\u2717 Lock Agent disabled');
    } else {
      this.bridge.lockAgentEnabled = true;
      const min = CONFIG.lockTimeMin || 0;
      const until = new Date(this.bridge.lockUntil).toLocaleTimeString();
      this.log('\u2713 Lock Agent enabled for ' + min + ' min (until ' + until + ') - stop_auto_plan requests will be rejected');
    }
    this.updateLockAgentButtonState();
    this.saveRuntimeState();
  }

  updateLockAgentButtonState() {
    if (!this.lockAgentButton) {
      return;
    }
    if (this.bridge.lockAgentEnabled) {
      const remainMin = Math.max(0, Math.ceil((this.bridge.lockUntil - Date.now()) / 60000));
      this.lockAgentButton.textContent = '\u2713 Lock Agent (' + remainMin + 'm)';
      this.lockAgentButton.style.background = '#ff5722';
    } else {
      this.lockAgentButton.textContent = '\u2717 Lock Agent';
      this.lockAgentButton.style.background = '#666';
    }
  }

  toggleCollapseReply() {
    CONFIG.config.panel.collapseAgentReply = !CONFIG.config.panel.collapseAgentReply;
    CONFIG.saveConfig();
    const on = CONFIG.config.panel.collapseAgentReply;
    this.collapseReplyButton.textContent = on ? '✓ Collapse Reply' : '✗ Collapse Reply';
    this.collapseReplyButton.style.background = on ? '#4caf50' : '#666';
    this.log(on ? '✓ Collapse reply enabled' : '✗ Collapse reply disabled');
  }

  toggleHideBlock() {
    CONFIG.config.panel.hideMetaDslBlock = !CONFIG.config.panel.hideMetaDslBlock;
    CONFIG.saveConfig();
    const on = CONFIG.config.panel.hideMetaDslBlock;
    this.hideBlockButton.textContent = on ? '✓ Hide DSL Block' : '✗ Hide DSL Block';
    this.hideBlockButton.style.background = on ? '#4caf50' : '#666';
    this.log(on ? '✓ Hide DSL block enabled' : '✗ Hide DSL block disabled');
  }

  toggleChatPanel() {
    if (this.chatInputPanel) {
      this.chatInputPanel.toggle();
      const on = this.chatInputPanel.visible;
      this.toggleChatButton.textContent = on ? '\u2713 Chat Panel' : '\u2717 Chat Panel';
      this.toggleChatButton.style.background = on ? '#4caf50' : '#666';
    }
  }

  toggleClawPanel() {
    if (this.relayPanel) {
      this.relayPanel.toggle();
      const on = this.relayPanel.visible;
      this.toggleClawButton.textContent = on ? '\u2713 Relay' : '\u2717 Relay';
      this.toggleClawButton.style.background = on ? '#4caf50' : '#666';
    }
  }

  toggleProjectPanel() {
    if (this.projectPanel) {
      this.projectPanel.toggle();
      this.updateProjectButtonState();
    }
  }

  updateProjectButtonState() {
    if (this.projectPanel && this.toggleProjectButton) {
      const on = this.projectPanel.visible;
      this.toggleProjectButton.textContent = on ? '\u2713 Project' : '\u2717 Project';
      this.toggleProjectButton.style.background = on ? '#4caf50' : '#666';
    }
  }

  toggleStreamingPage() {
    CONFIG.config.panel.streamingPage = !CONFIG.config.panel.streamingPage;
    CONFIG.saveConfig();
    const on = CONFIG.config.panel.streamingPage;
    this.streamingPageButton.textContent = on ? '\u2713 Streaming' : '\u2717 Streaming';
    this.streamingPageButton.style.background = on ? '#4caf50' : '#666';
    // Update metadslMonitor pageStableDelay
    if (this.metadslMonitor) {
      this.metadslMonitor.pageStableDelay = on ? 5000 : 300;
    }
    this.log(on ? '\u2713 Streaming page mode (5000ms delay)' : '\u2717 Non-streaming page mode (300ms delay)');
  }

  toggleJsHotReload() {
    CONFIG.config.panel.jsHotReload = !CONFIG.config.panel.jsHotReload;
    CONFIG.saveConfig();
    const on = CONFIG.config.panel.jsHotReload;
    this.jsHotReloadButton.textContent = on ? '\u2713 JS Reload' : '\u2717 JS Reload';
    this.jsHotReloadButton.style.background = on ? '#4caf50' : '#666';
    this.log(on ? '\u2713 JS hot reload enabled' : '\u2717 JS hot reload disabled');
  }

  toggleKeepMetaDslLines() {
    CONFIG.config.panel.keepMetaDslLines = !CONFIG.config.panel.keepMetaDslLines;
    CONFIG.saveConfig();
    const on = CONFIG.config.panel.keepMetaDslLines;
    this.keepMetaDslLinesButton.textContent = on ? '\u2713 Keep DSL' : '\u2717 Keep DSL';
    this.keepMetaDslLinesButton.style.background = on ? '#4caf50' : '#666';
    // Sync to the local-agent page script (MessageHandler) if present, so its
    // in-app context builder matches the injected panel's setting.
    if (window.messageHandler && typeof window.messageHandler.setKeepMetaDslLines === 'function') {
      window.messageHandler.setKeepMetaDslLines(on);
    }
    this.log(on ? '\u2713 Keep MetaDSL lines (max 30)' : '\u2717 Collapse MetaDSL to [...metadsl...]');
  }

  clearOperationQueue() {
    if (this.metadslMonitor && this.metadslMonitor.operationQueue) {
      const queueLength = this.metadslMonitor.operationQueue.length;
      this.metadslMonitor.operationQueue = [];
      this.log(`✓ Operation queue cleared (${queueLength} operations removed)`);
      this.updateStateDisplay();
    } else {
      this.log('⚠ No operation queue to clear');
    }
  }

  copyPageHTML() {
    this.log('Copying selected HTML to clipboard...');

    try {
      // Get the current selection
      const selection = window.getSelection();

      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        this.log('✗ No content selected. Please select HTML content first.');
        return;
      }

      // Get the selected range
      const range = selection.getRangeAt(0);

      // Create a temporary container to hold the selected content
      const container = document.createElement('div');
      container.appendChild(range.cloneContents());

      // Remove the agent control panel if it exists in the selection
      const agentPanel = container.querySelector('#agent-control-panel');
      if (agentPanel) {
        agentPanel.remove();
        this.log('  Removed agent control panel from selection');
      }

      // Get the HTML
      const html = container.innerHTML;

      if (!html || html.trim().length === 0) {
        this.log('✗ Selected content is empty');
        return;
      }

      // Copy to clipboard
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(html).then(() => {
          this.log('✓ Selected HTML copied to clipboard successfully');
          this.log(`  HTML length: ${html.length} characters`);
          this.log(`  Selected elements: ${container.children.length} top-level elements`);
        }).catch(err => {
          this.log('✗ Failed to copy to clipboard: ' + err);
          this.fallbackCopy(html);
        });
      } else {
        // Fallback for older browsers
        this.fallbackCopy(html);
      }
    } catch (e) {
      this.log('✗ Error: ' + e.message);
    }
  }

  fallbackCopy(text) {
    try {
      // Create a temporary textarea
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();

      const success = document.execCommand('copy');
      document.body.removeChild(textarea);

      if (success) {
        this.log('✓ Page HTML copied using fallback method');
        this.log(`  HTML length: ${text.length} characters`);
      } else {
        this.log('✗ Fallback copy also failed');
      }
    } catch (err) {
      this.log('✗ Fallback copy error: ' + err);
    }
  }

  runMetaDSL() {
    this.log('Executing MetaDSL script...');
    try {
      const script = this.scriptInput.value.trim();
      if (!script) {
        this.log('✗ MetaDSL input is empty. Please enter MetaDSL script first.');
        return;
      }
      this.log('─'.repeat(50));
      this.log('Executing MetaDSL:');
      this.log(script.substring(0, 200) + (script.length > 200 ? '...' : ''));
      this.log('─'.repeat(50));

      // Call window.executeMetaDSL directly (provided by C++ layer)
      if (typeof window.executeMetaDSL === 'function') {
        const result = window.executeMetaDSL(script);
        this.log('✓ MetaDSL executed successfully');
        this.log('Result:');
        this.log(result);
      } else {
        this.log('✗ window.executeMetaDSL is not available');
      }
    } catch (e) {
      this.log('✗ MetaDSL execution error: ' + e.message);
      this.log('  Stack: ' + e.stack);
    }
  }

  // Execute the snippet in the browser process (script.dsl exec_bdsl action
  // -> execute_metadsl). The answer comes back through the cefQuery callback
  // and is shown in this panel log; errors are appended to the result text.
  runBrowserDSL() {
    try {
      const script = this.scriptInput.value.trim();
      if (!script) {
        this.log('✗ Input is empty. Please enter DSL script first.');
        return;
      }
      if (typeof window.cefQuery !== 'function') {
        this.log('✗ window.cefQuery is not available');
        return;
      }
      this.log('─'.repeat(50));
      this.log('Executing DSL in the browser process:');
      this.log(script.substring(0, 200) + (script.length > 200 ? '...' : ''));
      this.log('─'.repeat(50));
      window.cefQuery({
        request: JSON.stringify({ action: 'exec_bdsl', script: script }),
        onSuccess: (response) => {
          this.log('✓ BDSL executed in the browser process');
          this.log('Result:');
          this.log(response);
        },
        onFailure: (code, msg) => {
          this.log('✗ BDSL execution failed (' + code + '): ' + msg);
        }
      });
    } catch (e) {
      this.log('✗ BDSL error: ' + e.message);
    }
  }

  // Execute MetaDSL on the standalone AgentCore (via the relay). The result
  // comes back through the reply queue and surfaces in the page chat.
  runAgentMetaDSL() {
    try {
      const script = this.scriptInput.value.trim();
      if (!script) {
        this.log('✗ MetaDSL input is empty. Please enter MetaDSL script first.');
        return;
      }
      if (typeof relayTransport === 'undefined' || !relayTransport) {
        this.log('✗ relay transport unavailable');
        return;
      }
      if (!relayTransport.queueMessage(script)) {
        this.log('✗ relay not connected, execution request dropped');
        return;
      }
      this.log('✓ MetaDSL sent to AgentCore (agent apis available there), result will arrive in the chat');
    } catch (e) {
      this.log('✗ Agent MetaDSL error: ' + e.message);
    }
  }

  executeJavascript() {
    this.log('Executing JavaScript...');
    try {
      const script = this.scriptInput.value.trim();
      if (!script) {
        this.log('✗ Input is empty. Please enter JavaScript code first.');
        return;
      }
      this.log('─'.repeat(50));
      this.log('Executing script:');
      this.log(script.substring(0, 200) + (script.length > 200 ? '...' : ''));
      this.log('─'.repeat(50));
      const result = eval(script);
      this.log('✓ Script executed successfully');
      if (result !== undefined) {
        this.log('Result: ' + JSON.stringify(result, null, 2));
      }
    } catch (e) {
      this.log('✗ Script execution error: ' + e.message);
      this.log('  Stack: ' + e.stack);
    }
  }

  // ---- Data Export / Import (AES-GCM encrypted) ----

  async _deriveKey(password, salt) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: salt, iterations: 100000, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async _exportData(password) {
    if (!password) return;
    try {
      // Collect localStorage data
      const lsKeys = ['inject_config', 'chat_panel_state', 'project_panel_configs', 'relay_panel_config'];
      const lsData = {};
      lsKeys.forEach(k => {
        const v = localStorage.getItem(k);
        if (v !== null) lsData[k] = v;
      });
      // Collect SecretStore data
      await secretStore.ready();
      const ssKeys = await secretStore.getAllKeys();
      const ssData = {};
      for (const k of ssKeys) {
        const v = await secretStore.getItem(k);
        if (v !== null) ssData[k] = v;
      }
      // Diagnostic: log collected keys (both panel and console)
      const exportInfo = [
        '[Export] localStorage keys: ' + Object.keys(lsData).join(', '),
        '[Export] SecretStore keys: ' + ssKeys.join(', '),
        ...Object.keys(lsData).map(k => '[Export]   ls.' + k + ' length=' + lsData[k].length),
        ...Object.keys(ssData).map(k => '[Export]   ss.' + k + ' length=' + (ssData[k] ? ssData[k].length : 0))
      ];
      exportInfo.forEach(m => { console.log(m); });
      const payload = JSON.stringify({ localStorage: lsData, secretStore: ssData });
      const enc = new TextEncoder();
      const plaintext = enc.encode(payload);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await this._deriveKey(password, salt);
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv }, key, plaintext
      );
      // Pack: salt(16) + iv(12) + ciphertext
      const buf = new Uint8Array(salt.length + iv.length + ciphertext.byteLength);
      buf.set(salt, 0);
      buf.set(iv, salt.length);
      buf.set(new Uint8Array(ciphertext), salt.length + iv.length);
      const blob = new Blob([buf], { type: 'application/octet-stream' });
      const a = document.createElement('a');
      const downloadUrl = URL.createObjectURL(blob);
      a.href = downloadUrl;
      a.download = 'inject_config_backup.enc';
      a.hidden = true;
      try {
        document.body.appendChild(a);
        a.click();
      } finally {
        // Allow time for the browser to consume the download URL.
        setTimeout(() => {
          a.remove();
          URL.revokeObjectURL(downloadUrl);
        }, 60000);
      }
      console.log('[Export] Download requested; file saving is not confirmed.');
    } catch (e) {
      console.error('[Export] Failed: ' + e.message);
      alert('Export failed: ' + e.message);
    }
  }

  async _importData(file, password) {
    if (!file) return;
    console.log('[Import] _importData called, file:', file.name, 'size:', file.size);
    if (!password) return;
    const _log = (m) => { console.log(m); };
    try {
      _log('[Import] Starting import, file size=' + file.size + ' bytes');
      const arrayBuf = await file.arrayBuffer();
      const buf = new Uint8Array(arrayBuf);
      const salt = buf.slice(0, 16);
      const iv = buf.slice(16, 28);
      const ciphertext = buf.slice(28);
      _log('[Import] Deriving key...');
      const key = await this._deriveKey(password, salt);
      _log('[Import] Decrypting...');
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv }, key, ciphertext
      );
      const dec = new TextDecoder();
      const jsonStr = dec.decode(plainBuf);
      _log('[Import] Decrypted payload length=' + jsonStr.length);
      const data = JSON.parse(jsonStr);
      // Diagnostic: log decrypted data structure
      const lsImportKeys = data.localStorage ? Object.keys(data.localStorage) : [];
      const ssImportKeys = data.secretStore ? Object.keys(data.secretStore) : [];
      _log('[Import] localStorage keys: ' + (lsImportKeys.join(', ') || '(none)'));
      _log('[Import] SecretStore keys: ' + (ssImportKeys.join(', ') || '(none)'));
      // Restore localStorage
      if (data.localStorage) {
        for (const k of lsImportKeys) {
          localStorage.setItem(k, data.localStorage[k]);
          _log('[Import]   ls.' + k + ' written, length=' + data.localStorage[k].length);
        }
      }
      // Restore SecretStore
      if (data.secretStore) {
        await secretStore.ready();
        for (const k of ssImportKeys) {
          await secretStore.setItem(k, data.secretStore[k]);
          _log('[Import]   ss.' + k + ' written, length=' + (data.secretStore[k] ? data.secretStore[k].length : 0));
        }
      }
      _log('[Import] All data written successfully.');
      if (confirm('Config imported successfully. Reload page now?')) {
        location.reload();
      }
    } catch (e) {
      _log('[Import] FAILED: ' + e.message);
      console.error('[Import] Stack:', e);
      alert('Import failed: wrong password or corrupted file.\n' + e.message);
    }
  }
}
