// Side chats, forks, subagent popups and quotes: everything the chat view opens or sends elsewhere.
import { createElement } from 'react';
import type { ThreadEvent, ThreadMeta } from '@shared/types';
import { api } from '../../api';
import { activeTab, allTabs, mkTab, type Pane, type Tab } from '../../state/layout';
import { S, subscribe, thread, toast, update, ws } from '../../state/store';
import * as A from '../../state/actions';
import { openMenu } from '../../shell/overlays';
import { subName } from '../../shell/meta';
import { Icon, Spinner } from '../../ui/primitives';
import type { ComposerHandle } from './Composer';
import type { Reader } from './reader';
import { bump, offsetsIn, reload, saveDraft, syncQuotes, tabChat, tokenOf, type Quote } from './state';
import { termOf } from '../terminal/TerminalView';
import { selDone, selOf, type Picked } from '../../input/selection';

// ---- chat tabs on screen, so quotes can find their composer ----
interface Live { thread: string; draft: string; composer: { current: ComposerHandle | null }; /** The box editing a sent message, while one is open. */ editor?: { current: ComposerHandle | null }; reader: () => Reader; /** Leader `[`: into the reader where its cursor was left, scrolled to (the end the first time). */ enter?: () => boolean }
const live = new Map<string, Live>();
export function registerChatTab(tabId: string, l: Live) { live.set(tabId, l); return () => { if (live.get(tabId) === l) live.delete(tabId); }; }
export const liveTab = (tabId: string) => live.get(tabId);

// ---- the thread a quote from a file or tool goes to ----
/** Thread tabs, the most recently focused first. */
const recent: string[] = [];
subscribe(() => {
  const t = A.currentTab();
  if (t.kind === 'thread' && recent[0] !== t.id) { const i = recent.indexOf(t.id); if (i >= 0) recent.splice(i, 1); recent.unshift(t.id); if (recent.length > 50) recent.pop(); }
});
/** Where a quote from a tab with no thread of its own goes: a thread on screen (the last focused one), else the
 *  last focused thread in this workspace. */
export function quoteTarget(): Tab | undefined {
  const w = ws();
  const rank = (t: Tab) => { const i = recent.indexOf(t.id); return i < 0 ? recent.length : i; };
  const shown = (x: { tab: Tab; pane: Pane | null }) => !x.pane || activeTab(x.pane).id === x.tab.id;
  const ts = allTabs(w).filter(x => x.tab.kind === 'thread' && x.tab.thread);
  const pick = (xs: typeof ts) => xs.sort((a, b) => rank(a.tab) - rank(b.tab))[0]?.tab;
  return pick(ts.filter(shown)) || pick(ts);
}

/** Show a tab as a popup (or focus it if it is already open somewhere). */
export function popTab(match: (t: Tab) => boolean, make: () => Tab) {
  const w = ws();
  const hit = allTabs(w).find(x => match(x.tab));
  if (hit) {
    const pop = w.pops.find(p => p.tab.id === hit.tab.id);
    if (pop) update(s => { w.pf = pop.tab.id; s.sideFocus = false; s.tick++; });
    else A.activate(hit.pane!.id, hit.tab.id);
    return hit.tab;
  }
  const tab = make();
  A.notePlace(tab.id);   // rule 15: where the keyboard was, for when the popup closes
  update(s => { w.pops.push({ tab, from: w.focus }); w.pf = tab.id; s.sideFocus = false; s.tick++; });
  A.save();
  return tab;
}

const addThread = (t: ThreadMeta) => update(s => { if (!s.threads.some(x => x.id === t.id)) s.threads = [t, ...s.threads]; });

/** A side chat about the reply `at`: a real fork, kept with its thread (G8). */
export async function newSide(th: ThreadMeta, at?: string, title?: string): Promise<string> {
  const sc = await api.threads.create({ harness: th.harness, machine: th.machine, dir: th.dir, model: th.model, effort: th.effort, perm: th.perm, view: 'chat', side: true, parent: { id: th.id, at } });
  const named = title ? await api.threads.update(sc.id, { title, named: true }) : sc;
  addThread({ ...named, side: true, parent: named.parent || { id: th.id, at } });
  return sc.id;
}
export function openSide(id: string) {
  popTab(t => t.kind === 'thread' && t.thread === id, () => mkTab('thread', { thread: id, view: 'chat' }));
}

