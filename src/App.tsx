import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { AlarmClock, Archive, ArchiveRestore, CalendarDays, Check, CheckCircle2, ChevronDown, Edit3, Eye, EyeOff, LayoutGrid, Lock, Pause, Play, Plus, RotateCcw, Settings2, Sparkles, StickyNote, Timer, Trash2, Unlock, X } from "lucide-react";

type WorkspaceType = "note" | "task" | "countdown";
type CountdownStyle = "plain" | "aurora" | "sunset" | "neon" | "ocean" | "spectrum";
type CountdownFrame = "hidden";
type CountdownConfig = { targetAt: string; eventName: string; style: CountdownStyle; frame: CountdownFrame; windowModel: "compact" };
type TaskStatus = "todo" | "running" | "paused" | "completed";
type ReminderStatus = "none" | "scheduled" | "snoozed" | "triggered";
type Reminder = { enabled: boolean; remindAt: string; advanceMinutes: number; status: ReminderStatus; triggeredAt?: string };
type NoteItem = { id: string; content: string; createdAt: string; updatedAt: string; order: number; reminder: Reminder };
type TaskEvent = { type: string; at: string };
type TaskItem = { id: string; title: string; status: TaskStatus; createdAt: string; startedAt?: string; completedAt?: string; activeStartedAt?: string; totalActiveMs: number; events: TaskEvent[] };
type Workspace = { id: string; type: WorkspaceType; title: string; x: number; y: number; width: number; height: number; opacity: number; blur: number; editMode: boolean; collapsed: boolean; notes: NoteItem[]; tasks: TaskItem[]; countdown: CountdownConfig };
type AppState = { version: number; desktopMode: boolean; workspaces: Workspace[] };
type WorkspaceBounds = { x: number; y: number; width: number; height: number };
type AlignmentWorkspace = WorkspaceBounds & { id: string };
type AlignmentModel = { activeId: string; originX: number; originY: number; workspaces: AlignmentWorkspace[] };
type ResizeEdges = { left: boolean; top: boolean; right: boolean; bottom: boolean };
type WorkspaceInteraction = { kind: "drag" | "resize"; edges?: ResizeEdges; startScreenX: number; startScreenY: number; x: number; y: number; width: number; height: number };

const SNAP_DISTANCE = 10;
const ALIGNMENT_OVERLAP = 12;
const NEIGHBOR_DISTANCE = 96;

function overlapLength(firstStart: number, firstEnd: number, secondStart: number, secondEnd: number) {
  return Math.min(firstEnd, secondEnd) - Math.max(firstStart, secondStart);
}

function snapWorkspaceBounds(activeId: string, raw: WorkspaceBounds, workspaces: Workspace[]) {
  const next = { ...raw };
  const others = workspaces.filter((workspace) => workspace.id !== activeId);
  const yCandidates: Array<{ value: number; distance: number }> = [];
  for (const other of others) {
    const horizontalOverlap = overlapLength(next.x, next.x + next.width, other.x, other.x + other.width); const horizontalGap = horizontalOverlap > 0 ? 0 : Math.min(Math.abs(next.x + next.width - other.x), Math.abs(other.x + other.width - next.x)); if (horizontalOverlap <= ALIGNMENT_OVERLAP && horizontalGap > NEIGHBOR_DISTANCE) continue;
    const topDistance = Math.abs(next.y - other.y);
    const bottomDistance = Math.abs(next.y + next.height - (other.y + other.height));
    if (topDistance <= SNAP_DISTANCE) yCandidates.push({ value: other.y, distance: topDistance });
    if (bottomDistance <= SNAP_DISTANCE) yCandidates.push({ value: other.y + other.height - next.height, distance: bottomDistance });
  }
  const bestY = yCandidates.sort((first, second) => first.distance - second.distance)[0];
  if (bestY) next.y = bestY.value;

  const alignedOthers = others.filter((workspace) => overlapLength(next.y, next.y + next.height, workspace.y, workspace.y + workspace.height) > ALIGNMENT_OVERLAP);
  const xCandidates: Array<{ value: number; distance: number }> = [];
  for (let i = 0; i < alignedOthers.length; i += 1) {
    for (let j = i + 1; j < alignedOthers.length; j += 1) {
      const pair = [alignedOthers[i], alignedOthers[j]].sort((first, second) => first.x - second.x);
      const left = pair[0];
      const right = pair[1];
      const fixedGap = right.x - (left.x + left.width);
      if (fixedGap < 0) continue;
      const targets = [
        left.x - next.width - fixedGap,
        right.x + right.width + fixedGap,
      ];
      const middleSpace = right.x - (left.x + left.width);
      if (middleSpace >= next.width) targets.push(left.x + left.width + (middleSpace - next.width) / 2);
      for (const target of targets) {
        const distance = Math.abs(next.x - target);
        if (distance <= SNAP_DISTANCE) xCandidates.push({ value: target, distance });
      }
    }
  }
  const bestX = xCandidates.sort((first, second) => first.distance - second.distance)[0];
  if (bestX) next.x = Math.round(bestX.value);
  return { ...next, x: Math.round(next.x), y: Math.round(next.y) };
}

