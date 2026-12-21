// Over a selection in a thread (mouse drag or the reader's VISUAL): Add to Chat, Add to Side Chat. In a side chat, Add to
// Side Chat comes first and takes mod-l (quoteSelection swaps the keys the same way).
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { kb } from '../../input/platform';
import type { Tab } from '../../state/layout';
import { thread } from '../../state/store';
import { Button } from '../../ui/primitives';
import { quoteSelection } from './threads';
import type { Reader } from './reader';

/** Moving in VISUAL changes just the selection bar. Keep that state out of the conversation and its composer. */
export function ChatSelection({ ref, tab, read, reader }: {
  ref: Ref<(text: string | null) => void>; tab: Tab; read: RefObject<Element | null>; reader: Reader;
}) {
  const [sel, setSel] = useState<string | null>(null);
  useImperativeHandle(ref, () => setSel, []);
  const shown = !!sel;
  useEffect(() => {
    if (!shown) return;
    const away = (e: MouseEvent) => {
      if ((e.target as Element).closest?.('.seltb')) return;
      setSel(null);
      if (reader.mode !== 'n') reader.clear();
      if (!read.current?.contains(e.target as Node)) getSelection()?.removeAllRanges();
    };
    const gone = () => { const g = getSelection(); if (!g || g.isCollapsed) setSel(null); };
    document.addEventListener('mousedown', away, true);
    document.addEventListener('selectionchange', gone);
    return () => { document.removeEventListener('mousedown', away, true); document.removeEventListener('selectionchange', gone); };
  }, [shown, read, reader]);
  return sel ? <SelBar tab={tab} text={sel} onDone={() => { setSel(null); reader.clear(); }} /> : null;
}

/** `rect`: where the selection is drawn, when the page selection does not hold it (a code editor's Vim VISUAL). */
/** `extra`: more on the bar, after a divider (annotating's camera toggle). */
export function SelBar({ tab, text, rect, onDone, extra }: { tab: Tab; text: string; rect?: () => DOMRect | null; onDone: () => void; extra?: ReactNode }) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const s = getSelection();
    const b = rect ? rect() : s && !s.isCollapsed && s.rangeCount ? s.getRangeAt(0).getBoundingClientRect() : null;
    if (!b) { setPos(null); return; }
    const w = bar.current?.offsetWidth ?? 250;   // clamped by the bar's own width
    const left = Math.max(8, Math.min(b.left, innerWidth - w - 8)), top = b.top > 48 ? b.top - 38 : b.bottom + 8;
    if (pos?.left !== left || pos.top !== top) setPos({ left, top });
  }, [text, !!pos]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!pos) return null;
  const add = (side: boolean) => { quoteSelection(side); onDone(); };
  const inSide = !!thread(tab.thread)?.side;
  const chat = <Button small variant="ghost" title={kb(inSide ? 'mod-shift-s' : 'mod-l')} onClick={() => add(false)}>Add to Chat</Button>;
  const side = <Button small variant="ghost" title={kb(inSide ? 'mod-l' : 'mod-shift-s')} onClick={() => add(true)}>Add to Side Chat</Button>;
  return (
    <div ref={bar} className="seltb" style={pos} role="toolbar" aria-label="Quote the selection" onMouseDown={e => e.preventDefault()}>
      {inSide ? side : chat}<i />{inSide ? chat : side}{extra && <><i />{extra}</>}
    </div>
  );
}
