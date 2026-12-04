using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

namespace AgentCore.Core
{
    /// <summary>
    /// Screen capture on macOS with ScreenCaptureKit (SCScreenshotManager, macOS 14 and later).
    /// The framework has no managed binding, so the Objective-C runtime is called through P/Invoke.
    /// Compiled into AgentCore and only called when OperatingSystem.IsMacOS() is true.
    /// </summary>
    internal static class DesktopMacCapture
    {
        private const string LibSystem = "/usr/lib/libSystem.B.dylib";
        private const string LibObjc = "/usr/lib/libobjc.A.dylib";
        private const string CoreFoundationLib = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
        private const string CoreGraphicsLib = "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics";
        private const string ImageIOLib = "/System/Library/Frameworks/ImageIO.framework/ImageIO";
        private const string ScreenCaptureKitLib = "/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit";
        private const int RtldLazy = 1;
        private const int Utf8Encoding = 0x08000100;
        private const int BlockIsGlobal = 1 << 28;
        private const int CaptureResolutionBest = 3;
        private static readonly TimeSpan WaitTimeout = TimeSpan.FromSeconds(10);

        // Block literal: the block header followed by the captured context pointer.
        [StructLayout(LayoutKind.Sequential)]
        private struct BlockLiteral
        {
            public IntPtr Class;
            public int Flags;
            public int Reserved;
            public IntPtr Invoke;
            public IntPtr Descriptor;
            public IntPtr Context;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BlockDescriptor
        {
            public nuint Reserved;
            public nuint Size;
        }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void ContentHandler(IntPtr block, IntPtr content, IntPtr error);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void CaptureHandler(IntPtr block, IntPtr image, IntPtr error);

        // Result of one asynchronous ScreenCaptureKit call; the handlers run on a system queue.
        private sealed class CallState
        {
            public readonly TaskCompletionSource<bool> Done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            public IntPtr Value;
            public string? Error;
            public bool Closed;
        }

        private static readonly ContentHandler m_ContentHandler = OnContent;
        private static readonly CaptureHandler m_CaptureHandler = OnCaptured;
        private static readonly object m_Lock = new object();
        private static IntPtr s_BlockClass;
        private static IntPtr s_ContentDescriptor;
        private static IntPtr s_CaptureDescriptor;

        /// <summary>Declarations of the native functions.</summary>
        private static class Native
        {
            [DllImport(LibSystem)]
            public static extern IntPtr dlopen(string path, int mode);

            [DllImport(LibSystem)]
            public static extern IntPtr dlsym(IntPtr handle, string symbol);

            [DllImport(LibObjc)]
            public static extern IntPtr objc_getClass(string name);

            [DllImport(LibObjc)]
            public static extern IntPtr sel_registerName(string name);

            [DllImport(LibObjc)]
            public static extern IntPtr objc_retain(IntPtr obj);

            [DllImport(LibObjc)]
            public static extern void objc_release(IntPtr obj);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern IntPtr Send(IntPtr receiver, IntPtr selector);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern IntPtr Send(IntPtr receiver, IntPtr selector, IntPtr arg);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern IntPtr Send(IntPtr receiver, IntPtr selector, IntPtr arg1, IntPtr arg2);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern IntPtr Send(IntPtr receiver, IntPtr selector, long arg1, long arg2);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern void Send(IntPtr receiver, IntPtr selector, long arg);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern void Send(IntPtr receiver, IntPtr selector, byte arg);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern void Send(IntPtr receiver, IntPtr selector, ref BlockLiteral block);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern void Send(IntPtr receiver, IntPtr selector, IntPtr arg1, IntPtr arg2, ref BlockLiteral block);

            [DllImport(LibObjc, EntryPoint = "objc_msgSend")]
            public static extern uint SendUint(IntPtr receiver, IntPtr selector);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFRetain(IntPtr value);

            [DllImport(CoreFoundationLib)]
            public static extern void CFRelease(IntPtr value);

            [DllImport(CoreFoundationLib)]
            public static extern nint CFArrayGetCount(IntPtr array);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFArrayGetValueAtIndex(IntPtr array, nint index);

