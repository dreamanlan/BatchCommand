// Note:The design philosophy behind these DSL scripts is to be stateless;
// all state resides within C# or JS. The DSL's global variables are utilized
// for configuring constants, and each hot-reload operation executes independently.
script(init_global_consts)
{
    // Initialize global constants for browser here
    set_env("PLAYWRIGHT_DRIVER_SEARCH_PATH", combine_path(base_path, "managed"));
    // Standalone agent process (AgentCore host) config.
    // 9527: the relay port (default of MetaDslExecutor.SetProcessInfo,
    // overridable with --agent-port; the site ports are retired).
    // Note: the launcher is the native host BatchCmdDslHost at the webagent
    // root (managed/BatchCmdDsl is just an empty-main apphost). On macOS the
    // bundle layout puts it in webagent.app/Contents/MacOS/ (base_path is
    // webagent.app/Contents there, no .exe suffix).
    @AgentPort = 9527;
    if (is_mac) {
        @AgentExe = combine_path(base_path, "MacOS", "BatchCmdDslHost");
    }
    else {
        @AgentExe = combine_path(base_path, "BatchCmdDslHost.exe");
    };
    @AgentArgs = format("--plugin=managed/AgentCore.dll --interval=50 --agent-port={0}", @AgentPort);
    // Relay segment: the browser process is the only websocket client of the
    // standalone AgentCore (page js reaches it through cefQuery + this relay).
    // NOTE: must be "localhost", not "127.0.0.1" - the AgentCore HttpListener
    // prefix is http://localhost:{port}/ and it rejects mismatched Host headers.
    @AgentWsUrl = format("ws://localhost:{0}", @AgentPort);
    // WeChat bridge upstream for the relay_lite pages (option A: one
    // browser-side connection per agent, "wxb_<agentId>"; the bridge keeps
    // routing by registered connection name, zero bridge changes).
    @LiteBridgeUrl = "ws://localhost:3000";
    // Local page retry: the standalone AgentCore opens its site ports
    // (8080 -> LocalAgent, 8082 -> MeetingRoom) after its own startup, so the
    // first navigation here can hit ERR_CONNECTION_REFUSED (see
    // arm_local_page_retry / tick_local_page_retry).
    @LocalPageRetrySeconds = 60;
    @LocalPageProbeId = "localpageprobe";
    // Waiting page shown over the native data: error page while the port is
    // down (see maybe_swap_local_page_error). The "WaitingAgentCore" marker
    // word tells the swap logic apart from the native error page.
    @LocalPageWaitUrl = "data:text/html,%3Chtml%3E%3Cbody%20style=%22font-family:Arial;background:%231e1e2e;color:%23cdd6f4;display:flex;align-items:center;justify-content:center;height:100vh%22%3E%3Cdiv%20style=%22text-align:center%22%3E%3Cdiv%20style=%22font-size:22px;margin-bottom:14px%22%3EWaitingAgentCore%3C/div%3E%3Cdiv%20style=%22font-size:15px;color:%23a6adc8%22%3EAgent%20service%20is%20starting,%20the%20page%20will%20load%20automatically...%3C/div%3E%3C/div%3E%3C/body%3E%3C/html%3E";
    // Renderer memory guard threshold (MB, see the renderer_memory action in
    // on_browser_cef_query). The browser process reads the renderer footprint
    // with get_process_memory: private bytes on Windows, the working set
    // elsewhere; the working set includes shared pages and runs higher, hence
    // the larger value off Windows.
    if (is_mac) {
        @MemGuardThresholdMB = 3500;
    }
    else {
        @MemGuardThresholdMB = 2500;
    };
    // RSI (see d:/AiClaw/docs/webagent_recursive_self_improvement.md): the
    // upgrade request file the LLM writes when it asks for an upgrade
    // restart (its PRESENCE is the request), and the monitor supervision
    // heartbeat.
    @UpgradeRequestFile = combine_path(base_path, "upgrade_request.json");
    @MonitorAliveFile = combine_path(base_path, "monitor_alive.txt");
};

// Start the standalone agent host process when it is not running.
// The agent service (AgentCore) lives in its own process so the renderer
// processes can keep the sandbox enabled; communication with inject.js goes
// over the websocket server started by script_agent.dsl on_init.
script(start_agent_process)
{
    // Only the children of this browser are counted, and the key is a switch
    // this script builds itself (see @AgentArgs), so a second
    // BatchCmdDslHost.exe running as the process monitor never looks like an
    // agent that is already up. The agent watches its parent and exits by
    // itself when this browser dies (on_tick in script_agent.dsl), so an agent
    // left behind by a killed browser is not a case to handle here.
    $ct = native_api.CountProcess("--plugin=managed/AgentCore.dll");
    // -1 is the error return of the native counter, not "none found": reading
    // it as "start one" would launch an agent on every heartbeat.
    if ($ct < 0) {
        native_log("[dsl] start_agent_process: native process count failed ({0}), skip", $ct);
        return;
    };
    if ($ct == 0) {
        // Pass the project identity through so the agent process knows the
        // initial identity (initial_project_identity global in script_agent.dsl).
        $args = @AgentArgs;
        if (!is_null_or_empty(initial_project_identity)) {
            $args = format("{0} --project-identity={1}", $args, initial_project_identity);
        };
        // Forward the browser's app instance dir (webagentdbg when
        // debugging; equals base_path in a normal deployment). The agent exe
        // lives in the shared webagent dir, so it cannot know the instance
        // it serves by itself. Parsed in BatchCmdPluginImpl.Init as
        // AgentCore's appDir (skill env app_dir / dsl global app_dir).
        if (!is_null_or_empty(app_dir)) {
            $args = format("{0} --app-dir={1}", $args, app_dir);
        };
        $pid = launch_process(@AgentExe, $args, base_path);
        // Record the pid: on browser exit the agent host is stopped ONLY if
        // this instance launched it (see on_browser_finalize).
        set_context_var("agentSelfLaunchPid", $pid);
        native_log("[dsl] start_agent_process: launched pid={0} args={1}", $pid, $args);
    };
};

