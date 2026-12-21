// Annotating a web page (Page tab, an .html file's Preview, a Browser tab): `v` in NORMAL starts it. An outline
// follows the pointer, or the keys: j / k the page's next and previous element, h / l out to the one around it and
// back in, gg / G the first and last, f letter hints on what is in view; enter or a click picks. A picked element gets
// the thread's Add to Chat bar (views/chat/SelBar), with a camera toggle: on (the default), the quote takes a picture
// of the element along. The quote is a composer chip like a text quote; while it waits in a composer its element
// stays lit in the page, and the chip's reveal scrolls to it. esc backs out (hints, the pick, annotating). The
// page's half is shared/pageAnnotate; the page answers through its Frame's `ann` event.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AnnEvent } from '@shared/pageAnnotate';
import { registerSel } from '../../input/selection';
import * as A from '../../state/actions';
import { allTabs, type Tab } from '../../state/layout';
import { update, ws } from '../../state/store';
import { cx, Icon } from '../../ui/primitives';
import { SelBar } from '../chat/SelBar';
import { onPaintQuotes, onRevealQuote, type Quote } from '../chat/state';
import type { Frame } from './pageframe';

type Picked = Extract<AnnEvent, { picked: unknown }>['picked'];

/** A quote of a page element: `page:<tab id>:<selector>`. */
const PAGE = /^page:([^:]+):(.+)$/;
export const pageSrc = (tabId: string, sel: string) => `page:${tabId}:${sel}`;

// the camera toggle, kept across picks and launches
const CAM = 'skein.annotateShot';
let camera = (() => { try { return localStorage.getItem(CAM) !== '0'; } catch { return true; } })();
const setCamera = (on: boolean) => { camera = on; try { localStorage.setItem(CAM, on ? '1' : '0'); } catch { /* */ } update(); };

// ---- elements quoted in composers stay lit in their pages ----
const frames = new Map<string, () => Frame | undefined>();
const sent = new Map<string, string>();
onPaintQuotes((qs, hot, flash) => {
  const by = new Map<string, { sel: string; hot?: boolean }[]>();
  for (const q of qs) {
    const m = PAGE.exec(q.src); if (!m) continue;
    const l = by.get(m[1]) ?? []; l.push({ sel: m[2], ...(q.id === hot || q.id === flash ? { hot: true } : {}) }); by.set(m[1], l);
  }
  for (const [tab, fr] of frames) {
    const marks = by.get(tab) ?? [], key = JSON.stringify(marks);
    if ((sent.get(tab) ?? '[]') === key) continue;
    const f = fr(); if (!f) continue;
    sent.set(tab, key); f.ann({ marks });
  }
});
onRevealQuote((q: Quote) => {
  const m = PAGE.exec(q.src); if (!m) return false;
  const f = frames.get(m[1])?.(); if (!f) return false;
  const hit = allTabs(ws()).find(x => x.tab.id === m[1]);
  if (hit?.pane) A.activate(hit.pane.id, hit.tab.id);
  f.ann({ reveal: m[2] });
  return true;
});

export interface Annotate {
  /** Annotating is on (the view shows VISUAL). */
  on: boolean;
  start(): boolean;
  /** A NORMAL key while annotating: true when it took it, undefined when it is not annotating's. */
  key(k: string): boolean | undefined;
  /** The page's answer (Frame events `ann`). */
  event(e: AnnEvent): void;
  /** The page loaded again: it lost its lit quotes, and any annotating. */
  loaded(): void;
  bar: ReactNode;
}

/** `where`: the page as a quote names it (its file, or the address). */
export function useAnnotate(t: Tab, fr: () => Frame | undefined, where: () => string): Annotate {
  const [on, setOn] = useState(false), [hinting, setHinting] = useState(false), [picked, setPicked] = useState<Picked | null>(null);
  const st = useRef({ on, hinting, picked, g: 0 }); st.current = { ...st.current, on, hinting, picked };
  useEffect(() => { frames.set(t.id, fr); return () => { frames.delete(t.id); sent.delete(t.id); }; }, [t.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = () => { fr()?.ann({ stop: true }); setOn(false); setHinting(false); setPicked(null); update(); };
  // the picked element is the tab's selection: Add to Chat (the bar, mod-l, mod-shift-s) quotes it
  useEffect(() => {
    if (!picked) return;
    const rect = () => { const b = fr()?.el.getBoundingClientRect(); return b ? new DOMRect(b.left + picked.rect.x, b.top + picked.rect.y, picked.rect.w, picked.rect.h) : null; };
    const words = picked.text || picked.name;
    const text = `${words} (${picked.name} at \`${picked.sel}\` in ${where()})`;
    const pad = 6, r = picked.rect;
    const shot = camera ? () => fr()?.shot({ x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad }) ?? Promise.resolve(null) : undefined;
    return registerSel(t.id, { get: () => ({ text, src: pageSrc(t.id, picked.sel), rect: rect(), shot }), done: stop });
  }, [picked, camera]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = (c: Parameters<Frame['ann']>[0]) => { fr()?.ann(c); return true; };
  return {
    on,
    start: () => { setOn(true); setPicked(null); setHinting(false); update(); return send({ start: true }); },
    key: k => {
      const s = st.current;
      if (!s.on) return undefined;
      const g = Date.now() - s.g < 1200; s.g = 0;
      if (s.hinting) {
        if (k === 'esc') { setHinting(false); return send({ hints: false }); }
        if (k === 'backspace') return send({ hint: '\b' });
        if (/^[a-z]$/.test(k)) return send({ hint: k });
        return true;
      }
      switch (k) {
        case 'esc': if (s.picked) { setPicked(null); return send({ start: true }); } stop(); return true;
        case 'v': stop(); return true;
        case 'j': case 'down': setPicked(null); return send({ move: 'next' });
        case 'k': case 'up': setPicked(null); return send({ move: 'prev' });
        case 'h': case 'left': setPicked(null); return send({ move: 'parent' });
        case 'l': case 'right': setPicked(null); return send({ move: 'child' });
        case 'G': setPicked(null); return send({ move: 'last' });
        case 'g': if (g) { setPicked(null); return send({ move: 'first' }); } s.g = Date.now(); return true;
        case 'f': setPicked(null); setHinting(true); return send({ hints: true });
        case 'enter': case 'space': return send({ pick: true });
        case 'c': if (s.picked) { setCamera(!camera); return true; } return true;
      }
      return undefined;
    },
    event: e => {
      if ('picked' in e) { setHinting(false); setPicked(e.picked); update(); }
      else if ('hints' in e) setHinting(false);
      else if ('stopped' in e) { setOn(false); setPicked(null); }
    },
    loaded: () => { sent.delete(t.id); if (st.current.on) { setOn(false); setPicked(null); setHinting(false); } update(); },
    bar: picked ? (
      <SelBar tab={t} text={picked.sel} onDone={stop}
        rect={() => { const b = fr()?.el.getBoundingClientRect(); return b ? new DOMRect(b.left + picked.rect.x, b.top + picked.rect.y, picked.rect.w, picked.rect.h) : null; }}
        extra={<button type="button" className={cx('cam', camera && 'on')} aria-pressed={camera} aria-label="Attach a picture" title={`${camera ? 'Attaches' : "Doesn't attach"} a picture of it · c`} onClick={() => setCamera(!camera)}><Icon name="camera" /></button>} />
    ) : null,
  };
}
