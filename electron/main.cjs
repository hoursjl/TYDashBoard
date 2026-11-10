const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, shell, dialog, Notification, screen, desktopCapturer } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { pathToFileURL } = require("url");

const requestedUserData = process.env.DESKTOP_BOARD_USER_DATA;
if (requestedUserData) {
  try { app.setPath("userData", path.resolve(requestedUserData)); } catch {}
}

if (process.platform === "win32") {
  app.commandLine.appendSwitch("disable-gpu");
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.commandLine.appendSwitch("in-process-gpu");
  app.disableHardwareAcceleration();
}
if (process.env.DESKTOP_BOARD_DEBUG === "1") app.commandLine.appendSwitch("remote-debugging-port", "9229");

let managerWindow = null;
let archiveWindow = null;
let alignmentWindow = null;
let alignmentActiveId = null;
let tray = null;
let isQuitting = false;
let appState = null;
let reminderTimer = null;
const surfaceMode = process.env.DESKTOP_BOARD_SURFACE_MODE || "progman";
const workspaceWindows = new Map();
const workspaceLayouts = new Map();
const workspaceBlurQueues = new Map();
const workspacePreviewQueues = new Map();
let nativePairBridge = null;


const nativeTypeSource = [
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class DesktopBoardNativeMethods {',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr FindWindow(string className, string windowName);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr childAfter, string className, string windowName);',
  '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetParent(IntPtr child, IntPtr parent);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr GetParent(IntPtr child);',
  '  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);',
  '  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)] public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr value);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr BeginDeferWindowPos(int count);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr DeferWindowPos(IntPtr hWinPosInfo, IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool EndDeferWindowPos(IntPtr hWinPosInfo);',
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
  '    source = "none";',
  '    var progman = FindWindow("Progman", null);',
  '    if (progman != IntPtr.Zero) { UIntPtr result; SendMessageTimeout(progman, 0x052C, UIntPtr.Zero, IntPtr.Zero, 0, 1000, out result); }',
  '    IntPtr worker = IntPtr.Zero;',
  '    EnumWindows(delegate (IntPtr top, IntPtr param) {',
  '      var shellView = FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null);',
  '      if (shellView != IntPtr.Zero) { worker = FindWindowEx(IntPtr.Zero, top, "WorkerW", null); if (worker != IntPtr.Zero) return false; }',
  '      return true;',
  '    }, IntPtr.Zero);',
  '    if (worker != IntPtr.Zero) { source = "WorkerW"; return worker; }',
  '    if (progman != IntPtr.Zero) { source = "Progman"; return progman; }',
  '    var directWorker = FindWindow("WorkerW", null);',
  '    if (directWorker != IntPtr.Zero) { source = "WorkerW-direct"; return directWorker; }',
  '    return IntPtr.Zero;',
  '  }',
  '  public static bool Place(IntPtr child, IntPtr parent, int x, int y, int width, int height, bool reparent) {',
  '    if (!IsWindow(child) || !IsWindow(parent)) return false;',
  '    const int GWL_STYLE = -16, GWL_EXSTYLE = -20;',
  '    const long WS_POPUP = unchecked((long)0x80000000), WS_CAPTION = 0x00C00000, WS_THICKFRAME = 0x00040000, WS_MINIMIZEBOX = 0x00020000, WS_MAXIMIZEBOX = 0x00010000, WS_SYSMENU = 0x00080000, WS_CHILD = 0x40000000, WS_VISIBLE = 0x10000000, WS_CLIPSIBLINGS = 0x04000000, WS_CLIPCHILDREN = 0x02000000;',
  '    const long WS_EX_APPWINDOW = 0x00040000, WS_EX_TOOLWINDOW = 0x00000080;',
  '    if (reparent) {',
  '      var style = GetWindowLongPtr(child, GWL_STYLE).ToInt64();',
  '      style = (style & ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU)) | WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN;',
  '      SetWindowLongPtr(child, GWL_STYLE, new IntPtr(style));',
  '      var exStyle = GetWindowLongPtr(child, GWL_EXSTYLE).ToInt64();',
  '      exStyle = (exStyle & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW;',
  '      SetWindowLongPtr(child, GWL_EXSTYLE, new IntPtr(exStyle));',
  '      SetParent(child, parent);',
  '    }',
  '    var parentRect = new RECT();',
  '    GetWindowRect(parent, out parentRect);',
  '    var localX = x - parentRect.Left;',
  '    var localY = y - parentRect.Top;',
  '    const uint SWP_NOACTIVATE = 0x0010, SWP_FRAMECHANGED = 0x0020, SWP_SHOWWINDOW = 0x0040;',
  '    var placed = SetWindowPos(child, IntPtr.Zero, localX, localY, Math.Max(1, width), Math.Max(1, height), SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW);',
  '    ShowWindow(child, 4);',
  '    InvalidateRect(child, IntPtr.Zero, true);',
  '    UpdateWindow(child);',
  '    return placed && GetParent(child) == parent && IsWindowVisible(child);',
  '  }',
  '  [StructLayout(LayoutKind.Sequential)] public struct ACCENT_POLICY { public int AccentState; public int AccentFlags; public int GradientColor; public int AnimationId; }',
  '  [StructLayout(LayoutKind.Sequential)] public struct WINDOWCOMPOSITIONATTRIBUTEDATA { public int Attribute; public IntPtr Data; public int SizeOfData; }',
  '  [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowCompositionAttribute(IntPtr hWnd, ref WINDOWCOMPOSITIONATTRIBUTEDATA data);',
  '  public static bool SetRegion(IntPtr hWnd, IntPtr region) {',
  '    if (!IsWindow(hWnd)) return false;',
  '    return SetWindowRgn(hWnd, region, true) != 0;',
  '  }',
  '  public static bool PlaceBelow(IntPtr child, IntPtr below) {',
  '    if (!IsWindow(child) || !IsWindow(below)) return false;',
  '    const uint SWP_NOMOVE = 0x0002, SWP_NOSIZE = 0x0001, SWP_NOACTIVATE = 0x0010, SWP_NOOWNERZORDER = 0x0200, SWP_SHOWWINDOW = 0x0040;',
  '    return SetWindowPos(child, below, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW);',
  '  }',
  '  public static string MovePairDetailed(IntPtr first, int firstX, int firstY, int firstWidth, int firstHeight, IntPtr second, int secondX, int secondY, int secondWidth, int secondHeight) {',
  '    if (!IsWindow(first)) return "ERR|first-window|" + Marshal.GetLastWin32Error();',
  '    if (!IsWindow(second)) return "ERR|second-window|" + Marshal.GetLastWin32Error();',
  '    const uint SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_NOOWNERZORDER = 0x0200;',
  '    var flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER;',
  '    var batch = BeginDeferWindowPos(2);',
  '    if (batch == IntPtr.Zero) return "ERR|begin|" + Marshal.GetLastWin32Error();',
  '    batch = DeferWindowPos(batch, first, IntPtr.Zero, firstX, firstY, Math.Max(1, firstWidth), Math.Max(1, firstHeight), flags);',
  '    if (batch == IntPtr.Zero) return "ERR|first|" + Marshal.GetLastWin32Error();',
  '    batch = DeferWindowPos(batch, second, IntPtr.Zero, secondX, secondY, Math.Max(1, secondWidth), Math.Max(1, secondHeight), flags);',
  '    if (batch == IntPtr.Zero) return "ERR|second|" + Marshal.GetLastWin32Error();',
  '    if (!EndDeferWindowPos(batch)) return "ERR|end|" + Marshal.GetLastWin32Error();',
  '    return "OK|pair";',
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
  '      InvalidateRect(hWnd, IntPtr.Zero, true);',
  '      UpdateWindow(hWnd);',
  '      return applied;',
  '    } finally { Marshal.FreeHGlobal(memory); }',
  '  }',
  '}',
].join("\n");
const nativeTypeBase64 = Buffer.from(nativeTypeSource, "utf16le").toString("base64");

function writeLog(message) {
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.appendFileSync(path.join(app.getPath("userData"), "startup.log"), `${new Date().toISOString()} ${message}\n`, "utf8");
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
    "  [Parameter(Mandatory = $true)][ValidateSet('embed', 'embed-progman', 'move', 'hide', 'style', 'region', 'below')][string]$Action,",
    "  [long]$Hwnd, [long]$BelowHwnd = 0, [int]$X, [int]$Y, [int]$Width, [int]$Height, [int]$BlurEnabled = 0, [int]$RegionEnabled = 0, [int]$RegionRadius = 0",
    ")",
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "Add-Type -TypeDefinition ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" + nativeTypeBase64 + "')))",
    "$handle = [IntPtr]::new($Hwnd)",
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
function getNativePairScriptPath() {
  const userData = app.getPath("userData");
  fs.mkdirSync(userData, { recursive: true });
  const scriptPath = path.join(userData, "native-pair-bridge.ps1");
  {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      "Add-Type -TypeDefinition ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" + nativeTypeBase64 + "')))" ,
      "while ($line = [Console]::In.ReadLine()) {",
      "  try {",
      "    $request = $line | ConvertFrom-Json",
      "    $result = [DesktopBoardNativeMethods]::MovePairDetailed([IntPtr]::new([Int64]$request.firstHwnd), [Int32]$request.firstX, [Int32]$request.firstY, [Int32]$request.firstWidth, [Int32]$request.firstHeight, [IntPtr]::new([Int64]$request.secondHwnd), [Int32]$request.secondX, [Int32]$request.secondY, [Int32]$request.secondWidth, [Int32]$request.secondHeight)",
      "    [Console]::WriteLine(([string]$request.requestId + '|' + $result))",
      "    [Console]::Out.Flush()",
      "  } catch {",
      "    [Console]::WriteLine(([string]$request.requestId + '|ERR|pair|' + $_.Exception.Message))",
      "    [Console]::Out.Flush()",
      "  }",
      "}"
    ].join("\n");
    fs.writeFileSync(scriptPath, script, "utf8");
  }
  return scriptPath;
}
let nativePairSequence = 0;
let nativePairOutputBuffer = "";
const nativePairPending = new Map();
const nativeMoveQueues = new Map();
function settleNativePairPending(ok, reason) {
  for (const [requestId, pending] of nativePairPending) {
    clearTimeout(pending.timer);
    pending.resolve(ok);
    if (!ok) writeLog("native-pair-request-failed id=" + requestId + " reason=" + reason);
  }
  nativePairPending.clear();
}
function handleNativePairOutput(line) {
  const parts = String(line || "").trim().split("|");
  const requestId = parts.shift();
  if (!requestId) return;
  const ok = parts[0] === "OK";
  const detail = parts.join("|");
  const pending = nativePairPending.get(requestId);
  if (!pending) {
    writeLog("native-pair-bridge-unmatched id=" + requestId + " response=" + detail);
    return;
  }
  nativePairPending.delete(requestId);
  clearTimeout(pending.timer);
  if (!ok) writeLog("native-pair-bridge-response id=" + requestId + " " + detail);
  pending.resolve(ok);
}
function ensureNativePairBridge() {
  if (process.platform !== "win32") return null;
  if (nativePairBridge && !nativePairBridge.killed && !nativePairBridge.exitCode) return nativePairBridge;
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", getNativePairScriptPath()], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  nativePairBridge = child;
  nativePairOutputBuffer = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk) => {
    nativePairOutputBuffer += String(chunk);
    const lines = nativePairOutputBuffer.split(/\r?\n/);
    nativePairOutputBuffer = lines.pop() || "";
    for (const line of lines) if (line.trim()) handleNativePairOutput(line);
  });
  child.stderr?.on("data", (chunk) => writeLog("native-pair-bridge-stderr " + String(chunk).trim()));
  child.stdin?.on("error", (error) => { writeLog("native-pair-bridge-stdin-error " + (error?.stack || error)); settleNativePairPending(false, "stdin-error"); });
  child.on("error", (error) => { writeLog("native-pair-bridge-error " + (error?.stack || error)); settleNativePairPending(false, "spawn-error"); if (nativePairBridge === child) nativePairBridge = null; });
  child.on("exit", (code, signal) => { writeLog("native-pair-bridge-exit code=" + code + " signal=" + signal); settleNativePairPending(false, "exit-" + code); if (nativePairBridge === child) nativePairBridge = null; });
  writeLog("native-pair-bridge-started");
  return child;
}
function requestNativePair(request) {
  const bridge = ensureNativePairBridge();
  if (!bridge?.stdin?.writable) return Promise.resolve(false);
  const requestId = String(++nativePairSequence);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!nativePairPending.delete(requestId)) return;
      writeLog("native-pair-bridge-timeout id=" + requestId);
      resolve(false);
    }, 3000);
    nativePairPending.set(requestId, { resolve, timer });
    try {
      bridge.stdin.write(JSON.stringify({ ...request, requestId }) + "\n");
    } catch (error) {
      clearTimeout(timer);
      nativePairPending.delete(requestId);
      writeLog("native-pair-bridge-write-error id=" + requestId + " " + (error?.stack || error));
      resolve(false);
    }
  });
}
function pumpNativeMoveQueue(idValue, queue) {
  if (queue.inFlight || !queue.latest) return;
  const request = queue.latest;
  queue.latest = null;
  queue.inFlight = true;
  void requestNativePair(request).then((ok) => {
    queue.inFlight = false;
    if (queue.latest) {
      pumpNativeMoveQueue(idValue, queue);
      return;
    }
    for (const resolve of queue.waiters.splice(0)) resolve(ok);
    nativeMoveQueues.delete(idValue);
  });
}
function moveNativePair(idValue, contentWindow, contentBounds, blurWindow, blurBounds) {
  if (!contentWindow || !blurWindow || contentWindow.isDestroyed() || blurWindow.isDestroyed()) return Promise.resolve(false);
  const request = { firstHwnd: nativeHandle(contentWindow), firstX: contentBounds.x, firstY: contentBounds.y, firstWidth: contentBounds.width, firstHeight: contentBounds.height, secondHwnd: nativeHandle(blurWindow), secondX: blurBounds.x, secondY: blurBounds.y, secondWidth: blurBounds.width, secondHeight: blurBounds.height };
  let queue = nativeMoveQueues.get(idValue);
  if (!queue) {
    queue = { inFlight: false, latest: null, waiters: [] };
    nativeMoveQueues.set(idValue, queue);
  }
  queue.latest = request;
  const result = new Promise((resolve) => queue.waiters.push(resolve));
  pumpNativeMoveQueue(idValue, queue);
  return result;
}
function dataFile() { return path.join(app.getPath("userData"), "state.json"); }
function isoNow() { return new Date().toISOString(); }
function id(prefix) { return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }
function note(content) { const time = isoNow(); return { id: id("note"), content, createdAt: time, updatedAt: time, order: 0, reminder: { enabled: false, remindAt: "", advanceMinutes: 0, status: "none" } }; }
function task(title) { return { id: id("task"), title, status: "todo", createdAt: isoNow(), totalActiveMs: 0, events: [] }; }
function countdown() { return { targetAt: "", eventName: "", style: "aurora", frame: "hidden", windowModel: "compact" }; }
const CURRENT_STATE_VERSION = 6;

