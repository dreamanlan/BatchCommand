using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Threading;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;
using FlaUI.Core.AutomationElements;
using FlaUI.UIA3;

namespace DeskBridge;

// Windows-only helpers for control access and screen capture.
// AgentCore loads this assembly at runtime on Windows; AgentCore itself only sees it through reflection.
public static class DesktopWinBridge
{
    // Lists up to maxCount top-level desktop elements as "type | pid=N | rect=x,y,w,h | name" lines.
    public static string ListWindows(int maxCount)
    {
        var sb = new StringBuilder();
        using var automation = new UIA3Automation();
        var children = automation.GetDesktop().FindAllChildren();
        var shown = 0;
        foreach (var w in children) {
            if (shown++ >= maxCount) break;
            var r = w.BoundingRectangle;
            sb.Append(w.ControlType).Append(" | pid=").Append(w.Properties.ProcessId.ValueOrDefault)
              .Append(" | rect=").Append(r.X).Append(',').Append(r.Y).Append(',').Append(r.Width).Append(',').Append(r.Height)
              .Append(" | ").AppendLine(w.Name);
        }
        return sb.ToString();
    }

    // Returns "runtimeId | name | type | pid=N | rect=x,y,w,h" of the first top-level window whose
    // name contains namePart (case-insensitive), or null when there is none. Errors are thrown.
    public static string? FindWindow(string namePart)
    {
        if (string.IsNullOrEmpty(namePart))
            throw new ArgumentException("name is empty", nameof(namePart));
        using var automation = new UIA3Automation();
        foreach (var w in automation.GetDesktop().FindAllChildren()) {
            if (string.IsNullOrEmpty(w.Name) || w.Name.IndexOf(namePart, StringComparison.OrdinalIgnoreCase) < 0)
                continue;
            return DescribeWindow(w);
        }
        return null;
    }

    // Returns "x,y,w,h" of the window with the given runtimeId in virtual desktop coordinates
    // (physical pixels), or null when the window is gone. Errors are thrown.
    public static string? GetWindowRect(string runtimeId)
    {
        var w = FindByRuntimeId(runtimeId);
        if (w == null)
            return null;
        var r = w.BoundingRectangle;
        return r.X + "," + r.Y + "," + r.Width + "," + r.Height;
    }

    // Brings the window with the given runtimeId to the foreground. Returns null on success or
    // an error message. Never throws.
    public static string? ActivateWindow(string runtimeId)
    {
        try {
            var w = FindByRuntimeId(runtimeId);
            if (w == null)
                return "window not found: " + runtimeId;
            var target = (IntPtr)w.Properties.NativeWindowHandle.ValueOrDefault;
            if (target == IntPtr.Zero) {
                w.Focus();
            }
            else {
                // Some systems never let the foreground lock expire, so a plain Focus() from a
                // background process is ignored. Sharing the input state with the foreground
                // thread allows the switch; the sharing is removed right after it.
                PeekMessage(out _, new IntPtr(-1), 0, 0, 0); // makes sure this thread owns a message queue
                var currentThread = GetCurrentThreadId();
                var foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out _);
                var attached = foregroundThread != 0 && foregroundThread != currentThread
                    && AttachThreadInput(currentThread, foregroundThread, true);
                try {
                    w.Focus();
                    if (GetForegroundWindow() != target)
                        SetForegroundWindow(target);
                    if (GetForegroundWindow() != target)
                        SwitchToThisWindow(target, true);
                }
                finally {
                    if (attached)
                        AttachThreadInput(currentThread, foregroundThread, false);
                }
            }
            // The foreground switch is asynchronous, so give it a moment before checking.
            for (int i = 0; i < 10 && target != IntPtr.Zero && GetForegroundWindow() != target; i++)
                Thread.Sleep(50);
            return target != IntPtr.Zero && GetForegroundWindow() == target ? null : "the window did not get the focus (it may be blocked by the foreground lock)";
        }
        catch (Exception ex) {
            return "activate window failed: " + ex.Message;
        }
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool PeekMessage(out NativeMsg lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);

    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeMsg
    {
        public IntPtr hwnd;
        public uint message;
        public UIntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public NativePoint pt;
    }

