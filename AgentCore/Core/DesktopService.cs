using System;
using System.Collections.Generic;
using System.Threading;
using SharpHook.Data;
using SharpHook.Simulation;
using System.IO;
using System.Runtime.InteropServices;

namespace AgentCore.Core
{
    /// <summary>
    /// Desktop mouse/keyboard simulation shared by all platforms, backed by SharpHook.
    /// Public methods return null on success or an error message on failure; bad arguments
    /// never throw (a missing native library still throws from the Instance getter).
    /// </summary>
    public sealed class DesktopService : IDisposable
    {
        private const int ClickDelayMs = 30;

        private static DesktopService? m_Instance;
        private static readonly object m_InstanceLock = new object();

        public static DesktopService Instance
        {
            get {
                lock (m_InstanceLock) {
                    m_Instance ??= new DesktopService();
                    return m_Instance;
                }
            }
        }

        // SharpHook recommends reusing one simulator; it is kept for the process lifetime.
        private readonly EventSimulator m_Simulator;
        private readonly object m_SimulatorLock = new object();

        private DesktopService()
        {
            PreloadNativeLibrary();
            m_Simulator = EventSimulator.Create("AgentCore", null);
        }

        // The host may load AgentCore.dll without a file location, so the runtime cannot infer
        // runtimes/<rid>/native; load the SharpHook native library explicitly before first use.
        private static void PreloadNativeLibrary()
        {
            try {
                string? dir = NativeLibraryLoader.GetAgentCoreDir();
                if (string.IsNullOrEmpty(dir))
                    return;
                string nativeDir = Path.Combine(dir, "runtimes", NativeLibraryLoader.GetRuntimeIdentifier(), "native");
                string lib = Path.Combine(nativeDir, NativeLibraryLoader.GetNativeLibraryFileName("uiohook"));
                if (File.Exists(lib))
                    NativeLibrary.Load(lib);
            }
            catch {
                // A missing native library is reported by the simulator creation below.
            }
        }

        // Key name aliases (after removing '_' and '-', lowercased) to KeyCode suffix
        // candidates after "Vc"; several candidates cover the platform naming variants.
        private static readonly Dictionary<string, string> KeyAliases = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
            { "ctrl", "LeftControl|ControlL|LeftCtrl" }, { "control", "LeftControl|ControlL|LeftCtrl" }, { "lctrl", "LeftControl|ControlL|LeftCtrl" }, { "rctrl", "RightControl|ControlR|RightCtrl" },
            { "shift", "LeftShift|ShiftL|LeftShift" }, { "lshift", "LeftShift|ShiftL|LeftShift" }, { "rshift", "RightShift|ShiftR|RightShift" },
            { "alt", "LeftAlt|AltL|LeftAlt" }, { "option", "LeftAlt|AltL|LeftAlt" }, { "lalt", "LeftAlt|AltL|LeftAlt" }, { "ralt", "RightAlt|AltR|RightAlt" },
            { "win", "LeftMeta|MetaL|LeftMeta" }, { "cmd", "LeftMeta|MetaL|LeftMeta" }, { "command", "LeftMeta|MetaL|LeftMeta" }, { "meta", "LeftMeta|MetaL|LeftMeta" },
            { "lmeta", "LeftMeta|MetaL|LeftMeta" }, { "rmeta", "RightMeta|MetaR|RightMeta" }, { "super", "LeftMeta|MetaL|LeftMeta" },
            { "esc", "Escape" }, { "return", "Enter" }, { "del", "Delete" }, { "bksp", "Backspace" },
            { "pgup", "PageUp" }, { "pgdn", "PageDown" }, { "pageup", "PageUp" }, { "pagedown", "PageDown" },
            { "capslock", "CapsLock" }, { "numlock", "NumLock" }, { "scrolllock", "ScrollLock" }, { "printscreen", "PrintScreen" },
        };

        private static bool TryGetKeyCode(string name, out KeyCode key)
        {
            key = default;
            if (string.IsNullOrWhiteSpace(name))
                return false;
            string norm = name.Trim().ToLowerInvariant().Replace("_", string.Empty).Replace("-", string.Empty);
            string[] candidates;
            if (KeyAliases.TryGetValue(norm, out string? suffix)) {
                candidates = (suffix ?? string.Empty).Split('|');
            }
            else {
                // Single word: "f5" -> "F5", "a" -> "A", "tab" -> "Tab".
                string pascal = norm.Length > 0 ? char.ToUpperInvariant(norm[0]) + norm.Substring(1).ToLowerInvariant() : string.Empty;
                candidates = new[] { pascal };
            }
            foreach (string c in candidates) {
                if (c.Length > 0 && Enum.TryParse<KeyCode>("Vc" + c, false, out key))
                    return true;
            }
            return false;
        }

        private static bool TryGetMouseButton(string name, out MouseButton button)
        {
            switch ((name ?? string.Empty).Trim().ToLowerInvariant()) {
                case "":
                case "left":
                    button = MouseButton.Button1;
                    return true;
                case "right":
                    button = MouseButton.Button2;
                    return true;
                case "middle":
                    button = MouseButton.Button3;
                    return true;
                default:
                    button = default;
                    return false;
            }
        }

        // SharpHook mouse coordinates are 16-bit signed integers.
        private static bool CheckCoord(int x, int y, out short sx, out short sy)
        {
            sx = 0;
            sy = 0;
            if (x < short.MinValue || x > short.MaxValue || y < short.MinValue || y > short.MaxValue)
                return false;
            sx = (short)x;
            sy = (short)y;
            return true;
        }

