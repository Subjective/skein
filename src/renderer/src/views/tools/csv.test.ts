import { describe, expect, it } from 'vitest';
import { apply, cell, cellAt, colName, deleteCols, deleteRows, delimOf, fromClip, hasHeader, insertCol, insertRows, isNum, parse, setCells, toClip, type Sheet } from './csv';

const P = (t: string, d = ',') => parse(t, d);
const all = (s: Sheet) => s.rows.map((w, r) => w.at.map((_, c) => cell(s, r, c)));

describe('csv: reading', () => {
  it('splits rows and cells, with quotes, delimiters and line breaks inside them', () => {
    expect(all(P('a,b\n1,"x, y"\n"two\nlines","say ""hi"""\n'))).toEqual([['a', 'b'], ['1', 'x, y'], ['two\nlines', 'say "hi"']]);
  });
  it('keeps short rows, empty cells and blank lines', () => {
    expect(all(P('a,b,c\n1\n,,\n\nx,'))).toEqual([['a', 'b', 'c'], ['1'], ['', '', ''], [''], ['x', '']]);
  });
  it('reads an empty file, a byte order mark, CRLF and a quote left open', () => {
    expect(all(P(''))).toEqual([['']]);
    expect(all(P('\ufeffa,b\r\n1,2\r\n'))).toEqual([['a', 'b'], ['1', '2']]);
    expect(all(P('a,"b\nc,d'))).toEqual([['a', 'b\nc,d']]);
  });
  it('knows the file line each row starts on, and the cell at a position', () => {
    const s = P('h,i\n"a\nb",c\nd,e');
    expect(s.rows.map(r => r.line)).toEqual([0, 1, 3]);
    expect(cellAt(s, s.text.indexOf('e'))).toEqual({ r: 2, c: 1 });
    expect(cellAt(s, s.text.indexOf('b'))).toEqual({ r: 1, c: 0 });
    expect(cellAt(s, 3)).toEqual({ r: 0, c: 1 });
  });
  it('finds the delimiter', () => {
    expect(delimOf('a,b\n1,2')).toBe(',');
    expect(delimOf('name;price\nx;1,5\ny;2,5')).toBe(';');
    expect(delimOf('a\tb\n1\t2')).toBe('\t');
    expect(delimOf('"a;b",c\n1,2')).toBe(',');
    expect(delimOf('a,b', 'x.tsv')).toBe('\t');
    expect(delimOf('one column\nonly')).toBe(',');
  });
});

describe('csv: editing changes only what it touches', () => {
  const T = 'id,name\n1, "odd" \n"2","b"\n3\n';
  it('sets a cell, quoting only when it must and keeping quotes that were there', () => {
    const s = P(T);
    expect(apply(T, setCells(s, [{ r: 1, c: 0, v: '9' }]))).toBe('id,name\n9, "odd" \n"2","b"\n3\n');
    expect(apply(T, setCells(s, [{ r: 2, c: 1, v: 'c' }]))).toBe('id,name\n1, "odd" \n"2","c"\n3\n');
    expect(apply(T, setCells(s, [{ r: 0, c: 1, v: 'a, "b"' }]))).toBe('id,"a, ""b"""\n1, "odd" \n"2","b"\n3\n');
  });
  it('fills a short row out, adds rows past the end, and clearing past the end is nothing', () => {
    const s = P(T);
    expect(apply(T, setCells(s, [{ r: 3, c: 1, v: 'x' }]))).toBe(T.replace('3\n', '3,x\n'));
    expect(apply(T, setCells(s, [{ r: 5, c: 1, v: 'x' }]))).toBe(T + ',\n,x\n');
    expect(setCells(s, [{ r: 3, c: 1, v: '' }])).toEqual([]);
    expect(apply('', setCells(P(''), [{ r: 0, c: 0, v: 'a' }, { r: 0, c: 2, v: 'c' }]))).toBe('a,,c');
  });
  it('adds and deletes rows, with and without a last line break', () => {
    expect(apply('a\nb\n', insertRows(P('a\nb\n'), 1, [['x']]))).toBe('a\nx\nb\n');
    expect(apply('a\nb\n', insertRows(P('a\nb\n'), 2, [['x']]))).toBe('a\nb\nx\n');
    expect(apply('a\nb', insertRows(P('a\nb'), 2, [['x']]))).toBe('a\nb\nx');
    expect(apply('a\nb\nc\n', deleteRows(P('a\nb\nc\n'), 0, 1))).toBe('c\n');
    expect(apply('a\nb\nc\n', deleteRows(P('a\nb\nc\n'), 1, 2))).toBe('a\n');
    expect(apply('a\nb\n', deleteRows(P('a\nb\n'), 0, 1))).toBe('');
  });
  it('adds and deletes columns, leaving blank lines blank', () => {
    const t = 'a,b,c\n\n1,2,3\n4\n', s = P(t);
    expect(apply(t, insertCol(s, 1))).toBe('a,,b,c\n\n1,,2,3\n4,\n');
    expect(apply(t, insertCol(s, 3))).toBe('a,b,c,\n\n1,2,3,\n4\n');
    expect(apply(t, deleteCols(s, 1, 2))).toBe('a\n\n1\n4\n');
    expect(apply(t, deleteCols(s, 0, 0))).toBe('b,c\n\n2,3\n\n');
  });
});

describe('csv: the grid', () => {
  it('names columns', () => { expect([0, 25, 26, 51, 52, 701, 702].map(colName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']); });
  it('tells numbers and a header row', () => {
    for (const x of ['1', '-2.5', '1,234.50', '$3', '12%', '1e-3', '.5', '(40)']) expect(isNum(x), x).toBe(true);
    for (const x of ['', 'a1', '2026-12-01', 'v2', '1.2.x', '-']) expect(isNum(x), x).toBe(false);
    expect(hasHeader(P('a,b\n1,2'))).toBe(true);
    expect(hasHeader(P('1,b\n1,2'))).toBe(false);
    expect(hasHeader(P('a,\n1,2'))).toBe(false);
  });
  it('copies and pastes as spreadsheets do', () => {
    const g = [['a', 'b\tc'], ['x\ny', '"q"']];
    expect(fromClip(toClip(g))).toEqual(g);
    expect(toClip([['a, "b"']])).toBe('a, "b"');
    expect(fromClip('a, "b"')).toEqual([['a, "b"']]);
    expect(fromClip('1\t2\r\n3\t4\r\n')).toEqual([['1', '2'], ['3', '4']]);
  });
});