    // Returns one top-level window by its runtime id, or null when there is none.
    private static AutomationElement? FindByRuntimeId(string runtimeId)
    {
        if (string.IsNullOrEmpty(runtimeId))
            return null;
        var ids = runtimeId.Split(',');
        var wanted = new int[ids.Length];
        for (int i = 0; i < ids.Length; i++) {
            if (!int.TryParse(ids[i], out wanted[i]))
                return null;
        }
        using var automation = new UIA3Automation();
        foreach (var w in automation.GetDesktop().FindAllChildren()) {
            var id = w.Properties.RuntimeId.ValueOrDefault;
            if (id != null && id.Length == wanted.Length) {
                int i = 0;
                while (i < wanted.Length && wanted[i] == id[i])
                    i++;
                if (i == wanted.Length)
                    return w;
            }
        }
        return null;
    }

    private static string DescribeWindow(AutomationElement w)
    {
        var r = w.BoundingRectangle;
        return string.Join(",", w.Properties.RuntimeId.ValueOrDefault ?? Array.Empty<int>()) + " | " + w.Name + " | " + w.ControlType
          + " | pid=" + w.Properties.ProcessId.ValueOrDefault
          + " | rect=" + r.X + "," + r.Y + "," + r.Width + "," + r.Height;
    }

    // --- Control access (inside a window) ---

    // Returns one top-level window by its runtime id, or null when there is none.
    private static AutomationElement? FindWindowById(UIA3Automation automation, string runtimeId)
    {
        var wanted = ParseRuntimeId(runtimeId);
        if (wanted == null)
            return null;
        foreach (var w in automation.GetDesktop().FindAllChildren()) {
            if (HasRuntimeId(w, wanted))
                return w;
        }
        return null;
    }

    // Parses "a,b,c" into an id array, or null when the text is not a runtime id.
    private static int[]? ParseRuntimeId(string runtimeId)
    {
        if (string.IsNullOrEmpty(runtimeId))
            return null;
        var ids = runtimeId.Split(',');
        var wanted = new int[ids.Length];
        for (int i = 0; i < ids.Length; i++) {
            if (!int.TryParse(ids[i].Trim(), out wanted[i]))
                return null;
        }
        return wanted;
    }

    // Returns true when the runtime id of the element equals wanted.
    private static bool HasRuntimeId(AutomationElement e, int[]? wanted)
    {
        if (wanted == null)
            return false;
        var id = e.Properties.RuntimeId.ValueOrDefault;
        if (id == null || id.Length != wanted.Length)
            return false;
        for (int i = 0; i < id.Length; i++) {
            if (id[i] != wanted[i])
                return false;
        }
        return true;
    }

    // Finds a control by runtime id inside the window with the given runtime id, or in every
    // top-level window when windowRuntimeId is empty. Returns null when there is none.
    private static AutomationElement? FindControlById(UIA3Automation automation, string runtimeId, string windowRuntimeId)
    {
        var wanted = ParseRuntimeId(runtimeId);
        if (wanted == null)
            return null;
        var windowId = ParseRuntimeId(windowRuntimeId);
        foreach (var w in automation.GetDesktop().FindAllChildren()) {
            if (windowId != null && !HasRuntimeId(w, windowId))
                continue;
            if (HasRuntimeId(w, wanted))
                return w;
            foreach (var c in w.FindAllDescendants()) {
                if (HasRuntimeId(c, wanted))
                    return c;
            }
        }
        return null;
    }

    // Returns true when the control name contains name (case-insensitive, empty matches all) and
    // the control type name contains controlType when given.
    private static bool MatchControl(AutomationElement c, string name, string controlType)
    {
        if (!string.IsNullOrEmpty(name) && (c.Properties.Name.ValueOrDefault?.IndexOf(name, StringComparison.OrdinalIgnoreCase) ?? -1) < 0)
            return false;
        if (!string.IsNullOrEmpty(controlType) && (c.Properties.ControlType.ValueOrDefault.ToString()?.IndexOf(controlType, StringComparison.OrdinalIgnoreCase) ?? -1) < 0)
            return false;
        return true;
    }

