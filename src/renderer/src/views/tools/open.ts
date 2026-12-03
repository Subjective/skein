// Opening tool tabs and files, from commands, the palette, Changes, Files and the open file itself.
import { api } from '../../api';
import * as A from '../../state/actions';
import { allTabs, mkTab, type Tab } from '../../state/layout';
import { toast, update, ws } from '../../state/store';
import { tabHook } from './hooks';
import { ctxOf, turnAsks, viewState, type Ctx, type TurnPin } from './repo';

/** The file view's state that outlives a render: history and where to put the cursor next. */
export interface FileNav { hist: { path: string; line: number }[]; hi: number; goto?: { line: number; col?: number }; anchor?: string }
export const fileNav = (t: Tab) => viewState<FileNav>(t.id + ':nav', () => ({ hist: [{ path: t.path || '', line: 1 }], hi: 0 }));

/** The open Changes or Files tab for a folder (one per folder), other than `not`. */
export function toolTab(kind: 'changes' | 'files' | 'browser', machine: string, dir: string, not?: string) {
  return allTabs(ws()).find(x => x.tab.kind === kind && x.tab.id !== not && ctxOf(x.tab).dir === dir && ctxOf(x.tab).machine === machine);
}
/** Bring an open tab to the front, docked or a popup. */
export function goTo(hit: { tab: Tab; pane: { id: string } | null }): Tab {
  if (hit.pane) A.activate(hit.pane.id, hit.tab.id);
  else update(() => { ws().pf = hit.tab.id; });
  return hit.tab;
}

/** Changes, Files or a Browser beside the current tab: an open Changes or Files for the same folder is reused.
 *  A browser can start at `url` (a link's New tab). */
export function openTool(kind: 'changes' | 'files' | 'browser', from: Tab = A.currentTab(), url?: string): Tab {
  const c = ctxOf(from);
  // Changes and Files are one per folder; a browser is one more page, like a shell
  const hit = kind !== 'browser' && toolTab(kind, c.machine, c.dir);
  if (hit) return goTo(hit);
  const t = mkTab(kind, { machine: c.machine, dir: c.dir, thread: from.thread, ...(url && { url }) });
  A.openBeside(t, { from });
  return t;
}

/** Changes beside the thread, showing one of its turns (a reply's Edited card: View changes). */
export function openTurnChanges(pin: TurnPin, from: Tab = A.currentTab()) {
  const t = openTool('changes', from);
  turnAsks.set(t.id, pin); update();
}

/** Open `path` (relative to `ctx.dir`). From an open file it moves that tab (with history); otherwise an open
 *  tab for the file is reused, a launcher on screen becomes the file, or it opens where state/layout placeFor says:
 *  a tab in a pane that shows files, else beside the thread. `split` opens it in a new split to the right.
 *  `anchor` scrolls a Markdown preview to the heading with that id. */
export function openFile(ctx: Ctx, path: string, o: { line?: number; col?: number; from?: Tab; newTab?: boolean; split?: boolean; anchor?: string } = {}) {
  const from = o.from;
  if (from?.kind === 'file' && !o.newTab && !o.split && from.dir === ctx.dir) {
    const nav = fileNav(from);
    const cur = nav.hist[nav.hi];
    nav.anchor = o.anchor;
    if (cur.path === path) { nav.goto = { line: o.line || 1, col: o.col }; update(); return; }
    nav.hist = [...nav.hist.slice(0, nav.hi + 1), { path, line: o.line || 1 }];
    nav.hi = nav.hist.length - 1;
    nav.goto = { line: o.line || 1, col: o.col };
    update(() => { from.path = path; });
    A.save();
    return;
  }
  const hit = o.split ? undefined : allTabs(ws()).find(x => x.tab.kind === 'file' && x.tab.path === path && x.tab.dir === ctx.dir && (x.tab.machine || 'local') === ctx.machine);
  const t = hit?.tab || mkTab('file', { machine: ctx.machine, dir: ctx.dir, path, thread: from?.thread });
  fileNav(t).goto = { line: o.line || 1, col: o.col };
  fileNav(t).anchor = o.anchor;
  if (hit?.pane) { A.activate(hit.pane.id, t.id); return; }
  if (hit) { update(() => { ws().pf = t.id; }); return; }
  const g = A.focusedPane(), a = g.tabs.find(x => x.id === g.active);
  if (!o.split && a?.kind === 'new' && !ws().pf) { update(s => { g.tabs[g.tabs.indexOf(a)] = t; g.active = t.id; s.sideFocus = false; s.tick++; }); A.save(); return; }
  A.openBeside(t, { from, split: o.split });
}

/** The keys that open a file in a new split from a list (Files, Changes), as the sidebar opens a thread in one:
 *  shift-enter or O. ctrl-p takes shift-enter (ui/Menu altPick). */
export const splitKey = (k: string) => k === 'shift-enter' || k === 'O';
/** The click that does, as in the sidebar: a click with any modifier. */
export const splitClick = (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) => e.shiftKey || e.altKey || e.ctrlKey || e.metaKey;

export function saveFile() { if (!tabHook(A.currentTab().id, 'save')) toast('Nothing to save here'); }

/** Read a file as text, refusing what is clearly binary. */
export async function readText(ctx: Ctx, path: string): Promise<{ text: string } | { binary: true } | { error: string }> {
  try {
    const text = await api.fs.read(ctx.machine, ctx.dir.replace(/[\\/]+$/, '') + '/' + path);
    if (text.slice(0, 8000).includes('\u0000')) return { binary: true };
    return { text };
  } catch (e) { return { error: e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e) }; }
}
