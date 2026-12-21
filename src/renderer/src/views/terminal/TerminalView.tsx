// A terminal: xterm.js (WebGL, Sixel / iTerm2 images) over a pty from the main process.
// Instances are cached by tab id, so a tab keeps its terminal while it moves between panes or pops out.
// VIM-MODEL rule 11: in TERMINAL every key goes to the program except the leader, alt-hjkl and Skein's
// modifier shortcuts; the dispatcher enforces that before a key reaches xterm.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useKbRow, type KbRowOptions } from '../../ui/kbrow';
import type { Terminal, FitAddon, WebglAddon } from './xterm';
import type { PtySpec } from '@shared/api';
import { api } from '../../api';
import type { Surface } from '../../input/dispatcher';
import { keyOf } from '../../input/keys';
import { registerTab } from '../../input/surfaces';
import { allTabs, type Tab } from '../../state/layout';
import type { Harness } from '@shared/types';
import * as A from '../../state/actions';
import { harnessName } from '../../shell/meta';
import { machine, S, toast, update, ws } from '../../state/store';
import { LinkNote } from '../../ui/LinkNote';
import { discardUpload, pasteClipboard, pasteImage, uploadCause, uploads } from './paste';
import { OS } from '../../input/platform';
import { Button, cx, Icon } from '../../ui/primitives';
import { forgetScrollback, isReading, leave, readerKey, scrollback } from './scrollback';
import { mouseGate, type MouseGate } from './mouse';
import { closesOnExit } from './exit';
import { openLinkMenu, webUrl } from '../tools/linkmenu';
import { openContextMenu, pointAt } from '../../ui/contextmenu';
import { menuSep } from '../../ui/Menu';

export interface TermEntry {
  term: Terminal;
  fit: FitAddon;
  /** The GPU renderer, while it has a WebGL context (see gpu) */
  gl?: WebglAddon;
  el: HTMLDivElement;
  ptyId: string | null;
  /** Only this spawn or thread move may attach a program. A close invalidates it. */
  starting?: symbol;
  disposed?: boolean;
  exited: number | null | undefined;
  spec: PtySpec;
  onExit?: (code: number | null) => void;
  /** The program set the terminal title (OSC 0/2) or asked for attention (bell, OSC 9 / 777). */
  onTitle?: (title: string) => void;
  onAttention?: (text: string) => void;
  /** A line was sent to the program (enter). */
  onEnter?: () => void;
  /** Closed for a handoff to chat: start again from the view's current spec, without first-launch arguments. */
  resume?: boolean;
  /** When its program started (Date.now()). */
  started?: number;
  /** Paces wheel and hover reports to the program (mouse.ts). */
  mouse: MouseGate;
}
type Xterm = typeof import('./xterm');
let loaded: Xterm | undefined;
let loading: Promise<Xterm | undefined> | undefined;
/** Start loading on pointer down or while main creates a terminal-driven thread. */
export function loadTerminal() {
  return loading ??= import('./xterm').then(lib => loaded = lib, err => {
    loading = undefined; // allow another attempt when the tab gets focus again
    toast(`Couldn't load the terminal: ${err.message || err}`, { icon: 'alert' });
    return undefined;
  });
}

const cache = new Map<string, TermEntry>();
export const termOf = (tabId: string) => cache.get(tabId);

const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
function theme() {
  const dark = document.documentElement.dataset.theme !== 'light';
  return {
    background: css('--bg') || (dark ? '#212121' : '#fdfdfd'), foreground: css('--fg') || (dark ? '#ececec' : '#1a1a1a'),
    cursor: css('--fg'), cursorAccent: css('--bg'), selectionBackground: 'rgba(74, 163, 255, .3)',
    ...(dark ? {} : { black: '#1a1a1a', brightBlack: '#707070', white: '#d0d0d0', brightWhite: '#ffffff', yellow: '#b8770f', brightYellow: '#c98a1e' }),
  };
}

