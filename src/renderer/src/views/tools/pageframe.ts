// A web page inside a view: an Electron <webview> in the app (main strips its preload, sandboxes it and gives it a
// session of its own), an <iframe> in a plain browser (dev:web, UI tests). The Browser tab (BrowserView.tsx) and an
// HTML file's Preview (HtmlView.tsx) host one. While the page has the keyboard, main keeps Skein's own keys back from
// it (before-input-event) and sends them here, to whoever hosts that page.
import { api, inElectron } from '../../api';
import type { KeyLike } from '../../input/keys';
import { loadError } from './netErrors';
import { BRIDGE_MARK, type BridgeRequest } from '../../../../shared/pageBridge';
import { ANNOTATE_JS, type AnnCommand, type AnnEvent } from '../../../../shared/pageAnnotate';

/** What a page host can do: a <webview> in the app, an <iframe> in a plain browser. */
export interface Frame {
  el: HTMLElement;
  load(url: string): void;
  back(): void;
  forward(): void;
  reload(): void;
  stop(): void;
  canBack(): boolean;
  canForward(): boolean;
  focus(): void;
  scroll(js: string): void;
  /** the page's webContents id (webview), for keys main sends back */
  contents(): number | null;
  /** Hand the skein bridge its state (shared/pageBridge): a page Skein serves has the bridge; others ignore it. */
  push(state: unknown): void;
  /** Annotating (shared/pageAnnotate): a command to the page, which gets the script first if it lacks it. */
  ann(c: AnnCommand): void;
  /** A picture of part of the page (its viewport's CSS pixels), as a data: URL; null where the host can't take one. */
  shot(r: { x: number; y: number; w: number; h: number }): Promise<string | null>;
  dispose(): void;
}

export interface Events { nav(url: string): void; title(t: string): void; loading(on: boolean): void; fail(text: string, url: string): void; focus(): void; key(e: KeyLike): boolean;
  /** A request from the page's skein bridge (only an HTML preview passes this). */ bridge?(r: BridgeRequest): void;
  /** What annotating picked in the page (any page: a Browser tab's too). */ ann?(e: AnnEvent): void }

/** A request from a page: annotating's to `ann`, the bridge's (if this host serves one) to `bridge`. */
function hear(ev: Events, r: BridgeRequest) {
  if ('ann' in r) ev.ann?.(r.ann);
  else ev.bridge?.(r);
}

/** A click into a page never reaches the window (it goes to the page's own process), but the window loses the
 *  focus to the frame: that is how a click into the page is noticed. */
function onClickIn(el: HTMLElement, ev: Events) {
  const blur = () => setTimeout(() => { if (document.activeElement === el) ev.focus(); }, 0);
  window.addEventListener('blur', blur);
  return () => window.removeEventListener('blur', blur);
}

