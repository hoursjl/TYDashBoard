const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, shell, dialog, Notification, screen, desktopCapturer } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { frameTypeSource } = require("./native-frame.cjs");
const { pathToFileURL } = require("url");
const { normalizeRich, plainRichText, normalizePreferences } = require("./content.cjs");
const { registerAssets, pasteImages, importFont, showImage, hideImage } = require("./assets.cjs");
const { createUpdateService, RELEASES_URL } = require("./updater.cjs");

const requestedUserData = process.env.DESKTOP_BOARD_USER_DATA;
if (requestedUserData) {
  try { app.setPath("userData", path.resolve(requestedUserData)); } catch {}
}

if (process.platform === "win32") {
  // Match the compositor settings verified on the Explorer desktop.
  app.commandLine.appendSwitch("use-gl", "angle");
  app.commandLine.appendSwitch("use-angle", "swiftshader");
  app.commandLine.appendSwitch("disable-direct-composition");
  const disabledFeatures = app.commandLine.getSwitchValue("disable-features").split(",").filter(Boolean);
  if (!disabledFeatures.includes("CalculateNativeWinOcclusion")) {
    disabledFeatures.push("CalculateNativeWinOcclusion");
    app.commandLine.appendSwitch("disable-features", disabledFeatures.join(","));
  }
}
if (process.env.DESKTOP_BOARD_DEBUG === "1") app.commandLine.appendSwitch("remote-debugging-port", "9229");

let managerWindow = null;
let archiveWindow = null;
let alignmentWindow = null;
let alignmentActiveId = null;
let tray = null;
let isQuitting = false;
let updateService = null;
let appState = null;
let reminderTimer = null;
let desktopOrderTimer = null;
let workspaceFrameTimer = null;
let workspaceFramesPending = false;
let desktopOrderPending = false;
let desktopOrderWatching = false;
const surfaceMode = process.env.DESKTOP_BOARD_SURFACE_MODE || (process.platform === "win32" ? "owned" : "desktop");
const workspaceWindows = new Map();
const workspaceLayouts = new Map();
const workspaceBlurQueues = new Map();
const workspacePreviewQueues = new Map();
let nativeMoveBridge = null;