const api = () => window.desktopBoard;
const isoNow = () => new Date().toISOString();
const newId = (prefix: string) => prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
const emptyReminder = (): Reminder => ({ enabled: false, remindAt: "", advanceMinutes: 0, status: "none" });
const emptyCountdown = (): CountdownConfig => ({ targetAt: "", eventName: "", style: "aurora", frame: "hidden", windowModel: "compact" });
const makeNote = (content: string): NoteItem => ({ id: newId("note"), content, createdAt: isoNow(), updatedAt: isoNow(), order: 0, reminder: emptyReminder() });
const makeTask = (title: string): TaskItem => ({ id: newId("task"), title, status: "todo", createdAt: isoNow(), totalActiveMs: 0, events: [] });
function fallbackState(): AppState { return { version: 4, desktopMode: true, workspaces: [{ id: "local-note", type: "note", title: "随手记", x: 52, y: 84, width: 360, height: 420, opacity: 0.78, blur: 32, editMode: false, collapsed: false, notes: [makeNote("记录一个想法")], tasks: [], countdown: emptyCountdown() }, { id: "local-task", type: "task", title: "今日任务", x: 444, y: 84, width: 390, height: 460, opacity: 0.82, blur: 32, editMode: false, collapsed: false, notes: [], tasks: [makeTask("整理桌面工作区")], countdown: emptyCountdown() }] }; }
function formatDuration(ms: number) { const total = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(total / 3600); const m = Math.floor((total % 3600) / 60); const s = total % 60; return h ? h + "小时 " + String(m).padStart(2, "0") + "分" : m ? m + "分 " + String(s).padStart(2, "0") + "秒" : s + "秒"; }
function formatDate(value?: string) { return value ? new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : "未设置"; }
function formatCountdownTarget(value: string) { const date = new Date(value); if (!value || Number.isNaN(date.getTime())) return "尚未设置目标时间"; const pad = (part: number) => String(part).padStart(2, "0"); return date.getFullYear() + "年" + pad(date.getMonth() + 1) + "月" + pad(date.getDate()) + "日" + pad(date.getHours()) + "时" + pad(date.getMinutes()) + "分" + pad(date.getSeconds()) + "秒"; }
function getCountdownParts(value: string, now = Date.now()) { if (!value) return { state: "unset" as const, days: 0, hours: 0, minutes: 0, seconds: 0 }; const target = new Date(value).getTime(); if (!Number.isFinite(target)) return { state: "unset" as const, days: 0, hours: 0, minutes: 0, seconds: 0 }; const remaining = Math.max(0, target - now); const total = Math.floor(remaining / 1000); return { state: target <= now ? "expired" as const : "active" as const, days: Math.floor(total / 86400), hours: Math.floor((total % 86400) / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60 }; }
function toLocalDateTime(value?: string) { if (!value) return ""; const date = new Date(value); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
function fromLocalDateTime(value: string) { return value ? new Date(value).toISOString() : ""; }
function useBoardState() { const [state, setState] = useState<AppState | null>(null); useEffect(() => { let active = true; const board = api(); void (board ? board.getState() : Promise.resolve(fallbackState())).then((value) => { if (active) setState(value as AppState); }); const off = board?.onStateChanged((next) => setState(next as AppState)); return () => { active = false; off?.(); }; }, []); return state; }
async function saveState(next: AppState) { const result = await api()?.saveState(next); return (result as AppState | undefined) || next; }
async function saveWorkspace(workspace: Workspace) { const result = await api()?.saveWorkspace(workspace); return result as AppState | undefined; }
function useRouteClass(route: string) { useEffect(() => { document.body.className = route; if (route === "workspace-route" || route === "alignment-route") { document.documentElement.style.background = "transparent"; document.body.style.background = "transparent"; } else { document.documentElement.style.background = ""; document.body.style.background = ""; } return () => { document.body.className = ""; document.documentElement.style.background = ""; document.body.style.background = ""; }; }, [route]); }

function useHashRoute() { const [hash, setHash] = useState(window.location.hash); useEffect(() => { const onHashChange = () => setHash(window.location.hash); window.addEventListener("hashchange", onHashChange); return () => window.removeEventListener("hashchange", onHashChange); }, []); return hash; }

function App() { const hash = useHashRoute(); const route = hash.startsWith("#workspace=") ? "workspace-route" : hash === "#guides" ? "alignment-route" : hash === "#archive" ? "archive-route" : "manager-route"; useRouteClass(route); if (hash.startsWith("#workspace=")) return <WorkspaceWindow id={decodeURIComponent(hash.slice("#workspace=".length))} />; if (hash === "#guides") return <AlignmentOverlay />; if (hash === "#archive") return <ArchiveWindow />; return <ManagerWindow />; }

function AlignmentOverlay() {
  const [model, setModel] = useState<AlignmentModel | null>(null);
  useEffect(() => { let active = true; const board = api(); void board?.getAlignmentModel().then((next) => { if (active && next) setModel(next as AlignmentModel); }); const off = board?.onAlignmentChanged((next) => setModel(next as AlignmentModel)); return () => { active = false; off?.(); }; }, []);
  if (!model || !model.activeId) return null;
  const rects = model.workspaces;
  const activeId = model.activeId;
  const gaps: Array<{ key: string; kind: "x" | "y" | "equal-gap"; left: number; top: number; width?: number; height?: number; value: number; label?: string }> = [];
  const edges: Array<{ key: string; kind: "top" | "bottom"; left: number; top: number; width: number; label: string }> = [];
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const first = rects[i]; const second = rects[j];
      if (first.id !== activeId && second.id !== activeId) continue;
      const overlapY = overlapLength(first.y, first.y + first.height, second.y, second.y + second.height);
      const overlapX = overlapLength(first.x, first.x + first.width, second.x, second.x + second.width);
      if (overlapY > ALIGNMENT_OVERLAP) {
        const left = first.x <= second.x ? first : second; const right = left.id === first.id ? second : first; const distance = right.x - (left.x + left.width);
        if (distance > 0) gaps.push({ key: "x-" + left.id + "-" + right.id, kind: "x", left: left.x + left.width, top: Math.round(Math.max(left.y, right.y) + overlapY / 2), width: distance, value: distance });
      }
      if (overlapX > ALIGNMENT_OVERLAP) {
        const top = first.y <= second.y ? first : second; const bottom = top.id === first.id ? second : first; const distance = bottom.y - (top.y + top.height);
        if (distance > 0) gaps.push({ key: "y-" + top.id + "-" + bottom.id, kind: "y", left: Math.round(Math.max(top.x, bottom.x) + overlapX / 2), top: top.y + top.height, height: distance, value: distance });
      }
      if (Math.abs(first.y - second.y) <= 1) {
        const left = Math.min(first.x, second.x) - 8; const right = Math.max(first.x + first.width, second.x + second.width) + 8;
        edges.push({ key: "top-" + first.id + "-" + second.id, kind: "top", left, top: first.y, width: right - left, label: "上边沿对齐" });
      }
      if (Math.abs((first.y + first.height) - (second.y + second.height)) <= 1) {
        const left = Math.min(first.x, second.x) - 8; const right = Math.max(first.x + first.width, second.x + second.width) + 8;
        edges.push({ key: "bottom-" + first.id + "-" + second.id, kind: "bottom", left, top: first.y + first.height, width: right - left, label: "下边沿对齐" });
      }
    }
  }
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      for (let k = j + 1; k < rects.length; k += 1) {
        const group = [rects[i], rects[j], rects[k]];
        if (!group.some((rect) => rect.id === activeId)) continue;
        const commonY = Math.min(...group.map((rect) => rect.y + rect.height)) - Math.max(...group.map((rect) => rect.y));
        if (commonY <= ALIGNMENT_OVERLAP) continue;
        const ordered = [...group].sort((first, second) => first.x - second.x);
        const firstGap = ordered[1].x - (ordered[0].x + ordered[0].width);
        const secondGap = ordered[2].x - (ordered[1].x + ordered[1].width);
        if (firstGap < 0 || secondGap < 0 || Math.abs(firstGap - secondGap) > SNAP_DISTANCE * 1.5) continue;
        const value = Math.round((firstGap + secondGap) / 2);
        const lineTop = Math.round(Math.max(...group.map((rect) => rect.y)) - 18);
        gaps.push({ key: "equal-a-" + ordered[0].id + "-" + ordered[1].id, kind: "equal-gap", left: ordered[0].x + ordered[0].width, top: lineTop, width: firstGap, value, label: "等间距" });
        gaps.push({ key: "equal-b-" + ordered[1].id + "-" + ordered[2].id, kind: "equal-gap", left: ordered[1].x + ordered[1].width, top: lineTop, width: secondGap, value, label: "等间距" });
      }
    }
  }
  return <main className="alignment-overlay" aria-hidden="true">{rects.map((rect) => <div key={rect.id} className={"guide-rect " + (rect.id === activeId ? "active" : "")} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />)}{edges.map((edge) => <div key={edge.key} className={"guide-edge " + edge.kind} style={{ left: edge.left, top: edge.top, width: edge.width }}><span>{edge.label}</span></div>)}{gaps.map((gap) => <div key={gap.key} className={"guide-gap " + gap.kind} style={{ left: gap.left, top: gap.top, width: gap.width, height: gap.height }}><span>{gap.label ? gap.label + " " : ""}{gap.value}px</span></div>)}</main>;
}