// ----------------------------------------------------------------------------
// Local page retry.
// The browser launches the standalone AgentCore in on_init, but that process
// opens its static site ports (webserver_start_server in script_agent.dsl)
// only after its own startup - .NET host load plus the model load, several
// seconds. The first navigation to http://localhost:<port>/... can therefore
// fail with ERR_CONNECTION_REFUSED (-102) before the listener exists.
// The retry is a race fix, not a health check:
//   - arm (on_load_error): remember the browser whose local page was refused.
//   - tick (on_heartbeat): probe the port with a bare tcp connection; when it
//     connects, the server is listening, so navigate the page back to the
//     refused url (Reload would just reload the data: error page the native
//     side put up after the failure).
// Navigating only after a successful probe keeps the error page from
// flickering, and a navigation that fails again just re-arms through
// on_load_error (self healing) until the retry window runs out.
// ----------------------------------------------------------------------------
// Port of a local page url (http://localhost:<port>/...), 0 when it is not one.
script(local_page_port)params($url)
{
    if (is_null_or_empty($url) || string_not_contains($url, "http://localhost:")) {
        return(0);
    };
    // "http://localhost:8080/agent.html" -> ["http", "//localhost", "8080/agent.html"]
    $parts = split($url, ":");
    if (list_size($parts) < 3) {
        return(0);
    };
    $tail = split($parts[2], "/");
    return(str_to_int($tail[0]));
};
// Arm the retry for the browser of a refused local page. Returns the browser
// id, or 0 when there is nothing to retry.
script(arm_local_page_retry)params($url)
{
    $port = local_page_port($url);
    if ($port <= 0) {
        return(0);
    };
    // The failing browser is the current context when on_load_error runs; the
    // url key lookup is the fallback for the calls that arrive without one.
    $bid = 0;
    $browser = native_api.GetBrowser();
    if (!is_null($browser)) {
        $bid = $browser.Id;
    };
    if ($bid <= 0) {
        $bid = find_browser_id_by_url_key(format("localhost:{0}", $port));
    };
    if ($bid <= 0) {
        native_log("[retry] local page {0} refused but no browser found, retry skipped", $url);
        return(0);
    };
    set_context_var("localPageRetryBid", $bid);
    set_context_var("localPageRetryPort", $port);
    set_context_var("localPageRetryUrl", $url);
    set_context_var("localPageRetryAt", now());
    native_log("[retry] local page {0} refused, armed retry on browser {1} (give up after {2}s)", $url, $bid, @LocalPageRetrySeconds);
    return($bid);
};
// One retry step: probe the pending port, reload the page once it is listening.
// Returns 1 when the page was reloaded.
script(tick_local_page_retry)
{
    $bid = get_context_var("localPageRetryBid");
    if (is_null($bid) || $bid <= 0) {
        return(0);
    };
    $port = get_context_var("localPageRetryPort");
    $armedAt = get_context_var("localPageRetryAt");
    if (!is_null($armedAt) && get_diff_time_seconds($armedAt, now()) > @LocalPageRetrySeconds) {
        native_log("[retry] local page port {0} still down after {1}s, give up (browser {2})", $port, @LocalPageRetrySeconds, $bid);
        clear_local_page_retry();
        tcpclient_close(@LocalPageProbeId);
        return(0);
    };
    // The probe state is polled here; the C# host drains the tcpclient event
    // queue before every heartbeat (no dsl handler is registered for it).
    // Fallback swap in case the loading-state callback was missed: check the
    // browser's current url directly.
    if (set_context_by_id($bid)) {
        $curBrowser = native_api.GetBrowser();
        if (!is_null($curBrowser)) {
            maybe_swap_local_page_error($curBrowser.Url);
        };
    };
    $state = tcpclient_state(@LocalPageProbeId);
    if ($state == "connected") {
        tcpclient_close(@LocalPageProbeId);
        if (!set_context_by_id($bid)) {
            native_log("[retry] browser {0} is gone, stop the retry", $bid);
            clear_local_page_retry();
            return(0);
        };
        // The port is listening: navigate back to the refused page (NOT
        // Reload - the native side already swapped the current page to a
        // data:text/html error page, a reload would just reload that).
        // A navigation that fails again re-arms through on_load_error.
        $retryUrl = get_context_var("localPageRetryUrl");
        $browser = native_api.GetBrowser();
        if (!is_null($browser) && !is_null_or_empty($retryUrl)) {
            $frame = $browser.GetMainFrame();
            if (!is_null($frame)) {
                native_log("[retry] local page port {0} is up, navigate browser {1} back to {2}", $port, $bid, $retryUrl);
                $frame.LoadUrl($retryUrl);
            };
        };
        clear_local_page_retry();
        return(1);
    };
    // unknown / disconnected / failed: no probe in flight, start the next try.
    if ($state != "connecting") {
        tcpclient_close(@LocalPageProbeId);
        tcpclient_open("localhost", $port, @LocalPageProbeId, "raw", 0);
    };
    return(0);
};
script(clear_local_page_retry)
{
    remove_context_var("localPageRetryBid");
    remove_context_var("localPageRetryPort");
    remove_context_var("localPageRetryUrl");
    remove_context_var("localPageRetryAt");
};
// Put the waiting page up over the failed page. Called from
// on_loading_state_change (fastest, fires when the error page starts
// loading) and as a fallback from the retry tick. Two shapes are handled:
//   - the native data:text/html error page (swap)
//   - still sitting on the refused page (its error navigation was cancelled
//     by on_before_browse - nothing rendered since, put the waiting page up)
script(maybe_swap_local_page_error)params($url)
{
    $bid = get_context_var("localPageRetryBid");
    if (is_null($bid) || $bid <= 0) {
        return;
    };
    // Never loop on our own waiting page.
    if (string_contains($url, "WaitingAgentCore")) {
        return;
    };
    $retryUrl = get_context_var("localPageRetryUrl");
    $isErrorPage = string_contains($url, "data:text/html");
    $isStuckOnFailed = (!is_null_or_empty($retryUrl) && string_contains($url, $retryUrl)) || is_null($url) || $url == "";
    if (!$isErrorPage && !$isStuckOnFailed) {
        return;
    };
    $browser = native_api.GetBrowser();
    if (!is_null($browser) && $browser.Id == $bid) {
        $frame = $browser.GetMainFrame();
        if (!is_null($frame)) {
            native_log("[retry] swap the error page for the waiting page (browser {0})", $bid);
            $frame.LoadUrl(@LocalPageWaitUrl);
        };
    };
};
script(on_init)
{
    native_log("[dsl] on_init finish, pid:{0}, type:{1}", pid(), process_type);
    file_echo(true);
    // RSI: record the command line the monitor should restart us with. The
    // monitor writes this file itself when IT launches webagent; this covers
    // a manually started browser supervised later by a monitor.
    write_cmdline_file();
    start_agent_process();
    // Relay: a fast heartbeat drives wsclient event dispatch on the main
    // thread (~10-20ms relay latency); the heavy keep-alive work in
    // on_heartbeat is throttled by a beat counter.
    set_heartbeat_interval(10);
    set_context_var("hbCount", 0);
    set_context_var("agentRetryAt", 0);
    // 3rd arg 10: link-layer retry budget - the C# manager self-heals
    // transient drops with the same id; exhaustion reports "failed".
    wsclient_open(@AgentWsUrl, "agent", 10);
    // no_sandbox return: browser-process only, GLOBAL (all children).
    // Per-type disabling: use OnBeforeChildProcessLaunch
    // (NOT on_before_command_line_processing — that only fires at each process's own startup, too late on the child side).
    // no-sandbox = false
    return(false);
};
script(on_finalize)
{
    native_log("[dsl] on_finalize finish, pid:{0}, type:{1}", pid(), process_type);
};