const nativeTypeSource = [
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class DesktopBoardNativeMethods {',
  '  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT point);',
  '  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);',
  '  public static void UsePhysicalCoordinates() {',
  '    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}',
  '  }',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr FindWindow(string className, string windowName);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr childAfter, string className, string windowName);',
  '  [DllImport("user32.dll")] public static extern IntPtr GetShellWindow();',
  '  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint command);',
  '  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder name, int capacity);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);',
  '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetParent(IntPtr child, IntPtr parent);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr GetParent(IntPtr child);',
  '  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);',
  '  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)] public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr value);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool ShowWindow(IntPtr hWnd, int command);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool IsWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool IsWindowVisible(IntPtr hWnd);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool UpdateWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool InvalidateRect(IntPtr hWnd, IntPtr rect, bool erase);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool redraw);',
  '  [DllImport("gdi32.dll", SetLastError = true)] public static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);',
  '  [DllImport("gdi32.dll", SetLastError = true)] public static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int widthEllipse, int heightEllipse);',
  '  [DllImport("gdi32.dll", SetLastError = true)] public static extern bool DeleteObject(IntPtr hObject);',
  '  public static IntPtr FindDesktop(out string source) {',
  '    return FindDesktopHost(GetShellWindow(), out source);',
  '  }',
  '  public static long ReadWorkspaceDesktopParent(long handle) {',
  '    const uint GA_PARENT = 1;',
  '    var window = new IntPtr(handle);',
  '    var parent = (GetWindowLongPtr(window, -16).ToInt64() & 0x40000000) != 0 ? GetAncestor(window, GA_PARENT) : GetWindow(window, 4);',
  '    var shell = GetShellWindow();',
  '    uint shellProcess, parentProcess;',
  '    if (shell == IntPtr.Zero || parent == IntPtr.Zero || GetWindowThreadProcessId(shell, out shellProcess) == 0 ||',
  '        GetWindowThreadProcessId(parent, out parentProcess) == 0 || shellProcess != parentProcess) return 0;',
  '    var name = new System.Text.StringBuilder(64);',
  '    if (GetClassName(parent, name, name.Capacity) == 0) return 0;',
  '    var type = name.ToString();',
  '    return type == "Progman" || type == "WorkerW" ? parent.ToInt64() : 0;',
  '  }',
  '  private static bool HostsDesktopView(IntPtr candidate, uint shellProcess) {',
  '    uint process;',
  '    GetWindowThreadProcessId(candidate, out process);',
  '    return process == shellProcess && IsWindowVisible(candidate) && !IsIconic(candidate) && FindWindowEx(candidate, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero;',
  '  }',
  '  public static IntPtr FindDesktopHost(IntPtr shell, out string source) {',
  '    source = "none";',
  '    uint shellProcess;',
  '    if (shell == IntPtr.Zero || GetWindowThreadProcessId(shell, out shellProcess) == 0) return IntPtr.Zero;',
  '    if (HostsDesktopView(shell, shellProcess)) { source = "Progman-view"; return shell; }',
  '    // Follow the icon host without changing Explorer\'s wallpaper layout.',
  '    IntPtr nested = IntPtr.Zero;',
  '    while ((nested = FindWindowEx(shell, nested, "WorkerW", null)) != IntPtr.Zero) {',
  '      if (HostsDesktopView(nested, shellProcess)) { source = "WorkerW-view"; return nested; }',
  '    }',
  '    IntPtr worker = IntPtr.Zero;',
  '    while ((worker = FindWindowEx(IntPtr.Zero, worker, "WorkerW", null)) != IntPtr.Zero) {',
  '      if (HostsDesktopView(worker, shellProcess)) { source = "WorkerW-view"; return worker; }',
  '    }',
  '    source = "shell";',
  '    return shell;',
  '  }',
  '  public static bool Place(IntPtr child, IntPtr parent, int x, int y, int width, int height, bool reparent) {',
  '    if (!IsWindow(child) || !IsWindow(parent) || (reparent && (!IsWindowVisible(parent) || IsIconic(parent)))) return false;',
  '    const int GWL_STYLE = -16, GWL_EXSTYLE = -20;',
  '    const long WS_POPUP = unchecked((long)0x80000000), WS_CAPTION = 0x00C00000, WS_THICKFRAME = 0x00040000, WS_MINIMIZEBOX = 0x00020000, WS_MAXIMIZEBOX = 0x00010000, WS_SYSMENU = 0x00080000, WS_CHILD = 0x40000000, WS_CLIPSIBLINGS = 0x04000000, WS_CLIPCHILDREN = 0x02000000;',
  '    const long WS_EX_APPWINDOW = 0x00040000, WS_EX_TOOLWINDOW = 0x00000080;',
  '    UsePhysicalCoordinates();',
  '    // A child HWND is positioned relative to its parent client area.',
  '    var position = new POINT { X = x, Y = y };',
  '    if (!ScreenToClient(parent, ref position)) return false;',
  '    var originalStyle = GetWindowLongPtr(child, GWL_STYLE).ToInt64();',
  '    var originalExStyle = GetWindowLongPtr(child, GWL_EXSTYLE).ToInt64();',
  '    var originalParent = (originalStyle & WS_CHILD) != 0 ? GetParent(child) : IntPtr.Zero;',
  '    if (reparent) {',
  '      var style = (originalStyle & ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU)) | WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN;',
  '      SetWindowLongPtr(child, GWL_STYLE, new IntPtr(style));',
  '      var exStyle = (originalExStyle & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW;',
  '      SetWindowLongPtr(child, GWL_EXSTYLE, new IntPtr(exStyle));',
  '      SetParent(child, parent);',
  '    }',
  '    const uint SWP_NOSIZE = 0x0001, SWP_NOMOVE = 0x0002, SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_FRAMECHANGED = 0x0020, SWP_NOSENDCHANGING = 0x0400;',
  '    // Skip Chromium position adjustments that assume a top-level HWND.',
  '    bool placed = GetParent(child) == parent;',
  '    uint flags = SWP_NOACTIVATE | SWP_NOSENDCHANGING;',
  '    if (placed && reparent) {',
  '      placed = SetWindowPos(child, IntPtr.Zero, position.X, position.Y, Math.Max(1, width), Math.Max(1, height), flags | SWP_FRAMECHANGED);',
  '    } else if (placed) {',
  '      RECT current;',
  '      if (!GetWindowRect(child, out current)) return false;',
  '      // Finish positioning after resize notifications have reached Chromium.',
  '      if (current.Right - current.Left != width || current.Bottom - current.Top != height) {',
  '        if (!SetWindowPos(child, IntPtr.Zero, 0, 0, Math.Max(1, width), Math.Max(1, height), flags | SWP_NOZORDER | SWP_NOMOVE)) return false;',
  '        System.Threading.Thread.Sleep(20);',
  '      }',
  '      placed = SetWindowPos(child, IntPtr.Zero, position.X, position.Y, 0, 0, flags | SWP_NOSIZE | SWP_NOZORDER);',
  '    }',
  '    if (!placed) {',
  '      if (reparent) {',
  '        if (GetParent(child) != originalParent) SetParent(child, originalParent);',
  '        SetWindowLongPtr(child, GWL_STYLE, new IntPtr(originalStyle));',
  '        SetWindowLongPtr(child, GWL_EXSTYLE, new IntPtr(originalExStyle));',
  '        // Apply the original frame before Electron shows the fallback window.',
  '        SetWindowPos(child, IntPtr.Zero, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER);',
  '      }',
  '      return false;',
  '    }',
  '    if (reparent) RefreshLayeredSurface(child);',
  '    InvalidateRect(child, IntPtr.Zero, true);',
  '    UpdateWindow(child);',
  '    return reparent || KeepAboveDesktopOrganizer(child, parent);',
  '  }',
  '  [StructLayout(LayoutKind.Sequential)] public struct ACCENT_POLICY { public int AccentState; public int AccentFlags; public int GradientColor; public int AnimationId; }',
  '  [StructLayout(LayoutKind.Sequential)] public struct WINDOWCOMPOSITIONATTRIBUTEDATA { public int Attribute; public IntPtr Data; public int SizeOfData; }',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowCompositionAttribute(IntPtr hWnd, ref WINDOWCOMPOSITIONATTRIBUTEDATA data);',
  '  public static bool KeepAboveDesktopOrganizer(IntPtr child, IntPtr parent) {',
  '    if ((GetWindowLongPtr(child, -16).ToInt64() & 0x10000000) == 0) return true;',
  '    RECT bounds;',
  '    if (!GetWindowRect(child, out bounds)) return false;',
  '    const uint GW_HWNDPREV = 3;',
  '    var blocker = IntPtr.Zero;',
  '    var name = new System.Text.StringBuilder(64);',
  '    var sibling = GetWindow(child, GW_HWNDPREV);',
  '    for (int i = 0; sibling != IntPtr.Zero && i < 512; i++, sibling = GetWindow(sibling, GW_HWNDPREV)) {',
  '      if (GetAncestor(sibling, 1) != parent || (GetWindowLongPtr(sibling, -16).ToInt64() & 0x10000000) == 0 || GetClassName(sibling, name, name.Capacity) == 0 || name.ToString() != "TXMiniSkin") continue;',
  '      RECT cover;',
  '      if (GetWindowRect(sibling, out cover) && cover.Left < bounds.Right && cover.Right > bounds.Left &&',
  '          cover.Top < bounds.Bottom && cover.Bottom > bounds.Top) blocker = sibling;',
  '    }',
  '    if (blocker == IntPtr.Zero) return true;',
  '    // Keep the workspace above the organizer within the current Explorer host.',
  '    var preceding = GetWindow(blocker, GW_HWNDPREV);',
  '    // Tencent can keep WS_POPUP after parenting; GA_PARENT follows the actual HWND hierarchy.',
  '    const uint GA_PARENT = 1;',
  '    if (preceding == child || GetAncestor(child, GA_PARENT) != parent || GetAncestor(blocker, GA_PARENT) != parent ||',
  '        (preceding != IntPtr.Zero && GetAncestor(preceding, GA_PARENT) != parent)) return true;',
  '    const uint SWP_NOSIZE = 0x0001, SWP_NOMOVE = 0x0002, SWP_NOACTIVATE = 0x0010, SWP_NOOWNERZORDER = 0x0200, SWP_NOSENDCHANGING = 0x0400;',
  '    return SetWindowPos(child, preceding, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOSENDCHANGING);',
  '  }',
  '  public static bool SetRegion(IntPtr hWnd, IntPtr region) {',
  '    if (!IsWindow(hWnd)) return false;',
  '    return SetWindowRgn(hWnd, region, true) != 0;',
  '  }',
  '  public static bool PlaceBelow(IntPtr child, IntPtr below) {',
  '    if (!IsWindow(child) || !IsWindow(below)) return false;',
  '    const uint SWP_NOMOVE = 0x0002, SWP_NOSIZE = 0x0001, SWP_NOACTIVATE = 0x0010, SWP_NOOWNERZORDER = 0x0200, SWP_SHOWWINDOW = 0x0040;',
  '    return SetWindowPos(child, below, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW);',
  '  }',
  '  private static void RefreshLayeredSurface(IntPtr hWnd) {',
  '    const int GWL_EXSTYLE = -20;',
  '    const long WS_EX_LAYERED = 0x00080000;',
  '    var style = GetWindowLongPtr(hWnd, GWL_EXSTYLE).ToInt64();',
  '    if ((style & WS_EX_LAYERED) == 0) return;',
  '    // Reinitialize transparent rendering after native parent or visual changes.',
  '    SetWindowLongPtr(hWnd, GWL_EXSTYLE, new IntPtr(style & ~WS_EX_LAYERED));',
  '    SetWindowLongPtr(hWnd, GWL_EXSTYLE, new IntPtr(style));',
  '  }',
  '  public static bool SetVisual(IntPtr hWnd, bool blurEnabled) {',
  '    if (!IsWindow(hWnd)) return false;',
  '    var policy = new ACCENT_POLICY { AccentState = blurEnabled ? 3 : 0, AccentFlags = 0, GradientColor = 0, AnimationId = 0 };',
  '    var size = Marshal.SizeOf(policy);',
  '    var memory = Marshal.AllocHGlobal(size);',
  '    try {',
  '      Marshal.StructureToPtr(policy, memory, false);',
  '      var data = new WINDOWCOMPOSITIONATTRIBUTEDATA { Attribute = 19, Data = memory, SizeOfData = size };',
  '      var applied = SetWindowCompositionAttribute(hWnd, ref data);',
  '      RefreshLayeredSurface(hWnd);',
  '      InvalidateRect(hWnd, IntPtr.Zero, true);',
  '      UpdateWindow(hWnd);',
  '      return applied;',
  '    } finally { Marshal.FreeHGlobal(memory); }',
  '  }',
  '}',
].join("\n") + String.raw`

public static class DesktopBoardOwnedSurface {
  private const int Style = -16, ExtendedStyle = -20, OwnerIndex = -8;
  private const uint OwnerWindow = 4, RootWindow = 2;
  private const long Child = 0x40000000, MinimizeBox = 0x00020000, AppWindow = 0x00040000, ToolWindow = 0x00000080;
  private const uint DontActivateOrMoveOwner = 0x0610, PreserveGeometry = 3, FrameChanged = 0x0020, KeepOrder = 4;

  public static IntPtr FindOwner(bool allowShellFallback) {
    string source;
    var host = DesktopBoardNativeMethods.FindDesktop(out source);
    // Keep the last owner while Explorer moves its desktop view between roots.
    if (host == IntPtr.Zero || (!allowShellFallback && source == "shell")) return IntPtr.Zero;
    var root = DesktopBoardNativeMethods.GetAncestor(host, RootWindow);
    return root != IntPtr.Zero && DesktopBoardNativeMethods.IsWindowVisible(root) && !DesktopBoardNativeMethods.IsIconic(root) ? root : IntPtr.Zero;
  }

  public static bool IsBound(IntPtr hwnd) {
    return (DesktopBoardNativeMethods.GetWindowLongPtr(hwnd, Style).ToInt64() & Child) == 0 &&
      DesktopBoardNativeMethods.ReadWorkspaceDesktopParent(hwnd.ToInt64()) != 0;
  }

  public static bool Bind(IntPtr hwnd, IntPtr owner, int x, int y, int width, int height) {
    if (!DesktopBoardNativeMethods.IsWindow(hwnd) || owner == IntPtr.Zero) return false;
    var originalStyle = DesktopBoardNativeMethods.GetWindowLongPtr(hwnd, Style).ToInt64();
    if ((originalStyle & Child) != 0) return false;
    var originalExtendedStyle = DesktopBoardNativeMethods.GetWindowLongPtr(hwnd, ExtendedStyle).ToInt64();
    var originalOwner = DesktopBoardNativeMethods.GetWindow(hwnd, OwnerWindow);
    DesktopBoardNativeMethods.SetWindowLongPtr(hwnd, Style, new IntPtr(originalStyle & ~MinimizeBox));
    DesktopBoardNativeMethods.SetWindowLongPtr(hwnd, ExtendedStyle, new IntPtr((originalExtendedStyle & ~AppWindow) | ToolWindow));
    // Ownership keeps the real renderer window above the active Explorer desktop.
    DesktopBoardNativeMethods.SetWindowLongPtr(hwnd, OwnerIndex, owner);
    if (DesktopBoardNativeMethods.GetWindow(hwnd, OwnerWindow) == owner &&
        DesktopBoardNativeMethods.SetWindowPos(hwnd, IntPtr.Zero, x, y, width, height, DontActivateOrMoveOwner | FrameChanged)) return true;
    DesktopBoardNativeMethods.SetWindowLongPtr(hwnd, OwnerIndex, originalOwner);
    DesktopBoardNativeMethods.SetWindowLongPtr(hwnd, Style, new IntPtr(originalStyle));
    DesktopBoardNativeMethods.SetWindowLongPtr(hwnd, ExtendedStyle, new IntPtr(originalExtendedStyle));
    DesktopBoardNativeMethods.SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, DontActivateOrMoveOwner | FrameChanged | PreserveGeometry | KeepOrder);
    return false;
  }

  public static bool Move(IntPtr hwnd, int x, int y, int width, int height) {
    return IsBound(hwnd) && DesktopBoardNativeMethods.SetWindowPos(hwnd, IntPtr.Zero, x, y, width, height, DontActivateOrMoveOwner | KeepOrder);
  }

  public static bool Follow(IntPtr hwnd, IntPtr owner) {
    if (owner == IntPtr.Zero || DesktopBoardNativeMethods.GetWindow(hwnd, OwnerWindow) == owner) return true;
    DesktopBoardNativeMethods.SetWindowLongPtr(hwnd, OwnerIndex, owner);
    return DesktopBoardNativeMethods.GetWindow(hwnd, OwnerWindow) == owner &&
      DesktopBoardNativeMethods.SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, DontActivateOrMoveOwner | PreserveGeometry);
  }
}

public static class DesktopBoardOrderWatch {
  private const uint EVENT_OBJECT_SHOW = 0x8002, EVENT_OBJECT_HIDE = 0x8003, EVENT_OBJECT_REORDER = 0x8004, EVENT_OBJECT_PARENTCHANGE = 0x800F;
  private const uint GA_PARENT = 1, WINEVENT_SKIPOWNPROCESS = 2;
  private const int ReorderIntervalMs = 32;
  private static readonly object Gate = new object();
  private static readonly System.Diagnostics.Stopwatch Clock = System.Diagnostics.Stopwatch.StartNew();
  private static readonly WinEventProc Callback = HandleEvent;
  private static Workspace[] windows = new Workspace[0];
  private static long lastReorder = -ReorderIntervalMs;
  private static bool started;
  private static bool handlingEvent;

  private struct Workspace {
    public IntPtr Handle, Parent;
    public uint Thread, Process;
  }

  [StructLayout(LayoutKind.Sequential)] private struct MSG {
    public IntPtr Hwnd;
    public uint Message;
    public UIntPtr WParam;
    public IntPtr LParam;
    public uint Time;
    public DesktopBoardNativeMethods.POINT Point;
    public uint Private;
  }
  private delegate void WinEventProc(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint threadId, uint time);
  [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEventProc callback, uint process, uint thread, uint flags);
  [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
  [DllImport("user32.dll", EntryPoint = "GetMessageW")] private static extern int GetMessage(out MSG message, IntPtr hwnd, uint first, uint last);
  [DllImport("user32.dll", EntryPoint = "DispatchMessageW")] private static extern IntPtr DispatchMessage(ref MSG message);

  public static bool SetWindows(long[] handles, long[] parents) {
    if (handles.Length != parents.Length) return false;
    var next = new System.Collections.Generic.List<Workspace>(handles.Length);
    for (int i = 0; i < handles.Length; i++) {
      var window = new Workspace { Handle = new IntPtr(handles[i]), Parent = new IntPtr(parents[i]) };
      window.Thread = DesktopBoardNativeMethods.GetWindowThreadProcessId(window.Handle, out window.Process);
      if (window.Thread != 0 && window.Parent != IntPtr.Zero) next.Add(window);
    }
    lock (Gate) {
      windows = next.ToArray();
      if (!started && windows.Length != 0) {
        var worker = new System.Threading.Thread(Run) { IsBackground = true };
        worker.Start();
        started = true;
      }
      // Keep polling as a fallback for late, missing, or suppressed events.
      DesktopBoardNativeMethods.UsePhysicalCoordinates();
      return Repair(IntPtr.Zero);
    }
  }

  private static void Run() {
    DesktopBoardNativeMethods.UsePhysicalCoordinates();
    // Out-of-context WinEvents are delivered to the thread that pumps messages.
    var visibility = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_REORDER, IntPtr.Zero, Callback, 0, 0, WINEVENT_SKIPOWNPROCESS);
    var parentChanges = SetWinEventHook(EVENT_OBJECT_PARENTCHANGE, EVENT_OBJECT_PARENTCHANGE, IntPtr.Zero, Callback, 0, 0, WINEVENT_SKIPOWNPROCESS);
    if (visibility == IntPtr.Zero && parentChanges == IntPtr.Zero) return;
    try {
      MSG message;
      while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) DispatchMessage(ref message);
    } finally {
      if (visibility != IntPtr.Zero) UnhookWinEvent(visibility);
      if (parentChanges != IntPtr.Zero) UnhookWinEvent(parentChanges);
    }
  }

  internal static void HandleEvent(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint threadId, uint time) {
    // Use window events only. Accessibility notifications for controls are unrelated.
    if (hwnd == IntPtr.Zero || objectId != 0 || childId != 0) return;
    if (!System.Threading.Monitor.TryEnter(Gate)) return;
    try {
      if (handlingEvent || windows.Length == 0) return;
      var host = hwnd;
      var name = new System.Text.StringBuilder(64);
      DesktopBoardNativeMethods.GetClassName(hwnd, name, name.Capacity);
      var windowClass = name.ToString();
      if (windowClass == "TXMiniSkin") {
        host = DesktopBoardNativeMethods.GetAncestor(hwnd, GA_PARENT);
      } else if (windowClass == "SHELLDLL_DefView" || windowClass == "WorkerW" || windowClass == "Progman") {
        uint eventProcess, shellProcess;
        DesktopBoardNativeMethods.GetWindowThreadProcessId(hwnd, out eventProcess);
        DesktopBoardNativeMethods.GetWindowThreadProcessId(DesktopBoardNativeMethods.GetShellWindow(), out shellProcess);
        if (eventProcess == 0 || eventProcess != shellProcess) return;
        host = IntPtr.Zero;
      } else if (!Array.Exists(windows, window => window.Handle == hwnd)) {
        return;
      } else {
        if (kind == EVENT_OBJECT_HIDE) return;
        host = DesktopBoardNativeMethods.GetAncestor(hwnd, GA_PARENT);
      }
      if (kind == EVENT_OBJECT_REORDER) {
        // Our own Z-order repair can raise another reorder event on the host.
        long now = Clock.ElapsedMilliseconds;
        if (now - lastReorder < ReorderIntervalMs) return;
        lastReorder = now;
      }
      handlingEvent = true;
      try { Repair(host); }
      finally { handlingEvent = false; }
    } finally { System.Threading.Monitor.Exit(Gate); }
  }

  private static bool Repair(IntPtr host) {
    bool ok = true;
    var newOwner = IntPtr.Zero;
    foreach (var window in windows) {
      uint process;
      if (DesktopBoardNativeMethods.GetWindowThreadProcessId(window.Handle, out process) != window.Thread || process != window.Process) continue;
      var parent = new IntPtr(DesktopBoardNativeMethods.ReadWorkspaceDesktopParent(window.Handle.ToInt64()));
      if (parent == IntPtr.Zero) continue;
      if (DesktopBoardOwnedSurface.IsBound(window.Handle)) {
        if (newOwner == IntPtr.Zero) newOwner = DesktopBoardOwnedSurface.FindOwner(false);
        ok &= DesktopBoardOwnedSurface.Follow(window.Handle, newOwner);
        continue;
      }
      if (host != IntPtr.Zero && parent != host) continue;
      ok &= DesktopBoardNativeMethods.KeepAboveDesktopOrganizer(window.Handle, parent);
    }
    return ok;
  }
}
`;
const nativeTypeBase64 = Buffer.from(nativeTypeSource, "utf16le").toString("base64");

