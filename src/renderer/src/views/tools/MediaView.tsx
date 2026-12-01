// Images and PDFs in the file view. The bytes come from the file's machine (over SSH as base64), up to MEDIA_CAP.
// An image sits centred on the pane's own background, fitted when it is larger than the pane and never blown up past
// 100% when it is smaller; a transparent one shows a faint checkerboard behind it. A PDF is drawn page by page with
// pdf.js, so it takes the app's keys and look rather than Chromium's viewer: pages near the screen are drawn (and far
// ones let go), each with pdf.js's text layer over it, so text selects like any reader's (with the Add to Chat bar)
// and `/` searches it. The header holds the zoom (and a PDF's page): − / + and the percentage, which goes back to Fit.
// Zooming is smooth: a pinch or ctrl-wheel resizes the layout under the pointer as it goes (the pages stretch) and the
// pages are drawn sharp again once it settles; keys and buttons glide to the next step about the middle of the pane.
// Keys: j k h l scroll, ctrl-d / ctrl-u half a page, gg / G the top and end, + - zoom, = fit, 0 actual size;
// in a PDF J / K go to the next / previous page, / ? n N search, and y copies the text selected with the mouse.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GlobalWorkerOptions, getDocument, TextLayer, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api } from '../../api';
import type { Mode } from '../../input/dispatcher';
import { canon } from '../../input/platform';
import { findAll, type Hit } from '../../input/readerkeys';
import { yank } from '../../input/register';
import { openCmdline } from '../../shell/overlays';
import { update } from '../../state/store';
import { cx, Icon, IconButton, Seg, Spinner } from '../../ui/primitives';
import type { ReaderSearch, Searchable } from '../../ui/search';
import { halfPage, nativeTarget, useSurface } from './surface';
import type { Ctx } from './repo';

GlobalWorkerOptions.workerSrc = workerUrl;   // the worker ships as its own file in the build
/** pdf.js's on-demand data (scripts/pdfjs-assets.mjs), beside the page: CJK maps, standard fonts, image decoders. */
// Absolute, since the worker reads them and it resolves a relative URL against its own file.
const here = (p: string) => new URL(`./pdfjs/${p}/`, document.baseURI).href;
const PDF_DATA = { cMapUrl: here('cmaps'), cMapPacked: true, standardFontDataUrl: here('standard_fonts'), wasmUrl: here('wasm'), iccUrl: here('iccs') };

export const MEDIA_CAP = 50 << 20;
const IMAGE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', svg: 'image/svg+xml' };
export type MediaKind = 'image' | 'svg' | 'pdf';
export function mediaKind(path: string): MediaKind | null {
  const ext = path.toLowerCase().split('.').pop() || '';
  return ext === 'pdf' ? 'pdf' : ext === 'svg' ? 'svg' : IMAGE[ext] ? 'image' : null;
}

/** A page's text as pdf.js lays it out: the items' strings in order, joined, and where each starts. */
interface PageText { text: string; starts: number[]; strs: string[] }
interface Media {
  key: string; loading: boolean; err?: string;
  url?: string; blob?: Blob; w?: number; h?: number;        // an image (its bytes, for copying)
  pdf?: PDFDocumentProxy; pages?: { w: number; h: number }[]; page: number;   // a PDF (sizes at 100%)
  texts?: (PageText | undefined)[];                         // each page's text, for search
  q: string; cur?: Hit;                                     // the search and the match the cursor is on
  zoom: 'fit' | number; fit: number; rs: number;           // rs: the scale the pages were last drawn at
  svg: 'preview' | 'source';
  /** Zoom to s (animated unless `now`), keeping `at` (a point on screen) where it is; the body sets it. */
  zoomTo?: (s: number | 'fit', at?: { x: number; y: number }, now?: boolean) => void;
}
const state = new Map<string, Media>();
export function mediaState(tabId: string, key: string): Media {
  let m = state.get(tabId);
  if (!m || m.key !== key) {
    if (m?.url) URL.revokeObjectURL(m.url);
    void m?.pdf?.loadingTask.destroy();
    m = { key, loading: false, page: 1, zoom: 'fit', fit: 1, rs: 0, q: '', svg: 'preview' };
    state.set(tabId, m);
  }
  return m;
}
/** The image on the system clipboard as a PNG (the one image type every app pastes): a PNG file as it is, any other
 *  image (an SVG, a JPEG…) drawn at its own size first. `svg` is the source, for an SVG shown as source (not loaded). */
