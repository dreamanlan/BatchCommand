using System;
using DotnetStoryScript;
using DotnetStoryScript.DslExpression;
using ScriptableFramework;
using BatchCommand;
using BatchCommand.Utils;
using AgentCore.ScriptApi;

namespace AgentCore
{
    /// <summary>
    /// Registers all Script APIs to the DSL script engine
    /// </summary>
    public static class ScriptApiRegistrar
    {
        /// <summary>
        /// Register all agent-related Script APIs
        /// </summary>
        public static void RegisterAllApis()
        {
            // File operations, file size/time, diff, json/string/collection utility
            // and regex apis are generic: they moved to BatchCommand.Api (registered
            // by BatchScriptApiRegistrar via DslHost.Prepare, see
            // BatchScriptApi/Api/{FileOperationsApi,FileSizeApi,DiffApi,OtherOperationsApi,RegexApi}.cs).

            // AgentCore worker pool convention (DslHost dsl file execution
            // pool): reserve worker 0 for the httpproxy / webserver filter
            // callbacks and worker 1 for the web server dsl pages (see
            // Core/WebCallbacks.cs); scripts calling
            // execute_dsl_file_in_worker start at this index by default.
            // Idempotent: RegisterAllApis runs per prepared thread.
            BatchCommand.Api.DslHost.MinDslFileWorkerCount = 2;

            // Code Editing Operations
            BatchCommand.BatchScript.Register("replace_in_file", "replace_in_file(path, oldString, newString[, replaceAll[, exactMatch[, encoding]]]), exactMatch=true requires exact whitespace; false (default) falls back to trimmed and normalized-whitespace matching; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<ReplaceInFileExp>());
            BatchCommand.BatchScript.Register("replaceinfile", "replaceinfile(path, oldString, newString[, replaceAll[, exactMatch[, encoding]]]), exactMatch=true requires exact whitespace; false (default) falls back to trimmed and normalized-whitespace matching; encoding supports -bom/-no-bom/-nobom suffixes", false, new ExpressionFactoryHelper<ReplaceInFileExp>());
            BatchCommand.BatchScript.Register("string_replace_in_file", "string_replace_in_file(path, oldString, newString[, replaceAll[, exactMatch[, encoding]]]), exactMatch=true requires exact whitespace; false (default) falls back to trimmed and normalized-whitespace matching; encoding supports -bom/-no-bom/-nobom suffixes", false, new ExpressionFactoryHelper<ReplaceInFileExp>());
            BatchCommand.BatchScript.Register("string_replace_file", "string_replace_file(path, oldString, newString[, replaceAll[, exactMatch[, encoding]]]), exactMatch=true requires exact whitespace; false (default) falls back to trimmed and normalized-whitespace matching; encoding supports -bom/-no-bom/-nobom suffixes", false, new ExpressionFactoryHelper<ReplaceInFileExp>());
            BatchCommand.BatchScript.Register("replace_in_file_with_count", "replace_in_file_with_count(path, oldString, newString, count[, skipCount[, exactMatch[, encoding]]]) - skip first skipCount matches, then replace next N literal occurrences in file, exactMatch=true requires exact whitespace; false (default) allows trimmed and normalized-whitespace fallback only when skipCount=0 and count=1; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<ReplaceInFileWithCountExp>());
            BatchCommand.BatchScript.Register("string_replace_in_file_with_count", "string_replace_in_file_with_count(path, oldString, newString, count[, skipCount[, exactMatch[, encoding]]]) - skip first skipCount matches, then replace next N literal occurrences in file, exactMatch=true requires exact whitespace; false (default) allows trimmed and normalized-whitespace fallback only when skipCount=0 and count=1; encoding supports -bom/-no-bom/-nobom suffixes", false, new ExpressionFactoryHelper<ReplaceInFileWithCountExp>());
            BatchCommand.BatchScript.Register("multi_replace", "multi_replace(path, editsJson[, encoding]) editsJson=[{\"old_string\":\"...\",\"new_string\":\"...\",\"replace_all\":false,\"exact_match\":false},...], string or list of hashtables, exact_match=true requires exact whitespace; false (default) falls back to trimmed and normalized-whitespace matching; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<MultiReplaceExp>());
            BatchCommand.BatchScript.Register("replace_range", "replace_range(path, startLine, endLine, newContent[, encoding]) - encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<ReplaceRangeExp>());
            BatchCommand.BatchScript.Register("insert_after_text", "insert_after_text(path, searchLiteralText, content[, allOccurrences[, exactMatch[, encoding]]]), exactMatch=true requires exact whitespace; false (default) falls back to trimmed and normalized-whitespace matching; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<InsertAfterTextExp>());
            BatchCommand.BatchScript.Register("insert_before_text", "insert_before_text(path, searchLiteralText, content[, allOccurrences[, exactMatch[, encoding]]]), exactMatch=true requires exact whitespace; false (default) falls back to trimmed and normalized-whitespace matching; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<InsertBeforeTextExp>());
            BatchCommand.BatchScript.Register("insert_after", "insert_after(path, line, insert_content[, encoding]) - insert content after specified line number; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<InsertAfterLineExp>());
            BatchCommand.BatchScript.Register("insert_before", "insert_before(path, line, insert_content[, encoding]) - insert content before specified line number; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<InsertBeforeLineExp>());
            BatchCommand.BatchScript.Register("insert_after_line", "insert_after_line(path, line, insert_content[, encoding]) - insert content after specified line number; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<InsertAfterLineExp>());
            BatchCommand.BatchScript.Register("insert_before_line", "insert_before_line(path, line, insert_content[, encoding]) - insert content before specified line number; encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<InsertBeforeLineExp>());
            BatchCommand.BatchScript.Register("delete_lines", "delete_lines(path, startLine, endLine[, encoding]) - encoding supports -bom/-no-bom/-nobom suffixes", new ExpressionFactoryHelper<DeleteLinesExp>());
            BatchCommand.BatchScript.Register("search_lines", "search_lines(path, regex_pattern, [ignoreCase[, encoding]]) return List<int>, use 'to_string' to convert to a string. auto fallback to substring if regex invalid", new ExpressionFactoryHelper<SearchLinesInFileExp>());
            BatchCommand.BatchScript.Register("search_lines_in_file", "search_lines_in_file(path, regex_pattern, [ignoreCase[, encoding]]) return List<int>, use 'to_string' to convert to a string. auto fallback to substring if regex invalid", false, new ExpressionFactoryHelper<SearchLinesInFileExp>());
            BatchCommand.BatchScript.Register("read_lines", "read_lines(path, startLine, endLine[, encoding]) return List<string>, use 'to_string' to convert to a string", new ExpressionFactoryHelper<ReadLinesExp>());
            BatchCommand.BatchScript.Register("read_file_lines", "read_file_lines(path, startLine, endLine[, encoding]) return List<string>, use 'to_string' to convert to a string", false, new ExpressionFactoryHelper<ReadLinesExp>());
            BatchCommand.BatchScript.Register("readlines", "readlines(path, startLine, endLine[, encoding]) return List<string>, use 'to_string' to convert to a string", false, new ExpressionFactoryHelper<ReadLinesExp>());

            BatchCommand.BatchScript.Register("get_line_count", "get_line_count(path[, encoding])", new ExpressionFactoryHelper<GetLineCountExp>());
            BatchCommand.BatchScript.Register("get_file_line_count", "get_file_line_count(path[, encoding])", false, new ExpressionFactoryHelper<GetLineCountExp>());
            BatchCommand.BatchScript.Register("line_count", "line_count(path[, encoding])", new ExpressionFactoryHelper<GetLineCountExp>());
            BatchCommand.BatchScript.Register("file_line_count", "file_line_count(path[, encoding])", false, new ExpressionFactoryHelper<GetLineCountExp>());
            BatchCommand.BatchScript.Register("count_lines", "count_lines(path[, encoding])", false, new ExpressionFactoryHelper<GetLineCountExp>());
            BatchCommand.BatchScript.Register("search_in_file", "search_in_file(path, regex_pattern[, context_lines_after, context_lines_before, encoding])", new ExpressionFactoryHelper<SearchInFileExp>());
            BatchCommand.BatchScript.Register("grep_file", "grep_file(path, regex_pattern[, context_lines_after, context_lines_before, encoding])", new ExpressionFactoryHelper<SearchInFileExp>());
            BatchCommand.BatchScript.Register("grepfile", "grepfile(path, regex_pattern[, context_lines_after, context_lines_before, encoding])", false, new ExpressionFactoryHelper<SearchInFileExp>());
            BatchCommand.BatchScript.Register("search_in_file_as_list", "search_in_file_as_list(path, regex_pattern[, context_lines_after, context_lines_before, encoding]) return List of MatchBlock(FilePath/StartLine/EndLine/MatchedCount/Text fields, supports LINQ such as .where($$.MatchedCount > 1)), use 'to_string' to convert to a string", new ExpressionFactoryHelper<SearchInFileAsListExp>());
            BatchCommand.BatchScript.Register("grep_file_as_list", "grep_file_as_list(path, regex_pattern[, context_lines_after, context_lines_before, encoding]) return List of MatchBlock(FilePath/StartLine/EndLine/MatchedCount/Text fields, supports LINQ such as .where($$.MatchedCount > 1)), use 'to_string' to convert to a string", new ExpressionFactoryHelper<SearchInFileAsListExp>());
            BatchCommand.BatchScript.Register("grepfileaslist", "grepfileaslist(path, regex_pattern[, context_lines_after, context_lines_before, encoding]) return List of MatchBlock(FilePath/StartLine/EndLine/MatchedCount/Text fields, supports LINQ such as .where($$.MatchedCount > 1)), use 'to_string' to convert to a string", false, new ExpressionFactoryHelper<SearchInFileAsListExp>());
            BatchCommand.BatchScript.Register("search_in_files", "search_in_files(path, regex_pattern[, context_lines_after, context_lines_before, filter_list_or_str_1, ...])", new ExpressionFactoryHelper<SearchInFilesExp>());
            BatchCommand.BatchScript.Register("grep_files", "grep_files(path, regex_pattern[, context_lines_after, context_lines_before, filter_list_or_str_1, ...])", new ExpressionFactoryHelper<SearchInFilesExp>());
            BatchCommand.BatchScript.Register("grepfiles", "grepfiles(path, regex_pattern[, context_lines_after, context_lines_before, filter_list_or_str_1, ...])", false, new ExpressionFactoryHelper<SearchInFilesExp>());
            BatchCommand.BatchScript.Register("search_in_files_as_list", "search_in_files_as_list(path, regex_pattern[, context_lines_after, context_lines_before, filter_list_or_str_1, ...]) return List of MatchBlock(FilePath/StartLine/EndLine/MatchedCount/Text fields, flattened across files, supports LINQ such as .where($$.FilePath.EndsWith(\"cs\"))), use 'to_string' to convert to a string", new ExpressionFactoryHelper<SearchInFilesAsListExp>());
            BatchCommand.BatchScript.Register("grep_dir", "grep_dir(path, regex_pattern[, context_lines_after, context_lines_before, filter_list_or_str_1, ...])", false, new ExpressionFactoryHelper<SearchInFilesExp>());
            BatchCommand.BatchScript.Register("grep_files_as_list", "grep_files_as_list(path, regex_pattern[, context_lines_after, context_lines_before, filter_list_or_str_1, ...]) return List of MatchBlock(FilePath/StartLine/EndLine/MatchedCount/Text fields, flattened across files, supports LINQ such as .where($$.FilePath.EndsWith(\"cs\"))), use 'to_string' to convert to a string", new ExpressionFactoryHelper<SearchInFilesAsListExp>());
            BatchCommand.BatchScript.Register("grepfilesaslist", "grepfilesaslist(path, regex_pattern[, context_lines_after, context_lines_before, filter_list_or_str_1, ...]) return List of MatchBlock(FilePath/StartLine/EndLine/MatchedCount/Text fields, flattened across files, supports LINQ such as .where($$.FilePath.EndsWith(\"cs\"))), use 'to_string' to convert to a string", false, new ExpressionFactoryHelper<SearchInFilesAsListExp>());
            BatchCommand.BatchScript.Register("search_in_files_with_encoding", "search_in_files_with_encoding(path, regex_pattern, encoding[, context_lines_after, context_lines_before, filter_list_or_str_1, ...])", new ExpressionFactoryHelper<SearchInFilesWithEncodingExp>());
            BatchCommand.BatchScript.Register("search_in_files_as_list_with_encoding", "search_in_files_as_list_with_encoding(path, regex_pattern, encoding[, context_lines_after, context_lines_before, filter_list_or_str_1, ...]) return List of MatchBlock(FilePath/StartLine/EndLine/MatchedCount/Text fields, flattened across files, supports LINQ such as .where($$.FilePath.EndsWith(\"cs\"))), use 'to_string' to convert to a string", new ExpressionFactoryHelper<SearchInFilesAsListWithEncodingExp>());
            BatchCommand.BatchScript.Register("count_file_indentations", "count_file_indentations(path[, startLine, endLine, encoding]) - display lines with line number, indent info, and content", new ExpressionFactoryHelper<CountFileIndentationsExp>());
            BatchCommand.BatchScript.Register("count_indentations", "count_indentations(path[, startLine, endLine, encoding]) - display lines with line number, indent info, and content", false, new ExpressionFactoryHelper<CountFileIndentationsExp>());
            BatchCommand.BatchScript.Register("countindentations", "countindentations(path[, startLine, endLine, encoding]) - display lines with line number, indent info, and content", false, new ExpressionFactoryHelper<CountFileIndentationsExp>());
            BatchCommand.BatchScript.Register("count_file_indentation", "count_file_indentation(path[, startLine, endLine, encoding])", false, new ExpressionFactoryHelper<CountFileIndentationsExp>());
            BatchCommand.BatchScript.Register("count_indentation", "count_indentation(path[, startLine, endLine, encoding])", false, new ExpressionFactoryHelper<CountFileIndentationsExp>());
            BatchCommand.BatchScript.Register("countindentation", "countindentation(path[, startLine, endLine, encoding])", false, new ExpressionFactoryHelper<CountFileIndentationsExp>());

            // Clipboard apis (TextCopy) are generic: they moved to BatchCommand.Api
            // (see BatchScriptApi/Api/OtherOperationsApi.cs).

            // Logging Operations
            BatchCommand.BatchScript.Register("log_info", "log_info(fmt, ...)", new ExpressionFactoryHelper<LogInfoExp>());
            BatchCommand.BatchScript.Register("log_error", "log_error(fmt, ...)", new ExpressionFactoryHelper<LogErrorExp>());
            BatchCommand.BatchScript.Register("log_warning", "log_warning(fmt, ...)", new ExpressionFactoryHelper<LogWarningExp>());

            // HTTP Operations: http_* / download_file moved to BatchScriptApi (Api/HttpApi.cs).

            // Process Operations

            // Global context var apis (set/get/remove/clear_context_var) moved to
            // BatchCommand.Api (Api/DslContextApi.cs, global store on DslHost).

            // DSL Context Management Operations (per agent instance, keyed by port)
            BatchCommand.BatchScript.Register("agent_set_context_var", "agent_set_context_var(port, key, value)", new ExpressionFactoryHelper<AgentSetContextVarExp>());
            BatchCommand.BatchScript.Register("agent_get_context_var", "agent_get_context_var(port, key)", new ExpressionFactoryHelper<AgentGetContextVarExp>());
            BatchCommand.BatchScript.Register("agent_remove_context_var", "agent_remove_context_var(port, key)", new ExpressionFactoryHelper<AgentRemoveContextVarExp>());
            BatchCommand.BatchScript.Register("agent_clear_context_vars", "agent_clear_context_vars(port)", new ExpressionFactoryHelper<AgentClearContextVarsExp>());

            // Browser Interaction Operations
            BatchCommand.BatchScript.Register("build_query_selector", "build_query_selector(selector)", new ExpressionFactoryHelper<BuildQuerySelectorExp>());
            BatchCommand.BatchScript.Register("build_click_element", "build_click_element(selector)", new ExpressionFactoryHelper<BuildClickElementExp>());
            BatchCommand.BatchScript.Register("build_set_value", "build_set_value(selector, value)", new ExpressionFactoryHelper<BuildSetValueExp>());
            BatchCommand.BatchScript.Register("build_get_value", "build_get_value(selector)", new ExpressionFactoryHelper<BuildGetValueExp>());
            BatchCommand.BatchScript.Register("build_get_text", "build_get_text(selector)", new ExpressionFactoryHelper<BuildGetTextExp>());
            BatchCommand.BatchScript.Register("build_set_innerhtml", "build_set_innerhtml(selector, html)", new ExpressionFactoryHelper<BuildSetInnerHTMLExp>());
            BatchCommand.BatchScript.Register("build_wait_for_element", "build_wait_for_element(selector[, timeout_def_5000ms])", new ExpressionFactoryHelper<BuildWaitForElementExp>());
            BatchCommand.BatchScript.Register("build_scroll_to_element", "build_scroll_to_element(selector)", new ExpressionFactoryHelper<BuildScrollToElementExp>());
            BatchCommand.BatchScript.Register("build_is_visible", "build_is_visible(selector)", new ExpressionFactoryHelper<BuildIsVisibleExp>());
            BatchCommand.BatchScript.Register("build_add_class", "build_add_class(selector, className)", new ExpressionFactoryHelper<BuildAddClassExp>());
            BatchCommand.BatchScript.Register("build_remove_class", "build_remove_class(selector, className)", new ExpressionFactoryHelper<BuildRemoveClassExp>());
            BatchCommand.BatchScript.Register("build_set_style", "build_set_style(selector, property, value)", new ExpressionFactoryHelper<BuildSetStyleExp>());
            BatchCommand.BatchScript.Register("build_inject_css", "build_inject_css(css)", new ExpressionFactoryHelper<BuildInjectCSSExp>());
            BatchCommand.BatchScript.Register("build_navigate_to", "build_navigate_to(url)", new ExpressionFactoryHelper<BuildNavigateToExp>());
            BatchCommand.BatchScript.Register("send_js_code", "send_js_code(jscode)", new ExpressionFactoryHelper<SendJsCodeExp>());
            BatchCommand.BatchScript.Register("send_js_call", "send_js_call(jsfunc, arg1, arg2, ...)", new ExpressionFactoryHelper<SendJsCallExp>());

            // Agent Command Operations
            BatchCommand.BatchScript.Register("parse_agent_command", "parse_agent_command(jsonData)", new ExpressionFactoryHelper<ParseAgentCommandExp>());
            BatchCommand.BatchScript.Register("parse_agent_notification", "parse_agent_notification(jsonData)", new ExpressionFactoryHelper<ParseAgentNotificationExp>());
            BatchCommand.BatchScript.Register("send_command_to_inject", "send_command_to_inject(command, paramsJson)", new ExpressionFactoryHelper<SendCommandToInjectExp>());
            BatchCommand.BatchScript.Register("send_ai_images", "send_ai_images(text, source[, source2, ...]) - create and dispatch an image task for the exact originating page; returns task status JSON, not an upload acknowledgement; never retry automatically on unknown delivery", new ExpressionFactoryHelper<SendAiImagesExp>());
            BatchCommand.BatchScript.Register("configure_ai_image_upload", "configure_ai_image_upload(configJson) - set an in-memory configuration snapshot for the originating agent; does not upload or send", new ExpressionFactoryHelper<ConfigureAiImageUploadExp>());
            BatchCommand.BatchScript.Register("configure_ai_image_upload_file", "configure_ai_image_upload_file(absolutePath) - load a JSON configuration snapshot for the originating agent; does not upload or send", new ExpressionFactoryHelper<ConfigureAiImageUploadFileExp>());
            BatchCommand.BatchScript.Register("get_ai_image_upload_status", "get_ai_image_upload_status(taskId) - query a retained task for the exact originating page; does not upload or retry", new ExpressionFactoryHelper<GetAiImageUploadStatusExp>());
            BatchCommand.BatchScript.Register("report_ai_image_upload_state", "report_ai_image_upload_state(taskId, status, error) - report a page task state for the exact originating page; does not dispatch or retry", new ExpressionFactoryHelper<ReportAiImageUploadStateExp>());
            BatchCommand.BatchScript.Register("handle_ai_image_upload_report", "handle_ai_image_upload_report(messageId, taskId, status, error) - process a page state report and reply without broadcast fallback; return indicates response dispatch only", new ExpressionFactoryHelper<HandleAiImageUploadReportExp>());
            BatchCommand.BatchScript.Register("handle_ai_image_upload_claim", "handle_ai_image_upload_claim(messageId, taskId) - claim execution once for the exact originating page and reply without broadcast fallback; does not upload or retry", new ExpressionFactoryHelper<HandleAiImageUploadClaimExp>());
            BatchCommand.BatchScript.Register("handle_ai_image_upload_start", "handle_ai_image_upload_start(messageId, taskId) - start claimed CDP execution once for the exact originating page; response success indicates start acceptance, not upload success", new ExpressionFactoryHelper<HandleAiImageUploadStartExp>());
            BatchCommand.BatchScript.Register("handle_ai_image_upload_status", "handle_ai_image_upload_status(messageId, taskId) - query a task for the exact originating page and reply without broadcast fallback; does not upload or retry", new ExpressionFactoryHelper<HandleAiImageUploadStatusExp>());
            BatchCommand.BatchScript.Register("build_agent_response", "build_agent_response(messageId, success, data, error)", new ExpressionFactoryHelper<BuildAgentResponseExp>());
            BatchCommand.BatchScript.Register("send_response_to_inject", "send_response_to_inject(responseJson)", new ExpressionFactoryHelper<SendResponseToInjectExp>());
            BatchCommand.BatchScript.Register("start_auto_plan", "start_auto_plan() - start the auto plan loop (planning reminders) on the main page", new ExpressionFactoryHelper<StartAutoPlanExp>());
            BatchCommand.BatchScript.Register("stop_auto_plan", "stop_auto_plan() - stop the auto plan loop (planning reminders) on the main page", new ExpressionFactoryHelper<StopAutoPlanExp>());
            BatchCommand.BatchScript.Register("chat_to_agent", "chat_to_agent(target, content) - send an agent-to-agent chat message through the relay; returns true when the command was dispatched, delivery is asynchronous", new ExpressionFactoryHelper<ChatToAgentExp>());
            BatchCommand.BatchScript.Register("async_list_groups", "async_list_groups() - ask the meeting room page for the group list through the relay; returns true when the command was dispatched, the result arrives asynchronously", new ExpressionFactoryHelper<AsyncListGroupsExp>());
            BatchCommand.BatchScript.Register("async_list_group_members", "async_list_group_members(group) - ask the meeting room page for the members of a group through the relay; returns true when the command was dispatched, the result arrives asynchronously", new ExpressionFactoryHelper<AsyncListGroupMembersExp>());


            BatchCommand.BatchScript.Register("hot_reload", "hot_reload()", new ExpressionFactoryHelper<HotReloadExp>());
            BatchCommand.BatchScript.Register("reopen_browser", "reopen_browser() - reopen the browser: close all pages, then reopen them. (no dll update)", new ExpressionFactoryHelper<ReopenBrowserExp>());

            BatchCommand.BatchScript.Register("call_skill", "call_skill(skill_name, arg1, arg2, ...)", new ExpressionFactoryHelper<CallSkillExp>());
            BatchCommand.BatchScript.Register("refresh_skills", "refresh_skills()", new ExpressionFactoryHelper<RefreshSkillsExp>());
            BatchCommand.BatchScript.Register("refresh_embedding", "refresh_embedding()", new ExpressionFactoryHelper<RefreshEmbeddingExp>());
            BatchCommand.BatchScript.Register("refresh_reranker", "refresh_reranker()", new ExpressionFactoryHelper<RefreshRerankExp>());

            // Skill Environment Operations
            BatchCommand.BatchScript.Register("set_skill_env", "set_skill_env(key, value) - set skill environment variable", new ExpressionFactoryHelper<SetSkillEnvExp>());
            BatchCommand.BatchScript.Register("get_skill_env", "get_skill_env(key[, defval]) - get skill environment variable", new ExpressionFactoryHelper<GetSkillEnvExp>());
            BatchCommand.BatchScript.Register("delete_skill_env", "delete_skill_env(key) - delete skill environment variable", new ExpressionFactoryHelper<DeleteSkillEnvExp>());
            BatchCommand.BatchScript.Register("clear_skill_envs", "clear_skill_envs([regexPattern]) - clear skill environment variables", new ExpressionFactoryHelper<ClearSkillEnvsExp>());

            BatchCommand.BatchScript.Register("hotreload", "hotreload()", false, new ExpressionFactoryHelper<HotReloadExp>());
            BatchCommand.BatchScript.Register("callskill", "callskill(skill_name, arg1, arg2, ...)", false, new ExpressionFactoryHelper<CallSkillExp>());
            BatchCommand.BatchScript.Register("refreshskills", "refreshskills()", false, new ExpressionFactoryHelper<RefreshSkillsExp>());
            BatchCommand.BatchScript.Register("refreshembedding", "refreshembedding()", false, new ExpressionFactoryHelper<RefreshEmbeddingExp>());
            BatchCommand.BatchScript.Register("refreshreranker", "refreshreranker()", false, new ExpressionFactoryHelper<RefreshRerankExp>());

            // Unified Multi-Language Code Analysis Operations
            UnifiedCodeAnalysisScriptApi.RegisterApis();

            // WebSocket API
            WebSocketApi.RegisterApis();

            // HTTP Proxy API (local CORS reverse proxy)
            HttpProxyApi.RegisterApis();

            // Static Web Server API (per-port document root, header rules, dsl pages)
            WebServerApi.RegisterApis();

            // Web result object APIs (httpproxy / webserver filter callbacks,
            // web server dsl pages)
            WebApi.RegisterApis();

            // Admin process launch (elevated, UAC): moved to BatchScriptApi
            // (launch_process_with_admin in ProcessApi.cs), registered for
            // every host there.

            // TreeSitter API Explorer
            TreeSitterExplorerApi.RegisterApis();

            BatchCommand.Api.FrameworkApiAlias.RegisterApis();

            // Semantic Index API
            SemanticApi.RegisterApis();

            // Segment / Tokenize API
            SegmentApi.RegisterApis();

            // LLM Client API (OpenAI / Claude / Knot / Ollama)
            LlmApi.RegisterApis();

            // MCP Client API
            McpApi.RegisterApis();

            // HTTP Auth Server API (OAuth loopback redirect capture)
            HttpAuthServerApi.RegisterApis();

            // Playwright Browser Automation API
            PlaywrightApi.RegisterApis();

            // Desktop Automation API (computer use: mouse, keyboard, windows, screenshot)
            DesktopApi.RegisterApis();

            // Agent State API
            AgentStateApi.RegisterApis();

            // PlanTrack API
            PlanTrackApi.RegisterApis();

            // BacklogTrack API
            BacklogTrackApi.RegisterApis();

            // PatternTrack API
            PatternTrackApi.RegisterApis();

            // MeetingTrack API (agenda / action items / minutes per meeting room)
            MeetingTrackApi.RegisterApis();

            // Meeting schedule API (recurring meeting times, PM reminders)
            ScheduleTrackApi.RegisterApis();

            // Web Search API (Brave + SearXNG)
            WebSearchApi.RegisterApis();

            // Cross-Platform File Search API
            FindFileApi.RegisterApis();

            // Everything Search API (Windows advanced features)
            EverythingApi.RegisterApis();
        }
    }
}

