using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

namespace AgentCore.Core
{
    /// <summary>
    /// macOS implementation of the desktop bridge on top of the AXUIElement C API. It is compiled into
    /// AgentCore and only called when OperatingSystem.IsMacOS() is true; DesktopBridge routes by platform.
    /// Method signatures, return conventions and output formats mirror DeskBridgeWin/Bridge.cs.
    /// A window runtime id is "p<pid>", a control runtime id is "p<pid>|<child index>[.<child index>...]".
    /// </summary>
    internal static class DesktopMacBridge
    {
        private const string AppServicesLib = "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices";
        private const string CoreFoundationLib = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
        private const string LibProc = "/usr/lib/libproc.dylib";
        private const int ProcAllPids = 1;
        private const int MaxPids = 8192;
        private const double MessagingTimeoutSeconds = 2.0;
        private const int Utf8Encoding = 0x08000100;
        private const int NumberFloat64Type = 6;
        private const string WindowIdPrefix = "p";
        private const string IdSeparator = "|";
        private const string PathSeparator = ".";

        private const string AXRole = "AXRole";
        private const string AXSubrole = "AXSubrole";
        private const string AXTitle = "AXTitle";
        private const string AXValue = "AXValue";
        private const string AXDescription = "AXDescription";
        private const string AXChildren = "AXChildren";
        private const string AXWindows = "AXWindows";
        private const string AXPosition = "AXPosition";
        private const string AXSize = "AXSize";
        private const string AXEnabled = "AXEnabled";
        private const string AXFocused = "AXFocused";
        private const string AXMain = "AXMain";
        private const string AXFrontmost = "AXFrontmost";
        private const string AXDisclosing = "AXDisclosing";
        private const string ActionPress = "AXPress";
        private const string ActionRaise = "AXRaise";
        private const string ActionIncrement = "AXIncrement";
        private const string ActionDecrement = "AXDecrement";
        private const string ActionConfirm = "AXConfirm";
        private const string ActionCancel = "AXCancel";
        private const string ActionShowMenu = "AXShowMenu";

        /// <summary>Declarations of the native functions. Booleans of the C API are unsigned chars.</summary>
        private static class Native
        {
            [StructLayout(LayoutKind.Sequential)]
            public struct CGPoint
            {
                public double X;
                public double Y;
                public CGPoint(double x, double y) { X = x; Y = y; }
            }

            [StructLayout(LayoutKind.Sequential)]
            public struct CGSize
            {
                public double Width;
                public double Height;
                public CGSize(double width, double height) { Width = width; Height = height; }
            }

            [StructLayout(LayoutKind.Sequential)]
            public struct CGRect
            {
                public CGPoint Origin;
                public CGSize Size;
            }

            [DllImport(AppServicesLib)]
            public static extern IntPtr AXUIElementCreateApplication(int pid);

            [DllImport(AppServicesLib)]
            public static extern int AXUIElementSetMessagingTimeout(IntPtr element, double timeoutInSeconds);

            [DllImport(AppServicesLib, EntryPoint = "AXUIElementCopyAttributeValue")]
            private static extern int AxCopyAttributeValue(IntPtr element, IntPtr attribute, out IntPtr value);

            [DllImport(AppServicesLib, EntryPoint = "AXUIElementSetAttributeValue")]
            private static extern int AxSetAttributeValue(IntPtr element, IntPtr attribute, IntPtr value);

            [DllImport(AppServicesLib, EntryPoint = "AXUIElementCopyAttributeNames")]
            private static extern int AxCopyAttributeNames(IntPtr element, out IntPtr names);

            [DllImport(AppServicesLib, EntryPoint = "AXUIElementCopyActionNames")]
            private static extern int AxCopyActionNames(IntPtr element, out IntPtr names);

            [DllImport(AppServicesLib, EntryPoint = "AXUIElementPerformAction")]
            private static extern int AxPerformAction(IntPtr element, IntPtr action);

            // Copies an attribute value; the attribute name is passed as a CFString.
            public static int AXUIElementCopyAttributeValue(IntPtr element, string attribute, out IntPtr value)
            {
                value = IntPtr.Zero;
                IntPtr result = IntPtr.Zero;
                int err = WithName(element, attribute, name => AxCopyAttributeValue(element, name, out result));
                value = result;
                return err;
            }

            // Sets an attribute value; the attribute name is passed as a CFString.
            public static int AXUIElementSetAttributeValue(IntPtr element, string attribute, IntPtr value)
            {
                return WithName(element, attribute, name => AxSetAttributeValue(element, name, value));
            }

            // Lists the attribute names of an element; the caller releases the array.
            public static int AXUIElementCopyAttributeNames(IntPtr element, out IntPtr names)
            {
                names = IntPtr.Zero;
                IntPtr result = IntPtr.Zero;
                int err = WithName(element, string.Empty, name => AxCopyAttributeNames(element, out result));
                names = result;
                return err;
            }

