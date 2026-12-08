// Excalidraw, for DrawView.tsx: this module and the library load together, on the first drawing. The editor is
// Excalidraw's own (its tools, shortcuts and Export image dialog: PNG, SVG, copy to clipboard), trimmed to what fits
// a file in a pane: no open / save-as (Skein saves the file), no theme switch (it follows Skein's), no welcome screen,
// no AI. Its fonts ship with the app (scripts/excalidraw-assets.mjs), so it draws offline.
//
// Keys (VIM-MODEL rule 11, like a terminal): a click or i / enter gives the canvas the keyboard (TERMINAL) and
// Excalidraw has every key but Skein's own; esc cancels in Excalidraw first (the text being typed, the selection, the
// tool) and, once there is nothing left to cancel, takes the keyboard back (NORMAL), where g p shows the source.
// ctrl-s / cmd-s saves in either.
import '@excalidraw/excalidraw/index.css';
import { Excalidraw, MainMenu, restoreElements, serializeAsJSON } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useEffect, useRef, useState } from 'react';
import { openCmdline } from '../../shell/overlays';
import { update } from '../../state/store';
import { Icon } from '../../ui/primitives';
import { onRetheme } from '../../ui/mermaid';
import { drawingFlusher } from './DrawView';
import type { Ctx } from './repo';
import { useSurface } from './surface';

const ASSETS = new URL('./excalidraw/', document.baseURI).href;
(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = ASSETS;
// Excalidraw lists a CDN copy after each of its fonts, as a fallback. The app's content policy refuses it (and says so
// in the console for every face), and the fonts are here: its faces keep only the copies beside the app.
const Face = window.FontFace;
window.FontFace = class extends Face {
  constructor(family: string, src: string | BufferSource, d?: FontFaceDescriptors) {
    const ours = typeof src === 'string' && src.includes(`url(${ASSETS}`);
    super(family, ours ? (src as string).split(/,\s*(?=url\()/).filter(x => x.startsWith(`url(${ASSETS}`)).join(', ') : src, d);
  }
};

export interface DrawProps {
  tabId: string; focused: boolean; ctx: Ctx; path: string;
  /** The file's text (unsaved edits included), and where an edit goes. */
  text: string; onEdit: (text: string) => void;
  onSource: () => void; onSave: () => void;
}

type Scene = { elements?: unknown[]; appState?: Record<string, unknown>; files?: Record<string, unknown> };
/** The file as a scene: an empty file is a blank drawing; anything that is not Excalidraw's JSON is an error. */
export function parseScene(text: string): Scene | { error: string } {
  if (!text.trim()) return { elements: [], appState: {}, files: {} };
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== 'object' || !Array.isArray(j.elements)) return { error: 'Not an Excalidraw drawing: it has no elements' };
    return { elements: j.elements, appState: j.appState ?? {}, files: j.files ?? {} };
  } catch (e) { return { error: `Not an Excalidraw drawing this editor can read: ${(e as Error).message}` }; }
}

const theme = (): 'light' | 'dark' => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
/** Excalidraw darkens its canvas with an invert filter, which turns its white page near-black. This sets the
 *  inversion so the page lands on Skein's own background (--bg) instead, and the drawing sits in the pane. */
function canvasFilter(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
  const grey = m ? (parseInt(m[1], 16) + parseInt(m[2], 16) + parseInt(m[3], 16)) / 3 / 255 : 0.07;
  return `invert(${Math.round((1 - grey) * 1000) / 10}%) hue-rotate(180deg)`;
}

/** Nothing for esc to cancel in Excalidraw: no text being typed, nothing selected or being drawn, the selection
 *  tool, no menu, popup or dialog open. */
function idle(api: ExcalidrawImperativeAPI | null): boolean {
  if (!api) return true;
  const s = api.getAppState();
  return !s.editingTextElement && !s.newElement && !s.selectionElement && s.activeTool.type === 'selection'
    && !Object.keys(s.selectedElementIds).length && !s.openDialog && !s.openMenu && !s.openPopup && !s.contextMenu;
}

