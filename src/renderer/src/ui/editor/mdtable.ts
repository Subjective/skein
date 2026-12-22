// A Markdown table in the live Preview, edited as a table (Josh, 2026-12-07; Obsidian's way): it stays drawn while
// the cursor is in it, and its cells are the file's own text. Only the look changes: the pipes, the padding around a
// cell's text and the |---| row are hidden, each row is a line laid out as a row of cells, and a column is as wide as
// its widest cell (measured, as a <style> per editor). So every Vim key still works on a cell's text (w, ciw, x, dd),
// and the file is never reformatted. What is the table's own:
// - the cursor never rests on hidden text: a move that lands there goes on into the next cell, or back to the last
//   one (h l w b e 0 $ cross the pipes as if they were not there)
// - j / k go to the same column in the next row (ui/editor/vim.ts asks tableLine), into a table at its first cell
// - in INSERT, tab / shift-tab go to the next / previous cell and enter to the row below; past the last row, either
//   adds one. In NORMAL, o / O add a row below / above
// - the editor's menu (shift-f10, right-click) inserts and deletes rows and columns
// The raw Markdown is the Source view's.
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, StateField, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { S } from '../../state/store';
import { cmOf, feed, modeOf } from './vim';

/** A row's cell: `start`..`end` lie between its pipes (or the line's ends), `from`..`to` its text, trimmed. An empty
 *  cell's text is the one place the cursor stands in it. */
export interface Cell { start: number; end: number; from: number; to: number }
export interface Row { line: number; from: number; to: number; cells: Cell[]; delim: boolean; lead: boolean; trail: boolean }
export interface Tbl { from: number; to: number; rows: Row[]; n: number; align: string[] }

/** The cells of one row of text starting at `at`: pipes split it, `\|` does not. */
export function rowCells(text: string, at: number): { cells: Cell[]; lead: boolean; trail: boolean } {
  const cells: Cell[] = [];
  let i = 0;
  const end = text.replace(/\s+$/, '').length;
  while (i < end && /\s/.test(text[i])) i++;
  const lead = text[i] === '|';
  if (lead) i++;
  let start = i, trail = false;
  const push = (j: number) => {
    const raw = text.slice(start, j), a = raw.length - raw.trimStart().length, t = raw.trim();
    // an empty cell's place: after one space of padding, as typing there reads "| x |"
    const from = t ? start + a : Math.min(j, start + (text[start] === ' ' ? 1 : 0));
    cells.push({ start: at + start, end: at + j, from: at + from, to: at + (t ? from + t.length : from) });
  };
  for (; i < end; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '|') { push(i); start = i + 1; if (i === end - 1) trail = true; }
  }
  if (start < end) push(end);
  else if (!trail && !cells.length) push(end);
  return { cells, lead, trail };
}

/** The table a position is in, read from the syntax tree, or null. */
export function tableAt(st: EditorState, pos: number): Tbl | null {
  for (let x: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(st).resolveInner(pos, 1); x; x = x.parent)
    if (x.name === 'Table') return readTable(st, x.from, x.to);
  // at a line's very start the tree may point at the line before: try the line's end
  const ln = st.doc.lineAt(pos);
  if (pos === ln.from && ln.to > ln.from) for (let x: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(st).resolveInner(ln.to, -1); x; x = x.parent)
    if (x.name === 'Table') return readTable(st, x.from, x.to);
  return null;
}

export function readTable(st: EditorState, from: number, to: number): Tbl {
  const doc = st.doc, a = doc.lineAt(from).number;
  let b = doc.lineAt(to).number;
  if (doc.lineAt(to).from === to && to > from) b--;
  const rows: Row[] = [];
  for (let l = a; l <= b; l++) {
    const ln = doc.line(l), r = rowCells(ln.text, ln.from);
    rows.push({ line: l, from: ln.from, to: ln.to, cells: r.cells, lead: r.lead, trail: r.trail, delim: l === a + 1 });
  }
  const align = (rows[1]?.cells ?? []).map(c => { const t = st.sliceDoc(c.from, c.to); return /^:-+:$/.test(t) ? 'center' : /-:$/.test(t) ? 'right' : ''; });
  return { from: doc.line(a).from, to: doc.line(b).to, rows, n: rows[0]?.cells.length ?? 0, align };
}