/** Fork into a new thread from that reply, opened as a tab. */
export async function forkAt(th: ThreadMeta, at: string) {
  const f = await api.threads.create({ harness: th.harness, machine: th.machine, dir: th.dir, model: th.model, effort: th.effort, perm: th.perm, view: 'chat', parent: { id: th.id, at }, group: th.group });
  addThread(f);
  A.openThread(f.id, { view: 'chat' });
  toast('Forked into a new thread', { icon: 'branch' });
}

/** A side chat made a real thread: listed with the threads, showing the whole conversation it forked (as Fork
 *  does). It is a fork already, so this only stops keeping it with its parent. Its popup becomes a tab. */
export async function sideToThread(id: string) {
  const t = await api.threads.update(id, { side: false });
  update(s => { s.threads = s.threads.map(x => (x.id === id ? t : x)); });
  reload(id);
  const pop = ws().pops.find(p => p.tab.kind === 'thread' && p.tab.thread === id);
  if (pop) A.dock(pop.tab.id); else A.openThread(id, { view: 'chat' });
  toast('Moved to threads', { icon: 'branch' });
}

/** Rename a side chat in a menu where its list was: the old name selected, so typing replaces it. */
function renameSide(id: string, placement: { anchor: DOMRect; place: 'top-start' | 'bottom-start'; width: number | 'anchor' }) {
  const sc = thread(id); if (!sc) return;
  openMenu<string>({ ...placement, className: 'composer-menu', search: { prefix: 'Rename', placeholder: 'Side chat name', value: sc.title },
    items: q => [{ label: q.trim() || sc.title, icon: createElement(Icon, { name: 'chat' }), data: q.trim() }],
    onPick: (_, q) => { if (q.trim()) void api.threads.update(sc.id, { title: q.trim(), named: true }); } });
  requestAnimationFrame(() => { const i = document.querySelector<HTMLInputElement>('.menu:last-of-type .m-s input'); i?.select(); });
}

/** A side chat row's actions, on the right as the workspaces menu's: each with its key, which acts on the row
 *  under the cursor. */
const SIDE_ACTS: { key: string; icon: string; label: string; run: (id: string, again: () => void, placement: Parameters<typeof renameSide>[1]) => void }[] = [
  { key: 'r', icon: 'pencil', label: 'Rename', run: (id, _, at) => renameSide(id, at) },
  { key: 't', icon: 'branch', label: 'Move to threads', run: id => void sideToThread(id) },
  // deleting archives it (Undo in the toast); the list opens again without it
  { key: 'd', icon: 'trash', label: 'Delete', run: (id, again) => { A.archiveThread(id); again(); } },
];

/** /sidechats: this thread's side chats in the order they were made, and New side chat. Each row's actions (rename,
 *  move to threads, delete) sit on its right, and its keys act on the row under the cursor. From the composer the
 *  menu sits over it at its width; from a selection (Add to Side Chat) it drops below the selection, 290 wide (the
 *  mockup's chooseSide). */
