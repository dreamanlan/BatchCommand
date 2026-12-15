// Agent main script for the standalone AgentCore process.
//
// Lifecycle (host main thread, stateful interpreter):
//   init_global_consts -> on_init -> (on_tick | event callbacks)* -> on_finalize
// Worker threads (raw metadsl execution, call_metadsl_task) build their own
// interpreters and only see init_global_consts state (stateless design).
//
// Communication with inject.js (browser relay / direct ws, both handled by the
// same envelope machinery):
//   js -> c#: {"type":"agent_call","id":..,"func":..,"args":[..]}    dispatched to handle_agent_command etc., reply is agent_result
//   js -> c#: {"type":"agent_notify","func":..,"args":[..]}          dispatched to handle_agent_notification, no reply
//   c# -> js: async service results                                  dispatched to handle_llm_callback etc. (this script), or direct agent_callback push when the hook is missing
//   c# -> js: send_command_to_inject / send_response_to_inject       agent_command / agent_result push (targets the requesting connection)
//
// Full flow set ported from script_renderer.dsl (bundles 2a/2b/3 of the
// architecture migration): PM flows, freebie flows and all notification
// branches. P2 adaptation: js state (queue counts, llm category) is no longer
// queried via CallJavascriptFuncInRenderer (renderer api, unavailable here) —
// the js side attaches a jsState block to every notification and it is cached
// per agent in context vars.

// ----------------------------------------------------------------------------
// constants (P1b: unconditional, this IS the agent process; process_type is -1)
// ----------------------------------------------------------------------------

script(init_global_consts)
{
    set_env("PLAYWRIGHT_DRIVER_SEARCH_PATH", combine_path(base_path, "managed"));
    @AiImageUploadConfigFile = combine_path(base_path, "managed/ai_image_upload_config.json");

    // Site table (P1c, data-driven): agentId -> port / project dir / identity /
    // max result size / context injection. 9527 = the relay port (agent_port).
    // C-b: instances are keyed by agent id strings; ports are transport details.
    @AgentId = "webagent";
    // Local CORS reverse proxy port for page-side HTTP calls (AiClaw llm.js
    // etc.): pages from other local origins fetch this port with the upstream
    // url in the 'target' query parameter. See Core/HttpProxyServer.cs and
    // ScriptApi/HttpProxyApi.cs. Default 9528, overridable with
    // --http-proxy-port (exposed to dsl as the http_proxy_port global).

    @SiteIdentity = hashtable("webagent":"webagent","hyarena":"hyarena","venus":"venus","aichat":"aichat","gemini":"gemini","openai":"openai","imate":"imate","with":"with","google":"google");
    // mac: AiFreebie sits in the app dir (./AiFreebie), not above it
    $baseRelativeDir = "../AiFreebie";
    if (is_mac) {
        $baseRelativeDir = "./AiFreebie";
    };
    @SiteDir = hashtable("webagent":"", "hyarena":$baseRelativeDir + "/AiArena", "venus":$baseRelativeDir + "/AiVenus", "aichat":$baseRelativeDir + "/AiChat", "gemini":$baseRelativeDir + "/AiGemini", "openai":$baseRelativeDir + "/AiOpenai", "imate":$baseRelativeDir + "/AiImate", "with":$baseRelativeDir + "/AiWith", "google":$baseRelativeDir + "/AiGoogle");
    @SiteMaxSize = hashtable("webagent":50*1024,"hyarena":50*1024,"venus":8*1024,"aichat":50*1024,"gemini":40*1024,"openai":40*1024,"imate":40*1024,"with":40*1024,"google":7*1024);
    @SiteContextInjection = hashtable("webagent":false,"hyarena":false,"venus":false,"aichat":false,"gemini":true,"openai":true,"imate":false,"with":false,"google":false);

    if (is_mac) {
        @UserName = get_env("USER");
    }
    else {
        @UserName = get_env("USERNAME");
    };
    @EnableLlmPM = (@UserName == "dreamanlan" || @UserName == "dreaman" || @UserName == "lanxiang");
    // PM agent. Every LLM call in this script (decision, align, induction,
    // reflection) goes through it: the provider id also names the environment
    // group its credentials are read from (llm/webagent_pm/agent_id).
    @PmLlmProviderId = "webagent_pm";

    @ProjectIdentity = agent_get_project_identity(@AgentId);
    @ProjectDirectory = agent_get_project_dir(@AgentId);
    // P1a: the browser passes --project-identity through to this process; seed
    // the agent state with it when nothing is configured yet.
    if (is_null_or_empty(@ProjectIdentity) && !is_null_or_empty(initial_project_identity)) {
        @ProjectIdentity = initial_project_identity;
        agent_set_project_identity(@AgentId, @ProjectIdentity);
    };
    if (!is_null_or_empty(@ProjectIdentity)) {
        @MarquisHistory = @ProjectIdentity + "_marquis_history";
        @ChiliarchHistory = @ProjectIdentity + "_chiliarch_history";
        @CenturionHistory = @ProjectIdentity + "_centurion_history";
        @DecurionHistory = @ProjectIdentity + "_decurion_history";
        @LegionnaireHistory = @ProjectIdentity + "_legionnaire_history";
        @EpisodicMemory = @ProjectIdentity + "_episodic_memory";
    };

    // RSI (see d:/AiClaw/docs/webagent_recursive_self_improvement.md): the
    // LLM asks for a restart by writing upgrade_request.json (webagent root;
    // the browser/monitor side consume it); this side only reads and writes
    // the code-owned upgrade state file it resumes from. And the doc path
    // every RSI reminder must carry so the LLM knows where the flow reference
    // lives.
    @RsiDocPath = "d:/AiClaw/docs/webagent_recursive_self_improvement.md";
    @UpgradeStateFile = combine_path(base_path, "upgrade_state.json");
    // Monitor heartbeat: the monitor refreshes this file on every check (~3s).
    // The whole RSI upgrade flow only exists under monitor supervision, so the
    // self-check reminder is only sent while the heartbeat is fresh.
    @MonitorAliveFile = combine_path(base_path, "monitor_alive.txt");
    // Idle self-check: when everything has been quiet for a while, tell the
    // LLM it MAY self-check - no preset inputs, what to look at and whether
    // to improve anything at all is its own decision (the doc has the flow).
    @EnableSelfCheck = true;
    @SelfCheckIdleSeconds = 300;
    // Weekly cadence. In-memory part below; the cross-restart part reads
    // lastCompletedAt from the state file (written by resume_after_upgrade).
    @SelfCheckMinIntervalSeconds = 7 * 24 * 3600;
};

script(on_init)
{
    native_log("[agent] on_init, starting websocket servers (relay port {0} + site ports)", agent_port);
    init_global_consts();
    $ok = ws_start_server(agent_port, @AgentId);
    native_log("[agent] ws_start_server({0}, {1}) = {2}", agent_port, @AgentId, $ok);
    $ok = httpproxy_start_server(http_proxy_port);
    native_log("[agent] httpproxy_start_server({0}) = {1}", http_proxy_port, $ok);
    // Static web servers (HTTP on all platforms; only https is Windows-only
    // in Core/WebServer.cs): 8080 -> AiFreebie/LocalAgent, 8082 ->
    // AiFreebie/MeetingRoom. Windows layout: AiFreebie sits above the app
    // dir (../AiFreebie); mac layout: inside the app dir (./AiFreebie), the
    // same convention as the site table in init_global_consts.
    // Cache-Control: no-cache on every response: without it Chromium applies
    // heuristic freshness to the Last-Modified-only responses, so a stale
    // agent.html can come straight from the disk cache while a just-edited
    // api-client.js must revalidate and hits ERR_CONNECTION_REFUSED before the
    // listener exists. A subresource failure never reaches on_load_error (main
    // frame only), so the local page retry (script.dsl) stays unarmed and the
    // page is stuck half-loaded. no-cache makes the html revalidate too, so a
    // cold start fails on the main frame and the retry takes over.
    $webRoot = "../AiFreebie";
    if (is_mac) {
        $webRoot = "./AiFreebie";
    };
    $ok = webserver_start_server(8080, combine_path(base_path, $webRoot + "/LocalAgent/"), "[{\"headers\": {\"Cache-Control\": \"no-cache\"}}]");
    native_log("[agent] webserver_start_server(8080, LocalAgent) = {0}", $ok);
    $ok = webserver_start_server(8082, combine_path(base_path, $webRoot + "/MeetingRoom/"), "[{\"headers\": {\"Cache-Control\": \"no-cache\"}}]");
    native_log("[agent] webserver_start_server(8082, MeetingRoom) = {0}", $ok);
    // Site ports retired: every page (main + single-page agents) reaches this
    // process through the relay port; per-agent resolution is the agent_bind
    // connection binding, see the raw MetaDSL path in WebSocketServer.
};

script(on_finalize)
{
    native_log("[agent] on_finalize");
    ws_stop_server(agent_port);
    httpproxy_stop_server(http_proxy_port);
    webserver_stop_server(8080);
    webserver_stop_server(8082);
};

script(on_tick)
{
    // Main flow entry, driven by the host loop (about 50ms). Keep it light;
    // slow work belongs on call_metadsl_task worker threads.

    // Parent watchdog: this process is launched by the browser
    // (start_agent_process in script.dsl). A browser that is killed instead of
    // closing gracefully never runs on_browser_finalize, so nothing would stop
    // us - watch the parent ourselves and exit when it is gone. The parent pid
    // is captured at creation time and keeps pointing at the browser even after
    // it died, so is_process_alive() is what decides (its name key keeps a
    // recycled pid from looking like a live parent). Throttled: ~1s.
    $tick = get_context_var("parentWatchTick");
    if (is_null($tick)) {
        $tick = 0;
    };
    $tick = $tick + 1;
    if ($tick >= 20) {
        $tick = 0;
        $ppid = get_process_parent_id();
        if ($ppid > 0 && !is_process_alive($ppid, "webagent")) {
            native_log("[agent] parent browser is gone (ppid={0}), exiting", $ppid);
            exit_process(0);
        };
    };
    set_context_var("parentWatchTick", $tick);

    // RSI idle self-check (see the RSI doc): throttled to ~1s like the
    // parent watchdog above, all in-memory gates first (file reads only
    // after they all pass - rare by design). Sends at most one
    // metacognition-style reminder per idle period.
    $sc = get_context_var("selfCheckTick");
    if (is_null($sc)) {
        $sc = 0;
    };
    $sc = $sc + 1;
    if ($sc >= 20) {
        $sc = 0;
        if (@EnableSelfCheck) {
            idle_selfcheck_tick();
        };
    };
    set_context_var("selfCheckTick", $sc);
    // Project directory watchdog: @ProjectDirectory is captured once in
    // init_global_consts. If it is empty or removed later, every path built
    // with combine_path breaks silently (read_file(null) degrades, write_file
    // fails, plan reminders loop). Check every ~10s (200 ticks of ~50ms),
    // log only on state change, deduped via projectDirCheckState; before the
    // first update_project_config sync only an info line is logged.
    $dirChecks = get_context_var("projectDirCheckTick");
    if (is_null($dirChecks)) {
        $dirChecks = 0;
    };
    $dirChecks = $dirChecks + 1;
    if ($dirChecks >= 200) {
        $dirChecks = 0;
        $dirState = "";
        // Gate on the page having synced its project config at least once
        // (handle_update_project_config_command sets ProjectDirSynced).
        // Before that the directory is empty because init has not run, not
        // because of a fault, so log an info line instead of an error.
        $dirSynced = get_context_var("ProjectDirSynced");
        if (is_null($dirSynced) || !$dirSynced) {
            $dirState = "waiting";
        } elif (is_null(@ProjectDirectory) || "" == @ProjectDirectory) {
            $dirState = "empty";
        } elif (!dir_exists(@ProjectDirectory)) {
            $dirState = "missing";
        };
        $lastDirState = get_context_var("projectDirCheckState");
        if ($dirState == "waiting") {
            if ($lastDirState != "waiting") {
                log_info("[agent] project directory check: waiting for project initializing");
                set_context_var("projectDirCheckState", "waiting");
            };
        } elif ("" != $dirState) {
            if ($lastDirState != $dirState) {
                native_log("[agent] project directory invalid (state={0}, dir={1})", $dirState, @ProjectDirectory);
                set_context_var("projectDirCheckState", $dirState);
            };
        } elif ("" != $lastDirState) {
            set_context_var("projectDirCheckState", "");
        };
    };
    set_context_var("projectDirCheckTick", $dirChecks);

    // The value of on_tick is the plugin tick return (MetaDslExecutor
    // TickAgent -> CallOptionalFunc): anything non-zero ends the host loop and
    // with it this process, and the browser would immediately launch us again.
    // The last statement above returns bool, so end with an explicit 0.
    return(0);
};

