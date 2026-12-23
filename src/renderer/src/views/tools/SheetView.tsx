// A CSV or TSV file's Preview: a spreadsheet over the file's text (csv.ts), edited in place. An edit is the file
// view's unsaved text as it is typed (buffers.ts), so saving, the unsaved prompt, a change on disk and SSH work as for
// any file, and only the cells touched are rewritten. Rows and columns off screen are not drawn, so a long file scrolls
// like a short one.
//
// Keys (VIM-MODEL: CSV file Preview): the cursor is a cell. h j k l, w b, 0 $, gg G and counts move it, v / V select
// cells or rows, i a enter edit the cell, c replaces it, x clears it, dd yy p o O work on rows, u / ctrl-r undo.
// With Vim keys off it is any spreadsheet: arrows, shift to select, typing replaces, F2 edits, esc cancels.
import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { Mode } from '../../input/dispatcher';
import { Count, searchRe } from '../../input/readerkeys';
import { forPut, setReg, yank } from '../../input/register';
import { registerSel } from '../../input/selection';
import { modeChanged } from '../../input/surfaces';
import { openCmdline } from '../../shell/overlays';
import { S, topLayer } from '../../state/store';
import { menuKey, openContextMenu, pointAt, type Act } from '../../ui/contextmenu';
import { menuSep, type MenuItem } from '../../ui/Menu';
import { cx } from '../../ui/primitives';
import { hold, ResizeHandle } from '../../ui/resize';
import type { ReaderSearch, Searchable } from '../../ui/search';
import { apply, cell, cellAt, colName, deleteCols, deleteRows, delimOf, fromClip, hasHeader, insertCol, insertRows, isNum, parse, rowText, setCells, toClip, type Change, type Sheet } from './csv';
import { viewState } from './repo';
import { useSurface } from './surface';

const ROW = 28, HEAD = 26;          // px: a row, the column letters (.csv-v in tools.css)
const PAD = 21, MIN = 56, MAX = 320; // a cell's side padding and border; how narrow and wide a column starts

interface At { r: number; c: number }
/** `kind`: cells from the anchor to the cursor, whole rows (V) or whole columns (a click on their letter). */
interface Sel extends At { kind: 'cell' | 'row' | 'col' }
/** A cell being typed in. `base`: the sheet it is typed over; `before`: the text undo goes back to. */
interface Edit extends At { v: string; base: Sheet; before: string; cur: At; caret: 'all' | 'start' | 'end' }
interface Step { from: number; del: string; ins: string; a: At; b: At }
interface St {
  sheet: Sheet | null; cur: At; sel: Sel | null; edit: Edit | null; undo: Step[]; redo: Step[];
  /** Columns sized by hand. */ wide: Map<number, number>;
  top: number; left: number; op: string; g: number; count: Count; hit: { i: number; o: number } | null;
  /** The cursor moved: scroll to it once drawn. */ reveal: boolean;
}
const stateOf = (tabId: string, path: string) => viewState<St>(`${tabId}:sheet:${path}`, () => ({
  sheet: null, cur: { r: 0, c: 0 }, sel: null, edit: null, undo: [], redo: [], wide: new Map(), top: 0, left: 0, op: '', g: 0, count: new Count(), hit: null, reveal: false,
}));
const sheetOf = (st: St, text: string, path: string): Sheet => {
  if (st.sheet?.text !== text) st.sheet = parse(text, delimOf(text, path));
  return st.sheet!;
};
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

/** The cursor as a position in the file, and putting it on one: Source and a jump to a line keep the place. */
export function sheetPos(tabId: string, path: string, text: string): number {
  const st = stateOf(tabId, path), s = sheetOf(st, text, path), w = s.rows[clamp(st.cur.r, 0, s.rows.length - 1)];
  return w.from + (w.at[st.cur.c] ?? w.to - w.from);
}
export function sheetGo(tabId: string, path: string, text: string, pos: number) {
  const st = stateOf(tabId, path);
  st.cur = cellAt(sheetOf(st, text, path), pos); st.sel = null; st.reveal = true;
}

/** The last cells copied here: the register holds them as text, which can't tell one cell of two lines from two rows. */
let clip: { text: string; cells: string[][] } | null = null;
const cellsOf = (text: string) => (clip?.text === text ? clip.cells : fromClip(text));

export interface SheetProps {
  tabId: string; focused: boolean; path: string; text: string; onEdit: (text: string) => void;
  onSource: () => void; onSave: () => void; onFolder: () => void;
  /** Lines changed since the last commit (1-based), as the editor's gutter marks them. */
  marks: Map<number, string> | null;
  search: ReaderSearch; find: string; setReader: (r: Searchable) => void;
  /** Cells are selected (their text and where they are) or not: Add to Chat. */
  onSel: (text: string | null, rect?: () => DOMRect | null) => void;
}