// Relay callbacks (drained on the browser main thread, see WsClientManager).
script(on_wsclient_state)params($id, $state)
{
    native_log("[relay] wsclient {0} state: {1}", $id, $state);
    if ($state == "connected") {
        // Pending agent_register answer: return the client id as the payload.
        $pending = get_context_var("relayPending_" + $id);
        if (!is_null($pending)) {
            remove_context_var("relayPending_" + $id);
            complete_native_callback($pending, true, $id);
        };
        // Auto (re-)bind in the browser dsl: after a link-layer reconnect
        // the server-side connection is new and lost the slot's agent id.
        // Doing it here (not only via the page push) makes the re-send
        // independent of renderer pushes - it cannot be lost.
        $bindAgentId = get_context_var("relayAgent_" + $id);
        if (!is_null($bindAgentId)) {
            wsclient_send($id, to_json({"type": "agent_bind", "agentId": $bindAgentId}));
        };
        // Notify the page: after a link-layer reconnect the server-side
        // connection is new (slots may re-send agent_bind too; idempotent).
        $urlKey = get_context_var("relayUrl_" + $id);
        if (!is_null($urlKey)) {
            relay_push_to_page($id, to_json({"type": "relay_state", "state": "connected"}), $urlKey);
        };
    };
    if ($id == "agent" && $state == "connected") {
        // Smoke test: full round trip through the standalone AgentCore
        // (agent_call -> handle_agent_command -> ping ->
        //  send_response_to_inject -> agent_result back to on_wsclient_message).
        // Verdict is logged by on_wsclient_message (SMOKE PASS) or the
        // heartbeat watchdog (SMOKE FAIL) - look for "[relay] SMOKE".
        $cmd = to_json({"id": 1, "command": "ping", "params": {}});
        $envelope = to_json({"type": "agent_call", "id": 1, "func": "handle_agent_command", "args": [$cmd]});
        $ok = wsclient_send($id, $envelope);
        set_context_var("smokeSentAt", now());
        set_context_var("smokeResult", "");
        native_log("[relay] smoke ping sent: {0}", $ok);
    };
    // Link-layer retry in progress (same wsclient id): notify the page but
    // keep the url-key mapping and any pending register - the link layer
    // either reconnects (connected) or exhausts its budget (failed).
    if ($state == "reconnecting") {
        $urlKey = get_context_var("relayUrl_" + $id);
        if (!is_null($urlKey)) {
            relay_push_to_page($id, to_json({"type": "relay_state", "state": $state}), $urlKey);
        };
    };
    // Registered relay clients: the connection is dead (retry budget
    // exhausted or explicit close). Notify the page (relay_transport
    // re-registers) and drop the url-key mapping.
    if ($state == "disconnected" || $state == "failed") {
        $pending = get_context_var("relayPending_" + $id);
        if (!is_null($pending)) {
            // The register never completed: fail the query instead of hanging it.
            remove_context_var("relayPending_" + $id);
            complete_native_callback($pending, false, "", -3);
        };
        $urlKey = get_context_var("relayUrl_" + $id);
        if (!is_null($urlKey)) {
            relay_push_to_page($id, to_json({"type": "relay_state", "state": $state}), $urlKey);
            remove_context_var("relayUrl_" + $id);
            remove_context_var("relayAgent_" + $id);
            remove_context_var("relayBrowser_" + $id);
        };
    };
};

script(on_wsclient_message)params($id, $msg)
{
    // The plain "agent" connection is the smoke link: judge the round trip.
    $urlKey = get_context_var("relayUrl_" + $id);
    if (is_null($urlKey)) {
        if ($id == "agent") {
            $env = dev_tools_parse_bytes($msg);
            $type = "";
            if ($env != null) {
                $type = $env["type"];
            };
            if ($type == "agent_result") {
                $prev = get_context_var("smokeResult");
                if (is_null($prev) || $prev == "") {
                    // Log once per ping cycle: the envelope machinery replies
                    // to every command (branch response first, envelope reply
                    // second), later results are just noise.
                    $elapsed = get_diff_time_seconds(get_context_var("smokeSentAt"), now());
                    set_context_var("smokeResult", "pass");
                    native_log("[relay] SMOKE PASS: browser->AgentCore->browser round trip OK in {0}s (success={1}, data={2}, error={3})", $elapsed, $env["success"], $env["data"], $env["error"]);
                };
            }
            else {
                native_log("[relay] wsclient agent message (non-result, expecting agent_result): {0}", get_string_in_length($msg, 200));
            };
        }
        else {
            native_log("[relay] wsclient {0} message: {1}", $id, get_string_in_length($msg, 200));
        };
        return;
    };
    // Registered relay clients: push the message through to the page
    // (envelopes and raw MetaDSL texts alike; relay_transport.js classifies).
    relay_push_to_page($id, $msg, $urlKey);
};

// Push a relay message to the page that registered $id: find its browser by
// the url key recorded at registration and call window.onAgentEvent in it.
// NOTE: to_json cannot serialize plain strings (LitJson limitation) - use
// json_escape(s, true) to build the JSON string literals.
script(relay_push_to_page)params($id, $msg, $urlKey)
{
    $bid = find_browser_id_by_url_key($urlKey);
    if ($bid > 0 && set_context_by_id($bid)) {
        $js = format("if (window.onAgentEvent) window.onAgentEvent({0}, {1});", json_escape($id, true), json_escape($msg, true));
        send_javascript_code($js);
    }
    else {
        native_log("[relay] push failed: no browser for url key {0} (client {1}, bid={2})", $urlKey, $id, $bid);
    };
};

script(on_browser_init)
{
    native_log("[dsl] on_browser_init finish");
    $browser = native_api.GetBrowser();
    if (!is_null($browser)) {
        $browser.SetCspBypass(true);
    };
    $notFirst = get_context_var("notFirst");
    if (is_null($notFirst)) {
        set_context_var("notFirst", 1);
        // Keep the previous run as *.prev.log instead of deleting it, so the
        // logs of a failure survive one restart. agentcore.log is written by
        // the agent host next to its own exe (base_path); debug.log sits next to
        // webagent.exe (app_dir, which differs from base_path in webagentdbg).
        // Copy then delete, not move_file: move_file deletes the target first, so
        // a locked source would cost the previous backup. debug.log goes last:
        // a child process that is still writing its early log lines can hold
        // it, and the exception skips only this step.
        // chrome_debug.log is rotated in on_before_command_line_processing,
        // because CEF holds it open from then on.
        copy_file(combine_path(base_path, "agentcore.log"), combine_path(base_path, "agentcore.prev.log"));
        delete_file(combine_path(base_path, "agentcore.log"));
        copy_file(combine_path(app_dir, "debug.log"), combine_path(app_dir, "debug.prev.log"));
        delete_file(combine_path(app_dir, "debug.log"));
    };
};
// Default handler for the C# hot reload watcher (watch_file / watch_dir /
// HotReloadManager): invoked unconditionally on every watched file change.
// THREAD CAVEAT: this may run on ANY .NET threadpool thread (the watcher
// callback), where the interpreter is worker-style — init_global_consts
// globals and host-level context vars are visible, but main-thread runtime
// state is NOT. Keep handlers light, thread-safe and stateless; anything
// heavier should enqueue to the main thread instead.
script(on_file_changed)params($filePath, $fileType)
{
    native_log("[dsl] on_file_changed: {0} ({1})", $filePath, $fileType);
    return((true, ""));
};
script(on_browser_finalize)params($remainingBrowsers)
{
    // The global teardown (stop the self-launched agent host, close every
    // relay connection) belongs to the LAST live browser only: popups/tabs
    // close while other pages still need the agent. Per-page cleanup is
    // handled by pagehide (js), on_render_process_terminated and the
    // heartbeat reaper instead.
    if ($remainingBrowsers > 0) {
        native_log("[dsl] on_browser_finalize: {0} browser(s) still open, skip the agent teardown", $remainingBrowsers);
        return;
    };
    // Stop the standalone agent host IF this browser instance launched it
    // (pid recorded in start_agent_process). When it was already running
    // (owned by another webagent instance), leave it alone. If a sharing
    // instance is still running, its heartbeat keep-alive relaunches the
    // agent within ~2s, so the multi-instance case stays safe.
    $agentPid = get_context_var("agentSelfLaunchPid");
    if (!is_null($agentPid) && $agentPid > 0) {
        $stopped = kill_process($agentPid);
        remove_context_var("agentSelfLaunchPid");
        native_log("[dsl] on_browser_finalize: stopped self-launched agent host (pid={0}, stopped={1})", $agentPid, $stopped);
    };
    // The relay connections belong to this browser process.
    wsclient_close_all();
    native_log("[dsl] on_browser_finalize finish");
};

// ----------------------------------------------------------------------------
// RSI helpers (see d:/AiClaw/docs/webagent_recursive_self_improvement.md)
// ----------------------------------------------------------------------------

