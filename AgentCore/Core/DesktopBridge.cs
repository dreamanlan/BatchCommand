using System;
using System.IO;
using System.Reflection;

namespace AgentCore.Core
{
    /// <summary>
    /// Routes the desktop calls to the bridge of the current platform. Windows calls go to
    /// DesktopWinBridge, macOS calls to DesktopMacBridge, and every other system gets an error.
    /// The signatures and return conventions match the two bridges.
    /// </summary>
    internal static class DesktopBridge
    {
        // Captures the primary monitor into a PNG file. Returns null on success or an error message.
        public static string? CapturePrimaryScreen(string filePath)
        {
            if (OperatingSystem.IsMacOS())
                return DesktopMacCapture.CapturePrimaryScreen(filePath);
            return DesktopWinBridge.CapturePrimaryScreen(filePath);
        }

        // Lists top-level windows as lines; returns the text or an error message.
        public static string ListWindows(int maxCount)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.ListWindows(maxCount) : DesktopWinBridge.ListWindows(maxCount);
        }

        // Finds the first top-level window whose name contains namePart; returns its description or null.
        public static string? FindWindow(string namePart)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.FindWindow(namePart) : DesktopWinBridge.FindWindow(namePart);
        }

        // Returns "x,y,w,h" of a window by runtime id, or an error message.
        public static string GetWindowRect(string runtimeId)
        {
            return OperatingSystem.IsMacOS() ? (DesktopMacBridge.GetWindowRect(runtimeId) ?? string.Empty) : DesktopWinBridge.GetWindowRect(runtimeId);
        }

        // Brings a window by runtime id to the foreground; returns null on success or an error message.
        public static string? ActivateWindow(string runtimeId)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.ActivateWindow(runtimeId) : DesktopWinBridge.ActivateWindow(runtimeId);
        }

        // Lists controls of a window by name and type as lines; returns the text or an error message.
        public static string FindControls(string windowRuntimeId, string name, string controlType, int maxCount)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.FindControls(windowRuntimeId, name, controlType, maxCount) : DesktopWinBridge.FindControls(windowRuntimeId, name, controlType, maxCount);
        }

        // Finds the first control of a window by name and type; returns its description or null.
        public static string? FindControl(string windowRuntimeId, string name, string controlType)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.FindControl(windowRuntimeId, name, controlType) : DesktopWinBridge.FindControl(windowRuntimeId, name, controlType);
        }

        // Lists the control tree of a window as lines; returns the text or an error message.
        public static string GetControlTree(string windowRuntimeId, int depth, int maxCount)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.GetControlTree(windowRuntimeId, depth, maxCount) : DesktopWinBridge.GetControlTree(windowRuntimeId, depth, maxCount);
        }

        // Returns "x,y,w,h" of a control, or null when the control is not found.
        public static string? GetControlRect(string runtimeId, string windowRuntimeId)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.GetControlRect(runtimeId, windowRuntimeId) : DesktopWinBridge.GetControlRect(runtimeId, windowRuntimeId);
        }

        // Returns the value of a control, or null when the control is not found.
        public static string? GetControlValue(string runtimeId, string windowRuntimeId)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.GetControlValue(runtimeId, windowRuntimeId) : DesktopWinBridge.GetControlValue(runtimeId, windowRuntimeId);
        }

        // Sets the value of a control; returns null on success or an error message.
        public static string? SetControlValue(string runtimeId, string text, string windowRuntimeId)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.SetControlValue(runtimeId, text, windowRuntimeId) : DesktopWinBridge.SetControlValue(runtimeId, text, windowRuntimeId);
        }

        // Runs one action on a control; returns null on success or an error message.
        public static string? ControlAction(string runtimeId, string action, string windowRuntimeId)
        {
            return OperatingSystem.IsMacOS() ? DesktopMacBridge.ControlAction(runtimeId, action, windowRuntimeId) : DesktopWinBridge.ControlAction(runtimeId, action, windowRuntimeId);
        }
    }
}