export function SheetView({ tabId, focused, path, text, onEdit, onSource, onSave, onFolder, marks, search, find, setReader, onSel }: SheetProps) {
  const st = stateOf(tabId, path);
  const host = useRef<HTMLDivElement>(null);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const redraw = () => { bump(); modeChanged(); };
  const vim = S.settings.vim;

  // text from elsewhere (an agent's edit, Source, a revert): the steps kept here no longer fit it
  if (st.sheet && st.sheet.text !== text) {
    st.undo = []; st.redo = []; st.hit = null;
    const s = sheetOf(st, text, path);
    if (st.edit) { st.edit.base = s; st.edit.before = text; }
    st.cur = { r: clamp(st.cur.r, 0, s.rows.length - 1), c: clamp(st.cur.c, 0, s.cols - 1) };
  }
  const sheet = sheetOf(st, text, path);
  const sh = () => st.sheet!;
  const nRows = Math.max(sheet.rows.length, (st.edit?.r ?? 0) + 1), nCols = Math.max(sheet.cols, (st.edit?.c ?? 0) + 1);

  // ---------- what the columns hold, and how wide they are ----------
  const editing = !!st.edit;
  const looked = useRef<{ s: Sheet; auto: number[]; num: boolean[]; head: boolean } | null>(null);
  // read again when an edit is done, not while it is typed: the columns hold still under the caret
  if (!looked.current || (looked.current.s !== sheet && (!editing || looked.current.auto.length < sheet.cols))) {
    const head = hasHeader(sheet), n = Math.min(sheet.rows.length, Math.max(20, Math.min(200, Math.ceil(20000 / sheet.cols))));
    const num: boolean[] = [], cols: string[][] = [];
    for (let c = 0; c < sheet.cols; c++) {
      const vals: string[] = []; let nums = 0, full = 0;
      for (let r = 0; r < n; r++) {
        const v = cell(sheet, r, c); if (!v) continue;
        if (r || !head) { full++; if (isNum(v)) nums++; }
        vals.push(v);
      }
      cols.push(vals); num.push(full > 0 && nums >= full * 0.8);
    }
    const auto = widths(cols, head).map(w => clamp(w, MIN, MAX));
    looked.current = { s: sheet, auto, num, head };
  }
  const { auto, num, head } = looked.current;
  const gut = Math.max(40, String(nRows).length * 8 + 20);
  const wideKey = [...st.wide].join();
  /** Where each column starts, and after them all the width. */
  const xs = useMemo(() => {
    const x = [0]; for (let c = 0; c < nCols; c++) x.push(x[c] + (st.wide.get(c) ?? auto[c] ?? MIN * 2));
    return x;
  }, [auto, nCols, wideKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const frozen = head ? 1 : 0;   // a header row stays in view under the letters

  // ---------- what is on screen ----------
  const [view, setView] = useState({ top: st.top, left: st.left, w: 1200, h: 900 });
  const look = () => {
    const el = host.current; if (!el || !el.clientHeight) return;   // hidden: keep the place
    st.top = el.scrollTop; st.left = el.scrollLeft;
    setView(v => (v.top === st.top && v.left === st.left && v.w === el.clientWidth && v.h === el.clientHeight ? v : { top: st.top, left: st.left, w: el.clientWidth, h: el.clientHeight }));
  };
  useLayoutEffect(() => {
    const el = host.current!; el.scrollTop = st.top; el.scrollLeft = st.left; look();
    const ro = new ResizeObserver(look); ro.observe(el);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = host.current;
    if (!st.reveal || !el || !el.clientHeight) return;
    st.reveal = false;
    const { r, c } = st.edit ?? st.cur, over = HEAD + frozen * ROW;
    if (st.sel?.kind !== 'col' && r >= frozen) {
      const y = HEAD + r * ROW;
      if (y - over < el.scrollTop) el.scrollTop = y - over;
      else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight;
    }
    if (st.sel?.kind !== 'row') {
      const a = xs[c], b = xs[c + 1], w = el.clientWidth - gut;
      if (!c) el.scrollLeft = 0;   // also what undoes a scroll made while the pane was still opening
      else if (a < el.scrollLeft || b - a > w) el.scrollLeft = a;
      else if (b > el.scrollLeft + w) el.scrollLeft = b - w;
    }
    look();
  });
  const r0 = Math.max(frozen, Math.floor(view.top / ROW) - 8), r1 = Math.min(nRows - 1, Math.ceil((view.top + view.h) / ROW) + 8);
  let c0 = 0; while (c0 < nCols - 1 && xs[c0 + 1] < view.left) c0++;
  let c1 = c0; while (c1 < nCols - 1 && xs[c1 + 1] < view.left + view.w) c1++;

  // ---------- the selection ----------
  /** The cells an action works on: the selection, or the cursor's. */
  const range = () => {
    const a = st.sel ?? st.cur, b = st.cur, k = st.sel?.kind;
    return {
      r0: k === 'col' ? 0 : Math.min(a.r, b.r), r1: k === 'col' ? sh().rows.length - 1 : Math.max(a.r, b.r),
      c0: k === 'row' ? 0 : Math.min(a.c, b.c), c1: k === 'row' ? sh().cols - 1 : Math.max(a.c, b.c),
    };
  };
  const grid = (g = range()) => {
    const out: string[][] = [];
    for (let r = g.r0; r <= g.r1; r++) { const row: string[] = []; for (let c = g.c0; c <= g.c1; c++) row.push(cell(sh(), r, c)); out.push(row); }
    return out;
  };
  const selText = () => {
    const g = range(), s = sh();
    return st.sel?.kind === 'row' ? s.text.slice(s.rows[g.r0].from, s.rows[g.r1].to) : grid(g).map(r => rowText(r, s.delim)).join('\n');
  };
  const selRect = (): DOMRect | null => {
    const el = host.current; if (!el) return null;
    const b = el.getBoundingClientRect(), g = range(), top = HEAD + frozen * ROW;
    const y = g.r0 < frozen ? HEAD : Math.max(top, HEAD + g.r0 * ROW - el.scrollTop);
    return new DOMRect(b.left + clamp(gut + xs[g.c0] - el.scrollLeft, gut, el.clientWidth), b.top + (st.sel?.kind === 'col' ? 0 : y), 0, ROW);
  };
  const dragging = useRef(false);
  /** Tell the file view what is selected, once a key or the mouse is done with it. */
  const tellSel = () => onSel(st.sel ? selText() : null, selRect);
  const unselect = () => { if (!st.sel) return; st.sel = null; onSel(null); };

  /** Move the cursor. `extend`: the selection's far end moves (a new one starts from the cursor). */
  const go = (r: number, c: number, extend?: boolean | Sel['kind']) => {
    if (extend && !st.sel) st.sel = { ...st.cur, kind: typeof extend === 'string' ? extend : 'cell' };
    else if (extend === false) unselect();
    st.cur = { r: clamp(r, 0, sh().rows.length - 1), c: clamp(c, 0, sh().cols - 1) }; st.reveal = true; st.hit = null;
    if (st.sel && !dragging.current) tellSel();
    redraw();
    return true;
  };

  // ---------- edits ----------
  const write = (t: string) => { if (t === sh().text) return; st.sheet = parse(t, sh().delim); onEdit(t); };
  /** One undo step from `was` to the text now: the part that differs. */
  const keep = (was: string, a: At) => {
    const now = sh().text; if (was === now) return;
    let i = 0; while (i < was.length && i < now.length && was.charCodeAt(i) === now.charCodeAt(i)) i++;
    let j = 0; while (j < was.length - i && j < now.length - i && was.charCodeAt(was.length - 1 - j) === now.charCodeAt(now.length - 1 - j)) j++;
    st.undo.push({ from: i, del: was.slice(i, was.length - j), ins: now.slice(i, now.length - j), a, b: { ...st.cur } });
    if (st.undo.length > 200) st.undo.shift();
    st.redo = [];
  };
  /** A change done at once, leaving the cursor at `to`. */
  const change = (ch: Change[], to: At = st.cur) => {
    const was = sh().text, a = { ...st.cur };
    write(apply(was, ch)); unselect();
    st.cur = { r: clamp(to.r, 0, sh().rows.length - 1), c: clamp(to.c, 0, sh().cols - 1) }; st.reveal = true;
    keep(was, a); redraw();
    return true;
  };
  const step = (back: boolean) => {
    const s = (back ? st.undo : st.redo).pop(); if (!s) return true;
    (back ? st.redo : st.undo).push(s);
    const [out, inn] = back ? [s.ins, s.del] : [s.del, s.ins];
    unselect(); write(apply(sh().text, [{ from: s.from, to: s.from + out.length, insert: inn }]));
    st.cur = back ? s.a : s.b; st.cur = { r: clamp(st.cur.r, 0, sh().rows.length - 1), c: clamp(st.cur.c, 0, sh().cols - 1) }; st.reveal = true; redraw();
    return true;
  };

  /** Type in a cell. `v`: start from this instead of what it holds. A row past the last is written once something is typed. */
  const type = (r: number, c: number, caret: Edit['caret'], o: { v?: string; before?: string } = {}) => {
    const cur = { ...st.cur }; unselect();
    st.edit = { r, c, caret, v: o.v ?? cell(sh(), r, c), base: sh(), before: o.before ?? sh().text, cur };
    st.cur = { r, c }; st.reveal = true;
    if (o.v != null) typed(o.v);
    redraw();
    return true;
  };
  const typed = (v: string) => { const e = st.edit; if (!e) return; e.v = v; write(apply(e.base.text, setCells(e.base, [{ r: e.r, c: e.c, v }]))); };
  const done = () => {
    const e = st.edit; if (!e) return true;
    st.edit = null; keep(e.before, e.cur);
    st.cur = { r: clamp(st.cur.r, 0, sh().rows.length - 1), c: clamp(st.cur.c, 0, sh().cols - 1) }; st.reveal = true;
    redraw();
    return true;
  };
  const cancel = () => { const e = st.edit!; write(e.before); st.edit = null; return go(e.cur.r, e.cur.c); };
  /** enter and tab while typing: on to the next cell, still typing (Vim keys off: with it selected). */
  const next = (dr: number, dc: number) => {
    const e = st.edit!; let { r, c } = e;
    done();
    r += dr; c += dc;
    if (c >= sh().cols) { c = 0; r++; } else if (c < 0) { if (!r) return type(0, 0, 'all'); c = sh().cols - 1; r--; }
    return vim ? type(Math.min(r, sh().rows.length), c, 'all') : go(r, c);
  };

  const clear = () => { const g = range(), set: { r: number; c: number; v: string }[] = []; for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) set.push({ r, c, v: '' }); return setCells(sh(), set); };
  const copy = (line = false) => { const cells = grid(); clip = { text: toClip(cells), cells }; return { text: clip.text, line }; };
  const rowsAt = (a: number, n: number) => ({ r0: a, r1: Math.min(sh().rows.length - 1, a + n - 1), c0: 0, c1: sh().cols - 1 });
  const copyRows = (g: ReturnType<typeof range>) => { const cells = grid(g); clip = { text: toClip(cells), cells }; return { text: clip.text, line: true }; };
  const dropRows = (a: number, b: number) => change(deleteRows(sh(), a, b), { r: a, c: st.cur.c });
  /** Put cells over the ones from the cursor on; one cell fills a selection. */
  const paste = (cells: string[][]) => {
    const g = range(), one = cells.length === 1 && cells[0].length === 1 && !!st.sel, set: { r: number; c: number; v: string }[] = [];
    if (one) for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) set.push({ r, c, v: cells[0][0] });
    else cells.forEach((row, i) => row.forEach((v, j) => set.push({ r: g.r0 + i, c: g.c0 + j, v })));
    return change(setCells(sh(), set), { r: g.r0, c: g.c0 });
  };
  const put = (after: boolean) => {
    void forPut().then(r => {
      if (!r.text || st.edit) return;
      if (!r.line || st.sel) { paste(cellsOf(r.text)); return; }
      const at = st.cur.r + (after ? 1 : 0);
      change(insertRows(sh(), at, cellsOf(r.text)), { r: at, c: st.cur.c });
    });
    return true;
  };
  const addRow = (at: number, edit: boolean) => {
    const was = sh().text;
    change(insertRows(sh(), at, [Array<string>(sh().cols).fill('')]), { r: at, c: edit ? 0 : st.cur.c });
    if (edit) { st.undo.pop(); type(at, 0, 'all', { before: was }); }   // the row and what is typed in it are one step
    return true;
  };
  const moveWide = (at: number, n: number) => { st.wide = new Map([...st.wide].filter(([c]) => n > 0 || c < at || c >= at - n).map(([c, w]) => [c >= at ? c + n : c, w])); };
  const addCol = (at: number) => { moveWide(at, 1); return change(insertCol(sh(), at), { r: st.cur.r, c: at }); };
  const dropCols = (a: number, b: number) => { moveWide(a, a - b - 1); return change(deleteCols(sh(), a, b), { r: st.cur.r, c: a }); };

  // ---------- keys ----------
  /** ctrl-arrow: to the edge of the filled cells, or over empty ones to the next filled. */
  const edge = (dr: number, dc: number): At => {
    let { r, c } = st.cur; const s = sh(), ok = () => r + dr >= 0 && r + dr < s.rows.length && c + dc >= 0 && c + dc < s.cols;
    const nextFull = ok() && !!cell(s, r + dr, c + dc), run = !!cell(s, r, c) && nextFull;
    while (ok()) { if (run && !cell(s, r + dr, c + dc)) break; r += dr; c += dc; if (!run && cell(s, r, c)) break; }
    return { r, c };
  };
  /** Along the row and on to the next one, as w and b cross lines. */
  const along = (n: number): At => { const i = clamp(st.cur.r * sh().cols + st.cur.c + n, 0, sh().rows.length * sh().cols - 1); return { r: Math.floor(i / sh().cols), c: i % sh().cols }; };
  const page = () => Math.max(1, Math.floor(((host.current?.clientHeight ?? 400) - HEAD - frozen * ROW) / ROW));

  const editKey = (k: string): boolean => {
    switch (k) {
      case 'enter': return next(1, 0);
      case 'tab': return next(0, 1);
      case 'shift-tab': return next(0, -1);
      case 'esc': return vim ? done() : cancel();
      case 'alt-enter': { const el = host.current?.querySelector('textarea'); if (el) { el.setRangeText('\n', el.selectionStart, el.selectionEnd, 'end'); typed(el.value); } return true; }
      case 'ctrl-s': case 'cmd-s': done(); onSave(); return true;
    }
    return false;   // typed (shift-enter: a line break in the cell)
  };
  /** Moves shared by both keyboards. `ext`: a selection follows. */
  const moveKey = (k: string, n: number, ext: boolean): boolean => {
    const { r, c } = st.cur, e = ext || (st.sel && vim ? undefined : false);
    switch (k) {
      case 'left': return go(r, c - n, e);
      case 'right': return go(r, c + n, e);
      case 'up': return go(r - n, c, e);
      case 'down': return go(r + n, c, e);
      case 'home': return go(r, 0, e);
      case 'end': return go(r, sh().cols - 1, e);
      case 'pageup': return go(r - page() * n, c, e);
      case 'pagedown': return go(r + page() * n, c, e);
    }
    const jump = /^(?:ctrl|cmd)-(left|right|up|down|home|end)$/.exec(k)?.[1];
    if (!jump) return false;
    const to = jump === 'home' ? { r: 0, c: 0 } : jump === 'end' ? { r: sh().rows.length - 1, c: sh().cols - 1 }
      : edge(jump === 'up' ? -1 : jump === 'down' ? 1 : 0, jump === 'left' ? -1 : jump === 'right' ? 1 : 0);
    return go(to.r, to.c, e);
  };
  const key = (k: string): boolean => {
    if (st.edit) return editKey(k);
    if (k === 'ctrl-s' || k === 'cmd-s') { onSave(); return true; }
    if (menuKey(k)) { const g = selRect(); if (g) openMenuAt(new DOMRect(g.left, g.bottom, 0, 0)); return true; }
    if (/^(ctrl|cmd)-[cvx]$/.test(k)) return false;   // the page's own copy, cut and paste events, below
    if (k === 'cmd-a' || (!vim && k === 'ctrl-a')) { st.sel = { r: 0, c: 0, kind: 'row' }; return go(sh().rows.length - 1, st.cur.c); }
    if (k === 'cmd-z' || (!vim && k === 'ctrl-z')) return step(true);
    if (k === 'cmd-shift-z' || k === 'ctrl-shift-z' || (!vim && k === 'ctrl-y')) return step(false);
    if (k === 'f2') return type(st.cur.r, st.cur.c, 'end');
    if (k === 'delete' || k === 'backspace') return change(clear(), { r: range().r0, c: range().c0 });
    if (k === 'tab' || k === 'shift-tab') { const a = along(k === 'tab' ? 1 : -1); return go(a.r, a.c, false); }
    const shifted = k.replace('shift-', '');
    if (shifted !== k && moveKey(shifted, 1, true)) return true;
    return vim ? vimKey(k) : plainKey(k);
  };
  const plainKey = (k: string): boolean => {
    if (moveKey(k, 1, false)) return true;
    if (k === 'enter') return type(st.cur.r, st.cur.c, 'end');
    if (k === 'esc') { if (st.sel) { unselect(); redraw(); return true; } return search.clear(); }
    if (k.length === 1 || k === 'space') return type(st.cur.r, st.cur.c, 'end', { v: k === 'space' ? ' ' : k });
    return false;
  };
  const vimKey = (k: string): boolean => {
    const { r, c } = st.cur, G = Date.now() - st.g < 1200, op = st.op; st.g = 0; st.op = '';
    if (st.count.feed(k)) { st.op = op; return true; }
    const counted = st.count.explicit, n = st.count.take(), v = !!st.sel;
    const rows = () => { const g = range(); return st.sel ? { a: g.r0, b: g.r1 } : { a: r, b: Math.min(sh().rows.length - 1, r + n - 1) }; };
    if (op) {   // d y c, then the row (dd) or the cell (dl, yw)
      if (k === op && op !== 'c') {
        const { a, b } = rows(), g = copyRows(rowsAt(a, b - a + 1));
        if (op === 'y') yank(g.text, true); else { setReg(g); return dropRows(a, b); }
        return true;
      }
      if (k === op || 'lwe'.includes(k)) {
        if (op === 'y') { const g = copy(); yank(g.text); return true; }
        setReg(copy());
        return op === 'd' ? change(clear()) : type(r, c, 'end', { v: '' });
      }
      return true;
    }
    if (moveKey(k, n, false)) return true;
    switch (k) {
      case 'h': return go(r, c - n);
      case 'l': return go(r, c + n);
      case 'j': return go(r + n, c);
      case 'k': return go(r - n, c);
      case 'w': case 'e': { const a = along(n); return go(a.r, a.c); }
      case 'b': { const a = along(-n); return go(a.r, a.c); }
      case '0': case '^': return go(r, 0);
      case '$': return go(r, sh().cols - 1);
      case '}': { const a = edge(1, 0); return go(a.r, a.c); }
      case '{': { const a = edge(-1, 0); return go(a.r, a.c); }
      case 'G': return go(counted ? n - 1 : sh().rows.length - 1, c);
      case 'g': if (G) return go(counted ? n - 1 : 0, c); st.g = Date.now(); return false;   // g t, g v stay sequences
      case 'p': if (G) { onSource(); return true; } return put(true);
      case 'P': return put(false);
      case 'ctrl-d': return go(r + Math.ceil(page() / 2) * n, c);
      case 'ctrl-u': return go(r - Math.ceil(page() / 2) * n, c);
      case 'ctrl-f': return go(r + page() * n, c);
      case 'ctrl-b': return go(r - page() * n, c);
      case 'v': case 'V': {
        const kind = k === 'v' ? 'cell' : 'row';
        if (st.sel?.kind === kind) { unselect(); redraw(); return true; }
        st.sel = { ...(st.sel ?? st.cur), kind };
        return go(r, c);
      }
      case 'o': case 'O':
        if (st.sel) { const a = st.sel; st.sel = { ...st.cur, kind: a.kind }; return go(a.r, a.c); }
        return addRow(k === 'o' ? r + 1 : r, true);
      case 'esc': if (st.sel) { unselect(); redraw(); return true; } return search.clear();
      case 'i': case 'I': return type(r, c, 'start');
      case 'a': case 'A': case 'enter': return type(r, c, 'end');
      case 'y': if (v) { const g = range(), t = copy(st.sel!.kind === 'row'); yank(t.text, t.line); return go(g.r0, g.c0, false); } st.op = 'y'; if (counted) for (const x of String(n)) st.count.feed(x); return true;
      case 'd': case 'x': case 'X': {
        if (k === 'd' && !v) { st.op = 'd'; if (counted) for (const x of String(n)) st.count.feed(x); return true; }
        const g = range(), line = st.sel?.kind === 'row';
        setReg(copy(line));
        return line ? dropRows(g.r0, g.r1) : change(clear(), { r: g.r0, c: g.c0 });
      }
      case 's': case 'c': case 'C': {
        if (k === 'c' && !v) { st.op = 'c'; return true; }
        const g = range(), was = sh().text;
        setReg(copy());
        if (v) { change(clear(), { r: g.r0, c: g.c0 }); if (sh().text !== was) st.undo.pop(); }
        return type(g.r0, g.c0, 'end', { v: '', before: was });
      }
      case 'u': for (let i = 0; i < n; i++) step(true); return true;
      case 'ctrl-r': for (let i = 0; i < n; i++) step(false); return true;
      case ':': openCmdline(); return true;
      case '-': onFolder(); return true;
      case '/': case '?': case 'n': case 'N': if (!search.key(k, n)) search.next(k === 'n' ? 1 : -1, n); return true;
    }
    return false;
  };
  const mode = (): Mode => (st.edit ? 'INSERT' : !vim || !st.sel ? 'NORMAL' : st.sel.kind === 'row' ? 'V-LINE' : 'VISUAL');
  const { own } = useSurface(tabId, focused, {
    kind: 'field', mode, key,
    // the file view's own surface (while the file loaded) hands over once this is on screen
    fieldOwns: () => false,
    imap: first => {
      const el = host.current?.querySelector('textarea'); if (!el || !st.edit) return;
      const at = el.selectionStart;
      if (el.value[at - 1] === first) typed(el.value.slice(0, at - 1) + el.value.slice(at));
      done();
    },
  });
  // the page's focus, for copy and paste: back here from a popup or a cell that was typed in, never from a field or button
  useEffect(() => { const a = document.activeElement; if (focused && !st.edit && (!a || a === document.body) && !topLayer() && !S.sideFocus) host.current?.focus({ preventScroll: true }); });
  useEffect(() => { if (focused && !st.edit && !topLayer() && !S.sideFocus) host.current?.focus({ preventScroll: true }); }, [focused]); // eslint-disable-line react-hooks/exhaustive-deps
  const selRef = useRef({ get: () => null as ReturnType<Parameters<typeof registerSel>[1]['get']>, done: () => {} });
  selRef.current = {
    get: () => (st.sel ? { text: selText(), src: `file:${path}`, rect: selRect() } : null),
    done: () => { unselect(); redraw(); },
  };
  useEffect(() => registerSel(tabId, { get: () => selRef.current.get(), done: () => selRef.current.done() }), [tabId]);
  // unmounting mid-edit (another tab): what was typed is in the text already, and is one undo step
  const doneRef = useRef(done); doneRef.current = done;
  useEffect(() => () => { doneRef.current(); st.sel = null; }, [st]);

  const reader: Searchable = {
    items: () => sh().rows.map(w => sh().text.slice(w.from, w.to)),
    at: () => { const w = sh().rows[st.cur.r]; return st.hit ?? { i: st.cur.r, o: w.at[st.cur.c] ?? w.to - w.from }; },
    go: h => { const a = cellAt(sh(), sh().rows[h.i].from + h.o); go(a.r, a.c); st.hit = { i: h.i, o: h.o }; },
    paint: () => {},   // the file view's (it keeps the query and passes `find`)
    anchor: () => host.current?.getBoundingClientRect() ?? null,
    num: h => h.i + 1,
  };
  setReader(reader);

  // ---------- the clipboard ----------
  const onClip = (e: React.ClipboardEvent, what: 'copy' | 'cut' | 'paste') => {
    if (st.edit) return;
    e.preventDefault();
    if (what === 'paste') { const t = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'); if (t) paste(cellsOf(t.replace(/\n$/, ''))); return; }
    const t = copy(st.sel?.kind === 'row'); setReg(t); e.clipboardData.setData('text/plain', t.text + (t.line ? '\n' : ''));
    if (what === 'cut') change(clear(), { r: range().r0, c: range().c0 });
  };

  // ---------- the mouse ----------
  const over = (x: number, y: number, drag = false): At & { on: 'cell' | 'row' | 'col' } => {
    const el = host.current!, b = el.getBoundingClientRect(), px = x - b.left - gut, py = y - b.top - HEAD;
    const cx0 = px + el.scrollLeft; let c = 0; while (c < sh().cols - 1 && xs[c + 1] <= cx0) c++;
    // over the header row (or above it, dragging up): that row, or once scrolled the one just out of sight
    const r = frozen && py < ROW && (!drag || !el.scrollTop) ? 0 : drag && py < frozen * ROW ? Math.floor(el.scrollTop / ROW) + frozen - 1 : Math.floor((py + el.scrollTop) / ROW);
    return { r: clamp(r, 0, sh().rows.length - 1), c, on: py < 0 ? 'col' : px < 0 ? 'row' : 'cell' };
  };
  const down = (e: React.MouseEvent) => {
    const t = e.target as Element;
    if (e.button !== 0 || t.closest('textarea, .rsz')) return;
    e.preventDefault();   // no text selection, and no focus but ours
    // the scrollbars are the host's own box
    const el = host.current!, b = el.getBoundingClientRect(); if (e.clientX > b.left + el.clientWidth || e.clientY > b.top + el.clientHeight) return;
    done(); own(); el.focus({ preventScroll: true });
    const a = over(e.clientX, e.clientY);
    dragging.current = true;
    if (e.shiftKey) go(a.r, a.c, a.on);
    else {
      unselect(); st.cur = { r: a.on === 'col' ? 0 : a.r, c: a.on === 'row' ? 0 : a.c };
      if (a.on !== 'cell') st.sel = { ...st.cur, kind: a.on };
      go(st.cur.r, st.cur.c);
    }
    const kind = st.sel?.kind ?? 'cell';
    const move = (m: MouseEvent) => {
      const to = over(m.clientX, m.clientY, true);
      if (to.r === st.cur.r && to.c === st.cur.c) return;
      go(kind === 'col' ? st.cur.r : to.r, kind === 'row' ? st.cur.c : to.c, kind);
    };
    const up = () => { removeEventListener('mousemove', move, true); removeEventListener('mouseup', up, true); dragging.current = false; if (st.sel) tellSel(); };
    addEventListener('mousemove', move, true); addEventListener('mouseup', up, true);
  };
  const dbl = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('textarea, .rsz')) return;
    const a = over(e.clientX, e.clientY); if (a.on === 'cell') type(a.r, a.c, 'end');
  };
  const openMenuAt = (at: DOMRect) => {
    const g = range(), nr = g.r1 - g.r0 + 1, nc = g.c1 - g.c0 + 1;
    const items: MenuItem<Act>[] = [
      { label: 'Cut', kbd: 'X', data: () => { const t = copy(); yank(t.text); change(clear(), { r: g.r0, c: g.c0 }); } },
      { label: 'Copy', kbd: 'C', data: () => { const t = copy(st.sel?.kind === 'row'); yank(t.text, t.line); } },
      { label: 'Paste', kbd: 'V', data: () => void navigator.clipboard.readText().then(t => { if (t) paste(cellsOf(t.replace(/\r\n?/g, '\n').replace(/\n$/, ''))); }, () => {}) },
      menuSep<Act>(),
      { label: 'Insert row above', data: () => { addRow(g.r0, false); } },
      { label: 'Insert row below', data: () => { addRow(g.r1 + 1, false); } },
      { label: nr > 1 ? `Delete ${nr} rows` : 'Delete row', data: () => { dropRows(g.r0, g.r1); } },
      menuSep<Act>(),
      { label: 'Insert column left', data: () => { addCol(g.c0); } },
      { label: 'Insert column right', data: () => { addCol(g.c1 + 1); } },
      { label: nc > 1 ? `Delete ${nc} columns` : 'Delete column', dis: nc >= sh().cols, data: () => { dropCols(g.c0, g.c1); } },
    ];
    openContextMenu(at, items);
  };
  const onMenu = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('textarea')) return;
    e.preventDefault(); e.stopPropagation();
    done(); own();
    const a = over(e.clientX, e.clientY), g = range();
    if (!(st.sel && a.r >= g.r0 && a.r <= g.r1 && a.c >= g.c0 && a.c <= g.c1)) {
      unselect(); st.cur = { r: a.on === 'col' ? 0 : a.r, c: a.on === 'row' ? 0 : a.c };
      if (a.on !== 'cell') st.sel = { ...st.cur, kind: a.on };
      redraw();
    }
    openMenuAt(pointAt(e));
  };
  const size = (c: number) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const h = e.currentTarget, x0 = e.clientX, w0 = xs[c + 1] - xs[c], id = e.pointerId;
    h.onpointermove = m => { if (m.pointerId === id) { st.wide.set(c, Math.max(32, Math.round(w0 + m.clientX - x0))); bump(); } };
    hold(h, id, () => { h.onpointermove = null; });
  };
  /** A double click on a column's edge: as wide as its longest cell. */
  const fit = (c: number) => {
    const s = sh(), vals = s.rows.map((_, r) => cell(s, r, c)), long = vals.reduce((a, b) => (b.length > a.length ? b : a), '');
    st.wide.set(c, clamp(widths([[...vals.slice(0, 500), long]], head)[0], MIN, 900)); bump();
  };

  // ---------- render ----------
  const g = range(), sel = st.sel;
  const re = useMemo(() => searchRe(find), [find]);
  const markOf = (r: number) => {
    if (!marks || !sheet.rows[r]) return '';
    const a = sheet.rows[r].line, b = sheet.rows[r + 1]?.line ?? a + 1;
    for (let l = a; l < b; l++) { const m = marks.get(l + 1); if (m) return m; }
    return '';
  };
  const row = (r: number) => {
    const inSel = !!sel && r >= g.r0 && r <= g.r1, here = st.cur.r === r, e = st.edit?.r === r ? st.edit : null;
    return <RowView key={r} r={r} sheet={sheet} xs={xs} num={num} c0={e ? Math.min(c0, e.c) : c0} c1={e ? Math.max(c1, e.c) : c1} gut={gut} head={r < frozen} mark={markOf(r)} re={re}
      cur={here ? st.cur.c : -1} s0={inSel ? g.c0 : -1} s1={inSel ? g.c1 : -1}
      edit={e && <CellEdit key={`${e.r}:${e.c}`} v={e.v} caret={e.caret} label={`${colName(e.c)}${e.r + 1}`} onType={typed} onLeave={() => { if (st.edit === e) done(); }} />} />;
  };
  const rows: ReactNode[] = [];
  for (let r = r0; r <= r1; r++) rows.push(row(r));
  if (st.edit && st.edit.r >= frozen && (st.edit.r < r0 || st.edit.r > r1)) rows.push(row(st.edit.r));
  const heads: ReactNode[] = [];
  for (let c = c0; c <= c1; c++) {
    heads.push(<div key={c} className={cx('sh-col', c === st.cur.c && 'on', sel && sel.kind !== 'row' && c >= g.c0 && c <= g.c1 && 'in')} role="columnheader" style={{ left: gut + xs[c], width: xs[c + 1] - xs[c] }}>
      {colName(c)}<ResizeHandle axis="x" label={`Resize column ${colName(c)}`} onPointerDown={size(c)} onDoubleClick={() => fit(c)} />
    </div>);
  }
  return (
    <div className={cx('csv-v', focused && 'focus')} ref={host} tabIndex={-1} role="grid" aria-label={path} aria-rowcount={nRows} aria-colcount={nCols} data-src={`file:${path}`}
      onScroll={look} onMouseDown={down} onDoubleClick={dbl} onContextMenu={onMenu}
      onCopy={e => onClip(e, 'copy')} onCut={e => onClip(e, 'cut')} onPaste={e => onClip(e, 'paste')}>
      <div className="sh-all" style={{ width: gut + xs[nCols], height: HEAD + nRows * ROW }}>
        <div className="sh-head" role="row"><div className="sh-n" style={{ width: gut }} />{heads}</div>
        {!!frozen && row(0)}
        {rows}
      </div>
    </div>
  );
}

