// Panes, splits, tab bars and popups: the workspace on screen, and the last few, kept ready behind it.
import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import * as A from '../state/actions';
import { activeTab, allTabs, boxes, cut, leaves, splits, WHOLE, type Box, type Len, type Node, type Pane, type Split, type Tab, type Workspace as Ws } from '../state/layout';
import { S, Shown, thread, update, useApp, ws } from '../state/store';
import { cx, Icon, IconButton, Seg, Spinner } from '../ui/primitives';
import { hold, ResizeHandle } from '../ui/resize';
import { log, useChat } from '../views/chat/state';
import { LangBadge } from '../views/tools/code';
import { fileDirty } from '../views/tools/buffers';
import { ChatView } from '../views/chat/ChatView';
import { TerminalView } from '../views/terminal/TerminalView';
import { ThreadTerminal } from '../views/terminal/ThreadTerminal';
import { ToolView } from '../views/tools/ToolView';
import { Launcher } from './Launcher';
import { oneWriter } from '@shared/types';
import { tabMeta } from './meta';
import { ThreadStatus } from './Sidebar';
import { run } from './commands';
import { holdPagesWhilePressed } from './pagepress';
import { startTabDrag } from './tabdrag';
import { openBarMenu, openTabMenu } from './tabmenu';
import { pointAt } from '../ui/contextmenu';

export function TabBody({ t, focused }: { t: Tab; focused: boolean }) {
  switch (t.kind) {
    case 'new': return <Launcher t={t} focused={focused} />;
    case 'shell': return <TerminalView t={t} focused={focused} spec={{ machine: t.machine || 'local', cwd: t.dir || '~', run: { kind: 'shell' }, cols: 80, rows: 24 }} />;
    case 'thread': return t.view === 'chat' ? <ChatView t={t} focused={focused} /> : <ThreadTerminal t={t} focused={focused} />;
    case 'sub': return <ChatView t={t} focused={focused} />;
    default: return <ToolView t={t} focused={focused} />;
  }
}

function ViewSeg({ t }: { t: Tab }) {
  const th = thread(t.thread);
  if (!th) return null;
  // Claude Code and Pi: a mark shows which view drives the thread (G4); the other one is read-only until it takes over
  const drv = oneWriter(th.harness) ? (th.drive === 'term' ? 'term' : 'chat') : null;
  const name = (v: 'chat' | 'term', n: string) => n + (drv === v ? ' · driving' : drv ? ' · read-only while the other view drives' : '');
  return <Seg label="Chat or terminal · ldr t" value={t.view || 'term'} mark={drv} onChange={v => A.setView(t, v)}
    options={[{ v: 'chat', icon: 'chat', label: name('chat', 'Chat') }, { v: 'term', icon: 'terminal', label: name('term', 'Terminal') }]} />;
}

/** What a tab shows after its title: a thread's state, or a spinner while a subagent runs. */
export function TabState({ t }: { t: Tab }) {
  if (t.kind === 'sub' && t.thread) return <SubState id={t.thread} sub={t.sub} />;
  const th = t.kind === 'thread' && thread(t.thread);
  return th ? <ThreadStatus t={th} /> : null;
}
// Only a subagent's spinner comes from the chat stream. Other tabs need no subscription per token.
function SubState({ id, sub }: { id: string; sub?: string }) {
  useChat();
  const e = log(id).events.find(x => x.t === 'sub' && x.id === sub);
  return e?.t === 'sub' && e.status === 'running' ? <Spinner /> : null;
}
/** A tab's icon: a file shows its language badge (TS, CSS...), everything else its kind's icon. */
export const TabIcon = ({ t, icon }: { t: Tab; icon: string }) => (t.kind === 'file' && t.path ? <LangBadge path={t.path} /> : <Icon name={icon} />);

