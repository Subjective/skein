// Images and PDFs in the file view. The bytes come from the file's machine (over SSH as base64), up to MEDIA_CAP.
// An image sits centred on the pane's own background, fitted when it is larger than the pane and never blown up past
// 100% when it is smaller; a transparent one shows a faint checkerboard behind it. A PDF is drawn page by page with
// pdf.js, so it takes the app's keys and look rather than Chromium's viewer. The header says what it is (pixels and
// size, or the page) and holds the zoom: − / + and the percentage, which goes back to Fit.
// Keys: j k h l scroll, ctrl-d / ctrl-u half a page, gg / G the top and end, + - zoom, = fit, 0 actual size;
// in a PDF J / K go to the next / previous page. Ctrl-wheel or a pinch zooms where the pointer is.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api } from '../../api';
import type { Mode } from '../../input/dispatcher';
import { update } from '../../state/store';
import { cx, Icon, IconButton, Seg, Spinner } from '../../ui/primitives';
import { halfPage, nativeTarget, useSurface } from './surface';
import type { Ctx } from './repo';

GlobalWorkerOptions.workerSrc = workerUrl;   // the worker ships as its own file in the build

export const MEDIA_CAP = 50 << 20;
const IMAGE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', svg: 'image/svg+xml' };
export type MediaKind = 'image' | 'svg' | 'pdf';
export function mediaKind(path: string): MediaKind | null {
  const ext = path.toLowerCase().split('.').pop() || '';
  return ext === 'pdf' ? 'pdf' : ext === 'svg' ? 'svg' : IMAGE[ext] ? 'image' : null;
}

interface Media {
  key: string; loading: boolean; err?: string; bytes?: number;
  url?: string; w?: number; h?: number;                     // an image
  pdf?: PDFDocumentProxy; pages?: { w: number; h: number }[]; page: number;   // a PDF (sizes at 100%)
  zoom: 'fit' | number; fit: number; svg: 'preview' | 'source';
}
const state = new Map<string, Media>();
export function mediaState(tabId: string, key: string): Media {
  let m = state.get(tabId);
  if (!m || m.key !== key) {
    if (m?.url) URL.revokeObjectURL(m.url);
    void m?.pdf?.loadingTask.destroy();
    m = { key, loading: false, page: 1, zoom: 'fit', fit: 1, svg: 'preview' };
    state.set(tabId, m);
  }
  return m;
}
const scaleOf = (m: Media) => (m.zoom === 'fit' ? m.fit : m.zoom);
const STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
const step = (s: number, d: 1 | -1) => (d > 0 ? STEPS.find(x => x > s + 1e-3) ?? STEPS[STEPS.length - 1] : [...STEPS].reverse().find(x => x < s - 1e-3) ?? STEPS[0]);