function writeLog(message) {
  const detailed = appState?.preferences?.debugLogs || process.env.DESKTOP_BOARD_TEST === "1";
  if (!detailed && !/^(app-ready|app-before-quit|tray-created|diagnostics-changed)\b|error|exception|rejection|failed|fail-load|crash|process-gone|rejected|timeout/i.test(message)) return;
  try {
    const directory = app.getPath("userData");
    const file = path.join(directory, "startup.log");
    fs.mkdirSync(directory, { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size >= 2 * 1024 * 1024) {
      fs.rmSync(file + ".1", { force: true });
      fs.renameSync(file, file + ".1");
    }
    const line = detailed ? message : message.replace(/(?: argv=| path=| url=| stdout=| stderr=|\r?\n).*$/s, "");
    fs.appendFileSync(file, new Date().toISOString() + " " + line.slice(0, 4000) + "\n", "utf8");
  } catch {}
}
process.on("uncaughtException", (error) => writeLog(`uncaught-exception ${error?.stack || error}`));
process.on("unhandledRejection", (reason) => writeLog(`unhandled-rejection ${reason?.stack || reason}`));

function rendererUrl(hash) {
  const devUrl = process.env.ELECTRON_START_URL;
  return devUrl ? `${devUrl}${hash}` : `${pathToFileURL(path.join(__dirname, "..", "dist", "index.html"))}${hash}`;
}
function loadRenderer(window, hash) { return window.loadURL(rendererUrl(hash)); }
function nativeHandle(window) {
  if (!window || window.isDestroyed()) return "0";
  const buffer = window.getNativeWindowHandle();
  return buffer.length >= 8 ? buffer.readBigUInt64LE(0).toString() : String(buffer.readUInt32LE(0));
}

let nativeScriptPath = null;
function getNativeScriptPath() {
  if (nativeScriptPath) return nativeScriptPath;
  const userData = app.getPath("userData");
  fs.mkdirSync(userData, { recursive: true });
  nativeScriptPath = path.join(userData, "native-bridge.ps1");
  const nativeScript = [
    "param(",
    "  [Parameter(Mandatory = $true)][ValidateSet('embed', 'embed-progman', 'embed-owned', 'move', 'hide', 'style', 'region', 'below')][string]$Action,",
    "  [long]$Hwnd, [long]$BelowHwnd = 0, [int]$X, [int]$Y, [int]$Width, [int]$Height, [int]$BlurEnabled = 0, [int]$RegionEnabled = 0, [int]$RegionRadius = 0",
    ")",
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "Add-Type -TypeDefinition ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" + nativeTypeBase64 + "')))",
    "$handle = [IntPtr]::new($Hwnd)",
    "if ($Action -eq 'embed-owned') {",
    "  [DesktopBoardNativeMethods]::UsePhysicalCoordinates()",
    "  $owner = [DesktopBoardOwnedSurface]::FindOwner($true)",
    "  if ([DesktopBoardOwnedSurface]::Bind($handle, $owner, $X, $Y, $Width, $Height)) { Write-Output ('OK|' + $owner.ToInt64() + '|desktop-owner'); exit 0 }",
    "  Write-Output 'ERR|desktop-owner-unavailable'; exit 3",
    "}",
    "if ($Action -in @('embed', 'embed-progman')) {",
    "  $source = 'none'",
    "  $parent = if ($Action -eq 'embed-progman') { $source = 'Progman-direct'; [DesktopBoardNativeMethods]::FindWindow('Progman', $null) } else { [DesktopBoardNativeMethods]::FindDesktop([ref]$source) }",
    "  if ($parent -eq [IntPtr]::Zero) { Write-Output 'ERR|desktop-parent-not-found'; exit 2 }",
    "  if ([DesktopBoardNativeMethods]::Place($handle, $parent, $X, $Y, $Width, $Height, $true)) { Write-Output ('OK|' + $parent.ToInt64() + '|' + $source); exit 0 }",
    "  Write-Output ('ERR|place-failed|' + $source); exit 3",
    "}",
    "if ($Action -eq 'move') {",
    "  $parent = [DesktopBoardNativeMethods]::GetParent($handle)",
    "  if ($parent -eq [IntPtr]::Zero) { Write-Output 'ERR|parent-not-found'; exit 2 }",
    "  if ([DesktopBoardNativeMethods]::Place($handle, $parent, $X, $Y, $Width, $Height, $false)) { Write-Output ('OK|' + $parent.ToInt64()); exit 0 }",
    "  Write-Output 'ERR|move-failed'; exit 3",
    "}",
    "if ($Action -eq 'below') {",
    "  $below = [IntPtr]::new($BelowHwnd)",
    "  if ([DesktopBoardNativeMethods]::PlaceBelow($handle, $below)) { Write-Output ('OK|below|' + $BelowHwnd); exit 0 }",
    "  Write-Output 'ERR|below-failed'; exit 6",
    "}",
    "if ($Action -eq 'region') {",
    "  if ($RegionEnabled -ne 0) {",
    "    $right = $X + [Math]::Max(1, $Width)",
    "    $bottom = $Y + [Math]::Max(1, $Height)",
    "    $radius = [Math]::Max(0, [Math]::Min([Math]::Min($Width, $Height) / 2, $RegionRadius))",
    "    $region = if ($radius -gt 0) { [DesktopBoardNativeMethods]::CreateRoundRectRgn($X, $Y, $right, $bottom, [Math]::Max(2, $radius * 2), [Math]::Max(2, $radius * 2)) } else { [DesktopBoardNativeMethods]::CreateRectRgn($X, $Y, $right, $bottom) }",
    "    if ($region -eq [IntPtr]::Zero) { Write-Output 'ERR|region-create-failed'; exit 5 }",
    "    if ([DesktopBoardNativeMethods]::SetRegion($handle, $region)) { Write-Output ('OK|region|' + $X + ',' + $Y + ',' + $right + ',' + $bottom + '|radius=' + $radius); exit 0 }",
    "    [DesktopBoardNativeMethods]::DeleteObject($region) | Out-Null",
    "    Write-Output 'ERR|region-failed'; exit 5",
    "  }",
    "  if ([DesktopBoardNativeMethods]::SetRegion($handle, [IntPtr]::Zero)) { Write-Output 'OK|region|full'; exit 0 }",
    "  Write-Output 'ERR|region-reset-failed'; exit 5",
    "}",
    "if ($Action -eq 'style') {",
    "  if ([DesktopBoardNativeMethods]::SetVisual($handle, ($BlurEnabled -ne 0))) { Write-Output ('OK|styled|blur=' + $BlurEnabled); exit 0 }",
    "  Write-Output 'ERR|style-failed'; exit 4",
    "}",
    "if ($Action -eq 'style') {",
    "  if ([DesktopBoardNativeMethods]::SetVisual($handle, ($BlurEnabled -ne 0))) { Write-Output ('OK|styled|blur=' + $BlurEnabled); exit 0 }",
    "  Write-Output 'ERR|style-failed'; exit 4",
    "}",
    "[DesktopBoardNativeMethods]::ShowWindow($handle, 0) | Out-Null",
    "Write-Output 'OK|hidden'",
    "exit 0"
  ].join("\n");
  fs.writeFileSync(nativeScriptPath, nativeScript, "utf8");
  return nativeScriptPath;
}
function runNative(action, hwnd, x, y, width, height, options = {}) {
  if (process.platform !== "win32") return Promise.resolve({ ok: false, output: "not-windows", status: null });
  const safe = (value, fallback) => Number.isFinite(Number(value)) ? Math.round(Number(value)) : fallback;
  const scriptPath = getNativeScriptPath();
  const powershell = path.join(process.env.SystemRoot || "C:\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const args = ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Action", action, "-Hwnd", String(safe(hwnd, 0)), "-BelowHwnd", String(safe(options.belowHwnd, 0)), "-X", String(safe(x, 0)), "-Y", String(safe(y, 0)), "-Width", String(Math.max(1, safe(width, 1))), "-Height", String(Math.max(1, safe(height, 1))), "-BlurEnabled", options.blurEnabled ? "1" : "0", "-RegionEnabled", options.regionEnabled ? "1" : "0", "-RegionRadius", String(Math.max(0, safe(options.regionRadius, 0)))];
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const child = spawn(powershell, args, { windowsHide: true });
    const timer = setTimeout(() => { if (!settled) { settled = true; child.kill(); const output = stdout.trim() || "timeout"; writeLog("native-action=" + action + " timeout stdout=" + output); resolve({ ok: false, output, status: null }); } }, 10000);
    const finish = (result) => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (error) => { writeLog("native-action=" + action + " error=" + error.message); finish({ ok: false, output: stdout.trim() || error.message, status: null }); });
    child.on("close", (status) => {
      const output = stdout.trim();
      if (stderr.trim() || status !== 0) writeLog("native-action=" + action + " status=" + status + " stdout=" + (output || "<empty>") + " stderr=" + (stderr.trim() || "<empty>"));
      const ok = status === 0 && output.startsWith("OK|");
      finish({ ok, output: output || stderr.trim(), status });
    });
  });
}
function getNativeMoveScriptPath() {
  const userData = app.getPath("userData");
  fs.mkdirSync(userData, { recursive: true });
  const scriptPath = path.join(userData, "native-move-bridge.ps1");
  {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      "Add-Type -TypeDefinition ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" + nativeTypeBase64 + "')))" ,
      "Add-Type -ReferencedAssemblies System.Drawing.dll -TypeDefinition ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" + Buffer.from(frameTypeSource, "utf16le").toString("base64") + "')))",
      "while ($line = [Console]::In.ReadLine()) {",
      "  try {",
      "    $request = $line | ConvertFrom-Json",
      "    if ($null -ne $request.frame) {",
      "      [DesktopBoardNativeMethods]::UsePhysicalCoordinates()",
      "      $parent = [DesktopBoardNativeMethods]::ReadWorkspaceDesktopParent([long]$request.hwnd)",
      "      if ($parent -eq 0 -or $parent -ne [long]$request.parent) { $result = 'OK|frame|skip-parent-changed' }",
      "      else {",
      "        $status = [DesktopBoardFrameSurface]::Present([long]$request.hwnd, [uint32]$request.owner, [Convert]::FromBase64String([string]$request.frame), [bool]$request.reset)",
      "        $result = 'OK|frame|' + $status",
      "      }",
      "    } elseif ($null -ne $request.orderHandles) {",
      "      [long[]]$parents = @(foreach ($hwnd in $request.orderHandles) { [DesktopBoardNativeMethods]::ReadWorkspaceDesktopParent([long]$hwnd) })",
      "      $ordered = [DesktopBoardOrderWatch]::SetWindows([long[]]$request.orderHandles, $parents)",
      "      [long[]]$parents = @(foreach ($hwnd in $request.orderHandles) { [DesktopBoardNativeMethods]::ReadWorkspaceDesktopParent([long]$hwnd) })",
      "      $result = 'OK|order|' + ($parents -join ',') + '|' + $ordered",
      "    } else {",
      "      $handle = [IntPtr]::new([long]$request.hwnd)",
      "      $parent = [IntPtr]::new([DesktopBoardNativeMethods]::ReadWorkspaceDesktopParent([long]$request.hwnd))",
      "      if ($parent -eq [IntPtr]::Zero) { $result = 'ERR|desktop-parent-unavailable' }",
      "      elseif ([DesktopBoardOwnedSurface]::IsBound($handle)) {",
      "        if ([DesktopBoardOwnedSurface]::Move($handle, $request.x, $request.y, $request.width, $request.height)) { $result = 'OK|move' } else { $result = 'ERR|owned-move-failed' }",
      "      }",
      "      elseif ([DesktopBoardNativeMethods]::Place($handle, $parent, $request.x, $request.y, $request.width, $request.height, $false)) { $result = 'OK|move' } else { $result = 'ERR|move-failed' }",
      "    }",
      "    [Console]::WriteLine(([string]$request.requestId + '|' + $result))",
      "    [Console]::Out.Flush()",
      "  } catch {",
      "    [Console]::WriteLine(([string]$request.requestId + '|ERR|move|' + $_.Exception.Message))",
      "    [Console]::Out.Flush()",
      "  }",
      "}"
    ].join("\n");
    fs.writeFileSync(scriptPath, script, "utf8");
  }
  return scriptPath;
}
let nativeMoveSequence = 0;
let nativeMoveOutputBuffer = "";
const nativeMovePending = new Map();
const nativeMoveQueues = new Map();
function settleNativeMovePending(ok, reason) {
  for (const [requestId, pending] of nativeMovePending) {
    clearTimeout(pending.timer);
    pending.resolve(ok);
    if (!ok) writeLog("native-move-request-failed id=" + requestId + " reason=" + reason);
  }
  nativeMovePending.clear();
}
function handleNativeMoveOutput(line) {
  const parts = String(line || "").trim().split("|");
  const requestId = parts.shift();
  if (!requestId) return;
  const ok = parts[0] === "OK";
  const detail = parts.join("|");
  const pending = nativeMovePending.get(requestId);
  if (!pending) {
    writeLog("native-move-bridge-unmatched id=" + requestId + " response=" + detail);
    return;
  }
  nativeMovePending.delete(requestId);
  clearTimeout(pending.timer);
  if (!ok) writeLog("native-move-bridge-response id=" + requestId + " " + detail);
  if (ok && pending.onSuccess) pending.onSuccess(parts);
  pending.resolve(ok);
}
function ensureNativeMoveBridge() {
  if (process.platform !== "win32") return null;
  if (nativeMoveBridge && !nativeMoveBridge.killed && !nativeMoveBridge.exitCode) return nativeMoveBridge;
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", getNativeMoveScriptPath()], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  nativeMoveBridge = child;
  nativeMoveOutputBuffer = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk) => {
    nativeMoveOutputBuffer += String(chunk);
    const lines = nativeMoveOutputBuffer.split(/\r?\n/);
    nativeMoveOutputBuffer = lines.pop() || "";
    for (const line of lines) if (line.trim()) handleNativeMoveOutput(line);
  });
  child.stderr?.on("data", (chunk) => writeLog("native-move-bridge-stderr " + String(chunk).trim()));
  child.stdin?.on("error", (error) => { writeLog("native-move-bridge-stdin-error " + (error?.stack || error)); settleNativeMovePending(false, "stdin-error"); });
  child.on("error", (error) => { writeLog("native-move-bridge-error " + (error?.stack || error)); settleNativeMovePending(false, "spawn-error"); if (nativeMoveBridge === child) nativeMoveBridge = null; });
  child.on("exit", (code, signal) => { writeLog("native-move-bridge-exit code=" + code + " signal=" + signal); settleNativeMovePending(false, "exit-" + code); if (nativeMoveBridge === child) nativeMoveBridge = null; });
  writeLog("native-move-bridge-started");
  return child;
}
function requestNativeMove(request, onSuccess) {
  const bridge = ensureNativeMoveBridge();
  if (!bridge?.stdin?.writable) return Promise.resolve(false);
  const requestId = String(++nativeMoveSequence);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!nativeMovePending.delete(requestId)) return;
      writeLog("native-move-bridge-timeout id=" + requestId);
      resolve(false);
    }, 3000);
    nativeMovePending.set(requestId, { resolve, timer, onSuccess });
    try {
      bridge.stdin.write(JSON.stringify({ ...request, requestId }) + "\n");
    } catch (error) {
      clearTimeout(timer);
      nativeMovePending.delete(requestId);
      writeLog("native-move-bridge-write-error id=" + requestId + " " + (error?.stack || error));
      resolve(false);
    }
  });
}
function stopWorkspaceFrameSubscription(entry) {
  entry.presentedFrame = null;
  if (!entry.frameSubscription) return;
  entry.frameSubscription = null;
  if (!entry.window.isDestroyed() && !entry.window.webContents.isDestroyed()) {
    entry.window.webContents.endFrameSubscription();
  }
}
async function refreshWorkspaceFrames() {
  if (workspaceFramesPending || isQuitting || !appState?.desktopMode) return;
  workspaceFramesPending = true;
  try {
    for (const [idValue, entry] of workspaceWindows) {
      const { window, embedded, embeddingParent } = entry;
      if (isQuitting || !appState?.desktopMode) break;
      if (!embedded || !embeddingParent || window.isDestroyed() || !window.isVisible()) continue;
      try {
        if (!entry.frameSubscription) {
          const subscription = { latest: null, retryAt: Date.now() + 500 };
          // Keep only the newest compositor frame while the native presenter is busy.
          window.webContents.beginFrameSubscription(false, (image) => { subscription.latest = image; });
          entry.frameSubscription = subscription;
        }
        const subscription = entry.frameSubscription;
        const presented = entry.presentedFrame;
        const frameCurrent = entry.nativeFrameStatus === "presented" && presented &&
          (surfaceMode === "owned" || presented.parent === embeddingParent);
        let image = subscription.latest;
        subscription.latest = null;
        // Retry a missing initial frame or a failed native submission without polling idle pages.
        if (!image && !frameCurrent && Date.now() >= subscription.retryAt) {
          subscription.retryAt = Date.now() + 1000;
          image = await window.webContents.capturePage(undefined, { stayHidden: true });
        }
        if (!image || image.isEmpty() || isQuitting || !appState?.desktopMode ||
            workspaceWindows.get(idValue) !== entry || entry.frameSubscription !== subscription ||
            window.isDestroyed() || !window.isVisible() || entry.embeddingParent !== embeddingParent) continue;
        const frame = image.toPNG();
        if (frameCurrent && presented.bytes.equals(frame)) continue;
        let status = "bridge-unavailable";
        await requestNativeMove({
          hwnd: nativeHandle(window), parent: embeddingParent, owner: process.pid,
          frame: frame.toString("base64"), reset: !entry.nativeLayerPrepared,
        }, ([, kind, detail]) => { if (kind === "frame") status = detail; });
        if (status === "presented") entry.nativeLayerPrepared = true;
        if (entry.frameSubscription !== subscription) continue;
        if (status === "presented") entry.presentedFrame = { parent: embeddingParent, bytes: frame };
        if (status !== entry.nativeFrameStatus) {
          writeLog("workspace-native-frame id=" + idValue + " status=" + status + " parent=" + embeddingParent);
          entry.nativeFrameStatus = status;
        }
      } catch (error) {
        writeLog("workspace-native-frame failed id=" + idValue + " " + error.message);
      }
    }
  } finally {
    workspaceFramesPending = false;
  }
}
async function refreshDesktopOrder() {
  if (desktopOrderPending || isQuitting) return;
  const entries = appState?.desktopMode ? [...workspaceWindows].filter(([, { window, embedded }]) => embedded && !window.isDestroyed() && window.isVisible()) : [];
  if (!entries.length && !desktopOrderWatching) return;
  desktopOrderPending = true;
  desktopOrderWatching = true;
  try {
    const ok = await requestNativeMove({
      orderHandles: entries.map(([, { window }]) => nativeHandle(window)),
    }, ([, kind, parents, ordered]) => {
      if (kind !== "order" || !appState?.desktopMode) return;
      if (ordered === "False") writeLog("workspace-order-repair-failed");
      const handles = parents.split(",");
      if (handles.length !== entries.length) return;
      for (const [index, [idValue, entry]] of entries.entries()) {
        const parent = handles[index];
        if (!/^[1-9]\d*$/.test(parent) || parent === entry.embeddingParent || workspaceWindows.get(idValue) !== entry || entry.window.isDestroyed()) continue;
        // Explorer can transfer a workspace HWND while the desktop is toggled.
        writeLog(`workspace-desktop-parent-changed id=${idValue} old=${entry.embeddingParent} new=${parent}`);
        entry.embeddingParent = parent;
        if (surfaceMode === "owned") continue;
        const layout = readState().workspaces.find(item => item.id === idValue);
        if (layout) void scheduleNativeMove(idValue, layout).then(ok => {
          if (ok && appState?.desktopMode && entry.embeddingParent === parent && !entry.window.isDestroyed()) entry.window.webContents.invalidate();
        });
      }
    });
    if (ok && !entries.length) desktopOrderWatching = false;
  } finally {
    desktopOrderPending = false;
  }
}
function pumpNativeMoveQueue(idValue, queue) {
  if (queue.inFlight || !queue.latest) return;
  const request = queue.latest;
  queue.latest = null;
  queue.inFlight = request;
  const { window, visible, ...placement } = request;
  const visibilityChanged = !window.isDestroyed() && window.isVisible() !== visible;
  if (visibilityChanged) {
    if (visible) window.showInactive();
    else window.hide();
  }
  const moved = window.isDestroyed() ? Promise.resolve(false) : requestNativeMove(placement);
  void moved.then((ok) => {
    if (ok && visibilityChanged && visible && !window.isDestroyed()) window.webContents.invalidate();
    queue.inFlight = null;
    if (queue.latest) {
      pumpNativeMoveQueue(idValue, queue);
      return;
    }
    for (const resolve of queue.waiters.splice(0)) resolve(ok);
    nativeMoveQueues.delete(idValue);
  });
}
function dataFile() { return path.join(app.getPath("userData"), "state.json"); }
function isoNow() { return new Date().toISOString(); }
function id(prefix) { return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }
function note(content) { const time = isoNow(); return { id: id("note"), content, createdAt: time, updatedAt: time, order: 0, reminder: { enabled: false, remindAt: "", advanceMinutes: 0, status: "none" } }; }
function task(title) { return { id: id("task"), title, status: "todo", createdAt: isoNow(), totalActiveMs: 0, events: [] }; }
function countdown() { return { targetAt: "", eventName: "", style: "aurora", frame: "hidden", windowModel: "compact" }; }
const CURRENT_STATE_VERSION = 7;

