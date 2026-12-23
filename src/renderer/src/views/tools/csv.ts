// A CSV or TSV file as rows of cells, and edits to it as changes to its text. The text stays the file's own: an edit
// rewrites only the cells it touches, so quoting, spacing and every other line are left as they were written.
// Quotes are RFC 4180's: a cell that starts with " runs to the closing ", "" is a quote, and it may hold the delimiter
// and line breaks.

/** `from` / `to`: the row's text, without its line break. `at`: where each cell starts, from `from`. `line`: the
 *  file line it starts on (0-based), which is not its row number once a cell above holds a line break. */
export interface Row { from: number; to: number; at: number[]; line: number }
export interface Sheet { text: string; delim: string; rows: Row[]; cols: number }
export interface Change { from: number; to: number; insert: string }

export const isSheet = (path: string) => /\.(csv|tsv)$/i.test(path);

/** The file's delimiter: tab for .tsv, else whichever of , ; tab | splits its first lines most evenly. */
export function delimOf(text: string, path = ''): string {
  if (/\.tsv$/i.test(path)) return '\t';
  let best = ',', top = 0;
  for (const d of [',', ';', '\t', '|']) {
    const rows = scan(text, d, 20), n = rows[0].at.length;
    if (n < 2) continue;
    const score = rows.filter(r => r.at.length === n).length / rows.length * 1000 + n;
    if (score > top) { top = score; best = d; }
  }
  return best;
}

function scan(text: string, delim: string, max = Infinity): Row[] {
  const rows: Row[] = [], n = text.length, D = delim.charCodeAt(0);
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0, line = 0;
  do {
    const row: Row = { from: i, to: i, at: [0], line };
    for (let start = true; ; ) {
      const c = i < n ? text.charCodeAt(i) : 10;
      if (start && c === 34) {
        for (i++; i < n; i++) {
          const q = text.charCodeAt(i);
          if (q === 10) line++;
          else if (q === 34) { if (text.charCodeAt(i + 1) === 34) i++; else { i++; break; } }
        }
        start = false;
      } else if (c === D) { row.at.push(++i - row.from); start = true; }
      else if (c === 10) { row.to = i > row.from && i < n && text.charCodeAt(i - 1) === 13 ? i - 1 : i; i++; line++; break; }
      else { i++; start = false; }
    }
    rows.push(row);
  } while (i < n && rows.length < max);
  return rows;
}

export function parse(text: string, delim: string): Sheet {
  const rows = scan(text, delim);
  let cols = 1; for (const r of rows) if (r.at.length > cols) cols = r.at.length;
  return { text, delim, rows, cols };
}

