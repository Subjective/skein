// One Vim for the whole app (VIM-MODEL rule 18). Every code editor runs CodeMirror's Vim mode
// (@replit/codemirror-vim), whose registers, marks and last search are already global to the page. This file ties
// that state to Skein's: the unnamed register is input/register.ts (so a yank in a file pastes in a composer or a
// reader, and back), a yank also goes to the system clipboard, and the mode an editor is in is the mode the status
// bar shows.
import { Vim, getCM, CodeMirror } from '@replit/codemirror-vim';
import { EditorView } from '@codemirror/view';
import type { Mode } from '../../input/dispatcher';
import type { KeyLike } from '../../input/keys';
import { getReg, setReg, watchReg, yank } from '../../input/register';
import { tableLine } from './mdtable';

type CM = CodeMirror;
type Ctl = ReturnType<typeof Vim.getRegisterController>;
type InputState = { prefixRepeat: string[]; motionRepeat: string[]; operator: unknown; motion: unknown; keyBuffer: string[]; registerName?: string | null };
type VimState = { insertMode: boolean; visualMode: boolean; visualLine: boolean; visualBlock: boolean; inputState: InputState; expectLiteralNext?: boolean };

export const cmOf = (v: EditorView): CM | null => getCM(v);
const stateOf = (cm: CM | null): VimState | undefined => (cm?.state as { vim?: VimState } | undefined)?.vim;

/** Skein's name for the mode an editor is in. Replace mode is typing, so INSERT; a block selection is VISUAL. */
export function modeOf(cm: CM | null): Mode {
  const v = stateOf(cm);
  if (!v) return 'NORMAL';
  if (v.insertMode) return 'INSERT';
  if (v.visualMode) return v.visualLine ? 'V-LINE' : 'VISUAL';
  return 'NORMAL';
}

/** A VISUAL selection's anchor and cursor lines (0-based), as Vim tracks them. */
export function vimSel(cm: CM | null): [number, number] | null {
  const v = stateOf(cm) as (VimState & { sel?: { anchor: { line: number }; head: { line: number } } }) | undefined;
  return v?.visualMode && v.sel ? [v.sel.anchor.line, v.sel.head.line] : null;
}

/** Nothing typed yet towards a command: no count, operator, register or half of a two-key command. Only then do
 *  Skein's own NORMAL keys (H L : / ? g t ...) win over Vim's. */
export function idle(cm: CM | null): boolean {
  const v = stateOf(cm); if (!v) return true;
  const s = v.inputState;
  return !v.expectLiteralNext && !s.operator && !s.motion && !s.prefixRepeat.length && !s.motionRepeat.length && !s.keyBuffer.length && !s.registerName;
}

/** Vim's name for a key event ('<C-r>', '<Esc>', 'j'). */
export const vimKey = (e: KeyLike): string | undefined => Vim.vimKeyFromEvent(e as KeyboardEvent);

/** Run keys through an editor's Vim without a DOM event (a key that arrived while the editor did not have the focus,
 *  or one Skein held back to see if it began one of its own sequences). */
export function feed(cm: CM, ...keys: string[]): boolean {
  let any = false;
  for (const k of keys) any = !!Vim.handleKey(cm, k, 'user') || any;
  return any;
}

// ---------- the register ----------
// Vim's pushText is where every yank, delete and change lands. A push to the unnamed register (no "x given) also
// becomes Skein's register, and a yank goes to the clipboard; Skein's register changing elsewhere (a reader's y)
// is copied back into Vim's, so p puts it.
let bridged: Ctl | null = null;
let pushing = false;
function bridge() {
  const ctl = Vim.getRegisterController();
  if (bridged === ctl) return;
  bridged = ctl;
  const push = ctl.pushText.bind(ctl);
  ctl.pushText = (name, op, text, linewise, blockwise) => {
    push(name, op, text, linewise, blockwise);
    if (name && name !== '"') return;   // a named register stays Vim's own
    const t = linewise ? text.replace(/\n$/, '') : text;
    pushing = true;
    try { if (op === 'yank') yank(t, !!linewise); else setReg({ text: t, line: !!linewise }); } finally { pushing = false; }
  };
  const r = getReg();
  if (r.text) ctl.unnamedRegister.setText(r.text + (r.line ? '\n' : ''), r.line);
}
watchReg(r => {
  if (pushing || !bridged) return;
  bridged.unnamedRegister.setText(r.text + (r.line ? '\n' : ''), r.line);
});