/** The row and column of a position in a table (the delimiter row has none). */
export function cellOf(t: Tbl, pos: number): { r: number; c: number } | null {
  const r = t.rows.findIndex(x => pos >= x.from && pos <= x.to);
  if (r < 0 || t.rows[r].delim) return null;
  const cs = t.rows[r].cells;
  let c = cs.findIndex(x => pos >= x.start && pos <= x.end);
  if (c < 0) c = pos < (cs[0]?.start ?? 0) ? 0 : cs.length - 1;
  return { r, c: Math.max(0, c) };
}

/** Where the cursor goes in a row's column `c` (its last cell if the row is short), `off` characters into its text. */
function into(row: Row, c: number, off = 0, typing = true) {
  const x = row.cells[Math.min(c, row.cells.length - 1)];
  if (!x) return row.from;
  return Math.min(x.from + off, typing ? x.to : Math.max(x.from, x.to - 1));
}

// ---------- drawing ----------

class Empty extends WidgetType {
  constructor(readonly c: number, readonly cls: string, readonly align: string) { super(); }
  eq(o: Empty) { return o.c === this.c && o.cls === this.cls && o.align === this.align; }
  toDOM() {
    const s = document.createElement('span');
    s.className = this.cls; s.dataset.c = String(this.c);
    if (this.align) s.style.textAlign = this.align;
    return s;
  }
  ignoreEvent() { return false; }
}

const hide = Decoration.replace({});

/** Every table in the file, drawn as one. `k` numbers the tables, for their column widths. */
function draw(st: EditorState, out: Range<Decoration>[]) {
  const heads = st.selection.ranges.map(r => r.head);
  let k = 0;
  syntaxTree(st).iterate({
    enter: n => {
      if (n.name === 'Table') { drawTable(st, readTable(st, n.from, n.to), k++, heads, out); return false; }
      if (!/^(Document|Blockquote|BulletList|OrderedList|ListItem)$/.test(n.name)) return false;
    },
  });
}

function drawTable(st: EditorState, t: Tbl, k: number, heads: number[], out: Range<Decoration>[]) {
  const last = t.rows.length - 1;
  t.rows.forEach((row, i) => {
    if (row.delim) {
      out.push(Decoration.line({ class: 'md-tdelim' }).range(row.from));
      if (row.to > row.from) out.push(hide.range(row.from, row.to));
      return;
    }
    const cls = 'md-tr' + (i === 0 ? ' md-thead' : '') + (i === last ? ' md-tlast' : '') + (i === 0 && last <= 1 ? ' md-tlast' : '');
    out.push(Decoration.line({ class: cls, attributes: { 'data-tbl': String(k) } }).range(row.from));
    let at = row.from;
    const gap = (to: number) => { if (to > at) out.push(hide.range(at, to)); };
    for (let c = 0; c < Math.max(t.n, row.cells.length); c++) {
      const x = row.cells[c], cc = 'md-td' + (c === 0 ? ' md-c0' : '') + (c === Math.max(t.n, row.cells.length) - 1 ? ' md-cl' : '');
      const align = t.align[c] ?? '';
      if (!x) { out.push(Decoration.widget({ widget: new Empty(c, cc, align), side: 1 }).range(row.to)); continue; }
      // a space typed after a cell's text belongs to it until the cursor leaves: the cursor stays in the cell
      const to = Math.max(x.to, ...heads.filter(h => h > x.to && h <= x.end && st.sliceDoc(x.to, h).trim() === ''));
      if (to > x.from) {
        gap(x.from);
        out.push(Decoration.mark({ class: cc, attributes: { 'data-c': String(c), ...(align ? { style: `text-align:${align}` } : {}) } }).range(x.from, to));
        at = to;
      } else if (x.end > x.start) {
        // an empty cell: its padding is the cell, so typing there is typing in it
        gap(x.start);
        out.push(Decoration.mark({ class: cc, attributes: { 'data-c': String(c) } }).range(x.start, x.end));
        at = x.end;
      } else {
        gap(x.start);
        out.push(Decoration.widget({ widget: new Empty(c, cc, align), side: 1 }).range(x.start));
      }
    }
    gap(row.to);
  });
}

