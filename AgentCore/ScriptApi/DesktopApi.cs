using System;
using System.Collections.Generic;
using System.Threading;
using AgentCore.Core;
using DotnetStoryScript;
using DotnetStoryScript.DslExpression;
using ScriptableFramework;

namespace AgentCore.ScriptApi
{
    static class DesktopApiUtil
    {
        // Returns true on success; otherwise records the error and returns false.
        public static BoxedValue Bool(string? error, string api)
        {
            if (error == null)
                return BoxedValue.From(true);
            AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + error);
            return BoxedValue.From(false);
        }

        public static bool CheckCount(IList<BoxedValue> operands, int min, string api, string usage)
        {
            if (operands.Count < min) {
                AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " requires " + usage);
                return false;
            }
            return true;
        }

        public static int GetInt(IList<BoxedValue> operands, int index)
        {
            return (int)operands[index].GetInt();
        }

        public static string GetString(IList<BoxedValue> operands, int index, string defaultValue)
        {
            if (index >= operands.Count)
                return defaultValue;
            return operands[index].AsString ?? defaultValue;
        }
    }

    /// <summary>
    /// Desktop input APIs (computer use). All coordinates are physical pixels of the virtual
    /// desktop: the primary monitor top-left is the origin, other monitors may be negative.
    /// Errors go to the api error info channel, never into the return value.
    /// </summary>
    public static class DesktopApi
    {
        public static void RegisterApis()
        {
            BatchCommand.BatchScript.Register("desktop_mouse_move",
                "desktop_mouse_move(x, y) - move the mouse pointer to the virtual desktop coordinate (x, y). Returns true/false; errors go to the api error info.",
                new ExpressionFactoryHelper<DesktopMouseMoveExp>());
            BatchCommand.BatchScript.Register("desktop_click",
                "desktop_click(x, y[, button, click_count]) - click at the virtual desktop coordinate (x, y). button: 'left' (default), 'right' or 'middle'; click_count defaults to 1 (2 = double click). Returns true/false; errors go to the api error info.",
                new ExpressionFactoryHelper<DesktopClickExp>());
            BatchCommand.BatchScript.Register("desktop_drag",
                "desktop_drag(x1, y1, x2, y2[, button, duration_ms]) - press the mouse button at (x1, y1), move to (x2, y2) and release. button defaults to 'left'; duration_ms defaults to 500. Returns true/false; errors go to the api error info.",
                new ExpressionFactoryHelper<DesktopDragExp>());
            BatchCommand.BatchScript.Register("desktop_scroll",
                "desktop_scroll(x, y, amount[, direction]) - move the mouse to (x, y) and scroll amount wheel notches; positive scrolls up (or left), negative scrolls down (or right). direction: 'vertical' (default) or 'horizontal'. Returns true/false; errors go to the api error info.",
                new ExpressionFactoryHelper<DesktopScrollExp>());
            BatchCommand.BatchScript.Register("desktop_press_key",
                "desktop_press_key(key) - press and release a key, e.g. 'enter', 'escape', 'tab', 'a', 'f5', or a combination like 'ctrl+c', 'alt+tab', 'ctrl+shift+s'. Modifiers: ctrl, shift, alt, win (cmd). Returns true/false; errors go to the api error info.",
                new ExpressionFactoryHelper<DesktopPressKeyExp>());
            BatchCommand.BatchScript.Register("desktop_type_text",
                "desktop_type_text(text) - type a Unicode text string into the focused control. Returns true/false; errors go to the api error info.",
                new ExpressionFactoryHelper<DesktopTypeTextExp>());
            BatchCommand.BatchScript.Register("desktop_screenshot",
                "desktop_screenshot(path) - capture the primary monitor and save it as a PNG file at path (physical pixels). Returns true/false; errors go to the api error info. Windows uses Windows.Graphics.Capture (a locked screen gives a black picture without an error); macOS needs macOS 14 or later and the Screen Recording permission.",
                new ExpressionFactoryHelper<DesktopScreenshotExp>());
            BatchCommand.BatchScript.Register("desktop_list_windows",
                "desktop_list_windows([max_count]) - list up to max_count (default 100) top-level windows, one per line: 'type | pid=N | rect=x,y,w,h | name'. Returns the text or an empty string; errors go to the api error info. Windows only.",
                new ExpressionFactoryHelper<DesktopListWindowsExp>());
            BatchCommand.BatchScript.Register("desktop_find_window",
                "desktop_find_window(name) - find the first top-level window whose title contains name (case-insensitive) and return 'runtimeId | name | type | pid=N | rect=x,y,w,h', or an empty string when there is none. Pass runtimeId to desktop_get_window_rect and desktop_activate_window. Windows only.",
                new ExpressionFactoryHelper<DesktopFindWindowExp>());
            BatchCommand.BatchScript.Register("desktop_get_window_rect",
                "desktop_get_window_rect(runtime_id) - return 'x,y,w,h' of a window in virtual desktop coordinates (physical pixels; negative values are allowed), or an empty string when the window is gone. Windows only.",
                new ExpressionFactoryHelper<DesktopGetWindowRectExp>());
            BatchCommand.BatchScript.Register("desktop_wait_window",
                "desktop_wait_window(name[, timeout_ms, interval_ms]) - poll for a window whose title contains name (case-insensitive) up to timeout_ms (default 10000) every interval_ms (default 500) and return the same description as desktop_find_window, or an empty string on timeout. Windows only.",
                new ExpressionFactoryHelper<DesktopWaitWindowExp>());
            BatchCommand.BatchScript.Register("desktop_activate_window",
                "desktop_activate_window(runtime_id) - bring a window to the foreground. Returns true/false; errors go to the api error info. Windows only.",
                new ExpressionFactoryHelper<DesktopActivateWindowExp>());
            BatchCommand.BatchScript.Register("desktop_find_controls",
                "desktop_find_controls(runtime_id, name[, control_type, max_count]) - list up to max_count (default 50) controls inside the window runtime_id whose name contains name (case-insensitive, empty matches all) and whose control type contains control_type (e.g. 'Button', 'Edit') when given, one per line: 'runtimeId | type | name | automationId=x | rect=x,y,w,h | enabled=true/false | offscreen=true/false'. Returns the text or an empty string; errors go to the api error info. Windows only.",
                new ExpressionFactoryHelper<DesktopFindControlsExp>());
            BatchCommand.BatchScript.Register("desktop_get_control_tree",
                "desktop_get_control_tree(runtime_id[, depth, max_count]) - list the controls inside the window runtime_id as a tree, children indented by two spaces per level, up to depth levels (default 4) and max_count lines (default 200). Each line has the same format as desktop_find_controls. Returns the text or an empty string; errors go to the api error info. Windows only.",
                new ExpressionFactoryHelper<DesktopGetControlTreeExp>());
            BatchCommand.BatchScript.Register("desktop_get_control_rect",
                "desktop_get_control_rect(control_runtime_id[, window_runtime_id]) - return 'x,y,w,h' of a control in virtual desktop coordinates (physical pixels), or an empty string when the control is not found. window_runtime_id narrows the search to one window; without it every top-level window is searched. Windows only.",
                new ExpressionFactoryHelper<DesktopGetControlRectExp>());
            BatchCommand.BatchScript.Register("desktop_get_control_value",
                "desktop_get_control_value(control_runtime_id[, window_runtime_id]) - return the value of a control (its value, then its text, then its name), or an empty string when the control is not found. window_runtime_id narrows the search to one window. Windows only.",
                new ExpressionFactoryHelper<DesktopGetControlValueExp>());
            BatchCommand.BatchScript.Register("desktop_set_control_value",
                "desktop_set_control_value(control_runtime_id, text[, window_runtime_id]) - set the text of a control through its value pattern. Returns true/false; errors go to the api error info. window_runtime_id narrows the search to one window. Windows only.",
                new ExpressionFactoryHelper<DesktopSetControlValueExp>());
            BatchCommand.BatchScript.Register("desktop_control_action",
                "desktop_control_action(control_runtime_id, action[, window_runtime_id]) - run one action on a control: 'invoke', 'focus', 'toggle', 'expand', 'collapse' or 'select'. Returns true/false; when the control does not support the action the reason goes to the api error info. window_runtime_id narrows the search to one window. Windows only.",
                new ExpressionFactoryHelper<DesktopControlActionExp>());
            BatchCommand.BatchScript.Register("desktop_wait_control",
                "desktop_wait_control(runtime_id, name[, control_type, timeout_ms, interval_ms]) - poll for a control inside the window runtime_id whose name contains name (case-insensitive) and whose control type contains control_type when given, up to timeout_ms (default 10000) every interval_ms (default 500), and return the same description as desktop_find_controls, or an empty string on timeout. Windows only.",
                new ExpressionFactoryHelper<DesktopWaitControlExp>());
        }

        sealed class DesktopMouseMoveExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_mouse_move";
                if (!DesktopApiUtil.CheckCount(operands, 2, api, "(x, y)"))
                    return BoxedValue.From(false);
                try {
                    string? err = DesktopService.Instance.MoveMouse(DesktopApiUtil.GetInt(operands, 0), DesktopApiUtil.GetInt(operands, 1));
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopClickExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_click";
                if (!DesktopApiUtil.CheckCount(operands, 2, api, "(x, y[, button, click_count])"))
                    return BoxedValue.From(false);
                try {
                    int clickCount = operands.Count > 3 ? DesktopApiUtil.GetInt(operands, 3) : 1;
                    string? err = DesktopService.Instance.Click(DesktopApiUtil.GetInt(operands, 0), DesktopApiUtil.GetInt(operands, 1), DesktopApiUtil.GetString(operands, 2, "left"), clickCount);
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopDragExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_drag";
                if (!DesktopApiUtil.CheckCount(operands, 4, api, "(x1, y1, x2, y2[, button, duration_ms])"))
                    return BoxedValue.From(false);
                try {
                    int durationMs = operands.Count > 5 ? DesktopApiUtil.GetInt(operands, 5) : 500;
                    string? err = DesktopService.Instance.Drag(DesktopApiUtil.GetInt(operands, 0), DesktopApiUtil.GetInt(operands, 1), DesktopApiUtil.GetInt(operands, 2), DesktopApiUtil.GetInt(operands, 3), DesktopApiUtil.GetString(operands, 4, "left"), durationMs);
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopScrollExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_scroll";
                if (!DesktopApiUtil.CheckCount(operands, 3, api, "(x, y, amount[, direction])"))
                    return BoxedValue.From(false);
                try {
                    string? err = DesktopService.Instance.Scroll(DesktopApiUtil.GetInt(operands, 0), DesktopApiUtil.GetInt(operands, 1), DesktopApiUtil.GetInt(operands, 2), DesktopApiUtil.GetString(operands, 3, "vertical"));
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopPressKeyExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_press_key";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(key)"))
                    return BoxedValue.From(false);
                try {
                    string? err = DesktopService.Instance.PressKey(DesktopApiUtil.GetString(operands, 0, string.Empty));
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopTypeTextExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_type_text";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(text)"))
                    return BoxedValue.From(false);
                try {
                    string? err = DesktopService.Instance.TypeText(DesktopApiUtil.GetString(operands, 0, string.Empty));
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopListWindowsExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_list_windows";
                try {
                    int maxCount = operands.Count > 0 ? DesktopApiUtil.GetInt(operands, 0) : 100;
                    if (maxCount <= 0)
                        maxCount = 100;
                    return BoxedValue.From(DesktopBridge.ListWindows(maxCount));
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }

        sealed class DesktopFindWindowExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_find_window";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(name)"))
                    return BoxedValue.From(string.Empty);
                try {
                    string name = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(name)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: name is empty");
                        return BoxedValue.From(string.Empty);
                    }
                    string? found = DesktopBridge.FindWindow(name);
                    if (found == null) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + ": window not found: " + name);
                        return BoxedValue.From(string.Empty);
                    }
                    return BoxedValue.From(found);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }

        sealed class DesktopGetWindowRectExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_get_window_rect";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(runtime_id)"))
                    return BoxedValue.From(string.Empty);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: runtime_id is empty");
                        return BoxedValue.From(string.Empty);
                    }
                    string? rect = DesktopBridge.GetWindowRect(runtimeId);
                    if (rect == null) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + ": window not found: " + runtimeId);
                        return BoxedValue.From(string.Empty);
                    }
                    return BoxedValue.From(rect);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }

        sealed class DesktopWaitWindowExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_wait_window";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(name[, timeout_ms, interval_ms])"))
                    return BoxedValue.From(string.Empty);
                try {
                    string name = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(name)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: name is empty");
                        return BoxedValue.From(string.Empty);
                    }
                    int timeoutMs = operands.Count > 1 ? DesktopApiUtil.GetInt(operands, 1) : 10000;
                    int intervalMs = operands.Count > 2 ? DesktopApiUtil.GetInt(operands, 2) : 500;
                    if (intervalMs <= 0)
                        intervalMs = 500;
                    long until = Environment.TickCount64 + Math.Max(0, timeoutMs);
                    string? found;
                    do {
                        found = DesktopBridge.FindWindow(name);
                        if (found != null || Environment.TickCount64 >= until)
                            break;
                        Thread.Sleep((int)Math.Min(intervalMs, Math.Max(1, until - Environment.TickCount64)));
                    } while (true);
                    if (found == null) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + ": timed out waiting for window: " + name);
                        return BoxedValue.From(string.Empty);
                    }
                    return BoxedValue.From(found);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }

        sealed class DesktopActivateWindowExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_activate_window";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(runtime_id)"))
                    return BoxedValue.From(false);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: runtime_id is empty");
                        return BoxedValue.From(false);
                    }
                    string? err = DesktopBridge.ActivateWindow(runtimeId);
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopFindControlsExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_find_controls";
                if (!DesktopApiUtil.CheckCount(operands, 2, api, "(runtime_id, name[, control_type, max_count])"))
                    return BoxedValue.From(string.Empty);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: runtime_id is empty");
                        return BoxedValue.From(string.Empty);
                    }
                    int maxCount = operands.Count > 3 ? DesktopApiUtil.GetInt(operands, 3) : 50;
                    if (maxCount <= 0)
                        maxCount = 50;
                    return BoxedValue.From(DesktopBridge.FindControls(runtimeId, DesktopApiUtil.GetString(operands, 1, string.Empty), DesktopApiUtil.GetString(operands, 2, string.Empty), maxCount));
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }

        sealed class DesktopGetControlTreeExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_get_control_tree";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(runtime_id[, depth, max_count])"))
                    return BoxedValue.From(string.Empty);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: runtime_id is empty");
                        return BoxedValue.From(string.Empty);
                    }
                    int depth = operands.Count > 1 ? DesktopApiUtil.GetInt(operands, 1) : 4;
                    if (depth < 0)
                        depth = 0;
                    int maxCount = operands.Count > 2 ? DesktopApiUtil.GetInt(operands, 2) : 200;
                    if (maxCount <= 0)
                        maxCount = 200;
                    return BoxedValue.From(DesktopBridge.GetControlTree(runtimeId, depth, maxCount));
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }

        sealed class DesktopGetControlRectExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_get_control_rect";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(control_runtime_id[, window_runtime_id])"))
                    return BoxedValue.From(string.Empty);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: control_runtime_id is empty");
                        return BoxedValue.From(string.Empty);
                    }
                    string? rect = DesktopBridge.GetControlRect(runtimeId, DesktopApiUtil.GetString(operands, 1, string.Empty));
                    if (rect == null) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + ": control not found: " + runtimeId);
                        return BoxedValue.From(string.Empty);
                    }
                    return BoxedValue.From(rect);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }

        sealed class DesktopGetControlValueExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_get_control_value";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(control_runtime_id[, window_runtime_id])"))
                    return BoxedValue.From(string.Empty);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: control_runtime_id is empty");
                        return BoxedValue.From(string.Empty);
                    }
                    string? value = DesktopBridge.GetControlValue(runtimeId, DesktopApiUtil.GetString(operands, 1, string.Empty));
                    if (value == null) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + ": control not found: " + runtimeId);
                        return BoxedValue.From(string.Empty);
                    }
                    return BoxedValue.From(value);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }

        sealed class DesktopSetControlValueExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_set_control_value";
                if (!DesktopApiUtil.CheckCount(operands, 2, api, "(control_runtime_id, text[, window_runtime_id])"))
                    return BoxedValue.From(false);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: control_runtime_id is empty");
                        return BoxedValue.From(false);
                    }
                    string? err = DesktopBridge.SetControlValue(runtimeId, DesktopApiUtil.GetString(operands, 1, string.Empty), DesktopApiUtil.GetString(operands, 2, string.Empty));
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopControlActionExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_control_action";
                if (!DesktopApiUtil.CheckCount(operands, 2, api, "(control_runtime_id, action[, window_runtime_id])"))
                    return BoxedValue.From(false);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: control_runtime_id is empty");
                        return BoxedValue.From(false);
                    }
                    string? err = DesktopBridge.ControlAction(runtimeId, DesktopApiUtil.GetString(operands, 1, string.Empty), DesktopApiUtil.GetString(operands, 2, string.Empty));
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }

        sealed class DesktopWaitControlExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_wait_control";
                if (!DesktopApiUtil.CheckCount(operands, 2, api, "(runtime_id, name[, control_type, timeout_ms, interval_ms])"))
                    return BoxedValue.From(string.Empty);
                try {
                    string runtimeId = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    string name = DesktopApiUtil.GetString(operands, 1, string.Empty);
                    if (string.IsNullOrWhiteSpace(runtimeId)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: runtime_id is empty");
                        return BoxedValue.From(string.Empty);
                    }
                    int timeoutMs = operands.Count > 3 ? DesktopApiUtil.GetInt(operands, 3) : 10000;
                    int intervalMs = operands.Count > 4 ? DesktopApiUtil.GetInt(operands, 4) : 500;
                    if (intervalMs <= 0)
                        intervalMs = 500;
                    long until = Environment.TickCount64 + Math.Max(0, timeoutMs);
                    string? found;
                    do {
                        found = DesktopBridge.FindControl(runtimeId, name, DesktopApiUtil.GetString(operands, 2, string.Empty));
                        if (found != null || Environment.TickCount64 >= until)
                            break;
                        Thread.Sleep((int)Math.Min(intervalMs, Math.Max(1, until - Environment.TickCount64)));
                    } while (true);
                    if (found == null) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + ": timed out waiting for control: " + name);
                        return BoxedValue.From(string.Empty);
                    }
                    return BoxedValue.From(found);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(string.Empty);
                }
            }
        }


        sealed class DesktopScreenshotExp : SimpleExpressionBase
        {
            protected override BoxedValue OnCalc(DslCalculator calculator, IList<BoxedValue> operands)
            {
                const string api = "desktop_screenshot";
                if (!DesktopApiUtil.CheckCount(operands, 1, api, "(path)"))
                    return BoxedValue.From(false);
                try {
                    string path = DesktopApiUtil.GetString(operands, 0, string.Empty);
                    if (string.IsNullOrWhiteSpace(path)) {
                        AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: path is empty");
                        return BoxedValue.From(false);
                    }
                    string? err = DesktopBridge.CapturePrimaryScreen(path);
                    return DesktopApiUtil.Bool(err, api);
                }
                catch (Exception ex) {
                    AgentCore.Core.MetaDslExecutor.AppendApiErrorInfoLine(api + " error: " + ex.Message);
                    return BoxedValue.From(false);
                }
            }
        }
    }
}
