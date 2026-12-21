// Timeline ticks: one per message you sent, all the same length; the one you are reading is dark.
// Hovering (as in Cursor) lengthens and darkens the ticks around the pointer, most at the one under it and less
// with each tick away, about three on each side, following the pointer smoothly; it previews that message with the start of its reply
// (its first prose, or its first step, or Working… while it runs). A click scrolls there.
// A green dot after a tick: that turn changed files.
// In a long thread the rail is as tall as the pane allows and scrolls (as in Codex): the wheel scrolls it, the tick
// of the message you are reading stays in view as you move, and an end with more ticks past it fades out.
// The rail needs room beside the text: as the pane narrows it fades away while there is still a clear gap, well before
// the text column reaches the pane's left edge, and fades back when widened.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../ui/primitives';
import { reduced } from '../../ui/motion';

/** The reply to this message changed files. */
const edited = (u: Element) => !!u.nextElementSibling?.matches('.reply[data-edits]');
/** Room (px) left of the text column below which the rail fades away, and at or above which it comes back. The band
 *  keeps a pane resized near the edge from flickering. The column is at most 740px and centred, so these are about an
 *  836px and an 860px pane; the rail and its widest tick end 27px in (Josh, 2026-12-01: hide before the text crowds it). */
export const HIDE = 48, SHOW = 60;
/** Device pixels per CSS pixel; follows the window to a monitor with other scaling. */
function useDpr() {
  const [d, setD] = useState(() => (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1));
  useEffect(() => {
    const m = matchMedia(`(resolution: ${d}dppx)`), f = () => setD(devicePixelRatio || 1);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [d]);
  return d;
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const said = (u: Element) => {
  const r = u.nextElementSibling, rep = r?.matches('.reply') ? r : null;
  const first = rep && (rep.querySelector('.m-asst') || rep.querySelector('.tool, .live, .err-row'));
  // textContent, not innerText: the first note may be inside a fold that is shut, where innerText is empty
  if (first) return ((first.querySelector(':scope > summary') || first).textContent || '').replace(/\s+/g, ' ').trim();
  return rep ? '' : 'Working…';
};

export const Ticks = memo(function Ticks({ scroller, version }: { scroller: React.RefObject<HTMLDivElement | null>; version: unknown }) {
  const [us, setUs] = useState<HTMLElement[]>([]);
  const [on, setOn] = useState(0);
  /** Where the pointer is along the ticks, in ticks (fractional, so the falloff glides between them); -1 = away. */
  const [at, setAt] = useState(-1), hover = Math.round(at);
  const posOf = (y: number) => {
    const first = box.current?.firstElementChild?.getBoundingClientRect(); if (!first) return -1;
    const pitch = first.height || 9;
    return Math.max(0, Math.min(us.length - 1, (y - first.top - pitch / 2) / pitch));
  };
  const track = (e: React.MouseEvent) => { if (!scrub.current) setAt(posOf(e.clientY)); };
  const go = (i: number, smooth: boolean) => { const u = us[i]; if (u) scroller.current?.scrollTo({ top: u.offsetTop - 24, behavior: smooth && !reduced() ? 'smooth' : 'auto' }); };
  // press and drag along the ticks to scrub: the thread follows the message under the pointer; release stays there
  const scrub = useRef<(() => void) | null>(null);
  useEffect(() => () => scrub.current?.(), []);
  const press = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    scrub.current?.(); document.body.classList.add('scrubbing');
    let last = -1;
    const mv = (ev: MouseEvent) => {
      const f = posOf(ev.clientY), i = Math.round(f);
      setAt(f);
      if (i !== last) { last = i; go(i, false); show(i); }
    };
    const up = (ev?: MouseEvent) => {
      scrub.current?.();
      const r = box.current?.getBoundingClientRect();
      if (!ev || !r || ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) setAt(-1);
    };
    const cancel = () => up();
    scrub.current = () => {
      scrub.current = null; document.body.classList.remove('scrubbing');
      removeEventListener('mousemove', mv); removeEventListener('mouseup', up); removeEventListener('blur', cancel);
    };
    addEventListener('mousemove', mv); addEventListener('mouseup', up); addEventListener('blur', cancel);
    mv(e.nativeEvent);
  };
  const box = useRef<HTMLDivElement>(null);
  // The bars are drawn in one SVG behind the buttons, with crisp edges, at exact multiples of the pitch. Bar and pitch are
  // rounded to whole device pixels, so at 125% or 150% scaling every tick is the same thickness and every gap the same.
  // (Plain boxes didn't manage that: layout rounds their positions to 1/64px and paint snaps each one on its own, so at
  // 125% some ticks blurred over three rows and the gaps went 12, 14, 12 device pixels.)
  const dpr = useDpr();
  const { grid, bar, pitch } = useMemo(() => {
    const css = getComputedStyle(document.documentElement), px = (v: string, d: number) => Math.max(1, Math.round((parseFloat(css.getPropertyValue(v)) || d) * dpr)) / dpr;
    const bar = px('--tick-h', 1.75), pitch = px('--tick-pitch', 10);
    return { bar, pitch, grid: { '--tick-pitch': `${pitch}px` } as React.CSSProperties };
  }, [dpr]);
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    const th = scroller.current; if (!th) return;
    const fit = () => {
      const col = th.querySelector(':scope > .col'); if (!col) return;
      const room = col.getBoundingClientRect().left - th.getBoundingClientRect().left;
      setAway(a => (a ? room < SHOW : room < HIDE));
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(th);
    return () => ro.disconnect();
  }, [scroller]);
  useEffect(() => { if (away) setAt(-1); }, [away]);
  /** Which ends of the rail have ticks scrolled past them (they fade). */
  const [ends, setEnds] = useState({ up: false, down: false });
  const edges = () => { const el = box.current; if (!el) return; const up = el.scrollTop > 1, down = el.scrollTop + el.clientHeight < el.scrollHeight - 1; setEnds(e => (e.up === up && e.down === down ? e : { up, down })); };
  /** Scroll the rail just enough to show tick i, with a tick of room past it. */
  const show = (i: number) => {
    const el = box.current, t = el?.children[i] as HTMLElement | undefined; if (!el || !t) return;
    const top = t.offsetTop, height = t.offsetHeight, pad = height * 2, start = el.scrollTop;
    // a scroll of whole device pixels, so the bars stay on whole pixels too (at 125%, a multiple of 4px)
    const step = [1, 2, 3, 4, 5].find(k => Math.abs(k * dpr - Math.round(k * dpr)) < 0.01) ?? 1, put = (v: number) => { el.scrollTop = Math.round(v / step) * step; };
    if (top - pad < start) put(top - pad);
    else if (top + height + pad > start + el.clientHeight) put(top + height + pad - el.clientHeight);
  };
  useLayoutEffect(() => { if (!scrub.current) show(on); edges(); }, [on, us]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(edges); ro.observe(el);
    return () => ro.disconnect();
  }, [us.length >= 2]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { setUs([...(scroller.current?.querySelectorAll<HTMLElement>('[data-user]') ?? [])]); }, [version, scroller]);
  // read once per message list, not on every render: innerText lays the page out, and the rail redraws as you scroll
  const tips = useMemo(() => us.map(u => {
    const changed = edited(u);
    return { changed, label: clip(u.innerText.trim(), 60) + (changed ? ' (changed files)' : '') };
  }), [us]);
  useEffect(() => {
    const th = scroller.current; if (!th) return;
    const f = () => {
      // You read at 40% down the pane. Near either end of the thread that line slides to the end of the pane: down to
      // the top over the first 40% of a pane of scrolling, and to the bottom over the last 60%. So at the top the first
      // message is the one you read, at the bottom the last, even when it starts above or below 40%, and the ones in
      // between come on in turn rather than skipped. A thread that scrolls less than a pane slides the line from top to
      // bottom as it scrolls; one that doesn't scroll at all reads its last message (Josh, 2026-12-18).
      const h = th.clientHeight, max = th.scrollHeight - h, t = Math.max(0, Math.min(max, th.scrollTop));
      const frac = max <= 0 ? 1 : max <= h ? t / max : t < 0.4 * h ? t / h : t > max - 0.6 * h ? 1 - (max - t) / h : 0.4;
      const y = th.scrollTop + h * frac;
      // Messages are ordered in one column. Read live offsets (replies can grow) only along the search path.
      let lo = 0, hi = us.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (us[mid].offsetTop <= y) lo = mid; else hi = mid;
      }
      setOn(lo);
      // the thread moved: its tick comes back into view, also when it is the same tick (the rail was wheeled away from it)
      if (!scrub.current) show(lo);
    };
    f(); th.addEventListener('scroll', f, { passive: true });
    return () => th.removeEventListener('scroll', f);
  }, [us, scroller]);
  const marks = useMemo(() => <>
    {tips.map(({ label, changed }, i) => <button key={i} type="button" tabIndex={-1} className={cx(i === on && 'on', changed && 'changed')} aria-label={label} />)}
    <svg className="tk-bars" aria-hidden="true" width="30" height={tips.length * pitch}>
      {tips.map((_, i) => <rect key={i} className={cx(i === on && 'on')} y={i * pitch + (pitch - bar) / 2} height={bar} />)}
    </svg>
  </>, [tips, on, pitch, bar]);
  // Only the pointer and its neighbours change on a move. Beyond six ticks both weights round to zero.
  useLayoutEffect(() => {
    const rail = box.current, bars = rail?.lastElementChild;
    if (!rail || !bars || at < 0) return;
    const lit: CSSStyleDeclaration[] = [];
    for (let i = Math.max(0, Math.ceil(at - 6)); i < us.length && i <= at + 6; i++) {
      const d = i - at, w = Math.exp(-(d * d) / 3.5);
      for (const el of [rail.children[i], bars.children[i]]) {
        const style = (el as HTMLElement | SVGElement).style;
        style.setProperty('--w', w.toFixed(3)); style.setProperty('--c', (w ** 3).toFixed(3));
        lit.push(style);
      }
    }
    return () => { for (const s of lit) { s.removeProperty('--w'); s.removeProperty('--c'); } };
  }, [at, us]);
  if (us.length < 2) return null;
  // the preview beside the tick under the pointer, wherever the rail is scrolled
  const popTop = (t?: HTMLElement) => { const host = box.current?.offsetParent; if (!t || !host) return 0; return t.getBoundingClientRect().top - host.getBoundingClientRect().top - 12; };
  const reply = !away && us[hover] ? said(us[hover]) : null;
  const b = hover >= 0 ? box.current?.children[hover] as HTMLElement | undefined : undefined;
  return (
    <>
      <div style={grid} className={cx('ticks', away && 'away', ends.up && 'fade-up', ends.down && 'fade-down')} ref={box} aria-label="Your messages" onScroll={edges} onMouseMove={track} onMouseDown={press} onMouseLeave={() => { if (!scrub.current) setAt(-1); }}>
        {marks}
      </div>
      {!away && hover >= 0 && us[hover] && (
        <div className="tick-pop on" role="tooltip" style={{ top: Math.max(8, popTop(b)) }}>
          <b>{clip(us[hover].innerText.replace(/\s+/g, ' ').trim(), 150)}</b>
          {reply && <span>{clip(reply, 160)}</span>}
        </div>
      )}
    </>
  );
});