            // Lists the action names of an element; the caller releases the array.
            public static int AXUIElementCopyActionNames(IntPtr element, out IntPtr names)
            {
                names = IntPtr.Zero;
                IntPtr result = IntPtr.Zero;
                int err = WithName(element, string.Empty, name => AxCopyActionNames(element, out result));
                names = result;
                return err;
            }

            // Performs an action; the action name is passed as a CFString.
            public static int AXUIElementPerformAction(IntPtr element, string action)
            {
                return WithName(element, action, name => AxPerformAction(element, name));
            }

            [DllImport(CoreFoundationLib)]
            public static extern void CFRelease(IntPtr value);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFGetTypeID(IntPtr value);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFStringGetTypeID();

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFArrayGetTypeID();

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFBooleanGetTypeID();

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFNumberGetTypeID();

            [DllImport(CoreFoundationLib, CharSet = CharSet.Ansi)]
            public static extern IntPtr CFStringCreateWithCString(IntPtr allocator, string cString, int encoding);

            [DllImport(CoreFoundationLib, CharSet = CharSet.Ansi)]
            public static extern byte CFStringGetCString(IntPtr value, IntPtr buffer, nint bufferSize, int encoding);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFCopyDescription(IntPtr value);

            [DllImport(CoreFoundationLib)]
            public static extern nint CFStringGetLength(IntPtr value);

            [DllImport(CoreFoundationLib)]
            public static extern nint CFStringGetMaximumSizeForEncoding(nint length, int encoding);

            [DllImport(CoreFoundationLib)]
            public static extern nint CFArrayGetCount(IntPtr array);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFArrayGetValueAtIndex(IntPtr array, nint index);

            [DllImport(CoreFoundationLib)]
            public static extern byte CFBooleanGetValue(IntPtr value);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFBooleanCreate(IntPtr allocator, byte value);

            [DllImport(CoreFoundationLib)]
            public static extern byte CFNumberGetValue(IntPtr number, int numberType, out double value);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFRetain(IntPtr value);

            [DllImport(AppServicesLib, EntryPoint = "AXUIElementIsAttributeSettable")]
            private static extern int AxIsAttributeSettable(IntPtr element, IntPtr attribute, out byte settable);

            // Runs an AX call that takes a CFString name; the name is released after the call.
            private static int WithName(IntPtr element, string name, Func<IntPtr, int> call)
            {
                IntPtr cfName = CFStringCreateWithCString(IntPtr.Zero, name ?? string.Empty, Utf8Encoding);
                if (cfName == IntPtr.Zero)
                    return -25201; // illegal argument
                try {
                    return call(cfName);
                }
                finally {
                    CFRelease(cfName);
                }
            }

            // Tells whether an attribute can be set; the attribute name is passed as a CFString.
            public static int AXUIElementIsAttributeSettable(IntPtr element, string attribute, out byte settable)
            {
                settable = 0;
                byte result = 0;
                int err = WithName(element, attribute, name => AxIsAttributeSettable(element, name, out result));
                settable = result;
                return err;
            }

            [DllImport(LibProc)]
            public static extern int proc_listpids(int type, uint typeInfo, IntPtr buffer, int bufferSize);
        }

        private const string AXIdentifier = "AXIdentifier";
        private const string AXManualAccessibility = "AXManualAccessibility";
        private const string AXSelected = "AXSelected";
        private const int PointValueType = 1;
        private const int SizeValueType = 2;
        private const int ErrorApiDisabled = -25211;
        private const int MaxWalkElements = 5000;
        private const int MaxWalkDepth = 40;

        [DllImport(AppServicesLib)]
        private static extern byte AXValueGetValue(IntPtr value, int type, out Native.CGPoint point);

        [DllImport(AppServicesLib)]
        private static extern byte AXValueGetValue(IntPtr value, int type, out Native.CGSize size);

        // Returns the text of an AX error code.
        private static string AxError(int code)
        {
            switch (code) {
                case -25200: return "the action failed";
                case -25201: return "illegal argument";
                case -25202: return "the UI element is invalid or gone";
                case -25204: return "the application did not answer in time";
                case -25205: return "the attribute is not supported";
                case -25206: return "the action is not supported";
                case -25208: return "the call is not implemented";
                case -25211: return "assistive access is not enabled for this process";
                case -25212: return "the attribute has no value";
                default: return "AX error " + code.ToString(CultureInfo.InvariantCulture);
            }
        }

