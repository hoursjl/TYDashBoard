const RELEASES_URL = "https://github.com/hoursjl/TYDashBoard/releases/latest";

function createUpdateService({ app, autoUpdater, notify, beforeInstall, log = () => {}, portable = false, platform = process.platform }) {
  const kind = platform !== "win32" ? "unsupported" : portable ? "portable" : app.isPackaged ? "installer" : "development";
  let state = { kind, status: kind === "installer" ? "idle" : "disabled", currentVersion: app.getVersion(), version: null, percent: 0, message: "" };
  let startupTimer;
  let interval;
  let operation = false;
  const getState = () => ({ ...state });
  const publish = (patch) => {
    state = { ...state, ...patch };
    notify(getState());
  };
  const fail = (error) => {
    log(`update-error ${error?.stack || error}`);
    const missingRelease = /ERR_UPDATER_(NO_PUBLISHED_VERSIONS|LATEST_VERSION_NOT_FOUND|CHANNEL_FILE_NOT_FOUND)|404/.test(String(error?.code || "") + " " + String(error?.message || error));
    publish({ status: "error", message: missingRelease ? "更新源尚未就绪，请稍后重试或前往发布页下载。" : "更新失败，请检查网络连接后重试，或前往发布页下载。" });
  };

  if (kind === "installer") {
    // Downloads and restarts require an explicit user action.
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = { info: (message) => log(`update ${message}`), warn: (message) => log(`update-warning ${message}`), error: (message) => log(`update-error ${message}`), debug: () => {} };
    autoUpdater.on("checking-for-update", () => publish({ status: "checking", message: "", percent: 0 }));
    autoUpdater.on("update-available", (info) => publish({ status: "available", version: info.version, message: "", percent: 0 }));
    autoUpdater.on("update-not-available", () => publish({ status: "not-available", version: null, message: "", percent: 0 }));
    autoUpdater.on("download-progress", (progress) => publish({ status: "downloading", percent: Math.max(0, Math.min(100, Number(progress.percent) || 0)) }));
    autoUpdater.on("update-downloaded", (info) => publish({ status: "downloaded", version: info.version, percent: 100, message: "" }));
    autoUpdater.on("error", fail);
  }

  async function check() {
    if (kind !== "installer" || operation || ["downloading", "downloaded", "installing"].includes(state.status)) return getState();
    operation = true;
    publish({ status: "checking", message: "", percent: 0 });
    try { await autoUpdater.checkForUpdates(); } catch (error) { fail(error); }
    finally { operation = false; }
    return getState();
  }

  async function download() {
    if (kind !== "installer" || operation || state.status !== "available") return getState();
    operation = true;
    publish({ status: "downloading", message: "", percent: 0 });
    try { await autoUpdater.downloadUpdate(); } catch (error) { fail(error); }
    finally { operation = false; }
    return getState();
  }

  function install() {
    if (kind !== "installer" || operation || state.status !== "downloaded") return getState();
    publish({ status: "installing", message: "" });
    // Complete the IPC reply before the installer closes this process.
    setImmediate(() => {
      try { beforeInstall(); autoUpdater.quitAndInstall(true, true); } catch (error) { fail(error); }
    });
    return getState();
  }

  function start() {
    if (kind !== "installer" || startupTimer || interval) return;
    startupTimer = setTimeout(() => { startupTimer = null; void check(); }, 15000);
    interval = setInterval(() => { void check(); }, 6 * 60 * 60 * 1000);
    startupTimer.unref();
    interval.unref();
  }

  function stop() { clearTimeout(startupTimer); clearInterval(interval); startupTimer = null; interval = null; }
  return { getState, check, download, install, start, stop };
}

module.exports = { createUpdateService, RELEASES_URL };