export function webviewFrame(ev: Events, partition = 'persist:skein-browser'): Frame {
  const wv = document.createElement('webview') as HTMLElement & {
    src: string; loadURL(u: string): Promise<void>; goBack(): void; goForward(): void; reload(): void; stop(): void;
    canGoBack(): boolean; canGoForward(): boolean; getWebContentsId(): number; executeJavaScript(js: string): Promise<unknown>;
    capturePage(r?: { x: number; y: number; width: number; height: number }): Promise<{ toDataURL(): string; isEmpty(): boolean }>;
  };
  let ready = false;
  // the bridge says hello from the page's <head>, before dom-ready: its state waits for dom-ready, then goes in
  let early: string | null = null;
  wv.setAttribute('partition', partition);   // main checks it against the address (will-attach-webview)
  wv.addEventListener('dom-ready', () => { ready = true; if (early) { const js = early; early = null; void wv.executeJavaScript(js).catch(() => {}); } });
  wv.addEventListener('did-start-navigation', e => { if (!(e as unknown as { isInPlace: boolean; isMainFrame: boolean }).isInPlace) ready = false; });
  // loading starts with a navigation to another document: a same-document one (pushState, replaceState, a #hash)
  // fires did-start-loading too, but a browser shows no spinner for it (a page that replaceStates as it scrolls
  // redrew the whole app twice per step)
  wv.addEventListener('did-start-navigation', e => { if (!(e as unknown as { isInPlace: boolean }).isInPlace) ev.loading(true); });
  wv.addEventListener('did-stop-loading', () => ev.loading(false));
  // a page can change its address many times a second (replaceState as it scrolls, a map's hash): the first change
  // shows at once, the ones after it at most every 100 ms, and the last one always
  let next: string | null = null, held = false;
  const inPage = (u: string) => {
    if (held) { next = u; return; }
    ev.nav(u);
    held = true;
    setTimeout(() => { held = false; if (next !== null) { const n = next; next = null; inPage(n); } }, 100);
  };
  wv.addEventListener('did-navigate', e => { next = null; ev.nav((e as unknown as { url: string }).url); });
  wv.addEventListener('did-navigate-in-page', e => { const x = e as unknown as { url: string; isMainFrame: boolean }; if (x.isMainFrame) inPage(x.url); });
  wv.addEventListener('page-title-updated', e => ev.title((e as unknown as { title: string }).title));
  wv.addEventListener('did-fail-load', e => {
    const x = e as unknown as { errorCode: number; errorDescription: string; validatedURL: string; isMainFrame: boolean };
    if (x.isMainFrame && x.errorCode !== -3) ev.fail(loadError(x.errorDescription), x.validatedURL);
  });
  const off = onClickIn(wv, ev);
  // a press on one of Skein's own fields while the page has the keys: on Windows the page keeps them (the click
  // reaches the field, the keys still go to the page) unless the webview lets go first
  const away = (e: MouseEvent) => { if (document.activeElement === wv && !wv.contains(e.target as Node)) wv.blur(); };
  document.addEventListener('mousedown', away, true);
  // the bridge's requests are console lines with its marker (the page has no other way out of its sandbox); any page
  // may write one, so a page without the bridge (a Browser tab's) is heard only for annotating
  wv.addEventListener('console-message', e => {
    const m = (e as unknown as { message: string }).message;
    if (typeof m === 'string' && m.startsWith(BRIDGE_MARK)) try { hear(ev, JSON.parse(m.slice(BRIDGE_MARK.length)) as BridgeRequest); } catch { /* not ours */ }
  });
  const safe = (f: () => void) => { if (ready) try { f(); } catch { /* not attached yet */ } };
  return {
    el: wv,
    load: u => { if (ready) void wv.loadURL(u).catch(() => {}); else wv.src = u; },
    back: () => safe(() => wv.goBack()),
    forward: () => safe(() => wv.goForward()),
    reload: () => safe(() => wv.reload()),
    stop: () => safe(() => wv.stop()),
    canBack: () => { try { return ready && wv.canGoBack(); } catch { return false; } },
    canForward: () => { try { return ready && wv.canGoForward(); } catch { return false; } },
    focus: () => wv.focus(),
    scroll: js => safe(() => void wv.executeJavaScript(js).catch(() => {})),
    contents: () => { try { return ready ? wv.getWebContentsId() : null; } catch { return null; } },
    push: st => {
      const js = `window.__skeinPush && window.__skeinPush(${JSON.stringify(st)})`;
      if (ready) safe(() => void wv.executeJavaScript(js).catch(() => {})); else early = js;
    },
    ann: c => safe(() => void wv.executeJavaScript(`${ANNOTATE_JS};window.__skeinAnn(${JSON.stringify(c)})`).catch(() => {})),
    shot: async r => {
      if (!ready) return null;
      try {
        const img = await wv.capturePage({ x: Math.max(0, Math.floor(r.x)), y: Math.max(0, Math.floor(r.y)), width: Math.ceil(r.w), height: Math.ceil(r.h) });
        return img.isEmpty() ? null : img.toDataURL();
      } catch { return null; }
    },
    dispose: () => { off(); document.removeEventListener('mousedown', away, true); wv.remove(); },
  };
}