        // Copies the text of a CFString, or null when the conversion fails.
        private static string? CopyString(IntPtr cfString)
        {
            nint size = Native.CFStringGetMaximumSizeForEncoding(Native.CFStringGetLength(cfString), Utf8Encoding);
            if (size <= 0)
                return string.Empty;
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try {
                if (Native.CFStringGetCString(cfString, buffer, size, Utf8Encoding) == 0)
                    return null;
                return Marshal.PtrToStringUTF8(buffer);
            }
            finally {
                Marshal.FreeHGlobal(buffer);
            }
        }

        // Converts a CoreFoundation value (string, number, boolean, or the description of anything
        // else) to text, or null when it cannot be represented. The caller keeps the ownership of value.
        private static string? ValueToText(IntPtr value)
        {
            if (value == IntPtr.Zero)
                return null;
            IntPtr type = Native.CFGetTypeID(value);
            if (type == Native.CFStringGetTypeID())
                return CopyString(value);
            if (type == Native.CFNumberGetTypeID()) {
                if (Native.CFNumberGetValue(value, NumberFloat64Type, out double number) == 0)
                    return null;
                return number.ToString("R", CultureInfo.InvariantCulture);
            }
            if (type == Native.CFBooleanGetTypeID())
                return Native.CFBooleanGetValue(value) != 0 ? "true" : "false";
            IntPtr description = Native.CFCopyDescription(value);
            if (description == IntPtr.Zero)
                return null;
            try {
                return CopyString(description);
            }
            finally {
                Native.CFRelease(description);
            }
        }

        // Returns an attribute as text, or null when the attribute is unsupported or has no value.
        private static string? GetString(IntPtr element, string attribute)
        {
            if (Native.AXUIElementCopyAttributeValue(element, attribute, out IntPtr value) != 0)
                return null;
            try {
                return ValueToText(value);
            }
            finally {
                Native.CFRelease(value);
            }
        }

        // Returns a boolean attribute, or defaultValue when the attribute is unsupported or not boolean.
        private static bool GetBool(IntPtr element, string attribute, bool defaultValue)
        {
            if (Native.AXUIElementCopyAttributeValue(element, attribute, out IntPtr value) != 0)
                return defaultValue;
            try {
                return Native.CFGetTypeID(value) == Native.CFBooleanGetTypeID() ? Native.CFBooleanGetValue(value) != 0 : defaultValue;
            }
            finally {
                Native.CFRelease(value);
            }
        }

        // Reads AXPosition into position; returns false when it is missing or not a point value.
        private static bool GetPosition(IntPtr element, out Native.CGPoint position)
        {
            position = default;
            if (Native.AXUIElementCopyAttributeValue(element, AXPosition, out IntPtr value) != 0)
                return false;
            try {
                if (AXValueGetValue(value, PointValueType, out Native.CGPoint point) == 0)
                    return false;
                position = point;
                return true;
            }
            finally {
                Native.CFRelease(value);
            }
        }

        // Reads AXSize into size; returns false when it is missing or not a size value.
        private static bool GetSize(IntPtr element, out Native.CGSize size)
        {
            size = default;
            if (Native.AXUIElementCopyAttributeValue(element, AXSize, out IntPtr value) != 0)
                return false;
            try {
                if (AXValueGetValue(value, SizeValueType, out Native.CGSize box) == 0)
                    return false;
                size = box;
                return true;
            }
            finally {
                Native.CFRelease(value);
            }
        }

        // Returns "x,y,w,h" of an element from AXPosition and AXSize, or null when either is missing.
        // The coordinates are points of the top-left based screen coordinate system, not pixels.
        private static string? GetRect(IntPtr element)
        {
            if (!GetPosition(element, out Native.CGPoint position) || !GetSize(element, out Native.CGSize size))
                return null;
            return position.X.ToString(CultureInfo.InvariantCulture) + "," + position.Y.ToString(CultureInfo.InvariantCulture) + ","
              + size.Width.ToString(CultureInfo.InvariantCulture) + "," + size.Height.ToString(CultureInfo.InvariantCulture);
        }

        // Returns true when the element has no visible area, which is the closest equivalent of offscreen.
        private static bool IsOffscreen(IntPtr element)
        {
            return !GetSize(element, out Native.CGSize size) || size.Width <= 0 || size.Height <= 0;
        }

        private static string AccessibilityHint(int err)
        {
            return AxError(err) + " (allow the host app under System Settings > Privacy & Security > Accessibility)";
        }

        // Returns the process ids that may own windows, or an empty list when none can be listed.
        private static List<int> ListPids()
        {
            int size = MaxPids;
            while (true) {
                IntPtr buffer = Marshal.AllocHGlobal(size);
                try {
                    int written = Native.proc_listpids(ProcAllPids, 0, buffer, size);
                    if (written <= 0)
                        break;
                    if (written < size) {
                        var pids = new List<int>();
                        int count = written / 4;
                        for (int i = 0; i < count; i++) {
                            int pid = Marshal.ReadInt32(buffer, i * 4);
                            if (pid > 0)
                                pids.Add(pid);
                        }
                        return pids;
                    }
                    size *= 2;
                }
                finally {
                    Marshal.FreeHGlobal(buffer);
                }
            }
            return new List<int>();
        }