function initialState() {
  return {
    version: CURRENT_STATE_VERSION,
    preferences: normalizePreferences(),
    desktopMode: true,
    workspaces: [
      { id: "workspace-note-default", type: "note", title: "随手记", x: 52, y: 84, width: 360, height: 420, opacity: 0.78, blur: 32, editMode: false, collapsed: false, notes: [note("记录一个想法"), note("整理今天的计划"), note("记下需要跟进的事项")], tasks: [], countdown: countdown() },
      { id: "workspace-task-default", type: "task", title: "今日任务", x: 444, y: 84, width: 390, height: 460, opacity: 0.82, blur: 32, editMode: false, collapsed: false, notes: [], tasks: [task("整理桌面工作区"), task("完成一项重要工作"), task("留出休息时间")], countdown: countdown() },
    ],
  };
}

function backupStateFile() {
  const source = dataFile();
  const backup = source + ".bak";
  try {
    if (fs.existsSync(source)) fs.copyFileSync(source, backup);
  } catch (error) {
    writeLog(`state-backup-failed ${error?.stack || error}`);
  }
}

function writeStateDocument(value, target = dataFile()) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = target + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temporary, target);
}

function workspaceLayoutFile() { return path.join(app.getPath("userData"), "workspace-layout.json"); }

function backupWorkspaceLayout() {
  // Store expanded bounds so restoring a folded workspace preserves its full size.
  const workspaces = readState().workspaces.map(({ id, x, y, width, height, collapsed }) => ({ id, x, y, width, height, collapsed }));
  if (workspaces.length) writeStateDocument({ version: 1, workspaces }, workspaceLayoutFile());
  return { count: workspaces.length };
}