export const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${Math.round(n / 1024)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
const loadErr = (e: unknown) => {
  const s = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
  const big = /too large: (\d+)/.exec(s);
  return big ? `Too large to preview (${sizeText(+big[1])})` : s;
};

/** The header's part: what the file is, the SVG switch, and the zoom. */
export function MediaHead({ m, kind }: { m: Media; kind: MediaKind }) {
  const s = scaleOf(m), set = (z: Media['zoom']) => { m.zoom = z; update(); };
  const showZoom = !m.err && !m.loading && (kind !== 'svg' || m.svg === 'preview') && (m.url || m.pdf);
  const meta = kind === 'pdf' ? (m.pages ? `Page ${m.page} of ${m.pages.length}` : '')
    : m.w ? `${m.w} × ${m.h}${m.bytes ? ` · ${sizeText(m.bytes)}` : ''}` : '';
  return (<>
    {meta && <span className="media-meta">{meta}</span>}
    {kind === 'svg' && <Seg text label="Preview or source" value={m.svg} onChange={x => { m.svg = x; update(); }}
      options={[{ v: 'preview', label: 'Preview' }, { v: 'source', label: 'Source' }]} />}
    {showZoom && <div className="zoomer" role="group" aria-label="Zoom">
      <IconButton icon="minus" small label="Zoom out" keys="-" onClick={() => set(step(s, -1))} />
      <button type="button" className={cx('pct', m.zoom === 'fit' && 'fit')} title={m.zoom === 'fit' ? 'Fitted · 0 for actual size' : 'Back to fit (=)'}
        onMouseDown={e => e.preventDefault()} onClick={() => set(m.zoom === 'fit' ? 1 : 'fit')}>{Math.round(s * 100)}%</button>
      <IconButton icon="plus" small label="Zoom in" keys="+" onClick={() => set(step(s, 1))} />
    </div>}
  </>);
}

/** The body: loads the bytes and draws the image or the pages. `folder` is the file view's - key. */
export function MediaBody({ tabId, focused, ctx, path, kind, m, folder }: { tabId: string; focused: boolean; ctx: Ctx; path: string; kind: MediaKind; m: Media; folder: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const full = ctx.dir.replace(/[\\/]+$/, '') + '/' + path;

  // ---------- load ----------
  useEffect(() => {
    if (m.url || m.pdf || m.err || m.loading) return;
    m.loading = true;
    void api.fs.readBytes(ctx.machine, full, MEDIA_CAP).then(async b => {
      m.bytes = b.byteLength;
      if (kind === 'pdf') {
        const pdf = await getDocument({ data: b }).promise;
        const pages = [];
        for (let i = 1; i <= pdf.numPages; i++) { const vp = (await pdf.getPage(i)).getViewport({ scale: 1 }); pages.push({ w: vp.width, h: vp.height }); }
        Object.assign(m, { pdf, pages });
      } else {
        const url = URL.createObjectURL(new Blob([b as BlobPart], { type: IMAGE[path.toLowerCase().split('.').pop()!] }));
        const img = new Image(); img.src = url; await img.decode();
        Object.assign(m, { url, w: img.naturalWidth, h: img.naturalHeight });
      }
    }).catch(e => { m.err = kind === 'pdf' && !String(e).includes('too large') && !/ENOENT|No such/.test(String(e)) ? 'Not a PDF this viewer can read' : loadErr(e); })
      .finally(() => { m.loading = false; update(); });
  }, [m]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- fit: the image inside the pane (never above 100%), a PDF page to the pane's width ----------
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const fit = () => {
      const W = el.clientWidth - 48, H = el.clientHeight - 48;
      const f = m.pages ? Math.min(1.5, W / Math.max(...m.pages.map(p => p.w))) : m.w ? Math.min(1, W / m.w!, H / m.h!) : 1;
      if (Math.abs(f - m.fit) > 1e-3) { m.fit = Math.max(0.05, f); update(); }
    };
    fit(); const ro = new ResizeObserver(fit); ro.observe(el); return () => ro.disconnect();
  }, [m, m.url, m.pages]);

  // ---------- ctrl-wheel / pinch: zoom about the pointer ----------
  useEffect(() => {
    const el = box.current; if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const s0 = scaleOf(m), s1 = Math.min(8, Math.max(0.05, s0 * Math.exp(-e.deltaY / 200)));
      const r = el.getBoundingClientRect(), px = e.clientX - r.left + el.scrollLeft, py = e.clientY - r.top + el.scrollTop;
      m.zoom = s1; update();
      requestAnimationFrame(() => { el.scrollLeft = px * s1 / s0 - (e.clientX - r.left); el.scrollTop = py * s1 / s0 - (e.clientY - r.top); });
    };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  }, [m]);

  // ---------- drag to pan, when the content is larger than the pane ----------
  const drag = (e: React.PointerEvent) => {
    const el = box.current; if (!el || e.button !== 0 || (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight) || kind === 'pdf') return;
    const x = e.clientX, y = e.clientY, l = el.scrollLeft, t = el.scrollTop;
    el.classList.add('grabbing');
    const mv = (ev: PointerEvent) => { el.scrollLeft = l - (ev.clientX - x); el.scrollTop = t - (ev.clientY - y); };
    const up = () => { el.classList.remove('grabbing'); window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };

  // ---------- which page is in view ----------
  const onScroll = () => {
    const el = box.current; if (!el || !m.pages) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    const ps = [...el.querySelectorAll<HTMLElement>('.pdf-page')];
    const i = ps.findIndex(p => p.offsetTop + p.offsetHeight > mid);
    const n = i < 0 ? ps.length : i + 1;
    if (n !== m.page) { m.page = n; update(); }
  };
  const toPage = (n: number) => {
    const el = box.current, p = el?.querySelectorAll<HTMLElement>('.pdf-page')[n - 1];
    if (el && p) el.scrollTo({ top: p.offsetTop - 16, behavior: 'smooth' });
  };

  // ---------- keys ----------
  const g = useRef(0);
  useSurface(tabId, focused, {
    mode: (): Mode => 'NORMAL',
    key: k => {
      const el = box.current;
      if (nativeTarget() && (k === 'enter' || k === 'space')) return false;
      if (k === '-' && !el) { folder(); return true; }
      if (!el) return k.length === 1;
      const by = (x: number, y: number) => el.scrollBy({ left: x, top: y, behavior: 'smooth' });
      const s = scaleOf(m), set = (z: Media['zoom']) => { m.zoom = z; update(); };
      const gg = g.current && Date.now() - g.current < 600; g.current = 0;
      switch (k) {
        case 'j': case 'down': by(0, 60); return true;
        case 'k': case 'up': by(0, -60); return true;
        case 'h': case 'left': by(-60, 0); return true;
        case 'l': case 'right': by(60, 0); return true;
        case 'ctrl-d': by(0, halfPage(el, 1)); return true;
        case 'ctrl-u': by(0, -halfPage(el, 1)); return true;
        case 'g': if (gg) el.scrollTo({ top: 0, behavior: 'smooth' }); else g.current = Date.now(); return true;
        case 'G': el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); return true;
        case '+': set(step(s, 1)); return true;
        case '-': set(step(s, -1)); return true;
        case '=': set('fit'); return true;
        case '0': set(1); return true;
        case 'J': if (m.pages) toPage(Math.min(m.pages.length, m.page + 1)); return true;
        case 'K': if (m.pages) toPage(Math.max(1, m.page - 1)); return true;
      }
      return k.length === 1;
    },
  });

  if (m.err) return <div className="r-empty bin"><Icon name="file" size="xl" /><span>{m.err}</span></div>;
  if (m.loading || (!m.url && !m.pdf)) return <div className="r-empty"><Spinner label="Opening" /></div>;
  const s = scaleOf(m);
  return (
    <div ref={box} className={cx('media', kind === 'pdf' ? 'pdf' : 'img', s > 2 && 'px')} data-read onPointerDown={drag} onScroll={onScroll}>
      {m.pdf && m.pages
        ? <div className="pdf-pages">{m.pages.map((p, i) => <PdfPage key={i} pdf={m.pdf!} n={i + 1} w={p.w * s} h={p.h * s} scale={s} />)}</div>
        : <div className="frame" style={{ width: m.w! * s, height: m.h! * s }}><img src={m.url} alt="" draggable={false} /></div>}
    </div>
  );
}

/** One page, drawn when it comes near the screen and again after a zoom settles. */
function PdfPage({ pdf, n, w, h, scale }: { pdf: PDFDocumentProxy; n: number; w: number; h: number; scale: number }) {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = cv.current; if (!c) return;
    let task: { cancel(): void; promise: Promise<void> } | null = null, gone = false;
    const draw = async () => {
      const page = await pdf.getPage(n); if (gone) return;
      const dpr = window.devicePixelRatio || 1, vp = page.getViewport({ scale: scale * dpr });
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      task = page.render({ canvas: c, viewport: vp });
      await task.promise.catch(() => {});
    };
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); void draw(); } }, { rootMargin: '600px' });
    const t = setTimeout(() => io.observe(c), 80);
    return () => { gone = true; clearTimeout(t); io.disconnect(); task?.cancel(); };
  }, [pdf, n, scale]);
  return <div className="pdf-page" style={{ width: w, height: h }}><canvas ref={cv} /></div>;
}
