using System;
using System.IO;
using System.Reflection;

namespace AgentCore.Core
{
    /// <summary>
    /// Forwards Windows-only desktop calls to the DeskBridgeWin library, which is loaded at runtime.
    /// The library lives in the DeskBridgeWin subfolder next to AgentCore.dll together with its own
    /// dependencies; AgentCore does not reference it at compile time.
    /// </summary>
    internal static class DesktopWinBridge
    {
        private const string AssemblyName = "DeskBridgeWin";
        private const string TypeName = "DeskBridge.DesktopWinBridge";

        private static Assembly? m_Assembly;
        private static readonly object m_Lock = new object();

        // Captures the primary monitor into a PNG file. Returns null on success or an error message.
        public static string? CapturePrimaryScreen(string filePath)
        {
            return Call("CapturePrimaryScreen", "screen capture", new object[] { filePath });
        }

        // Lists top-level windows as lines; returns the text or an error message.
        public static string ListWindows(int maxCount)
        {
            return Call("ListWindows", "list windows", new object[] { maxCount }) ?? string.Empty;
        }

        // Finds the first top-level window whose name contains namePart; returns its description or null.
        public static string? FindWindow(string namePart)
        {
            return Call("FindWindow", "find window", new object[] { namePart });
        }

        // Returns "x,y,w,h" of a window by runtime id, or an error message.
        public static string GetWindowRect(string runtimeId)
        {
            return Call("GetWindowRect", "get window rect", new object[] { runtimeId }) ?? string.Empty;
        }

        // Brings a window by runtime id to the foreground; returns null on success or an error message.
        public static string? ActivateWindow(string runtimeId)
        {
            return Call("ActivateWindow", "activate window", new object[] { runtimeId });
        }

        // Lists controls of a window by name and type as lines; returns the text or an error message.
        public static string FindControls(string windowRuntimeId, string name, string controlType, int maxCount)
        {
            return Call("FindControls", "find controls", new object[] { windowRuntimeId, name, controlType, maxCount }) ?? string.Empty;
        }

        // Finds the first control of a window by name and type; returns its description or null.
        public static string? FindControl(string windowRuntimeId, string name, string controlType)
        {
            return Call("FindControl", "find control", new object[] { windowRuntimeId, name, controlType });
        }

        // Lists the control tree of a window as lines; returns the text or an error message.
        public static string GetControlTree(string windowRuntimeId, int depth, int maxCount)
        {
            return Call("GetControlTree", "get control tree", new object[] { windowRuntimeId, depth, maxCount }) ?? string.Empty;
        }

        // Returns "x,y,w,h" of a control, or null when the control is not found.
        public static string? GetControlRect(string runtimeId, string windowRuntimeId)
        {
            return Call("GetControlRect", "get control rect", new object[] { runtimeId, windowRuntimeId });
        }

        // Returns the value of a control, or null when the control is not found.
        public static string? GetControlValue(string runtimeId, string windowRuntimeId)
        {
            return Call("GetControlValue", "get control value", new object[] { runtimeId, windowRuntimeId });
        }

        // Sets the value of a control; returns null on success or an error message.
        public static string? SetControlValue(string runtimeId, string text, string windowRuntimeId)
        {
            return Call("SetControlValue", "set control value", new object[] { runtimeId, text, windowRuntimeId });
        }

        // Runs one action on a control; returns null on success or an error message.
        public static string? ControlAction(string runtimeId, string action, string windowRuntimeId)
        {
            return Call("ControlAction", "control action", new object[] { runtimeId, action, windowRuntimeId });
        }

        // Calls a static method of the bridge. Returns the text result of the bridge, or null when the
        // bridge returns null. Failures are thrown as InvalidOperationException with a message.
        private static string? Call(string methodName, string action, object[] args)
        {
            if (!OperatingSystem.IsWindows())
                throw new InvalidOperationException("the desktop APIs are only supported on Windows");
            Type? type;
            try {
                type = GetBridgeType();
            }
            catch (Exception ex) {
                throw new InvalidOperationException("cannot load the Windows desktop bridge: " + ex.Message, ex);
            }
            if (type == null)
                throw new InvalidOperationException("the Windows desktop bridge (" + AssemblyName + ") is not installed next to AgentCore.dll");
            MethodInfo? method = type.GetMethod(methodName, BindingFlags.Public | BindingFlags.Static);
            if (method == null)
                throw new InvalidOperationException("the Windows desktop bridge has no " + methodName + " method");
            try {
                return method.Invoke(null, args) as string;
            }
            catch (TargetInvocationException ex) {
                throw new InvalidOperationException(action + " failed: " + (ex.InnerException?.Message ?? ex.Message), ex.InnerException ?? ex);
            }
        }

        private static Type? GetBridgeType()
        {
            lock (m_Lock) {
                m_Assembly ??= LoadBridge();
                return m_Assembly?.GetType(TypeName);
            }
        }

        private static Assembly? LoadBridge()
        {
            string? dir = NativeLibraryLoader.GetAgentCoreDir();
            if (string.IsNullOrEmpty(dir))
                return null;
            string bridgeDir = Path.Combine(dir, AssemblyName);
            string assemblyPath = Path.Combine(bridgeDir, AssemblyName + ".dll");
            if (!File.Exists(assemblyPath))
                return null;
            // The dependencies of the bridge are not listed in the host deps.json, so they are
            // resolved from the bridge folder.
            AppDomain.CurrentDomain.AssemblyResolve += (sender, args) => {
                string candidate = Path.Combine(bridgeDir, new AssemblyName(args.Name).Name + ".dll");
                return File.Exists(candidate) ? Assembly.LoadFrom(candidate) : null;
            };
            return Assembly.LoadFrom(assemblyPath);
        }
    }
}
