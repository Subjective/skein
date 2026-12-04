// Right-click menus: the shared Menu at the pointer, each row running its own action. A row's single-letter kbd
// picks it (drawn plain, as macOS and Codex draw them). shift-f10 or the menu key opens the menu where the
// keyboard is: a view calls menuOn on its cursor row, which right-clicks just under it.
import type { EditorView } from '@codemirror/view';
import { yank } from '../input/register';
import { openLayer } from '../state/store';
import { Menu, type MenuItem } from './Menu';
import { cx } from './primitives';

export type Act = () => void;

/** Open a right-click menu at `at`. Returns its close. */
export function openContextMenu(at: DOMRect, items: MenuItem<Act>[], className?: string) {
  return openLayer(close => <Menu<Act> anchor={at} place="bottom-start" width={200} className={cx('ctx-menu', className)} letters items={items}
    onClose={close} onPick={it => it.data?.()} />);
}

/** A right-click's spot, as a menu anchor. */
export const pointAt = (e: { clientX: number; clientY: number }) => new DOMRect(e.clientX, e.clientY, 0, 0);

/** Open an element's context menu from the keyboard: a right-click just under the start of its first line. */
export function menuOn(el: Element | null | undefined) {
  if (!el) return;
  const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + Math.min(24, r.width / 2), clientY: r.bottom }));
}

/** The keys that open a context menu where the keyboard is: shift-f10 and the menu key. */
export const menuKey = (k: string) => k === 'shift-f10' || k === 'ContextMenu';

/** Cut, Copy and Paste for a code editor, as a native edit menu has them (no icons, like one). */
export function editItems(vw: EditorView): MenuItem<Act>[] {
  const s = vw.state.selection.main, ro = vw.state.readOnly, text = vw.state.sliceDoc(s.from, s.to);
  const paste = () => void navigator.clipboard.readText().then(x => { vw.dispatch(vw.state.replaceSelection(x)); vw.focus(); }, () => {});
  return [
    { label: 'Cut', kbd: 'X', dis: ro || s.empty, data: () => { yank(text); vw.dispatch({ changes: { from: s.from, to: s.to }, userEvent: 'delete.cut' }); vw.focus(); } },
    { label: 'Copy', kbd: 'C', dis: s.empty, data: () => yank(text) },
    { label: 'Paste', kbd: 'V', dis: ro, data: paste },
  ];
}