function restoreWorkspaceLayout() {
  let backup;
  try {
    backup = JSON.parse(fs.readFileSync(workspaceLayoutFile(), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { count: 0, missing: true };
    throw error;
  }
  if (backup?.version !== 1 || !Array.isArray(backup.workspaces)) throw new Error("invalid-workspace-layout");
  const layouts = new Map();
  for (const item of backup.workspaces) {
    if (typeof item?.id !== "string" || layouts.has(item.id) || typeof item.collapsed !== "boolean" ||
        ![item.x, item.y, item.width, item.height].every(Number.isFinite) || item.width <= 0 || item.height <= 0) {
      throw new Error("invalid-workspace-layout");
    }
    const { id, x, y, width, height, collapsed } = item;
    layouts.set(id, { x, y, width, height, collapsed });
  }
  const current = readState();
  let count = 0;
  // Merge geometry into live workspaces so edits made after the backup survive.
  const workspaces = current.workspaces.map((workspace) => {
    const layout = layouts.get(workspace.id);
    if (!layout) return workspace;
    count += 1;
    return { ...workspace, ...layout };
  });
  if (count) persistState({ ...current, workspaces });
  return { count };
}

function readState() {
  if (appState) return appState;
  const statePath = dataFile();
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8").replace(/^\uFEFF/, ""));
    if (parsed && Array.isArray(parsed.workspaces)) {
      const normalized = normalizeState(parsed);
      appState = normalized;
      if (JSON.stringify(parsed) !== JSON.stringify(normalized)) {
        backupStateFile();
        writeStateDocument(normalized);
        writeLog(`state-migrated from=${Number(parsed.version) || 1} to=${normalized.version}`);
      }
    }
  } catch (error) {
    if (error?.code !== "ENOENT") writeLog(`state-read-failed ${error?.message || error}`);
    try {
      const backup = JSON.parse(fs.readFileSync(statePath + ".bak", "utf8"));
      if (backup && Array.isArray(backup.workspaces)) appState = normalizeState(backup);
    } catch {}
  }
  if (!appState) appState = initialState();
  return appState;
}

const knownMojibake = new Map(Object.entries({"闅忔墜璁?":"随手记","璁板綍涓€涓兂娉?":"记录一个想法","鏁寸悊浠婂ぉ鐨勮鍒?":"整理今天的计划","璁颁笅闇€瑕佽窡杩涚殑浜嬮」":"记下需要跟进的事项","浠婃棩浠诲姟":"今日任务","鏁寸悊妗岄潰宸ヤ綔鍖?":"整理桌面工作区","瀹屾垚涓€椤归噸瑕佸伐浣?":"完成一项重要工作","鐣欏嚭浼戞伅鏃堕棿":"留出休息时间"}));
function cleanText(value, fallback) { const text = typeof value === "string" ? value.trim() : ""; const repaired = knownMojibake.get(text) || text; return !repaired || /^\?+$/.test(repaired) || repaired.includes(" HDMI ") ? fallback : repaired; }
function normalizeContent(entry, field, fallback) {
  const rich = normalizeRich(entry?.rich);
  const text = entry?.[field];
  const legacy = typeof text === "string" ? (knownMojibake.get(text.trim()) || text) : fallback;
  return { [field]: rich ? plainRichText(rich) : legacy, rich };
}
function normalizeState(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const base = initialState();
  const workspaces = Array.isArray(source.workspaces) ? source.workspaces.map((item, index) => {
    const candidateType = typeof item?.type === "string" && item.type.trim() ? item.type : "note";
    const rawType = ["note", "task", "countdown"].includes(candidateType) ? candidateType : "note";
    const fallback = rawType === "task" ? base.workspaces[1] : rawType === "note" ? base.workspaces[0] : { ...base.workspaces[0], notes: [], tasks: [] };
    const notes = Array.isArray(item?.notes) ? item.notes.map((entry, noteIndex) => ({
      ...note("新的记事"),
      ...(entry || {}),
      id: typeof entry?.id === "string" ? entry.id : id("note"),
      ...normalizeContent(entry, "content", "新的记事"),
      order: Number.isFinite(Number(entry?.order)) ? Number(entry.order) : noteIndex,
      reminder: { enabled: false, remindAt: "", advanceMinutes: 0, status: "none", ...(entry?.reminder || {}) },
    })) : (rawType === "note" ? fallback.notes : []);
    const tasks = Array.isArray(item?.tasks) ? item.tasks.map((entry) => ({
      ...task("新的任务"), ...(entry || {}), id: typeof entry?.id === "string" ? entry.id : id("task"), ...normalizeContent(entry, "title", "新的任务"), events: Array.isArray(entry?.events) ? entry.events : [], totalActiveMs: Number(entry?.totalActiveMs) || 0,
    })) : (rawType === "task" ? fallback.tasks : []);
    const compactCountdown = rawType === "countdown";
    const priorCompact = item?.countdown?.windowModel === "compact";
    const storedWidth = Number(item?.width) || fallback.width;
    const storedHeight = Number(item?.height) || fallback.height;
    const minimumWidth = compactCountdown ? 280 : 280;
    const minimumHeight = compactCountdown ? 118 : 180;
    return {
      ...fallback, ...(item || {}), id: typeof item?.id === "string" ? item.id : id("workspace"), type: rawType,
      title: cleanText(item?.title, rawType === "task" ? "任务工作区" : rawType === "note" ? "记事工作区" : "倒计时区"),
      x: Number.isFinite(Number(item?.x)) ? Math.round(Number(item.x)) : fallback.x,
      y: Number.isFinite(Number(item?.y)) ? Math.round(Number(item.y)) : fallback.y,
      width: Math.max(minimumWidth, storedWidth), height: compactCountdown ? Math.max(minimumHeight, priorCompact ? storedHeight : 164) : Math.max(minimumHeight, storedHeight),
      opacity: (() => { const value = Number(item?.opacity); return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback.opacity; })(), blur: (() => { const value = Number.isFinite(Number(item?.blur)) ? Number(item.blur) : fallback.blur; return value > 0 ? Math.min(48, Math.max(32, value)) : 0; })(),
      editMode: Boolean(item?.editMode), collapsed: compactCountdown ? false : Boolean(item?.collapsed), notes, tasks, countdown: { targetAt: typeof item?.countdown?.targetAt === "string" ? item.countdown.targetAt : "", eventName: cleanText(item?.countdown?.eventName, ""), style: ["plain", "aurora", "sunset", "neon", "ocean", "spectrum"].includes(item?.countdown?.style) ? item.countdown.style : "aurora", frame: "hidden", windowModel: "compact" },
    };
  }) : base.workspaces;
  const sourceVersion = Number(source.version);
  return { ...source, version: Math.max(CURRENT_STATE_VERSION, Number.isFinite(sourceVersion) ? sourceVersion : 1), desktopMode: source.desktopMode !== false, preferences: normalizePreferences(source.preferences), workspaces };
}

function persistState(next, syncWindows = true) {
  const normalized = normalizeState(next);
  writeStateDocument(normalized);
  appState = normalized;
  if (syncWindows) syncWorkspaceWindows(appState.workspaces);
  broadcastState();
  return appState;
}

function broadcastState() {
  const targets = [managerWindow, ...Array.from(workspaceWindows.values()).map((entry) => entry.window)];
  for (const window of targets) if (window && !window.isDestroyed()) window.webContents.send("state-changed", appState);
}
function workspaceMinimumSize(workspace) {
  return workspace?.type === "countdown" ? { width: 280, height: 118 } : { width: 280, height: 180 };
}
function normalizeWorkspaceBounds(workspace, bounds) {
  const minimum = workspaceMinimumSize(workspace);
  return {
    x: Number.isFinite(Number(bounds?.x)) ? Math.round(Number(bounds.x)) : workspace.x,
    y: Number.isFinite(Number(bounds?.y)) ? Math.round(Number(bounds.y)) : workspace.y,
    width: Math.max(minimum.width, Math.round(Number(bounds?.width) || workspace.width)),
    height: Math.max(minimum.height, Math.round(Number(bounds?.height) || workspace.height)),
  };
}
function layoutOf(workspace) { return { id: workspace.id, x: workspace.x, y: workspace.y, width: workspace.width, height: workspace.type !== "countdown" && workspace.collapsed ? 88 : workspace.height }; }
function virtualDesktopBounds() {
  const displays = screen.getAllDisplays();
  if (!displays.length) return { x: 0, y: 0, width: 1920, height: 1080 };
  const left = Math.min(...displays.map((display) => display.bounds.x));
  const top = Math.min(...displays.map((display) => display.bounds.y));
  const right = Math.max(...displays.map((display) => display.bounds.x + display.bounds.width));
  const bottom = Math.max(...displays.map((display) => display.bounds.y + display.bounds.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}
function alignmentModel() {
  const origin = virtualDesktopBounds();
  const state = readState();
  return {
    activeId: alignmentActiveId || "",
    originX: origin.x,
    originY: origin.y,
    workspaces: state.workspaces.map((workspace) => {
      const layout = workspaceLayouts.get(workspace.id) || layoutOf(workspace);
      return { id: workspace.id, x: layout.x - origin.x, y: layout.y - origin.y, width: layout.width, height: layout.height };
    }),
  };
}
function sendAlignmentModel() {
  if (alignmentWindow && !alignmentWindow.isDestroyed() && alignmentWindow.webContents) alignmentWindow.webContents.send("alignment-changed", alignmentModel());
}
function ensureAlignmentWindow() {
  if (alignmentWindow && !alignmentWindow.isDestroyed()) return alignmentWindow;
  const bounds = virtualDesktopBounds();
  alignmentWindow = new BrowserWindow({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, frame: false, transparent: true, backgroundColor: "#00000000", show: false, focusable: false, skipTaskbar: true, resizable: false, movable: false, hasShadow: false, alwaysOnTop: true, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: true } });
  alignmentWindow.setAlwaysOnTop(true, "floating");
  alignmentWindow.setIgnoreMouseEvents(true, { forward: true });
  alignmentWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  alignmentWindow.on("closed", () => { alignmentWindow = null; });
  alignmentWindow.webContents.on("did-finish-load", () => { writeLog("alignment-window-ready"); sendAlignmentModel(); if (alignmentActiveId && !alignmentWindow.isDestroyed()) { alignmentWindow.showInactive(); alignmentWindow.moveTop(); writeLog("alignment-window-show-ready"); } });
  void loadRenderer(alignmentWindow, "#guides").catch((error) => writeLog("alignment-load-rejected " + (error?.stack || error)));
  return alignmentWindow;
}
function beginWorkspaceInteraction(idValue) {
  alignmentActiveId = idValue;
  const overlay = ensureAlignmentWindow();
  const bounds = virtualDesktopBounds();
  overlay.setBounds(bounds, false);
  sendAlignmentModel();
  overlay.showInactive();
  overlay.moveTop();
  writeLog("workspace-interaction-begin id=" + idValue + " alignment-window=" + (!overlay.isDestroyed()) + " bounds=" + JSON.stringify(overlay.getBounds()));
  return true;
}
function endWorkspaceInteraction() {
  alignmentActiveId = null;
  if (alignmentWindow && !alignmentWindow.isDestroyed()) alignmentWindow.hide();
  return true;
}

function virtualDesktopBounds() {
  const displays = screen.getAllDisplays();
  if (!displays.length) return { x: 0, y: 0, width: 1920, height: 1080 };
  const left = Math.min(...displays.map((display) => display.bounds.x));
  const top = Math.min(...displays.map((display) => display.bounds.y));
  const right = Math.max(...displays.map((display) => display.bounds.x + display.bounds.width));
  const bottom = Math.max(...displays.map((display) => display.bounds.y + display.bounds.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}
function alignmentModel() {
  const origin = virtualDesktopBounds();
  const state = readState();
  return {
    activeId: alignmentActiveId || "",
    originX: origin.x,
    originY: origin.y,
    workspaces: state.workspaces.map((workspace) => {
      const layout = workspaceLayouts.get(workspace.id) || layoutOf(workspace);
      return { id: workspace.id, x: layout.x - origin.x, y: layout.y - origin.y, width: layout.width, height: layout.height };
    }),
  };
}
function sendAlignmentModel() {
  if (alignmentWindow && !alignmentWindow.isDestroyed() && alignmentWindow.webContents) alignmentWindow.webContents.send("alignment-changed", alignmentModel());
}
function ensureAlignmentWindow() {
  if (alignmentWindow && !alignmentWindow.isDestroyed()) return alignmentWindow;
  const bounds = virtualDesktopBounds();
  alignmentWindow = new BrowserWindow({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, frame: false, transparent: true, backgroundColor: "#00000000", show: false, focusable: false, skipTaskbar: true, resizable: false, movable: false, hasShadow: false, alwaysOnTop: true, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: true } });
  alignmentWindow.setAlwaysOnTop(true, "floating");
  alignmentWindow.setIgnoreMouseEvents(true, { forward: true });
  alignmentWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  alignmentWindow.on("closed", () => { alignmentWindow = null; });
  alignmentWindow.webContents.on("did-finish-load", () => { writeLog("alignment-window-ready"); sendAlignmentModel(); if (alignmentActiveId && !alignmentWindow.isDestroyed()) { alignmentWindow.showInactive(); alignmentWindow.moveTop(); writeLog("alignment-window-show-ready"); } });
  void loadRenderer(alignmentWindow, "#guides").catch((error) => writeLog("alignment-load-rejected " + (error?.stack || error)));
  return alignmentWindow;
}
function beginWorkspaceInteraction(idValue) {
  alignmentActiveId = idValue;
  const overlay = ensureAlignmentWindow();
  const bounds = virtualDesktopBounds();
  overlay.setBounds(bounds, false);
  sendAlignmentModel();
  overlay.showInactive();
  overlay.moveTop();
  writeLog("workspace-interaction-begin id=" + idValue + " alignment-window=" + (!overlay.isDestroyed()) + " bounds=" + JSON.stringify(overlay.getBounds()));
  return true;
}
function endWorkspaceInteraction() {
  alignmentActiveId = null;
  if (alignmentWindow && !alignmentWindow.isDestroyed()) alignmentWindow.hide();
  return true;
}

function createWorkspaceWindow(workspace) {
  const renderBounds = workspaceRenderBounds(workspace.id, workspace);
  const window = new BrowserWindow({ x: renderBounds.x, y: renderBounds.y, width: renderBounds.width, height: renderBounds.height, minWidth: 1, minHeight: 1, frame: false, transparent: true, backgroundColor: "#00000000", show: false, resizable: false, movable: false, minimizable: false, focusable: true, skipTaskbar: true, hasShadow: false, autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });
  window.setAlwaysOnTop(process.env.DESKTOP_BOARD_TEST === "1" && surfaceMode === "overlay", "floating");
  window.setSkipTaskbar(true);
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const entry = { window, embedded: false, fallbackVisible: false, embedding: null, renderMode: isHiddenCountdown(workspace) ? "hidden" : "full", hiddenSurface: null, visualRegion: { enabled: false, x: 0, y: 0, width: 1, height: 1, radius: 0 }, visualPromise: Promise.resolve(false), visualBlur: null, visualTarget: null, hiddenBlurWindow: null, hiddenBlurReady: null, hiddenBlurEmbedded: false, hiddenBlurTarget: false, backdropKey: "", backdropData: "" };
  workspaceWindows.set(workspace.id, entry);
  window.on("hide", () => stopWorkspaceFrameSubscription(entry));
  window.webContents.on("did-finish-load", () => {
    writeLog("workspace-load id=" + workspace.id);
    // Apply after navigation so the active Chromium widget keeps rendering.
    window.webContents.setBackgroundThrottling(false);
    writeLog("workspace-background-throttling id=" + workspace.id + " enabled=" + window.webContents.getBackgroundThrottling());
    void embedWorkspaceWindow(workspace.id);
  });
  window.webContents.on("did-fail-load", (_event, code, description, url, mainFrame) => writeLog("workspace-load-failed id=" + workspace.id + " code=" + code + " description=" + description + " url=" + url + " mainFrame=" + mainFrame));
  window.webContents.on("render-process-gone", (_event, details) => writeLog("workspace-render-process-gone id=" + workspace.id + " reason=" + details.reason + " exitCode=" + details.exitCode));
  window.on("closed", () => { const current = workspaceWindows.get(workspace.id); if (current?.window === window) { destroyHiddenBlurWindow(workspace.id); workspaceWindows.delete(workspace.id); } });
  void loadRenderer(window, "#workspace=" + encodeURIComponent(workspace.id)).catch((error) => writeLog("workspace-load-rejected id=" + workspace.id + " " + (error?.stack || error)));
}
async function embedWorkspaceWindow(idValue, attempt = 0) {
  const entry = workspaceWindows.get(idValue);
  const workspace = readState().workspaces.find((item) => item.id === idValue);
  if (!entry || !workspace || entry.window.isDestroyed()) return false;
  if (entry.embedded || entry.fallbackVisible) return scheduleNativeMove(idValue, workspace);
  if (entry.embedding) return entry.embedding;
  entry.embedding = Promise.resolve().then(async () => {
    const bounds = workspaceRenderBounds(idValue, workspace);
    const pixels = process.platform === "win32" ? screen.dipToScreenRect(null, bounds) : bounds;
    const result = surfaceMode === "overlay" ? { ok: false, output: "overlay-mode" } : await runNative(surfaceMode === "owned" ? "embed-owned" : surfaceMode === "progman" ? "embed-progman" : "embed", nativeHandle(entry.window), pixels.x, pixels.y, pixels.width, pixels.height);
    if (entry.window.isDestroyed()) return false;
    if (result.ok) {
      entry.embedded = true;
      entry.fallbackVisible = false;
      entry.embeddingParent = result.output.split("|")[1];
      entry.window.setSkipTaskbar(true);
      const latest = readState().workspaces.find((item) => item.id === idValue);
      const placed = latest ? await scheduleNativeMove(idValue, latest) : false;
      writeLog("workspace-desktop-embedded id=" + idValue + " attempt=" + (attempt + 1) + " output=" + result.output + " bounds=" + JSON.stringify(bounds));
      if (latest) void applyWorkspaceVisual(idValue, latest);
      return placed;
    }
    entry.embedded = false;
    entry.fallbackVisible = true;
    entry.window.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }, false);
    entry.window.setAlwaysOnTop(process.env.DESKTOP_BOARD_TEST === "1" && surfaceMode === "overlay", "floating");
    entry.window.setSkipTaskbar(true);
    if (readState().desktopMode) entry.window.showInactive();
    writeLog("workspace-desktop-overlay-fallback id=" + idValue + " attempt=" + (attempt + 1) + " output=" + (result.output || "<empty>") + " bounds=" + JSON.stringify(entry.window.getBounds()));
    void applyWorkspaceVisual(idValue, workspace);
    // A visible fallback is a stable desktop surface. Retrying WorkerW embedding
    // while the workspace is being interacted with races the content and blur
    // windows and can expose detached layers, so do not re-embed it in a loop.
    writeLog("workspace-desktop-fallback-stable id=" + idValue + " mode=" + surfaceMode);
    return entry.window.isVisible();
  }).catch((error) => {
    writeLog("workspace-embed-error id=" + idValue + " " + (error?.stack || error));
    return false;
  }).finally(() => { entry.embedding = null; });
  return entry.embedding;
}
function isHiddenCountdown(workspace) {
  return workspace?.type === "countdown";
}
function workspaceRenderBounds(idValue, workspace) {
  return layoutOf(workspace);
}
function scheduleNativeMove(idValue, layout) {
  const entry = workspaceWindows.get(idValue);
  if (!entry || entry.window.isDestroyed()) return Promise.resolve(false);
  const bounds = workspaceRenderBounds(idValue, layout);
  if (!entry.embedded) {
    entry.window.setBounds(bounds, false);
    return Promise.resolve(true);
  }
  // Electron layouts are in desktop DIP coordinates. The bridge places the child HWND.
  const pixels = screen.dipToScreenRect(null, bounds);
  const request = { window: entry.window, visible: readState().desktopMode, hwnd: nativeHandle(entry.window), parent: entry.embeddingParent, ...pixels };
  let queue = nativeMoveQueues.get(idValue);
  if (!queue) {
    queue = { inFlight: null, latest: null, waiters: [] };
    nativeMoveQueues.set(idValue, queue);
  }
  const current = queue.inFlight;
  const same = current && ["hwnd", "parent", "visible", "x", "y", "width", "height"].every((key) => current[key] === request[key]);
  queue.latest = same ? null : request;
  const result = new Promise((resolve) => queue.waiters.push(resolve));
  pumpNativeMoveQueue(idValue, queue);
  return result;
}

function destroyHiddenBlurWindow(idValue) {
  const entry = workspaceWindows.get(idValue);
  if (!entry) return;
  // The legacy secondary native blur surface is intentionally retired.
  entry.hiddenBlurWindow = null;
  entry.hiddenBlurReady = null;
  entry.hiddenBlurEmbedded = false;
  entry.hiddenBlurTarget = false;
  entry.hiddenBlurBounds = null;
}

function enqueueWorkspaceNative(idValue, operation) {
  const entry = workspaceWindows.get(idValue);
  if (!entry || entry.window.isDestroyed()) return Promise.resolve(false);
  // All native region/style operations share one queue per workspace.
  entry.visualPromise = entry.visualPromise.catch(() => false).then(() => Promise.resolve().then(operation)).catch((error) => {
    writeLog("workspace-native-queue-error id=" + idValue + " " + (error?.stack || error));
    return false;
  });
  return entry.visualPromise;
}
function applyWorkspaceRegion(idValue, region) {
  const entry = workspaceWindows.get(idValue);
  if (!entry || entry.window.isDestroyed()) return Promise.resolve(false);
  const workspace = readState().workspaces.find((item) => item.id === idValue);
  if (!workspace) return Promise.resolve(false);
  const hidden = isHiddenCountdown(workspace);
  const requested = Boolean(region?.enabled) && hidden;
  // During a live drag/resize, the native window has the current geometry before state persistence.
  const nativeBounds = entry.window.getBounds();
  const layout = { ...layoutOf(workspace), width: nativeBounds.width, height: nativeBounds.height };
  const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
  const requestedX = Number(region?.x);
  const requestedY = Number(region?.y);
  const requestedWidth = Number(region?.width);
  const requestedHeight = Number(region?.height);
  const offsetX = clamp(Number.isFinite(requestedX) ? Math.floor(requestedX) : 0, 0, Math.max(0, layout.width - 1));
  const offsetY = clamp(Number.isFinite(requestedY) ? Math.floor(requestedY) : 0, 0, Math.max(0, layout.height - 1));
  const width = clamp(Number.isFinite(requestedWidth) ? Math.ceil(requestedWidth) : layout.width, 1, Math.max(1, layout.width - offsetX));
  const height = clamp(Number.isFinite(requestedHeight) ? Math.ceil(requestedHeight) : layout.height, 1, Math.max(1, layout.height - offsetY));
  const requestedRegion = requested
    ? { enabled: true, offsetX, offsetY, width, height, radius: 8 }
    : { enabled: false, offsetX: 0, offsetY: 0, width: 1, height: 1, radius: 0 };
  entry.hiddenSurface = requested ? requestedRegion : null;
  entry.visualRegion = requested
    ? { enabled: true, x: requestedRegion.offsetX, y: requestedRegion.offsetY, width: requestedRegion.width, height: requestedRegion.height, radius: requestedRegion.radius }
    : { enabled: false, x: 0, y: 0, width: 1, height: 1, radius: 0 };
  writeLog("workspace-hidden-surface-bounds id=" + idValue + " requested=" + requested + " region=" + JSON.stringify(requestedRegion));
  // Do not use SetWindowRgn here: it can turn transparent Electron windows white.
  // The renderer keeps the outer window transparent and draws only this measured content surface.
  return applyWorkspaceVisual(idValue, workspace);
}
function sendWorkspaceBackdrop(entry, idValue, dataUrl) {
  if (!entry || entry.window.isDestroyed() || !entry.window.webContents) return;
  entry.window.webContents.send("workspace-backdrop", { workspaceId: idValue, dataUrl: dataUrl || "" });
}

function waitForCompositorFrame() {
  return new Promise((resolve) => setTimeout(resolve, 34));
}

async function captureHiddenCountdownBackdrop(idValue, workspace) {
  const entry = workspaceWindows.get(idValue);
  if (!entry || entry.window.isDestroyed()) return false;
  if (!isHiddenCountdown(workspace) || Number(workspace?.blur) <= 0) {
    entry.backdropKey = "";
    entry.backdropData = "";
    sendWorkspaceBackdrop(entry, idValue, "");
    return true;
  }
  // Use native bounds so the captured backdrop follows every previewed drag/resize frame.
  const windowBounds = entry.window.getBounds();
  const visual = entry.visualRegion?.enabled ? entry.visualRegion : { x: 0, y: 0, width: windowBounds.width, height: windowBounds.height };
  const bounds = {
    x: windowBounds.x + Math.max(0, Math.floor(visual.x || 0)),
    y: windowBounds.y + Math.max(0, Math.floor(visual.y || 0)),
    width: Math.max(1, Math.min(windowBounds.width, Math.ceil(visual.width || windowBounds.width))),
    height: Math.max(1, Math.min(windowBounds.height, Math.ceil(visual.height || windowBounds.height))),
  };
  const key = [bounds.x, bounds.y, bounds.width, bounds.height, Number(workspace.blur)].join(":");
  if (entry.backdropKey === key && entry.backdropData) {
    sendWorkspaceBackdrop(entry, idValue, entry.backdropData);
    return true;
  }
  const wasVisible = entry.window.isVisible();
  try {
    if (wasVisible) entry.window.hide();
    await waitForCompositorFrame();
    const display = screen.getDisplayNearestPoint({ x: bounds.x + Math.floor(bounds.width / 2), y: bounds.y + Math.floor(bounds.height / 2) });
    const displayBounds = display?.bounds;
    if (!displayBounds) throw new Error("display-not-found");
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: Math.max(1, Math.round(displayBounds.width * (display.scaleFactor || 1))), height: Math.max(1, Math.round(displayBounds.height * (display.scaleFactor || 1))) },
      fetchWindowIcons: false,
    });
    const source = sources.find((item) => String(item.display_id) === String(display.id)) || sources.find((item) => !item.thumbnail.isEmpty());
    if (!source || source.thumbnail.isEmpty()) throw new Error("screen-source-not-found");
    const imageSize = source.thumbnail.getSize();
    const scaleX = imageSize.width / displayBounds.width;
    const scaleY = imageSize.height / displayBounds.height;
    const crop = {
      x: Math.max(0, Math.min(imageSize.width - 1, Math.floor((bounds.x - displayBounds.x) * scaleX))),
      y: Math.max(0, Math.min(imageSize.height - 1, Math.floor((bounds.y - displayBounds.y) * scaleY))),
      width: Math.max(1, Math.min(imageSize.width, Math.ceil(bounds.width * scaleX))),
      height: Math.max(1, Math.min(imageSize.height, Math.ceil(bounds.height * scaleY))),
    };
    crop.width = Math.max(1, Math.min(crop.width, imageSize.width - crop.x));
    crop.height = Math.max(1, Math.min(crop.height, imageSize.height - crop.y));
    const dataUrl = source.thumbnail.crop(crop).toDataURL();
    entry.backdropKey = key;
    entry.backdropData = dataUrl;
    sendWorkspaceBackdrop(entry, idValue, dataUrl);
    writeLog("hidden-countdown-backdrop-captured id=" + idValue + " bounds=" + JSON.stringify(bounds) + " crop=" + JSON.stringify(crop));
    return true;
  } catch (error) {
    entry.backdropKey = "";
    entry.backdropData = "";
    sendWorkspaceBackdrop(entry, idValue, "");
    writeLog("hidden-countdown-backdrop-failed id=" + idValue + " " + (error?.stack || error));
    return false;
  } finally {
    if (wasVisible && !entry.window.isDestroyed() && readState().desktopMode) entry.window.showInactive();
  }
}