function initialState() {
  return {
    version: CURRENT_STATE_VERSION,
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

function writeStateDocument(value) {
  const target = dataFile();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = target + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), "utf8");
  try { fs.rmSync(target, { force: true }); } catch {}
  fs.renameSync(temporary, target);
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
    writeLog(`state-read-failed ${error?.message || error}`);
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
      content: cleanText(entry?.content, "新的记事"),
      order: Number.isFinite(Number(entry?.order)) ? Number(entry.order) : noteIndex,
      reminder: { enabled: false, remindAt: "", advanceMinutes: 0, status: "none", ...(entry?.reminder || {}) },
    })) : (rawType === "note" ? fallback.notes : []);
    const tasks = Array.isArray(item?.tasks) ? item.tasks.map((entry) => ({
      ...task("新的任务"), ...(entry || {}), id: typeof entry?.id === "string" ? entry.id : id("task"), title: cleanText(entry?.title, "新的任务"), events: Array.isArray(entry?.events) ? entry.events : [], totalActiveMs: Number(entry?.totalActiveMs) || 0,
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
  return { ...source, version: Math.max(CURRENT_STATE_VERSION, Number.isFinite(sourceVersion) ? sourceVersion : 1), desktopMode: source.desktopMode !== false, workspaces };
}

function persistState(next) {
  appState = normalizeState(next);
  writeStateDocument(appState);
  syncWorkspaceWindows(appState.workspaces);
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
  const window = new BrowserWindow({ x: renderBounds.x, y: renderBounds.y, width: renderBounds.width, height: renderBounds.height, minWidth: 1, minHeight: 1, frame: false, transparent: true, backgroundColor: "#00000000", show: false, resizable: false, movable: false, focusable: true, skipTaskbar: true, hasShadow: false, autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: true } });
  window.setAlwaysOnTop(process.env.DESKTOP_BOARD_TEST === "1" && surfaceMode === "overlay", "floating");
  window.setSkipTaskbar(true);
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const entry = { window, embedded: false, fallbackVisible: false, embedding: null, renderMode: isHiddenCountdown(workspace) ? "hidden" : "full", hiddenSurface: null, visualRegion: { enabled: false, x: 0, y: 0, width: 1, height: 1, radius: 0 }, visualPromise: Promise.resolve(false), visualBlur: null, visualTarget: null, hiddenBlurWindow: null, hiddenBlurReady: null, hiddenBlurEmbedded: false, hiddenBlurTarget: false, backdropKey: "", backdropData: "" };
  workspaceWindows.set(workspace.id, entry);
  window.webContents.on("did-finish-load", () => { writeLog("workspace-load id=" + workspace.id); void embedWorkspaceWindow(workspace.id); const current = readState().workspaces.find((item) => item.id === workspace.id); if (current) void applyWorkspaceVisual(workspace.id, current); });
  window.webContents.on("did-fail-load", (_event, code, description, url, mainFrame) => writeLog("workspace-load-failed id=" + workspace.id + " code=" + code + " description=" + description + " url=" + url + " mainFrame=" + mainFrame));
  window.webContents.on("render-process-gone", (_event, details) => writeLog("workspace-render-process-gone id=" + workspace.id + " reason=" + details.reason + " exitCode=" + details.exitCode));
  window.on("closed", () => { const current = workspaceWindows.get(workspace.id); if (current?.window === window) { destroyHiddenBlurWindow(workspace.id); workspaceWindows.delete(workspace.id); } });
  void loadRenderer(window, "#workspace=" + encodeURIComponent(workspace.id)).catch((error) => writeLog("workspace-load-rejected id=" + workspace.id + " " + (error?.stack || error)));
}
async function embedWorkspaceWindow(idValue, attempt = 0) {
  const entry = workspaceWindows.get(idValue);
  const workspace = readState().workspaces.find((item) => item.id === idValue);
  if (!entry || !workspace || entry.window.isDestroyed()) return false;
  if (entry.fallbackVisible) return scheduleNativeMove(idValue, workspace);
  if (entry.embedding) return entry.embedding;
  entry.embedding = Promise.resolve().then(async () => {
    const bounds = workspaceRenderBounds(idValue, workspace);
    const result = surfaceMode === "overlay" ? { ok: false, output: "overlay-mode" } : await runNative(surfaceMode === "progman" ? "embed-progman" : "embed", nativeHandle(entry.window), bounds.x, bounds.y, bounds.width, bounds.height);
    if (result.ok) {
      entry.embedded = true;
      entry.fallbackVisible = false;
      entry.embeddingParent = result.output;
      entry.window.setSkipTaskbar(true);
      entry.window.showInactive();
      writeLog("workspace-desktop-embedded id=" + idValue + " attempt=" + (attempt + 1) + " output=" + result.output + " bounds=" + JSON.stringify(bounds));
      void applyWorkspaceVisual(idValue, workspace);
      return true;
    }
    entry.embedded = false;
    entry.fallbackVisible = true;
    entry.window.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }, false);
    entry.window.setAlwaysOnTop(process.env.DESKTOP_BOARD_TEST === "1" && surfaceMode === "overlay", "floating");
    entry.window.setSkipTaskbar(true);
    entry.window.showInactive();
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
  entry.window.setBounds(bounds, false);
  return Promise.resolve(true);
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
  const request = async () => {
    const styled = await runNative("style", nativeHandle(entry.window), 0, 0, 1, 1, { blurEnabled });
    writeLog("workspace-native-visual id=" + idValue + " " + (styled.ok ? "OK|styled" : "ERR|style-failed") + " blur=" + blurEnabled + " compact=" + isHiddenCountdown(workspace) + " output=" + (styled.output || "<empty>"));
    if (!styled.ok) return false;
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
    if (workspaceWindows.has(workspace.id) && entry.window && !entry.window.isDestroyed() && entry.window.webContents) {
      void positionWorkspaceWindow(workspace.id, workspace);
      void applyWorkspaceVisual(workspace.id, workspace);
    }
  }
  setWorkspaceVisibility(readState().desktopMode);
  writeLog("workspace-sync count=" + workspaces.length + " ids=" + workspaces.map((workspace) => workspace.id).join(","));
}
function setWorkspaceVisibility(visible) {
  if (appState) appState.desktopMode = Boolean(visible);
  for (const [idValue, entry] of workspaceWindows) {
    if (entry.window.isDestroyed()) continue;
    if (visible) {
      const workspace = readState().workspaces.find((item) => item.id === idValue);
      const layout = workspace ? workspaceRenderBounds(idValue, workspace) : workspaceLayouts.get(idValue);
      if (workspace && layout) {
        void positionWorkspaceWindow(idValue, workspace).then((moved) => {
          if (!moved) writeLog("workspace-visible-move-failed id=" + idValue);
          if (!entry.window.isDestroyed()) {
            entry.window.showInactive();
            if (!entry.embedded) entry.window.moveTop();
          }
        });
      } else {
        entry.window.showInactive();
        if (!entry.embedded) entry.window.moveTop();
      }
      writeLog("workspace-visible id=" + idValue + " embedded=" + entry.embedded + " bounds=" + JSON.stringify(layout || entry.window.getBounds()) + " renderMode=" + entry.renderMode);
    } else {
      entry.window.hide();
      writeLog("workspace-hidden id=" + idValue);
    }
  }
}

function openManagerWindow(route = "#manager") {
  if (archiveWindow && !archiveWindow.isDestroyed()) { archiveWindow.close(); archiveWindow = null; writeLog("archive-window-closed-before-manager"); }
  if (managerWindow && !managerWindow.isDestroyed()) {
    void loadRenderer(managerWindow, route).catch((error) => writeLog("manager-route-load-rejected " + (error?.stack || error)));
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
  managerWindow = new BrowserWindow({ x, y, width, height, minWidth: Math.min(900, width), minHeight: Math.min(620, height), title: "桌面看板管理", backgroundColor: "#101722", show: true, autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: true } });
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
  tray.setToolTip("桌面看板");
  tray.on("click", () => openManagerWindow());
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "打开管理面板", click: () => openManagerWindow() },
    { label: "显示桌面工作区", click: () => { setWorkspaceVisibility(true); persistState({ ...readState(), desktopMode: true }); } },
    { label: "隐藏桌面工作区", click: () => { setWorkspaceVisibility(false); persistState({ ...readState(), desktopMode: false }); } },
    { type: "separator" },
    { label: "退出桌面看板", click: () => { isQuitting = true; app.quit(); } },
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
  if (changed) persistState({ ...state, workspaces });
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
  return dialog.showSaveDialog(owner, { title: "导出任务记录", defaultPath: path.join(app.getPath("documents"), `desktop-board-${new Date().toISOString().slice(0, 10)}.${payload.format}`), filters: payload.format === "csv" ? [{ name: "CSV 文件", extensions: ["csv"] }] : [{ name: "JSON 文件", extensions: ["json"] }] }).then((result) => {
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
    writeLog("second-instance argv=" + JSON.stringify(argv));
    openManagerWindow();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    readState();
    writeLog(`app-ready version=${app.getVersion()} packaged=${app.isPackaged} allowMultiple=${allowMultiple} argv=${JSON.stringify(process.argv)}`);
    ipcMain.handle("get-state", () => readState());
    ipcMain.handle("save-state", (_event, next) => persistState(next));
    ipcMain.handle("save-workspace", (_event, workspace) => persistState({ ...readState(), workspaces: readState().workspaces.map((item) => item.id === workspace.id ? workspace : item) }));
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
    ipcMain.handle("open-manager", () => { openManagerWindow(); return true; });
    ipcMain.handle("open-archive", () => { openArchiveWindow(); return true; });
    ipcMain.handle("export-data", (event, payload) => exportPayload(payload, BrowserWindow.fromWebContents(event.sender) || managerWindow));
    ipcMain.handle("show-item-in-folder", (_event, filePath) => { if (filePath) shell.showItemInFolder(filePath); return true; });
    ipcMain.handle("quit-app", () => { isQuitting = true; app.quit(); return true; });
    createTray();
    syncWorkspaceWindows(readState().workspaces);
    setWorkspaceVisibility(true);
    reminderTimer = setInterval(checkReminders, 10000);
    checkReminders();
    if (process.argv.includes("--desktop-board-open-manager")) openManagerWindow();
    app.on("activate", () => openManagerWindow());
  });
  app.on("before-quit", () => { writeLog("app-before-quit pid=" + process.pid); isQuitting = true; if (reminderTimer) clearInterval(reminderTimer); if (nativePairBridge && !nativePairBridge.killed) { try { nativePairBridge.stdin?.end(); } catch {} try { nativePairBridge.kill(); } catch {} nativePairBridge = null; } if (alignmentWindow && !alignmentWindow.isDestroyed()) alignmentWindow.destroy(); for (const entry of workspaceWindows.values()) if (!entry.window.isDestroyed()) entry.window.destroy(); });
  app.on("window-all-closed", () => { if (process.platform === "darwin" && !isQuitting) app.quit(); });
}