/** The tables, as decorations: outer ones, so a cell's mark wraps its bold, code and hidden marks instead of being
 *  split by them (a row is a flex line of cells). */
const tableField = StateField.define<DecorationSet>({
  create: st => { const out: Range<Decoration>[] = []; draw(st, out); return Decoration.set(out, true); },
  update(v, tr) {
    if (!tr.docChanged && !tr.selection && syntaxTree(tr.startState) === syntaxTree(tr.state)) return v;
    const out: Range<Decoration>[] = []; draw(tr.state, out); return Decoration.set(out, true);
  },
  provide: f => EditorView.outerDecorations.from(f),
});

/** The narrowest a cell `w` px wide on one line may get, as a chat reply's cells: a label or a value keeps its line,
 *  a longer cell about two lines, a sentence a few words. */
const LABEL = 190, MID = 176, PROSE = 244;
export const floorOf = (w: number, head: boolean) => head || w <= LABEL ? w : Math.min(PROSE, Math.max(MID, Math.ceil(w / 2) + 30));

/** Column widths: each column as wide as its widest cell on screen, and the floor it may shrink to (its header's one
 *  line at least), per table, as a <style> in the editor. */
const widths = ViewPlugin.fromClass(class {
  style = document.createElement('style');
  css = '';
  id = String(Math.random()).slice(2, 10);
  /** One-line widths by a cell's drawing, so a move measures only the cells it redraws. */
  known = new Map<string, number>();
  constructor(readonly view: EditorView) {
    view.dom.dataset.mdt = this.id;
    view.dom.appendChild(this.style);
    this.measure();
  }
  update(u: ViewUpdate) {
    if (u.geometryChanged && !u.docChanged) this.known.clear();   // the font or the zoom may have changed
    if (u.docChanged || u.viewportChanged || u.geometryChanged || u.selectionSet) this.measure();
  }
  measure() {
    this.view.requestMeasure({
      key: this,
      read: v => {
        const cells = [...v.contentDOM.querySelectorAll<HTMLElement>('.md-tr > .md-td')].map(td => {
          const row = td.parentElement as HTMLElement, head = row.classList.contains('md-thead');
          return { td, head, col: `${row.dataset.tbl}:${td.dataset.c}`, key: `${head ? 'h' : ''}${td.className}|${td.innerHTML}` };
        });
        const fresh = cells.filter(c => !this.known.has(c.key));
        if (fresh.length) {
          // on one line each: a wrapped cell's own width is only its longest line's
          v.dom.classList.add('md-probe');
          for (const c of fresh) this.known.set(c.key, Math.ceil(c.td.getBoundingClientRect().width));
          v.dom.classList.remove('md-probe');
        }
        const cols = new Map<string, { w: number; min: number }>();
        for (const c of cells) {
          const w = this.known.get(c.key)!, was = cols.get(c.col) ?? { w: 0, min: 0 };
          cols.set(c.col, { w: Math.max(was.w, w), min: Math.max(was.min, floorOf(w, c.head)) });
        }
        return [...cols].map(([key, { w, min }]) => { const [k, c] = key.split(':'); return `.cm-editor[data-mdt="${this.id}"] .md-tr[data-tbl="${k}"] > .md-td[data-c="${c}"]{width:${w}px;min-width:min(${min}px,28em)}`; }).join('\n');
      },
      write: css => { if (css !== this.css) { this.css = css; this.style.textContent = css; this.view.requestMeasure(); } },
    });
  }
  destroy() { this.style.remove(); }
});

// ---------- the cursor ----------

/** Whether the editor is typing (INSERT, or Vim keys off). */
const typingIn = (v: EditorView | null) => !v || !S.settings.vim || modeOf(cmOf(v)) === 'INSERT';

