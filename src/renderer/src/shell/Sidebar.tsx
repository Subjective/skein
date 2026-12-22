// The sidebar: threads across workspaces, pinned first, then machine > project > thread (or most recent).
// It is a pane (VIM-MODEL section 4): leader h / alt-h from the leftmost pane focuses it.
import { subtree } from '../../../shared/skein';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { GROUP_COLORS, type Group as GroupT, type Machine, type ThreadMeta } from '@shared/types';
import { kb } from '../input/platform';
import type { Surface } from '../input/dispatcher';
import { api } from '../api';
import * as A from '../state/actions';
import { allTabs, mkTab } from '../state/layout';
import { openLayer, S, toast, topLayer, update, useApp, ws } from '../state/store';
import { cx, Dot, Icon, IconButton, Spinner } from '../ui/primitives';
import type { IconName } from '../ui/icons';
import { animate, MOTION } from '../ui/motion';
import { run } from './commands';
import { projectName } from './meta';
import { moveMenu, startThreadDrag } from './move';
import { openAddProject, openMachines, openMenu, openSettings } from './overlays';
import { Menu, menuSep, type MenuItem } from '../ui/Menu';
import { openContextMenu, pointAt, type Act } from '../ui/contextmenu';
import { revealLabel } from '../views/tools/fileactions';
import { showAuth } from './AuthDialog';
import { pending, useChat } from '../views/chat/state';
import { dragEdge, ResizeHandle, resetEdge, restoreEdge, SIDEBAR_EDGE } from '../ui/resize';

const LINK: Record<Machine['link'], ['green' | 'amber' | 'red', boolean, string]> = {
  up: ['green', false, 'Connected'], connecting: ['amber', true, 'Connecting'], reconnecting: ['amber', true, 'Reconnecting'], auth: ['amber', false, 'Needs you to sign in'], down: ['red', false, 'Not connected'],
};
const age = (t: number) => { const a = (Date.now() - t) / 60000; return a < 1 ? '' : a < 60 ? `${Math.round(a)}m` : a < 1440 ? `${Math.round(a / 60)}h` : `${Math.round(a / 1440)}d`; };

export function ThreadStatus({ t }: { t: ThreadMeta }) {
  switch (t.status) {
    case 'running': return <Spinner />;
    case 'unread': return <Dot color="blue" label="Unread reply" />;
    case 'wait': return <WaitIcon id={t.id} />;
    case 'error': return <span className="thread-state" role="img" aria-label="Turn failed" title="Turn failed"><Icon name="alert" /></span>;
    default: return null;
  }
}

/** Waiting on you: an approval (a plan's own wording when it is a plan), from the thread's pending requests. */
function WaitIcon({ id }: { id: string }) {
  useChat();
  const plan = pending(id).some(e => e.request.kind === 'plan'), label = plan ? 'Awaiting plan approval' : 'Awaiting approval';
  return <span className="thread-state" role="img" aria-label={label} title={label}><Icon name="shield" /></span>;
}


/** Threads in the sidebar's chosen order (Sort by). */
function sorted(ts: ThreadMeta[]): ThreadMeta[] {
  const by = S.settings.sideSort || 'updated';
  return [...ts].sort(by === 'name' ? (a, b) => a.title.localeCompare(b.title) : by === 'created' ? (a, b) => b.createdAt - a.createdAt : (a, b) => b.updatedAt - a.updatedAt);
}
/** The sidebar's Show filter. */
function listed(t: ThreadMeta): boolean {
  const v = S.settings.sideShow || 'all';
  return v === 'all' || (v === 'running' ? t.status === 'running' : t.status === 'unread' || t.status === 'wait');
}
const HARNESSES = [['claude', 'Claude Code'], ['codex', 'Codex'], ['agy', 'Antigravity']] as const;
/** The sidebar's filter menu (Codex style): Organize, Sort by, Show. From its button, f in the sidebar or :organize. */
export function organize() {
  const b = document.querySelector<HTMLElement>('#side .s-top button[aria-label="Organize"]');
  if (b) openOrganize(b.getBoundingClientRect());
}
function openOrganize(at: DOMRect) { openLayer(close => <OrganizeMenu at={at} close={close} />); }
/** Stays open while you pick (one choice from each section), its checks following the settings. */
function OrganizeMenu({ at, close }: { at: DOMRect; close: () => void }) {
  const st = useApp().settings;
  const items = useMemo(() => {
    const set = async (x: Partial<typeof st>) => { const v = await api.app.setSettings(x); update(y => { y.settings = v; }); };
    const row = <K extends 'sideView' | 'sideSort' | 'sideShow'>(k: K, v: NonNullable<typeof st[K]>, label: string, icon: IconName, kbd: string, cur: unknown): MenuItem<() => void> =>
      ({ label, icon: <Icon name={icon} />, kbd, on: cur === v, data: () => void set({ [k]: v }) });
    const sort = st.sideSort || 'updated', show = st.sideShow || 'all';
    return [
      { head: true, label: 'Organize' },
      row('sideView', 'grouped', 'By folder', 'folder', 'F', st.sideView),
      row('sideView', 'groups', 'By group', 'layers', 'G', st.sideView),
      row('sideView', 'harness', 'By harness', 'agent', 'H', st.sideView),
      row('sideView', 'recent', 'Recent list', 'clock', 'R', st.sideView),
      menuSep<() => void>(), { head: true, label: 'Sort by' },
      row('sideSort', 'updated', 'Last updated', 'clock', 'U', sort),
      row('sideSort', 'created', 'Created', 'plus', 'C', sort),
      row('sideSort', 'name', 'Name', 'pencil', 'N', sort),
      menuSep<() => void>(), { head: true, label: 'Show' },
      row('sideShow', 'all', 'All threads', 'chat', 'A', show),
      row('sideShow', 'needs', 'Needs me', 'hand', 'M', show),
      row('sideShow', 'running', 'Running', 'play', 'W', show),
    ] as MenuItem<() => void>[];
  }, [st]);
  return <Menu<() => void> anchor={at} place="bottom-end" width={220} letters keep className="organize" items={items} onPick={it => it.data?.()} onClose={close} />;
}

/** Items in sidebar order, for j / k: headings ('fold:<key>') and threads (ids). */
function navOrder(threads = S.threads): string[] {
  const out: string[] = ['new'];   // New thread first, so k from the top heading reaches it
  const live = threads.filter(t => !t.archived && !t.side);
  const pinned = pinnedOf(live).filter(listed), rest = sorted(live.filter(t => !t.pinned && listed(t)));
  if (pinned.length) { out.push('fold:h:pinned'); if (!shut('h:pinned')) out.push(...pinned.map(t => t.id)); }
  if (S.settings.sideView === 'groups') {
    if (S.groups.length) { out.push('fold:h:groups'); if (!shut('h:groups')) for (const g of S.groups) { out.push('fold:g:' + g.id); if (!shut('g:' + g.id)) out.push(...tree(rest.filter(t => t.group === g.id), t => t.id, 1)); } }
    out.push('fold:h:ungrouped'); if (!shut('h:ungrouped')) out.push(...tree(rest.filter(t => !t.group || !S.groups.some(g => g.id === t.group)), t => t.id, 0));
  } else if (S.settings.sideView === 'harness') for (const [h] of HARNESSES) {
    const ts = rest.filter(t => t.harness === h); if (!ts.length) continue;
    out.push('fold:h:hx:' + h); if (!shut('h:hx:' + h)) out.push(...ts.map(t => t.id));
  } else if (S.settings.sideView === 'recent') { out.push('fold:h:recent'); if (!shut('h:recent')) out.push(...rest.map(t => t.id)); }
  else for (const m of S.machines) {
    const ts = rest.filter(t => t.machine === m.id); if (!hasProjects(m.id, ts) && !m.ssh) continue;   // as drawn
    out.push('fold:h:' + m.id); if (shut('h:' + m.id)) continue;
    for (const d of dirsOf(m.id, ts)) { const k = m.id + ':' + d; out.push('fold:' + k); if (!shut(k)) out.push(...ts.filter(t => t.dir === d).map(t => t.id)); }
  }
  out.push('fold:h:archived'); if (!shut('h:archived')) out.push(...archivedThreads(threads).map(t => t.id));
  return out;
}
/** Threads about to change section (archived, restored, another group): the cursor on one of them stays where it is in
 *  the list, on the row below in its section, else the one above. It would follow the thread, and scroll the list there. */
