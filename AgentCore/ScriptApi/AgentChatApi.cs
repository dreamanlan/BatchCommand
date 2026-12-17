using System;
using System.Collections.Generic;
using System.Text.Json;
using DotnetStoryScript;
using DotnetStoryScript.DslExpression;
using ScriptableFramework;

namespace AgentCore.ScriptApi
{
    // Send an agent-to-agent chat message through the relay connection.
    // The page side forwards it as type=agent_message to the target name.
    // Returns true when the command was dispatched to the originating page; delivery is
    // confirmed asynchronously by the relay (agent_message_result).
    sealed class ChatToAgentExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 2) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("Expected: chat_to_agent(target, content)");
                return BoxedValue.From(false);
            }

            try {
                if (!Core.AgentCore.IsInitialized) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                    return BoxedValue.From(false);
                }

                string target = operands[0].AsString;
                string content = operands[1].AsString;
                if (string.IsNullOrWhiteSpace(target)) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("chat_to_agent: target is required");
                    return BoxedValue.From(false);
                }

                var parameters = new Dictionary<string, object> {
                    ["target"] = target,
                    ["content"] = content ?? string.Empty,
                };
                string paramsJson = JsonSerializer.Serialize(parameters);
                bool dispatched = Core.AgentPush.SendCommandToPageContext(
                    AgentCore.Core.MetaDslExecutor.CurrentContext,
                    "chat_to_agent",
                    paramsJson);

                return BoxedValue.From(dispatched);
            }
            catch (Exception ex) {
                if (Core.AgentCore.IsInitialized) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"chat_to_agent error: {ex.Message}");
                }
                return BoxedValue.From(false);
            }
        }
    }

    // Ask the meeting room page for the list of groups. The page answers
    // asynchronously with an agent_message; this call only dispatches.
    sealed class AsyncListGroupsExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 0) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("Expected: async_list_groups()");
                return BoxedValue.From(false);
            }

            try {
                if (!Core.AgentCore.IsInitialized) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                    return BoxedValue.From(false);
                }

                string paramsJson = "{}";
                bool dispatched = Core.AgentPush.SendCommandToPageContext(
                    AgentCore.Core.MetaDslExecutor.CurrentContext,
                    "async_list_groups",
                    paramsJson);

                return BoxedValue.From(dispatched);
            }
            catch (Exception ex) {
                if (Core.AgentCore.IsInitialized) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"async_list_groups error: {ex.Message}");
                }
                return BoxedValue.From(false);
            }
        }
    }

    // Ask the meeting room page for the members of a group. The page answers
    // asynchronously with an agent_message; this call only dispatches.
    sealed class AsyncListGroupMembersExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 1) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("Expected: async_list_group_members(group)");
                return BoxedValue.From(false);
            }

            try {
                if (!Core.AgentCore.IsInitialized) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                    return BoxedValue.From(false);
                }

                string group = operands[0].AsString;
                if (string.IsNullOrWhiteSpace(group)) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine("async_list_group_members: group is required");
                    return BoxedValue.From(false);
                }

                var parameters = new Dictionary<string, object> {
                    ["group"] = group,
                };
                string paramsJson = JsonSerializer.Serialize(parameters);
                bool dispatched = Core.AgentPush.SendCommandToPageContext(
                    AgentCore.Core.MetaDslExecutor.CurrentContext,
                    "async_list_group_members",
                    paramsJson);

                return BoxedValue.From(dispatched);
            }
            catch (Exception ex) {
                if (Core.AgentCore.IsInitialized) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine($"async_list_group_members error: {ex.Message}");
                }
                return BoxedValue.From(false);
            }
        }
    }
}