/** A thread tab carries its group's colour (a 2px bar along its foot). */
const grpOf = (t: Tab) => { const g = t.kind === 'thread' ? S.threads.find(x => x.id === t.thread)?.group : undefined; return g ? S.groups.find(x => x.id === g)?.color : undefined; };

function TabEl({ t, on, pane }: { t: Tab; on: boolean; pane: Pane }) {
  const m = tabMeta(t), group = grpOf(t), dirty = t.kind === 'file' && fileDirty(t);
  return (
    <div className={cx('tab', on && 'on', dirty && 'dirty', group && 'grp')} style={group ? { ['--gc' as string]: `var(--grp-${group})` } : undefined} title={m.hint ? `${m.title} · ${m.hint}` : m.title} role="tab" aria-selected={on} data-id={t.id}
      onMouseDown={e => { if (e.button === 1) { e.preventDefault(); A.closeTab(t.id); } else if (!(e.target as HTMLElement).closest('.tx')) startTabDrag(e, t, pane.id); }}
      onClick={() => A.activate(pane.id, t.id)} onContextMenu={e => { e.preventDefault(); e.stopPropagation(); openTabMenu(t, pointAt(e)); }}>
      <TabIcon t={t} icon={m.icon} />{m.ssh && <Icon name="host" />}
      <span className="t">{m.title}{m.hint && <span className="th">{m.hint}</span>}</span>
      <TabState t={t} />
      <button className="tx" aria-label={dirty ? 'Close tab (unsaved changes)' : 'Close tab'} title="Close tab · hold alt to pop it out" onClick={e => { e.stopPropagation(); if (e.altKey) A.popOut(t.id); else A.closeTab(t.id); }}><i className="dd" aria-hidden="true" /><Icon name="x" /><Icon name="popout" /></button>
    </div>
  );
}

