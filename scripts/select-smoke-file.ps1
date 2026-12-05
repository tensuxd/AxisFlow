param(
    [Parameter(Mandatory)][int]$ApplicationId,
    [Parameter(Mandatory)][string]$Path
)
$ErrorActionPreference = 'Stop'

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class FileDialogWindow {
    private delegate bool Callback(IntPtr handle, IntPtr extra);
    [DllImport("user32.dll")] private static extern bool EnumThreadWindows(int thread, Callback callback, IntPtr extra);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, Callback callback, IntPtr extra);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr handle, StringBuilder name, int capacity);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr parameter, string text, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW")] private static extern IntPtr SendKey(IntPtr window, uint message, IntPtr parameter, IntPtr data, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr parameter, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    private static string WindowClass(IntPtr handle) {
        var name = new StringBuilder(64);
        GetClassName(handle, name, name.Capacity);
        return name.ToString();
    }

    public static bool Choose(int thread, string path) {
        IntPtr dialog = IntPtr.Zero;
        EnumThreadWindows(thread, (handle, extra) => {
            if (WindowClass(handle) != "#32770") return true;
            dialog = handle;
            return false;
        }, IntPtr.Zero);
        if (dialog == IntPtr.Zero) return false;

        IntPtr filename = IntPtr.Zero;
        IntPtr accept = IntPtr.Zero;
        int filenameScore = int.MinValue;
        EnumChildWindows(dialog, (handle, extra) => {
            int id = GetDlgCtrlID(handle);
            string kind = WindowClass(handle);
            Rect bounds;
            if (kind == "Edit" && IsWindowVisible(handle) && IsWindowEnabled(handle) && GetWindowRect(handle, out bounds)) {
                int score = id == 1148 ? int.MaxValue : bounds.Top;
                if (score > filenameScore) { filename = handle; filenameScore = score; }
            }
            if (id == 1 && kind == "Button") accept = handle;
            return true;
        }, IntPtr.Zero);
        if (filename == IntPtr.Zero || accept == IntPtr.Zero) return false;

        const uint setText = 0x000C;
        const uint character = 0x0102;
        const uint command = 0x0111;
        IntPtr result;
        if (SendMessageTimeout(filename, setText, IntPtr.Zero, "", 2, 3000, out result) == IntPtr.Zero || result == IntPtr.Zero)
            throw new InvalidOperationException("Could not set the file dialog path.");
        foreach (char key in path) {
            if (SendKey(filename, character, new IntPtr(key), new IntPtr(1), 2, 3000, out result) == IntPtr.Zero)
                throw new InvalidOperationException("Could not enter the file dialog path.");
        }
        if (!PostMessage(dialog, command, new IntPtr(1), accept))
            throw new InvalidOperationException("Could not confirm the file dialog.");
        return true;
    }
}
'@

$deadline = (Get-Date).AddSeconds(12)
while ((Get-Date) -lt $deadline) {
    foreach ($thread in (Get-Process -Id $ApplicationId).Threads) {
        if ([FileDialogWindow]::Choose($thread.Id, $Path)) { exit 0 }
    }
    Start-Sleep -Milliseconds 150
}
throw "File dialogue for AxisFlow process $ApplicationId was not ready."

