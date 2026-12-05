// Mermaid diagrams (```mermaid fences) in chat replies and the Markdown Preview. The library loads on the first
// diagram, not with the app. A diagram draws in the app's own colours (the theme's tokens, read when it draws), and
// again when the theme changes. Each drawing is kept for the session, by theme and source.
import { useEffect, useState } from 'react';

export type Drawn = { svg: string; id: string } | { error: string };

type Lib = typeof import('mermaid')['default'];
let lib: Promise<Lib> | null = null;
/** Settled drawings, by theme and source: a block shown again (a re-render, a tab coming back) draws at once. */
const done = new Map<string, Drawn>();
const pending = new Map<string, Promise<Drawn>>();
const CAP = 200;
/** One drawing at a time: Mermaid's configuration (the theme) is global. */
let queue: Promise<unknown> = Promise.resolve();
let n = 0, inited = '';

export const isMermaid = (lang: string) => /^mermaid\b/i.test(lang.trim());
const theme = () => globalThis.document?.documentElement.dataset.theme === 'light' ? 'light' : 'dark';

/** A colour token, made solid over the page's background (Mermaid works out shades from it, so no alpha). */
function token(cs: CSSStyleDeclaration, name: string, over?: number[]): string {
  const v = cs.getPropertyValue(name).trim(), m = /^rgba?\(([^)]+)\)$/.exec(v);
  let rgb: number[], a = 1;
  if (m) { const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); rgb = p.slice(0, 3); a = p[3] ?? 1; }
  else if (/^#[0-9a-f]{6}$/i.test(v)) rgb = [1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16));
  else return v || '#888888';
  if (a < 1 && over) rgb = rgb.map((c, i) => c * a + over[i] * (1 - a));
  return '#' + rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
}

/** Mermaid's settings for the theme now: neutral boxes and hairlines on the code block's surface, the accents for
 *  charts' series. */
function config(): Parameters<Lib['initialize']>[0] {
  const cs = getComputedStyle(document.documentElement), dark = theme() === 'dark';
  const hex = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const bg2 = token(cs, '--bg-2'), base = hex(bg2), t = (name: string) => token(cs, name, base);
  const fg = t('--fg'), fg2 = t('--fg-2'), fg3 = t('--fg-3'), line = t('--line-2'), box = t('--bg'), soft = t('--hover');
  const accents = ['--blue', '--green', '--amber', '--violet', '--pink', '--claude', '--red', '--caution'].map(t);
  const series: Record<string, string> = {};
  accents.forEach((c, i) => { series[`pie${i + 1}`] = c; series[`cScale${i}`] = c; series[`git${i}`] = c; series[`cScaleLabel${i}`] = box; });
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    htmlLabels: false,
    theme: 'base',
    themeCSS: '* { filter: none !important; }',   // no drop shadows: flat, as the app's surfaces are
    fontFamily: cs.getPropertyValue('--sans').trim(),
    themeVariables: {
      darkMode: dark, background: bg2, fontSize: '13px', dropShadow: 'none', useGradient: false, radius: 6, fontFamily: cs.getPropertyValue('--sans').trim(),
      primaryColor: box, primaryTextColor: fg, primaryBorderColor: line, secondaryColor: soft, tertiaryColor: soft,
      lineColor: fg3, arrowheadColor: fg3, nodeBorder: line, mainBkg: box, textColor: fg, titleColor: fg, edgeLabelBackground: bg2,
      clusterBkg: soft, clusterBorder: line, noteBkgColor: box, noteTextColor: fg2, noteBorderColor: line,
      actorBkg: box, actorBorder: line, actorTextColor: fg, signalColor: fg3, signalTextColor: fg, labelBoxBkgColor: box, labelBoxBorderColor: line,
      pieStrokeColor: bg2, pieOuterStrokeColor: line, pieTitleTextColor: fg, pieSectionTextColor: box, pieLegendTextColor: fg,
      ...series,
    },
  };
}

/** Draw `code` (the inside of a mermaid fence) in the theme now. */
export function drawMermaid(code: string): Promise<Drawn> {
  const key = theme() + '\0' + code, hit = done.get(key) ?? pending.get(key);
  if (hit) return hit instanceof Promise ? hit : Promise.resolve(hit);
  const job = queue.then(async (): Promise<Drawn> => {
    const m = await (lib ??= import('mermaid').then(x => x.default));
    if (inited !== theme()) { m.initialize(config()); inited = theme(); }
    const id = `mmd-${++n}`;
    try { return { svg: (await m.render(id, code)).svg, id }; }
    catch (e) { document.getElementById(id)?.remove(); return { error: String((e as Error)?.message ?? e).split('\n')[0].replace(/:\s*$/, '') }; }
  }).then(d => {
    pending.delete(key); done.set(key, d);
    if (done.size > CAP) done.delete(done.keys().next().value!);
    return d;
  });
  queue = job;
  pending.set(key, job);
  return job;
}

/** A drawing already made for `code` in the theme now. */
export const drawnMermaid = (code: string): Drawn | undefined => done.get(theme() + '\0' + code);

/** The drawing's own ids (its styles and arrowheads refer to them), made unique to where it is shown: the same
 *  drawing in two places (two replies, a tab kept alive) would otherwise share them. */
export const ownIds = (d: { svg: string; id: string }) => d.svg.replaceAll(d.id, `${d.id}-${++n}`);

/** The drawing as an image the viewer (ui/Lightbox) can show large: sized by its viewBox, not the block's width. */
export function svgUrl(svg: string): string {
  const open = /<svg\b[^>]*>/.exec(svg)?.[0] ?? '<svg>', vb = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(open);
  const tag = open.replace(/\s(width|height|style)="[^"]*"/g, '').replace(/^<svg/, `<svg width="${vb?.[1] ?? 800}" height="${vb?.[2] ?? 600}"`);
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace(open, tag));
}

const watchers = new Set<() => void>();
let observing = false;
/** Call `fn` when the theme changes (a drawing is redrawn in the new colours). */
export function onRetheme(fn: () => void): () => void {
  if (!observing) {
    observing = true;
    new MutationObserver(() => { for (const w of watchers) w(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}

/** The drawing of `code` for a React view: null while it draws (the first time, and after a theme change). */
export function useMermaid(code: string, on = true): Drawn | null {
  const [, redraw] = useState(0);
  const [d, setD] = useState<{ code: string; d: Drawn } | null>(null);
  useEffect(() => onRetheme(() => redraw(x => x + 1)), []);
  const now = on ? drawnMermaid(code) : undefined;
  useEffect(() => {
    if (!on || now) return;
    let ok = true;
    void drawMermaid(code).then(x => ok && setD({ code, d: x }));
    return () => { ok = false; };
  });
  return now ?? (d?.code === code && on ? d.d : null);
}