        // Returns the application element of a process with a messaging timeout, or IntPtr.Zero.
        // The caller releases the result.
        private static IntPtr OpenApplication(int pid)
        {
            IntPtr app = Native.AXUIElementCreateApplication(pid);
            if (app == IntPtr.Zero)
                return IntPtr.Zero;
            Native.AXUIElementSetMessagingTimeout(app, MessagingTimeoutSeconds);
            return app;
        }

        // Returns the retained window at index of an application, or IntPtr.Zero when there is none.
        // The caller releases the result.
        private static IntPtr GetWindow(IntPtr app, int index)
        {
            int err = Native.AXUIElementCopyAttributeValue(app, AXWindows, out IntPtr windows);
            if (err == ErrorApiDisabled)
                throw new InvalidOperationException(AccessibilityHint(err));
            if (err != 0 || windows == IntPtr.Zero)
                return IntPtr.Zero;
            try {
                nint count = Native.CFArrayGetCount(windows);
                if (index < 0 || index >= count)
                    return IntPtr.Zero;
                IntPtr window = Native.CFArrayGetValueAtIndex(windows, index);
                return window == IntPtr.Zero ? IntPtr.Zero : Native.CFRetain(window);
            }
            finally {
                Native.CFRelease(windows);
            }
        }

        // Returns "p<pid>|<window index>".
        private static string WindowId(int pid, int index)
        {
            return WindowIdPrefix + pid.ToString(CultureInfo.InvariantCulture) + IdSeparator + index.ToString(CultureInfo.InvariantCulture);
        }