// Record the command line the monitor should restart us with.
// cmdlineargs() returns Environment.GetCommandLineArgs(): element 0 is the
// exe path, the rest are the arguments - exactly what launch_process(exe,
// args) on the monitor side takes (element 0 skipped). A value containing
// spaces is re-quoted so the round trip survives.
script(write_cmdline_file)
{
    $args = cmdlineargs();
    if (list_size($args) <= 1) {
        return;
    };
    $line = "";
    $first = true;
    $idx = 0;
    loop_list($args) {
        $a = $$;
        $idx = $idx + 1;
        if ($idx > 1) {
            if (string_contains($a, " ")) {
                $a = "\"" + $a + "\"";
            };
            if ($first) {
                $line = $a;
                $first = false;
            }
            else {
                $line = $line + " " + $a;
            };
        };
    };
    write_file(combine_path(base_path, "webagent_cmdline.txt"), $line);
    native_log("[dsl] command line recorded for the monitor");
};

// Whether the LLM asked for an upgrade restart: upgrade_request.json
// (webagent root) existing IS the request (level/goal/resumePrompt live
// inside it, no phase field; the monitor consumes and deletes it when it
// launches the upgrade).
script(upgrade_request_present)
{
    return(file_exists(@UpgradeRequestFile));
};

// Whether the monitor supervision heartbeat is fresh: it refreshes
// monitor_alive.txt (webagent root) on every check (~3s), so a value within 10s
// means the monitor is alive and would restart us after an upgrade exit.
script(monitor_heartbeat_fresh)
{
    if (!file_exists(@MonitorAliveFile)) {
        return(false);
    };
    $txt = read_file(@MonitorAliveFile);
    if (is_null_or_empty($txt)) {
        return(false);
    };
    $t = parse_date_time(to_string($txt));
    if (is_null($t)) {
        return(false);
    };
    $age = get_diff_time_seconds($t, now());
    return($age >= 0 && $age < 10);
};

script(on_heartbeat)params($processType,$deltaTime)
{
    // Do something every heart beat
    if ($processType == 0) {
        handle_thread_queue();
        // Relay: drain wsclient events (also auto-drained by the host before
        // this callback; explicit drain keeps the ordering obvious).
        handle_wsclient_queue(100);
        // Throttle the process keep-alive + relay reconnect to ~2s.
        $hbCount = get_context_var("hbCount");
        if (is_null($hbCount)) {
            $hbCount = 0;
        };
        $hbCount = $hbCount + 1;
        set_context_var("hbCount", $hbCount);
        // Local page retry: probe the pending site port every ~30 beats
        // (300ms) and reload the page once it is listening.
        if (($hbCount % 30) == 0) {
            tick_local_page_retry();
        };
        if (($hbCount % 200) == 0) {
            // Keep the standalone agent host alive (restarts it if it died).
            start_agent_process();
            // RSI upgrade restart (see d:/AiClaw/docs/webagent_recursive_self_improvement.md):
            // the LLM asked for a restart by writing upgrade_request.json (webagent root)
            // (the file existing is the request). The browser is the one that
            // can exit, but only when supervised - unsupervised, nobody would
            // ever restart it. One-shot per process lifetime: the flag keeps
            // this from racing the heartbeat again while the windows close.
            if (is_null(get_context_var("upgradeRestartRequested"))) {
                if (upgrade_request_present()) {
                    if (monitor_heartbeat_fresh()) {
                        set_context_var("upgradeRestartRequested", true);
                        native_log("[dsl] upgrade restart requested and supervised, exiting the browser");
                        exit_browser();
                    }
                    else {
                        native_log("[dsl] upgrade restart requested but unsupervised (no fresh monitor heartbeat), not exiting");
                    };
                };
            };
            // Zombie relay reaper: close wsclient connections whose owning
            // browser no longer exists (page closed / renderer died without
            // unregistering; the graceful pagehide path is in relay_transport).
            $wscList = wsclient_list();
            loop_list($wscList) {
                $entry = $$;
                $parts = split($entry, "|");
                $cid = $parts[0];
                $urlKey = get_context_var("relayUrl_" + $cid);
                if (!is_null($urlKey)) {
                    $bid = get_context_var("relayBrowser_" + $cid);
                    if (!is_null($bid) && $bid > 0) {
                        if (!set_context_by_id($bid)) {
                            native_log("[relay] reaper: browser {0} gone, closing zombie connection {1} (url key {2})", $bid, $cid, $urlKey);
                            wsclient_close($cid);
                            remove_context_var("relayUrl_" + $cid);
                            remove_context_var("relayAgent_" + $cid);
                            remove_context_var("relayBrowser_" + $cid);
                        };
                    };
                };
            };
            // Smoke watchdog: the ping was sent but no agent_result came back.
            $smokeSentAt = get_context_var("smokeSentAt");
            $smokeResult = get_context_var("smokeResult");
            if (!is_null($smokeSentAt) && (is_null($smokeResult) || $smokeResult == "")) {
                $elapsed = get_diff_time_seconds($smokeSentAt, now());
                if ($elapsed > 10) {
                    set_context_var("smokeResult", "fail");
                    native_log("[relay] SMOKE FAIL: no agent_result within {0}s. Check: 1) AgentCore console (script_agent.dsl on_init / ws server on port {1}) 2) wsclient state: {2} 3) ws clients: {3}", $elapsed, @AgentPort, wsclient_state("agent"), to_json(wsclient_list()));
                };
            };
        };
        // Reconnect the relay "agent" link when the C# link layer gave up
        // ("failed": retry budget exhausted - it already retried by itself;
        // "unknown": entry gone). Transient drops are healed by the link
        // layer (wsclient_open reconnect budget, see on_init).
        // Throttled by the beat counter (~1s at the 10ms heartbeat): time()
        // in this engine is unix SECONDS, a time()+N gate would wait N*1000s.
        if (($hbCount % 100) == 0) {
            $state = wsclient_state("agent");
            if ($state == "failed" || $state == "unknown") {
                if ($state != "unknown") {
                    wsclient_close("agent");
                };
                $id = wsclient_open(@AgentWsUrl, "agent");
                native_log("[relay] reconnect attempt from state {0}: {1}", $state, $id);
            };
        };
    };
};
script(on_console_log)params($level,$message,$source,$line,$maxLogSize)
{
    return((false, $maxLogSize));
};