// one listener for every terminal's output
let wired = false;
const byPty = new Map<string, TermEntry>();
function wire() {
  if (wired) return; wired = true;
  api.on(e => {
    if (e.type === 'pty.data') { const t = byPty.get(e.id); if (t) { t.term.write(e.data); t.mouse.output(); } }
    if (e.type === 'pty.exit') {
      const t = byPty.get(e.id); if (!t) return;
      t.ptyId = null; byPty.delete(e.id);
      // chat took the thread (core/handoff): not an exit. The screen clears, and the next time the view shows it
      // starts the TUI again, resuming the session with what chat wrote meanwhile
      if (e.handoff) { t.exited = undefined; t.resume = true; t.term.reset(); update(); return; }
      t.exited = e.code; t.onExit?.(e.code); update();
    }
  });
}

function ensureTerm({ Terminal, FitAddon, WebLinksAddon, ImageAddon }: Xterm, tabId: string, spec: PtySpec, onExit?: (code: number | null) => void): TermEntry {
  let t = cache.get(tabId);
  if (t) { t.onExit = onExit; return t; }
  wire();
  const el = document.createElement('div');
  el.className = 'xterm-host';
  const term = new Terminal({
    fontFamily: css('--mono') || 'monospace', fontSize: 13, lineHeight: 1.25, cursorBlink: true, allowProposedApi: true,
    scrollback: 10000, theme: theme(), macOptionIsMeta: false, drawBoldTextInBrightColors: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  // a link opens the default browser; a right-click on one offers a Browser tab too (the link under the pointer)
  let hovered: string | null = null;
  term.loadAddon(new WebLinksAddon((_e, url) => void api.app.openExternal(url), { hover: (_e, url) => { hovered = url; }, leave: () => { hovered = null; } }));
  // elsewhere a right-click offers Copy, Paste and Select all, as Windows Terminal's menu does (Josh, 2026-12-03)
  el.addEventListener('contextmenu', ev => {
    ev.preventDefault(); ev.stopPropagation();
    if (hovered && webUrl(hovered)) { openLinkMenu(hovered, pointAt(ev), allTabs(ws()).find(x => x.tab.id === tabId)?.tab); return; }
    const sel = term.getSelection();
    openContextMenu(pointAt(ev), [
      { label: 'Copy', kbd: 'C', dis: !sel, data: () => { void navigator.clipboard.writeText(sel); term.clearSelection(); term.focus(); } },
      { label: 'Paste', kbd: 'V', data: () => { void pasteClipboard(tabId, entry); term.focus(); } },
      menuSep(),
      { label: 'Select all', kbd: 'A', data: () => term.selectAll() },
    ], 'term-menu');
  }, true);
  term.loadAddon(new ImageAddon({ sixelSupport: true, iipSupport: true }));
  const mouse = mouseGate(d => { if (entry.ptyId) api.pty.write(entry.ptyId, d); });
  t = { term, fit, el, ptyId: null, exited: undefined, spec, onExit, mouse };
  cache.set(tabId, t);
  const entry = t;
  // Keys: the window-level dispatcher runs first in the capture phase (rule 11); xterm only sees what it let through.
  term.attachCustomKeyEventHandler(e => {
    if (e.type !== 'keydown') return true;
    const k = keyOf(e);
    // Windows and Linux copy and paste as Windows Terminal does: ctrl-shift-c / ctrl-shift-v, and on Windows
    // ctrl-c copies when there is a selection and ctrl-v pastes. A Mac's cmd-v arrives as a paste event instead.
    if ((k === 'ctrl-shift-c' || (OS === 'win' && k === 'ctrl-c')) && term.hasSelection()) { void navigator.clipboard.writeText(term.getSelection()); term.clearSelection(); return false; }
    if (k === 'ctrl-shift-v' || (OS === 'win' && k === 'ctrl-v')) { e.preventDefault(); void pasteClipboard(tabId, entry); return false; }
    return true;
  });
  term.onData(d => { if (mouse.input(d)) return; if (entry.ptyId) api.pty.write(entry.ptyId, d); if (d.includes('\r')) entry.onEnter?.(); });
  term.onTitleChange(title => entry.onTitle?.(title));
  term.onBell(() => entry.onAttention?.(''));
  // OSC 9 (iTerm2 / Windows Terminal) and OSC 777;notify (rxvt): desktop notifications from the TUI
  term.parser.registerOscHandler(9, data => { if (!/^\d+;/.test(data)) entry.onAttention?.(data); return true; });
  term.parser.registerOscHandler(777, data => { const m = /^notify;([^;]*);?(.*)$/.exec(data); if (m) entry.onAttention?.(m[2] || m[1]); return true; });
  term.onResize(({ cols, rows }) => { if (entry.ptyId) api.pty.resize(entry.ptyId, cols, rows); });
  el.addEventListener('paste', ev => { if (pasteImage(tabId, entry, ev)) { ev.preventDefault(); ev.stopPropagation(); } }, true);
  return t;
}

export async function startPty(t: TermEntry) {
  // Moving a tab can mount its view again before the spawn completes. Only the original request owns it.
  if (t.ptyId || t.starting || t.disposed) return;
  const request = t.starting = Symbol();
  t.exited = undefined; t.started = Date.now();
  try {
    const { cols, rows } = t.term;
    const id = await api.pty.spawn({ ...t.spec, cols, rows });
    if (t.starting !== request) { api.pty.kill(id); return; } // closed or moved to another machine
    t.ptyId = id;
    byPty.set(id, t);
    if (cols !== t.term.cols || rows !== t.term.rows) api.pty.resize(id, t.term.cols, t.term.rows);
  } catch (e) {
    if (t.starting !== request) return;
    t.exited = -1;
    t.term.write(`\r\n\x1b[31m${String((e as Error).message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}\x1b[0m\r\n`);
    update();
  } finally { if (t.starting === request) t.starting = undefined; }
}

/** A thread is moving: let go of its terminals' programs without treating that as an exit (main closes them).
 *  Returns a function that starts them again at the thread's place then (the new one, or the old one if it failed). */
export function detachThread(thread: string): (at: { machine: string; cwd: string }) => void {
  const hit = [...cache.values()].filter(t => t.spec.thread === thread);
  const moving = Symbol();
  for (const t of hit) {
    t.starting = moving;
    if (t.ptyId) { byPty.delete(t.ptyId); t.ptyId = null; t.exited = undefined; }
  }
  return at => {
    for (const t of hit) {
      if (t.starting !== moving) continue;
      t.starting = undefined;
      // the first launch's arguments (model, first prompt) are not sent again
      t.spec = { ...t.spec, machine: at.machine, cwd: at.cwd, run: { ...t.spec.run, args: undefined } as PtySpec['run'] };
      if (t.term.element) { t.term.reset(); void startPty(t); } // one never shown starts when it is
    }
    update();
  };
}

export function disposeTerm(tabId: string) {
  const t = cache.get(tabId); if (!t) return;
  t.disposed = true; t.starting = undefined;
  if (t.ptyId) { api.pty.kill(t.ptyId); byPty.delete(t.ptyId); t.ptyId = null; }
  forgetScrollback(tabId); uploads.delete(tabId);
  t.mouse.dispose(); t.term.dispose(); cache.delete(tabId);
}

/** Draw with the GPU. A window has room for 16 WebGL contexts: past that the browser takes back the oldest, and that
 *  terminal falls back to the much slower DOM renderer. It gets the GPU back the next time it has the focus. */
function gpu({ WebglAddon }: Xterm, t: TermEntry) {
  if (t.gl || !t.term.element) return;
  try {
    const gl = new WebglAddon();
    gl.onContextLoss(() => { gl.dispose(); if (t.gl === gl) t.gl = undefined; });
    t.term.loadAddon(gl); t.gl = gl;
  } catch { /* falls back to the DOM renderer */ }
}

/** Mount a cached terminal into this component; register the tab's TERMINAL surface while focused. */
export function useTerminal(tab: Tab, focused: boolean, spec: PtySpec | null, onExit?: (code: number | null) => void) {
  const host = useRef<HTMLDivElement>(null);
  const [lib, setLib] = useState(loaded);
  useLayoutEffect(() => {
    if (spec && !lib) void loadTerminal().then(setLib);
  }, [!!spec, lib, focused]);
  useEffect(() => {
    if (!lib || !spec || !host.current) return;
    const t = ensureTerm(lib, tab.id, spec, onExit);
    host.current.appendChild(t.el);
    if (!t.term.element) t.term.open(t.el);
    // A restored, hidden tab still runs its program but needs no WebGL context until its first paint.
    let first = true;
    const ro = new ResizeObserver(([entry]) => {
      if (t.disposed || !entry.contentRect.width) return;
      if (first) { first = false; gpu(lib, t); }
      try { t.fit.fit(); } catch { /* hidden */ }
    });
    ro.observe(host.current);
    if (t.resume) {
      // the thread's program now (an adopted shell's TUI comes back as the TUI itself); a first prompt is not sent again
      t.spec = { ...spec, run: { ...spec.run, args: undefined } as PtySpec['run'] };
      t.resume = false;
    }
    const frame = requestAnimationFrame(() => {
      if (t.disposed) return;
      try { t.fit.fit(); } catch { /* hidden */ }
      if (t.ptyId === null && t.exited === undefined) void startPty(t);
    });
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, [tab.id, !!spec, lib]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!lib || !focused || !spec) return;
    const t = ensureTerm(lib, tab.id, spec, onExit);
    const surface: Surface = {
      kind: 'terminal',
      mode: () => (isReading(tab.id) ? 'NORMAL' : 'TERMINAL'),
      key: (k, e) => (isReading(tab.id) ? readerKey(tab.id, k, e) : false),
    };
    const un = registerTab(tab.id, surface);
    if (t.ptyId) gpu(lib, t);
    // H / L carry the mode you came from (VIM-MODEL rule 15): from NORMAL a terminal opens on its scrollback, so the
    // next H / L steps on instead of typing into the program; from typing (ctrl-pageup / down) it takes the keys
    const step = A.steppedInsert();
    if (step === false && S.settings.vim && !isReading(tab.id)) scrollback(tab.id);
    else if (step === true && isReading(tab.id)) leave(tab.id);
    if (!isReading(tab.id)) t.term.focus();
    update(s => { s.tick++; });
    return () => { un(); t.term.blur(); };
  }, [focused, tab.id, !!spec, lib]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const t = cache.get(tab.id); if (t) t.term.options.theme = theme(); }, [S.settings.theme]); // eslint-disable-line react-hooks/exhaustive-deps
  return { host, lib };
}

