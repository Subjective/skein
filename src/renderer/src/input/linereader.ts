// A Reader over lines (VIM-MODEL: Reader): a terminal's scrollback and a background process's output.
// j k ctrl-d ctrl-u gg G move (with counts: 5j, 10G goes to line 10), v / V select by lines, y copies them,
// / ? n N search (ui/search.tsx); i a q leave, esc first clears a selection or a search.
// Each reader keeps its own drawing: it hands over how many lines it has and how to paint, copy and leave.
import { Count, type Hit } from './readerkeys';
import type { ReaderSearch } from '../ui/search';

export interface LineCursor { line: number; col: number; anchor: number | null; g: boolean; count: Count; hit: Hit | null }
export const lineCursor = (line = 0): LineCursor => ({ line, col: 0, anchor: null, g: false, count: new Count(), hit: null });

export interface LineHost {
  /** The last line's index. */
  last(): number;
  /** Half a screen, in lines. */
  half(): number;
  search: ReaderSearch;
  /** Draw the cursor (and the selection) where `r` says. */
  paint(): void;
  /** y: copy the selection, or the cursor's line. */
  yank(): void;
  leave(): void;
  /** j past the last line, outside a selection (else it stays on the last line). */
  pastEnd?(): void;
}

/** Lines `a`..`b` of the selection (or the cursor's line alone), in order. */
export const lineSpan = (r: LineCursor): [number, number] => r.anchor == null ? [r.line, r.line] : [Math.min(r.anchor, r.line), Math.max(r.anchor, r.line)];

/** One key for a line reader; false when it isn't one of its keys. */
export function lineKey(r: LineCursor, h: LineHost, k: string): boolean {
  const last = h.last();
  const go = (l: number) => {
    if (l > last && r.anchor == null && h.pastEnd) { h.pastEnd(); return; }
    r.line = Math.max(0, Math.min(last, l)); r.col = 0; r.hit = null; h.paint();
  };
  if (r.g) { r.g = false; const explicit = r.count.explicit, n = r.count.take(); if (k === 'g') go(explicit ? n - 1 : 0); return true; }
  if (r.count.feed(k)) return true;
  const explicit = r.count.explicit, n = r.count.take();
  if (h.search.key(k, n)) return true;
  switch (k) {
    case 'j': case 'down': go(r.line + n); return true;
    case 'k': case 'up': go(r.line - n); return true;
    case 'ctrl-d': case 'pagedown': go(r.line + h.half() * n); return true;
    case 'ctrl-u': case 'pageup': go(r.line - h.half() * n); return true;
    case 'G': case 'end': go(explicit ? n - 1 : last); return true;
    case 'home': go(0); return true;
    case 'g': r.g = true; if (explicit) for (const c of String(n)) r.count.feed(c); return true;
    case 'v': case 'V': r.anchor = r.anchor == null ? r.line : null; h.paint(); return true;
    case 'y': h.yank(); r.anchor = null; h.paint(); return true;
    case 'esc':
      if (r.anchor != null) { r.anchor = null; h.paint(); return true; }
      if (h.search.clear()) return true;
      h.leave(); return true;
    case 'i': case 'a': case 'q': h.leave(); return true;
  }
  return false;
}