function stepOff(ids: string[], change: Partial<ThreadMeta>) {
  const before = navOrder(), i = before.indexOf(S.sideCursor || ''), cur = before[i];
  if (!cur || !ids.includes(cur)) return;
  const after = navOrder(S.threads.map(t => (ids.includes(t.id) ? { ...t, ...change } : t)));
  const heading = (order: string[]) => order.slice(0, Math.max(0, order.indexOf(cur))).findLast(x => x.startsWith('fold:'));
  if (after.includes(cur) && heading(before) === heading(after)) return;   // its row does not move (another view, or pinned)
  const stays = (x: string) => !ids.includes(x) && after.includes(x);
  const below = before.slice(i + 1).find(x => !ids.includes(x));
  const n = below && !below.startsWith('fold:') ? below : before.slice(0, i).findLast(stays);
  update(s => { s.sideCursor = n ?? 'new'; });
}
/** A machine's projects: folders with threads (most recent first) and folders added with its +, in the order
 *  they were dragged into. */
function dirsOf(m: string, ts: ThreadMeta[]): string[] {
  const dirs = new Set([...[...ts].sort((a, b) => b.updatedAt - a.updatedAt).map(t => t.dir), ...(S.projects[m] || [])]);
  const saved = (S.dirOrder[m] || []).filter(d => dirs.delete(d)), all = saved.concat([...dirs]);
  // pinned projects come first, in the order they were pinned
  const pins = (S.pinnedDirs[m] || []).filter(d => all.includes(d));
  return pins.concat(all.filter(d => !pins.includes(d)));
}
/** The Pinned threads in their order (S.pinOrder); one pinned before the order was kept goes last. */
function pinnedOf(live: ThreadMeta[]): ThreadMeta[] {
  const at = (t: ThreadMeta) => { const i = S.pinOrder.indexOf(t.id); return i < 0 ? Infinity : i; };
  return live.filter(t => t.pinned).map((t, i) => ({ t, i })).sort((a, b) => at(a.t) - at(b.t) || a.i - b.i).map(x => x.t);
}
/** Put `id` before or after `target` in a list (a drop on a row's top or bottom half). */
function placeIn(list: string[], id: string, target: string, edge: 'before' | 'after'): string[] {
  const out = list.filter(x => x !== id), at = out.indexOf(target);
  if (at < 0) return list;
  out.splice(at + (edge === 'after' ? 1 : 0), 0, id);
  return out;
}
/** Reorder the Pinned threads: `id` dropped before or after `target`. */
export function placePinned(id: string, target: string, edge: 'before' | 'after') {
  const ids = pinnedOf(S.threads.filter(t => !t.archived && !t.side)).map(t => t.id);
  update(s => { s.pinOrder = placeIn(ids, id, target, edge); }); A.save();
}
/** A project's group: the machine's pinned projects, or its other ones. */
function dirGroup(m: string, d: string): string[] {
  const all = dirsOf(m, S.threads.filter(t => t.machine === m && !t.archived && !t.side && !t.pinned)), pinned = dirPinned(m, d);
  return all.filter(x => dirPinned(m, x) === pinned);
}
/** Move a project before or after another in its group: pinned ones keep their order in pinnedDirs, the rest in dirOrder. */
function placeDir(m: string, d: string, target: string, edge: 'before' | 'after') {
  const order = placeIn(dirGroup(m, d), d, target, edge);
  update(s => {
    if (dirPinned(m, d)) s.pinnedDirs = { ...s.pinnedDirs, [m]: order };
    else s.dirOrder = { ...s.dirOrder, [m]: [...(s.pinnedDirs[m] || []), ...order] };
  });
  A.save();
}
/** J / K: the cursor's pinned thread or project one place down or up its group. */
function shiftItem(cur: string, step: 1 | -1) {
  const edge = step > 0 ? 'after' : 'before';
  if (!cur.startsWith('fold:')) {
    const t = S.threads.find(x => x.id === cur); if (!t?.pinned || t.archived) return;
    const ids = pinnedOf(S.threads.filter(x => !x.archived && !x.side)).map(x => x.id), n = ids[ids.indexOf(cur) + step];
    if (n) placePinned(cur, n, edge);
    return;
  }
  const key = cur.slice(5); if (key.startsWith('h:')) return;
  if (key.startsWith('g:')) {   // a group moves among the groups
    const ids = S.groups.map(g => g.id), id = key.slice(2), n = ids[ids.indexOf(id) + step];
    if (n) void api.groups.move(id, n, edge);
    return;
  }
  const m = key.split(':')[0], d = key.slice(m.length + 1), g = dirGroup(m, d), n = g[g.indexOf(d) + step];
  if (n) placeDir(m, d, n, edge);
}
const dirPinned = (m: string, d: string) => (S.pinnedDirs[m] || []).includes(d);
const hasProjects = (m: string, ts: ThreadMeta[]) => ts.length > 0 || (S.projects[m] || []).length > 0;

/** Whether a heading or project is folded. Archived starts folded; everything else starts open. */
const shut = (k: string, c = S.collapsed) => c[k] ?? k === 'h:archived';
const archivedThreads = (ts: ThreadMeta[]) => ts.filter(t => t.archived && !t.side);
const fold = (k: string) => update(s => { s.collapsed = { ...s.collapsed, [k]: !shut(k, s.collapsed) }; });
const archive = (t: ThreadMeta) => { stepOff([t.id], { archived: !t.archived }); A.archiveThread(t.id, !t.archived); };
const pin = (t: ThreadMeta) => {
  void api.threads.update(t.id, { pinned: !t.pinned });
  const ids = pinnedOf(S.threads.filter(x => !x.archived && !x.side)).map(x => x.id).filter(x => x !== t.id);
  update(s => { s.pinOrder = t.pinned ? ids : [...ids, t.id]; }); A.save();
};
function pinDir(m: string, d: string) {
  update(s => { const was = s.pinnedDirs[m] || []; s.pinnedDirs = { ...s.pinnedDirs, [m]: was.includes(d) ? was.filter(x => x !== d) : [...was, d] }; });
  A.save();
}
/** The threads a project's menu acts on: its live ones (pinned too), not side chats. */
const threadsIn = (m: string, d: string) => S.threads.filter(t => t.machine === m && t.dir === d && !t.archived && !t.side);
const projectKept = (m: string, d: string) => (S.projects[m] || []).includes(d);
/** Archive chats: every thread in the project, one Undo. The project stays in the sidebar, empty. */
function archiveChats(m: string, d: string) {
  const ids = threadsIn(m, d).map(t => t.id), added = !projectKept(m, d);
  if (!ids.length) return;
  if (added) update(s => { s.projects = { ...s.projects, [m]: [...(s.projects[m] || []), d] }; });
  stepOff(ids, { archived: true });
  A.archiveThreads(ids, <span>Archived {ids.length === 1 ? '1 thread' : `${ids.length} threads`} in <b>{projectName(m, d)}</b></span>, 'archive',
    () => { if (added) update(s => { s.projects = { ...s.projects, [m]: (s.projects[m] || []).filter(x => x !== d) }; }); });
}
/** Remove project: it leaves the sidebar, its threads archived (Skein only: the harness keeps every session). Undo
 *  brings it back where it was. A thread restored from Archived brings its project back too. */