// ----------------------------------------------------------------------------
// RSI: recursive self-improvement (see d:/AiClaw/docs/webagent_recursive_self_improvement.md)
// The agent only provides the reminder and the mechanical means; what to
// improve and whether to improve at all is the LLM's own decision.
// ----------------------------------------------------------------------------

// Read the whole upgrade state object (null when there is none / invalid).
script(read_upgrade_state)
{
    if (!file_exists(@UpgradeStateFile)) {
        return(null);
    };
    $txt = read_file(@UpgradeStateFile);
    if (is_null_or_empty($txt)) {
        return(null);
    };
    return(from_json($txt));
};

// Write the whole upgrade state object back.
script(write_upgrade_state)params($v)
{
    write_file(@UpgradeStateFile, to_json($v));
};

// RSI: after an upgrade restart the monitor relaunches webagent and leaves
// stage=verify_pending in the code-owned state file. agent_ready itself is
// the smoke proof (the relay round trip through the new build), so resume:
// push the LLM's resumePrompt (the monitor merged it from the request) back
// to the page, then close the cycle (stage=idle, attempt=0,
// lastCompletedAt=now - the weekly reminder cap reads it).
// attempt>=2 aborts instead: only tell the LLM, never loop (the increment
// is monitor-owned: check_upgrade_stuck counts verify_pending / updating
// deadlines that expired without reaching this resume).
script(resume_after_upgrade)
{
    $v = read_upgrade_state();
    if (is_null($v)) {
        return;
    };
    if (to_string(dict_or_json_get($v, "stage")) != "verify_pending") {
        return;
    };
    $attempt = str_to_int(to_string(dict_or_json_get($v, "attempt")));
    if ($attempt >= 2) {
        dict_or_json_set($v, "stage", "aborted");
        dict_or_json_set($v, "lastError", "resume failed twice");
        dict_or_json_set($v, "stageSince", now());
        write_upgrade_state($v);
        native_log("[agent] upgrade resume aborted (attempt={0})", $attempt);
        send_command_to_inject("send_message", to_json({text: format("【RSI 升级中止】本次升级目标连续失败 {0} 次，已停止自动重试。请先诊断失败原因，必要时请人工介入，不要强行继续。RSI 流程参考：{1}", $attempt, @RsiDocPath)}));
        return;
    };
    $resumePrompt = to_string(dict_or_json_get($v, "resumePrompt"));
    if (is_null_or_empty($resumePrompt)) {
        $resumePrompt = format("浏览器因升级重启完成，请从中断处继续之前的任务。RSI 流程参考：{0}", @RsiDocPath);
    };
    dict_or_json_set($v, "stage", "idle");
    dict_or_json_set($v, "attempt", 0);
    dict_or_json_set($v, "lastCompletedAt", now());
    dict_or_json_set($v, "stageSince", now());
    write_upgrade_state($v);
    native_log("[agent] upgrade verified, stage -> idle, pushing the resume prompt");
    send_command_to_inject("send_message", to_json({text: $resumePrompt}));
};

// Whether the monitor supervision heartbeat is fresh: it refreshes
// monitor_alive.txt (webagent root) on every check (~3s), so a value within 10s
// means the monitor is alive and the RSI upgrade flow exists (same logic as
// script.dsl monitor_heartbeat_fresh on the browser side).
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

// RSI idle self-check gate. Cheap in-memory checks first; file reads only
// after they all pass (rare by design - at most once per idle period).
// Sends ONE metacognition-style reminder: no preset inputs, no checklists,
// the LLM decides what to look at and whether to improve anything at all.
script(idle_selfcheck_tick)
{
    $last = get_context_var("lastActivityAt");
    if (is_null($last)) {
        return;
    };
    if (get_diff_time_seconds($last, now()) <= @SelfCheckIdleSeconds) {
        return;
    };
    $lastSelfCheck = get_context_var("lastSelfCheckAt");
    if (!is_null($lastSelfCheck) && get_diff_time_seconds($lastSelfCheck, now()) < @SelfCheckMinIntervalSeconds) {
        return;
    };
    if (agent_get_active_workers(@AgentId) > 0) {
        return;
    };
    if (llm_is_busy(@PmLlmProviderId)) {
        return;
    };
    if (js_queue_count("", "metaDslOperationCount") > 0 || js_queue_count("", "sendQueueCount") > 0 || js_queue_count("", "receiveQueueCount") > 0) {
        return;
    };
    // Everything in-memory says idle. File gates: only remind under monitor
    // supervision (without it the upgrade flow does not exist and a
    // self-check that leads to an upgrade request would dangle), never
    // interrupt an upgrade cycle, and honor the cross-restart weekly cap
    // (lastCompletedAt). lastSelfCheckAt is NOT set on these early returns,
    // so the reminder still fires in the same idle window once the gate
    // clears.
    if (!monitor_heartbeat_fresh()) {
        return;
    };
    $v = read_upgrade_state();
    if (!is_null($v)) {
        if (to_string(dict_or_json_get($v, "stage")) != "idle") {
            return;
        };
        $lastCompletedAt = dict_or_json_get($v, "lastCompletedAt");
        if (!is_null($lastCompletedAt)) {
            $t = parse_date_time(to_string($lastCompletedAt));
            if (!is_null($t) && get_diff_time_seconds($t, now()) < @SelfCheckMinIntervalSeconds) {
                return;
            };
        };
    };
    set_context_var("lastSelfCheckAt", now());
    native_log("[agent] idle for over {0}s, sending the self-check reminder", @SelfCheckIdleSeconds);
    // on_tick has no connection context, so this push broadcasts to every page.
    // Use the dedicated rsi_selfcheck_reminder command so only the main page
    // adapter (main.js) acts on it - the single-page agents just log an
    // unknown-command warning and ignore it.
    send_command_to_inject("rsi_selfcheck_reminder", to_json({text: format("现在空闲了，你可以自检一下当前系统是否有值得改进的地方——看什么、怎么判断、要不要改，都由你自己决定。RSI 流程参考：{0}", @RsiDocPath)}));
};

script(on_ws_client_connected)params($port)
{
    native_log("[agent] ws client connected on port {0}", $port);
};

script(on_ws_client_disconnected)params($port)
{
    native_log("[agent] ws client disconnected from port {0}", $port);
};

// ----------------------------------------------------------------------------
// js state cache (P2): every notification from the js side carries a jsState
// block { metaDslOperationCount, sendQueueCount, receiveQueueCount, llmCategory }
// (main page: from window.AgentAPI, site pages: from window.MetaDSLBridge).
// The last value per agent is cached here; async flows (e.g. llm callbacks)
// read the cache — the flows the state used to be queried for synchronously.
// ----------------------------------------------------------------------------

script(cache_js_state)params($data, $agentId)
{
    $jsState = dict_or_json_get($data, "jsState");
    if ($jsState == null) {
        return;
    };
    if (is_null_or_empty($agentId)) {
        $agentId = "webagent";
    };
    set_context_var("jsState_" + $agentId, to_json($jsState));
};

script(js_queue_count)params($agentId, $kind)
{
    if (is_null_or_empty($agentId)) {
        $agentId = "webagent";
    };
    $s = get_context_var("jsState_" + $agentId);
    if (is_null($s)) {
        return(0);
    };
    $v = from_json($s);
    $n = dict_or_json_get($v, $kind);
    // str_to_int only parses strings (a numeric BoxedValue yields 0), so
    // normalize through to_string first.
    return(str_to_int(to_string($n)));
};

script(js_llm_category)params($agentId)
{
    if (is_null_or_empty($agentId)) {
        $agentId = "webagent";
    };
    $s = get_context_var("jsState_" + $agentId);
    if (is_null($s)) {
        return("");
    };
    $v = from_json($s);
    return(dict_or_json_get($v, "llmCategory"));
};

// conversationMode (0/1) of the main page from the js state cache: 1 when the
// local-agent page talks to knot in conversation_id mode (the server keeps
// the conversation, the system prompt is only sent when a session opens).
script(js_conversation_mode)params($agentId)
{
    return(js_queue_count($agentId, "conversationMode"));
};

// local-agent knot conversation mode: the page system prompt is frozen per
// session, so the fast-changing plan/context must be injected (P1 result
// prefix + P2 send_message); History is redundant because the server keeps
// the whole session. Other page types / modes keep injection off as before.
script(sync_local_agent_injection)params($pageType)
{
    if ($pageType == "local-agent" && js_conversation_mode("") != 0) {
        agent_enable_context_injection(@AgentId, true);
        agent_enable_history_injection(@AgentId, false);
    } else {
        agent_enable_context_injection(@AgentId, false);
        agent_enable_history_injection(@AgentId, true);
    };
};

// ----------------------------------------------------------------------------
// js command / notification dispatch (ported from script_renderer.dsl)
// ----------------------------------------------------------------------------