            [DllImport(CoreFoundationLib, CharSet = CharSet.Ansi)]
            public static extern IntPtr CFStringCreateWithCString(IntPtr allocator, string cString, int encoding);

            [DllImport(CoreFoundationLib)]
            public static extern IntPtr CFURLCreateFromFileSystemRepresentation(IntPtr allocator, byte[] buffer, long bufferLength, byte isDirectory);

            [DllImport(CoreGraphicsLib)]
            public static extern byte CGPreflightScreenCaptureAccess();

            [DllImport(CoreGraphicsLib)]
            public static extern uint CGMainDisplayID();

            [DllImport(CoreGraphicsLib)]
            public static extern IntPtr CGDisplayCopyDisplayMode(uint display);

            [DllImport(CoreGraphicsLib)]
            public static extern nuint CGDisplayModeGetPixelWidth(IntPtr mode);

            [DllImport(CoreGraphicsLib)]
            public static extern nuint CGDisplayModeGetPixelHeight(IntPtr mode);

            [DllImport(CoreGraphicsLib)]
            public static extern void CGDisplayModeRelease(IntPtr mode);

            [DllImport(ImageIOLib)]
            public static extern IntPtr CGImageDestinationCreateWithURL(IntPtr url, IntPtr type, nuint count, IntPtr options);

            [DllImport(ImageIOLib)]
            public static extern void CGImageDestinationAddImage(IntPtr destination, IntPtr image, IntPtr properties);

            [DllImport(ImageIOLib)]
            public static extern byte CGImageDestinationFinalize(IntPtr destination);
        }

        // Captures the primary monitor into a PNG file (physical pixels, no mouse pointer).
        // Returns null on success or an error message; never throws.
        public static string? CapturePrimaryScreen(string filePath)
        {
            try {
                return CapturePrimaryMonitor(filePath);
            }
            catch (Exception ex) {
                return "screen capture failed: " + ex.Message;
            }
        }

        private static string? CapturePrimaryMonitor(string filePath)
        {
            if (!OperatingSystem.IsMacOSVersionAtLeast(14, 0))
                return "screen capture on macOS needs macOS 14 or later (ScreenCaptureKit SCScreenshotManager)";
            if (Native.CGPreflightScreenCaptureAccess() == 0)
                return "screen recording permission is not granted to the host process (System Settings > Privacy & Security > Screen Recording)";
            string? err = EnsureRuntime();
            if (err != null)
                return err;
            uint displayId = Native.CGMainDisplayID();

            // Step 1: the shareable content holds the SCDisplay objects; there is no other way to get one.
            CallState contentState = new CallState();
            GCHandle contentHandle = GCHandle.Alloc(contentState);
            BlockLiteral contentBlock = CreateBlock(s_ContentDescriptor, m_ContentHandler, GCHandle.ToIntPtr(contentHandle));
            Native.Send(Native.objc_getClass("SCShareableContent"), Sel("getShareableContentWithCompletionHandler:"), ref contentBlock);
            err = Wait(contentState, contentHandle);
            if (err != null)
                return err;
            IntPtr content = contentState.Value;
            if (content == IntPtr.Zero)
                return "ScreenCaptureKit returned no shareable content";
            try {
                IntPtr display = FindDisplay(content, displayId);
                if (display == IntPtr.Zero)
                    return "the primary display was not listed by ScreenCaptureKit";

                // Step 2: the output size is the native pixel size of the display, so a Retina display
                // gives a picture with twice the point size.
                nuint pixelWidth;
                nuint pixelHeight;
                err = GetPixelSize(displayId, out pixelWidth, out pixelHeight);
                if (err != null)
                    return err;
                IntPtr filter = Native.Send(Native.Send(Native.objc_getClass("SCContentFilter"), Sel("alloc")), Sel("initWithDisplay:excludingWindows:"), display, IntPtr.Zero);
                if (filter == IntPtr.Zero)
                    return "cannot create the content filter";
                Native.Send(filter, Sel("autorelease"));
                IntPtr configuration = Native.Send(Native.Send(Native.objc_getClass("SCStreamConfiguration"), Sel("alloc")), Sel("initWithWidth:height:"), (long)pixelWidth, (long)pixelHeight);
                if (configuration == IntPtr.Zero)
                    return "cannot create the stream configuration";
                Native.Send(configuration, Sel("autorelease"));
                Native.Send(configuration, Sel("setCaptureResolution:"), (long)CaptureResolutionBest);
                Native.Send(configuration, Sel("setShowsCursor:"), (byte)0);

                // Step 3: capture one image.
                CallState imageState = new CallState();
                GCHandle imageHandle = GCHandle.Alloc(imageState);
                BlockLiteral imageBlock = CreateBlock(s_CaptureDescriptor, m_CaptureHandler, GCHandle.ToIntPtr(imageHandle));
                Native.Send(Native.objc_getClass("SCScreenshotManager"), Sel("captureImageWithContentFilter:configuration:completionHandler:"), filter, configuration, ref imageBlock);
                err = Wait(imageState, imageHandle);
                if (err != null)
                    return err;
                IntPtr image = imageState.Value;
                if (image == IntPtr.Zero)
                    return "ScreenCaptureKit returned no image";
                try {
                    return WritePng(image, filePath);
                }
                finally {
                    Native.CFRelease(image);
                }
            }
            finally {
                Native.objc_release(content);
            }
        }