export default function Drawing({ tabId, focused, path, text, onEdit, onSource, onSave }: DrawProps) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const [look, setLook] = useState(() => ({ theme: theme(), filter: canvasFilter() }));
  useEffect(() => onRetheme(() => setLook({ theme: theme(), filter: canvasFilter() })), []);

  // the text this editor holds (what it loaded, or last wrote) and the text it loaded. Text from anywhere else (the
  // file changed on disk, an edit in Source) is loaded into the drawing.
  const ours = useRef(text), loaded = useRef(text);
  const base = useRef<string | null>(null);   // the drawing as loaded, serialized: equal to it again is not an edit
  const first = useRef<ReturnType<typeof parseScene> | null>(null);
  first.current ??= parseScene(text);
  useEffect(() => {
    if (text === ours.current || !api.current) return;
    const sc = parseScene(text);
    if ('error' in sc) return;
    ours.current = loaded.current = text;
    const a = api.current;
    if (sc.files) a.addFiles(Object.values(sc.files) as never);
    // updateScene takes elements as they are: fill in what a file may leave out, as opening one does
    a.updateScene({ elements: restoreElements(sc.elements as never, null), appState: sc.appState as never });
    // the new text is the drawing as loaded now, so the next change (a shape drawn) is an edit, not a fit
    base.current = serializeAsJSON(a.getSceneElements(), a.getAppState(), a.getFiles(), 'local');
  }, [text]);

  // the drawing fitted to the pane (never past 100%) when it opens, and again as the pane resizes until it is touched
  const touched = useRef(false);
  const fit = () => api.current?.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9, maxZoom: 1, animate: false });
  useEffect(() => {
    const el = host.current; if (!el) return;
    let t = 0;
    const ro = new ResizeObserver(() => { clearTimeout(t); t = window.setTimeout(() => { if (!touched.current && base.current != null) fit(); }, 120); });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // edits: serialized once they settle, so a drag is one write, not one per frame
  const pending = useRef<(() => void) | null>(null);
  const timer = useRef(0);
  const flush = () => { clearTimeout(timer.current); const p = pending.current; pending.current = null; p?.(); };
  useEffect(() => drawingFlusher(tabId, flush));
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const onChange: NonNullable<Parameters<typeof Excalidraw>[0]['onChange']> = (els, st, files) => {
    pending.current = () => {
      const s = serializeAsJSON(els, st, files, 'local');
      // the first change is Excalidraw taking the scene in: fit it to the pane, as it is now (never past 100%)
      if (base.current == null) { base.current = s; fit(); return; }
      const out = s === base.current ? loaded.current : s;      // undone back to as loaded: the text it came from
      if (out === ours.current) return;
      ours.current = out;
      onEdit(out);
    };
    clearTimeout(timer.current); timer.current = window.setTimeout(flush, 200);
  };

  const inside = () => { const a = document.activeElement; return !!a && a !== host.current && (!!host.current?.contains(a) || !!a.closest('.excalidraw')); };
  const enter = () => { host.current?.querySelector<HTMLElement>('.excalidraw')?.focus(); update(s => { s.tick++; }); return true; };
  const leave = () => { (document.activeElement as HTMLElement | null)?.blur(); host.current?.focus({ preventScroll: true }); update(s => { s.tick++; }); return true; };
  const save = () => { flush(); onSave(); return true; };
  const g = useRef(0);
  const { own } = useSurface(tabId, focused, {
    kind: 'terminal',
    // the file view's own surface (while the file loaded) hands over once this is on screen
    fieldOwns: () => false,
    mode: () => (inside() ? 'TERMINAL' : 'NORMAL'),
    key: k => {
      if (k === 'ctrl-s' || k === 'cmd-s') return save();
      if (inside()) return k === 'esc' && idle(api.current) ? leave() : false;
      const gg = Date.now() - g.current < 1200; g.current = 0;
      switch (k) {
        case 'i': case 'a': case 'enter': return enter();
        case ':': openCmdline(); return true;
        case 'p': if (gg) { onSource(); return true; } return false;
        case 'g': g.current = Date.now(); return false;
      }
      return false;
    },
  });

  if ('error' in first.current!) return <div className="r-empty"><Icon name="alert" size="xl" /><span>{(first.current as { error: string }).error}</span><span className="dim">Source shows the file as text</span></div>;
  const init = first.current;
  return (
    <div className="draw-v" ref={host} tabIndex={-1} data-read style={{ '--draw-filter': look.filter } as React.CSSProperties}
      onPointerDownCapture={() => { touched.current = true; own(); }} onWheelCapture={() => { touched.current = true; }} onFocusCapture={() => update(s => { s.tick++; })}>
      <Excalidraw
        excalidrawAPI={a => { api.current = a; }}
        initialData={{ elements: init.elements as never, appState: init.appState as never, files: init.files as never, scrollToContent: true }}
        onChange={onChange}
        theme={look.theme}
        name={path.split('/').pop()!.replace(/\.excalidraw$/i, '')}
        aiEnabled={false}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: null, saveAsImage: true, clearCanvas: true, changeViewBackgroundColor: true } }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