// Handle agent command
script(handle_agent_command)params($jsonData)
{
    native_log("[agent] handle_agent_command: {0}", get_string_in_length($jsonData, 100));

    $cmd = parse_agent_command($jsonData);
    if ($cmd == null) {
        $errorResponse = build_agent_response(0, false, "", "Failed to parse command");
        send_response_to_inject($errorResponse);
        return("error");
    };

    $id = dict_or_json_get($cmd, "id");
    $command = dict_or_json_get($cmd, "command");
    $params = dict_or_json_get($cmd, "params");

    native_log("[agent] Command: {0}, ID: {1}", $command, $id);

    if ($command == "ai_image_upload_claim") {
        $taskId = dict_or_json_get($params, "task_id");
        handle_ai_image_upload_claim($id, $taskId);
    }
    elif ($command == "ai_image_upload_start") {
        $taskId = dict_or_json_get($params, "task_id");
        handle_ai_image_upload_start($id, $taskId);
    }
    elif ($command == "ai_image_upload_status") {
        $taskId = dict_or_json_get($params, "task_id");
        handle_ai_image_upload_status($id, $taskId);
    }
    elif ($command == "ai_image_upload_report") {
        $taskId = dict_or_json_get($params, "task_id");
        $status = dict_or_json_get($params, "status");
        $error = dict_or_json_get($params, "error");
        handle_ai_image_upload_report($id, $taskId, $status, $error);
    }
    elif ($command == "ping") {
        handle_ping_command($id, $params);
    }
    elif ($command == "handle_thread_queue") {
        handle_thread_queue();
    }
    elif ($command == "llm_chat") {
        handle_llm_chat_command($id, $params);
    }
    elif ($command == "set_agent_environment") {
        handle_set_agent_environment_command($id, $params);
    }
    elif ($command == "update_agent_configs") {
        handle_update_agent_configs_command($id, $params);
    }
    elif ($command == "update_project_config") {
        handle_update_project_config_command($id, $params);
    }
    else {
        native_log("[agent] Unknown command: {0}", $command);
        $errorResponse = build_agent_response($id, false, "", format("Unknown command: {0}", $command));
        send_response_to_inject($errorResponse);
    };

    return("ok");
};

// Handle ping command
script(handle_ping_command)params($id, $params)
{
    native_log("[agent] Handling ping command, ID: {0}", $id);
    $response = build_agent_response($id, true, "pong", "");
    send_response_to_inject($response);
};

// Handle llm_chat command from inject.js chat panel
// params: providerId, tag, topic, text
script(handle_llm_chat_command)params($id, $params)
{
    native_log("[agent] Handling llm_chat command, ID: {0}", $id);

    $providerId = dict_or_json_get($params, "providerId");
    $tag = dict_or_json_get($params, "tag");
    $topic = dict_or_json_get($params, "topic");
    $text = dict_or_json_get($params, "text");

    native_log("[agent] llm_chat: provider={0} tag={1} topic={2} text_len={3}", $providerId, $tag, $topic, strlen($text));

    if (strlen($text) == 0) {
        $response = build_agent_response($id, false, "", "text is empty");
        send_response_to_inject($response);
        return("error");
    };

    $result = llm_chat_callback($providerId, $tag, $topic, $text);

    $errText = "";
    if (!$result) {
        $errText = "llm_chat_callback failed (provider not configured or session busy)";
    };
    $response = build_agent_response($id, $result, "", $errText);
    send_response_to_inject($response);

    native_log("[agent] llm_chat sent: {0}", $result);
};

// Handle set_agent_environment command from inject.js config panel
// params: category, group, key, value
script(handle_set_agent_environment_command)params($id, $params)
{
    native_log("[agent] Handling set_agent_environment command, ID: {0}", $id);

    $category = dict_or_json_get($params, "category");
    $group = dict_or_json_get($params, "group");
    $key = dict_or_json_get($params, "key");
    $value = dict_or_json_get($params, "value");

    native_log("[agent] set_agent_environment: category={0} group={1} key={2}", $category, $group, $key);

    $result = set_agent_environment($category, $group, $key, $value);

    $response = build_agent_response($id, $result, "ok", "");
    send_response_to_inject($response);

    native_log("[agent] set_agent_environment result: {0}", $result);
};

// Handle update_agent_configs command - notified when agent environments are fully loaded
script(handle_update_agent_configs_command)params($id, $params)
{
    native_log("[agent] Handling update_agent_configs command, ID: {0}", $id);
    $response = build_agent_response($id, true, "ok", "");
    send_response_to_inject($response);

    // LLM providers configured here; apiKey uses %var% placeholders expanded via agent environment
    llm_set_provider("ollama", "ollama", "http://localhost:11434", "", "qwen3.8:27b");

    $pmModel = "hy4-flash";
    if (is_mac) {
        $pmModel = "deepseek-v4-flash";
    };
    // PM agent: %agent_id% / %person_token% resolve from the environment group
    // named after the provider id (llm/webagent_pm/agent_id, .../person_token).
    llm_set_provider(@PmLlmProviderId, "knot", "https://knot.woa.com/apigw/api/v1/agents/agui/%agent_id%", "%person_token%", $pmModel);

    // PM is on the critical path of every decision: fail fast instead of
    // waiting out the defaults (600s per request, 600s watchdog, up to 3
    // retries). timeout caps a single HTTP request, max_busy_seconds is the
    // watchdog that cancels a stuck session and makes llm_callback fire with
    // an [error] reply - handle_llm_callback drops those.
    llm_set_provider_option(@PmLlmProviderId, "timeout", "60");
    llm_set_provider_option(@PmLlmProviderId, "max_busy_seconds", "90");

    // hy4-flash supports a "no_think" reasoning effort: the PM only has to classify
    // the last LLM message, so reasoning here is pure latency. Only sent on
    // Windows - deepseek-v4-flash (mac) has no reasoningEfforts in the
    // capability matrix and would just reject the unknown field.
    if (!is_mac) {
        llm_set_provider_option(@PmLlmProviderId, "reasoning_effort", "no_think");
    };

    // Search services configured here; apiKey uses %var% placeholders
    // brave_set_api_key("%brave_api_key%");
    searxng_set_engines("bing,yahoo,360search,baidu,sogou,quark");
    searxng_set_url("https://www.gamexyz.net:8090");
};

// P1a: update the agent-side project state from the js project panel.
// params: projectDir, projectIdentity
script(handle_update_project_config_command)params($id, $params)
{
    native_log("[agent] Handling update_project_config command, ID: {0}", $id);

    $projectDir = dict_or_json_get($params, "projectDir");
    $projectIdentity = dict_or_json_get($params, "projectIdentity");

    native_log("[agent] update_project_config: dir={0} identity={1}", $projectDir, $projectIdentity);

    if (strlen($projectDir) == 0 || strlen($projectIdentity) == 0) {
        $response = build_agent_response($id, false, "", "projectDir and projectIdentity are required");
        send_response_to_inject($response);
        return("error");
    };

    agent_set_project_dir(@AgentId, $projectDir);
    agent_set_project_identity(@AgentId, $projectIdentity);
    // The page synced its project config at least once; the project dir
    // watchdog gates its checks on this flag to avoid pre-init false alarms.
    set_context_var("ProjectDirSynced", true);

    // Refresh the dsl globals (semantic history collection names etc.).
    init_global_consts();

    // Re-init semantic history collections for the new project.
    semantic_init(@MarquisHistory);
    semantic_init(@ChiliarchHistory);
    semantic_init(@CenturionHistory);
    semantic_init(@DecurionHistory);
    semantic_init(@LegionnaireHistory);
    semantic_init(@EpisodicMemory);

    $response = build_agent_response($id, true, "ok", "");
    send_response_to_inject($response);

    native_log("[agent] update_project_config done: dir={0} identity={1}", $projectDir, $projectIdentity);
};

// ----------------------------------------------------------------------------
// Async service callback forwarders
// ----------------------------------------------------------------------------

// Handle LLM callback (async llm_chat_callback results) — full PM version
// ported from script_renderer.dsl. $providerId: provider id, $tag: session
// tag, $topic: topic, $reply: full reply text.
// The context is the connection that initiated the llm chat (main page relay),
// so send_command_to_inject pushes land on that page.
script(handle_llm_callback)params($providerId, $tag, $topic, $reply)
{
    // P2: queue counts come from the js state cache (the js side attaches
    // jsState to every notification; values may lag by one notification).
    $metaDslOperationCount = js_queue_count("", "metaDslOperationCount");
    $sendQueueCount = js_queue_count("", "sendQueueCount");
    $receiveQueueCount = js_queue_count("", "receiveQueueCount");
    $activeWorkers = agent_get_active_workers(@AgentId);
    native_log("[agent] llm_callback: provider={0} tag={1} topic={2} reply_len={3} operation={4} send={5} receive={6} active_workers={7}", $providerId, $tag, $topic, strlen($reply), $metaDslOperationCount, $sendQueueCount, $receiveQueueCount, $activeWorkers);

    // A failed or cancelled request still delivers its result, as "[error] ...".
    // Never treat that as a PM reply: the branches below would write it into
    // plan.txt / memory or forward it to the LLM as if the PM had said it.
    if (string_contains($reply, "[error]")) {
        native_log("[agent] llm_callback dropped: error reply for tag={0}, reply={1}", $tag, get_string_in_length($reply, 200));
        llm_clear_history($providerId, $tag);
        return;
    };

    if ($tag == "reflection") {
        if (strlen($reply) > 1500) {
            llm_chat_callback($providerId, "reflection", "reflection", "超长了，请控制到300字左右");
            native_log("[agent] Episodic memory too long: {0}", get_string_in_length($reply, 500));
        }
        else {
            semantic_add(@EpisodicMemory, $reply, to_json({source: "reflection", date: date_time_str(), type: "episodic"}));
            llm_clear_history($providerId, "reflection");
            native_log("[agent] Episodic memory saved: {0}", get_string_in_length($reply, 500));
        };
    }
    elif ($tag == "llm_pm_marquis") {
        semantic_add(@MarquisHistory, $reply, to_json({source: "inject", date: date_time_str()}));
        llm_clear_history($providerId, "llm_pm_marquis");
    }
    elif ($tag == "llm_pm_chiliarch") {
        semantic_add(@ChiliarchHistory, $reply, to_json({source: "inject", date: date_time_str()}));
        llm_clear_history($providerId, "llm_pm_chiliarch");
    }
    elif ($tag == "llm_pm_centurion") {
        semantic_add(@CenturionHistory, $reply, to_json({source: "inject", date: date_time_str()}));
        llm_clear_history($providerId, "llm_pm_centurion");
    }
    elif ($tag == "llm_pm_decurion") {
        semantic_add(@DecurionHistory, $reply, to_json({source: "inject", date: date_time_str()}));
        llm_clear_history($providerId, "llm_pm_decurion");
    }
    elif ($tag == "llm_pm_decision") {
        // Forward PM's fixed decision text as user reply to LLM.
        $tags = extract_tags($reply, "action", 1);
        if (count($tags) > 0) {
            $actions = $tags[0];
            if (count($actions) > 0) {
                $action = $actions[0];
                $autoPlanStr = $actions[1];
                $lockAgentStr = $actions[2];
                $autoPlan = $autoPlanStr=="true" || $autoPlanStr=="True";
                $lockAgent = $lockAgentStr=="true" || $lockAgentStr=="True";
                if ($action=="plan"){
                    trigger_plan($autoPlan, $lockAgent);
                }
                elif ($action=="plan_if"){
                    if ($autoPlan) {
                        trigger_plan($autoPlan, $lockAgent);
                    }
                    else {
                        native_log("[agent] plan_if: auto_plan={0} lock_agent={1}", $autoPlan, $lockAgent);
                    };
                }
                elif ($action=="reply_if"){
                    $info = $actions[3];
                    if ($autoPlan) {
                        send_command_to_inject("send_message", to_json({text: $info}));
                    }
                    else {
                        native_log("[agent] reply_if: auto_plan={0} lock_agent={1} info={2}", $autoPlan, $lockAgent, $info);
                    };
                };
            };
        }
        else{
            $workers = agent_get_active_workers(@AgentId);
            if (string_contains($reply, "没有待执行代码了") && $workers > 0) {
                // Remain silent
                native_log("[agent] skip reply: info={0} workers={1}", $reply, $workers);
            }
            else {
                send_command_to_inject("send_message", to_json({text: $reply}));
            };
        };
        llm_clear_history($providerId, "llm_pm_decision");
    }
    else {
        $workers = agent_get_active_workers(@AgentId);
        if ($metaDslOperationCount > 0 || $workers > 0 || $sendQueueCount > 0 || $receiveQueueCount > 0) {
            $reply = format("{0}\n\n**还有{1}个代码在排队执行，{2}个请求在排队发送，{3}个结果在排队接收，当前有{4}个代码正在执行中**", $reply, $metaDslOperationCount, $sendQueueCount, $receiveQueueCount, $workers);
        };
        if ($metaDslOperationCount > 0) {
            $reply = format("{0}\n**不要再发新代码，回复继续即可**", $reply);
        };
        send_command_to_inject("send_message", to_json({text: $reply}));
    };
};