function TabBar({ g, w }: { g: Pane; w: Ws }) {
  const s = useApp();
  const a = activeTab(g);
  const corner = !s.sideOpen && g === leaves(w.tree)[0];
  const tabs = useRef<HTMLDivElement>(null);
  // B8: tabs that don't fit scroll sideways inside their bar; the bar fades at the edge that has more (ovl / ovr)
  // Resize, scroll and a change of tab/count cover width and overflow changes. Measuring on every render
  // would force a layout of the whole window in the middle of a tab switch.
  const mark = () => {
    const b = tabs.current; if (!b) return;
    const left = b.scrollLeft, right = left + b.clientWidth < b.scrollWidth - 1;
    b.classList.toggle('ovl', left > 1); b.classList.toggle('ovr', right);
  };
  useEffect(() => {   // the active tab is always scrolled into view (within the bar only)
    const b = tabs.current, on = b?.querySelector<HTMLElement>('.tab.on'); if (!b || !on) return;
    const l = on.offsetLeft - (on.offsetParent === b ? 0 : b.offsetLeft), r = l + on.offsetWidth;
    if (l < b.scrollLeft || on.offsetWidth > b.clientWidth) b.scrollLeft = Math.max(0, l - 4); else if (r > b.scrollLeft + b.clientWidth) b.scrollLeft = r - b.clientWidth + 4;
    mark();
  }, [g.active, g.tabs.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const b = tabs.current; if (!b) return; const ro = new ResizeObserver(mark); ro.observe(b); return () => ro.disconnect(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <header className={cx('tb', corner && 'corner', corner && s.info.platform === 'mac' && 'lights-pad')}
      onContextMenu={e => { if ((e.target as HTMLElement).closest('button, .tab, .seg')) return; e.preventDefault(); openBarMenu(g, pointAt(e)); }}>
      {corner && <><IconButton icon="sidebar" label="Show sidebar" keys="ldr b" onClick={() => run('sidebar')} /><IconButton icon="search" label="Search" keys="mod-k" onClick={() => run('palette')} /></>}
      <div className="tabs" ref={tabs} role="tablist" onScroll={mark} onWheel={e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY; }}>
        {g.tabs.map(t => <TabEl key={t.id} t={t} on={t.id === a.id} pane={g} />)}
      </div>
      <IconButton icon="plus" label="New tab" keys="ldr c" small onClick={() => { A.focusPane(g.id); run('tabnew'); }} />
      <span className="drag" />
      {a.kind === 'thread' && <ViewSeg t={a} />}
      <IconButton icon="down" label="Search this pane" keys="mod-shift-a" small on={!!w.zoom} onClick={() => { A.focusPane(g.id); run('panesearch'); }} />
    </header>
  );
}

function paneFocused(g: Pane, w: Ws) {
  return w === ws() && g.id === w.focus && !w.pf && !S.sideFocus && !S.layers.length;
}
function PaneEl({ g, w, on, box }: { g: Pane; w: Ws; on: boolean; box: Box | null }) {
  const s = useApp();
  const focused = paneFocused(g, w);
  const a = activeTab(g);
  return (
    <section className={cx('pane', g.id === w.focus && !w.pf && !s.sideFocus && 'focus', box?.top && 'at-top', box?.right && 'at-right')} data-pane={g.id} style={place(box)}>
      <TabBar g={g} w={w} />
      <div className="body" data-tab={a.id}>
        {/* Keep every tab mounted so terminals and drafts live on; only the active one shows. */}
        {g.tabs.map(t => isChat(t)
          ? <ChatSlot key={t.id} t={t} on={on && t.id === a.id} />
          : <Keep key={t.id} t={t} on={on && t.id === a.id} focused={focused && t.id === a.id} />)}
      </div>
    </section>
  );
}
// React keys are local to a parent. Give all chat views one parent across panes so moving a tab
// doesn't destroy its editor and rebuild the transcript. The slot moves the portal's contents into
// the right pane before the chat's own layout effects measure it and take focus.
const isChat = (t: Tab) => t.kind === 'sub' || (t.kind === 'thread' && t.view === 'chat');
const hosts = new WeakMap<Tab, HTMLDivElement>();
function chatHost(t: Tab) {
  let el = hosts.get(t);
  if (!el) { el = document.createElement('div'); el.style.display = 'contents'; hosts.set(t, el); }
  return el;
}
const ChatSlot = memo(function ChatSlot({ t, on }: { t: Tab; on: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = chatHost(t);
    slot.current!.appendChild(host);
    return () => {
      host.remove();
      // A move reconnects the host during this commit. Switching workspace or view can keep
      // the tab object alive, but shouldn't retain an empty portal and its event listeners.
      queueMicrotask(() => { if (!host.isConnected && hosts.get(t) === host) hosts.delete(t); });
    };
  }, [t]);
  return <div className={cx('keep', on ? 'on' : 'paused')} ref={slot} />;
});
const PaneChat = memo(function PaneChat({ t, on, pane, focused }: { t: Tab; on: boolean; pane: string; focused: boolean }) {
  return <Shown.Provider value={on}><ChatView t={t} focused={focused} pane={pane} host={chatHost(t)} /></Shown.Provider>;
}, (a, b) => !a.on && !b.on && a.t === b.t);

/** A webview needs visibility:hidden to stop drawing. */
const Keep = memo(function Keep({ t, on, focused }: { t: Tab; on: boolean; focused: boolean }) {
  const live = t.kind === 'browser' || t.kind === 'page';
  return (
    <div className={cx('keep', on && 'on', !on && live && 'held')} style={on || live ? undefined : { display: 'none' }}>
      <Shown.Provider value={on}><TabBody t={t} focused={focused} /></Shown.Provider>
    </div>
  );
}, (a, b) => !a.on && !b.on && a.t === b.t);