export async function copyImage(tabId: string, svg?: string): Promise<void> {
  const m = state.get(tabId);
  const src = m?.blob ?? (svg != null ? new Blob([svg], { type: IMAGE.svg }) : null);
  if (!src) throw new Error('The image is still opening');
  const url = m?.blob ? m.url! : URL.createObjectURL(src);
  try {
    let png = src;
    if (src.type !== 'image/png') {
      const img = new Image(); img.src = url; await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || m?.w || 512; c.height = img.naturalHeight || m?.h || 512;
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      png = await new Promise<Blob>((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('Could not draw the image'))), 'image/png'));
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } finally { if (url !== m?.url) URL.revokeObjectURL(url); }
}

/** A PDF's text, every page (the pages search has not read yet are read now). */
export async function pdfText(tabId: string): Promise<string> {
  const m = state.get(tabId), pdf = m?.pdf;
  if (!pdf) throw new Error('The PDF is still opening');
  const out: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) out.push((m.texts?.[i - 1] ?? await pageText(pdf, i)).text.trimEnd());
  return out.join('\n\n');
}
async function pageText(pdf: PDFDocumentProxy, n: number): Promise<PageText> {
  const tc = await (await pdf.getPage(n)).getTextContent();
  const strs: string[] = [], starts: number[] = []; let text = '';
  for (const it of tc.items) if ('str' in it) { starts.push(text.length); strs.push(it.str); text += it.str + (it.hasEOL ? '\n' : ''); }
  return { text, starts, strs };
}

const scaleOf = (m: Media) => (m.zoom === 'fit' ? m.fit : m.zoom);
const MIN = 0.05, MAX = 8;
const STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
export const zoomStep = (s: number, d: 1 | -1) => (d > 0 ? STEPS.find(x => x > s + 1e-3) ?? MAX : [...STEPS].reverse().find(x => x < s - 1e-3) ?? STEPS[0]);
/** A wheel event's zoom factor: a pinch sends small steps, a mouse wheel notch a big one (taken as one step). */
export const wheelFactor = (dy: number, lines: boolean) => Math.exp(-Math.max(-24, Math.min(24, lines ? dy * 8 : dy)) / 100);