// $serverId: MCP server id, $callbackTag: caller tag, $resultText: tool result
script(handle_mcp_callback)params($serverId, $callbackTag, $resultText)
{
    native_log("[agent] mcp_callback: server={0} tag={1} result_len={2}", $serverId, $callbackTag, strlen($resultText));
    $text = format("[MCP Tool Result] server={0} tag={1}\n{2}", $serverId, $callbackTag, $resultText);
    send_command_to_inject("send_message", to_json({text: $text}));
};

script(handle_skill_callback)params($cmdStr, $argStr, $workDir, $resultText)
{
    native_log("[agent] skill_callback: cmd={0} arg={1} work_dir={2} result={3}", $cmdStr, $argStr, $workDir, get_string_in_length($resultText, 100));
    $text = format("[skill Result] cmd={0} arg={1} work_dir={2}\n{3}", $cmdStr, $argStr, $workDir, $resultText);
    send_command_to_inject("send_message", to_json({text: $text}));
};

script(handle_command_callback)params($cmdStr, $argStr, $workDir, $resultText)
{
    native_log("[agent] command_callback: cmd={0} arg={1} work_dir={2} result={3}", $cmdStr, $argStr, $workDir, get_string_in_length($resultText, 100));
    $text = format("[command Result] cmd={0} arg={1} work_dir={2}\n{3}", $cmdStr, $argStr, $workDir, $resultText);
    send_command_to_inject("send_message", to_json({text: $text}));
};

script(handle_http_auth_callback)params($url, $tag, $response)
{
    native_log("[agent] http_auth_callback: url={0} tag={1} response={2}", $url, $tag, get_string_in_length($response, 100));
    $text = format("[http Auth Result] url={0} tag={1}\n{2}", $url, $tag, $response);
    send_command_to_inject("send_message", to_json({text: $text}));
};

// ----------------------------------------------------------------------------
// PM flows (bundle 2a, ported from script_renderer.dsl)
// ----------------------------------------------------------------------------

script(update_system_prompt)params($pageType,$isFirst)
{
    // Read context file
    $foundationPromptFile = combine_path(base_path, "docs/foundation_prompt.txt");
    $toplevelRulesFile = combine_path(base_path, "docs/rules_toplevel.txt");
    $emphasizeFile = combine_path(base_path, "docs/emphasize.txt");
    $soulFile = combine_path(@ProjectDirectory, "docs/soul.md");
    $projectMemoryFile = combine_path(@ProjectDirectory, "docs/project_memory.txt");
    $backlogFile = combine_path(@ProjectDirectory, "docs/backlog.txt");
    $patternsFile = combine_path(@ProjectDirectory, "docs/patterns.txt");
    $planFile = combine_path(@ProjectDirectory, "docs/plan.txt");
    $contextFile = combine_path(@ProjectDirectory, "docs/context.txt");
    $historyFile = combine_path(@ProjectDirectory, "docs/history.txt");

    $foundationPrompt = read_file($foundationPromptFile);
    $toplevelRules = read_file($toplevelRulesFile);
    $emphasize = read_file($emphasizeFile);
    $soul = read_file($soulFile);
    $projectMemory = read_file($projectMemoryFile);
    $backlog = read_file($backlogFile);
    restore_backlog_state(@AgentId, $backlog);
    restore_patterns_state(@AgentId, read_file($patternsFile));
    $plan = read_file($planFile);
    restore_plan_state(@AgentId, $plan);
    $context = read_file($contextFile);
    $history = read_file($historyFile);

    native_log("[agent] prompt lengths: foundation={0} rules={1} emphasize={2} soul={3} project={4} backlog={5} plan={6} context={7} history={8}", strlen($foundationPrompt), strlen($toplevelRules), strlen($emphasize), strlen($soul), strlen($projectMemory), strlen($backlog), strlen($plan), strlen($context), strlen($history));

    // P2: llm category from the js state cache instead of CallJavascriptFuncInRenderer.
    $llmCategory = js_llm_category(@AgentId);

    native_log("[agent] page_type={0} is_first={1} llm_category={2}", $pageType, $isFirst, $llmCategory);
    
    //now we use dynamic system prompts
    $backgroundKnowledge = "";
    $mutablePrompt = "";
    if ($pageType == "local-agent") {
        // Stable prefix -> chat_extra.background_knowledge so the Knot prompt
        // cache prefix stays intact; mutable part travels with each message.
        $backgroundKnowledge = $emphasize + "\n\n" + $soul + "\n\n" + $projectMemory;
        $mutablePrompt = $plan + "\n\n" + $context;
        if ($isFirst) {
            $mutablePrompt = $mutablePrompt + "\n\n" + $history;
        };
        if ($llmCategory == "ollama" || $llmCategory == "local_openai") {
            $backgroundKnowledge = $foundationPrompt + "\n\n" + $toplevelRules + "\n\n" + $backgroundKnowledge;
        };
        $prompt = $backgroundKnowledge + "\n\n" + $mutablePrompt;
    } else {
        $prompt = $foundationPrompt + "\n\n" + $toplevelRules + "\n\n" + $emphasize + "\n\n" + $soul + "\n\n" + $projectMemory + "\n\n" + $plan + "\n\n" + $context + "\n\n" + $history;
    };
    agent_set_foundation_prompt(@AgentId, $foundationPrompt);
    agent_set_project_memory(@AgentId, $projectMemory);

    if ($isFirst) {
        agent_set_emphasize(@AgentId, $emphasize);
        agent_set_soul(@AgentId, $soul);
        agent_set_backlog(@AgentId, $backlog);
        agent_set_plan(@AgentId, $plan);
        agent_set_context(@AgentId, $context);
        agent_set_history(@AgentId, $history);
    };

    send_command_to_inject("update_system_prompt", to_json({prompt: $prompt, background_knowledge: $backgroundKnowledge, mutable_prompt: $mutablePrompt}));
    native_log("[agent] system prompt: {0}", get_string_in_length($prompt,500));

    if (@EnableLlmPM) {
        $note = "你作为PM，要特别注意，一切以对话事实信息为准，不要猜测，缺少信息的保持现状不修改";
        $llm_sys_prompt = format("{0}\n\n{1}", $note, $projectMemory);
        llm_set_system_prompt(@PmLlmProviderId, "llm_pm_decision", "");
        llm_set_system_prompt(@PmLlmProviderId, "llm_pm_align", $llm_sys_prompt);
    };

    if ($isFirst) {
        $time1 = get_file_last_write_time($soulFile);
        $time2 = now();
        $days = get_diff_time_days($time1, $time2);
        if ($days > 7) {
            $reply = format("{0}\n\n[Reminder: Check if soul.md needs updating. Before refining, use read_file(\"{1}/docs/patterns.txt\") and semantic_get_recent(\"{2}_episodic_memory\",30) to form the abstraction chain (episodic->pattern->metacognition). Keep soul.md updates under 500 chars, no empty slogans.]", $plan, agent_get_project_dir(@AgentId), agent_get_project_identity(@AgentId));
        }
        else {
            $reply = $plan;
        };
        send_command_to_inject("send_message", to_json({text: $reply}));
    };
};

script(induction_info)params($batch, $infos, $session)
{
    native_log("[agent] induction_info, batch: {0}, infos: {1}, session: {2}", $batch, count($infos), $session);

    if (@EnableLlmPM) {
        loop($batch) {
            $i = $$;
            $induction = new_string_builder();
            loop(10){
                $j = $i*10 + $$;
                append_line($induction, $infos[$j]);
            };

            llm_chat_callback(@PmLlmProviderId, $session, "induction", format("{0}\n\n以上是最近10次工作信息，请按以下规则归纳成一段话（一次回复输出完成，200字左右，不超过300字）：产出以关键词/名词短语流为主，可适当润色方便理解；只反映上述信息中已有的事实，不凭空生造未涉及的内容；能用已有关键词准确概括时优先复用，不能准确概括时允许提炼意义上的新词。\n\n至关重要：切勿遗漏变量名、路径或公式中的任何下划线（_）。请务必严格保持所有 snake_case 格式。\n直接回复，不要使用metadsl代码（PM会话不执行）", get_string_in_length(to_pretty_string(string_builder_to_string($induction)), 180 * 1024, 1)));
        };
    }
    else {
        // P2: queue counts from the js state cache.
        $metaDslOperationCount = js_queue_count("", "metaDslOperationCount");
        $receiveQueueCount = js_queue_count("", "receiveQueueCount");
        $ct = $metaDslOperationCount + $receiveQueueCount;

        $histId = "_decurion_history";
        if ($session == "llm_pm_marquis") {
            $histId = "_marquis_history";
        }
        elif ($session == "llm_pm_chiliarch") {
            $histId = "_chiliarch_history";
        }
        elif ($session == "llm_pm_centurion") {
            $histId = "_centurion_history";
        }
        elif ($session == "llm_pm_decurion") {
            $histId = "_decurion_history";
        };

        if ($batch > 0) {
            $induction = new_string_builder();
        };
        loop($batch) {
            $i = $$;
            loop(10){
                $j = $i*10 + $$;
                append_line($induction, $infos[$j]);
            };

            if ($i + 1 < $batch) {
                $id = semantic_add(agent_get_project_identity(@AgentId) + $histId, '.', to_json({source: 'inject', date: date_time_str()}));

                native_log("[agent] induction_info, order: {0}, skip: {1}, history id: {2}", $i, $id, $histId);
            };
        };

        if ($batch > 0) {
            if ($ct > 0) {
                $id = semantic_add(agent_get_project_identity(@AgentId) + $histId, '.', to_json({source: 'inject', date: date_time_str()}));

                native_log("[agent] induction_info, order: {0}, skip: {1}, history id: {2}", $batch - 1, $id, $histId);
            }
            else {
                $prompt = format("{0}\n\n以上是最近若干次工作信息，请按以下规则归纳成一段话（一次回复输出完成，200字左右，不超过300字）：产出以关键词/名词短语流为主，可适当润色方便理解；只反映上述信息中已有的事实，不凭空生造未涉及的内容；能用已有关键词准确概括时优先复用，不能准确概括时允许提炼意义上的新词。然后使用`{1}`写到库里。\n\n至关重要：切勿遗漏变量名、路径或公式中的任何下划线（_）。请务必严格保持所有 snake_case 格式。", get_string_in_length(to_pretty_string(string_builder_to_string($induction)), 160 * 1024, 1),
                    format("semantic_add(agent_get_project_identity(\"{0}\")+'{1}', [[归纳内容]], to_json({{source: 'inject', date: date_time_str()}}));", @AgentId, $histId)
                    );
                // Fallback when PM is disabled: just send "continue" to keep LLM moving.
                send_command_to_inject("send_message", to_json({text: $prompt}));

                native_log("[agent] induction_info, prompt: {0}, history id: {1}", get_string_in_length($prompt, 100), $histId);
            };
        };
    };
};