/** One row. Drawn again only when something in it changes, so holding j redraws two. */
const RowView = memo(function RowView({ r, sheet, xs, num, c0, c1, gut, head, mark, re, cur, s0, s1, edit }: {
  r: number; sheet: Sheet; xs: number[]; num: boolean[]; c0: number; c1: number; gut: number; head: boolean; mark: string; re: RegExp | null;
  cur: number; s0: number; s1: number; edit: ReactNode;
}) {
  const cells: ReactNode[] = [];
  for (let c = c0; c <= c1; c++) {
    const v = cell(sheet, r, c), on = c === cur;
    cells.push(<div key={c} role="gridcell" aria-colindex={c + 1} aria-selected={on || (c >= s0 && c <= s1)} className={cx('sh-c', num[c] && 'num', c >= s0 && c <= s1 && 'in', on && 'cur', on && !!edit && 'typing')}
      style={{ left: gut + xs[c], width: xs[c + 1] - xs[c] }}><span>{painted(v.length > 500 ? v.slice(0, 500) : v, re)}</span>{on && edit}</div>);
  }
  return <div role="row" aria-rowindex={r + 1} className={cx('sh-r', head && 'head', !!edit && 'typing')} style={head ? undefined : { top: HEAD + r * ROW }}>
    <div className={cx('sh-n', mark, cur >= 0 && 'on', s0 >= 0 && 'in')} role="rowheader" style={{ width: gut }}>{r + 1}</div>{cells}
  </div>;
});

