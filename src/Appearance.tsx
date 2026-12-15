import { useEffect, useState } from "react";
import { Check, FolderOpen, Upload } from "lucide-react";
import { assetUrl } from "./content";
import { UpdateSettings } from "./UpdateSettings";

export const themes = [["cloud", "云白"], ["apricot", "暖杏"], ["violet", "雾紫"], ["night", "墨夜"]] as const;
export type Theme = typeof themes[number][0];
export type Preferences = { theme: Theme; followSystem: boolean; syncWorkspace: boolean; font: string; fontSize: number; fontColor: string | null; fonts: { id: string; name: string }[]; debugLogs: boolean };
export const defaultPreferences: Preferences = { theme: "cloud", followSystem: false, syncWorkspace: true, font: "Microsoft YaHei UI", fontSize: 16, fontColor: null, fonts: [], debugLogs: false };

export function useTheme(preferences = defaultPreferences, workspace = false) {
  useEffect(() => {
    const source = window.matchMedia("(prefers-color-scheme: dark)");
    const html = document.documentElement;
    const apply = () => {
      html.dataset.theme = workspace && !preferences.syncWorkspace ? "classic" : preferences.followSystem ? (source.matches ? "night" : "cloud") : preferences.theme;
      html.style.setProperty("--board-font", preferences.fonts.some((font) => font.id === preferences.font) ? "BoardImported, 'Microsoft YaHei UI', sans-serif" : `"${preferences.font}", "Microsoft YaHei UI", sans-serif`);
      html.style.setProperty("--board-font-size", preferences.fontSize + "px");
      if (preferences.fontColor) html.style.setProperty("--board-text-color", preferences.fontColor);
      else html.style.removeProperty("--board-text-color");
    };
    apply();
    source.addEventListener("change", apply);
    return () => source.removeEventListener("change", apply);
  }, [preferences, workspace]);
  useEffect(() => {
    const id = preferences.font;
    if (!/^[a-f0-9]{64}$/.test(id)) return;
    const definition = document.createElement("style");
    definition.textContent = `@font-face{font-family:BoardImported;src:url('${assetUrl("font", id)}');font-display:swap}`;
    document.head.append(definition);
    return () => definition.remove();
  }, [preferences.font]);
}

export function BooleanControl({ label, enabled, onChange, disabled }: { label: string; enabled: boolean; onChange: () => void; disabled?: boolean }) {
  return <button className="v1-toggle" type="button" aria-label={label} aria-pressed={enabled} disabled={disabled} onClick={onChange}>{enabled ? "已开启" : "已关闭"}</button>;
}