function removeProject(m: string, d: string) {
  const ids = threadsIn(m, d).map(t => t.id), was = { projects: S.projects, dirOrder: S.dirOrder, pinnedDirs: S.pinnedDirs };
  const drop = (r: Record<string, string[]>) => (r[m]?.includes(d) ? { ...r, [m]: r[m].filter(x => x !== d) } : r);
  update(s => {
    s.projects = drop(s.projects); s.dirOrder = drop(s.dirOrder); s.pinnedDirs = drop(s.pinnedDirs);
    if (s.sideCursor === 'fold:' + m + ':' + d || ids.includes(s.sideCursor || '')) s.sideCursor = 'fold:h:' + m;
  });
  A.save();
  const text = <span>Removed <b>{projectName(m, d)}</b></span>;
  const back = () => { update(s => { s.projects = was.projects; s.dirOrder = was.dirOrder; s.pinnedDirs = was.pinnedDirs; }); A.save(); };
  if (ids.length) A.archiveThreads(ids, text, 'x', back);
  else toast(text, { icon: 'x', action: { label: 'Undo', run: back } }, 6000);
}
function revealProject(m: string, d: string) {
  const mm = S.machines.find(x => x.id === m);
  if (mm?.ssh) { toast(`${projectName(m, d)} is on ${mm.name}, not this computer`, { icon: 'host' }); return; }
  void api.app.reveal(d).catch(e => toast(`Couldn't reveal it: ${e instanceof Error ? e.message : e}`, { icon: 'alert' }));
}
const renameRow = (key: string) => update(s => { s.sideEdit = key; });
/** Rename a thread from outside the sidebar (its tab's menu): the sidebar opens with its row in view, editing. */
const renameInSide = (t: ThreadMeta) => update(s => {
  s.sideOpen = true; s.collapsed = { ...s.collapsed, ['h:' + t.machine]: false, [t.machine + ':' + t.dir]: false };
  s.sideFocus = true; s.sideCursor = t.id; s.sideEdit = 'thread:' + t.id;
});

/** A thread's right-click menu (also `.`, shift-f10 or the menu key on the sidebar cursor), and the thread rows of
 *  its tab's menu (`tab`: the tab, where Move… opens). Its letters are the sidebar's own keys where it has them. */
export function threadItems(t: ThreadMeta, tab?: HTMLElement): MenuItem<Act>[] {
  if (t.archived) return [{ label: 'Restore', icon: <Icon name="retry" />, kbd: 'A', data: () => archive(t) }];
  const unread = t.status === 'unread';
  return [
    { label: 'Rename', icon: <Icon name="pencil" />, kbd: 'R', data: () => (tab ? renameInSide(t) : renameRow('thread:' + t.id)) },
    { label: t.pinned ? 'Unpin' : 'Pin', icon: <Icon name="pin" />, kbd: 'P', data: () => pin(t) },
    { label: unread ? 'Mark as read' : 'Mark as unread', icon: <Icon name="eye" />, kbd: 'U', dis: !unread && t.status !== 'idle', data: () => (unread ? A.markRead(t.id, true) : A.markUnread(t.id)) },
    menuSep(),
    { label: 'Move…', icon: <Icon name="swap" />, kbd: 'M', data: () => { const at = tab ?? rowEl(t.id); if (at) moveMenu(t.id, at); } },
    { label: t.group ? 'Change group…' : 'Add to group…', icon: <Icon name="layers" />, kbd: 'G', data: () => { const at = tab ?? rowEl(t.id); if (at) groupMenu(t, at); } },
    { label: 'Archive', icon: <Icon name="archive" />, kbd: 'A', data: () => archive(t) },
  ];
}
/** A project's right-click menu (Codex's, trimmed to what Skein's projects do). */
function projectItems(m: string, d: string): MenuItem<Act>[] {
  const remote = !!S.machines.find(x => x.id === m)?.ssh, n = threadsIn(m, d).length;
  return [
    { label: dirPinned(m, d) ? 'Unpin' : 'Pin', icon: <Icon name="pin" />, kbd: 'P', data: () => pinDir(m, d) },
    { label: 'Rename', icon: <Icon name="pencil" />, kbd: 'R', data: () => renameRow('dir:' + m + ':' + d) },
    menuSep(),
    { label: revealLabel(), icon: <Icon name="folderOpen" />, kbd: 'O', dis: remote, hint: remote ? 'Not on this computer' : undefined, data: () => revealProject(m, d) },
    menuSep(),
    { label: 'Archive chats', icon: <Icon name="archive" />, kbd: 'A', dis: !n, data: () => archiveChats(m, d) },
    menuSep(),
    { label: 'Remove project', icon: <Icon name="x" />, data: () => removeProject(m, d) },
  ];
}
const rowEl = (id: string) => document.querySelector<HTMLElement>(`#side .row[data-thread="${CSS.escape(id)}"]`);
const dirEl = (m: string, d: string) => [...document.querySelectorAll<HTMLElement>('#side .s-d')].find(x => x.dataset.machine === m && x.dataset.dir === d) ?? null;
/** Where a menu opened from the keyboard goes: just under the start of its row, as a right-click there would. */
const under = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return new DOMRect(r.left + 24, r.bottom, 0, 0); };

/** Open the menu for a sidebar item (a thread id or 'fold:<key>') at `at`; the cursor moves onto it first. */
function sideMenu(item: string, at: DOMRect) {
  let items: MenuItem<Act>[] | null = null;
  if (!item.startsWith('fold:')) { const t = S.threads.find(x => x.id === item); if (t) items = threadItems(t); }
  else {
    const key = item.slice(5);
    if (key.startsWith('h:')) { const mid = key.slice(2); if (S.machines.some(x => x.id === mid)) machineActions(mid, at); return; }
    if (key.startsWith('g:')) { const g = S.groups.find(x => x.id === key.slice(2)); if (g) items = groupItems(g); }
    else {
    const m = key.split(':')[0]; items = projectItems(m, key.slice(m.length + 1));
    }
  }
  if (!items) return;
  update(s => { s.sideCursor = item; });
  openContextMenu(at, items, 'side-menu');
}
/** The sidebar cursor's menu, from the keyboard. */
function cursorMenu(cur: string) {
  let el: HTMLElement | null = null;
  if (!cur.startsWith('fold:')) el = rowEl(cur);
  else { const key = cur.slice(5); if (key.startsWith('g:')) el = document.querySelector<HTMLElement>(`#side .g-d[data-group="${CSS.escape(key.slice(2))}"]`); else if (key.startsWith('h:')) el = document.querySelector<HTMLElement>(`#side .s-h[data-machine="${CSS.escape(key.slice(2))}"]`); else { const m = key.split(':')[0]; el = dirEl(m, key.slice(m.length + 1)); } }
  if (el) sideMenu(cur, under(el));
}
function newIn(machine: string, dir: string) {
  const p = A.focusedPane();
  update(s => { A.addTab(p, mkTab('new', { machine, dir })); s.sideFocus = false; s.tick++; });
}