function ManagerWindow() {
  const state = useBoardState();
  const [notice, setNotice] = useState("");
  const [autoStart, setAutoStart] = useState<boolean | null>(null);
  const [blurBusy, setBlurBusy] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const board = api();
    if (!board) return;
    void board.getAutoStart().then((enabled) => setAutoStart(Boolean(enabled)));
  }, []);
  if (!state) return <Loading />;
  const update = async (workspaceId: string, patch: Partial<Workspace>) => {
    if (Object.prototype.hasOwnProperty.call(patch, "blur")) {
      const board = api();
      if (board?.setWorkspaceBlur) {
        setBlurBusy((current) => ({ ...current, [workspaceId]: true }));
        try {
          const result = await board.setWorkspaceBlur(workspaceId, Number(patch.blur) > 0);
          if (!result.ok) setNotice("背景虚化未能完成切换，请稍后重试");
        } finally {
          setBlurBusy((current) => ({ ...current, [workspaceId]: false }));
        }
        return;
      }
    }
    await saveState({ ...state, workspaces: state.workspaces.map((workspace) => workspace.id === workspaceId ? { ...workspace, ...patch } : workspace) });
  };
  const addWorkspace = async (type: WorkspaceType) => {
    const offset = state.workspaces.length * 28;
    const workspace: Workspace = {
      id: newId("workspace"),
      type,
      title: type === "note" ? "记事工作区" : type === "task" ? "任务工作区" : "倒计时区",
      x: 80 + offset,
      y: 90 + offset,
      width: type === "note" ? 360 : type === "task" ? 390 : 500,
      height: type === "note" ? 380 : type === "task" ? 440 : 164,
      opacity: 0.8,
      blur: 32,
      editMode: true,
      collapsed: false,
      notes: type === "note" ? [makeNote("新的记事")] : [],
      tasks: type === "task" ? [makeTask("新的任务")] : [],
      countdown: emptyCountdown(),
    };
    await saveState({ ...state, workspaces: [...state.workspaces, workspace], desktopMode: true });
    setNotice("已新增工作区");
  };
  const remove = async (workspaceId: string) => {
    if (state.workspaces.length <= 1) { setNotice("至少保留一个工作区"); return; }
    if (!window.confirm("确定删除这个工作区吗？其中的内容也会从桌面移除。")) return;
    await saveState({ ...state, workspaces: state.workspaces.filter((workspace) => workspace.id !== workspaceId) });
  };
  const toggleDesktop = async () => {
    const visible = !state.desktopMode;
    await saveState({ ...state, desktopMode: visible });
    setNotice(visible ? "工作区已显示" : "工作区已隐藏");
  };
  const toggleAutoStart = async () => {
    const next = await api()?.setAutoStart(!(autoStart ?? false));
    setAutoStart(Boolean(next));
    setNotice(next ? "已开启开机自启动" : "已关闭开机自启动");
  };
  const running = state.workspaces.reduce((sum, workspace) => sum + workspace.tasks.filter((task) => task.status === "running").length, 0);
  const completed = state.workspaces.reduce((sum, workspace) => sum + workspace.tasks.filter((task) => task.events.some((event) => event.type === "completed")).length, 0);
  const countdowns = state.workspaces.filter((workspace) => workspace.type === "countdown").length;
  return <main className="manager-shell">
    <header className="topbar"><div className="brand"><div className="brand-mark"><LayoutGrid size={19} /></div><div><strong>桌面看板</strong><span>桌面工作区 · 记事、任务与倒计时</span></div></div><div className="top-actions"><span className="system-pill"><span className="status-dot" /> 运行中</span><button className="button secondary" onClick={() => void toggleDesktop()}>{state.desktopMode ? <EyeOff size={15} /> : <Eye size={15} />}{state.desktopMode ? "隐藏工作区" : "显示工作区"}</button><button className="button secondary" onClick={() => void api()?.openArchive()}><Archive size={15} />任务归档</button><button className="button secondary" onClick={() => void toggleAutoStart()}><Settings2 size={15} />开机自启动：{autoStart === null ? "读取中" : autoStart ? "开" : "关"}</button><button className="button primary" onClick={() => void api()?.quit()}>退出</button></div></header>
    <section className="hero"><div><div className="eyebrow">DESKTOP WORKSPACES</div><h1>把重要的事放在桌面上。</h1><p>工作区直接位于桌面背景层，只在卡片范围内显示和交互。锁定后保持安静，解锁后可以拖动位置与大小。</p></div><div className="hero-orb"><Sparkles size={31} /></div></section>
    <section className="stat-grid"><Stat label="工作区" value={String(state.workspaces.length)} hint="可独立设置类型" /><Stat label="进行中" value={String(running)} hint="正在运行的任务" /><Stat label="已完成" value={String(completed)} hint="后台保留的完成记录" /><Stat label="倒计时" value={String(countdowns)} hint="独立显示的事件" /><Stat label="桌面状态" value={state.desktopMode ? "显示" : "隐藏"} hint="系统托盘常驻" /></section>
    <section className="section-head"><div><h2>工作区列表</h2><p>管理每个桌面工作区的类型、锁定状态和视觉效果。</p></div><div className="add-buttons"><button className="button secondary" onClick={() => void addWorkspace("note")}><Plus size={15} />新增记事栏</button><button className="button secondary" onClick={() => void addWorkspace("task")}><Plus size={15} />新增任务栏</button><button className="button primary" onClick={() => void addWorkspace("countdown")}><Plus size={15} />新增倒计时区</button></div></section>
    <section className="workspace-admin-grid">{state.workspaces.map((workspace) => <WorkspaceAdminCard key={workspace.id} workspace={workspace} onUpdate={update} onDelete={remove} blurBusy={Boolean(blurBusy[workspace.id])} />)}</section>{notice && <div className="manager-toast" onAnimationEnd={() => setNotice("")}><CheckCircle2 size={15} />{notice}</div>}
  </main>;
}
function Stat({ label, value, hint }: { label: string; value: string; hint: string }) { return <div className="stat-card"><span>{label}</span><strong>{value}</strong><small>{hint}</small></div>; }
function WorkspaceAdminCard({ workspace, onUpdate, onDelete, blurBusy }: { workspace: Workspace; onUpdate: (id: string, patch: Partial<Workspace>) => Promise<void>; onDelete: (id: string) => Promise<void>; blurBusy: boolean }) {
  const locked = !workspace.editMode;
  const typeLabel = workspace.type === "note" ? "记事栏" : workspace.type === "task" ? "任务栏" : "倒计时区";
  const countdown = workspace.countdown || emptyCountdown();
  const [previewStyle, setPreviewStyle] = useState<CountdownStyle>(countdown.style);
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const [opacityDraft, setOpacityDraft] = useState(() => String(Math.round(workspace.opacity * 100)));
  useEffect(() => setPreviewStyle(countdown.style), [countdown.style]);
  useEffect(() => setOpacityDraft(String(Math.round(workspace.opacity * 100))), [workspace.opacity]);
  const patchCountdown = (patch: Partial<CountdownConfig>) => void onUpdate(workspace.id, { countdown: { ...countdown, ...patch } });
  const previewCountdown = { ...countdown, style: previewStyle };
  const commitOpacity = () => {
    const parsed = Number(opacityDraft);
    const nextPercent = Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : Math.round(workspace.opacity * 100);
    setOpacityDraft(String(nextPercent));
    if (nextPercent !== Math.round(workspace.opacity * 100)) {
      void onUpdate(workspace.id, { opacity: nextPercent / 100 });
    }
  };
  const updateOpacityFromRange = (value: string) => {
    const nextPercent = Number(value);
    setOpacityDraft(String(nextPercent));
    void onUpdate(workspace.id, { opacity: nextPercent / 100 });
  };
  return <article className="admin-card">
    <div className="admin-card-head">
      <div className={"type-icon " + workspace.type}><span>{workspace.type === "note" ? <StickyNote size={18} /> : workspace.type === "task" ? <Check size={18} /> : <Timer size={18} />}</span></div>
      <div className="admin-title"><input value={workspace.title} aria-label="工作区名称" onChange={(event) => void onUpdate(workspace.id, { title: event.target.value })} /><span>{typeLabel} · {locked ? "已锁定" : "编辑中"}</span></div>
      <button className={"icon-action " + (locked ? "" : "active")} title={locked ? "解锁工作区" : "锁定工作区"} onClick={() => void onUpdate(workspace.id, { editMode: locked })}>{locked ? <Lock size={16} /> : <Unlock size={16} />}</button>
      <button className="icon-action danger" title="删除工作区" onClick={() => void onDelete(workspace.id)}><Trash2 size={16} /></button>
    </div>
    <div className="admin-fields">
      <label className="type-field"><span>类型</span><select value={workspace.type} onChange={(event) => { const type = event.target.value as WorkspaceType; void onUpdate(workspace.id, { type, notes: type === "note" ? workspace.notes : [], tasks: type === "task" ? workspace.tasks : [] }); }}><option value="note">记事栏</option><option value="task">任务栏</option><option value="countdown">倒计时区</option></select></label>
      <label className="opacity-field"><span className="field-label"><span>透明度</span><b>{Math.round(workspace.opacity * 100)}%</b></span><div className="opacity-control"><input className="opacity-range" type="range" min="0" max="100" step="1" value={Math.round(workspace.opacity * 100)} onChange={(event) => updateOpacityFromRange(event.target.value)} /><div className="opacity-number-wrap"><input className="opacity-number" type="number" min="0" max="100" step="1" inputMode="numeric" aria-label="透明度百分比" value={opacityDraft} onChange={(event) => setOpacityDraft(event.target.value)} onBlur={commitOpacity} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} /><span>%</span></div></div></label>
      <label className="toggle-field"><span>背景虚化</span><button type="button" className={"toggle-button " + (workspace.blur > 0 ? "on" : "")} onClick={() => void onUpdate(workspace.id, { blur: workspace.blur > 0 ? 0 : 32 })} disabled={blurBusy} aria-busy={blurBusy} aria-pressed={workspace.blur > 0}>{workspace.blur > 0 ? "已开启" : "已关闭"}</button></label>
    </div>
    {workspace.type === "countdown" && <><div className="countdown-admin-fields"><label>事件名称（可选）<input value={countdown.eventName} placeholder="例如：旅行出发" onChange={(event) => patchCountdown({ eventName: event.target.value })} /></label><label>目标时间<div className="countdown-datetime-wrap"><input ref={dateInputRef} className="countdown-datetime-input" type="datetime-local" value={toLocalDateTime(countdown.targetAt)} min={toLocalDateTime(new Date().toISOString())} onChange={(event) => patchCountdown({ targetAt: fromLocalDateTime(event.target.value) })} /><button type="button" className="date-picker-button icon-only" aria-label="打开目标时间选择器" title="打开日历并选择目标日期和时间" onClick={() => { const input = dateInputRef.current; if (!input) return; if (typeof input.showPicker === "function") input.showPicker(); else input.focus(); }}><CalendarDays size={18} strokeWidth={2.7} /></button></div></label><label>数字效果<div className="countdown-select-wrap"><select className="countdown-style-select" value={countdown.style} onChange={(event) => { const style = event.target.value as CountdownStyle; setPreviewStyle(style); patchCountdown({ style }); }}><option value="plain">普通效果</option><option value="aurora">极光流彩</option><option value="sunset">暖阳渐变</option><option value="neon">霓虹脉冲</option><option value="ocean">深海蓝</option><option value="spectrum">炫彩分色</option></select><ChevronDown size={14} aria-hidden="true" /></div></label><label>显示形式<b>紧凑计时区</b></label></div><CountdownPreview countdown={previewCountdown} /></>}
    <div className="admin-meta"><span>位置 {workspace.x}, {workspace.y}</span><span>尺寸 {workspace.width} × {workspace.height}</span><span>{workspace.type === "note" ? workspace.notes.length + " 条记事" : workspace.type === "task" ? workspace.tasks.filter((task) => task.status !== "completed").length + " 项未完成" : countdown.targetAt ? "目标 " + formatDate(countdown.targetAt) : "尚未设置目标"}</span></div>
  </article>;
}
function WorkspaceWindow({ id }: { id: string }) {
  const state = useBoardState();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [draft, setDraft] = useState("");
  const [reminderId, setReminderId] = useState<string | null>(null);
  const [dueId, setDueId] = useState<string | null>(null);
  const [celebrate, setCelebrate] = useState("");
  const [interaction, setInteraction] = useState<"drag" | "resize" | null>(null);
  const interactionRef = useRef<WorkspaceInteraction | null>(null);
  const workspaceRef = useRef<Workspace | null>(null);
  const workspacesRef = useRef<Workspace[]>([]);
  const previewFrameRef = useRef<number | null>(null);
  const pendingPreviewRef = useRef<WorkspaceBounds | null>(null);

  

  useEffect(() => {
    const next = state?.workspaces.find((item) => item.id === id) || null;
    setWorkspace(next);
    workspaceRef.current = next;
    workspacesRef.current = state?.workspaces || [];
  }, [state, id]);

  useEffect(() => {
    const active = interactionRef.current;
    if (!active) return;
    const flushPreview = () => {
      previewFrameRef.current = null;
      const pending = pendingPreviewRef.current;
      pendingPreviewRef.current = null;
      if (pending) api()?.previewWorkspaceBounds(id, pending);
    };
    const queuePreview = (bounds: WorkspaceBounds) => {
      pendingPreviewRef.current = bounds;
      if (previewFrameRef.current === null) previewFrameRef.current = window.requestAnimationFrame(flushPreview);
    };
    const move = (event: PointerEvent) => {
      const current = workspaceRef.current;
      if (!current) return;
      const pointerX = Number.isFinite(event.screenX) ? event.screenX : event.clientX;
      const pointerY = Number.isFinite(event.screenY) ? event.screenY : event.clientY;
      const dx = pointerX - active.startScreenX;
      const dy = pointerY - active.startScreenY;
      const minimum = current.type === "countdown" ? { width: 280, height: 118 } : { width: 280, height: 180 };
      let bounds: WorkspaceBounds;
      if (active.kind === "drag") {
        bounds = snapWorkspaceBounds(id, { x: Math.round(active.x + dx), y: Math.round(active.y + dy), width: active.width, height: active.height }, workspacesRef.current);
      } else {
        const edges = active.edges || { left: false, top: false, right: true, bottom: true };
        let left = active.x;
        let top = active.y;
        let right = active.x + active.width;
        let bottom = active.y + active.height;
        if (edges.left) left = Math.min(right - minimum.width, active.x + dx);
        if (edges.right) right = Math.max(left + minimum.width, active.x + active.width + dx);
        if (edges.top) top = Math.min(bottom - minimum.height, active.y + dy);
        if (edges.bottom) bottom = Math.max(top + minimum.height, active.y + active.height + dy);
        bounds = { x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) };
      }
      workspaceRef.current = { ...current, ...bounds };
      queuePreview(bounds);
    };
    const up = () => {
      if (previewFrameRef.current !== null) {
        window.cancelAnimationFrame(previewFrameRef.current);
        previewFrameRef.current = null;
      }
      const pending = pendingPreviewRef.current;
      pendingPreviewRef.current = null;
      if (pending) api()?.previewWorkspaceBounds(id, pending);
      const next = workspaceRef.current;
      interactionRef.current = null;
      setInteraction(null);
      if (next) {
        setWorkspace(next);
        void api()?.setWorkspaceBounds(id, { x: next.x, y: next.y, width: next.width, height: next.height });
      }
      void api()?.endWorkspaceInteraction();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("pointercancel", up, { once: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (previewFrameRef.current !== null) window.cancelAnimationFrame(previewFrameRef.current);
      previewFrameRef.current = null;
      pendingPreviewRef.current = null;
    };
  }, [id, interaction]);

  if (!workspace) return <Loading />;
  const countdown = workspace.countdown || emptyCountdown();
  const update = (patch: Partial<Workspace>) => {
    const next = { ...workspace, ...patch };
    workspaceRef.current = next;
    setWorkspace(next);
    void saveWorkspace(next);
  };
  const updateNote = (noteId: string, patch: Partial<NoteItem>) => update({ notes: workspace.notes.map((note) => note.id === noteId ? { ...note, ...patch, updatedAt: isoNow() } : note) });
  const updateTask = async (taskId: string, status: TaskStatus) => {
    const current = workspace.tasks.find((task) => task.id === taskId);
    if (!current || current.status === "completed") return;
    const now = isoNow();
    let next = { ...current, status };
    if (status === "running") next = { ...next, startedAt: current.startedAt || now, activeStartedAt: now, events: [...current.events, { type: "started", at: now }] };
    if (status === "paused") {
      const extra = current.activeStartedAt ? Math.max(0, Date.now() - new Date(current.activeStartedAt).getTime()) : 0;
      next = { ...next, activeStartedAt: undefined, totalActiveMs: current.totalActiveMs + extra, events: [...current.events, { type: "paused", at: now }] };
    }
    if (status === "completed") {
      const extra = current.activeStartedAt ? Math.max(0, Date.now() - new Date(current.activeStartedAt).getTime()) : 0;
      next = { ...next, activeStartedAt: undefined, completedAt: now, totalActiveMs: current.totalActiveMs + extra, events: [...current.events, { type: "completed", at: now }] };
      setCelebrate(current.title);
      window.setTimeout(() => setCelebrate(""), 2200);
    }
    await saveWorkspace({ ...workspace, tasks: workspace.tasks.map((task) => task.id === taskId ? next : task) });
  };
  const addItem = () => {
    const value = draft.trim();
    if (!value) return;
    if (workspace.type === "note") update({ notes: [...workspace.notes, { ...makeNote(value), order: workspace.notes.length }] });
    else if (workspace.type === "task") update({ tasks: [...workspace.tasks, makeTask(value)] });
    setDraft("");
  };
  const removeNote = (noteId: string) => { if (window.confirm("确定删除这条记事吗？")) update({ notes: workspace.notes.filter((note) => note.id !== noteId) }); };
  const clearNotes = () => { if (workspace.notes.length && window.confirm("确定清空全部记事吗？此操作不可恢复。")) update({ notes: [] }); };
  const begin = (event: React.PointerEvent, kind: "drag" | "resize", edges?: ResizeEdges) => {
    if (!workspace.editMode) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLElement;
    try { target.setPointerCapture(event.pointerId); } catch {}
    const pointerX = Number.isFinite(event.screenX) ? event.screenX : event.clientX;
    const pointerY = Number.isFinite(event.screenY) ? event.screenY : event.clientY;
    interactionRef.current = { kind, edges, startScreenX: pointerX, startScreenY: pointerY, x: workspace.x, y: workspace.y, width: workspace.width, height: workspace.height };
    setInteraction(kind);
    void api()?.beginWorkspaceInteraction(id);
  };
  const beginCountdown = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const edgeSize = 14;
    const edges = { left: event.clientX - rect.left <= edgeSize, top: event.clientY - rect.top <= edgeSize, right: rect.right - event.clientX <= edgeSize, bottom: rect.bottom - event.clientY <= edgeSize };
    const resizing = edges.left || edges.top || edges.right || edges.bottom;
    begin(event, resizing ? "resize" : "drag", resizing ? edges : undefined);
  };
  const dueNote = workspace.notes.find((note) => note.id === dueId) || null;
  const reminderNote = workspace.notes.find((note) => note.id === reminderId) || null;
  const workspaceSummary = workspace.editMode ? "编辑模式·可拖动和调整大小" : workspace.type === "note" ? workspace.notes.length + " 条记事" : workspace.type === "task" ? workspace.tasks.filter((task) => task.status !== "completed").length + " 项未完成" : countdown.targetAt ? (countdown.eventName || formatCountdownTarget(countdown.targetAt)) : "尚未设置目标";
  const countdownFrame = workspace.type === "countdown" ? "hidden" : "minimal";
  return <main style={{ "--panel-opacity": Math.max(0, Math.min(1, 1 - workspace.opacity)), "--panel-blur": workspace.blur + "px" } as CSSProperties} className={"desktop-workspace " + (workspace.editMode ? "editing" : "locked") + (workspace.type === "countdown" ? " countdown-workspace" : "")}>
    <article className={"glass-card " + (workspace.blur > 0 ? "glass-enabled" : "glass-disabled") + (workspace.type === "countdown" ? " countdown-frame-" + countdownFrame + " countdown-compact" : "")}>
      <header className="workspace-bar" onPointerDown={(event) => begin(event, "drag")}><div className="workspace-heading"><div className={"workspace-symbol " + workspace.type}><span>{workspace.type === "note" ? <StickyNote size={16} /> : workspace.type === "task" ? <Check size={16} /> : <Timer size={16} />}</span></div><div className="heading-copy">{workspace.editMode ? <input value={workspace.title} aria-label="工作区名称" onChange={(event) => update({ title: event.target.value })} onPointerDown={(event) => event.stopPropagation()} /> : <strong>{workspace.title}</strong>}<small>{workspaceSummary}</small></div></div><div className="workspace-actions"><button className="round-button" title={workspace.editMode ? "锁定工作区" : "解锁工作区"} onPointerDown={(event) => event.stopPropagation()} onClick={() => update({ editMode: !workspace.editMode })}>{workspace.editMode ? <Unlock size={15} /> : <Lock size={15} />}</button><button className="round-button" title="打开管理面板" onPointerDown={(event) => event.stopPropagation()} onClick={() => void api()?.openManager()}><Settings2 size={15} /></button></div></header>
      {workspace.type === "note" ? <div className="workspace-body">{workspace.notes.map((note) => <NoteRow key={note.id} note={note} onEdit={(content) => updateNote(note.id, { content })} onDelete={() => removeNote(note.id)} onReminder={() => setReminderId(note.id)} />)}<AddRow value={draft} onChange={setDraft} onAdd={addItem} placeholder="添加一条记事………"/>{workspace.notes.length === 0 && <Empty label="暂无记事" />}</div> : workspace.type === "task" ? <div className="workspace-body">{workspace.tasks.filter((task) => task.status !== "completed").map((task) => <TaskRow key={task.id} task={task} onEdit={(title) => update({ tasks: workspace.tasks.map((entry) => entry.id === task.id ? { ...entry, title } : entry) })} onStatus={(status) => void updateTask(task.id, status)} onDelete={() => update({ tasks: workspace.tasks.filter((entry) => entry.id !== task.id) })} />)}<AddRow value={draft} onChange={setDraft} onAdd={addItem} placeholder="添加一个任务………"/>{workspace.tasks.filter((task) => task.status !== "completed").length === 0 && <Empty label="暂无未完成任务" />}</div> : <CountdownBody countdown={countdown} onPointerDown={workspace.editMode ? beginCountdown : undefined} />}
      <footer className="workspace-footer"><span>{workspace.type === "note" ? workspace.notes.length + " 条记事 · " + workspace.notes.filter((note) => note.reminder.enabled).length + " 个提醒" : workspace.type === "task" ? workspace.tasks.filter((task) => task.status === "completed").length + " 个已完成" : countdown.targetAt ? "目标：" + formatCountdownTarget(countdown.targetAt) : "请在管理面板设置目标时间"}</span>{workspace.type === "note" ? <button className="footer-link" onClick={clearNotes}><Trash2 size={12} />清空</button> : workspace.type === "task" ? <button className="footer-link" onClick={() => void api()?.openArchive()}><Archive size={12} />归档</button> : <button className="footer-link" onClick={() => void api()?.openManager()}><Settings2 size={12} />设置</button>}</footer>
      {workspace.editMode && countdownFrame !== "hidden" && <div className="resize-handle" onPointerDown={(event) => begin(event, "resize")} />}
      {reminderNote && <ReminderEditor note={reminderNote} onClose={() => setReminderId(null)} onSave={(reminder) => { updateNote(reminderNote.id, { reminder }); setReminderId(null); }} />}
      {dueNote && <ReminderDue note={dueNote} onClose={() => setDueId(null)} onSnooze={(minutes) => { updateNote(dueNote.id, { reminder: { ...dueNote.reminder, status: "snoozed", remindAt: new Date(Date.now() + minutes * 60000).toISOString() } }); setDueId(null); }} />}
      {celebrate && <Celebration title={celebrate} />}
    </article>
  </main>;
}