script(induction_decision)params($lastMsg,$autoPlan,$lockAgent)
{
    $promptTpl = read_file(combine_path(base_path, "docs/reply_prompt.txt"));
    $prompt = format($promptTpl, $autoPlan, $lockAgent, $lastMsg);

    if (@EnableLlmPM) {
        llm_chat_callback(@PmLlmProviderId, "llm_pm_decision", "reply_decision", $prompt);
    }
    elif ($autoPlan == true || $autoPlan == "True" || $autoPlan == "true") {
        // Fallback when PM is disabled: just send "continue" to keep LLM moving.
        send_command_to_inject("send_message", to_json({text: "请继续（目前没有待执行代码了）"}));
    };
};

script(trigger_plan)params($autoPlan,$lockAgent)
{
    $backlogPath = combine_path(@ProjectDirectory, "docs/backlog.txt");
    $soulPath = combine_path(@ProjectDirectory, "docs/soul.md");

    agent_set_soul(@AgentId, read_file($soulPath));

    native_log("[agent] trigger_plan: auto_plan:{0} lock_agent:{1}", $autoPlan, $lockAgent);

    if (file_exists($backlogPath) && $autoPlan) {
        native_log("[agent] plan triggered");

        if ($lockAgent) {
            $prompt = "没有识别到代码。长时间开发模式下不要等用户确认（用户不在线），更新计划状态（进度与断点写计划笔记：change_plan_item_state或append_plan_item_note或append_plan_note）；需求库只在需求状态变化时维护（change_backlog_item_state，完成条目置状态2即删除并自动落盘），不要把进度写进需求库条款。如当前计划完成但仍有可继续工作，先align_plan获取当前plan信息并将笔记归档到md文件，然后create_plan后start_plan";
        }
        else {
            $prompt = "没有识别到代码。请更新计划状态（进度与断点写计划笔记：change_plan_item_state或append_plan_item_note或append_plan_note）；需求库只在需求状态变化时维护（change_backlog_item_state，完成条目置状态2即删除并自动落盘），不要把进度写进需求库条款。如果计划工作尚未完成，请继续发MetaDSL代码执行；如果工作已完成，请发stop_auto_plan避免重复提醒";
        };
        send_command_to_inject("send_message", to_json({text: $prompt}));
    }
    else {
        native_log("[agent] trigger_plan: plan_file not found or auto_plan is false, skip plan");
    };
};

script(trigger_reflection)params()
{
    native_log("[agent] trigger_reflection called");

    // Collect recent conversation history
    $legionnaireHistory = get_string_in_length(to_pretty_string(semantic_get_recent(@LegionnaireHistory, 20)), 160 * 1024, 1);
    $planHistory = read_file(combine_path(@ProjectDirectory, "docs/plan.txt"));
    $contextHistory = read_file(combine_path(@ProjectDirectory, "docs/context.txt"));

    $prompt = format("【最近对话历史】：\n{0}\n\n【当前待办】：\n{1}\n\n【当前上下文】：\n{2}", $legionnaireHistory, $planHistory, $contextHistory);

    // Set reflection system prompt
    $sysPrompt = read_file(combine_path(base_path, "docs/reflection_prompt.txt"));
    llm_set_system_prompt(@PmLlmProviderId, "reflection", $sysPrompt);

    // Send reflection request
    if (@EnableLlmPM) {
        $prompt = format("{0}\n\n请根据以上最近的工作对话，提取结构化的经验记录（300字以内）。\n\n至关重要：切勿遗漏变量名、路径或公式中的任何下划线（_）。请务必严格保持所有 snake_case 格式。\n直接回复，不要使用metadsl代码（PM会话不执行）", $prompt);
        llm_chat_callback(@PmLlmProviderId, "reflection", "reflection", $prompt);
    }
    else {
        $prompt = format("{0}\n\n请根据以上最近的工作对话，提取结构化的经验记录（300字以内），然后使用`{1}`写到库里。\n\n至关重要：切勿遗漏变量名、路径或公式中的任何下划线（_）。请务必严格保持所有 snake_case 格式。", $prompt,
            format("semantic_add(agent_get_project_identity(\"{0}\")+'_episodic_memory', [[经验记录]], to_json({{source: 'reflection', date: date_time_str(), type: 'episodic'}}));", @AgentId)
            );
        send_command_to_inject("send_message", to_json({text: $prompt}));
    };

    native_log("[agent] trigger_reflection: reflection request sent");
};

