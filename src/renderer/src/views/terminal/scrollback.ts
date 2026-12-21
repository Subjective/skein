// Leader [ (or leader esc) reads a terminal's scrollback as a Reader, like tmux copy-mode.
// j k ctrl-d ctrl-u gg G move (with counts: 5j, 10G goes to line 10); v starts a selection by lines, y copies it;
// / ? n N search (ui/search.tsx); i a q esc (or j past the end) go back. esc first clears a selection or a search.
import type { IDecoration, IMarker } from '@xterm/xterm';
import type { KeyLike } from '../../input/keys';
import { lineCursor, lineKey, type LineCursor } from '../../input/linereader';
import { yank } from '../../input/register';
import { S, update } from '../../state/store';
import { ReaderSearch } from '../../ui/search';
import { termOf } from './TerminalView';

interface Reading extends LineCursor { search: ReaderSearch; marks: { m: IMarker; d?: IDecoration }[] }
const reading = new Map<string, Reading>();
export const isReading = (tabId: string) => reading.has(tabId);

const lines = (tabId: string): string[] => {
  const t = termOf(tabId); if (!t) return [];
  const b = t.term.buffer.active, out: string[] = [];
  for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
  return out;
};

function paint(tabId: string) {
  const t = termOf(tabId), r = reading.get(tabId); if (!t || !r) return;
  t.term.scrollToLine(Math.max(0, r.line - Math.floor(t.term.rows / 2)));
  if (r.anchor != null) { const a = Math.min(r.anchor, r.line), b = Math.max(r.anchor, r.line); t.term.selectLines(a, b); }
  else if (r.hit && r.hit.i === r.line) t.term.select(r.hit.o, r.hit.i, Math.max(1, r.hit.len));
  else t.term.selectLines(r.line, r.line);
}

/** Highlight every match of q in the scrollback (decorations, capped), or clear them. */
function paintHits(tabId: string, q: string) {
  const t = termOf(tabId), r = reading.get(tabId); if (!t || !r) return;
  for (const x of r.marks) { x.d?.dispose(); x.m.dispose(); }
  r.marks = [];
  if (!q) { r.hit = null; paint(tabId); return; }
  const b = t.term.buffer.active, cur = b.baseY + b.cursorY;
  const ls = lines(tabId);
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g' + (q === q.toLowerCase() ? 'i' : ''));
  for (let i = 0; i < ls.length && r.marks.length < 400; i++) {
    re.lastIndex = 0; let m: RegExpExecArray | null;
    while ((m = re.exec(ls[i])) && r.marks.length < 400) {
      if (!m[0]) { re.lastIndex++; continue; }
      const mk = t.term.registerMarker(i - cur); if (!mk) continue;
      const d = t.term.registerDecoration({ marker: mk, x: m.index, width: m[0].length, backgroundColor: '#e2a53c', layer: 'top' });
      d?.onRender(el => { el.classList.add('t-hit'); });
      r.marks.push({ m: mk, d });
    }
  }
}

export function scrollback(tabId: string) {
  const t = termOf(tabId); if (!t) return;
  const buf = t.term.buffer.active;
  const r: Reading = { ...lineCursor(buf.baseY + buf.cursorY), marks: [], search: null as unknown as ReaderSearch };
  r.search = new ReaderSearch(() => ({
    items: () => lines(tabId),
    at: () => ({ i: r.line, o: r.col }),
    go: h => { r.line = h.i; r.col = h.o; r.hit = h; paint(tabId); update(s => { s.tick++; }); },
    paint: q => paintHits(tabId, q),
    anchor: () => termOf(tabId)?.term.element?.getBoundingClientRect() ?? null,
    num: h => h.i + 1,
  }));
  reading.set(tabId, r);
  t.term.blur(); paint(tabId); update(s => { s.tick++; });
}

export function forgetScrollback(tabId: string) {
  const r = reading.get(tabId);
  if (r) { for (const x of r.marks) { x.d?.dispose(); x.m.dispose(); } }
  reading.delete(tabId);
}

export function leave(tabId: string) {
  const t = termOf(tabId);
  forgetScrollback(tabId);
  if (t) { t.term.clearSelection(); t.term.scrollToBottom(); t.term.focus(); }
  update(s => { s.tick++; });
}

export function readerKey(tabId: string, k: string, _e: KeyLike): boolean {
  const t = termOf(tabId), r = reading.get(tabId); if (!t || !r) return false;
  const taken = lineKey(r, {
    last: () => t.term.buffer.active.length - 1,
    half: () => Math.floor(t.term.rows / 2),
    search: r.search,
    paint: () => { paint(tabId); update(s => { s.tick++; }); },
    yank: () => { if (t.term.hasSelection()) yank(t.term.getSelection().replace(/\n$/, ''), r.anchor != null); },
    leave: () => leave(tabId),
    pastEnd: () => leave(tabId),
  }, k);
  // the app's NORMAL layer gets the rest (H L | \ :), as in any reader; the dispatcher drops what nobody takes
  return taken || !S.settings.vim;
}
export const readingVisual = (tabId: string) => reading.get(tabId)?.anchor != null;