script(on_before_command_line_processing)params($processType, $cmdLine)
{
    if ($processType == 0) {
        // DXGI vsync spam guard: with the monitor off, vsync_thread_win_dxgi
        // retries DXGI output enumeration every ~15ms all night and floods
        // chrome_debug.log. The fake rate makes WaitForVSync skip the
        // hardware wait entirely for both impls (pacing via Sleep at 60Hz);
        // the compositor-clock feature is the backup: without the DXGI impl
        // there is no output enumeration to spam either. Both switches
        // propagate to child processes automatically.
        $cmdLine.AppendSwitchWithValue("fake-vsync-rate", "60");
        $enable_features = $cmdLine.GetSwitchValue("enable-features");
        if ($enable_features == "") {
            $cmdLine.AppendSwitchWithValue("enable-features", "UseCompositorClockVSyncInterval");
        } else {
            if (!string_contains_any("," + $enable_features + ",", ",UseCompositorClockVSyncInterval,", ",UseCompositorClockVSyncInterval<", ",UseCompositorClockVSyncInterval:")) {
                $cmdLine.AppendSwitchWithValue("enable-features", $enable_features + ",UseCompositorClockVSyncInterval");
            };
        };
        // Tab discard guard: at night the system hits memory pressure and the
        // urgent page discarding policy (feature UrgentPageDiscarding, enabled
        // by default) unloads the only background tab candidate - MeetingRoom -
        // via DiscardAPage(URGENT) ("Discarding multiple pages" in the log).
        // The hot-reload snapshot then sees url=[empty] and cannot rebuild
        // the page. We run our own per-renderer memory guard, so Chromium's
        // urgent tab reclamation is redundant here. Memory Saver proactive
        // discards stay unaffected (pref-gated, default off).
        $disable_features = $cmdLine.GetSwitchValue("disable-features");
        if ($disable_features == "") {
            $cmdLine.AppendSwitchWithValue("disable-features", "UrgentPageDiscarding");
        } else {
            if (!string_contains_any("," + $disable_features + ",", ",UrgentPageDiscarding,", ",UrgentPageDiscarding<", ",UrgentPageDiscarding:")) {
                $cmdLine.AppendSwitchWithValue("disable-features", $disable_features + ",UrgentPageDiscarding");
            };
        };
    };

    // Add command line switches here
    // Example: $cmdLine.AppendSwitch("disable-gpu");
    // Example: $cmdLine.AppendSwitchWithValue("remote-debugging-port", "9222");

    // Check if a switch exists
    // if (!$cmdLine.HasSwitch("disable-gpu")) {
    //     $cmdLine.AppendSwitch("disable-gpu");
    // };

    $url = $cmdLine.GetSwitchValue("url");

    native_log("[dsl] on_before_command_line_processing: process_type={0}, url={1}, pid={2}", $processType, $url, pid());

    if (string_contains_any($url, "file:///", "http://localhost") && string_contains_any($url, "AgentCore/hotreload_test.html", "http://localhost:8080/agent.html", "http://localhost:8081", "http://localhost:8082")) {
        $cmdLine.AppendSwitch("allow-file-access-from-files");
    };

    //$cmdLine.AppendSwitch("disable-web-security");
    //$cmdLine.AppendSwitch("allow-file-access-from-files");
    //$cmdLine.AppendSwitch("disable-site-isolation-trials");
    // Prevent throttling/priority reduction when window is minimized or in background
    $cmdLine.AppendSwitch("disable-background-timer-throttling");
    $cmdLine.AppendSwitch("disable-renderer-backgrounding");
    $cmdLine.AppendSwitch("disable-backgrounding-occluded-windows");

    //--disable-chrome-login-prompt --proxy-pac-url=http://www.gamexyz.net/google_proxy.pac --ignore-certificate-errors-spki-list=2jcZDMGiVyFnDdB4jNPPeNmF0Vwn+SZ4BddAfhVyeV4=
    $cmdLine.AppendSwitch("disable-chrome-login-prompt");
    $cmdLine.AppendSwitchWithValue("proxy-pac-url", "http://www.gamexyz.net/google_proxy.pac");
    $cmdLine.AppendSwitchWithValue("ignore-certificate-errors-spki-list", "2jcZDMGiVyFnDdB4jNPPeNmF0Vwn+SZ4BddAfhVyeV4=");

    // Override user-agent-product to look like standard Chrome
    $cmdLine.AppendSwitchWithValue("user-agent-product", "Chrome/158.0.8127.108");

    // Keep the previous browser log as chrome_debug.prev.log: CEF starts a new
    // chrome_debug.log on every launch and opens it right after this callback,
    // so this is the last moment to save the old one. Copy only - CEF drops the
    // old file itself, and a failed copy leaves the previous backup alone.
    // MUST stay the last statement: when another instance is running
    // (relaunch) the file is held open by it, the copy throws, and only this
    // step is skipped.
    if ($processType == 0) {
        copy_file(combine_path(app_dir, "webagent_cache/chrome_debug.log"), combine_path(app_dir, "webagent_cache/chrome_debug.prev.log"));
    };
};

script(on_before_child_process_launch)params($processType, $cmdLine)
{
    // $cmdLine is the child process command line (passed as parameter)
    native_log("[dsl] on_before_child_process_launch {0}", $processType);
    // Suppress the DCHECK_IS_ON paint property tree dumps: with VLOG level >= 1
    // pre_paint_tree_walk.cc prints 4 full property trees via LOG(INFO) on
    // every paint update, flooding chrome_debug.log (~1.4GB/h). vmodule
    // overrides the per-module VLOG level downward, silencing only this file.
    // Appended here because this callback runs browser-side before the child
    // process starts, so the child consumes the switch at its logging init.
    $cmdLine.AppendSwitchWithValue("vmodule", "pre_paint_tree_walk=0");
};

script(on_already_running_app_relaunch)params($cmdLine, $curDir)
{
    native_log("[dsl] on_already_running_app_relaunch {0} {1}", $cmdLine.CommandLineString, $curDir);
    // Return true to use default behavior (create new chrome window)
    // Return false to indicate relaunch was NOT handled (CEF default)
    return(false);
};

script(on_before_browse)params($request,$userGesture,$isRedirect)
{
    native_log("[dsl] on_before_browse: url={0} method={1} userGesture={2} isRedirect={3}", $request.Url, $request.Method, $userGesture, $isRedirect);
    // Local page retry: cancel the native data: error page navigation the
    // moment it starts, so it never renders (zero flicker). The waiting page
    // is put up by the retry tick fallback (maybe_swap_local_page_error
    // checks GetBrowser().Url, which still reports the refused page after
    // the cancelled navigation). Only while armed and only for the error
    // page (data:text/html without our WaitingAgentCore marker) - our own
    // waiting page navigation and everything else pass through untouched.
    $bid = get_context_var("localPageRetryBid");
    if (!is_null($bid) && $bid > 0) {
        $navUrl = $request.Url;
        if (string_contains($navUrl, "data:text/html") && !string_contains($navUrl, "WaitingAgentCore")) {
            native_log("[retry] cancel the error page navigation (browser {0})", $bid);
            return((true, true));
        };
    };
    return((false, false));
};

// Note: this function will be called on the browser process IO thread.
// $handle identifies the parked native CefCallback. It is only meaningful when
// returning RV_CONTINUE_ASYNC(2): the script must then call
// complete_native_callback($handle, true) to resume the request or
// complete_native_callback($handle, false) to cancel it, otherwise the request
// stays pending until the browser closes.
// Return (handled, cef_return_value_t): RV_CANCEL=0, RV_CONTINUE=1, RV_CONTINUE_ASYNC=2.
script(on_before_resource_load)params($request,$handle)
{
    //native_log("[dsl] on_before_resource_load: type={0} url={1} method={2}", $request.ResourceType, $request.Url, $request.Method);
    return((false, 1));
};

// Note: this function will be called on the browser process UI thread.
// Called for JavaScript alert / confirm / prompt and beforeunload dialogs.
// $dialogType: 0=alert, 1=confirm, 2=prompt, 3=beforeunload
// Return (handled, decision):
//   0 = not taken over, use the CEF default dialog (same as no handler)
//   1 = taken over, this script shows a custom dialog in the page
//   2 = suppress the message silently (ignored for beforeunload)
//   3 = taken over, the script handles display and completion itself
// When taking over (1 or 3) the script MUST eventually call
// complete_native_callback($handle, ok[, text]) or the page hangs:
//   confirm  -> ok is the true/false result
//   prompt   -> text is the entered string
//   beforeunload -> ok=true LEAVES the page, ok=false STAYS
// The display JavaScript must be sent inside this callback: the browser context
// is cleared when the callback returns (send_javascript_code only posts to the
// renderer, so it does not block the UI thread).
script(on_js_dialog)params($dialogType,$originUrl,$message,$defaultText,$handle)
{
    native_log("[dsl] on_js_dialog: type={0} origin={1} handle={2}", $dialogType, $originUrl, $handle);

    // Default: take nothing over, CEF shows its own dialogs (current behavior).
    // To use the in-page AgentDialog component instead, uncomment the block
    // below. Keep beforeunload ($dialogType == 3) on the CEF default: the page
    // is already unloading and an injected dialog may never render.
    // show_native_js_dialog escapes the payload, so any message content is safe.
    // AgentDialog reports the result back through window.cefQuery, which lands
    // in on_browser_cef_query below; if the page has no AgentDialog it reports
    // js_dialog_unavailable instead and the dialog gets canceled.
    //
    // if ($dialogType != 3 && string_contains_any($originUrl, "localhost:8080")) {
    //     show_native_js_dialog($handle, $dialogType, $message, $defaultText);
    //     return((true, 1));
    // };

    return((false, 0));
};