/** A machine's +: a folder with no threads yet becomes a project in the sidebar (Folders, or Browse the machine). */
function addProject(mid: string, el: HTMLElement) {
  openAddProject(mid, el.getBoundingClientRect(), d => {
    const k = mid + ':' + d;
    update(s => {
      if (!S.threads.some(t => t.machine === mid && t.dir === d) && !(s.projects[mid] || []).includes(d)) s.projects = { ...s.projects, [mid]: [...(s.projects[mid] || []), d] };
      s.collapsed = { ...s.collapsed, ['h:' + mid]: false, [k]: false }; s.sideCursor = 'fold:' + k;
    });
    A.save();
    toast(<span>Added <b>{projectName(mid, d)}</b></span>, { icon: 'folder' });
  });
}
function machineActions(mid: string, at: DOMRect) {
  const k = 'h:' + mid;
  openMenu<() => void>({
    anchor: at, place: 'bottom-start', width: 200,
    items: [
      { label: S.collapsed[k] ? 'Expand section' : 'Collapse section', icon: <Icon name="tree" />, data: () => fold(k) },
      { label: 'Machine settings', icon: <Icon name="sliders" />, data: () => openSettings('Machines', Math.max(0, S.machines.findIndex(m => m.id === mid))) },
    ],
    onPick: it => it.data?.(),
  });
}
/** Rename in place (double-click a thread or project): enter keeps it, esc puts the old name back. */
function NameEdit({ value, onDone, label, fit }: { value: string; onDone: (v: string | null) => void; label: string; fit?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (v: string | null) => { if (done.current) return; done.current = true; update(s => { s.sideEdit = null; }); onDone(v); };
  return <input ref={ref} className={cx('sidebar-name-input', fit && 'fit')} aria-label={label} defaultValue={value} spellCheck={false}
    onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(e.currentTarget.value.trim()); }
    }}
    onBlur={e => finish(e.currentTarget.value.trim())} />;
}
const renameThread = (t: ThreadMeta, v: string | null) => { if (v && v !== t.title) void api.threads.update(t.id, { title: v, named: true }); };
const renameProject = (m: string, d: string, v: string | null) => {
  if (v == null || v === projectName(m, d)) return;
  update(s => { const n = { ...s.names }; if (v) n[m + ':' + d] = v; else delete n[m + ':' + d]; s.names = n; }); A.save();
};