function applyWorkspaceVisual(idValue, workspace) {
  const entry = workspaceWindows.get(idValue);
  if (!entry || entry.window.isDestroyed()) return Promise.resolve(false);
  const blurEnabled = Number(workspace?.blur) > 0;
  if (entry.visualBlur === blurEnabled) return Promise.resolve(true);
  if (entry.visualTarget === blurEnabled) return entry.visualPromise;
  entry.visualTarget = blurEnabled;
  const request = () => {
    // Submit a new frame without resetting the embedded window's layered style.
    if (!entry.window.isDestroyed()) entry.window.webContents.invalidate();
    writeLog("workspace-visual-invalidated id=" + idValue + " blur=" + blurEnabled + " compact=" + isHiddenCountdown(workspace));
    entry.visualBlur = blurEnabled;
    return true;
  };
  const result = enqueueWorkspaceNative(idValue, request);
  return result.then((ok) => {
    if (entry.visualTarget === blurEnabled) entry.visualTarget = null;
    return ok;
  });
}

function enqueueWorkspaceBlurRequest(idValue, requested) {
  const previous = workspaceBlurQueues.get(idValue) || Promise.resolve();
  let queued;
  queued = previous.catch(() => null).then(async () => {
    const currentState = readState();
    const current = currentState.workspaces.find((item) => item.id === idValue);
    if (!current) return { ok: false, enabled: false, state: currentState };
    const currentEnabled = Number(current.blur) > 0;
    if (currentEnabled === requested) return { ok: true, enabled: currentEnabled, state: currentState, unchanged: true };
    const nextBlur = requested ? (Number(current.blur) > 0 ? current.blur : 32) : 0;
    const next = { ...current, blur: nextBlur };
    const entry = workspaceWindows.get(idValue);
    if (!entry || entry.window.isDestroyed()) {
      writeLog("workspace-blur-handshake id=" + idValue + " failed-window-not-ready requested=" + requested);
      return { ok: false, enabled: currentEnabled, state: currentState };
    }
    const styled = await applyWorkspaceVisual(idValue, next);
    if (!styled) {
      writeLog("workspace-blur-handshake id=" + idValue + " failed requested=" + requested);
      return { ok: false, enabled: currentEnabled, state: currentState };
    }
    const nextState = { ...currentState, workspaces: currentState.workspaces.map((item) => item.id === idValue ? next : item) };
    persistState(nextState);
    writeLog("workspace-blur-handshake id=" + idValue + " committed=" + Boolean(nextBlur));
    return { ok: true, enabled: Boolean(nextBlur), state: appState };
  }).finally(() => {
    if (workspaceBlurQueues.get(idValue) === queued) workspaceBlurQueues.delete(idValue);
  });
  workspaceBlurQueues.set(idValue, queued);
  return queued;
}
function queueWorkspaceBoundsPreview(idValue, bounds) {
  const workspace = readState().workspaces.find((item) => item.id === idValue);
  const entry = workspaceWindows.get(idValue);
  if (!workspace || !entry || entry.window.isDestroyed()) return;
  const queue = workspacePreviewQueues.get(idValue) || { timer: null, latest: null };
  queue.latest = bounds;
  workspacePreviewQueues.set(idValue, queue);
  if (queue.timer) return;
  queue.timer = setTimeout(() => {
    queue.timer = null;
    const latest = queue.latest;
    queue.latest = null;
    const current = readState().workspaces.find((item) => item.id === idValue);
    const currentEntry = workspaceWindows.get(idValue);
    if (!latest || !current || !currentEntry || currentEntry.window.isDestroyed()) return;
    const next = { ...current, ...normalizeWorkspaceBounds(current, latest) };
    workspaceLayouts.set(idValue, layoutOf(next));
    void positionWorkspaceWindow(idValue, next);
    sendAlignmentModel();
  }, 16);
}
function positionWorkspaceWindow(idValue, workspace) {
  const entry = workspaceWindows.get(idValue);
  if (!entry || entry.window.isDestroyed()) return Promise.resolve(false);
  // Once a fallback has been established it is already a stable desktop
  // surface. Re-embedding it for every pointer frame starts competing
  // asynchronous embed/visual operations and can expose detached layers.
  // Do not use isVisible() here: setWorkspaceVisibility() may show a window
  // before its first WorkerW embedding attempt has completed.
  return entry.embedded || entry.fallbackVisible
    ? scheduleNativeMove(idValue, workspace)
    : embedWorkspaceWindow(idValue);
}
function syncWorkspaceWindows(workspaces) {
  const next = new Set(workspaces.map((workspace) => workspace.id));
  for (const [idValue, entry] of workspaceWindows) {
    if (!next.has(idValue)) { if (!entry.window.isDestroyed()) entry.window.destroy(); workspaceWindows.delete(idValue); }
  }
  for (const workspace of workspaces) {
    workspaceLayouts.set(workspace.id, layoutOf(workspace));
    if (!workspaceWindows.has(workspace.id)) createWorkspaceWindow(workspace);
    const entry = workspaceWindows.get(workspace.id);
    if (!entry) continue;
    const hidden = isHiddenCountdown(workspace);
    const nextRenderMode = hidden ? "hidden" : "full";
    if (entry.renderMode !== nextRenderMode) {
      // Recreate on frame-mode changes so no native acrylic style survives on a transparent hidden surface.
      const oldWindow = entry.window;
      workspaceWindows.delete(workspace.id);
      if (oldWindow && !oldWindow.isDestroyed()) oldWindow.destroy();
      createWorkspaceWindow(workspace);
      continue;
    }
    if (!hidden) entry.hiddenSurface = null;
    if ((entry.embedded || entry.fallbackVisible) && !entry.window.isDestroyed()) {
      void applyWorkspaceVisual(workspace.id, workspace);
    }
  }
  setWorkspaceVisibility(readState().desktopMode);
  writeLog("workspace-sync count=" + workspaces.length + " ids=" + workspaces.map((workspace) => workspace.id).join(","));
}
function setWorkspaceVisibility(visible) {
  if (appState) appState.desktopMode = Boolean(visible);
  for (const [idValue, entry] of workspaceWindows) {
    if (!visible) stopWorkspaceFrameSubscription(entry);
    if (entry.window.isDestroyed()) continue;
    const workspace = readState().workspaces.find((item) => item.id === idValue);
    if (!workspace) continue;
    if (entry.embedded || visible || entry.fallbackVisible) {
      void positionWorkspaceWindow(idValue, workspace).then((moved) => {
        if (!moved) writeLog("workspace-visibility-move-failed id=" + idValue);
        if (moved && visible && !entry.embedded && !entry.window.isDestroyed() && readState().desktopMode) {
          entry.window.showInactive();
          entry.window.moveTop();
        }
      });
    }
    if (!visible && !entry.embedded && entry.fallbackVisible) entry.window.hide();
    writeLog((visible ? "workspace-visible" : "workspace-hidden") + " id=" + idValue + " embedded=" + entry.embedded + " bounds=" + JSON.stringify(workspaceRenderBounds(idValue, workspace)) + " renderMode=" + entry.renderMode);
  }
}