        // Reads the native pixel size of a display through its current display mode.
        private static string? GetPixelSize(uint displayId, out nuint pixelWidth, out nuint pixelHeight)
        {
            pixelWidth = 0;
            pixelHeight = 0;
            IntPtr mode = Native.CGDisplayCopyDisplayMode(displayId);
            if (mode == IntPtr.Zero)
                return "cannot read the display mode of the primary display";
            try {
                pixelWidth = Native.CGDisplayModeGetPixelWidth(mode);
                pixelHeight = Native.CGDisplayModeGetPixelHeight(mode);
            }
            finally {
                Native.CGDisplayModeRelease(mode);
            }
            if (pixelWidth == 0 || pixelHeight == 0)
                return "cannot read the pixel size of the primary display";
            return null;
        }

        // Returns the display with the given id, or the first listed display as a fallback.
        private static IntPtr FindDisplay(IntPtr content, uint displayId)
        {
            IntPtr displays = Native.Send(content, Sel("displays"));
            if (displays == IntPtr.Zero)
                return IntPtr.Zero;
            nint count = Native.CFArrayGetCount(displays);
            IntPtr first = IntPtr.Zero;
            for (nint i = 0; i < count; i++) {
                IntPtr display = Native.CFArrayGetValueAtIndex(displays, i);
                if (display == IntPtr.Zero)
                    continue;
                if (Native.SendUint(display, Sel("displayID")) == displayId)
                    return display;
                if (first == IntPtr.Zero)
                    first = display;
            }
            return first;
        }

        // Saves a CGImage as a PNG file through ImageIO.
        private static string? WritePng(IntPtr image, string filePath)
        {
            byte[] pathBytes = Encoding.UTF8.GetBytes(filePath);
            IntPtr url = Native.CFURLCreateFromFileSystemRepresentation(IntPtr.Zero, pathBytes, pathBytes.Length, 0);
            if (url == IntPtr.Zero)
                return "cannot build the file URL of " + filePath;
            try {
                IntPtr type = Native.CFStringCreateWithCString(IntPtr.Zero, "public.png", Utf8Encoding);
                if (type == IntPtr.Zero)
                    return "cannot create the PNG type identifier";
                try {
                    IntPtr destination = Native.CGImageDestinationCreateWithURL(url, type, 1, IntPtr.Zero);
                    if (destination == IntPtr.Zero)
                        return "cannot create the PNG file " + filePath;
                    try {
                        Native.CGImageDestinationAddImage(destination, image, IntPtr.Zero);
                        return Native.CGImageDestinationFinalize(destination) == 0 ? "writing the PNG file failed: " + filePath : null;
                    }
                    finally {
                        Native.CFRelease(destination);
                    }
                }
                finally {
                    Native.CFRelease(type);
                }
            }
            finally {
                Native.CFRelease(url);
            }
        }

