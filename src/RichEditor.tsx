import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent } from "react";
import { Palette, RotateCcw } from "lucide-react";
import { assetUrl, type RichLine, type RichRun, type RichText } from "./content";

const prefix = /^(?:\d+|[a-z]|\((?:\d+|[a-z])\))\. /i;
const imageId = /^[a-f0-9]{64}$/;
const colors = [["炭灰", "#6c7484"], ["珊瑚", "#d15454"], ["橙色", "#bd6b36"], ["青绿", "#2c8f82"], ["蓝色", "#4686d8"], ["紫色", "#a46acf"]] as const;

function rgbToHex(value: string) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value);
  return match ? "#" + match.slice(1).map((channel) => Number(channel).toString(16).padStart(2, "0")).join("") : undefined;
}

function readEditor(root: HTMLElement): RichText {
  const lines: RichLine[] = [{ indent: false, runs: [] }];
  let current = lines[0];
  const newline = () => {
    current = { indent: false, runs: [] };
    lines.push(current);
  };
  const append = (run: RichRun) => {
    const last = current.runs[current.runs.length - 1];
    if ("text" in run && last && "text" in last && last.color === run.color) last.text += run.text;
    else current.runs.push(run);
  };
  function walk(node: Node, color?: string) {
    if (node.nodeType === Node.TEXT_NODE) {
      const segments = (node.textContent || "").replaceAll("\u00a0", " ").split(/\r\n?|\n/);
      segments.forEach((part, index) => {
        if (index !== 0) newline();
        if (part) append(color ? { text: part, color } : { text: part });
      });
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.tagName === "IMG") {
      const id = node.dataset.image;
      if (id && imageId.test(id)) append({ image: id });
      return;
    }
    if (node.tagName === "BR") {
      if (node.nextSibling) newline();
      return;
    }
    const own = rgbToHex(node.style.color || node.getAttribute("color") || "");
    for (const child of node.childNodes) walk(child, own || color);
  }
  const children = [...root.childNodes];
  children.forEach((node, index) => {
    if (node instanceof HTMLElement && /^(DIV|P)$/.test(node.tagName)) {
      if (index !== 0) newline();
      current.indent = node.dataset.indent === "true";
      for (const child of node.childNodes) walk(child);
    } else walk(node);
  });
  return { lines };
}

function makeImage(id: string) {
  const image = document.createElement("img");
  image.src = assetUrl("thumb", id);
  image.dataset.image = id;
  image.setAttribute("contenteditable", "false");
  image.draggable = false;
  image.alt = "图片缩略图";
  image.tabIndex = 0;
  return image;
}

function drawEditor(root: HTMLElement, value: RichText) {
  const fragment = document.createDocumentFragment();
  for (const line of value.lines) {
    const block = document.createElement("div");
    if (line.indent) block.dataset.indent = "true";
    for (const run of line.runs) {
      if ("image" in run) block.append(makeImage(run.image));
      else if (run.color) {
        const span = document.createElement("span");
        span.style.color = run.color;
        span.textContent = run.text;
        block.append(span);
      } else block.append(run.text);
    }
    if (!block.childNodes.length) block.append(document.createElement("br"));
    fragment.append(block);
  }
  root.replaceChildren(fragment);
}

function selectedLine(root: HTMLDivElement) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !root.contains(selection.anchorNode)) return null;
  const range = selection.getRangeAt(0);
  let block: Node | null = range.startContainer;
  while (block && block !== root && block.parentNode !== root) block = block.parentNode;
  if (!(block instanceof HTMLDivElement) || block === root) return null;
  const before = range.cloneRange();
  before.selectNodeContents(block);
  before.setEnd(range.startContainer, range.startOffset);
  return { block, before: before.toString().replaceAll("\u00a0", " "), collapsed: range.collapsed };
}