/** Drag a project row up or down among its machine's projects. */
function startProjectDrag(e: React.MouseEvent, m: string, d: string) {
  if (e.button !== 0 || S.sideEdit) return;
  const src = e.currentTarget as HTMLElement, x0 = e.clientX, y0 = e.clientY;
  let on = false, over: HTMLElement | null = null, edge: 'before' | 'after' = 'before', preview: HTMLElement | null = null;
  const unmark = () => { if (over) delete over.dataset.dropEdge; over = null; };
  const mv = (ev: MouseEvent) => {
    if (!on && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
    if (!on) {
      on = true; src.classList.add('drag-source'); document.body.classList.add('dragging-thread'); document.getSelection()?.removeAllRanges();
      // the project's folder and name follow the pointer (the mockup's drag image)
      preview = document.createElement('div'); preview.className = 's-d drag-preview';
      for (const sel of ['.project-folder', '.t']) { const n = src.querySelector(sel); if (n) preview.append(n.cloneNode(true)); }
      document.body.append(preview);
    }
    if (preview) preview.style.transform = `translate(${ev.clientX - 12}px, ${ev.clientY - 15}px)`;
    unmark();
    const row = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>('#side .s-d');
    if (!row || row === src || row.dataset.machine !== m || dirPinned(m, row.dataset.dir!) !== dirPinned(m, d)) return;   // within its group
    const r = row.getBoundingClientRect(); edge = ev.clientY < r.top + r.height / 2 ? 'before' : 'after';
    row.dataset.dropEdge = edge; over = row;
  };
  const up = () => {
    removeEventListener('mousemove', mv); removeEventListener('mouseup', up, true);
    if (!on) return;
    preview?.remove(); preview = null;
    src.classList.remove('drag-source'); document.body.classList.remove('dragging-thread');
    const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
    addEventListener('click', swallow, true); setTimeout(() => removeEventListener('click', swallow, true), 0);
    const target = over?.dataset.dir; unmark();
    if (!target) return;
    placeDir(m, d, target, edge);
  };
  addEventListener('mousemove', mv); addEventListener('mouseup', up, true);
}

/** A g is pending: a second g makes gg, as in every other list; any other key forgets it. */
let sideG = false;
/** Scroll the sidebar to its cursor row: a thread, a heading or a project. The first and last rows take the list
 *  all the way to its top or end (New thread sits above the scrolling list), as gg and G do in the chat reader. */
function reveal(id: string, edge?: 'top' | 'end') {
  requestAnimationFrame(() => {
    const list = document.querySelector<HTMLElement>('#side .s-list');
    if (!list) return;
    if (edge || id === 'new') { list.scrollTop = edge === 'end' ? list.scrollHeight : 0; return; }
    list.querySelector('.cur')?.scrollIntoView({ block: 'nearest' });
  });
}

const sideSurface: Surface = {
  kind: 'list',
  mode: () => 'NORMAL',
  key: k => {
    const order = navOrder(), i = order.indexOf(S.sideCursor || ''), cur = order[i];
    const go = (j: number) => { const n = order[Math.max(0, Math.min(order.length - 1, j))]; if (n) { update(s => { s.sideCursor = n; }); reveal(n, j <= 0 ? 'top' : j >= order.length - 1 ? 'end' : undefined); } };
    const gg = sideG; sideG = false;
    const isFold = !!cur?.startsWith('fold:'), key = cur?.slice(5), t = !isFold ? S.threads.find(x => x.id === cur) : undefined;
    switch (k) {
      case 'j': case 'down': go(i + 1); return true;
      case 'k': case 'up': go(i - 1); return true;
      // gg: the top (New thread), the list scrolled back up. A first g is left to the app's sequences (g t, g T)
      case 'g': if (gg) { go(0); return true; } sideG = true; return false;
      case 'G': case 'end': go(order.length - 1); return true;
      case 'home': go(0); return true;
      case 'h': case 'left':
        if (isFold && !shut(key!)) { fold(key!); return true; }
        if (t) { const parent = t.archived ? 'fold:h:archived' : t.pinned ? 'fold:h:pinned' : S.settings.sideView === 'recent' ? 'fold:h:recent' : S.settings.sideView === 'harness' ? 'fold:h:hx:' + t.harness : S.settings.sideView === 'groups' ? (t.spawnedBy && S.threads.some(x => x.id === t.spawnedBy && x.group === t.group && !x.archived) ? t.spawnedBy : t.group && S.groups.some(g => g.id === t.group) ? 'fold:g:' + t.group : 'fold:h:ungrouped') : `fold:${t.machine}:${t.dir}`; update(s => { s.sideCursor = parent; }); reveal(parent); }
        return true;
      case 'l': case 'right':
        if (isFold && shut(key!)) { fold(key!); return true; }
        if (isFold) { go(i + 1); return true; }
        A.sideFocus(false); return true;
      case 'enter': case 'o': case 'O': case 'shift-enter':
        if (cur === 'new') { A.sideFocus(false); run('tabnew'); return true; }
        if (isFold) { fold(key!); return true; }
        if (t) A.openThread(t.id, { split: k === 'O' || k === 'shift-enter' });
        return true;
      case '/': searchSidebar(); return true;
      case 'x': if (t) { archive(t); reveal(S.sideCursor!); } return true;
      case 'f': organize(); return true;
      case 'J': case 'K': if (cur) { shiftItem(cur, k === 'J' ? 1 : -1); reveal(cur); } return true;
      case 'p': if (t) pin(t); else if (isFold && !key!.startsWith('h:') && !key!.startsWith('g:')) { const m = key!.split(':')[0]; pinDir(m, key!.slice(m.length + 1)); } return true;
      case 'r':
        if (t && !t.archived) renameRow('thread:' + t.id);
        else if (isFold && key!.startsWith('g:')) renameRow('group:' + key!.slice(2));
        else if (isFold && !key!.startsWith('h:')) renameRow('dir:' + key);
        return true;
      case 'u': if (t && !t.archived) (t.status === 'unread' ? A.markRead(t.id, true) : A.markUnread(t.id)); return true;
      case '.': case 'shift-f10': case 'ContextMenu': if (cur && cur !== 'new') cursorMenu(cur); return true;
      case 'm': {
        const row = t && !t.archived ? document.querySelector<HTMLElement>(`#side .row[data-thread="${CSS.escape(t.id)}"]`) : null;
        if (t && row) moveMenu(t.id, row);
        return true;
      }
      case 'c': {
        if (isFold && key!.startsWith('g:')) { const g = S.groups.find(x => x.id === key!.slice(2)); if (g) newInGroup(g); return true; }
        if (isFold && key === 'h:groups') { void newGroup(); return true; }
        const target = t || (key && !key.startsWith('h:') ? { machine: key.split(':')[0], dir: key.slice(key.indexOf(':') + 1) } : null);
        if (target) newIn(target.machine, target.dir); return true;
      }
      case 'esc': A.sideFocus(false); return true;
    }
    return false;   // the app's NORMAL layer gets the rest (: H L | \ ?); the dispatcher drops what nobody takes
  },
};
export const sidebarSurface = sideSurface;

/** `/` in the sidebar (or app NORMAL with the sidebar cursor showing): filter its threads by title, project or
 *  machine. Enter puts the sidebar cursor on the pick (VIM-MODEL rule 22: `/` is always a search where you are). */
export function searchSidebar() {
  const rows = navOrder().filter(x => !x.startsWith('fold:')).map(id => S.threads.find(t => t.id === id)).filter((t): t is ThreadMeta => !!t);
  const top = document.querySelector('#side .s-nav')?.getBoundingClientRect() ?? document.querySelector('#side')?.getBoundingClientRect() ?? null;
  openMenu<string>({
    anchor: top, place: 'bottom-start', width: Math.max(220, (top?.width ?? 260) - 8), className: 'side-q',
    search: { placeholder: 'Filter threads', prefix: '/' }, empty: 'No matching threads',
    items: rows.map(t => ({ label: t.title, hint: `${projectName(t.machine, t.dir)}`, icon: <Icon name={t.harness} size="hm" />, data: t.id })),
    onPick: it => { if (!it.data) return; const id = it.data; update(s => { s.sideFocus = true; s.sideOpen = true; s.sideCursor = id; s.tick++; }); requestAnimationFrame(() => document.querySelector(`#side .row[data-thread="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' })); },
  });
}

/** App NORMAL with nothing to type into (the layout surface): j / k (and the arrows) move the sidebar cursor among
 *  threads without focusing the sidebar, enter / o open it, O / shift-enter in a split (mockup keys.js App NORMAL). */
export function cursorKey(k: string): boolean {
  const letters = S.settings.vim;
  const step = k === 'down' || (letters && k === 'j') ? 1 : k === 'up' || (letters && k === 'k') ? -1 : 0;
  if (step) {
    const order = navOrder().filter(x => !x.startsWith('fold:'));
    if (!order.length) return true;
    let i = order.indexOf(S.sideCursor || '');
    if (i < 0) { const t = A.currentTab(); i = t.thread ? order.indexOf(t.thread) : -1; }
    const n = order[Math.max(0, Math.min(order.length - 1, i + step))];
    update(s => { s.sideCursor = n; s.tick++; });
    requestAnimationFrame(() => document.querySelector(`#side .row[data-thread="${CSS.escape(n)}"]`)?.scrollIntoView({ block: 'nearest' }));
    return true;
  }
  const open = k === 'enter' || (letters && k === 'o'), split = k === 'shift-enter' || (letters && k === 'O');
  if (open || split) {
    const t = S.sideCursor && S.threads.find(x => x.id === S.sideCursor);
    if (t) A.openThread(t.id, { split });
    return true;
  }
  return false;
}

/** Fold or unfold under a heading: its chevron turns from where it was (the mockup's redrawDisclosure). */
function turn(head: HTMLElement, change: () => void) {
  const ch = head.querySelector('.ch'); const from = ch && getComputedStyle(ch).transform;
  change();
  requestAnimationFrame(() => { if (ch && from) animate(ch, [{ transform: from }, { transform: getComputedStyle(ch).transform }], MOTION.base); });
}

/** A click in the sidebar gives it the keys (a click in the panes takes them back). The cursor goes to the thread
 *  pressed, so the list does not scroll off to a cursor out of view; pressing anything else keeps it, or re-picks it
 *  when it is on nothing visible: the thread on screen, else the first row. */
function takeKeys(at: HTMLElement) {
  if (S.sideFocus) return;
  const order = navOrder(), pressed = at.closest<HTMLElement>('.row')?.dataset.thread;
  update(s => {
    s.sideFocus = true;
    if (pressed) s.sideCursor = pressed;
    else if (!s.sideCursor || !order.includes(s.sideCursor)) { const t = A.currentTab(); s.sideCursor = t.thread && order.includes(t.thread) ? t.thread : order[0] ?? null; }
    s.tick++;
  });
}

/** A new thread's row, or one just moved, flashes (.fresh) for a few seconds. */
const fresh = new Set<string>();
let seen: Map<string, string> | null = null;
function noticeFresh() {
  const now = new Map(S.threads.filter(t => !t.side).map(t => [t.id, t.machine + '\0' + t.dir]));
  if (seen) for (const t of S.threads) {
    if (t.side || t.discovered || t.archived) continue;
    const was = seen.get(t.id);
    if (was === undefined || was !== now.get(t.id)) {
      fresh.add(t.id);
      setTimeout(() => { fresh.delete(t.id); update(); }, 3000);
    }
  }
  seen = now;
}

/** Walk the workspace once per sidebar render, not once for every row (including collapsed folders) on
 *  every store notification. A thread may change in place, so memo also needs a snapshot of what the row draws. */
function threadRows() {
  const open = new Set(allTabs(ws()).filter(x => x.tab.kind === 'thread').map(x => x.tab.thread));
  const ft = A.currentTab();
  return (t: ThreadMeta, opts?: RowOptions) => {
    const m = S.machines.find(x => x.id === t.machine), cur = S.sideCursor === t.id;
    const look = [t.title, t.harness, t.status, age(t.updatedAt), t.pinned, t.archived, t.machine, t.dir, m?.name, !!m?.ssh,
      opts?.sfx && projectName(t.machine, t.dir), fresh.has(t.id), cur, cur && S.sideFocus, S.sideEdit === 'thread:' + t.id].join('\u0001');
    return <Row key={t.id} t={t} {...opts} look={look} vis={open.has(t.id)} foc={ft.kind === 'thread' && ft.thread === t.id} />;
  };
}

interface RowOptions { d?: number; sfx?: boolean; badge?: boolean }
const Row = memo(function Row({ t, d, sfx, badge, vis, foc }: RowOptions & { t: ThreadMeta; vis: boolean; foc: boolean; look: string }) {
  const s = S;
  const m = s.machines.find(x => x.id === t.machine);
  const ref = useRef<HTMLDivElement>(null);
  const cur = s.sideCursor === t.id;
  const editing = s.sideEdit === 'thread:' + t.id;
  useEffect(() => { if (cur && s.sideFocus) ref.current?.scrollIntoView({ block: 'nearest' }); }, [cur, s.sideFocus]);
  return (
    <div ref={ref} className={cx('row', badge && (d ?? 0) > 1 && 'kid', vis && 'vis', fresh.has(t.id) && 'fresh', foc && 'foc', cur && 'cur')} style={{ ['--d' as string]: d || 0 }} data-thread={t.id}
      title={`${t.title} · ${m?.name ?? t.machine} ${t.dir}`}
      onClick={e => {
        // the first click opens it at once; a double-click then renames it
        if (editing || e.detail > 1) return;
        // any modifier opens it in a split; opening hands the keys to the thread
        const mod = e.shiftKey || e.altKey || e.ctrlKey || e.metaKey;
        A.openThread(t.id, { split: mod });
      }}
      onDoubleClick={() => { if (!t.archived) update(x => { x.sideEdit = 'thread:' + t.id; }); }}
      onMouseDown={e => { if (!editing) startThreadDrag(e, t, t.pinned && !t.archived ? placePinned : undefined); }}
      onContextMenu={e => { e.preventDefault(); if (!editing) sideMenu(t.id, pointAt(e)); }}>
      <Icon name={t.harness} size="hm" />
      <span className="t">{editing ? <NameEdit value={t.title} label="Thread name" onDone={v => renameThread(t, v)} /> : t.title}</span>
      {badge && m?.ssh && <span className="sfx ssh mbadge"><Icon name="host" /><span>{m.name}</span></span>}
      {sfx && <span className={cx('sfx', m?.ssh && 'ssh')}>{m?.ssh && <Icon name="host" />}<span>{projectName(t.machine, t.dir)}</span></span>}
      <span className="row-actions">
        {!t.archived && <button aria-label={t.pinned ? 'Unpin' : 'Pin'} title={t.pinned ? 'Unpin' : 'Pin'} onClick={e => { e.stopPropagation(); pin(t); }}><Icon name="pin" /></button>}
        <button aria-label={t.archived ? 'Restore thread' : 'Archive thread'} title={t.archived ? 'Restore thread' : 'Archive thread'} onClick={e => { e.stopPropagation(); archive(t); }}><Icon name={t.archived ? 'retry' : 'archive'} /></button>
      </span>
      <span className="st">{t.status === 'idle' ? <span className="age">{age(t.updatedAt)}</span> : <ThreadStatus t={t} />}</span>
    </div>
  );
});

/** A section heading. `add`: a + on hover (and its key, c), as a machine's + adds a project. */
function Head({ k, label, m, add }: { k: string; label: string; m?: Machine; add?: { label: string; run: (el: HTMLElement) => void } }) {
  const s = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const cur = s.sideFocus && s.sideCursor === 'fold:' + k;
  const toggle = () => { if (ref.current) turn(ref.current, () => fold(k)); };
  return (
    <div ref={ref} className={cx('s-h', shut(k, s.collapsed) && 'shut', cur && 'cur')} onClick={toggle}
      onContextMenu={m ? e => { e.preventDefault(); sideMenu('fold:' + k, pointAt(e)); } : undefined} title={m ? (m.ssh ? 'Remote machine (SSH)' : 'Local machine') : undefined} data-machine={m?.id}>
      <span>{label}</span>
      {m && <Icon name={m.ssh ? 'host' : 'laptop'} className="machine-kind" />}
      {m?.ssh && (m.link === 'auth' || m.link === 'down'
        ? <button className="mlink" title={m.link === 'auth' ? `Sign in to ${m.name}` : m.note || LINK[m.link][2]} aria-label={m.link === 'auth' ? `Sign in to ${m.name}` : `Connect to ${m.name}`} onClick={e => { e.stopPropagation(); if (m.link !== 'auth' || !showAuth(m.id)) void api.machines.connect(m.id); }}><Dot color={LINK[m.link][0]} label={LINK[m.link][2]} /></button>
        : <Dot color={LINK[m.link][0]} pulse={LINK[m.link][1]} label={LINK[m.link][2]} />)}
      <Icon name="chev" className="ch" />
      {m && <span className="machine-actions" onClick={e => e.stopPropagation()}>
        <IconButton icon="dots" label={`Actions for ${m.name}`} small onClick={e => machineActions(m.id, e.currentTarget.getBoundingClientRect())} />
        <IconButton icon="plus" label={`Add a project on ${m.name}`} small onClick={e => addProject(m.id, e.currentTarget)} />
      </span>}
      {add && <span className="machine-actions" onClick={e => e.stopPropagation()}>
        <IconButton icon="plus" label={add.label} keys="c" small onClick={e => add.run(e.currentTarget)} />
      </span>}
    </div>
  );
}

function Group({ k, children }: { k: string; children: React.ReactNode }) {
  const s = useApp();
  return <div className="sidebar-group" data-k={k} inert={shut(k, s.collapsed)}><div>{children}</div></div>;
}

/** The threads of a list as a tree: each under the thread that started it (start_thread), oldest first; one whose
 *  starter isn't in the list sits at the top. */
function tree<T>(ts: ThreadMeta[], draw: (t: ThreadMeta, d: number) => T, d0: number): T[] {
  const ids = new Set(ts.map(t => t.id));
  const children = new Map<string | undefined, ThreadMeta[]>();
  for (const t of ts) {
    const parent = t.spawnedBy && ids.has(t.spawnedBy) ? t.spawnedBy : undefined;
    const list = children.get(parent);
    if (list) list.push(t); else children.set(parent, [t]);
  }
  const out: T[] = [];
  const at = (parent: string | undefined, d: number) => {
    const list = children.get(parent);
    if (list) for (const t of list.sort((a, b) => a.createdAt - b.createdAt)) { out.push(draw(t, d)); at(t.id, d + 1); }
  };
  at(undefined, d0);
  return out;
}
const grpStyle = (g: GroupT) => ({ ['--gc' as string]: `var(--grp-${g.color})` });

/** The Groups view: each group is a row like a project (its name a pill in its colour, its state at the end, ⋯ on
 *  hover), its threads nested under the thread that started them. Ungrouped holds the rest, nested the same way. */
function GroupsView({ draw, rest }: { draw: ReturnType<typeof threadRows>; rest: ThreadMeta[] }) {
  const s = useApp();
  const row = (t: ThreadMeta, d: number) => draw(t, { d, badge: true });
  return <>
    {s.groups.length > 0 && <><Head k="h:groups" label="Groups" add={{ label: 'New group', run: () => void newGroup() }} />
    <Group k="h:groups">{s.groups.map(g => {
      const ts = rest.filter(t => t.group === g.id), k = 'g:' + g.id, closed = shut(k, s.collapsed);
      const run = ts.some(t => t.status === 'running'), wait = ts.some(t => t.status === 'wait');
      const editing = s.sideEdit === 'group:' + g.id;
      return (
        <div key={g.id} className="grp" style={grpStyle(g)} data-grp={g.id}>
          <div className={cx('s-d', 'g-d', closed && 'shut', s.sideFocus && s.sideCursor === 'fold:' + k && 'cur')} data-group={g.id} onClick={() => fold(k)}
            onMouseDown={e => { if (!editing) startGroupDrag(e, g.id); }}
            onDoubleClick={() => renameRow('group:' + g.id)}
            onContextMenu={e => { e.preventDefault(); sideMenu('fold:' + k, pointAt(e)); }}>
            <span className="t"><span className={cx('gl', editing && 'editing')}>{editing ? <NameEdit value={g.name} label="Group name" fit onDone={v => { if (v && v !== g.name) void api.groups.update(g.id, { name: v }); }} /> : g.name}</span></span>
            <span className="tail">
              <span className="gs">{wait ? <span className="gw" title="A thread needs you"><Icon name="shield" /></span> : run ? <Spinner /> : null}</span>
              <IconButton icon="dots" label={`Actions for ${g.name}`} small className="add" onClick={e => { e.stopPropagation(); sideMenu('fold:' + k, e.currentTarget.getBoundingClientRect()); }} />
            </span>
          </div>
          <div className="project-threads" inert={closed}><div>{tree(ts, row, 1)}</div></div>
        </div>
      );
    })}</Group></>}
    <Head k="h:ungrouped" label={s.groups.length ? 'Ungrouped' : 'Threads'} />
    <Group k="h:ungrouped">{tree(rest.filter(t => !t.group || !s.groups.some(g => g.id === t.group)), row, 0)}</Group>
  </>;
}

/** A group's menu (right-click, its ⋯, or `.` on it): a thread in it, rename, its colour, archive its threads. */
function groupItems(g: GroupT): MenuItem<Act>[] {
  return [
    { label: 'New thread in group', icon: <Icon name="compose" />, kbd: 'C', data: () => newInGroup(g) },
    { label: 'Rename', icon: <Icon name="pencil" />, kbd: 'R', data: () => renameRow('group:' + g.id) },
    menuSep(),
    { head: true, label: 'Colour', block: <div className="gswatches">{GROUP_COLORS.map(c => (
      <button key={c} type="button" className={cx('gsw', c === g.color && 'on')} title={c[0].toUpperCase() + c.slice(1)} aria-label={c} style={{ ['--gc' as string]: `var(--grp-${c})` }}
        onClick={() => { void api.groups.update(g.id, { color: c }); topLayer()?.close(); }} />))}</div> },
    menuSep(),
    // an empty group has nothing to archive: it is deleted (Undo in the toast brings it back)
    S.threads.some(t => t.group === g.id && !t.archived)
      ? { label: 'Archive group', icon: <Icon name="archive" />, kbd: 'A', data: () => archiveGroup(g) }
      : { label: 'Delete group', icon: <Icon name="trash" />, kbd: 'D', data: () => archiveGroup(g) },
  ];
}
/** A thread in the group: a new tab where the group's threads run (its workspace, else its newest thread's folder). */
function newInGroup(g: GroupT) {
  const last = [...S.threads].filter(t => t.group === g.id && !t.archived).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const at = g.workspace ?? (last ? { machine: last.machine, dir: last.dir } : { machine: 'local', dir: '~' });
  const p = A.focusedPane();
  update(s => { A.addTab(p, mkTab('new', { ...at, group: g.id })); s.sideFocus = false; s.tick++; });
}
/** Archive a group (delete it, when it has no threads): its threads go to Archived (one toast, Undo brings them and
 *  the group back). */
function archiveGroup(g: GroupT) {
  const ids = S.threads.filter(t => t.group === g.id && !t.archived).map(t => t.id);
  stepOff(ids, { archived: true });
  void api.groups.remove(g.id);
  A.archiveThreads(ids, <span>{ids.length ? 'Archived' : 'Deleted'} <b>{g.name}</b></span>, ids.length ? 'archive' : 'trash', () => {
    void api.groups.create(g.name, ids).then(n => api.groups.update(n.id, { color: g.color, ...(g.workspace ? { workspace: g.workspace } : {}) }));
  });
}
/** Put a thread in a group, a new one (named after it, then renamed in place) or none. */
/** Drag a group's heading to put it elsewhere among the groups: the others slide apart to open its place (as pinned
 *  threads do, shell/move.tsx), and the drop moves it there. Below 5px of travel it stays a click. */
function startGroupDrag(e: React.MouseEvent, id: string) {
  if (e.button !== 0 || (e.target as HTMLElement).closest('button, input')) return;
  const y0 = e.clientY, x0 = e.clientX;
  const boxes = [...document.querySelectorAll<HTMLElement>('#side .grp[data-grp]')], src = boxes.find(b => b.dataset.grp === id);
  if (!src || boxes.length < 2) return;
  const rs = boxes.map(b => b.getBoundingClientRect()), me = boxes.indexOf(src), h = rs[me].height;
  let on = false, slot = me;
  const place = (n: number) => {
    slot = n;
    boxes.forEach((b, j) => {
      if (j === me) { const span = n > me ? rs.slice(me + 1, n + 1).reduce((a, r) => a + r.height, 0) : -rs.slice(n, me).reduce((a, r) => a + r.height, 0); b.style.transform = `translateY(${span}px)`; return; }
      const dy = me < n && j > me && j <= n ? -h : me > n && j >= n && j < me ? h : 0;
      b.style.transform = dy ? `translateY(${dy}px)` : '';
    });
  };
  const mv = (ev: MouseEvent) => {
    if (!on && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
    if (!on) { on = true; src.classList.add('g-drag'); document.body.classList.add('dragging-thread'); getSelection()?.removeAllRanges(); }
    // the place: past every group whose middle is above the pointer
    let n = rs.filter((r, j) => j !== me && ev.clientY > r.top + r.height / 2).length;
    n = Math.max(0, Math.min(boxes.length - 1, n));
    if (n !== slot) place(n);
  };
  const up = () => {
    removeEventListener('mousemove', mv); removeEventListener('mouseup', up, true);
    if (!on) return;
    const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
    addEventListener('click', swallow, true); setTimeout(() => removeEventListener('click', swallow, true), 0);
    src.classList.remove('g-drag'); document.body.classList.remove('dragging-thread');
    boxes.forEach(b => { b.style.transition = 'none'; b.style.transform = ''; });
    requestAnimationFrame(() => boxes.forEach(b => { b.style.transition = ''; }));
    if (slot === me) return;
    const others = boxes.filter(b => b !== src).map(b => b.dataset.grp!);
    void api.groups.move(id, slot < others.length ? others[slot] : others[others.length - 1], slot < others.length ? 'before' : 'after');
  };
  addEventListener('mousemove', mv); addEventListener('mouseup', up, true);
}

/** A new, empty group, named in place (the Groups heading's +, or c on it). */
async function newGroup() {
  const g = await api.groups.create('New group');
  update(s => { s.collapsed = { ...s.collapsed, 'h:groups': false, ['g:' + g.id]: false }; });
  renameRow('group:' + g.id);
}

/** "Add to group…": type to filter the groups; a name that no group has offers "Create group “name”", which makes the
 *  group with the thread in it. With nothing typed, New group makes one named after the thread and renames it in place. */
function groupMenu(t: ThreadMeta, at: HTMLElement) {
  const hit = (q: string, l: string) => l.toLowerCase().includes(q.trim().toLowerCase());
  openMenu<string>({
    anchor: under(at), place: 'bottom-start', width: 240, search: { placeholder: 'Group name' }, empty: 'No groups', ranked: true,
    items: q => {
      const name = q.trim(), have = S.groups.some(g => g.name.toLowerCase() === name.toLowerCase());
      return [
        ...S.groups.filter(g => hit(q, g.name)).map(g => ({ label: g.name, icon: <span className="gsw" style={grpStyle(g)} />, hint: g.id === t.group ? 'Current' : undefined, data: g.id })),
        name ? (have ? null : { label: `Create group “${name}”`, icon: <Icon name="plus" />, data: '+' + name }) : { label: 'New group', icon: <Icon name="plus" />, data: '+' },
        ...(t.group && hit(q, 'Remove from group') ? [{ label: 'Remove from group', icon: <Icon name="x" />, data: '-' }] : []),
      ].filter(x => x != null);
    },
    onPick: async it => {
      const d = it.data;
      // the thread moves with the threads it started (theirs too), so the nesting stays whole
      const all = subtree(S.threads, t.id);
      if (d === '-') { stepOff(all, { group: undefined }); for (const id of all) void api.threads.update(id, { group: undefined }); return; }
      if (d?.startsWith('+')) {
        const g = await api.groups.create(d.slice(1) || t.title, all);
        update(s => { s.collapsed = { ...s.collapsed, ['g:' + g.id]: false }; });
        if (d === '+') renameRow('group:' + g.id);
        return;
      }
      if (d) { stepOff(all, { group: d }); for (const id of all) void api.threads.update(id, { group: d }); }
    },
  });
}

/** The sidebar's width: drag its right edge (200 px to 60% of the window). Kept on this computer. */
const resizeSide = dragEdge(SIDEBAR_EDGE);

export function Sidebar() {
  const s = useApp();
  if (s.threads.length || seen) noticeFresh();   // threads change in place, so compare every render (cheap)
  // ages ("3m", "2h") move on by themselves: redraw twice a minute
  const [, tick] = useState(0);
  const row = threadRows();
  useEffect(() => { const i = setInterval(() => tick(n => n + 1), 30_000); return () => clearInterval(i); }, []);
  useEffect(() => restoreEdge(SIDEBAR_EDGE), []);
  const live = s.threads.filter(t => !t.archived && !t.side);
  const pinned = pinnedOf(live).filter(listed), rest = sorted(live.filter(t => !t.pinned && listed(t))), archived = archivedThreads(s.threads);
  return (
    <aside id="side" className={cx(s.sideFocus && 'focus')} onMouseDown={e => { const at = e.target as HTMLElement; if (!at.closest('input, .s-top, .s-nav, .s-foot, .rsz')) takeKeys(at); }}>
      <div className="s-top">
        <IconButton icon="sidebar" label="Hide sidebar" keys="ldr b" onClick={() => run('sidebar')} />
        <IconButton icon="search" label="Search" keys="mod-k" onClick={() => run('palette')} />
        <span className="sp" />
        <IconButton icon="filter" label="Organize" keys="f" onClick={e => openOrganize((e.currentTarget as HTMLElement).getBoundingClientRect())} />
      </div>
      <div className="s-nav"><button className={cx('nav', s.sideFocus && s.sideCursor === 'new' && 'cur')} onClick={() => run('tabnew')}><Icon name="compose" /><span>New thread</span></button></div>
      <div className="s-list">
        {pinned.length > 0 && <><Head k="h:pinned" label="Pinned" /><Group k="h:pinned">{pinned.map(t => row(t))}</Group></>}
        {s.settings.sideView === 'groups' ? <GroupsView draw={row} rest={rest} />
          : s.settings.sideView === 'harness'
          ? HARNESSES.map(([h, label]) => { const ts = rest.filter(t => t.harness === h); return ts.length ? <div key={h}><Head k={'h:hx:' + h} label={label} /><Group k={'h:hx:' + h}>{ts.map(t => row(t, { sfx: true }))}</Group></div> : null; })
          : s.settings.sideView === 'recent'
          ? <><Head k="h:recent" label="Recent" /><Group k="h:recent">{rest.map(t => row(t, { sfx: true }))}</Group></>
          : s.machines.map(m => {
            const ts = rest.filter(t => t.machine === m.id);
            if (!hasProjects(m.id, ts) && !m.ssh) return null;
            return (
              <div key={m.id}>
                <Head k={'h:' + m.id} label={m.name} m={m} />
                <Group k={'h:' + m.id}>
                  {dirsOf(m.id, ts).map(d => {
                    const k = m.id + ':' + d, shut = s.collapsed[k], editing = s.sideEdit === 'dir:' + k;
                    return (
                      <div key={k}>
                        <div className={cx('s-d', s.sideFocus && s.sideCursor === 'fold:' + k && 'cur')} onClick={() => { if (!editing) fold(k); }} title={d} data-machine={m.id} data-dir={d}
                          onDoubleClick={() => update(x => { x.sideEdit = 'dir:' + k; })} onMouseDown={e => { if (!editing && !(e.target as HTMLElement).closest('button')) startProjectDrag(e, m.id, d); }}
                          onContextMenu={e => { e.preventDefault(); if (!editing) sideMenu('fold:' + k, pointAt(e)); }}>
                          <Icon name={shut ? 'folder' : 'folderOpen'} className="project-folder" />
                          <span className="t">{editing ? <NameEdit value={projectName(m.id, d)} label="Project name" onDone={v => renameProject(m.id, d, v)} /> : projectName(m.id, d)}</span>
                          <span className="tail">
                            {dirPinned(m.id, d) && <span className="dpin" title="Pinned"><Icon name="pin" /></span>}
                            <IconButton icon="compose" label={`New thread in ${d}`} small className="add" onClick={e => { e.stopPropagation(); newIn(m.id, d); }} />
                          </span>
                        </div>
                        <div className="project-threads" inert={!!shut}><div>{ts.filter(t => t.dir === d).map(t => row(t, { d: 1 }))}</div></div>
                      </div>
                    );
                  })}
                </Group>
              </div>
            );
          })}
        <Head k="h:archived" label="Archived" /><Group k="h:archived">{archived.map(t => row(t, { sfx: true }))}</Group>
      </div>
      <div className="s-foot">
        <button className="mbtn" title="Machines" aria-label="Machines" onClick={e => openMachines(e.currentTarget.getBoundingClientRect())}><Icon name="host" /></button>
        <span className="sp" />
        <IconButton icon="keyboard" label="Keyboard" keys="?" onClick={() => run('keys')} />
        <IconButton icon="sliders" label="Settings" onClick={() => run('settings')} />
      </div>
      <ResizeHandle axis="x" label="Resize sidebar" onPointerDown={resizeSide} onDoubleClick={() => resetEdge(SIDEBAR_EDGE)} />
    </aside>
  );
}
export { kb };
