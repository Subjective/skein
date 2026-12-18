// HTML files in the file view's Preview (renderer views/tools/HtmlView.tsx). A page gets an address of its own,
// skein-page://<token>/<path in the project>, and main serves it from the file's machine (over SSH too), so its
// relative stylesheets, scripts and images load as they would from disk. The document itself is the text the file
// view has, unsaved edits included.
// The page runs in a sandboxed webview in a session of its own (main/index.ts): no preload, no Node, nothing of
// Skein's. It can load the project's files the way a page opened from disk can (as a stylesheet, a script, an
// image, a frame) but not read them: XHR is refused (fetch never had the scheme), every file is served with the
// type its extension says and nosniff (a .env is no script), and only pages and SVGs load into frames.
import { randomUUID } from 'node:crypto';
import { BRIDGE_JS, BRIDGE_PATH, withBridge } from '../shared/pageBridge';

export const PAGE_SCHEME = 'skein-page';
export const PAGE_CAP = 50 << 20;

const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', wasm: 'application/wasm', txt: 'text/plain',
};
export const typeOf = (path: string) => TYPES[path.toLowerCase().split('.').pop() || ''] ?? 'application/octet-stream';
const FRAMES = new Set(['text/html', 'image/svg+xml']);

interface Site { machine: string; root: string; texts: Map<string, string> }
export interface Served { status: number; type?: string; body?: Uint8Array | string }

export class Pages {
  private sites = new Map<string, Site>();
  private tokens = new Map<string, string>();
  constructor(private read: (machine: string, path: string, cap: number) => Promise<Uint8Array>) {}

  /** The address of `rel` (a path in `root` on `machine`), shown as `text` when given. One token per project, so
   *  the project's pages link to each other and share the browser's cache of their assets. */
  url(machine: string, root: string, rel: string, text?: string): string {
    const k = machine + '\0' + root;
    let token = this.tokens.get(k);
    if (!token) { token = randomUUID(); this.tokens.set(k, token); this.sites.set(token, { machine, root, texts: new Map() }); }
    const path = rel.replace(/\\/g, '/').replace(/^\/+/, '');
    const site = this.sites.get(token)!;
    if (text != null) site.texts.set(path, text); else site.texts.delete(path);
    return `${PAGE_SCHEME}://${token}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  /** Where a request points: its site and the path in it, or null when it is not one of ours or climbs out. */
  private where(url: string): { site: Site; rel: string } | null {
    let u: URL;
    try { u = new URL(url); } catch { return null; }
    const site = u.protocol === PAGE_SCHEME + ':' ? this.sites.get(u.hostname) : undefined;
    if (!site) return null;
    const segs = u.pathname.replace(/^\//, '').split('/').map(s => { try { return decodeURIComponent(s); } catch { return null; } });
    if (!segs.length || segs.some(s => !s || s === '.' || s === '..' || /[\\/\0]/.test(s))) return null;
    return { site, rel: segs.join('/') };
  }

  /** Whether the page may load `url` this way (main's webRequest asks, with Chromium's resource type). */
  allowed(url: string, resourceType: string): boolean {
    if (resourceType === 'xhr' || resourceType === 'webSocket' || resourceType === 'ping') return false;
    if (resourceType === 'subFrame' || resourceType === 'object') return FRAMES.has(typeOf(new URL(url).pathname));
    return true;
  }

  async serve(url: string): Promise<Served> {
    const at = this.where(url);
    if (!at) return { status: 404 };
    const { site, rel } = at, type = typeOf(rel);
    // the skein bridge (shared/pageBridge), and every page with it as its first script
    if (rel === BRIDGE_PATH) return { status: 200, type: 'text/javascript; charset=utf-8', body: BRIDGE_JS };
    const html = type === 'text/html';
    const text = site.texts.get(rel);
    if (text != null) return { status: 200, type: type + '; charset=utf-8', body: html ? withBridge(text, rel) : text };
    try {
      const body = await this.read(site.machine, site.root.replace(/[\\/]+$/, '') + '/' + rel, PAGE_CAP);
      return html ? { status: 200, type: type + '; charset=utf-8', body: withBridge(new TextDecoder().decode(body), rel) } : { status: 200, type, body };
    } catch { return { status: 404 }; }
  }
}

/** The headers every answer carries: its type as named (never sniffed), and never cached past the session. */
export const pageHeaders = (s: Served): Record<string, string> => ({
  ...(s.type ? { 'Content-Type': s.type } : {}), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
});