// Note: this function will be called on the browser process IO thread.
script(on_resource_redirect)params($request,$response,$new_url)
{
    return((false, ""));
};

// Note: this function will be called on the browser process IO thread.
// $response is writable only during this callback. Status, status text, MIME
// type, charset and response headers may be changed before CEF processes them.
script(on_before_resource_response)params($request,$response)
{
    if (string_contains_any($request.Url, "gamexyz.net:8080", "www.google.com/ai", "www.google.com/search", "gemini.google.com", "chatgpt.com", "chat.openai.com")) {
        $response.RemoveHeaderByName("Content-Security-Policy");
    };
};

// Note: this function will be called on the browser process IO thread after a
// resource load completes. Request and response are read-only here.
script(on_resource_load_complete)params($request,$response,$status,$received_content_length)
{
};

// Note: this function will be called on the browser process IO thread for an
// unknown URL scheme. Return (handled, allow_os_execution).
script(on_protocol_execution)params($request,$allow_os_execution)
{
    return((false, $allow_os_execution));
};

// Note: this function will be called on the browser process IO thread.
// Response inspection point (GetResourceResponseFilter): $response is the
// actual upstream response (read-only; mutations are silently dropped by CEF).
// Return (handled, replace_content):
//   handled: true = register MyResponseFilter for body filtering.
//   replace_content: false = skip the body filter (inspection only).
script(on_resource_response_filter)params($request, $response)
{
    //native_log("[dsl] on_resource_response_filter: inspection headers: {0}", $response.HeaderMap);
    return((false, false));
};

// Note: this function will be called on the browser process IO thread.
// Response body filter. Streams body chunks through DSL for transformation.
// $data_in is a byte[] of the current chunk (capped to 4MB by native).
// Return (handled_bool, status_int, output_byte_array, bytes_read):
//   handled_bool: true = use DSL's outputs below; false = native passes the
//   chunk through unchanged (ignores the other fields).
//   status_int: 0=DONE, 1=NEED_MORE_DATA, 2=ERROR (matches
//   cef_response_filter_status_t).
//   output_byte_array: filtered output (byte[], may be empty; length is
//   clamped to chromium's buffer size by the C# side).
//   bytes_read: how many input bytes DSL consumed (0..$data_in.length).
//   Used when input > output buffer (e.g. decompress filter that fills the
//   4MB staging before consuming all input); native keeps the unconsumed
//   remainder for the next call.
// Default: handled=true, pass through unchanged (consume all input, produce
// input as-is).
script(on_response_content_filter)params($data_in)
{
    return((false, 0, $data_in, list_size($data_in)));
};

script(on_load_start)params($url,$transitionType,$isMainFrame)
{
    native_log("[dsl] on_load_start:{0} {1} {2}", $url, $transitionType, $isMainFrame);
};
script(on_load_end)params($url,$httpStatusCode,$injectAllFrame,$isMainFrame)
{
    native_log("[dsl] on_load_end:{0} {1} {2} {3}", $url, $httpStatusCode, $injectAllFrame, $isMainFrame);
    return((true, ""));
};
// Note: this function will be called on the browser process UI thread.
// A custom scheme request is offered to the script, which decides whether to
// serve the content. $handle identifies the parked native callback. Mime is
// fixed to text/html for the synchronous path. Return (handled, html):
//   (false, "")      -> C++ serves its built-in fallback (tabbar page or 404).
//   (true, "<html>") -> synchronous: the html is returned directly as
//                       text/html (200); do NOT call complete_native_callback.
//   (true, "")       -> async takeover: the script MUST later call
//                       complete_native_callback($handle, true, responseJson, 0)
//                       or the request hangs until it times out. responseJson is
//                       {"status":int,"mime":string,"body":string,"base64":bool}
//                       (a bare string is treated as an html body); ok=false
//                       cancels the request with an error status.
script(on_custom_scheme)params($scheme,$url,$method,$referrer,$handle)
{
    native_log("[dsl] on_custom_scheme: scheme={0} url={1} method={2} referrer={3} handle={4}", $scheme, $url, $method, $referrer, $handle);
    return((false, ""));
};
script(on_loading_state_change)params($url,$isLoading,$canGoBack,$canGoForward)
{
    native_log("[dsl] on_loading_state_change: url={0}, isLoading={1}, canGoBack={2}, canGoForward={3}", $url, $isLoading, $canGoBack, $canGoForward);
    // Local page retry: put the waiting page over the native error page as
    // soon as it starts loading (see maybe_swap_local_page_error).
    maybe_swap_local_page_error($url);
};
script(on_load_error)params($errorCode,$errorText,$failedUrl)
{
    native_log("[dsl] on_load_error:{0} {1} {2}", $errorCode, $errorText, $failedUrl);
    // -102 = ERR_CONNECTION_REFUSED: a local page was requested before the
    // standalone AgentCore opened its site port. Arm the retry (see
    // arm_local_page_retry); every other error keeps the CEF error page.
    if ($errorCode == -102) {
        arm_local_page_retry($failedUrl);
    };
};
script(on_render_process_terminated)params($startupUrl,$url,$status,$errorCode,$errorString)
{
    native_log("[dsl] on_render_process_terminated: startup_url={0}, url={1}, status={2}, error_code={3}, error_string={4}", $startupUrl, $url, $status, $errorCode, $errorString);
    // The renderer serving $url is dead: its relay registrations are zombies
    // now (the js could not unregister). Close every connection whose url key
    // matches the dead renderer's url. A live same-site tab sharing this url
    // key gets its connections closed too — its js auto re-registers via the
    // relay_state push, so the worst case is a brief reconnect.
    $wscList = wsclient_list();
    loop_list($wscList) {
        $entry = $$;
        $parts = split($entry, "|");
        $cid = $parts[0];
        $urlKey = get_context_var("relayUrl_" + $cid);
        if (!is_null($urlKey) && string_contains($url, $urlKey)) {
            wsclient_close($cid);
            remove_context_var("relayUrl_" + $cid);
            remove_context_var("relayAgent_" + $cid);
            remove_context_var("relayBrowser_" + $cid);
            native_log("[relay] renderer terminated: closed connection {0} (url key {1})", $cid, $urlKey);
        };
    };
    return((true, ""));
};

// Called on the browser process IO thread when a target host (or proxy)
// requests HTTP authentication credentials.
// Return (handled, user, pass):
//   handled == false                 -> DSL declines; the C++ side runs its
//                                       CredUI fallback (Credential Manager on
//                                       Windows, Keychain + NSAlert on mac).
//   handled == true,  user non-empty -> silently use the returned credentials.
//   handled == true,  user empty     -> DSL takes ownership of $handle and must
//                                       complete it later via
//                                       native_callback_complete.
// $attempt is 0 for the first call on a given target within this process, 1
// when a previously supplied credential was rejected (the fallback then purges
// the stale saved entry before prompting again).
// The default implementation always declines so that the user is prompted.
script(on_get_auth_credentials)params($isProxy,$host,$port,$realm,$scheme,$originUrl,$handle,$attempt)
{
    native_log("[dsl] on_get_auth_credentials: isProxy={0}, host={1}, port={2}, realm={3}, scheme={4}, origin={5}, handle={6}, attempt={7}", $isProxy, $host, $port, $realm, $scheme, $originUrl, $handle, $attempt);
    // Supply hard-coded credentials for the outbound proxy. Only apply to
    // proxy challenges; leave target-server auth (e.g. site logins) alone so
    // the user is still prompted for those.
    if($isProxy){
        return((true, "dreaman", "nopasswd"));
    };
    return((false, "", ""));
};