// Panes are drawn side by side in .panes, each placed by its box, never nested in its splits: a split, a closed
// pane, a rotate or zoom only moves them, so no tab's view is mounted again (a chat keeps its scroll, a terminal
// its host, a page its load).
const len = ([f, px]: Len) => `calc(${f * 100}% + ${px}px)`;
const place = (b: Box | null): React.CSSProperties => (b ? { left: len(b.x), top: len(b.y), width: len(b.w), height: len(b.h) } : { display: 'none' });
/** Place the panes and dividers again without rendering (a divider drag moves them on every pointer move). */
function replace(root: HTMLElement, tree: Node) {
  const all = boxes(tree);
  for (const el of root.querySelectorAll<HTMLElement>(':scope > [data-pane]')) Object.assign(el.style, place(all.get(el.dataset.pane!) || null));
  for (const s of splits(tree)) { const el = root.querySelector<HTMLElement>(`:scope > [data-split="${s.id}"]`); if (el) Object.assign(el.style, place(cut(s, all.get(s.id)!)[1])); }
}

function Divider({ n, w, box }: { n: Split; w: Ws; box: Box }) {
  // drag the divider: the pointer is captured (the cursor stays a resize cursor), the panes are placed directly
  // while it moves, and the layout is stored once it is let go
  const drag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const dv = e.currentTarget as HTMLElement, root = dv.parentElement!;
    const mv = (ev: PointerEvent) => {
      const R = root.getBoundingClientRect(), at = (l: Len, W: number) => l[0] * W + l[1];
      const r = n.dir === 'row' ? { a: R.left + at(box.x, R.width), n: at(box.w, R.width), p: ev.clientX } : { a: R.top + at(box.y, R.height), n: at(box.h, R.height), p: ev.clientY };
      n.ratio = Math.min(0.88, Math.max(0.12, (r.p - r.a) / r.n));
      replace(root, w.tree);
    };
    dv.addEventListener('pointermove', mv);
    hold(dv, e.pointerId, () => { dv.removeEventListener('pointermove', mv); update(); A.save(); });
  };
  return <ResizeHandle axis={n.dir === 'row' ? 'x' : 'y'} className="dv" label="Resize panes" data-split={n.id} style={place(cut(n, box)[1])} onPointerDown={drag} onDoubleClick={() => { n.ratio = 0.5; update(); A.save(); }} />;
}

const GRIPS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
/** A remembered popup place, kept inside the work area as it is now (the window may have shrunk). */
function clampPop(g: { x: number; y: number; w: number; h: number }) {
  const r = document.getElementById('work')?.getBoundingClientRect(), W = r?.width || innerWidth, H = r?.height || innerHeight;
  const w = Math.max(MW, Math.min(g.w, W)), h = Math.max(MH, Math.min(g.h, H));
  return { x: Math.max(0, Math.min(g.x, W - w)), y: Math.max(0, Math.min(g.y, H - h)), w, h };
}
const MW = 300, MH = 220;   // the smallest a popup gets (skein.css .peek min-width / min-height)

/** Where a popup sits in #work, from its element (it may still be in its default spot, placed by right / top). */
function placeOf(el: HTMLElement) {
  const w = document.getElementById('work')!.getBoundingClientRect(), r = el.getBoundingClientRect();
  return { work: w, x: r.left - w.left, y: r.top - w.top, w: r.width, h: r.height };
}