function CountdownBody({ countdown, onPointerDown }: { countdown: CountdownConfig; onPointerDown?: React.PointerEventHandler<HTMLDivElement> }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!countdown.targetAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [countdown.targetAt]);
  const parts = getCountdownParts(countdown.targetAt, now);
  const eventName = countdown.eventName.trim();
  const title = eventName || (countdown.targetAt ? formatCountdownTarget(countdown.targetAt) : "尚未设置目标时间");
  const distanceLabel = eventName
    ? "距" + eventName + "还有"
    : countdown.targetAt
      ? "距" + formatCountdownTarget(countdown.targetAt) + "还有"
      : "距目标时间还有";
  const isHiddenFrame = countdown.frame === "hidden";
  const countdownContent = parts.state === "unset" ? <div className="countdown-empty">请在管理面板设置未来的目标时间</div> : parts.state === "expired" ? <div className="countdown-expired">事件已到达</div> : <div className="countdown-grid">{[[parts.days, "天"], [parts.hours, "小时"], [parts.minutes, "分钟"], [parts.seconds, "秒"]].map(([value, label]) => <div className="countdown-unit" key={String(label)}><b className="countdown-digit">{String(value).padStart(2, "0")}</b><span>{label}</span></div>)}</div>;
  return <div className={"countdown-body countdown-" + countdown.style + (isHiddenFrame ? " countdown-body-hidden" : "")} onPointerDown={onPointerDown}>
    <div className="countdown-surface">
      <div className="countdown-title" title={isHiddenFrame ? distanceLabel : undefined}><Timer size={17} /><span>{isHiddenFrame ? distanceLabel : (eventName ? eventName : "距离目标时间")}</span></div>
      {!isHiddenFrame && <strong className="countdown-target">{title}</strong>}
      {countdownContent}
      {!isHiddenFrame && <small className="countdown-hint">倒计时每秒更新一次，数据会随工作区自动保存。</small>}
    </div>
  </div>;
}