const sizeText = (n: number) => (n < 1 << 20 ? `${Math.round(n / 1024)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
const loadErr = (e: unknown, kind: MediaKind) => {
  const s = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
  const big = /too large: (\d+)/.exec(s);
  if (big) return `Too large to preview (${sizeText(+big[1])})`;
  if (/ENOENT|No such file/i.test(s)) return s;
  if (/password/i.test(s)) return 'This PDF is password protected';
  return kind === 'pdf' ? 'Not a PDF this viewer can read' : 'Not an image this viewer can read';
};
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The header's part: the page, the SVG switch, and the zoom. */
export function MediaHead({ m, kind }: { m: Media; kind: MediaKind }) {
  const s = scaleOf(m), to = (z: number | 'fit') => m.zoomTo?.(z);
  const showZoom = !m.err && !m.loading && (kind !== 'svg' || m.svg === 'preview') && (m.url || m.pdf);
  return (<>
    {kind === 'pdf' && m.pages && <span className="media-meta">Page {m.page} of {m.pages.length}</span>}
    {kind === 'svg' && <Seg text label="Preview or source" value={m.svg} onChange={x => { m.svg = x; update(); }}
      options={[{ v: 'preview', label: 'Preview' }, { v: 'source', label: 'Source' }]} />}
    {showZoom && <div className="zoomer" role="group" aria-label="Zoom">
      <IconButton icon="minus" small label="Zoom out" keys="-" disabled={s <= STEPS[0] + 1e-3} onClick={() => to(zoomStep(s, -1))} />
      <button type="button" className={cx('pct', m.zoom === 'fit' && 'fit')} title={m.zoom === 'fit' ? 'Fitted · 0 for actual size' : 'Back to fit (=)'}
        onMouseDown={e => e.preventDefault()} onClick={() => to(m.zoom === 'fit' ? 1 : 'fit')}>{Math.round(s * 100)}%</button>
      <IconButton icon="plus" small label="Zoom in" keys="+" disabled={s >= MAX - 1e-3} onClick={() => to(zoomStep(s, 1))} />
    </div>}
  </>);
}

interface BodyProps {
  tabId: string; focused: boolean; ctx: Ctx; path: string; kind: MediaKind; m: Media;
  /** The file view's search (`/` over a PDF's text) and its selection bar. */
  search: ReaderSearch; setReader: (r: Searchable) => void; onSel: (text: string | null) => void;
  /** Copy the image (y, mod-c), and the copy menu a right-click on it opens. */
  onCopy: () => void; onMenu: (at: DOMRect) => void;
}

/** The body: loads the bytes and draws the image or the pages. */
export function MediaBody({ tabId, focused, ctx, path, kind, m, search, setReader, onSel, onCopy, onMenu }: BodyProps) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const full = ctx.dir.replace(/[\\/]+$/, '') + '/' + path;

  // ---------- load ----------
  useEffect(() => {
    if (m.url || m.pdf || m.err || m.loading) return;
    m.loading = true;
    void api.fs.readBytes(ctx.machine, full, MEDIA_CAP).then(async b => {
      if (kind === 'pdf') {
        const pdf = await getDocument({ data: b, ...PDF_DATA }).promise;
        const pages = [];
        for (let i = 1; i <= pdf.numPages; i++) { const vp = (await pdf.getPage(i)).getViewport({ scale: 1 }); pages.push({ w: vp.width, h: vp.height }); }
        Object.assign(m, { pdf, pages, texts: [] });
        void loadTexts(m);
      } else {
        const blob = new Blob([b as BlobPart], { type: IMAGE[path.toLowerCase().split('.').pop()!] }), url = URL.createObjectURL(blob);
        const img = new Image(); img.src = url;
        try { await img.decode(); } catch (e) { URL.revokeObjectURL(url); throw e; }
        // an SVG without a size draws at 300 × 150; give it a page-like box instead
        Object.assign(m, { url, blob, w: img.naturalWidth || 512, h: img.naturalHeight || 512 });
      }
    }).catch(e => { m.err = loadErr(e, kind); })
      .finally(() => { m.loading = false; update(); });
  }, [m]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- fit: the image inside the pane (never above 100%), a PDF page to the pane's width ----------
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const fit = () => {
      const W = el.clientWidth - 48, H = el.clientHeight - 48;
      if (W <= 0 || H <= 0) return;
      const f = m.pages ? Math.min(1.5, W / Math.max(...m.pages.map(p => p.w))) : m.w ? Math.min(1, W / m.w!, H / m.h!) : 1;
      if (Math.abs(f - m.fit) > 1e-3) { m.fit = Math.max(MIN, f); if (m.zoom === 'fit') update(); }
    };
    fit(); const ro = new ResizeObserver(fit); ro.observe(el); return () => ro.disconnect();
  }, [m, m.url, m.pages]);

  // ---------- zoom about a point: the content under it stays under it ----------
  // A pinch sends a wheel event a frame, so the zoom goes straight to the DOM (the stack's scale variable, or the
  // image's size, and the header's percentage) and the app re-renders once it settles.
  const anim = useRef(0), settle = useRef(0);
  const setScale = (z: number | 'fit', at?: { x: number; y: number }) => {
    const el = box.current, c = content.current; if (!el || !c) return;
    const r = el.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const x = at?.x ?? r.left + r.width / 2, y = at?.y ?? r.top + Math.min(r.height / 2, cr.bottom - r.top);
    const fx = (x - cr.left) / cr.width, fy = (y - cr.top) / cr.height;
    m.zoom = typeof z === 'number' ? Math.min(MAX, Math.max(MIN, z)) : z;
    const s = scaleOf(m);
    if (m.pages) { c.style.setProperty('--total-scale-factor', String(s)); c.style.setProperty('--scale-factor', String(s)); }
    else { c.style.width = `${m.w! * s}px`; c.style.height = `${m.h! * s}px`; }
    el.classList.toggle('px', s > 2);
    const pct = el.closest('.file-v')?.querySelector('.zoomer .pct');
    if (pct) { pct.textContent = `${Math.round(s * 100)}%`; pct.classList.toggle('fit', m.zoom === 'fit'); }
    const nr = c.getBoundingClientRect();
    el.scrollLeft += nr.left + fx * nr.width - x;
    el.scrollTop += nr.top + fy * nr.height - y;
    el.classList.add('zooming');
    clearTimeout(settle.current); settle.current = window.setTimeout(() => { el.classList.remove('zooming'); update(); }, 120);
  };
  m.zoomTo = (z, at, now) => {
    cancelAnimationFrame(anim.current);
    const s0 = scaleOf(m), s1 = z === 'fit' ? m.fit : z;
    if (now || reduced() || Math.abs(s1 - s0) < 1e-3) { setScale(z, at); return; }
    const t0 = performance.now(), D = 140;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / D), e = 1 - (1 - k) ** 3;
      setScale(k < 1 ? s0 * Math.pow(s1 / s0, e) : z, at);
      if (k < 1) anim.current = requestAnimationFrame(tick);
    };
    anim.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => { cancelAnimationFrame(anim.current); clearTimeout(settle.current); }, []);
  const s = scaleOf(m);
  // draw the pages sharp again once the zoom settles
  useEffect(() => {
    if (!m.pdf || Math.abs(m.rs - s) < 1e-3) return;
    const t = setTimeout(() => { m.rs = s; update(); }, m.rs ? 60 : 0);
    return () => clearTimeout(t);
  }, [s, m.pdf]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- ctrl-wheel / pinch ----------
  useEffect(() => {
    const el = box.current; if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault(); cancelAnimationFrame(anim.current);
      setScale(scaleOf(m) * wheelFactor(e.deltaY, e.deltaMode === 1), { x: e.clientX, y: e.clientY });
    };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- drag to pan an image larger than the pane (a PDF's drag selects text) ----------
  const drag = (e: React.PointerEvent) => {
    const el = box.current; if (!el || e.button !== 0 || kind === 'pdf' || (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)) return;
    const x = e.clientX, y = e.clientY, l = el.scrollLeft, t = el.scrollTop;
    el.classList.add('grabbing');
    const mv = (ev: PointerEvent) => { el.scrollLeft = l - (ev.clientX - x); el.scrollTop = t - (ev.clientY - y); };
    const up = () => { el.classList.remove('grabbing'); window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };
  // a mouse selection in a PDF's text: the Add to Chat bar, as in any reader
  const mouseUp = () => {
    if (kind !== 'pdf') return;
    setTimeout(() => {
      const g = getSelection(), n = g?.anchorNode;
      onSel(g && !g.isCollapsed && n && box.current?.contains(n) ? g.toString() : null);
    });
  };

  // ---------- pages: which is in view, going to one ----------
  const pageEls = () => [...(box.current?.querySelectorAll<HTMLElement>('.pdf-page') || [])];
  const onScroll = () => {
    const el = box.current; if (!el || !m.pages) return;
    const mid = el.scrollTop + el.clientHeight / 3, ps = pageEls();
    const i = ps.findIndex(p => p.offsetTop + p.offsetHeight > mid);
    const n = i < 0 ? ps.length : i + 1;
    if (n !== m.page) { m.page = n; update(); }
  };
  const toPage = (n: number, smooth = true) => {
    const el = box.current, p = pageEls()[n - 1];
    if (el && p) el.scrollTo({ top: p.offsetTop - 16, behavior: smooth && !reduced() ? 'smooth' : 'auto' });
  };

  // ---------- search: / ? n N over the pages' text (ui/search.tsx) ----------
  if (kind === 'pdf') setReader({
    items: () => (m.pages || []).map((_, i) => m.texts?.[i]?.text ?? ''),
    at: () => (m.cur && m.cur.i === m.page - 1 ? m.cur : { i: m.page - 1, o: 0 }),
    go: h => {
      m.cur = h; update();
      const el = box.current, p = pageEls()[h.i]; if (!el || !p) return;
      const show = () => {
        const mk = p.querySelector<HTMLElement>('mark.now');
        if (mk) { const r = mk.getBoundingClientRect(), br = el.getBoundingClientRect(); el.scrollBy({ top: r.top - br.top - el.clientHeight / 3, left: r.left < br.left || r.right > br.right ? r.left - br.left - 40 : 0 }); return true; }
        return false;
      };
      if (!show()) { toPage(h.i + 1, false); requestAnimationFrame(() => requestAnimationFrame(() => { show(); })); }
    },
    paint: q => { m.q = q; if (!q) m.cur = undefined; update(); },
    anchor: () => box.current?.getBoundingClientRect() ?? null,
    num: h => h.i + 1,
  });

  // the matches, by page
  const ntext = m.texts?.filter(Boolean).length ?? 0;
  const hitsBy = useMemo(() => {
    const by = new Map<number, Hit[]>();
    if (m.q && m.texts) for (const h of findAll(m.texts.map(t => t?.text ?? ''), m.q)) (by.get(h.i) || by.set(h.i, []).get(h.i)!).push(h);
    return by;
  }, [m.q, ntext, m.texts]);

  // ---------- keys ----------
  const g = useRef(0);
  useSurface(tabId, focused, {
    mode: (): Mode => 'NORMAL',
    key: k => {
      const el = box.current;
      if (nativeTarget() && (k === 'enter' || k === 'space')) return false;
      if (k === ':') { openCmdline(); return true; }
      if (!el) return k.length === 1;
      if (kind !== 'pdf' && (k === 'y' || k === canon('mod-c'))) { onCopy(); return true; }
      if (kind === 'pdf') {
        if (k === '/' || k === '?' || ((k === 'n' || k === 'N') && search.active)) return search.key(k, 1);
        if (k === 'n' || k === 'N') { search.next(1); return true; }
        const sel = getSelection();
        if (k === 'y' && sel && !sel.isCollapsed && el.contains(sel.anchorNode)) { yank(sel.toString()); sel.removeAllRanges(); onSel(null); return true; }
        if (k === 'esc') { const had = search.clear(); if (getSelection()?.isCollapsed === false) { getSelection()!.removeAllRanges(); onSel(null); return true; } return had; }
      }
      const by = (x: number, y: number) => el.scrollBy({ left: x, top: y, behavior: reduced() ? 'auto' : 'smooth' });
      const gg = g.current && Date.now() - g.current < 600; g.current = 0;
      switch (k) {
        case 'j': case 'down': by(0, 60); return true;
        case 'k': case 'up': by(0, -60); return true;
        case 'h': case 'left': by(-60, 0); return true;
        case 'l': case 'right': by(60, 0); return true;
        case 'ctrl-d': case 'pagedown': by(0, halfPage(el, 1)); return true;
        case 'ctrl-u': case 'pageup': by(0, -halfPage(el, 1)); return true;
        case 'g': if (gg) el.scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }); else g.current = Date.now(); return true;
        case 'G': el.scrollTo({ top: el.scrollHeight, behavior: reduced() ? 'auto' : 'smooth' }); return true;
        case '+': m.zoomTo?.(zoomStep(s, 1)); return true;
        case '-': m.zoomTo?.(zoomStep(s, -1)); return true;
        case '=': m.zoomTo?.('fit'); return true;
        case '0': m.zoomTo?.(1); return true;
        case 'J': if (m.pages) toPage(Math.min(m.pages.length, m.page + 1)); return true;
        case 'K': if (m.pages) toPage(Math.max(1, m.page - 1)); return true;
      }
      return k.length === 1;
    },
  });

  if (m.err) return <div className="r-empty bin"><Icon name="file" size="xl" /><span>{m.err}</span></div>;
  if (m.loading || (!m.url && !m.pdf)) return <div className="r-empty"><Spinner label="Opening" /></div>;
  return (
    <div ref={box} className={cx('media', kind === 'pdf' ? 'pdf' : 'img', s > 2 && 'px')} data-read onPointerDown={drag} onMouseUp={mouseUp} onScroll={onScroll}>
      {m.pdf && m.pages
        // the zoom is one CSS variable on the stack, so a pinch re-lays the pages without re-rendering each one
        ? <div ref={content} className="pdf-pages" style={{ '--total-scale-factor': s, '--scale-factor': s } as React.CSSProperties}>{m.pages.map((p, i) => (
            <PdfPage key={i} root={box} pdf={m.pdf!} n={i + 1} w={p.w} h={p.h} rs={m.rs || s} text={m.texts?.[i]}
              hits={hitsBy.get(i) ?? NONE} cur={m.cur?.i === i ? m.cur : undefined} />))}</div>
        : <div ref={content} className="frame" style={{ width: m.w! * s, height: m.h! * s }}
            onContextMenu={e => { e.preventDefault(); onMenu(new DOMRect(e.clientX, e.clientY, 0, 0)); }}><img src={m.url} alt="" draggable={false} /></div>}
    </div>
  );
}

/** Every page's text, for search: in the background, page by page, so a long PDF opens at once. */
async function loadTexts(m: Media) {
  const pdf = m.pdf!;
  for (let i = 1; i <= pdf.numPages; i++) {
    if (m.pdf !== pdf) return;
    try { m.texts![i - 1] = await pageText(pdf, i); } catch { m.texts![i - 1] = { text: '', starts: [], strs: [] }; }
    if (m.q) update();
  }
}

/** pdf.js's own limit on a canvas: past it a page draws at less than full sharpness (the layout still zooms). */
const MAX_PX = 2 ** 24;

/** One page: drawn when it comes near the screen and again after a zoom settles, let go when far away. Its text
 *  layer sits over it (positioned in pdf.js's own units, scaled by --total-scale-factor), with matches marked. */
const NONE: Hit[] = [];
const PdfPage = memo(function PdfPage({ root, pdf, n, w, h, rs, text, hits, cur }: {
  root: React.RefObject<HTMLDivElement | null>; pdf: PDFDocumentProxy; n: number; w: number; h: number; rs: number;
  text?: PageText; hits: Hit[]; cur?: Hit;
}) {
  const el = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const near = useRef(false);
  const drawn = useRef(0);
  const spans = useRef<HTMLElement[] | null>(null);
  const bump = useBump();

  // near the screen or not
  useEffect(() => {
    const io = new IntersectionObserver(es => {
      const was = near.current; near.current = es[es.length - 1].isIntersecting;
      if (was !== near.current) bump();
    }, { root: root.current, rootMargin: '150% 0px' });
    io.observe(el.current!); return () => io.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the canvas: drawn off screen, then swapped in, so a redraw never flashes blank
  useEffect(() => {
    const box = el.current!;
    if (!near.current) { box.querySelector('canvas')?.remove(); drawn.current = 0; return; }
    if (Math.abs(drawn.current - rs) < 1e-3) return;
    let task: { cancel(): void; promise: Promise<void> } | null = null, gone = false;
    void (async () => {
      const page = await pdf.getPage(n); if (gone) return;
      const dpr = window.devicePixelRatio || 1;
      const k = Math.min(rs * dpr, Math.sqrt(MAX_PX / (w * h)));
      const vp = page.getViewport({ scale: k }), c = document.createElement('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      task = page.render({ canvas: c, viewport: vp });
      try { await task.promise; } catch { return; }
      if (gone) return;
      const old = box.querySelector('canvas');
      if (old) old.replaceWith(c); else box.prepend(c);
      drawn.current = rs;
    })();
    return () => { gone = true; task?.cancel(); };
  });

  // the text layer, built once the page is near
  useEffect(() => {
    if (!near.current || spans.current || !layer.current) return;
    let tl: TextLayer | null = null, gone = false;
    void (async () => {
      const page = await pdf.getPage(n); if (gone) return;
      tl = new TextLayer({ textContentSource: page.streamTextContent(), container: layer.current!, viewport: page.getViewport({ scale: 1 }) });
      try { await tl.render(); } catch { return; }
      if (!gone) { spans.current = tl.textDivs; bump(); }
    })();
    return () => { gone = true; tl?.cancel(); };
  });

  // marks: each match split over the item spans it covers
  useEffect(() => {
    const ss = spans.current; if (!ss || !text) return;
    const by = new Map<number, [number, number, boolean][]>();
    for (const hit of hits) {
      const now = !!cur && cur.o === hit.o;
      for (let k = 0; k < text.starts.length; k++) {
        const a = text.starts[k], b = a + text.strs[k].length;
        if (b <= hit.o || a >= hit.o + hit.len) continue;
        (by.get(k) || by.set(k, []).get(k)!).push([Math.max(hit.o, a) - a, Math.min(hit.o + hit.len, b) - a, now]);
      }
    }
    ss.forEach((sp, k) => {
      const rs = by.get(k), str = text.strs[k];
      if (!rs) { if (sp.childElementCount) sp.textContent = str; return; }
      sp.textContent = '';
      let at = 0;
      for (const [a, b, now] of rs) {
        if (a > at) sp.append(str.slice(at, a));
        const mk = document.createElement('mark'); mk.className = now ? 'now' : ''; mk.textContent = str.slice(a, b); sp.append(mk);
        at = b;
      }
      if (at < str.length) sp.append(str.slice(at));
    });
  });

  return (
    <div ref={el} className="pdf-page" data-page={n} style={{ width: `calc(var(--total-scale-factor) * ${w}px)`, height: `calc(var(--total-scale-factor) * ${h}px)` }}>
      <div ref={layer} className="textLayer" />
    </div>
  );
});

/** Draw again (a page coming near, its text layer ready). */
function useBump() { const [, set] = useState(0); return () => set(x => x + 1); }