/** A cursor (not a selection) on hidden table text goes on to a cell: forward into the next, back into the one before. */
function snap(views: { v: EditorView | null }) {
  return EditorState.transactionFilter.of(tr => {
    const sel = tr.newSelection;
    if (!tr.selection || sel.ranges.length !== 1 || !sel.main.empty) return tr;
    // a click types where it lands (VIM-MODEL rule 10): a cell's end is a place for it
    const typing = typingIn(views.v) || tr.isUserEvent('select.pointer');
    if (typing && tr.docChanged) return tr;
    const st = tr.state, head = sel.main.head, t = tableAt(st, head);
    if (!t) return tr;
    const row = t.rows.find(r => head >= r.from && head <= r.to)!;
    const was = tr.startState.selection.main.head, fwd = head > was;
    const to = settle(st, t, row, head, typing, fwd, was);
    return to == null || to === head ? tr : [tr, { selection: EditorSelection.cursor(to), sequential: true }];
  });
}

/** Where a cursor at `head` in `row` rests: itself, if it is on a cell's text. */
function settle(st: EditorState, t: Tbl, row: Row, head: number, typing: boolean, fwd: boolean, was: number): number | null {
  const ok = (x: Cell) => typing ? [x.from, x.to] : [x.from, Math.max(x.from, x.to - 1)];
  // typing, a space after the text is the cell's too (a word being typed)
  for (const x of row.cells) { const [a, b] = ok(x); if (head >= a && head <= b) return null; if (typing && head > x.to && head <= x.end && head === was) return null; }
  const i = t.rows.indexOf(row);
  if (row.delim) {
    // only a line move lands here; it goes on in its direction
    const r = t.rows[fwd ? i + 1 : i - 1];
    return r ? into(r, 0, 0, typing) : null;
  }
  const spots = row.cells.map(ok);
  if (fwd) {
    const n = spots.find(([a]) => a > head);
    if (n) return n[0];
    return spots.length ? spots[spots.length - 1][1] : null;
  }
  let back = -1;
  spots.forEach(([, b], j) => { if (b < head) back = j; });
  if (back >= 0) {
    // onto a pipe (b, ge): the start of that cell's last word; onto padding (h): its last character
    const x = row.cells[back];
    if (st.sliceDoc(head, head + 1) === '|' && x.to > x.from) { const w = /\S+$/.exec(st.sliceDoc(x.from, x.to)); return w ? x.to - w[0].length : spots[back][1]; }
    return spots[back][1];
  }
  return spots.length ? spots[0][0] : null;
}

/** j / k in a table (ui/editor/vim.ts moveByLines): the same column `n` rows on, skipping the |---| row. Out of the
 *  table, the line after or before it. Into a table from outside: its first cell. Null: not a table's move. */
export function tableLine(st: EditorState, head: number, n: number, ch: number): number | null {
  const doc = st.doc, here = tableAt(st, head), ln = doc.lineAt(head);
  if (here) {
    const at = cellOf(here, head);
    if (!at) return null;
    const off = head - here.rows[at.r].cells[at.c].from;
    const body = here.rows.filter(r => !r.delim), i = body.indexOf(here.rows[at.r]) + n;
    if (i >= 0 && i < body.length) return into(body[i], at.c, Math.max(0, off), false);
    const out = i < 0 ? doc.lineAt(here.from).number + i : doc.lineAt(here.to).number + (i - body.length + 1);
    if (out < 1 || out > doc.lines) return null;
    const l = doc.line(out), t2 = tableAt(st, l.from);
    if (t2) return into(t2.rows[n > 0 ? 0 : t2.rows.length - 1], 0, 0, false);
    return l.from + Math.min(ch, Math.max(0, l.length - 1));
  }
  const to = ln.number + n;
  if (to < 1 || to > doc.lines) return null;
  const l = doc.line(to), t = tableAt(st, l.from);
  if (!t || l.from > t.to || l.to < t.from) return null;
  const r = t.rows.find(x => x.line === to)!;
  return into(r.delim ? t.rows[n > 0 ? 2 : 0] ?? t.rows[0] : r, 0, 0, false);
}

// ---------- editing the table ----------

const blankRow = (n: number) => '|' + '   |'.repeat(Math.max(1, n));

function go(v: EditorView, pos: number, insert: string | null, at: number, typing: boolean) {
  v.dispatch({ ...(insert != null ? { changes: { from: at, insert } } : {}), selection: { anchor: pos }, scrollIntoView: true, userEvent: insert != null ? 'input' : 'select' });
  const cm = cmOf(v);
  if (typing && cm && S.settings.vim && modeOf(cm) !== 'INSERT') { const s = v.state.selection; feed(cm, 'i'); if (!v.state.selection.eq(s)) v.dispatch({ selection: s }); }
}