script(save_context)params($count,$pageType)
{
    $contextFile = combine_path(@ProjectDirectory, "docs/context.txt");
    // Load recent conversation history from semantic index
    $marquisHistory = semantic_get_recent_as_list(@MarquisHistory, 1);
    $chiliarchHistory = semantic_get_recent_as_list(@ChiliarchHistory, 1);
    $centurionHistory = semantic_get_recent_as_list(@CenturionHistory, 3);
    $decurionHistory = semantic_get_recent_as_list(@DecurionHistory, 5);
    $conversationHistory = semantic_get_recent_as_list(@LegionnaireHistory, $count);

    agent_set_context_var(@AgentId, "LastHistoryCount", semantic_count(@LegionnaireHistory));

    $context = new_string_builder();
    loop_list($marquisHistory) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($context, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    loop_list($chiliarchHistory) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($context, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    loop_list($centurionHistory) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($context, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    loop_list($decurionHistory) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($context, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    $contextStr = string_builder_to_string($context);

    $contextFile = combine_path(@ProjectDirectory, "docs/context.txt");
    write_file($contextFile, $contextStr);
    agent_set_context(@AgentId, $contextStr);
};

script(save_history)params()
{
    $conversationCount = semantic_count(@LegionnaireHistory);
    $lastHistoryCount = agent_get_context_var(@AgentId, "LastHistoryCount");
    if (is_null($lastHistoryCount) || $lastHistoryCount == 0) {
        agent_set_context_var(@AgentId, "LastHistoryCount", $conversationCount);
        return;
    };
    $historyCount = $conversationCount - $lastHistoryCount;
    if ($historyCount > 0) {
        $histories = semantic_get_recent_as_list(@LegionnaireHistory, $historyCount);
        $history = new_string_builder();
        loop_list($histories) {
            $rec = $$;
            append_format_line($history, "{0} {1}", $rec.Content, $rec.Metadata);
        };
        $historyFile = combine_path(@ProjectDirectory, "docs/history.txt");
        $historyStr = string_builder_to_string($history);
        write_file($historyFile, $historyStr);
        agent_set_history(@AgentId, $historyStr);
    };
};

// Body of the task queued by the save_conversation_history notification (the
// state_machine path). Runs on a call_metadsl_task worker thread: the sqlite
// writes and the history file update are the slow part and need no browser.
script(save_conversations_task)params($jsonData)
{
    $notif = parse_agent_notification($jsonData);
    $data = dict_or_json_get($notif, "data");
    $conversations = dict_or_json_get($data, "conversations");
    $count = size($conversations);

    native_log("[agent] Saving {0} new conversation(s) to history (task)", $count);

    loop($count) {
        $i = $$;
        $conv = $conversations[$i];
        $user = dict_or_json_get($conv, "user");
        $assistant = dict_or_json_get($conv, "assistant");
        $content = format("User:\n{0}\n\nAssistant:\n{1}", $user, $assistant);
        semantic_add(@LegionnaireHistory, $content, to_json({source: "inject", index: $i, date: date_time_str()}));
        native_log("[agent] Saved conversation {0}/{1}", $i + 1, $count);
    };

    save_history();
};

// ----------------------------------------------------------------------------
// Freebie flows (bundle 2b, single-page agents; $agentId keys the site table,
// $agentId is its agent id — both worlds share the same per-agent state here)
// ----------------------------------------------------------------------------

// P2: the enableFreebieButton page callback becomes a targeted command push
// (the context is the site page connection that sent the notification).
script(enable_freebie_button)params($agentId, $name)
{
    send_command_to_inject("enable_freebie_button", to_json({name: $name, agentId: $agentId}));
};

script(induction_freebie_info)params($batch, $infos, $session, $agentId)
{
    native_log("[agent] induction_freebie_info, batch: {0}, infos: {1}, session: {2}, agent: {3}", $batch, count($infos), $session, $agentId);

    // P2: queue counts from the js state cache for this agent.
    $metaDslOperationCount = js_queue_count($agentId, "metaDslOperationCount");
    $receiveQueueCount = js_queue_count($agentId, "receiveQueueCount");
    $ct = $metaDslOperationCount + $receiveQueueCount;

    $histId = "_decurion_history";
    if ($session == "llm_pm_marquis") {
        $histId = "_marquis_history";
    }
    elif ($session == "llm_pm_chiliarch") {
        $histId = "_chiliarch_history";
    }
    elif ($session == "llm_pm_centurion") {
        $histId = "_centurion_history";
    }
    elif ($session == "llm_pm_decurion") {
        $histId = "_decurion_history";
    };


    if ($batch > 0) {
        $induction = new_string_builder();
    };
    loop($batch) {
        $i = $$;
        loop(10){
            $j = $i*10 + $$;
            append_line($induction, $infos[$j]);
        };

        if ($i + 1 < $batch) {
            $id = semantic_add(agent_get_project_identity($agentId) + $histId, '.', to_json({source: 'inject', date: date_time_str()}));

            native_log("[agent] induction_freebie_info, order: {0}, skip: {1}, history id: {2}", $i, $id, $histId);
        };
    };

    if ($batch > 0) {
        if ($ct > 0) {
            $id = semantic_add(agent_get_project_identity($agentId) + $histId, '.', to_json({source: 'inject', date: date_time_str()}));

            native_log("[agent] induction_freebie_info, order: {0}, skip: {1}, history id: {2}", $batch - 1, $id, $histId);
        }
        else {
            $maxLen = 30 * 1024;
            if ($agentId == "google") {
                $maxLen = 4 * 1024;
            };
            $prompt = format("{0}\n\n以上是最近工作信息，请按以下规则归纳成一段话（一次回复输出完成，200字左右，不超过300字）：产出以关键词/名词短语流为主，可适当润色方便理解；只反映上述信息中已有的事实，不凭空生造未涉及的内容；能用已有关键词准确概括时优先复用，不能准确概括时允许提炼意义上的新词。然后使用`{1}`写到库里。\n\n至关重要：切勿遗漏变量名、路径或公式中的任何下划线（_）。请务必严格保持所有 snake_case 格式。", get_string_in_length(to_pretty_string(string_builder_to_string($induction)), $maxLen, 1),
                format("semantic_add(agent_get_project_identity(\"{0}\")+'{1}', [[归纳内容]], to_json({{source: 'inject', date: date_time_str()}}));", $agentId, $histId)
                );
            // Fallback when PM is disabled: just send "continue" to keep LLM moving.
            // Notify page to enable the induce button instead of auto sending
            enable_freebie_button($agentId, "induce");

            native_log("[agent] induction_freebie_info, prompt: {0}, history id: {1}", get_string_in_length($prompt, 100), $histId);
        };
    };
};

script(trigger_freebie_reflection)params($agentId)
{
    native_log("[agent] trigger_freebie_reflection called");

    $projectDirectory = agent_get_project_dir($agentId);
    $projectIdentity = agent_get_project_identity($agentId);
    $legionnaireHistory = $projectIdentity + "_legionnaire_history";

    // Collect recent conversation history
    $contextHistory = read_file(combine_path($projectDirectory, "docs/context.txt"));

    $prompt = format("{0}\n\n请结合你的上下文记忆，提取结构化的经验记录（300字以内），然后使用`{1}`写到库里。\n\n至关重要：切勿遗漏变量名、路径或公式中的任何下划线（_）。请务必严格保持所有 snake_case 格式。", $contextHistory,
        format("semantic_add(agent_get_project_identity(\"{0}\")+'_episodic_memory', [[经验记录]], to_json({{source: 'reflection', date: date_time_str(), type: 'episodic'}}));", $agentId)
        );
    // Notify page to enable the reflect button instead of auto sending
    enable_freebie_button($agentId, "reflect");

    native_log("[agent] trigger_freebie_reflection: reflection request sent");
};

script(save_freebie_context)params($count,$agentId)
{
    $projectDirectory = agent_get_project_dir($agentId);
    $projectIdentity = agent_get_project_identity($agentId);
    $marquisHistory = $projectIdentity + "_marquis_history";
    $chiliarchHistory = $projectIdentity + "_chiliarch_history";
    $centurionHistory = $projectIdentity + "_centurion_history";
    $decurionHistory = $projectIdentity + "_decurion_history";
    $legionnaireHistory = $projectIdentity + "_legionnaire_history";

    $contextFile = combine_path($projectDirectory, "docs/context.txt");
    // Load recent conversation history from semantic index
    $marquisHistory = semantic_get_recent_as_list($marquisHistory, 1);
    $chiliarchHistory = semantic_get_recent_as_list($chiliarchHistory, 1);
    $centurionHistory = semantic_get_recent_as_list($centurionHistory, 3);
    $decurionHistory = semantic_get_recent_as_list($decurionHistory, 5);
    $conversationHistory = semantic_get_recent_as_list($legionnaireHistory, $count);

    agent_set_context_var($agentId, "FreebieLastHistoryCount", semantic_count($legionnaireHistory));

    $context = new_string_builder();
    loop_list($marquisHistory) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($context, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    loop_list($chiliarchHistory) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($context, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    loop_list($centurionHistory) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($context, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    loop_list($decurionHistory) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($context, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    $contextStr = string_builder_to_string($context);

    $contextFile = combine_path($projectDirectory, "docs/context.txt");
    write_file($contextFile, $contextStr);
    agent_set_context($agentId, $contextStr);
};

script(save_freebie_history)params($agentId)
{
    $projectDirectory = agent_get_project_dir($agentId);
    $projectIdentity = agent_get_project_identity($agentId);
    $legionnaireHistory = $projectIdentity + "_legionnaire_history";

    $conversationCount = semantic_count($legionnaireHistory);
    $lastHistoryCount = agent_get_context_var($agentId, "FreebieLastHistoryCount");
    if (is_null($lastHistoryCount) || $lastHistoryCount == 0) {
        agent_set_context_var($agentId, "FreebieLastHistoryCount", $conversationCount);
        return;
    };
    $historyCount = $conversationCount - $lastHistoryCount;
    if ($historyCount > 0) {
        $histories = semantic_get_recent_as_list($legionnaireHistory, $historyCount);
        $history = new_string_builder();
        loop_list($histories) {
            $rec = $$;
            append_format_line($history, "{0} {1}", $rec.Content, $rec.Metadata);
        };
        $historyFile = combine_path($projectDirectory, "docs/history.txt");
        $historyStr = string_builder_to_string($history);
        write_file($historyFile, $historyStr);
        agent_set_history($agentId, $historyStr);
    };
};

// Prompt getters for the single-page agents, called via agent_call from the
// js side (relay_transport.callAgent). $agentId identifies the site.
script(freebie_get_induction_prompt)params($agentId)
{
    if (is_null_or_empty($agentId)) {
        $agentId = "webagent";
    };
    native_log("[agent] freebie_get_induction_prompt, agent: {0}", $agentId);
    $legionnaireHistory = agent_get_project_identity($agentId) + "_legionnaire_history";
    $infos = semantic_get_recent_as_list($legionnaireHistory, 10);
    $induction = new_string_builder();
    loop_list($infos) {
        $rec = $$;
        if ($rec.Content == ".") {
            continue;
        };
        append_format_line($induction, "{0} {1}", $rec.Content, $rec.Metadata);
    };
    $histId = "_decurion_history";
    $maxLen = 30 * 1024;
    if ($agentId == "google") {
        $maxLen = 4 * 1024;
    };
    $prompt = format("{0}\n\n以上是最近工作信息，请按以下规则归纳成一段话（一次回复输出完成，200字左右，不超过300字）：产出以关键词/名词短语流为主，可适当润色方便理解；只反映上述信息中已有的事实，不凭空生造未涉及的内容；能用已有关键词准确概括时优先复用，不能准确概括时允许提炼意义上的新词。然后使用`{1}`写到库里。\n\n至关重要：切勿遗漏变量名、路径或公式中的任何下划线（_）。请务必严格保持所有 snake_case 格式。", get_string_in_length(to_pretty_string(string_builder_to_string($induction)), $maxLen, 1),
        format("semantic_add(agent_get_project_identity(\"{0}\")+'{1}', [[归纳内容]], to_json({{source: 'inject', date: date_time_str()}}));", $agentId, $histId)
        );
    return($prompt);
};

script(freebie_get_reflection_prompt)params($agentId)
{
    if (is_null_or_empty($agentId)) {
        $agentId = "webagent";
    };
    native_log("[agent] freebie_get_reflection_prompt, agent: {0}", $agentId);
    $projectDirectory = agent_get_project_dir($agentId);
    $contextHistory = read_file(combine_path($projectDirectory, "docs/context.txt"));
    $prompt = format("{0}\n\n请结合你的上下文记忆，提取结构化的经验记录（300字以内），然后使用`{1}`写到库里。\n\n至关重要：切勿遗漏变量名、路径或公式中的任何下划线（_）。请务必严格保持所有 snake_case 格式。", $contextHistory,
        format("semantic_add(agent_get_project_identity(\"{0}\")+'_episodic_memory', [[经验记录]], to_json({{source: 'reflection', date: date_time_str(), type: 'episodic'}}));", $agentId)
        );
    return($prompt);
};

script(backup_patterns_file)params($agentId)
{
    // Rolling backup before a pattern-update session: snapshots the library
    // as it was BEFORE this round of edits, so the later edit chain (add /
    // merge / rewrite / delete) cannot dilute the backup. Backup policy is
    // a workflow-level decision and lives here, not in the pattern apis.
    $patternsFile = combine_path(agent_get_project_dir($agentId), "docs/patterns.txt");
    if (!file_exists($patternsFile)) {
        return(false);
    };
    $bakFile = combine_path(agent_get_project_dir($agentId), "docs/patterns.txt.bak");
    copy_file_ex($patternsFile, $bakFile, true);
    native_log("[agent] patterns.txt rolled into patterns.txt.bak before pattern update");
    return(true);
};

script(freebie_get_pattern_prompt)params($agentId)
{
    if (is_null_or_empty($agentId)) {
        $agentId = "webagent";
    };
    backup_patterns_file($agentId);
    native_log("[agent] freebie_get_pattern_prompt, agent: {0}", $agentId);
    $prompt = format("最近反思记录已超过30条，请基于反思数据总结新模式。先用 list_patterns(\"{2}\") 看已有模式概览（按需 view_pattern 看详情），再用 semantic_get_recent(\"{1}_episodic_memory\",30) 拉最近反思，聚类归纳后用模式库 API（add_pattern/add_pattern_clause/modify_pattern_clause/merge_patterns/set_pattern_clauses 等）新增/修订/归并模式，编辑会自动写入 {0}/docs/patterns.txt，不要用 write_file 改该文件。模式上限{3}条、总量控制在{4}字节内，超限先归并压缩（保持简洁，无空话套话）。", agent_get_project_dir($agentId), agent_get_project_identity($agentId), $agentId, get_patterns_max_count(), get_patterns_max_size());
    return($prompt);
};

// Body of the task queued by the freebie_save_conversation_history
// notification: the semantic adds and the history file update, which are the
// slow part and need no browser context.
script(save_freebie_conversations_task)params($agentId, $jsonData)
{
    $notif = parse_agent_notification($jsonData);
    $data = dict_or_json_get($notif, "data");
    $conversations = dict_or_json_get($data, "conversations");
    $count = size($conversations);

    $projectIdentity = agent_get_project_identity($agentId);
    $legionnaireHistory = $projectIdentity + "_legionnaire_history";

    native_log("[agent] Saving {0} new conversation(s) to history (task, agent:{1})", $count, $agentId);

    loop($count) {
        $i = $$;
        $conv = $conversations[$i];
        $user = dict_or_json_get($conv, "user");
        $assistant = dict_or_json_get($conv, "assistant");
        $content = format("User:\n{0}\n\nAssistant:\n{1}", $user, $assistant);
        semantic_add($legionnaireHistory, $content, to_json({source: "inject", index: $i, date: date_time_str()}));
        native_log("[agent] Saved conversation {0}/{1}", $i + 1, $count);
    };

    save_freebie_history($agentId);
};

// get_plan for the single-page agents (called via agent_call, replaces the
// old synchronous callMetaDSL('get_plan', AGENT_ID) in the adapters).
script(get_plan)params($agentId)
{
    if (is_null_or_empty($agentId)) {
        $agentId = @AgentId;
    };
    $dir = agent_get_project_dir($agentId);
    $soulPrompt = read_file(combine_path($dir, "docs/soul.md"));
    $planPrompt = read_file(combine_path($dir, "docs/plan.txt"));
    return(format("{0}\n\n{1}", $soulPrompt, $planPrompt));
};

// ----------------------------------------------------------------------------
// Site prompt getters (called via agent_call / relayTransport.callAgent).
// Moved from script_renderer.dsl: the sandboxed renderer cannot read files,
// all file reads live in this process now.
// ----------------------------------------------------------------------------

// Emphasize + soul are no longer part of the context injection (only plan /
// context / history are injected), so the single-page system prompts carry
// them: append both to the site prompt, skipping empty parts.
script(append_emphasize_and_soul)params($prompt, $agentId)
{
    $emphasize = read_file(combine_path(base_path, "docs/emphasize.txt"));
    if (!is_null_or_empty($emphasize)) {
        $prompt = format("{0}\n\n{1}", $prompt, $emphasize);
    };
    $dir = agent_get_project_dir($agentId);
    if (!is_null_or_empty($dir)) {
        $soul = read_file(combine_path($dir, "docs/soul.md"));
        if (!is_null_or_empty($soul)) {
            $prompt = format("{0}\n\n{1}", $prompt, $soul);
        };
    };
    return($prompt);
};

script(get_arena_system_prompt)params()
{
    $prompt = append_emphasize_and_soul(read_file(combine_path(base_path, "docs/arena_prompt.txt")), "hyarena");

    // Dynamic part: current plan + induction context from the hyarena project
    // dir. Context injection is disabled for hyarena (page message size limit),
    // so the page system prompt carries this state instead, refreshed on
    // ready and every context count down (main agent rhythm).
    $projectDirectory = agent_get_project_dir("hyarena");
    if (!is_null_or_empty($projectDirectory)) {
        $plan = read_file(combine_path($projectDirectory, "docs/plan.txt"));
        $context = read_file(combine_path($projectDirectory, "docs/context.txt"));
        $history = read_file(combine_path($projectDirectory, "docs/history.txt"));
        if (!is_null_or_empty($plan)) {
            $prompt = format("{0}\n\n【当前计划】:\n{1}", $prompt, $plan);
        };
        if (!is_null_or_empty($context)) {
            $prompt = format("{0}\n\n【上下文信息】:\n{1}", $prompt, $context);
        };
        if (!is_null_or_empty($history)) {
            $prompt = format("{0}\n\n【上下文信息】:\n{1}", $prompt, $history);
        };
    };

    return($prompt);
};

script(get_venus_system_prompt)params()
{
    $prompt = append_emphasize_and_soul(read_file(combine_path(base_path, "docs/venus_prompt.txt")), "venus");

    // Dynamic part: current plan + induction context from the venus project
    // dir. Context injection is disabled for venus (page message size limit),
    // so the page system prompt carries this state instead, refreshed on
    // ready and every context count down (main agent rhythm).
    $projectDirectory = agent_get_project_dir("venus");
    if (!is_null_or_empty($projectDirectory)) {
        $plan = read_file(combine_path($projectDirectory, "docs/plan.txt"));
        $context = read_file(combine_path($projectDirectory, "docs/context.txt"));
        $history = read_file(combine_path($projectDirectory, "docs/history.txt"));
        if (!is_null_or_empty($plan)) {
            $prompt = format("{0}\n\n【当前计划】:\n{1}", $prompt, $plan);
        };
        if (!is_null_or_empty($context)) {
            $prompt = format("{0}\n\n【上下文信息】:\n{1}", $prompt, $context);
        };
        if (!is_null_or_empty($history)) {
            $prompt = format("{0}\n\n【上下文信息】:\n{1}", $prompt, $history);
        };
    };

    return($prompt);
};

script(get_google_prompt_1)params()
{
    return(read_file(combine_path(base_path, "docs/google_prompt_1.txt")));
};

script(get_google_prompt_2)params()
{
    return(read_file(combine_path(base_path, "docs/google_prompt_2.txt")));
};

script(get_google_prompt_3)params()
{
    // Last part of the split google prompt: emphasize + soul go here only,
    // so sending all three parts carries them exactly once.
    return(append_emphasize_and_soul(read_file(combine_path(base_path, "docs/google_prompt_3.txt")), "google"));
};

script(get_google_prompt)params()
{
    return(append_emphasize_and_soul(read_file(combine_path(base_path, "docs/google_prompt.txt")), "gemini"));
};

script(get_openai_prompt)params()
{
    return(append_emphasize_and_soul(read_file(combine_path(base_path, "docs/openai_prompt.txt")), "openai"));
};

script(get_imate_prompt)params()
{
    return(append_emphasize_and_soul(read_file(combine_path(base_path, "docs/imate_prompt.txt")), "imate"));
};

script(get_with_prompt)params()
{
    return(append_emphasize_and_soul(read_file(combine_path(base_path, "docs/with_prompt.txt")), "with"));
};

// plan.txt size guard: when the notes grow past 100KB, nudge the LLM to
// archive the finished parts and trim the file, keeping whatever notes
// are still necessary to continue the plan. Returns true when the reminder
// was pushed, so the caller can suppress other LLM-bound pushes (one
// message per notification keeps the page reply queue from piling up).
script(remind_plan_size)params($planFile)
{
    $planSize = get_file_size($planFile);
    if ($planSize < 0 || $planSize <= 100*1024) {
        return(false);
    };
    $prompt = format("注意：plan.txt当前大小约{0}字节，已超过100KB。请对笔记进行归档后精简笔记，但保留继续计划所必需的笔记。", $planSize);
    send_command_to_inject("send_message", to_json({text: $prompt}));
    return(true);
};

// ----------------------------------------------------------------------------
// Notification dispatch (bundle 3): agent_ready (main page relay), <site>_ready
// for every single-page agent (data driven via the site table), and the
// PM/freebie notification branches. The context of every notify is the
// connection that sent it, so command pushes land on the right page.
// ----------------------------------------------------------------------------

script(handle_agent_notification)params($jsonData)
{
    native_log("[agent] handle_agent_notification: {0}", get_string_in_length($jsonData,100));

    // RSI: any notification counts as activity - the idle self-check gate
    // (idle_selfcheck_tick) measures silence from this timestamp.
    set_context_var("lastActivityAt", now());

    $notif = parse_agent_notification($jsonData);
    $type = dict_or_json_get($notif, "type");
    $data = dict_or_json_get($notif, "data");

    native_log("[agent] Notification type: {0}", $type);

    // P2: cache the js state block carried by every notification.
    $agentIdForKey = dict_or_json_get($data, "agentId");
    cache_js_state($data, $agentIdForKey);

    if ($type == "agent_ready") {
        $pageType = dict_or_json_get($data, "pageType");
        $url = dict_or_json_get($data, "url");

        native_log("[agent] Agent initialized on page type: {0}, url: {1} agentId: {2}", $pageType, $url, $agentIdForKey);

        agent_set_max_result_size(@AgentId, 80*1024);
        sync_local_agent_injection($pageType);
        // RSI: resume after an upgrade restart (stage=verify_pending). This
        // notification itself is the smoke proof - the relay round trip
        // through the freshly deployed agent build - so the resume only has
        // to push the LLM's resumePrompt. See resume_after_upgrade.
        resume_after_upgrade();
    }
    elif (string_ends_with($type, "_ready")) {
        // Single-page agent ready (hyarena_ready, venus_ready, ...): data
        // driven via the site table.
        $agentId = string_substring($type, 0, strlen($type) - strlen("_ready"));
        if (is_null(hashtable_get(@SiteIdentity, $agentId))) {
            native_log("[agent] Unknown site ready notification: {0}", $type);
            return;
        };

        $url = dict_or_json_get($data, "url");
        native_log("[agent] {0} initialized, url: {1}", $agentId, $url);

        agent_set_max_result_size($agentId, hashtable_get(@SiteMaxSize, $agentId));
        agent_enable_context_injection($agentId, hashtable_get(@SiteContextInjection, $agentId));
        $siteDir = hashtable_get(@SiteDir, $agentId);
        if ($siteDir != "") {
            agent_set_project_dir($agentId, combine_path(base_path, $siteDir));
        };
        agent_set_project_identity($agentId, hashtable_get(@SiteIdentity, $agentId));

        // Tell the page to (re)create its execution slot: the single-slot
        // adapters still key their slot creation off this push. The port
        // value is legacy-only — wsCreate builds a RelaySlot (relay, agent_bind)
        // and ignores it.
        send_command_to_inject("ws_start_" + $agentId, to_json({port: agent_port}));

        // venus carries plan/context in its page system prompt (message-level
        // context injection is off for page message size reasons): seed it
        // right after ready.
        if ($agentId == "venus") {
            send_command_to_inject("update_system_prompt", to_json({prompt: get_venus_system_prompt()}));
        };

        native_log("[agent] {0} ready", $agentId);
    }
    elif ($type == "freebie_context_count_down") {
        native_log("[agent] freebie context count down notification received");

        $agentId = dict_or_json_get($data, "agentId");
        $count = dict_or_json_get($data, "count");

        $projectDirectory = agent_get_project_dir($agentId);
        $projectIdentity = agent_get_project_identity($agentId);

        native_log("[agent] freebie_context_count_down, agent: {0}, count: {1}", $agentId, $count);

        trigger_freebie_reflection($agentId);
        save_freebie_context($count, $agentId);

        // venus: refresh the merged page system prompt after the context
        // update (context injection is off, the prompt carries the state).
        if ($agentId == "venus") {
            send_command_to_inject("update_system_prompt", to_json({prompt: get_venus_system_prompt()}));
        };

        $planFile = combine_path($projectDirectory, "docs/plan.txt");
        $time1 = get_file_last_write_time($planFile);
        $time2 = now();
        $seconds = get_diff_time_seconds($time1, $time2);
        if ($seconds > 1800) {
            $prompt = "记得使用change_plan_item_state更新状态或用append_plan_item_note/append_plan_note添加笔记";
            send_command_to_inject("send_message", to_json({text: $prompt}));
        }
        else {
            // Only when no reminder was just sent: one LLM-bound push per
            // countdown keeps the page reply queue from piling up.
            remind_plan_size($planFile);
        };
    }
    elif ($type == "freebie_save_conversation_history") {
        native_log("[agent] freebie_save_conversation_history notification received");

        $conversations = dict_or_json_get($data, "conversations");
        $agentId = dict_or_json_get($data, "agentId");
        $count = size($conversations);

            $projectDirectory = agent_get_project_dir($agentId);
        $projectIdentity = agent_get_project_identity($agentId);

        native_log("[agent] freebie_save_conversation_history, count: {0} agent id:{1}", $count, $agentId);

        $marquisHistory = $projectIdentity + "_marquis_history";
        $chiliarchHistory = $projectIdentity + "_chiliarch_history";
        $centurionHistory = $projectIdentity + "_centurion_history";
        $decurionHistory = $projectIdentity + "_decurion_history";
        $legionnaireHistory = $projectIdentity + "_legionnaire_history";
        $episodicMemory = $projectIdentity + "_episodic_memory";

        agent_set_plan($agentId, read_file(combine_path($projectDirectory, "docs/plan.txt")));
        agent_set_context($agentId, read_file(combine_path($projectDirectory, "docs/context.txt")));

        // The sqlite writes and the history file update are handed to a
        // background worker (call_metadsl_task); the counts and the induction
        // stay on the main thread because they push to the renderer.
        call_metadsl_task(0, "save_freebie_conversations_task", $agentId, $jsonData);

        $legionnaireCount = semantic_count($legionnaireHistory);
        $decurionCount = semantic_count($decurionHistory);
        $centurionCount = semantic_count($centurionHistory);
        $chiliarchCount = semantic_count($chiliarchHistory);
        $marquisCount = semantic_count($marquisHistory);

        $legionnaireBatch = ($legionnaireCount - $decurionCount * 10) / 10;
        $decurionBatch = ($decurionCount - $centurionCount * 10) / 10;
        $centurionBatch = ($centurionCount - $chiliarchCount * 10) / 10;
        $chiliarchBatch = ($chiliarchCount - $marquisCount * 10) / 10;

        $legionnaires = semantic_get_recent_as_list($legionnaireHistory, $legionnaireCount - $decurionCount * 10);
        $decurions = semantic_get_recent_as_list($decurionHistory, $decurionCount - $centurionCount * 10);
        $centurions = semantic_get_recent_as_list($centurionHistory, $centurionCount - $chiliarchCount * 10);
        $chiliarchs = semantic_get_recent_as_list($chiliarchHistory, $chiliarchCount - $marquisCount * 10);

        induction_freebie_info($chiliarchBatch, $chiliarchs, "llm_pm_marquis", $agentId);
        induction_freebie_info($centurionBatch, $centurions, "llm_pm_chiliarch", $agentId);
        induction_freebie_info($decurionBatch, $decurions, "llm_pm_centurion", $agentId);
        induction_freebie_info($legionnaireBatch, $legionnaires, "llm_pm_decurion", $agentId);

        native_log("[agent] Saved Freebie Induction, LegionnaireBatch: {0}, DecurionBatch: {1}, CenturionBatch: {2}, ChiliarchBatch: {3}", $legionnaireBatch, $decurionBatch, $centurionBatch, $chiliarchBatch);

        // Check episodic memory count and trigger pattern recognition
        $episodicCount = semantic_count($episodicMemory);
        $lastPatternEpisodicCount = agent_get_context_var($agentId, "LastFreebiePatternEpisodicCount");
        if (is_null($lastPatternEpisodicCount) || $lastPatternEpisodicCount == 0) {
            $lastPatternEpisodicCount = $episodicCount;
            agent_set_context_var($agentId, "LastFreebiePatternEpisodicCount", $episodicCount);
        };
        if ($episodicCount - $lastPatternEpisodicCount >= 30) {
            agent_set_context_var($agentId, "LastFreebiePatternEpisodicCount", $episodicCount);
            native_log("[agent] Episodic memory count {0}, last pattern trigger at {1}, triggering pattern recognition", $episodicCount, $lastPatternEpisodicCount);
            // Notify page to enable the pattern button instead of auto sending
            enable_freebie_button($agentId, "pattern");
        };
        if (agent_is_context_injection_enabled($agentId) && agent_add_cur_context_rounds($agentId) == 0) {
            // Pure-conversation injection goes through send_message (not the
            // ws result path), so MaxResultSize does not clip it there:
            // truncate here to keep the message inside the page send limit
            // (reserve 500 for the page-side fence wrapper and queue notes).
            $maxLen = agent_get_max_result_size($agentId) - 500;
            if ($maxLen > 0) {
                $prompt = format("【计划】:{0}\n\n【上下文信息】:{1}", agent_get_plan($agentId), agent_get_context($agentId));
                if (agent_is_history_injection_enabled($agentId)) {
                    $prompt = format("{0}\n\n【最近会话】:{1}", $prompt, agent_get_history($agentId));
                };
                send_command_to_inject("send_message", to_json({text: get_string_in_length($prompt, $maxLen, 1)}));
            };
        };
    }
    elif ($type == "llm_update_system_prompt") {
        native_log("[agent] LLM update system prompt notification received");

        $pageType = dict_or_json_get($data, "pageType");

        native_log("[agent] LLM update system prompt pageType: {0}", $pageType);

        update_system_prompt($pageType, true);
    }
    elif ($type == "llm_context_count_down") {
        native_log("[agent] LLM context count down notification received");

        $pageType = dict_or_json_get($data, "pageType");
        $count = dict_or_json_get($data, "count");

        native_log("[agent] llm_context_count_down pageType: {0}, count: {1}", $pageType, $count);

        trigger_reflection();
        save_context($count, $pageType);

        $planFile = combine_path(@ProjectDirectory, "docs/plan.txt");
        $time1 = get_file_last_write_time($planFile);
        $time2 = now();
        $seconds = get_diff_time_seconds($time1, $time2);
        if ($seconds > 1800) {
            $prompt = "记得使用change_plan_item_state更新状态或用append_plan_item_note/append_plan_note添加笔记（不要停自动计划!）";
            send_command_to_inject("send_message", to_json({text: $prompt}));
        }
        else {
            // Only when no reminder was just sent: one LLM-bound push per
            // countdown keeps the page reply queue from piling up.
            remind_plan_size($planFile);
        };
    }
    elif ($type == "llm_align_target") {
        native_log("[agent] LLM align target notification received");

        $pageType = dict_or_json_get($data, "pageType");
        $count = dict_or_json_get($data, "count");

        native_log("[agent] llm_align_target pageType: {0}, count: {1}", $pageType, $count);

        $planFile = combine_path(@ProjectDirectory, "docs/plan.txt");
        $time1 = get_file_last_write_time($planFile);
        $time2 = now();
        $seconds = get_diff_time_seconds($time1, $time2);
        if ($seconds > 60) {
            $planText = align_plan(@AgentId);
            if (!is_null_or_empty($planText)) {
                write_file($planFile, $planText);
                update_system_prompt($pageType, false);
            };
        };
        if (remind_plan_size($planFile)) {
            // The size reminder already pushed a message: skip reflection so
            // its reply does not queue another one behind it.
            return;
        };
    }
    elif ($type == "save_conversation_history") {
        native_log("[agent] save_conversation_history notification received");

        $conversations = dict_or_json_get($data, "conversations");
        $pageType = dict_or_json_get($data, "pageType");
        $count = size($conversations);

        agent_set_backlog(@AgentId, read_file(combine_path(@ProjectDirectory, "docs/backlog.txt")));
        agent_set_plan(@AgentId, read_file(combine_path(@ProjectDirectory, "docs/plan.txt")));
        agent_set_context(@AgentId, read_file(combine_path(@ProjectDirectory, "docs/context.txt")));

        // Same split as the freebie branch: the sqlite writes and the history
        // file update go to a background worker, while the induction and the
        // system prompt update stay on the main thread.
        call_metadsl_task(0, "save_conversations_task", $jsonData);

        $legionnaireCount = semantic_count(@LegionnaireHistory);
        $decurionCount = semantic_count(@DecurionHistory);
        $centurionCount = semantic_count(@CenturionHistory);
        $chiliarchCount = semantic_count(@ChiliarchHistory);
        $marquisCount = semantic_count(@MarquisHistory);

        $legionnaireBatch = ($legionnaireCount - $decurionCount * 10) / 10;
        $decurionBatch = ($decurionCount - $centurionCount * 10) / 10;
        $centurionBatch = ($centurionCount - $chiliarchCount * 10) / 10;
        $chiliarchBatch = ($chiliarchCount - $marquisCount * 10) / 10;

        $legionnaires = semantic_get_recent_as_list(@LegionnaireHistory, $legionnaireCount - $decurionCount * 10);
        $decurions = semantic_get_recent_as_list(@DecurionHistory, $decurionCount - $centurionCount * 10);
        $centurions = semantic_get_recent_as_list(@CenturionHistory, $centurionCount - $chiliarchCount * 10);
        $chiliarchs = semantic_get_recent_as_list(@ChiliarchHistory, $chiliarchCount - $marquisCount * 10);

        induction_info($chiliarchBatch, $chiliarchs, "llm_pm_marquis");
        induction_info($centurionBatch, $centurions, "llm_pm_chiliarch");
        induction_info($decurionBatch, $decurions, "llm_pm_centurion");
        induction_info($legionnaireBatch, $legionnaires, "llm_pm_decurion");

        native_log("[agent] Saved Induction, LegionnaireBatch: {0}, DecurionBatch: {1}, CenturionBatch: {2}, ChiliarchBatch: {3}", $legionnaireBatch, $decurionBatch, $centurionBatch, $chiliarchBatch);

        // Check episodic memory count and trigger pattern recognition
        $episodicCount = semantic_count(@EpisodicMemory);
        $lastPatternEpisodicCount = agent_get_context_var(@AgentId, "LastPatternEpisodicCount");
        if (is_null($lastPatternEpisodicCount) || $lastPatternEpisodicCount == 0) {
            $lastPatternEpisodicCount = $episodicCount;
            agent_set_context_var(@AgentId, "LastPatternEpisodicCount", $episodicCount);
        };
        if ($episodicCount - $lastPatternEpisodicCount >= 30) {
            agent_set_context_var(@AgentId, "LastPatternEpisodicCount", $episodicCount);
            native_log("[agent] Episodic memory count {0}, last pattern trigger at {1}, triggering pattern recognition", $episodicCount, $lastPatternEpisodicCount);
            backup_patterns_file(@AgentId);
            $prompt = format("最近反思记录已超过30条，请基于反思数据总结新模式。先用 list_patterns(\"{2}\") 看已有模式概览（按需 view_pattern 看详情），再用 semantic_get_recent(\"{1}_episodic_memory\",30) 拉最近反思，聚类归纳后用模式库 API（add_pattern/add_pattern_clause/modify_pattern_clause/merge_patterns/set_pattern_clauses 等）新增/修订/归并模式，编辑会自动写入 {0}/docs/patterns.txt，不要用 write_file 改该文件。模式上限{3}条、总量控制在{4}字节内，超限先归并压缩（保持简洁，无空话套话）。", agent_get_project_dir(@AgentId), agent_get_project_identity(@AgentId), @AgentId, get_patterns_max_count(), get_patterns_max_size());
            send_command_to_inject("send_message", to_json({text: $prompt}));
        };
        sync_local_agent_injection($pageType);
        if (agent_is_context_injection_enabled(@AgentId) && agent_add_cur_context_rounds(@AgentId) == 0) {
            $prompt = format("【plan】:{0}\n\n【上下文信息】:{1}", agent_get_plan(@AgentId), agent_get_context(@AgentId));
            if (agent_is_history_injection_enabled(@AgentId)) {
                $prompt = format("{0}\n\n【最近会话】:{1}", $prompt, agent_get_history(@AgentId));
            };
            send_command_to_inject("send_message", to_json({text: $prompt}));
        };

        update_system_prompt($pageType, false);
    }
    elif ($type == "agent_need_to_decide") {
        // Lightweight PM reply channel for C-class semantic keywords
        native_log("[agent] agent_need_to_decide notification received (trigger_decision)");

        // Recovery backstop: if the page's init commands were lost in the
        // restart race (relay not up within the js retry window),
        // ProjectDirSynced stays unset and every path built from
        // @ProjectDirectory below is broken (soul read fails, decisions
        // silently die). This periodic notification is the heartbeat: ask
        // the page to resync. The decision itself is only blocked when the
        // project dir is really unusable - a dir seeded from the command
        // line / persisted agent state keeps the old behavior. The 30s
        // throttle keeps a force-notification burst from flooding the page
        // with resync commands.
        $dirSynced = get_context_var("ProjectDirSynced");
        if (is_null($dirSynced) || !$dirSynced) {
            $lastResyncAt = get_context_var("LastResyncAt");
            if (is_null($lastResyncAt) || get_diff_time_seconds($lastResyncAt, now()) >= 30) {
                set_context_var("LastResyncAt", now());
                native_log("[agent] project config not synced (init lost in restart race?), requesting resync from page");
                send_command_to_inject("resync_project_config", to_json({}));
            };
            if (is_null_or_empty(@ProjectDirectory)) {
                native_log("[agent] project dir empty, decision skipped until resync completes");
                return;
            };
        };

        $lastScannedMessage = dict_or_json_get($data, "lastScannedMessage");
        $pageType = dict_or_json_get($data, "pageType");
        $count = dict_or_json_get($data, "count");
        $autoPlan = dict_or_json_get($data, "autoPlan");
        $lockAgent = dict_or_json_get($data, "lockAgent");
        $soulPath = combine_path(@ProjectDirectory, "docs/soul.md");

        agent_set_soul(@AgentId, read_file($soulPath));

        native_log("[agent] agent_need_to_decide: page:{0} lastMsg:{1}", $pageType, $lastScannedMessage);
        induction_decision($lastScannedMessage, $autoPlan, $lockAgent);
    }
    else {
        native_log("[agent] Unknown notification type: {0}", $type);
    };
};