/** The plain-browser stand-in. It keeps its own history (a cross-origin frame's is out of reach); a same-origin
 *  page (what UI tests serve) also reports its title, in-page navigation and Skein's keys, like the webview. */
export function iframeFrame(ev: Events, sandbox?: string): Frame {
  const f = document.createElement('iframe');
  if (sandbox != null) f.setAttribute('sandbox', sandbox);
  f.setAttribute('title', 'Page');
  let hist: string[] = [], hi = -1;
  const go = (u: string) => { ev.loading(true); f.src = u; };
  const offClick = onClickIn(f, ev);
  const onMsg = (e: MessageEvent) => { if (e.source === f.contentWindow && e.data && typeof e.data === 'object' && e.data.skein) hear(ev, e.data.skein as BridgeRequest); };
  window.addEventListener('message', onMsg);
  const off = () => { offClick(); window.removeEventListener('message', onMsg); };
  f.addEventListener('load', () => {
    ev.loading(false);
    try {
      const w = f.contentWindow!, href = w.location.href;
      if (href !== 'about:blank' && href !== hist[hi]) { hist = [...hist.slice(0, hi + 1), href]; hi = hist.length - 1; ev.nav(href); }
      ev.title(w.document.title);
      w.addEventListener('keydown', e => { if (ev.key(e)) { e.preventDefault(); e.stopPropagation(); } }, true);
      w.addEventListener('focus', () => ev.focus());
    } catch { /* cross-origin: no title, no keys */ }
  });
  return {
    el: f,
    load: u => { hist = [...hist.slice(0, hi + 1), u]; hi = hist.length - 1; ev.nav(u); go(u); },
    back: () => { if (hi > 0) { hi--; ev.nav(hist[hi]); go(hist[hi]); } },
    forward: () => { if (hi < hist.length - 1) { hi++; ev.nav(hist[hi]); go(hist[hi]); } },
    reload: () => { if (hi >= 0) go(hist[hi]); },
    stop: () => { try { f.contentWindow?.stop(); } catch { /* */ } ev.loading(false); },
    canBack: () => hi > 0,
    canForward: () => hi < hist.length - 1,
    focus: () => { try { f.contentWindow?.focus(); } catch { /* */ } f.focus(); },
    scroll: js => { try { (f.contentWindow as unknown as { eval(s: string): unknown }).eval(js); } catch { /* cross-origin */ } },
    contents: () => null,
    push: st => { f.contentWindow?.postMessage({ skeinState: st }, '*'); },
    // a same-origin page (what UI tests serve) takes the script as it is; a preview's page has it in its bridge
    ann: c => {
      try { (f.contentWindow as unknown as { eval(s: string): unknown }).eval(`${ANNOTATE_JS};window.__skeinAnn(${JSON.stringify(c)})`); }
      catch { f.contentWindow?.postMessage({ skeinAnn: c }, '*'); }
    },
    shot: async () => null,
    dispose: () => { off(); f.remove(); },
  };
}

/** A page host for this build. A webview gets the session main serves its pages in (an HTML preview's `skein-page`,
 *  a Browser tab's own); `sandbox` (the iframe's flags) applies to the stand-in. */
export const makeFrame = (ev: Events, o: { partition?: string; sandbox?: string } = {}): Frame => (inElectron ? webviewFrame(ev, o.partition) : iframeFrame(ev, o.sandbox));

// main sends back the keys it kept from a page (webview): to the host of the page they came from
const routes = new Map<Frame, (e: KeyLike) => void>();
let listening = false;
/** Send the keys main kept from `fr`'s page to `fn`, until the returned function is called. */
export function routeKeys(fr: Frame, fn: (e: KeyLike) => void): () => void {
  if (!listening) {
    listening = true;
    api.on(e => {
      if (e.type !== 'browser.key') return;
      for (const [f, to] of routes) if (f.contents() === e.contents) { to(e.key); return; }
    });
  }
  routes.set(fr, fn);
  return () => { routes.delete(fr); };
}