// Shell detection (mockup scene "detect"): `claude` or `codex` started by hand in a shell tab turns the tab into
// that thread's terminal and lists it in the sidebar. Main reads the shell's process tree a moment after each
// command (twice, as a TUI can take a few seconds to start); an SSH shell's programs run on the other machine,
// so there Claude Code's terminal title (a ✳ or spinner glyph, or "Claude Code") is what tells.
const adopting = new Set<string>();
const CLAUDE_TITLE = /claude code|^[\u2800-\u28ff✳✻✽✶✢◐◓◑◒]\s/i;
function detect(tab: Tab, e: TermEntry, seen?: Harness) {
  if (!e.ptyId || tab.kind !== 'shell' || adopting.has(tab.id)) return;
  adopting.add(tab.id);
  void api.pty.adopt(e.ptyId, seen).then(th => {
    if (!th || tab.kind !== 'shell') return;
    update(s => {
      if (!s.threads.some(x => x.id === th.id)) s.threads = [th, ...s.threads];
      Object.assign(tab, { kind: 'thread', thread: th.id, view: 'term' });
      s.sideCursor = th.id; s.tick++;
    });
    e.onEnter = undefined;
    A.save();
    toast(<><b>{harnessName(th.harness)}</b> detected in this shell</>, { icon: th.harness });
  }).catch(() => {}).finally(() => adopting.delete(tab.id));
}