        public string? MoveMouse(int x, int y)
        {
            if (!CheckCoord(x, y, out short sx, out short sy))
                return "coordinates out of range (" + x + ", " + y + ")";
            lock (m_SimulatorLock) {
                m_Simulator.SimulateMouseMovement(sx, sy);
            }
            return null;
        }

        public string? Click(int x, int y, string buttonName, int clickCount)
        {
            if (!TryGetMouseButton(buttonName, out MouseButton button))
                return "unknown mouse button '" + buttonName + "' (expected left, right or middle)";
            if (!CheckCoord(x, y, out short sx, out short sy))
                return "coordinates out of range (" + x + ", " + y + ")";
            if (clickCount < 1)
                clickCount = 1;
            if (clickCount > 10)
                clickCount = 10;
            lock (m_SimulatorLock) {
                m_Simulator.SimulateMouseMovement(sx, sy);
                Thread.Sleep(ClickDelayMs);
                for (int i = 0; i < clickCount; i++) {
                    m_Simulator.SimulateMousePress(sx, sy, button);
                    Thread.Sleep(ClickDelayMs);
                    m_Simulator.SimulateMouseRelease(sx, sy, button);
                    Thread.Sleep(ClickDelayMs);
                }
            }
            return null;
        }

        public string? Drag(int x1, int y1, int x2, int y2, string buttonName, int durationMs)
        {
            if (!TryGetMouseButton(buttonName, out MouseButton button))
                return "unknown mouse button '" + buttonName + "' (expected left, right or middle)";
            if (!CheckCoord(x1, y1, out short sx1, out short sy1) || !CheckCoord(x2, y2, out short sx2, out short sy2))
                return "coordinates out of range (" + x1 + ", " + y1 + ") -> (" + x2 + ", " + y2 + ")";
            if (durationMs < 0)
                durationMs = 0;
            const int steps = 20;
            int stepDelay = durationMs / steps;
            lock (m_SimulatorLock) {
                m_Simulator.SimulateMouseMovement(sx1, sy1);
                Thread.Sleep(ClickDelayMs);
                m_Simulator.SimulateMousePress(sx1, sy1, button);
                Thread.Sleep(ClickDelayMs);
                for (int i = 1; i <= steps; i++) {
                    short cx = (short)Math.Round(sx1 + (sx2 - sx1) * (double)i / steps);
                    short cy = (short)Math.Round(sy1 + (sy2 - sy1) * (double)i / steps);
                    m_Simulator.SimulateMouseMovement(cx, cy);
                    if (stepDelay > 0)
                        Thread.Sleep(stepDelay);
                }
                Thread.Sleep(ClickDelayMs);
                m_Simulator.SimulateMouseRelease(sx2, sy2, button);
            }
            return null;
        }

        // amount is in wheel notches: positive scrolls up (or left), negative scrolls down (or right).
        public string? Scroll(int x, int y, int amount, string direction)
        {
            MouseWheelScrollDirection dir;
            switch ((direction ?? string.Empty).Trim().ToLowerInvariant()) {
                case "":
                case "vertical":
                    dir = MouseWheelScrollDirection.Vertical;
                    break;
                case "horizontal":
                    dir = MouseWheelScrollDirection.Horizontal;
                    break;
                default:
                    return "unknown scroll direction '" + direction + "' (expected vertical or horizontal)";
            }
            if (!CheckCoord(x, y, out short sx, out short sy))
                return "coordinates out of range (" + x + ", " + y + ")";
            if (amount == 0)
                return null;
            // Windows and Linux use 120 per notch; macOS uses small values with line (block) scrolling.
            short rotation;
            MouseWheelScrollType type;
            if (OperatingSystem.IsWindows()) {
                rotation = (short)Math.Clamp(amount * 120, short.MinValue, short.MaxValue);
                type = MouseWheelScrollType.UnitScroll;
            }
            else {
                rotation = (short)Math.Clamp(amount, -10, 10);
                type = MouseWheelScrollType.BlockScroll;
            }
            lock (m_SimulatorLock) {
                m_Simulator.SimulateMouseMovement(sx, sy);
                Thread.Sleep(ClickDelayMs);
                m_Simulator.SimulateMouseWheel(rotation, dir, type);
            }
            return null;
        }

        // key is a single key ("enter", "a", "f5") or a combination ("ctrl+c", "alt+tab").
        public string? PressKey(string key)
        {
            string[] parts = (key ?? string.Empty).Split('+');
            var keys = new List<KeyCode>();
            foreach (string p in parts) {
                if (!TryGetKeyCode(p, out KeyCode k))
                    return "unknown key '" + p + "' (examples: enter, escape, tab, a, f5, ctrl+c)";
                keys.Add(k);
            }
            lock (m_SimulatorLock) {
                // Hold the modifiers, tap the last key, then release in reverse order.
                for (int i = 0; i < keys.Count - 1; i++) {
                    m_Simulator.SimulateKeyPress(keys[i]);
                }
                Thread.Sleep(ClickDelayMs);
                KeyCode last = keys[keys.Count - 1];
                m_Simulator.SimulateKeyPress(last);
                Thread.Sleep(ClickDelayMs);
                m_Simulator.SimulateKeyRelease(last);
                Thread.Sleep(ClickDelayMs);
                for (int i = keys.Count - 2; i >= 0; i--) {
                    m_Simulator.SimulateKeyRelease(keys[i]);
                }
            }
            return null;
        }

        public string? TypeText(string text)
        {
            if (string.IsNullOrEmpty(text))
                return null;
            lock (m_SimulatorLock) {
                m_Simulator.SimulateTextEntry(text);
            }
            return null;
        }

        public void Dispose()
        {
            lock (m_SimulatorLock) {
                m_Simulator.Dispose();
            }
        }
    }
}
