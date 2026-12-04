using System.Collections.Generic;
using DotnetStoryScript;
using DotnetStoryScript.DslExpression;
using ScriptableFramework;

namespace AgentCore.ScriptApi
{
    sealed class SendAiImagesExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count < 2) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine(
                    "Expected: send_ai_images(text, source[, source2, ...])");
                return BoxedValue.From("");
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From("");
            }
            var context = Core.MetaDslExecutor.CurrentContext;
            if (calculator.TryGetVariable("@AiImageUploadConfigFile", out var configFile) &&
                !Core.ImageUploadConfiguration.SetFile(context, configFile.AsString, true)) {
                return BoxedValue.From("");
            }
            var sources = new string[operands.Count - 1];
            for (int i = 1; i < operands.Count; ++i) {
                sources[i - 1] = operands[i].AsString;
            }
            return BoxedValue.From(Core.ImageUploadTaskManager.CreateAndDispatch(
                context, operands[0].AsString, sources));
        }
    }

    sealed class HandleAiImageUploadStartExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 2) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine(
                    "Expected: handle_ai_image_upload_start(messageId, taskId)");
                return BoxedValue.From(false);
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From(false);
            }
            var context = Core.MetaDslExecutor.CurrentContext;
            bool success = Core.ImageUploadTaskManager.TryStartForOrigin(
                context, operands[1].AsString, out var task);
            string data = task != null ? task.GetStatusJson() : "";
            return BoxedValue.From(Core.AgentPush.SendResponseToPageContext(
                context, operands[0].GetLong(), success, data,
                success ? "" : "Image upload execution start rejected; query status before any further action."));
        }
    }

    sealed class HandleAiImageUploadStatusExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 2) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine(
                    "Expected: handle_ai_image_upload_status(messageId, taskId)");
                return BoxedValue.From(false);
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From(false);
            }
            var context = Core.MetaDslExecutor.CurrentContext;
            string data = Core.ImageUploadTaskManager.GetStatus(
                context, operands[1].AsString);
            bool success = !string.IsNullOrEmpty(data);
            return BoxedValue.From(Core.AgentPush.SendResponseToPageContext(
                context, operands[0].GetLong(), success, data,
                success ? "" : "Image upload status query rejected."));
        }
    }

    sealed class HandleAiImageUploadClaimExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 2) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine(
                    "Expected: handle_ai_image_upload_claim(messageId, taskId)");
                return BoxedValue.From(false);
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From(false);
            }
            var context = Core.MetaDslExecutor.CurrentContext;
            bool success = Core.ImageUploadTaskManager.TryClaimForOrigin(
                context, operands[1].AsString, out var task);
            string data = success ? task!.GetStatusJson() : "";
            return BoxedValue.From(Core.AgentPush.SendResponseToPageContext(
                context, operands[0].GetLong(), success, data,
                success ? "" : "Image upload execution claim rejected; do not retry automatically."));
        }
    }

    sealed class HandleAiImageUploadReportExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 4) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("Expected: handle_ai_image_upload_report(messageId, taskId, status, error)");
                return BoxedValue.From(false);
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From(false);
            }
            var context = Core.MetaDslExecutor.CurrentContext;
            string data = Core.ImageUploadTaskManager.ReportPageState(
                context, operands[1].AsString, operands[2].AsString,
                operands[3].AsString);
            bool success = !string.IsNullOrEmpty(data);
            return BoxedValue.From(Core.AgentPush.SendResponseToPageContext(
                context, operands[0].GetLong(), success, data,
                success ? "" : "Image upload state report rejected."));
        }
    }

    sealed class ReportAiImageUploadStateExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 3) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("Expected: report_ai_image_upload_state(taskId, status, error)");
                return BoxedValue.From("");
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From("");
            }
            return BoxedValue.From(Core.ImageUploadTaskManager.ReportPageState(
                Core.MetaDslExecutor.CurrentContext, operands[0].AsString,
                operands[1].AsString, operands[2].AsString));
        }
    }

    sealed class GetAiImageUploadStatusExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 1) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("Expected: get_ai_image_upload_status(taskId)");
                return BoxedValue.From("");
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From("");
            }
            return BoxedValue.From(Core.ImageUploadTaskManager.GetStatus(
                Core.MetaDslExecutor.CurrentContext, operands[0].AsString));
        }
    }

    sealed class ConfigureAiImageUploadFileExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 1) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("Expected: configure_ai_image_upload_file(absolutePath)");
                return BoxedValue.From(false);
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From(false);
            }
            return BoxedValue.From(Core.ImageUploadConfiguration.SetFile(
                Core.MetaDslExecutor.CurrentContext, operands[0].AsString));
        }
    }

    sealed class ConfigureAiImageUploadExp : SimpleExpressionBase
    {
        protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
        {
            if (operands.Count != 1) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("Expected: configure_ai_image_upload(configJson)");
                return BoxedValue.From(false);
            }
            if (!Core.AgentCore.IsInitialized) {
                Core.MetaDslExecutor.AppendApiErrorInfoLine("AgentCore not initialized");
                return BoxedValue.From(false);
            }

            return BoxedValue.From(Core.ImageUploadConfiguration.Set(
                Core.MetaDslExecutor.CurrentContext, operands[0].AsString));
        }
    }
}