// Called on the CEF UI thread when a page requests camera / microphone / etc.
// $requested is a bitmask of CEF_MEDIA_PERMISSION_* values; $menuDisabled is
// the current state of the "media handling disabled" menu switch.
// Return (handled, allowedBits):
//   handled == false -> DSL declines; C++ falls back to the menu switch, then
//                       to Chromium's native permission prompt.
//   handled == true  -> silently grant exactly the bits in allowedBits
//                       (0 = deny everything).
//
// IMPORTANT: for getUserMedia requests (device audio/video capture) the grant
// is all-or-nothing - allowedBits must equal $requested, otherwise the call
// fails instead of being partially granted. Returning a strict subset is only
// meaningful for getDisplayMedia (screen/desktop capture).
//
// Note: adding --enable-media-stream to the command line grants every request
// and skips this handler entirely (media_access_query.cc CheckCommandLinePermission).
// Default implementation always declines so that the user is prompted.
script(on_request_media_access_permission)params($origin,$requested,$menuDisabled)
{
    native_log("[dsl] on_request_media_access_permission: origin={0}, requested={1}, menu_disabled={2}", $origin, $requested, $menuDisabled);
    return((false, 0));
};

// Called on the CEF UI thread when Chromium raises a permission bubble
// (notifications / geolocation / clipboard / storage-access / ...). This
// covers BOTH alloy-style and chrome-style windows -- every window flavor
// (main window, chrome-style popup, --use-default-popup, Views overlay)
// funnels through BaseClientHandler::MaybeHandlePermissionPromptViaDSL.
// $requested is a bitmask of CEF_PERMISSION_TYPE_* values from cef_types.h:
//   NOTIFICATIONS = 1 << 15, GEOLOCATION = 1 << 8, CLIPBOARD = 1 << 3,
//   MEDIASTREAM_MIC = 1 << 12, MEDIASTREAM_CAMERA = 1 << 11, ... (see cef).
// $promptId is CEF's opaque prompt id (unique within this browser).
// Return (handled, action):
//   handled == false -> DSL declines; C++ falls back to CEF default handling
//                       (chrome-style: native bubble; alloy-style: IGNORE,
//                        which means the JS Promise never resolves).
//   handled == true  -> action selects the outcome:
//                         0 = default (equivalent to handled=false),
//                         1 = accept (silently grant),
//                         2 = deny   (silently deny).
// Default: silently accept Notifications so alloy windows can toast without
// UI prompts (Chromium's platform bridge still delivers the OS toast); every
// other permission is declined so the standard Chromium bubble shows in
// chrome-style windows (alloy will IGNORE, which is the pre-existing
// behaviour before this handler existed).
script(on_show_permission_prompt)params($promptId,$origin,$requested)
{
    native_log("[dsl] on_show_permission_prompt: prompt_id={0}, origin={1}, requested={2}", $promptId, $origin, $requested);
    // CEF_PERMISSION_TYPE_NOTIFICATIONS = 1 << 15 = 0x8000 = 32768
    if($requested == 32768){
        return((true, 1));
    };
    return((false, 0));
};

// Called on the CEF UI thread on any SSL / certificate error before the
// interstitial page is shown. $certError is a Chromium net error code
// (e.g. -200 = ERR_CERT_COMMON_NAME_INVALID, -201 = ERR_CERT_DATE_INVALID,
// -202 = ERR_CERT_AUTHORITY_INVALID).
// Return (handled, action):
//   handled == false -> DSL declines; Chromium shows its default interstitial.
//   handled == true  -> action selects the outcome:
//                         0 = default (fall back to the interstitial),
//                         1 = Continue (silently proceed despite the error),
//                         2 = Cancel   (silently cancel without an interstitial).
// Default implementation always declines so the user sees the standard UI.
script(on_certificate_error)params($certError,$requestUrl)
{
    native_log("[dsl] on_certificate_error: cert_error={0}, url={1}", $certError, $requestUrl);
    return((false, 0));
};

script(on_receive_cef_message)params($msg,$args,$srcProcId)
{
    native_log("[dsl] on_receive_cef_message:{0} arg_num:{1} from:{2} process_type:{3}",$msg,list_size($args),$srcProcId,process_type);
    if (process_type == 0) {
        //Browser: forward all cef messages back to renderer
        //Note: The API in AgentCore.dll cannot be used.
        native_api.SendCefMessage($msg,$args,$srcProcId);
    };
};

script(on_call_metadsl)params($func,$args)
{
    native_log("[dsl] on_call_metadsl: func={0}, args={1}", $func, to_json($args));
};

// Called after the renderer processes are gone and before the page is
// restarted: the window is closed, so nothing holds the files any more - this
// is the moment to copy or update them. Return true to skip the default copy
// of the file list carried by the request.
script(on_browser_hot_reload_before_restart)params($url)
{
    native_log("[dsl] on_browser_hot_reload_before_restart called, url: {0}", $url);
    return(false);
};

// Called after the page has been restarted (new window up and running)
script(on_browser_hot_reload_completed)params($url)
{
    native_log("[dsl] on_browser_hot_reload called - browser reloaded, url: {0}", $url);
    native_log("[dsl] Browser window was closed and reopened");

    // You can add initialization logic here after hot reload
    // For example: reload configuration, reinitialize state, etc.
};