type Props = { value: RichText; label: string; placeholder?: string; onChange: (value: RichText) => void; onSubmit?: () => void; };
export function RichEditor({ value, label, placeholder, onChange, onSubmit }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const savedSelection = useRef<Range | null>(null);
  const last = useRef("");
  const composing = useRef(false);
  const enter = useRef(false);
  const [selected, setSelected] = useState(false);
  const [pasteError, setPasteError] = useState("");
  const hoverTimer = useRef<number | undefined>(undefined);
  const empty = value.lines.every((line) => !line.runs.length);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const text = JSON.stringify(value);
    if (text === last.current || composing.current || (last.current && document.activeElement === root)) return;
    drawEditor(root, value);
    last.current = text;
  }, [value]);
  useEffect(() => {
    const updateSelection = () => {
      const root = ref.current;
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (root && document.activeElement === root && range && !range.collapsed && root.contains(range.commonAncestorContainer)) {
        savedSelection.current = range.cloneRange();
        setSelected(true);
      } else if (!root?.parentElement?.contains(document.activeElement)) {
        savedSelection.current = null;
        setSelected(false);
      } else if (document.activeElement === root) {
        savedSelection.current = null;
        setSelected(false);
      }
    };
    document.addEventListener("selectionchange", updateSelection);
    return () => {
      document.removeEventListener("selectionchange", updateSelection);
      if (hoverTimer.current !== undefined) {
        window.clearTimeout(hoverTimer.current);
        window.desktopBoard?.hideImage();
      }
    };
  }, []);

  const commit = () => {
    const root = ref.current;
    if (!root || composing.current) return;
    const next = readEditor(root);
    const serialized = JSON.stringify(next);
    if (last.current === serialized) return;
    last.current = serialized;
    onChange(next);
  };
  const onInput = (event: React.FormEvent<HTMLDivElement>) => {
    if (composing.current) return;
    const root = event.currentTarget;
    const line = selectedLine(root);
    const input = event.nativeEvent as InputEvent;
    if (line && (enter.current || input.inputType === "insertParagraph" || input.inputType === "insertLineBreak")) delete line.block.dataset.indent;
    else if (line?.collapsed && input.inputType === "insertText" && input.data === " " && prefix.exec(line.before)?.[0] === line.before) line.block.dataset.indent = "true";
    commit();
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) { onSubmit?.(); return; }
      enter.current = true;
      document.execCommand("insertParagraph");
      enter.current = false;
      return;
    }
    if (event.key === "Backspace") {
      const line = selectedLine(event.currentTarget);
      if (line?.collapsed && line.block.dataset.indent === "true" && prefix.exec(line.before)?.[0] === line.before) {
        event.preventDefault();
        delete line.block.dataset.indent;
        commit();
      }
    }
  };
  const colorSelection = (color?: string) => {
    const range = savedSelection.current;
    const root = ref.current;
    if (!root || !range || !root.contains(range.commonAncestorContainer)) return;
    root.focus();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    // Inline formatting in this editor represents only a text color override.
    if (color === undefined) document.execCommand("removeFormat");
    else {
      document.execCommand("styleWithCSS", false, "true");
      document.execCommand("foreColor", false, color);
    }
    commit();
  };
  const onPaste = async (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const root = event.currentTarget;
    const text = event.clipboardData.getData("text/plain");
    const files = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
    const board = window.desktopBoard;
    if (!files.length && text) { document.execCommand("insertText", false, text); commit(); return; }
    if (!board) return;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    try {
      const bytes = await Promise.all(files.slice(0, 10).filter((file) => file.size <= 24 * 1024 * 1024).map(async (file) => new Uint8Array(await file.arrayBuffer())));
      const ids = await board.pasteImages(bytes);
      if (!root.isConnected || document.activeElement !== root) return;
      if (range && root.contains(range.commonAncestorContainer)) {
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      if (ids.length) {
        const fragment = document.createElement("div");
        for (const id of ids) if (imageId.test(id)) fragment.append(makeImage(id));
        document.execCommand("insertHTML", false, fragment.innerHTML);
        commit();
        setPasteError("");
      } else setPasteError("剪贴板中没有可用的图片，或图片超过大小限制");
    } catch { setPasteError("图片粘贴失败"); }
  };
  const showImage = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement) || !target.dataset.image) return;
    const id = target.dataset.image;
    const anchor = { x: event.screenX, y: event.screenY };
    hoverTimer.current = window.setTimeout(() => window.desktopBoard?.showImage(id, anchor), 160);
  };
  const hideImage = (event: PointerEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLImageElement)) return;
    if (hoverTimer.current !== undefined) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
    window.desktopBoard?.hideImage();
  };

  return <div className="rich-container">
    <div ref={ref} className="rich-editor" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={label} data-placeholder={empty ? placeholder : undefined}
      onInput={onInput} onKeyDown={onKey} onPaste={(event) => void onPaste(event)} onDrop={(event) => event.preventDefault()}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; commit(); }}
      onPointerOver={showImage} onPointerOut={hideImage} onBlur={() => { setPasteError(""); }}/>
    {selected && <div className="rich-colors" role="group" aria-label="文字颜色" onPointerDown={(event) => event.preventDefault()}><Palette size={13} />
      {colors.map(([name, color]) => <button key={color} type="button" aria-label={name} title={name} style={{ background: color }} onClick={() => colorSelection(color)} />)}
      <button type="button" className="reset-color" title="默认文字颜色" aria-label="默认文字颜色" onClick={() => colorSelection()}><RotateCcw size={14} aria-hidden="true" /></button>
    </div>}
    {pasteError && <span className="paste-message" role="status">{pasteError}</span>}
  </div>;
}
