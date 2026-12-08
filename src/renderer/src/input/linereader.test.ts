import { describe, expect, it, vi } from 'vitest';
import { lineCursor, lineKey, lineSpan, type LineHost } from './linereader';

const host = (o: Partial<LineHost> = {}): LineHost => ({
  last: () => 99, half: () => 10, paint: vi.fn(), yank: vi.fn(), leave: vi.fn(),
  search: { key: () => false, clear: () => false } as unknown as LineHost['search'], ...o,
});
const keys = (r: ReturnType<typeof lineCursor>, h: LineHost, s: string) => s.split(' ').forEach(k => lineKey(r, h, k));

describe('lineKey', () => {
  it('moves with counts, half screens and the ends', () => {
    const r = lineCursor(50), h = host();
    keys(r, h, 'j'); expect(r.line).toBe(51);
    keys(r, h, '5 k'); expect(r.line).toBe(46);
    keys(r, h, 'ctrl-d'); expect(r.line).toBe(56);
    keys(r, h, '2 ctrl-u'); expect(r.line).toBe(36);
    keys(r, h, 'g g'); expect(r.line).toBe(0);
    keys(r, h, 'G'); expect(r.line).toBe(99);
    keys(r, h, '1 2 G'); expect(r.line).toBe(11);
    keys(r, h, '3 g g'); expect(r.line).toBe(2);
  });
  it('stays on the last line, or calls pastEnd when the reader has one', () => {
    const r = lineCursor(99), h = host();
    keys(r, h, 'j'); expect(r.line).toBe(99);
    const past = vi.fn(); keys(r, host({ pastEnd: past }), 'j'); expect(past).toHaveBeenCalled();
  });
  it('V selects lines, y copies and ends it, esc backs out one level', () => {
    const r = lineCursor(10), h = host();
    keys(r, h, 'V j j'); expect(lineSpan(r)).toEqual([10, 12]);
    keys(r, h, 'y'); expect(h.yank).toHaveBeenCalled(); expect(r.anchor).toBeNull();
    keys(r, h, 'V k esc'); expect(r.anchor).toBeNull(); expect(h.leave).not.toHaveBeenCalled();
    keys(r, h, 'esc'); expect(h.leave).toHaveBeenCalled();
  });
  it('leaves other keys to the app', () => { expect(lineKey(lineCursor(), host(), 'H')).toBe(false); });
});