export function Appearance({ preferences, update }: { preferences: Preferences; update: (patch: Partial<Preferences>) => void }) {
  const [error, setError] = useState("");
  const [fontSize, setFontSize] = useState(String(preferences.fontSize));
  useEffect(() => setFontSize(String(preferences.fontSize)), [preferences.fontSize]);
  const importFont = async () => {
    setError("");
    try { await window.desktopBoard?.importFont(); } catch { setError("无法导入该字体，请选择有效的 TTF 或 OTF 文件。"); }
  };
  return <>
    <header className="v1-page-header"><div><h1>外观</h1><p>设置主题、字体、字号和正文颜色。</p></div></header>
    <section className="v1-card theme-panel">
      <h2 id="theme-heading">主题</h2>
      <fieldset className="theme-choices" aria-labelledby="theme-heading">
        {themes.map(([id, title]) => <label className="theme-choice" key={id}>
          <input type="radio" name="theme" value={id} checked={!preferences.followSystem && preferences.theme === id} onChange={() => update({ theme: id, followSystem: false })} />
          <span className="theme-swatch" data-palette={id} aria-hidden="true"><i><b /><b /><b /></i></span>
          <span className="theme-caption">{title}<Check size={15} aria-hidden="true" /></span>
        </label>)}
      </fieldset>
      <div className="v1-setting-row"><strong>跟随 Windows 浅色与深色</strong><BooleanControl label="跟随 Windows 浅色与深色" enabled={preferences.followSystem} onChange={() => update({ followSystem: !preferences.followSystem })} /></div>
      <div className="v1-setting-row"><strong>同步主题到桌面工作区</strong><BooleanControl label="同步主题到桌面工作区" enabled={preferences.syncWorkspace} onChange={() => update({ syncWorkspace: !preferences.syncWorkspace })} /></div>
    </section>
    <div className="v1-appearance-columns">
      <section className="v1-card"><h2>桌面工作区预览</h2><div className="sample-desktop" data-palette={preferences.syncWorkspace ? undefined : "classic"}>
        <div className="sample-widget"><strong>随手记</strong><p>周末去海边，记得带上<mark>相机</mark>。</p><p className="sample-indent">1. 看一眼潮汐时间</p></div>
        <div className="sample-widget"><strong>今日任务</strong><p>□ 整理出行计划</p><p>□ 给照片做备份</p></div>
        <div className="sample-widget sample-timer"><small>距周末出发还有</small><b>02 天 08 小时 36 分</b></div>
      </div></section>
      <section className="v1-card"><h2>正文样式</h2>
        <label className="v1-setting-row"><strong>字体</strong><select aria-label="正文字体" value={preferences.font} onChange={(event) => update({ font: event.target.value })}>
          <option value="Microsoft YaHei UI">微软雅黑 UI</option><option value="Microsoft YaHei">微软雅黑</option><option value="SimSun">宋体</option><option value="SimHei">黑体</option><option value="DengXian">等线</option><option value="KaiTi">楷体</option><option value="Segoe UI">Segoe UI</option>
          {preferences.fonts.map((font) => <option key={font.id} value={font.id}>{font.name}</option>)}
        </select></label>
        <label className="v1-setting-row"><strong>字号</strong><span className="v1-inline"><input aria-label="正文字号" type="number" min="10" max="36" value={fontSize} onChange={(event) => {
          setFontSize(event.target.value);
          if (event.target.value && event.target.validity.valid) update({ fontSize: Number(event.target.value) });
        }} onBlur={() => setFontSize(String(preferences.fontSize))} /> px</span></label>
        <div className="v1-setting-row"><label htmlFor="board-text-color"><strong>正文颜色</strong></label><span className="v1-inline">
          <input id="board-text-color" type="color" value={preferences.fontColor ?? "#223651"} onChange={(event) => update({ fontColor: event.target.value })} />
          <button className="v1-button" type="button" disabled={!preferences.fontColor} onClick={() => update({ fontColor: null })}>跟随主题</button>
        </span></div>
        <button className="v1-button" onClick={() => void importFont()}><Upload size={15} />导入字体</button>
        {error && <p className="v1-error" role="status">{error}</p>}
      </section>
    </div>
  </>;
}

export function ApplicationSettings({ preferences, update, autoStart, onAutoStart }: { preferences: Preferences; update: (patch: Partial<Preferences>) => void; autoStart: boolean | null; onAutoStart: () => void }) {
  const [error, setError] = useState("");
  const openLogs = async () => {
    try { setError(await window.desktopBoard?.openLogs() ? "无法打开日志目录" : ""); } catch { setError("无法打开日志目录"); }
  };
  return <><header className="v1-page-header"><div><h1>应用设置</h1><p>管理启动方式、软件更新和诊断日志。</p></div></header>
    <UpdateSettings />
    <section className="v1-card v1-settings-card"><h2>启动</h2><div className="v1-setting-row"><div><strong>开机自启动</strong><small>登录 Windows 时打开 TYDashBoard</small></div><BooleanControl label="开机自启动" enabled={autoStart === true} disabled={autoStart === null} onChange={onAutoStart} /></div></section>
    <section className="v1-card v1-settings-card"><h2>诊断</h2><div className="v1-setting-row"><div><strong>调试日志</strong><small>关闭时保留简洁日志，开启后记录详细运行信息</small></div><BooleanControl label="调试日志" enabled={preferences.debugLogs} onChange={() => update({ debugLogs: !preferences.debugLogs })} /></div>
    <div className="v1-setting-row"><strong>日志文件</strong><button className="v1-button" onClick={() => void openLogs()}><FolderOpen size={15} />打开日志目录</button></div>{error && <p className="v1-error" role="status">{error}</p>}</section>
  </>;
}
