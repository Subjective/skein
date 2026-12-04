// A tab's right-click menu and the tab bar's (Josh, 2026-12-03). A tab's: Close, Close others, Split right / down
// (the tab moves to a new split, as dropping it on the pane's edge does), Pop out; then a thread tab's sidebar rows,
// or a file tab's Reveal and Copy relative path. The bar's empty part: the pane rows of the pane search menu.
// From the keyboard: :tabmenu (also in ctrl-k) opens the focused tab's.
import * as A from '../state/actions';
import { leaves, type Pane, type Tab } from '../state/layout';
import { machine, S, ws } from '../state/store';
import { menuSep, type MenuItem } from '../ui/Menu';
import { openContextMenu, type Act } from '../ui/contextmenu';
import { Icon } from '../ui/primitives';
import { copyRelPath, revealLabel, revealPath } from '../views/tools/fileactions';
import { ctxOf } from '../views/tools/repo';
import { run } from './commands';
import { threadItems } from './Sidebar';

const tabEl = (id: string) => document.querySelector<HTMLElement>(`.tb .tab[data-id="${CSS.escape(id)}"]`);

function tabItems(t: Tab, p: Pane): MenuItem<Act>[] {
  const alone = p.tabs.length < 2, el = tabEl(t.id) ?? undefined;
  const th = t.kind === 'thread' && t.thread ? S.threads.find(x => x.id === t.thread) : undefined;
  const ctx = ctxOf(t), remote = !!machine(ctx.machine)?.ssh;
  return [
    { label: 'Close', icon: <Icon name="x" />, data: () => A.closeTab(t.id) },
    { label: 'Close others', icon: <Icon name="layers" />, dis: alone, data: () => A.closeOtherTabs(t.id) },
    menuSep(),
    { label: 'Split right', icon: <Icon name="splitR" />, dis: alone, hint: alone ? 'Only tab' : undefined, data: () => A.splitTab(t.id, 'row') },
    { label: 'Split down', icon: <Icon name="splitD" />, dis: alone, hint: alone ? 'Only tab' : undefined, data: () => A.splitTab(t.id, 'col') },
    { label: 'Pop out', icon: <Icon name="popout" />, data: () => { A.focusPane(p.id); A.popOut(t.id); } },
    ...(th ? [menuSep<Act>(), ...threadItems(th, el)] : []),
    ...(t.kind === 'file' && t.path ? [menuSep<Act>(),
      { label: revealLabel(), icon: <Icon name="folderOpen" />, kbd: 'O', dis: remote, hint: remote ? 'Not on this computer' : undefined, data: () => revealPath(ctx, t.path!) },
      { label: 'Copy relative path', icon: <Icon name="file" />, kbd: 'Y', data: () => copyRelPath(t.path!) }] : []),
  ];
}

/** A tab's menu at `at` (its right-click), or under the tab. */
export function openTabMenu(t: Tab, at?: DOMRect) {
  const p = leaves(ws().tree).find(x => x.tabs.includes(t));
  const r = at ?? tabEl(t.id)?.getBoundingClientRect();
  if (p && r) openContextMenu(at ?? new DOMRect(r.left, r.bottom, 0, 0), tabItems(t, p), 'tab-menu');
}

/** The menu of a tab bar's empty part: the pane's rows. */
export function openBarMenu(p: Pane, at: DOMRect) {
  const w = ws(), one = leaves(w.tree).length < 2, inPane = (c: string) => () => { A.focusPane(p.id); run(c); };
  openContextMenu(at, [
    { label: 'New tab', icon: <Icon name="plus" />, data: inPane('tabnew') },
    menuSep(),
    { label: 'Split right', icon: <Icon name="splitR" />, data: inPane('vsplit') },
    { label: 'Split down', icon: <Icon name="splitD" />, data: inPane('split') },
    { label: w.zoom ? 'Unzoom' : 'Zoom pane', icon: <Icon name="zoom" />, dis: one, hint: one ? 'Only pane' : undefined, data: inPane('zoom') },
    menuSep(),
    { label: 'Close pane', icon: <Icon name="x" />, data: () => A.closePaneAsk(p) },
  ], 'bar-menu');
}