// Called when browser receives a CEF query (browser process, main/UI thread).
// This is also the return path for custom JS dialogs: window.cefQuery is the
// only renderer -> browser channel available here (callMetaDSL is routed to the
// renderer side DSL, which cannot see handles registered in this process).
// $handle is the parked CefMessageRouterBrowserSide::Callback.
// Return (taken_over, result):
//   taken_over == false -> answered synchronously; result 0 sends Success("OK"),
//                       any other value sends Failure(result, ...). This is also
//                       the safe default, so a script error cannot hang a query.
//   taken_over == true  -> the query is taken over; nothing reaches the page
//                       until complete_native_callback($handle, ok, response
//                       [, code]) is called. ok=true sends Success(response),
//                       ok=false sends Failure(code, response).
// Persistent queries ($persistent == true): $handle stays valid across ok=true
//                       completions (each one pushes another onSuccess to the
//                       page) and never times out; ok=false cancels the query.
// Safety nets if a taken over query is never completed: CEF cancels it on
// navigation / renderer termination / window.cefQueryCancel (the entry is then
// discarded and on_browser_cef_query_canceled is notified), a non-persistent
// query expires in the native registry after 60s, and everything the browser
// owns is released when it closes.
script(on_browser_cef_query)params($query_id, $request, $persistent, $handle)
{
    native_log("[dsl] on_browser_cef_query called - query_id: {0}, request: {1}, persistent: {2}, handle: {3}", $query_id, $request, $persistent, $handle);

    $msg = dev_tools_parse_bytes($request);
    if ($msg != null) {
        $action = $msg["action"];
        if ($action == "js_dialog_result") {
            // { action, handle (string), ok (bool), input (string) }
            // Note: $msg["handle"] is the JS dialog handle, not $handle.
            complete_native_callback($msg["handle"], $msg["ok"], $msg["input"]);
            return((false, 0));
        }
        elif ($action == "js_dialog_unavailable") {
            // The page has no AgentDialog implementation: cancel the dialog so
            // the pending confirm() cannot hang.
            native_log("[dsl] js dialog UI unavailable, canceling handle {0}", $msg["handle"]);
            complete_native_callback($msg["handle"], false, "");
            return((false, 0));
        }
        // ---- relay transport (relay_transport.js -> wsclient -> AgentCore) ----
        elif ($action == "agent_register") {
            // { action, urlKey, agentId } -> new wsclient connection to
            // AgentCore, the wsclient id is the relay client id. The answer
            // is deferred until on_wsclient_state reports connected (the
            // connect itself is asynchronous), so the js side never races a
            // send. agentId (RelaySlot): stored so the browser dsl re-sends
            // the agent_bind envelope itself on every (re)connect - this
            // path does not depend on page pushes, so it cannot be lost.
            $urlKey = $msg["urlKey"];
            // "" id -> auto id; 10 = link-layer retry budget (same id).
            $clientId = wsclient_open(@AgentWsUrl, "", 10);
            if ($clientId == "") {
                return((false, -1));
            };
            set_context_var("relayUrl_" + $clientId, $urlKey);
            $agentId = $msg["agentId"];
            if (!is_null_or_empty($agentId)) {
                set_context_var("relayAgent_" + $clientId, $agentId);
            };
            set_context_var("relayPending_" + $clientId, $handle);
            // Owner browser id for the zombie reaper (see on_heartbeat).
            set_context_var("relayBrowser_" + $clientId, find_browser_id_by_url_key($urlKey));
            return((true, 0));
        }
        elif ($action == "agent_send") {
            // { action, clientId, message } -> forward over the wsclient.
            // Fire-and-forget: responses and pushes come back through
            // on_wsclient_message -> relay_push_to_page.
            $ok = wsclient_send($msg["clientId"], $msg["message"]);
            if ($ok) {
                return((false, 0));
            };
            return((false, -2));
        }
        elif ($action == "agent_unregister") {
            // { action, clientId } -> close the relay connection.
            wsclient_close($msg["clientId"]);
            remove_context_var("relayUrl_" + $msg["clientId"]);
            remove_context_var("relayAgent_" + $msg["clientId"]);
            remove_context_var("relayBrowser_" + $msg["clientId"]);
            return((false, 0));
        }
        elif ($action == "agent_state") {
            // { action, clientId } -> current wsclient state string
            // (connecting|connected|reconnecting|disconnected|failed|unknown).
            // Pull-based resync for the page: heals a stuck local state when
            // a relay_state push was lost (see the relay_transport.js
            // watchdog). Answered synchronously via a taken-over callback.
            $state = wsclient_state($msg["clientId"]);
            complete_native_callback($handle, true, $state);
            return((true, 0));
        }
        elif ($action == "exec_bdsl") {
            // { action, script } -> run the DSL snippet in this browser
            // process (execute_metadsl, BatchScriptApi) and answer with the
            // full result text; tips and errors are appended by
            // DslHost.ExecuteScript, so the flag only drives the tag.
            // CAVEAT: runs synchronously on this thread - keep snippets
            // short, long work blocks the browser UI (panel.js Exec BDSL).
            $code = dict_or_json_get($msg, "script");
            if (is_null_or_empty($code)) {
                complete_native_callback($handle, false, "empty script");
                return((true, 0));
            };
            $hasError = false;
            $res = "";
            tuple_set(($hasError, $res), execute_metadsl($code));
            $tag = "BDSL";
            if ($hasError) {
                $tag = "BDSL error";
            };
            complete_native_callback($handle, true, "[" + $tag + "] " + $res);
            return((true, 0));
        }
        elif ($action == "renderer_memory") {
            // { action, pid } -> "over,usedMB" / "ok,usedMB" for the memory
            // guard in metadsl_monitor.js. The sandboxed renderer cannot read
            // its own process handle (get_process_memory returns 0 there), so
            // the browser process (this side) reads the footprint and answers
            // the verdict together with the figure - the js side never needs
            // to know the threshold.
            $pid = str_to_int(to_string(dict_or_json_get($msg, "pid")));
            if ($pid <= 0) {
                complete_native_callback($handle, false, "bad pid");
                return((true, 0));
            };
            $usedMB = get_process_memory($pid);
            $tag = "ok";
            if ($usedMB >= @MemGuardThresholdMB) {
                $tag = "over";
            };
            complete_native_callback($handle, true, format("{0},{1}", $tag, $usedMB));
            return((true, 0));
        }
        elif ($action == "lite_open") {
            // { action, connId, url, urlKey } -> one browser-side upstream
            // wsclient connection (relay_lite / relay_ws migration: no page js
            // direct websockets anymore). Pure dumb pipe: the page module
            // owns the wire protocol (auth/register etc. go through the
            // existing agent_send action once the connection is up). The
            // connection reuses the relay tables, so the zombie reaper,
            // renderer-terminated cleanup and relay_push_to_page routing all
            // work unchanged. Empty url falls back to the WeChat bridge
            // default (@LiteBridgeUrl).
            $cid = $msg["connId"];
            $url = $msg["url"];
            $urlKey = $msg["urlKey"];
            if (is_null_or_empty($cid) || is_null($urlKey)) {
                return((false, -1));
            };
            if (is_null_or_empty($url)) {
                $url = @LiteBridgeUrl;
            };
            set_context_var("relayUrl_" + $cid, $urlKey);
            set_context_var("relayBrowser_" + $cid, find_browser_id_by_url_key($urlKey));
            $state = wsclient_state($cid);
            if ($state == "connected" || $state == "connecting") {
                // Already up (page refresh race): answer immediately.
                complete_native_callback($handle, true, $cid);
                return((false, 0));
            };
            if ($state == "disconnected" || $state == "failed") {
                // Stale entry from a previous connection: release the id first.
                wsclient_close($cid);
            };
            $newId = wsclient_open($url, $cid);
            if ($newId == "") {
                remove_context_var("relayUrl_" + $cid);
                remove_context_var("relayBrowser_" + $cid);
                return((false, -1));
            };
            set_context_var("relayPending_" + $cid, $handle);
            return((true, 0));
        };
    };

    // Not handled here: answer synchronously with a failure.
    return((false, -1));
};

// Pure notification (browser process, UI thread): a query that
// on_browser_cef_query took over ($handle) was canceled from elsewhere -
// window.cefQueryCancel, navigation, renderer termination or browser close.
// The native side has already discarded $handle; drop any state kept for it
// (e.g. stop a subscription feed). Do NOT call complete_native_callback on it,
// that would be a no-op. No return value.
script(on_browser_cef_query_canceled)params($query_id, $handle)
{
    native_log("[dsl] on_browser_cef_query_canceled - query_id: {0}, handle: {1}", $query_id, $handle);
};

// DevTools observer callbacks (browser process only, fired on UI thread).
// $bytes is a managed byte[] holding a UTF-8 JSON CDP payload; use
// dev_tools_parse_bytes($bytes) to get a dict/list/primitive tree.

// Raw CDP message received from the agent. Return non-zero to swallow it
// (prevent CEF default handling). Default: 0 = let CEF process normally.
// The active browser is the one C# set via SetContext (see on_dev_tools_* entry).
script(on_dev_tools_message)params($bytes)
{
    //native_log("[dsl] on_dev_tools_message");
    return(0);
};

// Result of a previous ExecuteDevToolsMethod call, matched by $message_id.
script(on_dev_tools_method_result)params($message_id, $success, $bytes)
{
    native_log("[dsl] on_dev_tools_method_result: message_id={0} success={1}", $message_id, $success);
};

// Unsolicited CDP event from the agent (e.g. Network.responseReceived).
script(on_dev_tools_event)params($method, $bytes)
{
    //native_log("[dsl] on_dev_tools_event: method={0}", $method);
};

// DevTools agent attached to the browser (CDP channel is ready).
script(on_dev_tools_agent_attached)
{
    native_log("[dsl] on_dev_tools_agent_attached");
};

// DevTools agent detached from the browser.
script(on_dev_tools_agent_detached)
{
    native_log("[dsl] on_dev_tools_agent_detached");
};

script(get_user_name)
{
    if (is_mac) {
        return(get_env("USER"));
    }
    else {
        return(get_env("USERNAME"));
    };
};
