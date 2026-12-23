// Dragging a tab (the mouse does what the keys do: rule 10), drawn as the mockup draws it: the tab is lifted
// onto a layer above the app and follows the pointer at its own size. Its bar keeps an empty slot of that
// width (the ghost), which moves to where the tab would land while the other tabs glide around it. Over a
// pane's body the outcome is drawn in advance: its middle (the slot joins that pane's bar, the body shows
// the tab's big icon) or an edge (a half-pane panel with its own bar: a new split on that side). Over its own
// pane where nothing would change, nothing is drawn and a drop snaps back. Dropped outside every pane, a tab
// pops out where it was let go.
// A thread row dragged from the sidebar into the panes behaves the same way (shell/move.tsx): its open tab is
// the one that moves, else a new tab for the thread lands where it is dropped.
import * as A from '../state/actions';
import { findPane, leaves, mkPane, mkTab, splitAt, type Tab } from '../state/layout';
import { S, update, ws } from '../state/store';
import { reduced } from '../ui/motion';
import { captureKeys } from './keyboard';
import { oneWriter } from '@shared/types';
import { tabMeta } from './meta';
import { fileIconHtml } from '../ui/FileIcon';

type Zone = 'c' | 'l' | 'r' | 't' | 'b';
type Over = { pane: string; bar: true } | { pane: string; zone: Zone } | null;