function CountdownPreview({ countdown }: { countdown: CountdownConfig }) {
  return <div className={"countdown-preview countdown-" + countdown.style} aria-label="倒计时数字效果预览">
    <span className="countdown-preview-label">{countdown.eventName.trim() || "数字效果预览"}</span>
    <div className="countdown-grid">{[["12", "天"], ["08", "小时"], ["36", "分钟"], ["24", "秒"]].map(([value, label]) => <div className="countdown-unit" key={label}><b className="countdown-digit">{value}</b><span>{label}</span></div>)}</div>
  </div>;
}

function NoteRow({ note, onEdit, onDelete, onReminder }: { note: NoteItem; onEdit: (content: string) => void; onDelete: () => void; onReminder: () => void }) { const reminderClass = note.reminder.enabled ? note.reminder.status === "triggered" ? "due" : "set" : "muted"; return <div className={"note-line " + reminderClass}><span className="bullet">•</span><input value={note.content} aria-label="记事内容" onChange={(event) => onEdit(event.target.value)} /><div className="line-actions"><button className={"alarm-icon " + reminderClass} title={note.reminder.enabled ? "提醒 " + formatDate(note.reminder.remindAt) : "设置提醒"} onClick={onReminder}><AlarmClock size={14} /></button><button className="delete-icon" title="删除记事" onClick={onDelete}><X size={14} /></button></div>{note.reminder.enabled && <small>{note.reminder.status === "triggered" ? "已提醒" : formatDate(note.reminder.remindAt)}</small>}</div>; }
function AddRow({ value, onChange, onAdd, placeholder }: { value: string; onChange: (value: string) => void; onAdd: () => void; placeholder: string }) { return <div className="add-row"><input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") onAdd(); }} /><button title="添加" onClick={onAdd}><Plus size={15} /></button></div>; }
function TaskRow({ task, onEdit, onStatus, onDelete }: { task: TaskItem; onEdit: (title: string) => void; onStatus: (status: TaskStatus) => void; onDelete: () => void }) { return <div className={"task-line " + task.status}><div className="task-title"><span className="task-status-dot" /><input value={task.title} aria-label="任务内容" onChange={(event) => onEdit(event.target.value)} /><button className="delete-icon" title="删除任务" onClick={onDelete}><X size={13} /></button></div><div className="task-bottom"><div className="task-controls">{task.status === "running" ? <button title="暂停" onClick={() => onStatus("paused")}><Pause size={11} />暂停</button> : <button title="继续" onClick={() => onStatus("running")}><Play size={11} />继续</button>}<button className="finish" title="完成" onClick={() => onStatus("completed")}><Check size={11} />完成</button></div></div></div>; }
function Empty({ label }: { label: string }) { return <div className="empty-state"><CheckCircle2 size={21} /><span>{label}</span></div>; }
function ReminderEditor({ note, onClose, onSave }: { note: NoteItem; onClose: () => void; onSave: (reminder: Reminder) => void }) { const [value, setValue] = useState(toLocalDateTime(note.reminder.remindAt)); const [advance, setAdvance] = useState(String(note.reminder.advanceMinutes || 0)); return <div className="modal-layer"><div className="small-modal"><div className="modal-head"><div><span className="eyebrow">NOTE REMINDER</span><h3>设置定时提醒</h3></div><button className="icon-action" onClick={onClose}><X size={15} /></button></div><p className="modal-note">{note.content || "未填写内容"}</p><label>提醒时间<input type="datetime-local" value={value} onChange={(event) => setValue(event.target.value)} /></label><label>提前提醒<select value={advance} onChange={(event) => setAdvance(event.target.value)}><option value="0">准时提醒</option><option value="5">提前 5 分钟</option><option value="10">提前 10 分钟</option><option value="30">提前 30 分钟</option></select></label><div className="modal-actions"><button className="button secondary" onClick={() => onSave({ ...emptyReminder(), status: "none" })}>取消提醒</button><button className="button primary" disabled={!value} onClick={() => onSave({ enabled: true, remindAt: fromLocalDateTime(value), advanceMinutes: Number(advance), status: "scheduled" })}>保存提醒</button></div></div></div>; }
function ReminderDue({ note, onClose, onSnooze }: { note: NoteItem; onClose: () => void; onSnooze: (minutes: number) => void }) { return <div className="modal-layer"><div className="due-modal"><div className="celebrate-badge"><AlarmClock size={25} /></div><span className="eyebrow">提醒时间到了</span><h3>{note.content}</h3><p>这是你为这条记事设置的提醒。</p><div className="modal-actions"><button className="button secondary" onClick={onClose}>知道了</button><button className="button primary" onClick={() => onSnooze(10)}>延后 10 分钟</button></div></div></div>; }
function Celebration({ title }: { title: string }) { return <div className="celebration"><div className="celebration-stars"><Sparkles size={23} /></div><strong>完成得漂亮！</strong><span>“{title}” 已完成</span><small>又向目标前进了一步。</small></div>; }

function ArchiveWindow() { const state = useBoardState(); const [period, setPeriod] = useState<"all" | "day" | "month" | "year">("all"); const from = useMemo(() => { const now = new Date(); if (period === "day") return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(); if (period === "month") return new Date(now.getFullYear(), now.getMonth(), 1).getTime(); if (period === "year") return new Date(now.getFullYear(), 0, 1).getTime(); return 0; }, [period]); if (!state) return <Loading />; const all = state.workspaces.flatMap((workspace) => workspace.tasks.filter((task) => task.events.some((event) => event.type === "completed")).map((task) => ({ ...task, workspaceTitle: workspace.title, workspaceId: workspace.id }))); const completed = all.filter((task) => new Date(task.completedAt || 0).getTime() >= from).sort((a, b) => new Date(b.completedAt || 0).getTime() - new Date(a.completedAt || 0).getTime()); const restore = async (workspaceId: string, taskId: string) => { const next = { ...state, workspaces: state.workspaces.map((workspace) => workspace.id === workspaceId ? { ...workspace, tasks: workspace.tasks.map((task) => task.id === taskId ? { ...task, status: "todo" as TaskStatus, events: [...task.events, { type: "reopened", at: isoNow() }] } : task) } : workspace) }; await saveState(next); }; const exportData = async (format: "json" | "csv") => { const content = format === "json" ? JSON.stringify({ exportedAt: isoNow(), period, tasks: completed }, null, 2) : ["任务,工作区,完成时间,专注时长,暂停次数", ...completed.map((task) => [task.title, task.workspaceTitle, formatDate(task.completedAt), formatDuration(task.totalActiveMs), task.events.filter((event) => event.type === "paused").length].map((value) => "\"" + String(value).replaceAll("\"", "\"\"") + "\"").join(","))].join("\n"); await api()?.exportData({ format, content }); }; return <main className="archive-shell"><header className="topbar"><div className="brand"><div className="brand-mark"><Archive size={19} /></div><div><strong>任务归档</strong><span>已完成任务与专注记录</span></div></div><div className="top-actions"><button className="button secondary" onClick={() => void api()?.openManager()}><Settings2 size={15} />返回管理面板</button></div></header><section className="archive-panel"><div className="archive-toolbar"><div><div className="eyebrow">TASK HISTORY</div><h1>完成记录</h1></div><div className="period-tabs">{([ ["all", "全部"], ["day", "今天"], ["month", "本月"], ["year", "今年"] ] as const).map(([key, label]) => <button className={period === key ? "active" : ""} key={key} onClick={() => setPeriod(key)}>{label}</button>)}</div></div><div className="archive-summary"><Stat label="完成任务" value={String(completed.length)} hint="当前筛选范围" /><Stat label="完成次数" value={String(completed.reduce((sum, task) => sum + task.events.filter((event) => event.type === "completed").length, 0))} hint="包含重复完成记录" /><Stat label="累计专注" value={formatDuration(completed.reduce((sum, task) => sum + task.totalActiveMs, 0))} hint="按任务累计" /></div><div className="archive-list">{completed.length === 0 ? <div className="archive-empty"><ArchiveRestore size={28} /><strong>还没有完成记录</strong><span>完成任务后，这里会保留可恢复的历史。</span></div> : completed.map((task) => <div className="archive-item" key={task.workspaceId + "-" + task.id}><div className="archive-task-icon"><Check size={16} /></div><div className="archive-task-main"><strong>{task.title}</strong><span>{task.workspaceTitle} · 暂停 {task.events.filter((event) => event.type === "paused").length} 次 · {formatDuration(task.totalActiveMs)}</span></div><time>{formatDate(task.completedAt)}</time><button className="button secondary" disabled={task.status !== "completed"} onClick={() => void restore(task.workspaceId, task.id)}><RotateCcw size={14} />{task.status === "completed" ? "恢复" : "已恢复"}</button></div>)}</div><footer className="archive-footer"><span>完成任务仍保存在后台，可恢复到桌面继续统计。</span><div><button className="button secondary" onClick={() => void exportData("json")}>导出 JSON</button><button className="button primary" onClick={() => void exportData("csv")}>导出 CSV</button></div></footer></section></main>; }
function Loading() { return <div className="loading"><div className="loading-spinner" /><span>正在加载桌面看板…</span></div>; }
export default App;