function Popups({ w }: { w: Ws }) {
  const s = useApp();
  return <>{w.pops.map((p, i) => {
    const m = tabMeta(p.tab), focus = w === ws() && w.pf === p.tab.id && !s.layers.length;
    // a tab that floated before comes back where it was (its last place, kept on the tab), inside the window
    if (p.x == null && p.tab.pop) Object.assign(p, clampPop(p.tab.pop));
    const style: React.CSSProperties = p.x == null ? { right: 28 + i * 26, top: 56 + i * 26 } : { left: p.x, top: p.y };
    if (p.w) { style.width = p.w; style.height = p.h; }
    // while it moves or resizes, only the popup is placed again: the app redraws once, when it is let go
    const put = (el: HTMLElement) => { Object.assign(el.style, { left: p.x + 'px', top: p.y + 'px', right: '', width: p.w + 'px', height: p.h + 'px' }); };
    const keep = () => { if (p.x != null && p.y != null && p.w && p.h) p.tab.pop = { x: p.x, y: p.y, w: p.w, h: p.h }; A.save(); };
    // drag it by its header (kept inside the work area)
    const move = (e: React.MouseEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button, .seg')) return;
      e.preventDefault();
      // taking hold of a popup leaves any field: the keys are back in NORMAL
      const f = document.activeElement as HTMLElement | null; if (f?.matches('textarea, input, [contenteditable]')) f.blur();
      const el = e.currentTarget.parentElement as HTMLElement, o = placeOf(el), dx = e.clientX - o.work.left - o.x, dy = e.clientY - o.work.top - o.y;
      const mv = (ev: MouseEvent) => { p.x = Math.max(0, Math.min(o.work.width - 80, ev.clientX - o.work.left - dx)); p.y = Math.max(0, Math.min(o.work.height - 40, ev.clientY - o.work.top - dy)); p.w ||= o.w; p.h ||= o.h; put(el); };
      const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); update(); keep(); };
      addEventListener('mousemove', mv); addEventListener('mouseup', up);
    };
    // resize it from any edge or corner
    const resize = (e: React.MouseEvent, d: string) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const el = e.currentTarget.parentElement as HTMLElement, o = placeOf(el), px = e.clientX, py = e.clientY;
      const mv = (ev: MouseEvent) => {
        let { x, y, w: ww, h } = o; const dx = ev.clientX - px, dy = ev.clientY - py;
        if (d.includes('e')) ww = Math.max(MW, o.w + dx);
        if (d.includes('s')) h = Math.max(MH, o.h + dy);
        if (d.includes('w')) { ww = Math.max(MW, o.w - dx); x = o.x + o.w - ww; }
        if (d.includes('n')) { h = Math.max(MH, o.h - dy); y = o.y + o.h - h; }
        Object.assign(p, { x, y, w: ww, h }); put(el);
      };
      // no text is selected on the way (a class on body for that restyled the whole window as it started and ended)
      const noSel = (ev: Event) => ev.preventDefault();
      const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); removeEventListener('selectstart', noSel, true); update(); keep(); };
      addEventListener('mousemove', mv); addEventListener('mouseup', up); addEventListener('selectstart', noSel, true);
    };
    return (
      <section key={p.tab.id} className={cx('peek', !(p.tab.kind === 'thread' && thread(p.tab.thread)?.side) && 'wide', w.pf === p.tab.id && 'focus')} data-tab={p.tab.id} style={style} onMouseDown={() => { if (w.pf !== p.tab.id) update(x => { w.pf = p.tab.id; x.sideFocus = false; x.tick++; }); }}>
        {GRIPS.map(d => <i key={d} className={`rz rz-${d}`} data-rz={d} onMouseDown={e => resize(e, d)} />)}
        <header className="tb" onMouseDown={move}><TabIcon t={p.tab} icon={m.icon} /><span className="pt">{m.title}{m.hint && <span className="th">{m.hint}</span>}</span><TabState t={p.tab} /><span className="drag" />{p.tab.kind === 'thread' && <ViewSeg t={p.tab} />}
          <button className="ib sm px" aria-label="Close" title="Close · hold alt to put it back as a tab" onClick={e => { if (e.altKey) A.dock(p.tab.id); else A.closePopupAsk(p.tab.id); }}><Icon name="x" /><Icon name="dockin" /></button>
        </header>
        <div className="body"><TabBody t={p.tab} focused={focus} /></div>
      </section>
    );
  })}</>;
}