        // Parses "p<pid>|<window index>"; returns false when the format is wrong.
        private static bool TryParseWindowId(string? runtimeId, out int pid, out int windowIndex)
        {
            pid = 0;
            windowIndex = 0;
            if (runtimeId == null || !runtimeId.StartsWith(WindowIdPrefix, StringComparison.Ordinal))
                return false;
            string[] parts = runtimeId.Substring(WindowIdPrefix.Length).Split(IdSeparator);
            return parts.Length == 2
              && int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out pid)
              && int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out windowIndex);
        }

        // Returns the retained window element of a window runtime id, or IntPtr.Zero when the window
        // is gone. The caller releases the result.
        private static IntPtr FindWindowById(string? runtimeId)
        {
            if (!TryParseWindowId(runtimeId, out int pid, out int index))
                return IntPtr.Zero;
            IntPtr app = OpenApplication(pid);
            if (app == IntPtr.Zero)
                return IntPtr.Zero;
            try {
                return GetWindow(app, index);
            }
            finally {
                Native.CFRelease(app);
            }
        }

        // Returns the title of an element, falling back to its description.
        private static string GetTitle(IntPtr element)
        {
            return GetString(element, AXTitle) ?? GetString(element, AXDescription) ?? string.Empty;
        }

        // Returns "type | pid=N | rect=x,y,w,h | name" of a window.
        private static string DescribeWindowLine(int pid, IntPtr window)
        {
            string? rect = GetRect(window);
            return (GetString(window, AXRole) ?? "Window") + " | pid=" + pid.ToString(CultureInfo.InvariantCulture)
              + " | rect=" + (rect ?? "0,0,0,0") + " | " + GetTitle(window);
        }

        // Lists up to maxCount top-level windows over all processes, one line per window. Errors are thrown.
        public static string ListWindows(int maxCount)
        {
            var sb = new StringBuilder();
            int shown = 0;
            foreach (int pid in ListPids()) {
                if (shown >= maxCount)
                    break;
                IntPtr app = OpenApplication(pid);
                if (app == IntPtr.Zero)
                    continue;
                try {
                    int err = Native.AXUIElementCopyAttributeValue(app, AXWindows, out IntPtr windows);
                    if (err == ErrorApiDisabled)
                        throw new InvalidOperationException(AccessibilityHint(err));
                    if (err != 0 || windows == IntPtr.Zero)
                        continue;
                    try {
                        nint count = Native.CFArrayGetCount(windows);
                        for (nint i = 0; i < count && shown < maxCount; i++) {
                            IntPtr window = Native.CFArrayGetValueAtIndex(windows, i);
                            if (window == IntPtr.Zero)
                                continue;
                            shown++;
                            sb.AppendLine(DescribeWindowLine(pid, window));
                        }
                    }
                    finally {
                        Native.CFRelease(windows);
                    }
                }
                finally {
                    Native.CFRelease(app);
                }
            }
            return sb.ToString();
        }

        // Returns "runtimeId | name | type | pid=N | rect=x,y,w,h" of the first top-level window whose
        // title contains namePart (case-insensitive), or null when there is none. Errors are thrown.
        public static string? FindWindow(string namePart)
        {
            if (string.IsNullOrEmpty(namePart))
                throw new ArgumentException("name is empty", nameof(namePart));
            foreach (int pid in ListPids()) {
                IntPtr app = OpenApplication(pid);
                if (app == IntPtr.Zero)
                    continue;
                try {
                    int err = Native.AXUIElementCopyAttributeValue(app, AXWindows, out IntPtr windows);
                    if (err == ErrorApiDisabled)
                        throw new InvalidOperationException(AccessibilityHint(err));
                    if (err != 0 || windows == IntPtr.Zero)
                        continue;
                    try {
                        nint count = Native.CFArrayGetCount(windows);
                        for (nint i = 0; i < count; i++) {
                            IntPtr window = Native.CFArrayGetValueAtIndex(windows, i);
                            if (window == IntPtr.Zero)
                                continue;
                            string title = GetTitle(window);
                            if (title.Length == 0 || title.IndexOf(namePart, StringComparison.OrdinalIgnoreCase) < 0)
                                continue;
                            return WindowId(pid, (int)i) + " | " + title + " | " + (GetString(window, AXRole) ?? "Window")
                              + " | pid=" + pid.ToString(CultureInfo.InvariantCulture) + " | rect=" + (GetRect(window) ?? "0,0,0,0");
                        }
                    }
                    finally {
                        Native.CFRelease(windows);
                    }
                }
                finally {
                    Native.CFRelease(app);
                }
            }
            return null;
        }

        // Returns "x,y,w,h" of the window with the given runtimeId, or null when the window is gone.
        // Errors are thrown.
        public static string? GetWindowRect(string runtimeId)
        {
            IntPtr window = FindWindowById(runtimeId);
            if (window == IntPtr.Zero)
                return null;
            try {
                return GetRect(window);
            }
            finally {
                Native.CFRelease(window);
            }
        }

        // Brings a window to the front with AXRaise. Returns null on success or an error message. Never throws.
        public static string? ActivateWindow(string runtimeId)
        {
            try {
                IntPtr window = FindWindowById(runtimeId);
                if (window == IntPtr.Zero)
                    return "window not found: " + runtimeId;
                try {
                    int err = Native.AXUIElementPerformAction(window, ActionRaise);
                    if (err == ErrorApiDisabled)
                        return AccessibilityHint(err);
                    return err == 0 ? null : "activate window failed: " + AxError(err);
                }
                finally {
                    Native.CFRelease(window);
                }
            }
            catch (Exception ex) {
                return "activate window failed: " + ex.Message;
            }
        }

        // Returns the children of an element; each item is retained. Errors other than unsupported or
        // missing children are thrown. The caller releases every item.
        private static List<IntPtr> GetChildren(IntPtr element)
        {
            int err = Native.AXUIElementCopyAttributeValue(element, AXChildren, out IntPtr children);
            if (err == ErrorApiDisabled)
                throw new InvalidOperationException(AccessibilityHint(err));
            var list = new List<IntPtr>();
            if (err != 0 || children == IntPtr.Zero)
                return list;
            try {
                nint count = Native.CFArrayGetCount(children);
                for (nint i = 0; i < count; i++) {
                    IntPtr child = Native.CFArrayGetValueAtIndex(children, i);
                    if (child != IntPtr.Zero)
                        list.Add(Native.CFRetain(child));
                }
                return list;
            }
            finally {
                Native.CFRelease(children);
            }
        }

        // Returns "p<pid>|<window index>|<child index>[.<child index>...]".
        private static string ControlId(string windowId, List<int> path)
        {
            var sb = new StringBuilder(windowId);
            for (int i = 0; i < path.Count; i++) {
                sb.Append(i == 0 ? IdSeparator : PathSeparator).Append(path[i].ToString(CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        // Parses a control runtime id into its window id and the child path; returns false when the
        // format is wrong.
        private static bool TryParseControlId(string? runtimeId, out string windowId, out List<int> path)
        {
            windowId = string.Empty;
            path = new List<int>();
            if (runtimeId == null)
                return false;
            string[] parts = runtimeId.Split(IdSeparator);
            if (parts.Length != 3)
                return false;
            windowId = parts[0] + IdSeparator + parts[1];
            foreach (string step in parts[2].Split(PathSeparator)) {
                if (!int.TryParse(step, NumberStyles.None, CultureInfo.InvariantCulture, out int index))
                    return false;
                path.Add(index);
            }
            return true;
        }

        // Returns the retained window and the child path of a control runtime id. The window is
        // IntPtr.Zero when the window is gone. The caller releases the window.
        private static IntPtr OpenControl(string runtimeId, out List<int> path, out string windowId)
        {
            path = new List<int>();
            windowId = string.Empty;
            if (!TryParseControlId(runtimeId, out windowId, out path))
                return IntPtr.Zero;
            return FindWindowById(windowId);
        }

        // Returns the retained child at path below a window, or IntPtr.Zero when a step is gone.
        // The caller releases the result.
        private static IntPtr FindControlByPath(IntPtr window, List<int> path)
        {
            IntPtr current = IntPtr.Zero;
            try {
                foreach (int index in path) {
                    List<IntPtr> children = GetChildren(current == IntPtr.Zero ? window : current);
                    try {
                        if (index < 0 || index >= children.Count) {
                            if (current != IntPtr.Zero)
                                Native.CFRelease(current);
                            return IntPtr.Zero;
                        }
                        Native.CFRetain(children[index]);
                        IntPtr next = children[index];
                        current = next;
                    }
                    finally {
                        foreach (IntPtr child in children)
                            Native.CFRelease(child);
                    }
                }
                return current;
            }
            catch {
                if (current != IntPtr.Zero)
                    Native.CFRelease(current);
                throw;
            }
        }

        // Returns the type name of a control: its subrole when it refines a generic role, else its role.
        private static string GetType(IntPtr element)
        {
            string role = GetString(element, AXRole) ?? string.Empty;
            string subrole = GetString(element, AXSubrole) ?? string.Empty;
            return role.Length > 0 && subrole.Length > 0 && subrole != role && !subrole.StartsWith("AXUnknown", StringComparison.Ordinal)
              ? role + "/" + subrole : role;
        }

        // Returns the name of a control: its title, else its description.
        private static string GetName(IntPtr element)
        {
            return GetTitle(element);
        }

        // Returns "runtimeId | type | name | automationId=x | rect=x,y,w,h | enabled=true/false | offscreen=true/false".
        private static string DescribeControl(string runtimeId, IntPtr element)
        {
            return runtimeId + " | " + GetType(element) + " | " + GetName(element)
              + " | automationId=" + (GetString(element, AXIdentifier) ?? string.Empty)
              + " | rect=" + (GetRect(element) ?? "0,0,0,0")
              + " | enabled=" + GetBool(element, AXEnabled, true)
              + " | offscreen=" + IsOffscreen(element);
        }

        // Returns true when the control name contains name (case-insensitive, empty matches all) and
        // the control type contains controlType (case-insensitive) when given.
        private static bool MatchControl(IntPtr element, string name, string controlType)
        {
            if (!string.IsNullOrEmpty(name) && GetName(element).IndexOf(name, StringComparison.OrdinalIgnoreCase) < 0)
                return false;
            if (!string.IsNullOrEmpty(controlType) && GetType(element).IndexOf(controlType, StringComparison.OrdinalIgnoreCase) < 0)
                return false;
            return true;
        }

        // Returns the description and the retained element of the first control below a window that
        // matches, or null when there is none. The caller releases the element.
        private static string? FindFirst(IntPtr window, string windowId, string name, string controlType, out IntPtr found)
        {
            found = IntPtr.Zero;
            string? description = null;
            var pending = new Stack<(IntPtr Element, List<int> Path, int Depth)>();
            pending.Push((Native.CFRetain(window), new List<int>(), 0));
            int visited = 0;
            while (pending.Count > 0 && description == null) {
                (IntPtr parent, List<int> path, int depth) = pending.Pop();
                try {
                    List<IntPtr> children = GetChildren(parent);
                    try {
                        for (int i = 0; i < children.Count && description == null; i++) {
                            if (MatchControl(children[i], name, controlType)) {
                                found = Native.CFRetain(children[i]);
                                description = DescribeControl(ControlId(windowId, new List<int>(path) { i }), children[i]);
                            }
                            else if (depth < MaxWalkDepth && visited++ < MaxWalkElements) {
                                pending.Push((Native.CFRetain(children[i]), new List<int>(path) { i }, depth + 1));
                            }
                        }
                    }
                    finally {
                        foreach (IntPtr child in children)
                            Native.CFRelease(child);
                    }
                }
                finally {
                    Native.CFRelease(parent);
                }
            }
            while (pending.Count > 0) {
                Native.CFRelease(pending.Pop().Element);
            }
            return description;
        }

        // Lists up to maxCount controls of a window whose name contains name (case-insensitive, empty
        // matches all) and whose type contains controlType when given, one description per line.
        // Errors are thrown.
        public static string FindControls(string windowRuntimeId, string name, string controlType, int maxCount)
        {
            IntPtr window = FindWindowById(windowRuntimeId);
            if (window == IntPtr.Zero)
                throw new InvalidOperationException("window not found: " + windowRuntimeId);
            try {
                var sb = new StringBuilder();
                var pending = new Stack<(IntPtr Element, List<int> Path, int Depth)>();
                pending.Push((Native.CFRetain(window), new List<int>(), 0));
                int visited = 0;
                int shown = 0;
                while (pending.Count > 0 && shown < maxCount) {
                    (IntPtr parent, List<int> path, int depth) = pending.Pop();
                    try {
                        List<IntPtr> children = GetChildren(parent);
                        try {
                            for (int i = 0; i < children.Count && shown < maxCount; i++) {
                                if (visited++ >= MaxWalkElements || depth >= MaxWalkDepth)
                                    break;
                                if (!MatchControl(children[i], name, controlType))
                                    continue;
                                shown++;
                                sb.AppendLine(DescribeControl(ControlId(windowRuntimeId, new List<int>(path) { i }), children[i]));
                            }
                            for (int i = children.Count - 1; i >= 0; i--) {
                                if (depth < MaxWalkDepth && visited < MaxWalkElements)
                                    pending.Push((Native.CFRetain(children[i]), new List<int>(path) { i }, depth + 1));
                            }
                        }
                        finally {
                            foreach (IntPtr child in children)
                                Native.CFRelease(child);
                        }
                    }
                    finally {
                        Native.CFRelease(parent);
                    }
                }
                while (pending.Count > 0) {
                    Native.CFRelease(pending.Pop().Element);
                }
                return sb.ToString();
            }
            finally {
                Native.CFRelease(window);
            }
        }

        // Returns the description of the first matching control of a window, or null when there is none.
        // Errors are thrown.
        public static string? FindControl(string windowRuntimeId, string name, string controlType)
        {
            IntPtr window = FindWindowById(windowRuntimeId);
            if (window == IntPtr.Zero)
                throw new InvalidOperationException("window not found: " + windowRuntimeId);
            try {
                string? description = FindFirst(window, windowRuntimeId, name, controlType, out IntPtr found);
                if (found != IntPtr.Zero)
                    Native.CFRelease(found);
                return description;
            }
            finally {
                Native.CFRelease(window);
            }
        }

        // Lists the control tree of a window, children indented by two spaces per level, up to depth
        // levels and maxCount lines. Errors are thrown.
        public static string GetControlTree(string windowRuntimeId, int depth, int maxCount)
        {
            IntPtr window = FindWindowById(windowRuntimeId);
            if (window == IntPtr.Zero)
                throw new InvalidOperationException("window not found: " + windowRuntimeId);
            try {
                var sb = new StringBuilder();
                var pending = new Stack<(IntPtr Element, List<int> Path, int Depth)>();
                pending.Push((Native.CFRetain(window), new List<int>(), 0));
                int visited = 0;
                int shown = 0;
                while (pending.Count > 0 && shown < maxCount) {
                    (IntPtr parent, List<int> path, int level) = pending.Pop();
                    try {
                        List<IntPtr> children = GetChildren(parent);
                        try {
                            for (int i = children.Count - 1; i >= 0; i--) {
                                if (level < depth)
                                    pending.Push((Native.CFRetain(children[i]), new List<int>(path) { i }, level + 1));
                            }
                            for (int i = 0; i < children.Count && shown < maxCount; i++) {
                                if (visited++ >= MaxWalkElements)
                                    break;
                                shown++;
                                sb.Append(' ', level * 2).AppendLine(DescribeControl(ControlId(windowRuntimeId, new List<int>(path) { i }), children[i]));
                            }
                        }
                        finally {
                            foreach (IntPtr child in children)
                                Native.CFRelease(child);
                        }
                    }
                    finally {
                        Native.CFRelease(parent);
                    }
                }
                while (pending.Count > 0) {
                    Native.CFRelease(pending.Pop().Element);
                }
                return sb.ToString();
            }
            finally {
                Native.CFRelease(window);
            }
        }

        // Returns "x,y,w,h" of a control, or null when the control is not found. Errors are thrown.
        public static string? GetControlRect(string runtimeId, string windowRuntimeId)
        {
            IntPtr window = OpenControl(runtimeId, out List<int> path, out _);
            if (window == IntPtr.Zero)
                return null;
            try {
                IntPtr control = FindControlByPath(window, path);
                if (control == IntPtr.Zero)
                    return null;
                try {
                    return GetRect(control);
                }
                finally {
                    Native.CFRelease(control);
                }
            }
            finally {
                Native.CFRelease(window);
            }
        }

        // Returns the value of a control (AXValue, else its name), or null when the control is not
        // found. Errors are thrown.
        public static string? GetControlValue(string runtimeId, string windowRuntimeId)
        {
            IntPtr window = OpenControl(runtimeId, out List<int> path, out _);
            if (window == IntPtr.Zero)
                return null;
            try {
                IntPtr control = FindControlByPath(window, path);
                if (control == IntPtr.Zero)
                    return null;
                try {
                    return GetString(control, AXValue) ?? GetName(control);
                }
                finally {
                    Native.CFRelease(control);
                }
            }
            finally {
                Native.CFRelease(window);
            }
        }

        // Sets AXValue of a control. Returns null on success or an error message. Never throws.
        public static string? SetControlValue(string runtimeId, string text, string windowRuntimeId)
        {
            try {
                IntPtr window = OpenControl(runtimeId, out List<int> path, out _);
                if (window == IntPtr.Zero)
                    return "control not found: " + runtimeId;
                try {
                    IntPtr control = FindControlByPath(window, path);
                    if (control == IntPtr.Zero)
                        return "control not found: " + runtimeId;
                    try {
                        int err = Native.AXUIElementIsAttributeSettable(control, AXValue, out byte settable);
                        if (err == ErrorApiDisabled)
                            return AccessibilityHint(err);
                        if (err != 0 || settable == 0)
                            return "the control does not support setting a value";
                        IntPtr value = Native.CFStringCreateWithCString(IntPtr.Zero, text ?? string.Empty, Utf8Encoding);
                        if (value == IntPtr.Zero)
                            return "set control value failed: cannot create the value";
                        try {
                            err = Native.AXUIElementSetAttributeValue(control, AXValue, value);
                        }
                        finally {
                            Native.CFRelease(value);
                        }
                        if (err == ErrorApiDisabled)
                            return AccessibilityHint(err);
                        return err == 0 ? null : "set control value failed: " + AxError(err);
                    }
                    finally {
                        Native.CFRelease(control);
                    }
                }
                finally {
                    Native.CFRelease(window);
                }
            }
            catch (Exception ex) {
                return "set control value failed: " + ex.Message;
            }
        }

        // Runs one action on a control: invoke, focus, toggle, expand, collapse or select. Returns null
        // on success or an error message. Never throws.
        public static string? ControlAction(string runtimeId, string action, string windowRuntimeId)
        {
            try {
                IntPtr window = OpenControl(runtimeId, out List<int> path, out _);
                if (window == IntPtr.Zero)
                    return "control not found: " + runtimeId;
                try {
                    IntPtr control = FindControlByPath(window, path);
                    if (control == IntPtr.Zero)
                        return "control not found: " + runtimeId;
                    try {
                        switch ((action ?? string.Empty).Trim().ToLowerInvariant()) {
                            case "invoke": return Perform(control, ActionPress);
                            case "focus": return SetBoolean(control, AXFocused, true, "focus");
                            case "toggle": return Toggle(control);
                            case "expand": return SetBoolean(control, AXDisclosing, true, "expand");
                            case "collapse": return SetBoolean(control, AXDisclosing, false, "collapse");
                            case "select": return SetBoolean(control, AXSelected, true, "select");
                            default: return "unknown action: " + action;
                        }
                    }
                    finally {
                        Native.CFRelease(control);
                    }
                }
                finally {
                    Native.CFRelease(window);
                }
            }
            catch (Exception ex) {
                return "control action failed: " + ex.Message;
            }
        }

        // Performs an AX action. Returns null on success or an error message.
        private static string? Perform(IntPtr element, string axAction)
        {
            int err = Native.AXUIElementPerformAction(element, axAction);
            if (err == ErrorApiDisabled)
                return AccessibilityHint(err);
            return err == 0 ? null : axAction + " failed: " + AxError(err);
        }

        // Sets a boolean attribute of a control. Returns null on success or an error message.
        private static string? SetBoolean(IntPtr element, string attribute, bool value, string action)
        {
            int err = Native.AXUIElementIsAttributeSettable(element, attribute, out byte settable);
            if (err == ErrorApiDisabled)
                return AccessibilityHint(err);
            if (err != 0 || settable == 0)
                return "the control does not support " + action;
            IntPtr box = Native.CFBooleanCreate(IntPtr.Zero, value ? (byte)1 : (byte)0);
            if (box == IntPtr.Zero)
                return action + " failed: cannot create the value";
            try {
                err = Native.AXUIElementSetAttributeValue(element, attribute, box);
            }
            finally {
                Native.CFRelease(box);
            }
            if (err == ErrorApiDisabled)
                return AccessibilityHint(err);
            return err == 0 ? null : action + " failed: " + AxError(err);
        }

        // Presses a check box or radio button; AX has no separate toggle action. Returns null on
        // success or an error message.
        private static string? Toggle(IntPtr element)
        {
            return Perform(element, ActionPress);
        }
    }
}