/** Where a cell's text is in the file. Past the row's last cell: null. */
export function span(s: Sheet, r: number, c: number): [number, number] | null {
  const w = s.rows[r]; if (!w || c >= w.at.length) return null;
  return [w.from + w.at[c], c + 1 < w.at.length ? w.from + w.at[c + 1] - 1 : w.to];
}
const unquote = (raw: string) => {
  if (raw[0] !== '"') return raw;
  let i = 1; while (i < raw.length) { if (raw[i] === '"') { if (raw[i + 1] === '"') i++; else break; } i++; }
  return raw.slice(1, i).replace(/""/g, '"') + raw.slice(i + 1);
};
export function cell(s: Sheet, r: number, c: number): string {
  const p = span(s, r, c); return p ? unquote(s.text.slice(p[0], p[1])) : '';
}
const quote = (v: string, delim: string, always = false) => (always || v.includes(delim) || /["\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const rowText = (vals: readonly string[], delim: string) => vals.map(v => quote(v, delim)).join(delim);

/** The cell holding a position in the text. */
export function cellAt(s: Sheet, pos: number): { r: number; c: number } {
  let lo = 0, hi = s.rows.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (s.rows[m].from <= pos) lo = m; else hi = m - 1; }
  const w = s.rows[lo]; let c = w.at.length - 1;
  while (c > 0 && w.from + w.at[c] > pos) c--;
  return { r: lo, c };
}

/** Changes in text order, applied together. */
export function apply(text: string, ch: readonly Change[]): string {
  const out: string[] = []; let at = 0;
  for (const c of ch) { out.push(text.slice(at, c.from), c.insert); at = c.to; }
  return out.join('') + text.slice(at);
}

/** Set cells. One past a row's end fills the row out to it; one past the last row adds rows. A cell that was quoted stays quoted. */
export function setCells(s: Sheet, set: readonly { r: number; c: number; v: string }[]): Change[] {
  const by = new Map<number, Map<number, string>>();
  for (const { r, c, v } of set) { let m = by.get(r); if (!m) by.set(r, m = new Map()); m.set(c, v); }
  const out: Change[] = [], added: string[][] = [];
  for (const r of [...by.keys()].sort((a, b) => a - b)) {
    const m = by.get(r)!, w = s.rows[r];
    if (!w) {
      while (s.rows.length + added.length <= r) added.push(Array<string>(s.cols).fill(''));
      const a = added[r - s.rows.length]; for (const [c, v] of m) { while (a.length <= c) a.push(''); a[c] = v; }
      continue;
    }
    const extra: string[] = [];
    for (const c of [...m.keys()].sort((a, b) => a - b)) {
      const p = span(s, r, c), v = m.get(c)!;
      if (p) out.push({ from: p[0], to: p[1], insert: quote(v, s.delim, s.text[p[0]] === '"') });
      else if (v || extra.length) extra[c - w.at.length] = v;
    }
    if (extra.length) out.push({ from: w.to, to: w.to, insert: s.delim + rowText(Array.from(extra, v => v ?? ''), s.delim) });
  }
  if (added.length) out.push(...insertRows(s, s.rows.length, added));
  return out;
}

/** Add rows before row `at` (the row count: after the last). */
export function insertRows(s: Sheet, at: number, rows: readonly string[][]): Change[] {
  const t = rows.map(r => rowText(r, s.delim)).join('\n');
  if (at < s.rows.length) { const p = s.rows[at].from; return [{ from: p, to: p, insert: t + '\n' }]; }
  const p = s.rows[s.rows.length - 1].to;
  return [{ from: p, to: p, insert: '\n' + t }];
}
export function deleteRows(s: Sheet, a: number, b: number): Change[] {
  const next = s.rows[b + 1];
  if (next) return [{ from: s.rows[a].from, to: next.from, insert: '' }];
  return a > 0 ? [{ from: s.rows[a - 1].to, to: s.rows[b].to, insert: '' }] : [{ from: s.rows[0].from, to: s.text.length, insert: '' }];
}
/** A line with nothing on it is not a row of empty cells: column edits leave it alone. */
const blank = (s: Sheet, w: Row) => w.from === w.to && s.cols > 1;
export function insertCol(s: Sheet, c: number): Change[] {
  const out: Change[] = [];
  for (const w of s.rows) if (c <= w.at.length && !blank(s, w)) { const p = c < w.at.length ? w.from + w.at[c] : w.to; out.push({ from: p, to: p, insert: s.delim }); }
  return out;
}
export function deleteCols(s: Sheet, a: number, b: number): Change[] {
  const out: Change[] = [];
  for (const w of s.rows) {
    const n = w.at.length; if (a >= n) continue;
    if (b < n - 1) out.push({ from: w.from + w.at[a], to: w.from + w.at[b + 1], insert: '' });
    else out.push({ from: w.from + w.at[a] - (a > 0 ? 1 : 0), to: w.to, insert: '' });
  }
  return out;
}

/** A, B ... Z, AA ... */
export function colName(c: number): string { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + (c - 1) % 26) + s; return s; }

const NUM = /^\(?[-+]?[$€£¥]?(\d[\d,. ]*|\.\d+)(e[-+]?\d+)?\s?%?\)?$/i;
export const isNum = (v: string) => NUM.test(v.trim());
/** The first row names the columns: every cell of it has words, and there are rows under it. */
export function hasHeader(s: Sheet): boolean {
  if (s.rows.length < 2) return false;
  for (let c = 0; c < s.cols; c++) { const v = cell(s, 0, c).trim(); if (!v || isNum(v)) return false; }
  return true;
}

/** Cells for the clipboard, as spreadsheets exchange them: tabs and line breaks. One cell is just its text. */
export function toClip(cells: readonly string[][]): string {
  return cells.length === 1 && cells[0].length === 1 ? cells[0][0] : cells.map(r => rowText(r, '\t')).join('\n');
}
export function fromClip(text: string): string[][] {
  const t = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (!/[\t\n]/.test(t)) return [[t]];
  const s = parse(t, '\t');
  return s.rows.map((w, r) => w.at.map((_, c) => cell(s, r, c)));
}