function openManagerWindow(route = "#manager") {
  if (archiveWindow && !archiveWindow.isDestroyed()) { archiveWindow.close(); archiveWindow = null; writeLog("archive-window-closed-before-manager"); }
  if (managerWindow && !managerWindow.isDestroyed()) {
    const currentUrl = managerWindow.webContents.getURL();
    if (currentUrl) void managerWindow.webContents.executeJavaScript("location.hash = " + JSON.stringify(route)).catch(() => writeLog("manager-route-load-rejected"));
    else void loadRenderer(managerWindow, route).catch(() => writeLog("manager-route-load-rejected"));
    managerWindow.show();
    managerWindow.focus({ steal: true });
    managerWindow.moveTop();
    writeLog("manager-existing-window-activated route=" + route);
    return;
  }
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = Math.max(640, Math.min(1120, workArea.width - 32));
  const height = Math.max(480, Math.min(760, workArea.height - 32));
  const x = workArea.x + Math.max(0, Math.floor((workArea.width - width) / 2));
  const y = workArea.y + Math.max(0, Math.floor((workArea.height - height) / 2));
  managerWindow = new BrowserWindow({ x, y, width, height, minWidth: Math.min(480, width), minHeight: Math.min(460, height), title: "TYDashBoard", icon: path.join(__dirname, "tray.png"), backgroundColor: "#f8f9fc", show: true, autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: true } });
  writeLog(`manager-window-created handle=${nativeHandle(managerWindow)} bounds=${JSON.stringify(managerWindow.getBounds())} workArea=${JSON.stringify(workArea)}`);
  managerWindow.on("closed", () => { managerWindow = null; });
  managerWindow.on("show", () => writeLog("manager-window-show"));
  managerWindow.on("hide", () => writeLog("manager-window-hide"));
  managerWindow.webContents.on("did-finish-load", () => {
    writeLog("manager-did-finish-load");
    if (!managerWindow.isDestroyed()) { managerWindow.show(); managerWindow.focus({ steal: true }); managerWindow.moveTop(); }
  });
  managerWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => writeLog(`manager-did-fail-load code=${errorCode} description=${errorDescription} url=${validatedURL}`));
  managerWindow.webContents.on("render-process-gone", (_event, details) => writeLog(`manager-render-process-gone reason=${details.reason} exitCode=${details.exitCode}`));
  managerWindow.once("ready-to-show", () => {
    writeLog("manager-ready-to-show");
    if (!managerWindow.isDestroyed()) { managerWindow.show(); managerWindow.focus({ steal: true }); managerWindow.moveTop(); }
  });
  managerWindow.show();
  managerWindow.focus({ steal: true });
  managerWindow.moveTop();
  void loadRenderer(managerWindow, route).catch((error) => writeLog(`manager-load-rejected ${error?.stack || error}`));
}
function openArchiveWindow() {
  openManagerWindow("#archive");
}
function createTray() {
  if (tray) return;
  const iconPath = path.join(__dirname, "tray.png");
  const icon = fs.existsSync(iconPath) ? nativeImage.createFromBuffer(fs.readFileSync(iconPath)) : nativeImage.createEmpty();
  tray = new Tray(icon);
  writeLog(`tray-created path=${iconPath} exists=${fs.existsSync(iconPath)} empty=${icon.isEmpty()} size=${JSON.stringify(icon.getSize())}`);
  tray.setToolTip("TYDashBoard");
  tray.on("click", () => openManagerWindow());
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "打开管理面板", click: () => openManagerWindow() },
    { label: "检查更新", click: () => { openManagerWindow("#settings"); void updateService?.check(); } },
    { label: "显示桌面工作区", click: () => { setWorkspaceVisibility(true); persistState({ ...readState(), desktopMode: true }); } },
    { label: "隐藏桌面工作区", click: () => { setWorkspaceVisibility(false); persistState({ ...readState(), desktopMode: false }); } },
    { type: "separator" },
    { label: "退出 TYDashBoard", click: () => { isQuitting = true; app.quit(); } },
  ]));
}
function notifyReminder(workspace, noteItem) {
  const title = `记事提醒 · ${workspace.title}`;
  const body = noteItem.content || "未填写内容";
  try { if (Notification.isSupported()) new Notification({ title, body }).show(); } catch {}
  const entry = workspaceWindows.get(workspace.id);
  if (entry && !entry.window.isDestroyed()) entry.window.webContents.send("reminder-due", { workspaceId: workspace.id, noteId: noteItem.id });
  if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send("reminder-due", { workspaceId: workspace.id, noteId: noteItem.id });
}
function checkReminders() {
  const state = readState();
  const now = Date.now();
  let changed = false;
  const due = [];
  const workspaces = state.workspaces.map((workspace) => ({ ...workspace, notes: workspace.notes.map((noteItem) => {
    if (!noteItem.reminder?.enabled || !["scheduled", "snoozed"].includes(noteItem.reminder.status)) return noteItem;
    const triggerAt = new Date(noteItem.reminder.remindAt).getTime() - (Number(noteItem.reminder.advanceMinutes) || 0) * 60000;
    if (!Number.isFinite(triggerAt) || triggerAt > now) return noteItem;
    changed = true; due.push([workspace, noteItem]);
    return { ...noteItem, reminder: { ...noteItem.reminder, status: "triggered", triggeredAt: isoNow() } };
  }) }));
  if (changed) {
    writeLog("reminder-dispatched count=" + due.length);
    persistState({ ...state, workspaces }, false);
  }
  for (const [workspace, noteItem] of due) notifyReminder(workspace, noteItem);
}
function loginItemOptions(enabled) {
  return { openAtLogin: Boolean(enabled), path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: [] };
}
function readAutoStart() {
  try { return Boolean(app.getLoginItemSettings(loginItemOptions(false)).openAtLogin); } catch (error) { writeLog("auto-start-read-error " + (error?.stack || error)); return false; }
}
function writeAutoStart(enabled) {
  try { app.setLoginItemSettings(loginItemOptions(enabled)); return readAutoStart(); } catch (error) { writeLog("auto-start-write-error " + (error?.stack || error)); return false; }
}
function exportPayload(payload, owner) {
  return dialog.showSaveDialog(owner, { title: "导出任务记录", defaultPath: path.join(app.getPath("documents"), `TYDashBoard-${new Date().toISOString().slice(0, 10)}.${payload.format}`), filters: payload.format === "csv" ? [{ name: "CSV 文件", extensions: ["csv"] }] : [{ name: "JSON 文件", extensions: ["json"] }] }).then((result) => {
    if (result.canceled || !result.filePath) return { canceled: true };
    fs.writeFileSync(result.filePath, String(payload.content || ""), "utf8");
    return { canceled: false, filePath: result.filePath };
  });
}

