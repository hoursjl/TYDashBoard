import { useEffect, useState } from "react";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { version } from "../package.json";

export type UpdateStatus = {
  kind: "installer" | "portable" | "development" | "unsupported";
  status: "disabled" | "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "installing" | "error";
  currentVersion: string;
  version: string | null;
  percent: number;
  message: string;
};

export function UpdateSettings() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const api = window.desktopBoard;
    if (!api) return;
    let active = true;
    let received = false;
    // Subscribe first so a completed request cannot overwrite a newer event.
    const unsubscribe = api.onUpdateStatus((next) => { received = true; if (active) setStatus(next); });
    void api.getUpdateStatus().then((next) => { if (active && !received) setStatus(next); }).catch(() => { if (active) setError("无法读取更新状态，请重新打开应用设置。"); });
    return () => { active = false; unsubscribe(); };
  }, []);

  const act = async (action: "checkForUpdates" | "downloadUpdate" | "installUpdate" | "openUpdatePage") => {
    if (!window.desktopBoard) return;
    setBusy(true);
    setError("");
    try { await window.desktopBoard[action](); } catch { setError("操作失败，请稍后重试。"); }
    finally { setBusy(false); }
  };
  const working = busy || status?.status === "checking" || status?.status === "downloading" || status?.status === "installing";
  const descriptions = {
    disabled: status?.kind === "portable" ? "便携版请前往发布页下载新版，退出程序后替换 EXE，用户数据会保留。" : "请使用 Windows 安装版接收在线更新。",
    idle: "启动后自动检查更新，也可以手动检查。",
    checking: "正在检查更新…",
    available: `发现新版本 ${status?.version}，下载后可重启安装。`,
    "not-available": "当前已是最新版本。",
    downloading: `正在下载 ${status?.version}：${Math.floor(status?.percent || 0)}%`,
    downloaded: `新版本 ${status?.version} 已下载。重启安装会关闭全部工作区，保留用户数据。`,
    installing: "正在退出并安装更新…",
    error: status?.message || "更新失败，请稍后重试。",
  };
  return <section className="v1-card v1-settings-card update-settings" aria-labelledby="update-heading">
    <h2 id="update-heading">软件更新</h2>
    <p>当前版本 {status?.currentVersion || version}</p>
    <p role="status" className={status?.status === "error" ? "v1-error" : undefined}>{status ? descriptions[status.status] : "正在读取更新状态…"}</p>
    {status?.status === "downloading" && <progress aria-label="更新下载进度" max="100" value={status.percent} />}
    <div className="update-actions">
      {status?.kind === "installer" && !["available", "downloaded", "installing", "downloading"].includes(status.status) && <button className="v1-button" disabled={working} onClick={() => void act("checkForUpdates")}><RefreshCw size={15} />检查更新</button>}
      {status?.status === "available" && <button className="v1-button" disabled={working} onClick={() => void act("downloadUpdate")}><Download size={15} />下载更新</button>}
      {status?.status === "downloaded" && <button className="v1-button" disabled={working} onClick={() => void act("installUpdate")}><RefreshCw size={15} />重启并安装</button>}
      <button className="v1-button" disabled={busy} onClick={() => void act("openUpdatePage")}><ExternalLink size={15} />前往发布页</button>
    </div>
    {error && <p className="v1-error" role="alert">{error}</p>}
  </section>;
}