export function TerminalView({ t, focused, spec }: { t: Tab; focused: boolean; spec: PtySpec }) {
  // the shell ended: its tab closes (and its pane with its last tab), unless it failed as it started
  const { host, lib } = useTerminal(t, focused, spec, code => {
    const e = cache.get(t.id);
    if (e && closesOnExit(code, Date.now() - (e.started ?? 0), !!machine(spec.machine)?.ssh)) A.closeExitedShell(t.id);
  });
  useEffect(() => {
    const e = cache.get(t.id);
    if (!e || spec.run.kind !== 'shell') return;
    e.onEnter = () => { for (const ms of [1200, 3500]) setTimeout(() => { if (t.kind === 'shell') detect(t, e); }, ms); };
    // the title the shell gives its terminal names the tab (what it runs); the tab bar reads it through tabMeta
    e.onTitle = title => { if (CLAUDE_TITLE.test(title)) { detect(t, e, 'claude'); return; } if (t.kind === 'shell' && t.title !== title) update(() => { t.title = title; }); };
  }, [t.id, lib]); // eslint-disable-line react-hooks/exhaustive-deps
  const e = cache.get(t.id);
  return (
    <div className="term-wrap">
      <div className="term-host" ref={host} onMouseDown={() => setTimeout(() => cache.get(t.id)?.term.focus(), 0)} />
      <LinkNote machine={machine(t.machine || 'local')} />
      <UploadCard tabId={t.id} focused={focused} />
      {e && e.exited !== undefined && e.exited !== -1 && (
        <KbRow tabId={t.id} focused={focused} className="t-exit"><span>Process exited{e.exited ? ` with code ${e.exited}` : ''}</span><span className="sp" /><Button small variant="primary" onClick={() => { e.term.reset(); void startPty(e); update(); }}>Restart</Button></KbRow>
      )}
    </div>
  );
}
export function retheme() { for (const t of cache.values()) t.term.options.theme = theme(); }