export function chooseSide(th: ThreadMeta, anchor: DOMRect, at: string | undefined, then: (id: string) => void, title?: string, o: { fromSelection?: boolean } = {}) {
  const list = S.threads.filter(x => x.side && !x.archived && x.parent?.id === th.id).sort((a, b) => a.createdAt - b.createdAt);
  if (!list.length && title) { void newSide(th, at, title).then(then); return; }
  const placement = o.fromSelection ? { anchor, place: 'bottom-start' as const, width: 290 } : { anchor, place: 'top-start' as const, width: 'anchor' as const };
  const again = () => { if (S.threads.some(x => x.side && !x.archived && x.parent?.id === th.id)) chooseSide(th, anchor, at, then, title, o); };
  const act = (a: typeof SIDE_ACTS[number], id: string) => { close(); a.run(id, again, placement); };
  const close = openMenu<string>({
    ...placement, className: 'composer-menu', search: { placeholder: 'Search side chats' }, empty: 'No matching side chats',
    items: [{ label: 'New side chat', icon: createElement(Icon, { name: 'plus' }), data: '' }, ...list.map(x => ({
      label: x.title, icon: createElement(Icon, { name: 'chat' }), data: x.id,
      right: createElement('span', { className: 'wact' }, ...SIDE_ACTS.map(a => createElement('button', {
        key: a.key, type: 'button', title: `${a.label} · ${a.key}`, 'aria-label': a.label,
        onMouseDown: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); act(a, x.id); },
      }, createElement(Icon, { name: a.icon })))),
    }))],
    keys: (k, it) => {
      const a = it?.data ? SIDE_ACTS.find(x => x.key === k) : undefined;
      if (!a) return false;
      act(a, it!.data!);
      return true;
    },
    onPick: it => (it.data ? then(it.data) : void newSide(th, at, title).then(then)),
  });
}

type Sub = Extract<ThreadEvent, { t: 'sub' }>;
/** A subagent's transcript as a popup, ready to type to it. */
export function openSub(th: ThreadMeta, sub: string) {
  popTab(t => t.kind === 'sub' && t.sub === sub, () => mkTab('sub', { thread: th.id, sub }));
}
/** /subagents: running first, then finished. */
export function subList(th: ThreadMeta, events: ThreadEvent[], anchor: DOMRect) {
  const gs = events.filter((e): e is Sub => e.t === 'sub');
  const item = (g: Sub) => ({ label: subName(g.name), hint: g.task, icon: createElement(Icon, { name: 'agent' }), right: g.status === 'running' ? createElement(Spinner) : g.dur ? createElement('span', { className: 'age' }, g.dur) : undefined, data: g.id });
  openMenu<string>({
    anchor, place: 'top-start', width: 'anchor', className: 'composer-menu', search: { placeholder: 'Search subagents' },
    empty: gs.length ? 'No matching subagents' : 'No subagents in this thread',
    items: [{ head: true, label: 'Active' }, ...gs.filter(g => g.status === 'running').map(item), { head: true, label: 'Finished' }, ...gs.filter(g => g.status !== 'running').map(item)],
    onPick: it => it.data && openSub(th, it.data),
  });
}

/** Put a quote into a chat tab's composer at its caret, then type after it. */
export function quoteToTab(tabId: string, q: Quote, shot?: () => Promise<string | null>) {
  const l = live.get(tabId), c = tabChat(l?.draft || tabId);
  const box = c.edit ? c.edit.draft : c.draft, into = () => (c.edit ? live.get(tabId)?.editor : live.get(tabId)?.composer)?.current;
  const d = box.text, p = Math.min(into()?.caret() ?? d.length, d.length), pre = d.slice(0, p), lead = pre && !/\s$/.test(pre) ? ' ' : '';
  const ins = lead + tokenOf(q) + ' ';
  box.text = pre + ins + d.slice(p);
  box.quotes = syncQuotes({ ...box, quotes: [...box.quotes, q] });   // in text order: the n-th chip is the n-th quote
  if (!c.edit && l) saveDraft(l.draft, box.text, box.quotes);
  bump();
  // its picture joins the message's images when it is ready
  if (shot) void shot().then(img => { if (img) { box.images = [...box.images, img]; bump(); } });
  requestAnimationFrame(() => {
    const f = into()?.field(); if (!f) return;
    f.set(box.text, (pre + ins).length); f.focus(true);
  });
}
/** The chat tab of a thread: the one on screen, or a new tab in the focused pane. */
export function quoteInto(threadId: string, q: Quote, shot?: () => Promise<string | null>) {
  const w = ws();
  let hit = allTabs(w).find(x => x.tab.kind === 'thread' && x.tab.thread === threadId);
  if (!hit) { A.openThread(threadId, { view: 'chat' }); hit = allTabs(w).find(x => x.tab.kind === 'thread' && x.tab.thread === threadId); }
  if (!hit) return;
  const tab = hit.tab;
  // a thread shown as its terminal takes the words as text at the TUI's prompt (it has no quote chips)
  const term = tab.view === 'term' ? termOf(tab.id) : undefined;
  if (term) {
    if (hit.pane) A.activate(hit.pane.id, tab.id); else update(s => { w.pf = tab.id; s.tick++; });
    term.term.paste(`"${q.text}" `); term.term.focus();
    return;
  }
  if (tab.view !== 'chat') A.setView(tab, 'chat');
  if (hit.pane) A.activate(hit.pane.id, tab.id); else update(s => { w.pf = tab.id; s.tick++; });
  requestAnimationFrame(() => quoteToTab(tab.id, q, shot));
}