        // Loads the runtime pieces once: the block class, two block descriptors and the framework.
        private static string? EnsureRuntime()
        {
            lock (m_Lock) {
                if (s_CaptureDescriptor != IntPtr.Zero)
                    return null;
                IntPtr objc = Native.dlopen(LibObjc, RtldLazy);
                if (objc == IntPtr.Zero)
                    return "cannot load the Objective-C runtime";
                s_BlockClass = Native.dlsym(objc, "_NSConcreteGlobalBlock");
                if (s_BlockClass == IntPtr.Zero)
                    return "_NSConcreteGlobalBlock was not found in the Objective-C runtime";
                s_ContentDescriptor = CreateDescriptor();
                s_CaptureDescriptor = CreateDescriptor();
                if (Native.dlopen(ScreenCaptureKitLib, RtldLazy) == IntPtr.Zero)
                    return "cannot load ScreenCaptureKit";
                if (Native.objc_getClass("SCScreenshotManager") == IntPtr.Zero)
                    return "SCScreenshotManager is not available on this system";
                return null;
            }
        }

        private static IntPtr CreateDescriptor()
        {
            IntPtr memory = Marshal.AllocHGlobal(Marshal.SizeOf<BlockDescriptor>());
            Marshal.StructureToPtr(new BlockDescriptor { Reserved = 0, Size = (nuint)Marshal.SizeOf<BlockLiteral>() }, memory, false);
            return memory;
        }

        // Builds a global block literal that calls the handler with the context pointer.
        private static BlockLiteral CreateBlock(IntPtr descriptor, Delegate handler, IntPtr context)
        {
            return new BlockLiteral {
                Class = s_BlockClass,
                Flags = BlockIsGlobal,
                Reserved = 0,
                Invoke = Marshal.GetFunctionPointerForDelegate(handler),
                Descriptor = descriptor,
                Context = context
            };
        }

        // Returns the state behind a block, or null when the block carries no context.
        private static CallState? GetState(IntPtr block)
        {
            IntPtr context = Marshal.ReadIntPtr(block, Marshal.SizeOf<BlockLiteral>() - IntPtr.Size);
            return context == IntPtr.Zero ? null : GCHandle.FromIntPtr(context).Target as CallState;
        }

        // Waits for a completion handler. Returns the error it reported, or a timeout message.
        private static string? Wait(CallState state, GCHandle handle)
        {
            if (!state.Done.Task.Wait(WaitTimeout)) {
                lock (state) {
                    state.Closed = true; // a late callback ignores the state, so the handle stays allocated
                }
                return "ScreenCaptureKit did not answer within 10 seconds";
            }
            handle.Free();
            return state.Error;
        }

        private static void OnContent(IntPtr block, IntPtr content, IntPtr error)
        {
            CallState? state = GetState(block);
            if (state == null)
                return;
            lock (state) {
                if (state.Closed)
                    return;
                if (error != IntPtr.Zero)
                    state.Error = "cannot list the displays: " + DescribeError(error);
                else if (content != IntPtr.Zero)
                    state.Value = Native.objc_retain(content); // kept until the content filter exists
                state.Done.TrySetResult(true);
            }
        }

        private static void OnCaptured(IntPtr block, IntPtr image, IntPtr error)
        {
            CallState? state = GetState(block);
            if (state == null)
                return;
            lock (state) {
                if (state.Closed)
                    return;
                if (error != IntPtr.Zero)
                    state.Error = "ScreenCaptureKit could not capture the display: " + DescribeError(error);
                else if (image != IntPtr.Zero)
                    state.Value = Native.CFRetain(image); // kept until the PNG file is written
                else
                    state.Error = "ScreenCaptureKit returned no image and no error";
                state.Done.TrySetResult(true);
            }
        }

        // Returns the localized description of an NSError, or a fallback text.
        private static string DescribeError(IntPtr error)
        {
            IntPtr text = Native.Send(Native.Send(error, Sel("localizedDescription")), Sel("UTF8String"));
            string? description = text == IntPtr.Zero ? null : Marshal.PtrToStringUTF8(text);
            return string.IsNullOrEmpty(description) ? "unknown error" : description;
        }

        private static IntPtr Sel(string name)
        {
            return Native.sel_registerName(name);
        }
    }
}