const svg = (name: string, size = '') => `<svg class="i ${size} i-${name}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const mk = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild as HTMLElement; };

/** Which part of a pane the pointer is over: the middle, else the nearest edge. */
export function zoneOf(r: { left: number; top: number; width: number; height: number }, x: number, y: number): Zone {
  const fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
  if (fx > 0.28 && fx < 0.72 && fy > 0.28 && fy < 0.72) return 'c';
  const d: Record<Zone, number> = { l: fx, r: 1 - fx, t: fy, b: 1 - fy, c: 9 };
  return (['l', 'r', 't', 'b'] as Zone[]).reduce((a, b) => (d[b] < d[a] ? b : a));
}

export interface PaneDrag {
  /** Follow the pointer; returns whether it is over a pane. */
  track(x: number, y: number, target?: Element): boolean;
  /** Let go: lands where the preview showed (false when it was over no pane). */
  drop(x: number, y: number): boolean;
  /** Take everything off the screen without landing. */
  cancel(): void;
  /** Show or hide the lifted tab (a sidebar row shows its own lift outside the panes). */
  show(on: boolean): void;
}

/** A drag into the panes. `tab` is the tab that moves (in pane `from`, drawn by `src`), or a new tab when `from` is null. */
export function paneDrag(o: { tab: Tab; from: string | null; src: HTMLElement | null; dx: number; dy: number; width?: number; outside?: 'popout' | 'none' }): PaneDrag {
  const m = tabMeta(o.tab);
  const lift = mk(`<div class="tab on lift">${o.tab.kind === 'file' && o.tab.path ? fileIconHtml(o.tab.path) : svg(m.icon)}<span class="t">${esc(m.title)}</span></div>`);
  const width = o.src?.getBoundingClientRect().width ?? o.width;
  document.body.appendChild(lift);
  const w = width || lift.offsetWidth;   // the lifted tab keeps the width it had
  lift.style.width = w + 'px';
  const ghost = mk('<div class="tab ghost"></div>'); ghost.style.width = w + 'px';         // ...and so does the slot it leaves
  const home = o.src ? o.src.parentElement as HTMLElement : null;
  if (o.src) { o.src.parentElement!.insertBefore(ghost, o.src); o.src.classList.add('dragging'); }
  const hint = mk(`<div class="drop"><div class="dz">${svg(m.icon, 'xl')}</div></div>`);
  const header = mk(`<div class="tb"><div class="tabs"><div class="tab ghost" style="width:${w}px"></div></div></div>`);
  document.body.classList.add('dragging-tab');
  let over: Over = null, stay = false;
  const live = (el: Element) => [...el.querySelectorAll<HTMLElement>('.tab:not(.dragging)')];

  // Only the two bars exchanging the slot can shift. Read each set of positions together:
  // interleaving getAnimations, layout reads and animate forces a fresh layout for every tab.
  const glides = new WeakMap<HTMLElement, Animation>();
  const place = (parent: HTMLElement | null, before: Element | null) => {
    const prev = ghost.parentElement;
    if (prev === parent && ghost.nextElementSibling === before) return;
    const tabs = reduced() ? [] : [...(prev ? live(prev) : []), ...(parent && parent !== prev ? live(parent) : [])];
    const was = tabs.map(t => t.getBoundingClientRect().left);
    for (const t of tabs) glides.get(t)?.cancel();
    if (parent) parent.insertBefore(ghost, before); else ghost.remove();
    const shifts = tabs.map((t, i) => t === ghost && !parent ? 0 : was[i] - t.getBoundingClientRect().left);
    tabs.forEach((t, i) => {
      if (shifts[i]) glides.set(t, t.animate([{ transform: `translateX(${shifts[i]}px)` }, { transform: 'none' }], { duration: 170, easing: 'cubic-bezier(.2, .8, .2, 1)' }));
    });
  };
  const goHome = () => { if (o.src?.isConnected && home) place(home, o.src); else place(null, null); };
  // Find the last neighbour crossed before moving the slot once. Tabs beyond that neighbour
  // haven't shifted yet. Layout offsets ignore transforms, so a glide can't reverse the swap.
  const slot = (tabs: HTMLElement, x: number | null) => {
    if (x == null) { if (ghost.parentElement !== tabs) place(tabs, null); return; }
    const left = tabs.getBoundingClientRect().left - tabs.scrollLeft;
    const mid = (t: HTMLElement) => left + t.offsetLeft - (t.offsetParent === tabs ? 0 : tabs.offsetLeft) + t.offsetWidth / 2;
    const ts = live(tabs), i = ts.indexOf(ghost);
    if (i < 0) return place(tabs, ts.find(t => x < mid(t)) ?? null);
    let dest = i;
    while (dest > 0 && x < mid(ts[dest - 1])) dest--;
    if (dest < i) return place(tabs, ts[dest]);
    while (dest + 1 < ts.length && x > mid(ts[dest + 1])) dest++;
    if (dest > i) place(tabs, ts[dest].nextElementSibling);
  };
  // a pane the tab can split: not its own pane when it is that pane's only tab
  const ok = (pe: HTMLElement) => pe.dataset.pane !== o.from || (findPane(ws().tree, o.from!)?.tabs.length ?? 0) > 1;

  // what the pointer is over, and its preview; the preview box is written only when the pane or zone changes
  const look = (x: number, y: number, under = document.elementFromPoint(x, y)) => {
    const bar = under?.closest<HTMLElement>('.pane > .tb'), pe = under?.closest<HTMLElement>('.pane[data-pane]');
    stay = false;
    if (bar && pe) { hint.remove(); slot(bar.querySelector<HTMLElement>('.tabs')!, x); over = { pane: pe.dataset.pane!, bar: true }; return true; }
    if (!pe) { over = null; hint.remove(); goHome(); return false; }
    const r = pe.getBoundingClientRect(), z = zoneOf(r, x, y);
    // over its own pane where a drop changes nothing (the middle, or anywhere when it is the only tab): no preview,
    // the slot goes home, and letting go there snaps the tab back like a cancelled drag (VS Code does the same)
    if (pe.dataset.pane === o.from && (z === 'c' || !ok(pe))) { over = null; hint.remove(); goHome(); stay = true; return true; }
    if (over && 'zone' in over && over.pane === pe.dataset.pane && over.zone === z) return true;
    const tb = z === 'c' ? pe.querySelector('.tb')?.getBoundingClientRect().height || 40 : 0;
    if (z === 'c') {
      slot(pe.querySelector<HTMLElement>('.tb .tabs')!, null);
      header.remove();
    } else {
      place(null, null);
      if (header.parentElement !== hint) hint.prepend(header);
    }
    const s = hint.style;
    const left = z === 'r' ? r.left + r.width / 2 : r.left;
    const top = z === 'b' ? r.top + r.height / 2 : r.top + tb;
    s.transform = `translate(${left}px, ${top}px)`;
    s.width = (z === 'l' || z === 'r' ? r.width / 2 : r.width) + 'px';
    s.height = (z === 't' || z === 'b' ? r.height / 2 : r.height - tb) + 'px';
    if (!hint.isConnected) document.body.appendChild(hint);
    over = { pane: pe.dataset.pane!, zone: z };
    return true;
  };

  const api: PaneDrag = {
    // read the layout first, then move the lifted tab: writing its transform first would make every move lay out twice
    track(x, y, target) { const on = look(x, y, target); lift.style.transform = `translate(${x - o.dx}px, ${y - o.dy}px)`; return on; },
    drop(x, y) {
      // where the slot sits among the bar's other tabs is where the tab lands
      const index = over && ghost.parentElement ? live(ghost.parentElement).indexOf(ghost) : undefined;
      const at = over;
      api.cancel();
      if (stay) return true;
      if (!at && o.outside !== 'popout') return false;
      land(o.tab, o.from, at, index, x, y);
      return !!at;
    },
    cancel() { lift.remove(); hint.remove(); ghost.remove(); o.src?.classList.remove('dragging'); document.body.classList.remove('dragging-tab'); },
    show(on) { lift.style.visibility = on ? '' : 'hidden'; if (!on) { hint.remove(); goHome(); over = null; stay = false; } },
  };
  return api;
}

/** Both a tab and a thread row can cross into a guest webview in the very first move.
 *  Keep that move in this window from the press onwards, even before the 5px drag threshold.
 *  A click does nothing here. After crossing the threshold, finish without an event cancels. */
export function followTabPress(e: React.MouseEvent, move: (ev: MouseEvent) => void, finish: (ev?: MouseEvent) => void) {
  const x = e.clientX, y = e.clientY, src = e.currentTarget as HTMLElement;
  let dragging = false;
  const mv = (ev: MouseEvent) => {
    if (!(ev.buttons & 1) || !src.isConnected) return cancel();
    if (!dragging) {
      if (Math.hypot(ev.clientX - x, ev.clientY - y) < 5) return;
      dragging = true;
      // The dispatcher can consume Escape before a second window listener sees it.
      captureKeys(key => { if (key.key !== 'Escape') return false; cancel(); return true; });
    }
    ev.preventDefault();
    move(ev);
  };
  const end = (ev?: MouseEvent) => {
    removeEventListener('mousemove', mv); removeEventListener('mouseup', end, true); removeEventListener('blur', cancel);
    document.body.classList.remove('pressing-tab');
    if (dragging) { captureKeys(null); finish(ev); }
  };
  const cancel = () => end();
  document.body.classList.add('pressing-tab');
  addEventListener('mousemove', mv); addEventListener('mouseup', end, true); addEventListener('blur', cancel);
}

export function startTabDrag(e: React.MouseEvent, tab: Tab, fromPane: string) {
  if (e.button !== 0) return;
  const x0 = e.clientX, y0 = e.clientY;
  const src = e.currentTarget as HTMLElement;
  let d: PaneDrag;
  followTabPress(e, ev => {
    if (!d) {
      const r = src.getBoundingClientRect();
      d = paneDrag({ tab, from: fromPane, src, dx: x0 - r.left, dy: y0 - r.top, outside: 'popout' });
    }
    // Native mouse moves already carry the hit-tested element, including across panes.
    d.track(ev.clientX, ev.clientY, ev.target instanceof Element ? ev.target : undefined);
  }, ev => {
    if (!ev) return d.cancel();
    ev.stopPropagation();
    d.drop(ev.clientX, ev.clientY);
  });
}

/** A thread row from the sidebar, as a tab: its open tab if one shows it, else a new one. */
export function threadDrag(thread: string): PaneDrag {
  const w = ws();
  const hit = leaves(w.tree).flatMap(p => p.tabs.map(t => ({ p, t }))).find(v => v.t.kind === 'thread' && v.t.thread === thread);
  const src = hit ? document.querySelector<HTMLElement>(`.pane[data-pane="${hit.p.id}"] .tab[data-id="${hit.t.id}"]`) : null;
  const th = S.threads.find(t => t.id === thread);
  const tab = hit ? hit.t : mkTab('thread', { thread, view: th && oneWriter(th.harness) && th.drive === 'term' ? 'term' : S.settings.defaultView });
  return paneDrag({ tab, from: hit ? hit.p.id : null, src, dx: (src?.getBoundingClientRect().width ?? 160) / 2, dy: 14, width: 160, outside: 'none' });
}

function land(tab: Tab, fromPane: string | null, t: Over, index: number | undefined, x: number, y: number) {
  update(s => {
    const w = ws(), from = fromPane ? findPane(w.tree, fromPane) : null;
    if (fromPane && !from?.tabs.includes(tab)) return;
    const take = () => { if (!from) return; const i = from.tabs.indexOf(tab); from.tabs.splice(i, 1); if (from.active === tab.id && from.tabs.length) from.active = from.tabs[Math.max(0, i - 1)].id; };
    if (!t) { // outside every pane: float it where it was let go
      if (!from) return;
      take(); if (!from.tabs.length) A.closePane(from);
      const box = document.getElementById('work')?.getBoundingClientRect() || { left: 0, top: 0 };
      w.pops.push({ tab, from: w.focus, x: Math.max(0, x - box.left - 200), y: Math.max(0, y - box.top - 20), w: 560, h: 420 }); w.pf = tab.id; s.tick++;
      return;
    }
    const to = findPane(w.tree, t.pane); if (!to) return;
    if ('bar' in t || t.zone === 'c') {
      take();
      const i = Math.max(0, Math.min(index ?? to.tabs.length, to.tabs.length));
      to.tabs.splice(i, 0, tab);
      to.active = tab.id;
      if (from && !from.tabs.length && from !== to) A.closePane(from);
      w.focus = to.id; w.pf = null;   // closing a source pane can otherwise focus its sibling
    } else {
      take();
      const n = mkPane(tab);
      w.tree = splitAt(w.tree, to.id, t.zone === 'l' || t.zone === 'r' ? 'row' : 'col', n, t.zone === 'l' || t.zone === 't');
      if (from && !from.tabs.length) { const r = leaves(w.tree).find(p => p.id === from.id); if (r) A.closePane(r); }
      w.focus = n.id; w.pf = null;
    }
    if (tab.kind === 'thread' && tab.thread) { s.sideCursor = tab.thread; s.sideFocus = false; }
    w.zoom = false; s.tick++;
  });
  A.save();
}