/** While alt / option is held, a tab's ✕ shows "pop out" and a popup's ✕ shows "back into the focused pane". */
function useAltMark() {
  useEffect(() => {
    const set = (on: boolean) => document.body.classList.toggle('alt', on);
    const down = (e: KeyboardEvent) => { if (e.key === 'Alt') set(true); };
    const up = (e: KeyboardEvent) => { if (e.key === 'Alt') set(false); };
    const off = () => set(false);
    // a mouse move tells the truth when the key was let go elsewhere (another window had the focus)
    const mv = (e: MouseEvent) => { if (e.altKey !== document.body.classList.contains('alt')) set(e.altKey); };
    addEventListener('keydown', down, true); addEventListener('keyup', up, true); addEventListener('blur', off); addEventListener('mousemove', mv, true);
    return () => { removeEventListener('keydown', down, true); removeEventListener('keyup', up, true); removeEventListener('blur', off); removeEventListener('mousemove', mv, true); off(); };
  }, []);
}

/** How many workspaces stay ready, the one on screen included. */
const READY = 4;
/** The workspace on screen and the last ones shown, in their own order. */
function useReady(): Ws[] {
  const recent = useRef<string[]>([]), id = ws().id;
  if (recent.current[0] !== id) recent.current = [id, ...recent.current.filter(x => x !== id)].slice(0, READY);
  return S.workspaces.filter(w => recent.current.includes(w.id));
}
export function Workspace() {
  useApp();
  useAltMark();
  useEffect(holdPagesWhilePressed, []);
  const cur = ws();
  return <div id="work">{useReady().map(w => <Desk key={w.id} w={w} on={w === cur} tabs={allTabs(w).map(x => x.tab.id).join()} />)}</div>;
}

/** One workspace. Going to another hides it as a tab is hidden, and it holds still (Shown) until it is back or a tab
 *  leaves it (`tabs`), so coming back rebuilds nothing. */
const Desk = memo(function Desk({ w, on }: { w: Ws; on: boolean; tabs: string }) {
  return <div className={cx('desk', on && 'on')}><Shown.Provider value={on}><Panes w={w} on={on} /></Shown.Provider></div>;
}, (a, b) => !a.on && !b.on && a.w === b.w && a.tabs === b.tabs);

function Panes({ w, on }: { w: Ws; on: boolean }) {
  const s = useApp();
  const panes = leaves(w.tree), many = panes.length > 1;
  const f = A.focusedPane(w), zoom = w.zoom && many, all = boxes(w.tree);
  return (
    <>
      <div className={cx('panes', many ? 'many' : 'one', w.pf && w.pops.some(p => p.tab.id === w.pf) && 'popped')}
        onMouseDown={e => {
          // A chat in a portal bubbles through here, outside the pane's React tree.
          const id = (e.target as Element).closest<HTMLElement>('.pane')?.dataset.pane;
          if (id && (w.focus !== id || w.pf || s.sideFocus)) A.focusPane(id);
        }}>
        {panes.map(g => <PaneEl key={g.id} g={g} w={w} on={on} box={zoom ? (g === f ? WHOLE : null) : all.get(g.id)!} />)}
        {panes.flatMap(g => {
          const active = activeTab(g), focused = paneFocused(g, w);
          return g.tabs.filter(isChat).map(t => <PaneChat key={t.id} t={t} pane={g.id} on={on && t === active} focused={focused && t === active} />);
        })}
        {!zoom && splits(w.tree).map(n => <Divider key={n.id} n={n} w={w} box={all.get(n.id)!} />)}
      </div>
      {w.zoom && many && <div className="rail">{panes.map(g => { const t = activeTab(g), m = tabMeta(t); return <button key={g.id} className={cx(g.id === f.id && 'on')} title={m.title} aria-label={m.title} onClick={() => A.focusPane(g.id)}><TabIcon t={t} icon={m.icon} /><TabState t={t} /></button>; })}</div>}
      <Popups w={w} />
    </>
  );
}
export { S };