/** A cell's text on its one line: a line break in it is a mark, and search hits are lit. */
function painted(v: string, re: RegExp | null): ReactNode {
  const out: ReactNode[] = [];
  v.split('\n').forEach((line, i) => {
    if (i) out.push(<i key={`b${i}`} className="br">↵</i>);
    if (!re) { out.push(line); return; }
    let at = 0;
    for (const m of line.matchAll(re)) { out.push(line.slice(at, m.index), <span key={`${i}:${m.index}`} className="hit">{m[0]}</span>); at = m.index + m[0].length; }
    out.push(line.slice(at));
  });
  return out;
}

/** The field over a cell: as wide as the cell, growing with what is typed. */
function CellEdit({ v, caret, label, onType, onLeave }: { v: string; caret: Edit['caret']; label: string; onType: (v: string) => void; onLeave: () => void }) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const first = useRef(v).current;
  useLayoutEffect(() => {
    const el = ta.current!; el.focus({ preventScroll: true });
    if (caret === 'all') el.select(); else { const p = caret === 'start' ? 0 : el.value.length; el.setSelectionRange(p, p); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <textarea ref={ta} rows={1} data-input spellCheck={false} aria-label={label} defaultValue={first} onInput={e => onType(e.currentTarget.value)}
    // the window losing focus keeps the field; anything else taking it ends the edit
    onBlur={e => { if (document.activeElement !== e.currentTarget) onLeave(); }} />;
}

/** How wide each column's cells need it to be: all of them laid out once, out of sight, in the grid's own type. */
function widths(cols: string[][], head: boolean): number[] {
  const probe = document.createElement('div'); probe.className = 'csv-v csv-probe'; probe.setAttribute('aria-hidden', 'true');
  for (const vals of cols) {
    const d = document.createElement('div'), lines = vals.map(v => v.slice(0, 200).replace(/\n/g, ' ↵ '));
    if (head && lines.length) { const b = document.createElement('b'); b.textContent = lines.shift()! + '\n'; d.append(b); }
    d.append(lines.join('\n')); probe.append(d);
  }
  document.body.append(probe);
  const out = [...probe.children].map(d => Math.ceil(d.getBoundingClientRect().width) + PAD);
  probe.remove();
  return out;
}