/** A row added after (`below`) or before row `r`; the cursor to its column `c`, typing. Above the header row means
 *  under it: the header stays the first row. */
function addRow(v: EditorView, t: Tbl, r: number, below: boolean, c = 0) {
  let i = below || r === 0 ? r : r - 1;
  if (t.rows[i + 1]?.delim) i++;
  const after = t.rows[i], text = blankRow(t.n);
  v.dispatch({ changes: { from: after.to, insert: '\n' + text }, userEvent: 'input' });
  const st = v.state, nt = tableAt(st, after.to + 1)!, row = nt.rows.find(x => x.from === after.to + 1)!;
  go(v, into(row, c), null, 0, true);
}

/** The editor's own keys in a table: tab, shift-tab and enter while typing; o and O in NORMAL. */
export function tableKey(v: EditorView, k: string, mode: string): boolean {
  const st = v.state, { head, anchor } = st.selection.main;
  if (st.selection.ranges.length > 1 || !v.dom.classList.contains('md-live')) return false;
  const t = tableAt(st, head), at = t && cellOf(t, head);
  if (!t || !at) return false;
  // a selection counts only inside one cell (tab selects a cell's text)
  const cell = t.rows[at.r].cells[at.c];
  if (anchor !== head && (anchor < cell.start || anchor > cell.end)) return false;
  const body = t.rows.map((r, i) => i).filter(i => !t.rows[i].delim), bi = body.indexOf(at.r);
  if (mode === 'INSERT' && (k === 'tab' || k === 'shift-tab')) {
    let r = at.r, c = at.c + (k === 'tab' ? 1 : -1);
    if (c >= t.n) { c = 0; r = body[bi + 1] ?? -1; if (r < 0) { addRow(v, t, at.r, true); return true; } }
    if (c < 0) { r = body[bi - 1] ?? -1; if (r < 0) return true; c = t.n - 1; }
    const x = t.rows[r].cells[Math.min(c, t.rows[r].cells.length - 1)];
    // the whole cell's text selected, as a spreadsheet's tab does, so typing replaces it
    if (x && x.to > x.from) v.dispatch({ selection: EditorSelection.range(x.from, x.to), scrollIntoView: true });
    else go(v, into(t.rows[r], c), null, 0, true);
    return true;
  }
  if (mode === 'INSERT' && k === 'enter') {
    const r = body[bi + 1];
    if (r == null) addRow(v, t, at.r, true, at.c); else go(v, into(t.rows[r], at.c, 0), null, 0, true);
    return true;
  }
  if (mode === 'NORMAL' && (k === 'o' || k === 'O')) { addRow(v, t, at.r, k === 'o'); return true; }
  return false;
}

/** The table menu's items at a position: insert and delete rows and columns. Empty outside a table. */
export function tableItems(v: EditorView, pos: number): { label: string; dis?: boolean; run: () => void }[] {
  const t = tableAt(v.state, pos), at = t && cellOf(t, pos);
  if (!t || !at) return [];
  const body = t.rows.filter(r => !r.delim).length;
  return [
    { label: 'Insert row above', run: () => addRow(v, t, at.r, false, at.c) },
    { label: 'Insert row below', run: () => addRow(v, t, at.r, true, at.c) },
    { label: 'Insert column left', run: () => addCol(v, t, at.c, false, at.r) },
    { label: 'Insert column right', run: () => addCol(v, t, at.c, true, at.r) },
    { label: 'Delete row', dis: at.r === 0 || body < 2, run: () => delRow(v, t, at.r) },
    { label: 'Delete column', dis: t.n < 2, run: () => delCol(v, t, at.c, at.r) },
  ];
}