    // Returns "runtimeId | type | name | automationId=x | rect=x,y,w,h | enabled=true/false | offscreen=true/false".
    public static string DescribeControl(AutomationElement c)
    {
        var r = c.Properties.BoundingRectangle.ValueOrDefault;
        var id = c.Properties.RuntimeId.ValueOrDefault ?? Array.Empty<int>();
        return string.Join(",", id) + " | " + c.Properties.ControlType.ValueOrDefault + " | " + c.Properties.Name.ValueOrDefault
          + " | automationId=" + c.Properties.AutomationId.ValueOrDefault
          + " | rect=" + r.X + "," + r.Y + "," + r.Width + "," + r.Height
          + " | enabled=" + c.Properties.IsEnabled.ValueOrDefault
          + " | offscreen=" + c.Properties.IsOffscreen.ValueOrDefault;
    }

    // Lists up to maxCount controls of a window whose name contains name (case-insensitive, empty
    // matches all) and whose control type name contains controlType when given, one description
    // per line. Errors are thrown.
    public static string FindControls(string windowRuntimeId, string name, string controlType, int maxCount)
    {
        using var automation = new UIA3Automation();
        var w = FindWindowById(automation, windowRuntimeId);
        if (w == null)
            throw new InvalidOperationException("window not found: " + windowRuntimeId);
        var sb = new StringBuilder();
        var shown = 0;
        foreach (var c in w.FindAllDescendants()) {
            if (shown >= maxCount)
                break;
            if (!MatchControl(c, name, controlType))
                continue;
            shown++;
            sb.AppendLine(DescribeControl(c));
        }
        return sb.ToString();
    }

    // Returns the description of the first matching control of a window, or null when there is none.
    // Errors are thrown.
    public static string? FindControl(string windowRuntimeId, string name, string controlType)
    {
        using var automation = new UIA3Automation();
        var w = FindWindowById(automation, windowRuntimeId);
        if (w == null)
            throw new InvalidOperationException("window not found: " + windowRuntimeId);
        foreach (var c in w.FindAllDescendants()) {
            if (MatchControl(c, name, controlType))
                return DescribeControl(c);
        }
        return null;
    }

    // Appends the children of a parent to sb, indented by depth, until maxDepth or the line limit
    // is reached.
    private static void AppendControlTree(StringBuilder sb, AutomationElement parent, int depth, int maxDepth, ref int remaining)
    {
        if (depth > maxDepth)
            return;
        foreach (var c in parent.FindAllChildren()) {
            if (remaining <= 0)
                return;
            remaining--;
            sb.Append(' ', depth * 2).AppendLine(DescribeControl(c));
            AppendControlTree(sb, c, depth + 1, maxDepth, ref remaining);
        }
    }

    // Lists the control tree of a window, children indented by two spaces per level, up to depth
    // levels and maxCount lines. Errors are thrown.
    public static string GetControlTree(string windowRuntimeId, int depth, int maxCount)
    {
        using var automation = new UIA3Automation();
        var w = FindWindowById(automation, windowRuntimeId);
        if (w == null)
            throw new InvalidOperationException("window not found: " + windowRuntimeId);
        var sb = new StringBuilder();
        var remaining = maxCount;
        AppendControlTree(sb, w, 0, depth, ref remaining);
        return sb.ToString();
    }

    // Returns "x,y,w,h" of a control in virtual desktop coordinates (physical pixels), or null
    // when the control is not found. Errors are thrown.
    public static string? GetControlRect(string runtimeId, string windowRuntimeId)
    {
        using var automation = new UIA3Automation();
        var c = FindControlById(automation, runtimeId, windowRuntimeId);
        if (c == null)
            return null;
        var r = c.Properties.BoundingRectangle.ValueOrDefault;
        return r.X + "," + r.Y + "," + r.Width + "," + r.Height;
    }

