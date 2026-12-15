const { app, BrowserWindow, clipboard, dialog, nativeImage, protocol, screen } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { ASSET_ID } = require("./content.cjs");

const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_FONT_BYTES = 32 * 1024 * 1024;
const MAX_PIXELS = 24_000_000;
const IMAGE_TYPES = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"]);
const run = promisify(execFile);
const root = () => path.join(app.getPath("userData"), "assets");
const fileFor = (kind, id) => path.join(root(), kind, id + (kind === "font" ? ".font" : ".png"));
const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const imageSizes = new Map();
let preview = null;
let previewReady = null;
let previewOwner = null;
let previewRequest = 0;

protocol.registerSchemesAsPrivileged([{ scheme: "board-asset", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

async function writeAsset(kind, id, bytes) {
  const target = fileFor(kind, id);
  try { await fs.access(target); return; } catch {}
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, bytes);
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

async function storeImage(image) {
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  if (!width || !height || width * height > MAX_PIXELS) return null;
  const original = image.toPNG();
  if (original.length > MAX_IMAGE_BYTES) return null;
  const id = digest(original);
  const factor = Math.min(1, 160 / Math.max(width, height));
  const thumbnail = factor === 1 ? original : image.resize({ width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)), quality: "good" }).toPNG();
  await Promise.all([writeAsset("image", id, original), writeAsset("thumb", id, thumbnail)]);
  rememberImageSize(id, { width, height });
  return id;
}

function rememberImageSize(id, size) {
  if (imageSizes.size >= 160) imageSizes.delete(imageSizes.keys().next().value);
  imageSizes.set(id, size);
}

async function readClipboardPaths() {
  if (process.platform !== "win32") return [];
  const pathBuffer = clipboard.readBuffer("FileNameW");
  const paths = pathBuffer.toString("utf16le").split("\0").filter((value) => path.win32.isAbsolute(value));
  if (paths.length || !clipboard.availableFormats().length) return paths;
  // Explorer may publish a file drop list without the legacy FileNameW format.
  const command = "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); @(Get-Clipboard -Format FileDropList -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }) | ConvertTo-Json -Compress";
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], { timeout: 3000, maxBuffer: 65_536, windowsHide: true });
  if (!stdout.trim()) return [];
  const result = JSON.parse(stdout.trim());
  return Array.isArray(result) ? result : [result];
}

async function pasteImages(rendererImages) {
  const images = [];
  if (Array.isArray(rendererImages)) {
    for (const bytes of rendererImages.slice(0, 10)) {
      if (bytes instanceof Uint8Array && bytes.length <= MAX_IMAGE_BYTES) images.push(nativeImage.createFromBuffer(Buffer.from(bytes)));
    }
  }
  if (!images.length) {
    const clipboardImage = clipboard.readImage();
    if (!clipboardImage.isEmpty()) images.push(clipboardImage);
    else {
      for (const filename of (await readClipboardPaths()).slice(0, 10)) {
        if (typeof filename !== "string" || !path.isAbsolute(filename) || !IMAGE_TYPES.has(path.extname(filename).toLowerCase())) continue;
        const info = await fs.stat(filename).catch(() => null);
        if (!info?.isFile() || info.size > MAX_IMAGE_BYTES) continue;
        images.push(nativeImage.createFromBuffer(await fs.readFile(filename)));
      }
    }
  }
  const ids = [];
  for (const image of images) {
    const id = await storeImage(image);
    if (id) ids.push(id);
  }
  return ids;
}

async function importFont(owner) {
  const options = { title: "导入字体", properties: ["openFile"], filters: [{ name: "字体", extensions: ["ttf", "otf"] }] };
  const { canceled, filePaths } = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  if (canceled) return null;
  const source = filePaths[0];
  const stat = await fs.stat(source);
  if (!stat.isFile() || stat.size > MAX_FONT_BYTES || ![".ttf", ".otf"].includes(path.extname(source).toLowerCase())) throw new Error("invalid-font");
  const bytes = await fs.readFile(source);
  const header = bytes.subarray(0, 4);
  if (bytes.length < 12 || (header.toString("ascii") !== "OTTO" && header.toString("hex") !== "00010000")) throw new Error("invalid-font");
  const id = digest(bytes);
  await writeAsset("font", id, bytes);
  return { id, name: path.basename(source, path.extname(source)).slice(0, 120) };
}

function registerAssets() {
  protocol.handle("board-asset", async (request) => {
    const { hostname, pathname } = new URL(request.url);
    const id = pathname.slice(1);
    if (!["thumb", "image", "font"].includes(hostname) || !ASSET_ID.test(id)) return new Response(null, { status: 404 });
    try {
      return new Response(await fs.readFile(fileFor(hostname, id)), { headers: { "Content-Type": hostname === "font" ? "font/sfnt" : "image/png", "Access-Control-Allow-Origin": "*", "Cache-Control": "private, max-age=86400" } });
    } catch { return new Response(null, { status: 404 }); }
  });
}

async function showImage(sender, id, anchor) {
  if (!ASSET_ID.test(id) || !Number.isFinite(anchor?.x) || !Number.isFinite(anchor?.y)) return;
  const request = ++previewRequest;
  previewOwner = sender;
  let size = imageSizes.get(id);
  if (!size) {
    // The PNG header carries the original dimensions without decoding pixels.
    let handle;
    try {
      handle = await fs.open(fileFor("image", id), "r");
      const header = Buffer.alloc(24);
      const { bytesRead } = await handle.read(header);
      if (bytesRead !== header.length || header.toString("hex", 0, 8) !== "89504e470d0a1a0a") return;
      size = { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
      rememberImageSize(id, size);
    } catch { return; }
    finally { await handle?.close().catch(() => {}); }
  }
  if (request !== previewRequest || sender.isDestroyed()) return;
  if (!preview || preview.isDestroyed()) {
    preview = new BrowserWindow({ show: false, width: 1, height: 1, frame: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, resizable: false, backgroundColor: "#222633", webPreferences: { sandbox: true, contextIsolation: true } });
    preview.setIgnoreMouseEvents(true);
    previewReady = preview.loadFile(path.join(__dirname, "image-preview.html"));
  }
  const window = preview;
  await previewReady;
  if (request !== previewRequest || window.isDestroyed()) return;
  const display = screen.getDisplayNearestPoint({ x: Math.round(anchor.x), y: Math.round(anchor.y) });
  const area = display.workArea;
  const scale = Math.min(1 / display.scaleFactor, (area.width - 24) / size.width, (area.height - 24) / size.height);
  const width = Math.max(1, Math.floor(size.width * scale));
  const height = Math.max(1, Math.floor(size.height * scale));
  const preferRight = anchor.x + 20 + width <= area.x + area.width;
  const left = preferRight ? anchor.x + 20 : anchor.x - width - 20;
  const x = Math.round(Math.max(area.x, Math.min(area.x + area.width - width, left)));
  const y = Math.round(Math.max(area.y, Math.min(area.y + area.height - height, anchor.y + 18)));
  const url = `board-asset://image/${id}`;
  const loaded = await window.webContents.executeJavaScript(`window.showBoardImage(${JSON.stringify(url)})`);
  if (!loaded || request !== previewRequest || window.isDestroyed()) return;
  window.setBounds({ x, y, width, height });
  window.showInactive();
}

function hideImage(sender) {
  if (sender && previewOwner !== sender) return;
  previewRequest++;
  previewOwner = null;
  if (preview && !preview.isDestroyed()) preview.hide();
}

module.exports = { registerAssets, pasteImages, importFont, showImage, hideImage };