/** Set up the shared Vim once, before the first editor: the register bridge, and Vim's own : commands that Skein
 *  already has (its : line runs :w, :q and the rest, ui/editor/CodeEditor routes : there). */
/** A click in NORMAL types where it lands (VIM-MODEL rule 10). Call it once the editor has taken the click, so the
 *  cursor is already there: Vim's i then neither scrolls back to the old cursor nor stops short of a line's end. */
export function typeHere(v: EditorView, cm: CM) {
  if (modeOf(cm) !== 'NORMAL') return;
  const sel = v.state.selection;
  feed(cm, 'i');
  if (!v.state.selection.eq(sel)) v.dispatch({ selection: sel });
}

export function setupVim() {
  bridge();
  quietYanks();
  if (!linesDefined) { linesDefined = true; Vim.defineMotion('moveByLines', moveByLines as never); }
}

// ---------- yank reports ----------
// Vim reports every yank ("3 lines yanked") in a red notice under the editor. A yank already shows in the clipboard
// and the register, so the notice is noise; Vim's other notices (a bad regex, an unknown : command) still show.
let quieted = false;
function quietYanks() {
  if (quieted) return;
  quieted = true;
  const open = CodeMirror.prototype.openNotification;
  CodeMirror.prototype.openNotification = function (template, options) {
    if (/^\d+ lines yanked/.test(template.textContent ?? '')) return () => {};
    return open.call(this, template, options);
  };
}

// ---------- j and k ----------
// Vim's j/k (moveByLines) asks CodeMirror for the line one line-height down, and goes there instead when that is
// further than the next line, to step over hidden text. In the Markdown preview that skips lines: a drawn table is
// one block, and a blank line, a closing fence or a rule is shorter than a line. There j/k go to the next line of the
// file, as Vim's do; in a table, a row at a time in the same column (mdtable.ts tableLine). Everywhere else this is Vim's own, unchanged.
let linesDefined = false;
type P = { line: number; ch: number };
type Motions = Record<string, (cm: CM, head: P, a: MotionArgs, v: LineVim) => P>;
type MotionArgs = { forward: boolean; repeat: number; repeatOffset?: number; toFirstChar?: boolean };
type LineVim = { lastMotion: unknown; lastHPos: number; lastHSPos: number };
function moveByLines(this: Motions, cm: CM, head: P, a: MotionArgs, vim: LineVim): P {
  let ch = head.ch;
  if ([this.moveByLines, this.moveByDisplayLines, this.moveByScroll, this.moveToColumn, this.moveToEol].includes(vim.lastMotion as never)) ch = vim.lastHPos;
  else vim.lastHPos = ch;
  const n = a.repeat + (a.repeatOffset || 0);
  let line = a.forward ? head.line + n : head.line - n;
  const live = cm.cm6?.dom.classList.contains('md-live');
  if (live && cm.cm6) {
    // in a table, or into one: by row, in the same column (mdtable.ts)
    const st = cm.cm6.state, at = tableLine(st, cm.indexFromPos(head as never), a.forward ? n : -n, ch);
    if (at != null) { const p = cm.posFromIndex(at) as P; vim.lastHSPos = cm.charCoords(p as never, 'div').left; return p; }
  }
  if (!live) {
    const v = cm.findPosV(head as never, a.forward ? n : -n, 'line', vim.lastHSPos) as P;
    if (a.forward ? v.line > line : v.line < line) { line = v.line; ch = v.ch; }
  }
  if (line < cm.firstLine() && head.line === cm.firstLine()) return this.moveToStartOfLine(cm, head, a, vim);
  if (line > cm.lastLine() && head.line === cm.lastLine()) return this.moveToEol(cm, head, a, vim);
  line = Math.max(cm.firstLine(), Math.min(cm.lastLine(), line));
  if (a.toFirstChar) { ch = /\S/.exec(cm.getLine(line))?.index ?? cm.getLine(line).length; vim.lastHPos = ch; }
  const pos = { line, ch };
  vim.lastHSPos = cm.charCoords(pos as never, 'div').left;
  return pos;
}
/** Called before a key reaches an editor: a test or a hot reload can replace Vim's register controller. */
export const keepBridge = bridge;

/** Whether the focused element is a code editor or field that is typing (INSERT, or any mode with Vim off). */
export function editorTyping(el: Element | null, vimOn: boolean): boolean {
  const ed = el?.closest?.('.cm-editor') as HTMLElement | null; if (!ed) return false;
  const v = EditorView.findFromDOM(ed); if (!v) return false;
  return !vimOn || modeOf(cmOf(v)) === 'INSERT';
}