function addCol(v: EditorView, t: Tbl, c: number, right: boolean, r: number) {
  const changes = t.rows.map(row => {
    const cell = row.delim ? ' --- ' : '   ';
    const x = row.cells[Math.min(c, row.cells.length - 1)];
    if (!x) return { from: row.to, insert: '|' + cell + '|' };
    if (right) {
      // before the pipe after the cell; with none (a row without its closing pipe), a new cell and one
      return x.end < row.to || row.trail || c < row.cells.length - 1 ? { from: x.end, insert: '|' + cell } : { from: x.end, insert: ' |' + cell + '|' };
    }
    return row.lead || c > 0 ? { from: x.start, insert: cell + '|' } : { from: x.start, insert: '|' + cell + '| ' };
  });
  v.dispatch({ changes, userEvent: 'input' });
  const nt = tableAt(v.state, v.state.doc.line(t.rows[r].line).from)!;
  go(v, into(nt.rows[r], right ? c + 1 : c), null, 0, true);
}

function delCol(v: EditorView, t: Tbl, c: number, r: number) {
  const changes = t.rows.flatMap(row => {
    const x = row.cells[c];
    if (!x) return [];
    const last = c === row.cells.length - 1;
    // the cell and the pipe after it; the last cell of a row without its closing pipe takes the one before it
    if (!last || row.trail) return [{ from: x.start, to: Math.min(row.to, x.end + 1) }];
    return [{ from: row.cells[c - 1]?.end ?? x.start, to: x.end }];
  });
  v.dispatch({ changes, userEvent: 'delete' });
  const nt = tableAt(v.state, v.state.doc.line(t.rows[r].line).from);
  if (nt) go(v, into(nt.rows[r], Math.min(c, nt.n - 1), 0, false), null, 0, false);
}

function delRow(v: EditorView, t: Tbl, r: number) {
  const row = t.rows[r];
  v.dispatch({ changes: { from: row.from - 1, to: row.to }, userEvent: 'delete' });
  const nt = tableAt(v.state, v.state.doc.lineAt(Math.max(0, row.from - 1)).from);
  if (!nt) return;
  const body = nt.rows.filter(x => !x.delim), i = Math.min(t.rows.filter(x => !x.delim).indexOf(row), body.length - 1);
  go(v, into(body[i], 0, 0, false), null, 0, false);
}

/** Where a point in a drawn cell puts the cursor: on its text where the text is, else the cell's nearer end (a
 *  click in a cell's padding stays in that cell; CodeMirror's own pick can be the next cell's start). */
function cellPos(v: EditorView, x: number, y: number): number | null {
  const td = (document.elementFromPoint(x, y) as Element | null)?.closest?.('.md-tr > .md-td');
  if (!td || !v.contentDOM.contains(td)) return null;
  const a = v.posAtDOM(td, 0), b = v.posAtDOM(td, td.childNodes.length);
  const rg = document.createRange(); rg.selectNodeContents(td);
  const r = rg.getBoundingClientRect();
  if (a === b || r.width === 0) return a;
  if (x <= r.left) return a;
  if (x >= r.right && y >= r.top && y <= r.bottom) return b;
  const p = v.posAtCoords({ x, y });
  return p == null ? null : Math.max(a, Math.min(b, p));
}

/** A click (or a drag started) in a drawn cell: positions from cellPos. Double and triple clicks stay CodeMirror's. */
const cellClicks = EditorView.mouseSelectionStyle.of((v, e) => {
  if (e.button !== 0 || e.detail > 1 || e.shiftKey || e.altKey) return null;
  const start = cellPos(v, e.clientX, e.clientY);
  if (start == null) return null;
  return {
    get: (cur: MouseEvent) => {
      const to = cellPos(v, cur.clientX, cur.clientY) ?? v.posAtCoords({ x: cur.clientX, y: cur.clientY }) ?? start;
      return EditorSelection.single(start, to);
    },
    update: () => false,
  };
});

/** Tables drawn and edited as tables, for the live Preview. */
export function tableEditing(): Extension {
  const views: { v: EditorView | null } = { v: null };
  return [
    tableField,
    widths,
    // a cursor in a table wider than the pane shows its cell's edge too, and the table's own at either end
    EditorView.scrollMargins.of(() => ({ left: 35, right: 13 })),
    cellClicks,
    ViewPlugin.define(v => { views.v = v; return { destroy: () => { views.v = null; } }; }),
    snap(views),
  ];
}

