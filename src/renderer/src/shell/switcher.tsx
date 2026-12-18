// The hold-ctrl switchers, most recent first, as VS Code's ctrl-tab: ctrl-tab for the workspace's tabs, ctrl-` for
// workspaces (mockup WS.cycle). The first press lands on the one you were in last, the key again (still holding ctrl)
// walks further back, with shift it walks forward, and letting go of ctrl switches. A quick tap flips between the last
// two. j / k / enter work too, esc cancels.
import { allTabs, type Node, type Tab, type Workspace } from '../state/layout';
import * as A from '../state/actions';
import { machine, openLayer, S, subscribe, thread, update, ws } from '../state/store';
import { Menu, type MenuItem } from '../ui/Menu';
import { tabMeta, tildify } from './meta';
import { TabIcon, TabState } from './Workspace';

/** A workspace's layout drawn small: the picture you recognise it by. */
export function WsMini({ tree }: { tree: Node }) {
  const d = (n: Node): React.ReactNode => n.type === 'pane' ? <i key={n.id} />
    : <span key={n.id} className={n.dir === 'row' ? 'r' : 'c'}>
        <span style={{ flex: n.ratio.toFixed(2) }}>{d(n.a)}</span>
        <span style={{ flex: (1 - n.ratio).toFixed(2) }}>{d(n.b)}</span>
      </span>;
  return <span className="wmini" aria-hidden="true">{d(tree)}</span>;
}

/** A thread in it waits on you. */
export const wsWaiting = (w: Workspace) => allTabs(w).some(({ tab }) => !!tab.thread && thread(tab.thread)?.status === 'wait');

export const wsRow = (w: Workspace): MenuItem<string> => ({
  label: w.name, hint: `${machine(w.machine)?.name ?? w.machine} · ${w.dir}`, icon: <WsMini tree={w.tree} />, on: w.id === S.wid, data: w.id,
  right: wsWaiting(w) ? <i className="wdot" title="A thread here is waiting for you" /> : undefined,
});

/** Open a switcher on `rows` (the one on screen first), or step the one open. Letting go of ctrl picks. */
function cycle<D>(d: 1 | -1, list: () => MenuItem<D>[], pick: (data: D) => void, cls: string) {
  if (open) { const o = open; update(() => { o.sel = (o.sel + d + o.n) % o.n; }); return; }
  const rows = list();   // made once: a new list each render would re-register the surface forever
  if (rows.length < 2) return;
  const state = { sel: d > 0 ? 1 : rows.length - 1, n: rows.length, close: () => {} };
  const go = (i?: number) => { done(); state.close(); const r = i == null ? undefined : rows[i]; if (r && i !== 0) pick(r.data as D); };
  const up = (e: KeyboardEvent) => { if (e.key === 'Control') go(state.sel); };
  const blur = () => go(state.sel);
  // a key pressed without ctrl (the keyup was lost to a page or another window): the hold is over
  const down = (e: KeyboardEvent) => { if (!e.ctrlKey && e.key !== 'Shift' && !['Enter', 'Escape', 'Tab', 'j', 'k', 'ArrowDown', 'ArrowUp'].includes(e.key)) go(state.sel); };
  const done = () => { open = null; removeEventListener('keyup', up, true); removeEventListener('blur', blur); removeEventListener('keydown', down, true); };
  addEventListener('keyup', up, true); addEventListener('blur', blur); addEventListener('keydown', down, true);
  open = state;
  state.close = openLayer(c => (
    <Menu<D> modal className={`pal ws wsw ${cls}`} items={rows} select={state.sel}
      onSelect={i => { state.sel = i; }} onPick={it => { done(); if (rows.indexOf(it) > 0) pick(it.data as D); }} onClose={() => { done(); c(); }} />
  ), done);
}
let open: { sel: number; n: number; close: () => void } | null = null;

// ---------- workspaces (ctrl-`) ----------
const recentWs = () => [...S.workspaces].sort((a, b) => b.usedAt - a.usedAt);
export function cycleWorkspaces(d: 1 | -1) {
  cycle<string>(d, () => {
    const list = recentWs(), cur = list.findIndex(w => w.id === S.wid);
    if (cur > 0) { list.splice(cur, 1); list.unshift(ws()); }   // the one on screen is first
    return list.map(wsRow).map(r => ({ ...r, on: false }));
  }, id => { if (id !== S.wid) A.switchWorkspace(id); }, '');
}

// ---------- tabs (ctrl-tab) ----------
/** Every tab focused in this workspace, most recent first (ids; a closed tab's id stays until it is dropped). */
const used = new WeakMap<Workspace, string[]>();
subscribe(() => {
  const w = ws(), id = A.currentTab(w).id, l = used.get(w) ?? [];
  if (l[0] !== id) used.set(w, [id, ...l.filter(x => x !== id)].slice(0, 100));
});

/** The workspace's tabs, the one on screen first, then the rest in the order they were last used; tabs never
 *  focused come last, as they sit in the panes. */
export function recentTabs(w: Workspace = ws()): Tab[] {
  const all = allTabs(w).map(x => x.tab), at = new Map((used.get(w) ?? []).map((id, i) => [id, i]));
  const cur = A.currentTab(w);
  return [cur, ...all.filter(t => t !== cur).map((t, i) => ({ t, k: at.get(t.id) ?? 1e6 + i })).sort((a, b) => a.k - b.k).map(x => x.t)];
}

/** Where a tab is, after its name: the folder it works in, and the machine if it is not this one. */
function where(t: Tab): string | undefined {
  if (t.kind === 'browser') return t.url;
  const th = thread(t.thread), m = th?.machine || t.machine || ws().machine, mm = machine(m);
  const dir = t.kind === 'file' && /[\\/]/.test(t.path || '') ? t.path!.replace(/[\\/][^\\/]*$/, '') : th?.dir || t.dir || ws().dir;
  return [mm?.ssh ? mm.name : null, tildify(m, dir)].filter(Boolean).join(' · ');
}

export const tabRow = (t: Tab): MenuItem<string> => {
  const m = tabMeta(t);
  return { label: m.title, hint: [m.hint, where(t)].filter(Boolean).join(' · ') || undefined, icon: <TabIcon t={t} icon={m.icon} />, right: <TabState t={t} />, data: t.id };
};

export function cycleTabs(d: 1 | -1) {
  cycle<string>(d, () => recentTabs().map(tabRow), id => A.focusTab(id), 'tabsw');
}