    // Returns the value of a control (value pattern, then text pattern, then name), or null when
    // the control is not found. Errors are thrown.
    public static string? GetControlValue(string runtimeId, string windowRuntimeId)
    {
        using var automation = new UIA3Automation();
        var c = FindControlById(automation, runtimeId, windowRuntimeId);
        if (c == null)
            return null;
        if (c.Patterns.Value.IsSupported)
            return c.Patterns.Value.Pattern.Value.ValueOrDefault;
        if (c.Patterns.Text.IsSupported)
            return c.Patterns.Text.Pattern.DocumentRange.GetText(-1);
        return c.Properties.Name.ValueOrDefault;
    }

    // Sets the value of a control through the value pattern. Returns null on success or an error
    // message. Never throws.
    public static string? SetControlValue(string runtimeId, string text, string windowRuntimeId)
    {
        try {
            using var automation = new UIA3Automation();
            var c = FindControlById(automation, runtimeId, windowRuntimeId);
            if (c == null)
                return "control not found: " + runtimeId;
            if (!c.Patterns.Value.IsSupported)
                return "the control does not support setting a value";
            if (c.Patterns.Value.Pattern.IsReadOnly.ValueOrDefault)
                return "the control is read only";
            c.Patterns.Value.Pattern.SetValue(text ?? string.Empty);
            return null;
        }
        catch (Exception ex) {
            return "set control value failed: " + ex.Message;
        }
    }

    // Runs one action on a control: invoke, focus, toggle, expand, collapse or select.
    // Returns null on success or an error message. Never throws.
    public static string? ControlAction(string runtimeId, string action, string windowRuntimeId)
    {
        try {
            using var automation = new UIA3Automation();
            var c = FindControlById(automation, runtimeId, windowRuntimeId);
            if (c == null)
                return "control not found: " + runtimeId;
            switch ((action ?? string.Empty).Trim().ToLowerInvariant()) {
                case "invoke":
                    if (!c.Patterns.Invoke.IsSupported)
                        return "the control does not support invoke";
                    c.Patterns.Invoke.Pattern.Invoke();
                    break;
                case "focus":
                    c.Focus();
                    break;
                case "toggle":
                    if (!c.Patterns.Toggle.IsSupported)
                        return "the control does not support toggle";
                    c.Patterns.Toggle.Pattern.Toggle();
                    break;
                case "expand":
                    if (!c.Patterns.ExpandCollapse.IsSupported)
                        return "the control does not support expand";
                    c.Patterns.ExpandCollapse.Pattern.Expand();
                    break;
                case "collapse":
                    if (!c.Patterns.ExpandCollapse.IsSupported)
                        return "the control does not support collapse";
                    c.Patterns.ExpandCollapse.Pattern.Collapse();
                    break;
                case "select":
                    if (!c.Patterns.SelectionItem.IsSupported)
                        return "the control does not support select";
                    c.Patterns.SelectionItem.Pattern.Select();
                    break;
                default:
                    return "unknown action: " + action;
            }
            return null;
        }
        catch (Exception ex) {
            return "control action failed: " + ex.Message;
        }
    }

    // Captures the primary monitor once with Windows.Graphics.Capture and saves it as a PNG file
    // (physical pixels). Returns null on success or an error message; never throws.
    public static string? CapturePrimaryScreen(string filePath)
    {
        if (string.IsNullOrWhiteSpace(filePath))
            return "path is empty";
        try {
            return CapturePrimaryMonitor(filePath);
        }
        catch (Exception ex) {
            return "screen capture failed: " + ex.Message;
        }
    }