const allowMultiple = process.env.DESKTOP_BOARD_TEST === "1";
writeLog("startup-before-single-instance allowMultiple=" + allowMultiple + " pid=" + process.pid + " exec=" + process.execPath);
const singleInstance = allowMultiple || app.requestSingleInstanceLock();
writeLog("startup-after-single-instance acquired=" + singleInstance + " pid=" + process.pid);
if (!singleInstance) {
  writeLog("startup-single-instance-rejected quitting pid=" + process.pid);
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    writeLog("second-instance");
    openManagerWindow();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    registerAssets();
    readState();
    writeLog(`app-ready version=${app.getVersion()} packaged=${app.isPackaged} allowMultiple=${allowMultiple}`);
    updateService = createUpdateService({
      app,
      autoUpdater: require("electron-updater").autoUpdater,
      portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
      log: writeLog,
      notify: (status) => { if (managerWindow && !managerWindow.isDestroyed()) managerWindow.webContents.send("update-status", status); },
      beforeInstall: () => { persistState(readState(), false); },
    });
    // Only the application's manager window may invoke update actions.
    const updateAction = (action) => (event) => {
      if (!managerWindow || event.sender !== managerWindow.webContents || event.senderFrame !== managerWindow.webContents.mainFrame) throw new Error("untrusted-update-sender");
      return action();
    };
    ipcMain.handle("get-update-status", updateAction(() => updateService.getState()));
    ipcMain.handle("check-for-updates", updateAction(() => updateService.check()));
    ipcMain.handle("download-update", updateAction(() => updateService.download()));
    ipcMain.handle("install-update", updateAction(() => updateService.install()));
    ipcMain.handle("open-update-page", updateAction(() => shell.openExternal(RELEASES_URL)));
    app.once("before-quit", () => updateService.stop());
    updateService.start();
    ipcMain.handle("get-state", () => readState());
    ipcMain.handle("save-state", (_event, next) => persistState(next));
    ipcMain.handle("save-workspace", (_event, workspace) => persistState({ ...readState(), workspaces: readState().workspaces.map((item) => item.id === workspace.id ? workspace : item) }));
    ipcMain.handle("manage-workspace", (_event, action, value) => {
      const current = readState();
      if (action === "add" && typeof value?.id === "string" && !current.workspaces.some(({ id }) => id === value.id)) {
        return persistState({ ...current, workspaces: [...current.workspaces, value], desktopMode: true });
      }
      if (action === "delete" && typeof value === "string") {
        return persistState({ ...current, workspaces: current.workspaces.filter(({ id }) => id !== value) });
      }
      return current;
    });
    ipcMain.handle("patch-workspace", (_event, idValue, patch) => {
      const current = readState();
      const workspace = current.workspaces.find((item) => item.id === idValue);
      if (!workspace || !patch || typeof patch !== "object") return current;
      const next = { ...workspace, ...patch, id: workspace.id };
      const affectsLayout = ["type", "x", "y", "width", "height", "editMode", "blur", "opacity"].some((key) => next[key] !== workspace[key]);
      return persistState({ ...current, workspaces: current.workspaces.map((item) => item.id === idValue ? next : item) }, affectsLayout);
    });
    ipcMain.handle("restore-task", (_event, workspaceId, taskId) => {
      const current = readState();
      const workspace = current.workspaces.find(({ id }) => id === workspaceId);
      const task = workspace?.tasks.find(({ id }) => id === taskId);
      if (task?.status !== "completed") return current;
      const tasks = workspace.tasks.map((item) => item.id === taskId ? { ...item, status: "todo", events: [...item.events, { type: "reopened", at: isoNow() }] } : item);
      return persistState({ ...current, workspaces: current.workspaces.map((item) => item.id === workspaceId ? { ...workspace, tasks } : item) }, false);
    });
    ipcMain.handle("save-preferences", (_event, patch) => {
      const current = readState();
      const next = persistState({ ...current, preferences: { ...current.preferences, ...patch } }, false);
      if (next.preferences.debugLogs !== current.preferences.debugLogs) writeLog("diagnostics-changed enabled=" + next.preferences.debugLogs);
      return next.preferences;
    });
    ipcMain.handle("paste-images", (_event, images) => pasteImages(images));
    ipcMain.handle("import-font", async (event) => {
      const font = await importFont(BrowserWindow.fromWebContents(event.sender));
      if (!font) return readState().preferences;
      const current = readState();
      if (current.preferences.fonts.length >= 64 && !current.preferences.fonts.some(({ id }) => id === font.id)) throw new Error("font-limit");
      return persistState({ ...current, preferences: { ...current.preferences, font: font.id, fonts: [...current.preferences.fonts.filter(({ id }) => id !== font.id), font] } }, false).preferences;
    });
    ipcMain.on("show-image", (event, idValue, point) => { void showImage(event.sender, idValue, point).catch(() => writeLog("image-preview-error")); });
    ipcMain.on("hide-image", (event) => hideImage(event.sender));
    ipcMain.handle("open-logs", () => shell.openPath(app.getPath("userData")));
    ipcMain.handle("set-workspace-blur", (_event, idValue, enabled) => enqueueWorkspaceBlurRequest(idValue, Boolean(enabled)));
    ipcMain.handle("set-workspace-visual-region", (_event, idValue, region) => applyWorkspaceRegion(idValue, region));
    ipcMain.handle("set-workspace-bounds", (_event, idValue, bounds) => {
      const workspace = readState().workspaces.find((item) => item.id === idValue);
      if (!workspace) return false;
      const next = { ...workspace, ...normalizeWorkspaceBounds(workspace, bounds) };
      persistState({ ...readState(), workspaces: readState().workspaces.map((item) => item.id === idValue ? next : item) });
      return true;
    });
    ipcMain.on("preview-workspace-bounds", (_event, idValue, bounds) => queueWorkspaceBoundsPreview(idValue, bounds));
    ipcMain.handle("begin-workspace-interaction", (_event, idValue) => beginWorkspaceInteraction(idValue));
    ipcMain.handle("get-alignment-model", () => alignmentModel());
    ipcMain.handle("end-workspace-interaction", () => endWorkspaceInteraction());
    ipcMain.handle("get-auto-start", () => readAutoStart());
    ipcMain.handle("set-auto-start", (_event, enabled) => writeAutoStart(enabled));
    ipcMain.handle("set-desktop-mode", (_event, visible) => { persistState({ ...readState(), desktopMode: Boolean(visible) }); return true; });
    ipcMain.handle("backup-workspace-layout", () => backupWorkspaceLayout());
    ipcMain.handle("restore-workspace-layout", () => restoreWorkspaceLayout());
    ipcMain.handle("open-manager", () => { openManagerWindow(); return true; });
    ipcMain.handle("open-archive", () => { openArchiveWindow(); return true; });
    ipcMain.handle("export-data", (event, payload) => exportPayload(payload, BrowserWindow.fromWebContents(event.sender) || managerWindow));
    ipcMain.handle("show-item-in-folder", (_event, filePath) => { if (filePath) shell.showItemInFolder(filePath); return true; });
    ipcMain.handle("quit-app", () => { isQuitting = true; app.quit(); return true; });
    createTray();
    syncWorkspaceWindows(readState().workspaces);
    setWorkspaceVisibility(readState().desktopMode);
    reminderTimer = setInterval(checkReminders, 10000);
    // The organizer can reorder its desktop surface after startup or a shell transition.
    if (process.platform === "win32") {
      desktopOrderTimer = setInterval(refreshDesktopOrder, 40);
      workspaceFrameTimer = setInterval(refreshWorkspaceFrames, 120);
    }
    checkReminders();
    if (process.argv.includes("--desktop-board-open-manager")) openManagerWindow();
    app.on("activate", () => openManagerWindow());
  });
  app.on("before-quit", () => { writeLog("app-before-quit pid=" + process.pid); isQuitting = true; if (reminderTimer) clearInterval(reminderTimer); if (desktopOrderTimer) clearInterval(desktopOrderTimer); if (workspaceFrameTimer) clearInterval(workspaceFrameTimer); if (nativeMoveBridge && !nativeMoveBridge.killed) { try { nativeMoveBridge.stdin?.end(); } catch {} try { nativeMoveBridge.kill(); } catch {} nativeMoveBridge = null; } if (alignmentWindow && !alignmentWindow.isDestroyed()) alignmentWindow.destroy(); for (const entry of workspaceWindows.values()) if (!entry.window.isDestroyed()) entry.window.destroy(); });
  app.on("window-all-closed", () => { if (process.platform === "darwin" && !isQuitting) app.quit(); });
}