/** An image on its way to the remote before its path is pasted (G14), with its progress; a failed one says why
 *  and offers Retry or Discard (esc). */
export function UploadCard({ tabId, focused }: { tabId: string; focused: boolean }) {
  const u = uploads.get(tabId); if (!u) return null;
  if (u.state === 'up') return (
    <div className="t-over" role="status"><Icon name="upload" /><span>Uploading <b>{u.name}</b> to {u.host}</span><span className="bar"><i style={{ width: u.pct + '%' }} /></span><span className="dim">{u.pct}%</span></div>
  );
  const m = S.machines.find(x => x.name === u.host);
  return (
    <KbRow tabId={tabId} focused={focused} className="t-over bad" role="alert">
      <Icon name="alert" /><span title={u.error}>Couldn't upload <b>{u.name}</b>: {uploadCause(u.host, !m?.ssh || m.link === 'up', u.error)}</span><span className="sp" />
      <Button small data-esc onClick={() => { discardUpload(tabId); cache.get(tabId)?.term.focus(); }}>Discard</Button>
      <Button small variant="primary" onClick={u.retry}>Retry</Button>
    </KbRow>
  );
}

/** A row of buttons over a terminal that has the tab's keys while it shows (rule 16: h / l, enter, esc). */
export function KbRow({ tabId, focused, className, role, children, onRead, onInsert }: { tabId: string; focused: boolean; className?: string; role?: string; children: ReactNode } & KbRowOptions) {
  const ref = useRef<HTMLDivElement>(null);
  useKbRow(tabId, focused, ref, { onRead, onInsert });
  return <div ref={ref} className={cx(className, 'kbrow')} role={role}>{children}</div>;
}