    private static string? CapturePrimaryMonitor(string filePath)
    {
        // WinRT needs an initialized apartment on the calling thread. The result is ignored on
        // purpose: S_FALSE or RPC_E_CHANGED_MODE mean the thread was already initialized.
        Native.RoInitialize(1);
        string? directory = Path.GetDirectoryName(Path.GetFullPath(filePath));
        if (!string.IsNullOrEmpty(directory))
            Directory.CreateDirectory(directory);

        int hr = Native.D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out IntPtr device, out int featureLevel, out IntPtr context);
        if (hr < 0)
            return "D3D11CreateDevice failed: 0x" + hr.ToString("X8");
        try {
            Guid iidDxgiDevice = IIDs.IDXGIDevice;
            hr = Marshal.QueryInterface(device, in iidDxgiDevice, out IntPtr dxgiDevice);
            if (hr < 0)
                return "IDXGIDevice not available: 0x" + hr.ToString("X8");
            hr = Native.CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice, out IntPtr deviceAbi);
            Marshal.Release(dxgiDevice);
            if (hr < 0)
                return "CreateDirect3D11DeviceFromDXGIDevice failed: 0x" + hr.ToString("X8");
            // FromAbi takes its own references (measured: 1 before, 3 after), so the reference
            // returned by CreateDirect3D11DeviceFromDXGIDevice is released here.
            IDirect3DDevice captureDevice = WinRT.MarshalInterface<IDirect3DDevice>.FromAbi(deviceAbi);
            Marshal.Release(deviceAbi);
            return CaptureItem(captureDevice, device, context, filePath);
        }
        finally {
            Marshal.Release(context);
            Marshal.Release(device);
        }
    }

    private static string? CaptureItem(IDirect3DDevice captureDevice, IntPtr device, IntPtr context, string filePath)
    {
        // Capture item of the primary monitor through IGraphicsCaptureItemInterop
        // (interface id and slot order from Windows.Graphics.Capture.Interop.h).
        IntPtr monitor = Native.MonitorFromPoint(new POINT(), 1);
        const string classNameText = "Windows.Graphics.Capture.GraphicsCaptureItem";
        int hr = Native.WindowsCreateString(classNameText, classNameText.Length, out IntPtr className);
        if (hr < 0)
            return "WindowsCreateString failed: 0x" + hr.ToString("X8");
        Guid iidInterop = IIDs.IGraphicsCaptureItemInterop;
        hr = Native.RoGetActivationFactory(className, ref iidInterop, out IntPtr factory);
        Native.WindowsDeleteString(className);
        if (hr < 0)
            return "GraphicsCaptureItem factory not available: 0x" + hr.ToString("X8");
        try {
            IntPtr vtable = Marshal.ReadIntPtr(factory);
            var createForMonitor = Marshal.GetDelegateForFunctionPointer<CreateForMonitorDelegate>(Marshal.ReadIntPtr(vtable, 4 * IntPtr.Size));
            Guid iidItem = IIDs.IGraphicsCaptureItem;
            hr = createForMonitor(factory, monitor, ref iidItem, out IntPtr itemAbi);
            if (hr < 0)
                return "CreateForMonitor failed: 0x" + hr.ToString("X8");
            // FromAbi takes its own references (measured: 1 before, 3 after), so the reference
            // returned by CreateForMonitor is released here.
            GraphicsCaptureItem item = WinRT.MarshalInterface<GraphicsCaptureItem>.FromAbi(itemAbi);
            Marshal.Release(itemAbi);
            return CaptureFrame(captureDevice, device, context, item, filePath);
        }
        finally {
            Marshal.Release(factory);
        }
    }

    private static string? CaptureFrame(IDirect3DDevice captureDevice, IntPtr device, IntPtr context, GraphicsCaptureItem item, string filePath)
    {
        int width = item.Size.Width;
        int height = item.Size.Height;
        // The frame pool is free threaded, so no dispatcher thread is needed.
        using Direct3D11CaptureFramePool pool = Direct3D11CaptureFramePool.CreateFreeThreaded(captureDevice, DirectXPixelFormat.B8G8R8A8UIntNormalized, 1, new Windows.Graphics.SizeInt32(width, height));
        using GraphicsCaptureSession session = pool.CreateCaptureSession(item);
        ManualResetEventSlim ready = new ManualResetEventSlim(false);
        pool.FrameArrived += (s, e) => ready.Set();
        session.StartCapture();
        // A new frame only arrives when the screen content changes, so the first frame is used.
        if (!ready.Wait(5000))
            return "no frame arrived within 5 seconds";
        using Direct3D11CaptureFrame frame = pool.TryGetNextFrame();
        using IDirect3DSurface surface = frame.Surface;
        return SaveFrameAsPng(device, context, surface, filePath);
    }

    private static string? SaveFrameAsPng(IntPtr device, IntPtr context, IDirect3DSurface surface, string filePath)
    {
        IntPtr surfaceAbi = ((WinRT.IWinRTObject)surface).NativeObject.ThisPtr;
        Guid iidAccess = IIDs.IDirect3DDxgiInterfaceAccess;
        int hr = Marshal.QueryInterface(surfaceAbi, in iidAccess, out IntPtr access);
        if (hr < 0)
            return "IDirect3DDxgiInterfaceAccess not available: 0x" + hr.ToString("X8");
        try {
            IntPtr accessVtable = Marshal.ReadIntPtr(access);
            var getInterface = Marshal.GetDelegateForFunctionPointer<GetInterfaceDelegate>(Marshal.ReadIntPtr(accessVtable, 3 * IntPtr.Size));
            Guid iidTexture = IIDs.ID3D11Texture2D;
            hr = getInterface(access, ref iidTexture, out IntPtr texture);
            if (hr < 0)
                return "ID3D11Texture2D not available: 0x" + hr.ToString("X8");
            try {
                IntPtr textureVtable = Marshal.ReadIntPtr(texture);
                var getDesc = Marshal.GetDelegateForFunctionPointer<GetDescDelegate>(Marshal.ReadIntPtr(textureVtable, 10 * IntPtr.Size));
                Tex2DDesc desc = new Tex2DDesc();
                getDesc(texture, ref desc);
                const int bgra8Format = 87;
                if (desc.Format != bgra8Format || desc.ArraySize != 1)
                    return "unexpected frame texture (format " + desc.Format + ", array " + desc.ArraySize + ")";

                // Copy the GPU texture into a CPU readable staging texture
                // (D3D11_USAGE_STAGING = 3, D3D11_CPU_ACCESS_READ = 0x20000).
                Tex2DDesc stagingDesc = new Tex2DDesc();
                stagingDesc.Width = desc.Width;
                stagingDesc.Height = desc.Height;
                stagingDesc.MipLevels = 1;
                stagingDesc.ArraySize = 1;
                stagingDesc.Format = desc.Format;
                stagingDesc.SampleCount = 1;
                stagingDesc.SampleQuality = 0;
                stagingDesc.Usage = 3;
                stagingDesc.BindFlags = 0;
                stagingDesc.CPUAccessFlags = 0x20000;
                stagingDesc.MiscFlags = 0;
                var createTexture2D = Marshal.GetDelegateForFunctionPointer<CreateTexture2DDelegate>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(device), 5 * IntPtr.Size));
                hr = createTexture2D(device, ref stagingDesc, IntPtr.Zero, out IntPtr staging);
                if (hr < 0)
                    return "CreateTexture2D (staging texture) failed: 0x" + hr.ToString("X8");
                try {
                    IntPtr contextVtable = Marshal.ReadIntPtr(context);
                    var copyResource = Marshal.GetDelegateForFunctionPointer<CopyResourceDelegate>(Marshal.ReadIntPtr(contextVtable, 47 * IntPtr.Size));
                    copyResource(context, staging, texture);
                    var map = Marshal.GetDelegateForFunctionPointer<MapDelegate>(Marshal.ReadIntPtr(contextVtable, 14 * IntPtr.Size));
                    hr = map(context, staging, 0, 1, 0, out MappedSubresource mapped);
                    if (hr < 0)
                        return "Map failed: 0x" + hr.ToString("X8");
                    try {
                        int width = (int)desc.Width;
                        int height = (int)desc.Height;
                        byte[] pixels = new byte[(ulong)mapped.RowPitch * (ulong)height];
                        Marshal.Copy(mapped.Data, pixels, 0, pixels.Length);
                        // Drop the row padding so the pixels form a tight BGRA block.
                        byte[] tight = new byte[width * height * 4];
                        for (int row = 0; row < height; row++)
                            System.Buffer.BlockCopy(pixels, (int)(row * (long)mapped.RowPitch), tight, row * width * 4, width * 4);
                        SavePng(tight, width, height, filePath);
                        return null;
                    }
                    finally {
                        var unmap = Marshal.GetDelegateForFunctionPointer<UnmapDelegate>(Marshal.ReadIntPtr(contextVtable, 15 * IntPtr.Size));
                        unmap(context, staging, 0);
                    }
                }
                finally {
                    Marshal.Release(staging);
                }
            }
            finally {
                Marshal.Release(texture);
            }
        }
        finally {
            Marshal.Release(access);
        }
    }

    // A screenshot is opaque, so the alpha channel of the frame is ignored.
    private static void SavePng(byte[] bgraPixels, int width, int height, string filePath)
    {
        IBuffer buffer = bgraPixels.AsBuffer();
        using SoftwareBitmap bitmap = SoftwareBitmap.CreateCopyFromBuffer(buffer, BitmapPixelFormat.Bgra8, width, height, BitmapAlphaMode.Ignore);
        using FileStream fileStream = File.Open(filePath, FileMode.Create, FileAccess.Write);
        using IRandomAccessStream stream = fileStream.AsRandomAccessStream();
        BitmapEncoder encoder = BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream).AsTask().GetAwaiter().GetResult();
        encoder.SetSoftwareBitmap(bitmap);
        encoder.FlushAsync().AsTask().GetAwaiter().GetResult();
    }

    // Native declarations for Windows.Graphics.Capture and Direct3D11 (ids and vtable slots
    // verified against the Windows Kits 10.0.28000.0 headers).
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateForMonitorDelegate(IntPtr self, IntPtr monitor, ref Guid iid, out IntPtr item);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetInterfaceDelegate(IntPtr self, ref Guid iid, out IntPtr obj);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void GetDescDelegate(IntPtr self, ref Tex2DDesc desc);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateTexture2DDelegate(IntPtr self, ref Tex2DDesc desc, IntPtr shared, out IntPtr texture);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void CopyResourceDelegate(IntPtr self, IntPtr dst, IntPtr src);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int MapDelegate(IntPtr self, IntPtr resource, uint subresource, int type, uint flags, out MappedSubresource mapped);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void UnmapDelegate(IntPtr self, IntPtr resource, uint subresource);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X, Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Tex2DDesc
    {
        public uint Width, Height, MipLevels, ArraySize;
        public int Format;
        public uint SampleCount, SampleQuality;
        public int Usage, BindFlags, CPUAccessFlags, MiscFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MappedSubresource
    {
        public IntPtr Data;
        public uint RowPitch, DepthPitch;
    }

    private static class IIDs
    {
        public static readonly Guid IDXGIDevice = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
        public static readonly Guid IGraphicsCaptureItemInterop = new Guid("3628e81b-3cac-4c60-b7f4-23ce0e0c3356");
        public static readonly Guid IGraphicsCaptureItem = new Guid("79c3f95b-31f7-4ec2-a464-632ef5d30760");
        public static readonly Guid IDirect3DDxgiInterfaceAccess = new Guid("a9b3d012-3df2-4ee3-b8d1-8695f457d3c1");
        public static readonly Guid ID3D11Texture2D = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
    }

    private static class Native
    {
        [DllImport("d3d11.dll")]
        internal static extern int D3D11CreateDevice(IntPtr pAdapter, int driverType, IntPtr software, int flags,
            IntPtr pFeatureLevels, int featureLevels, int sdkVersion, out IntPtr ppDevice, out int pFeatureLevel, out IntPtr ppImmediateContext);

        [DllImport("d3d11.dll")]
        internal static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr ppDevice);

        [DllImport("user32.dll")]
        internal static extern IntPtr MonitorFromPoint(POINT pt, int flags);

        [DllImport("combase.dll")]
        internal static extern int RoInitialize(int initType);

        [DllImport("combase.dll", CharSet = CharSet.Unicode)]
        internal static extern int WindowsCreateString(string source, int length, out IntPtr handle);

        [DllImport("combase.dll")]
        internal static extern int WindowsDeleteString(IntPtr handle);

        [DllImport("combase.dll")]
        internal static extern int RoGetActivationFactory(IntPtr className, ref Guid iid, out IntPtr factory);
    }
}