/** Quote the selection (mouse or reader VISUAL) into the chat, or into a side chat. From a key (mod-l / mod-shift-s), a
 *  selection in a side chat swaps them: mod-l is this side chat and mod-shift-s the parent thread, as its bar lists. */
export function quoteSelection(side: boolean, byKey = false): boolean {
  const s = getSelection();
  let text = '', key = '', tabId = '', rect: DOMRect | null = null, offs = {}, shot: Picked['shot'];
  if (s && !s.isCollapsed && s.rangeCount) {
    const r = s.getRangeAt(0), start = r.startContainer.nodeType === 1 ? r.startContainer as Element : r.startContainer.parentElement;
    const src = start?.closest<HTMLElement>('[data-src]'), host = start?.closest<HTMLElement>('[data-tab]');
    text = s.toString().replace(/\s+/g, ' ').trim();
    if (text && host) {
      key = src?.dataset.src || ''; tabId = host.dataset.tab!; rect = r.getBoundingClientRect();
      if (src && src.contains(r.endContainer)) offs = offsetsIn(src, r);
    }
  }
  // a code editor's Vim VISUAL, when the page selection does not hold it (input/selection)
  if (!tabId) {
    const at = A.currentTab(), p = at && selOf(at.id);
    const t = p?.text.replace(/\s+/g, ' ').trim();
    if (!p || !t) return false;
    text = t; key = p.src; tabId = at.id; rect = p.rect; shot = p.shot;
  }
  const lt = live.get(tabId);
  const threadId = lt?.thread || allTabs(ws()).find(x => x.tab.id === tabId)?.tab.thread || quoteTarget()?.thread;
  lt?.reader().clear(); selDone(tabId); s?.removeAllRanges();
  const q: Quote = { id: 'q' + Date.now(), text, src: key, ...offs };
  const th = thread(threadId), kind = allTabs(ws()).find(x => x.tab.id === tabId)?.tab.kind;
  if (byKey && th?.side) side = !side;
  // Add to Chat goes to the thread itself: from a side chat or a subagent popup, the parent thread's composer
  if (!side) {
    if (th?.side && th.parent) quoteInto(th.parent.id, q, shot);
    else if (lt && kind !== 'sub') quoteToTab(tabId, q, shot);
    else if (threadId) quoteInto(threadId, q, shot);
    else { toast('Open a thread first'); return true; }
    return true;
  }
  if (!th) { toast('Open a thread first'); return true; }
  // Add to Side Chat in a side chat is this side chat; elsewhere it picks one of the thread's (or a new one)
  if (th.side) { if (lt) quoteToTab(tabId, q, shot); return true; }
  const at = /^ev:[^:]+:(.+)$/.exec(key)?.[1];
  chooseSide(th, rect ?? new DOMRect(innerWidth / 2, innerHeight / 3, 0, 0), at, id => { openSide(id); requestAnimationFrame(() => { const t = allTabs(ws()).find(x => x.tab.thread === id); if (t) quoteToTab(t.tab.id, q, shot); }); }, text.length > 28 ? text.slice(0, 27) + '…' : text, { fromSelection: true });
  return true;
}
