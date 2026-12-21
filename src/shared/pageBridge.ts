// The `skein` bridge for HTML pages Skein shows (an .html file's Preview, core/pages.ts): a page can list threads,
// groups and a group's pull requests, hear when they change, open a thread or a file, and draw a thread's live pill
// with <skein-thread id="...">. It is read-only apart from opening. The page stays in its sandbox (no preload, no Node): every page Skein serves gets
// BRIDGE_JS as its first script, the host (renderer views/tools/pagebridge.ts) pushes the state into the page, and the
// page's few requests (hello, open) come back as console lines with a marker (a <webview>) or as postMessage (the
// iframe stand-in of dev:web and the UI tests).

import { ANNOTATE_JS, type AnnEvent } from './pageAnnotate';
import type { PrInfo } from './types';

/** Where the bridge's script is served, under the page's own site. */
export const BRIDGE_PATH = '.skein/bridge.js';
/** A console line from the page that starts with this is a request to the host, not a log. */
export const BRIDGE_MARK = '\u2063skein:';

export type BridgeThreadState = 'running' | 'needs-you' | 'unread' | 'idle' | 'failed';
export interface BridgeThread {
  id: string; title: string; state: BridgeThreadState; harness: string;
  /** The machine's name ("This Mac", or the SSH host's), and its id. */
  machine: string; machineId: string; cwd: string;
  group?: string; parent?: string; branch?: string; updated: number; archived?: boolean;
  /** What it waits on you for, in a line (its pending approval), while it needs you. */
  ask?: string;
}
export interface BridgeGroup { id: string; name: string; color: string; colorValue: string; workspace?: { machine: string; dir: string } }
export interface BridgeState {
  threads: BridgeThread[];
  groups: BridgeGroup[];
  /** Skein's theme: `vars` are its colours and fonts by name (bg, fg, fg-2, line, blue, ...), set on the page as
   *  --skein-<name>; `icons` are the harness marks and state glyphs as SVG. */
  theme: { dark: boolean; vars: Record<string, string>; icons: Record<string, string> };
  /** The pull requests of the groups a page asked for (skein.prs), by group id; refreshed about once a minute. */
  prs?: Record<string, PrInfo[]>;
}
export type BridgeRequest = { hello: true; title?: string } | { open: string } | { title: string }
  /** A web link clicked in the page: `tab` (a modifier or middle click) opens a Browser tab beside, else the default
   *  browser. `menu` is a right-click on it, at x / y in the page. */
  | { link: string; tab?: boolean } | { menu: string; x: number; y: number }
  /** Annotating (shared/pageAnnotate): what was picked. */
  | { ann: AnnEvent }
  /** skein.prs: keep this group's pull requests in the state while the page is open. */
  | { prs: string }
  /** A skein://file/<machine>/<path> link: open the file in a File tab. */
  | { file: { machine: string; path: string } };


/** A <script> for the page at `rel` (relative, so it works at any depth and under any base). */
export function bridgeTag(rel: string): string {
  const up = '../'.repeat(rel.split('/').length - 1);
  return `<script src="${up}${BRIDGE_PATH}"></script>`;
}

/** The page with the bridge as its first script: after <head>, else after <html> or the doctype, else at the top. */
export function withBridge(html: string, rel: string): string {
  const tag = bridgeTag(rel);
  for (const re of [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i]) {
    const m = re.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
  }
  return tag + html;
}

export const BRIDGE_JS = String.raw`(() => {
  if (window.skein) return;
  const MARK = ${JSON.stringify(BRIDGE_MARK)};
  let state = null;
  const waits = [], subs = new Set();
  const send = m => { if (window.parent !== window) window.parent.postMessage({ skein: m }, '*'); else console.debug(MARK + JSON.stringify(m)); };
  const copy = v => JSON.parse(JSON.stringify(v));
  const apply = s => {
    state = s;
    const r = document.documentElement;
    for (const [k, v] of Object.entries(s.theme.vars)) r.style.setProperty('--skein-' + k, v);
    r.style.colorScheme = s.theme.dark ? 'dark' : 'light';
    r.dataset.skeinTheme = s.theme.dark ? 'dark' : 'light';
    for (const f of waits.splice(0)) f();
    for (const el of document.querySelectorAll('skein-thread')) el.draw && el.draw();
    for (const f of subs) { try { f(); } catch (e) { console.error(e); } }
  };
  Object.defineProperty(window, '__skeinPush', { value: apply });
  addEventListener('message', e => { if (e.source === window.parent && e.data && e.data.skeinState) apply(e.data.skeinState); });
  const ready = () => (state ? Promise.resolve() : new Promise(r => waits.push(r)));
  const groupOf = ref => state.groups.find(g => g.id === ref || g.name.toLowerCase() === String(ref).toLowerCase());
  const skein = {
    /** Threads, most recently active first; { group } (an id or a name) keeps one group's, { archived: true } adds archived ones. */
    async threads(o = {}) {
      await ready();
      let l = state.threads.filter(t => o.archived || !t.archived);
      if (o.group != null) { const g = groupOf(o.group); l = g ? l.filter(t => t.group === g.id) : []; }
      return copy(l);
    },
    async thread(id) { await ready(); const t = state.threads.find(x => x.id === id); return t ? copy(t) : null; },
    async groups() { await ready(); return copy(state.groups); },
    async theme() { await ready(); return copy(state.theme); },
    /** A group's pull requests (an id or a name), newest first: the PRs its threads made or pushed to, each with its
     *  threads. Skein looks them up with gh and keeps them fresh (about once a minute) while the page is open. */
    async prs(o = {}) {
      await ready();
      const g = o.group != null && groupOf(o.group);
      if (!g) return [];
      if (!(state.prs && state.prs[g.id])) { send({ prs: g.id }); await new Promise(r => { const f = () => { if (state.prs && state.prs[g.id]) { subs.delete(f); r(); } }; subs.add(f); }); }
      return copy(state.prs[g.id]);
    },
    /** fn() runs whenever a thread, a group or the theme changes; the returned function stops it. */
    onChange(fn) { subs.add(fn); return () => subs.delete(fn); },
    /** Open the thread in Skein. */
    open(id) { send({ open: String(id) }); },
    /** Open a file in a File tab: machine is its id or name ('local' for this computer), path absolute or ~/.... */
    openFile(machine, path) { send({ file: { machine: String(machine), path: String(path) } }); },
  };
  Object.defineProperty(window, 'skein', { value: Object.freeze(skein) });

  const CSS = ':host{display:inline-flex;vertical-align:-1px;max-width:100%}' +
    'button{display:inline-flex;align-items:center;gap:6px;max-width:100%;height:22px;padding:0 8px 0 7px;border:1px solid var(--skein-line-2,#8884);border-radius:8px;background:var(--skein-bg,transparent);color:var(--skein-fg,inherit);font:500 13px/1 var(--skein-sans,system-ui,sans-serif);cursor:pointer}' +
    'button:hover{background:var(--skein-hover,#8881)}' +
    'button:focus-visible{outline:2px solid var(--skein-blue,#3b82f6);outline-offset:1px}' +
    'svg{width:13px;height:13px;flex:none;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}' +
    '.mark svg{fill:currentColor;stroke:none}' +
    '.t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.35}' +
    '.m{display:inline-flex;align-items:center;gap:3px;color:var(--skein-fg-3,#888);font-size:12px;font-weight:400}.m svg{width:11px;height:11px}' +
    '.s{display:inline-flex}.needs-you{color:var(--skein-amber,#d97706)}.failed{color:var(--skein-red,#dc2626)}' +
    '.dot{width:7px;height:7px;border-radius:50%;background:var(--skein-blue,#3b82f6)}' +
    '.spin{width:11px;height:11px;border-radius:50%;border:1.6px solid var(--skein-fg-4,#8886);border-top-color:var(--skein-fg-2,#888);animation:r .8s linear infinite}' +
    '@keyframes r{to{transform:rotate(1turn)}}@media (prefers-reduced-motion:reduce){.spin{animation-duration:2.4s}}' +
    '.gone{color:var(--skein-fg-3,#888);cursor:default}';
  const STATES = { 'needs-you': 'Needs you', failed: 'Turn failed', unread: 'Finished, unread', running: 'Working' };
  class SkeinThread extends HTMLElement {
    static get observedAttributes() { return ['id']; }
    connectedCallback() { this.draw(); }
    attributeChangedCallback() { this.draw(); }
    draw() {
      if (!this.isConnected) return;
      const root = this.shadowRoot || this.attachShadow({ mode: 'open' });
      const t = state && state.threads.find(x => x.id === this.id);
      const icon = n => (state && state.theme.icons[n]) || '';
      const b = document.createElement('button');
      b.type = 'button';
      if (!t) { b.className = 'gone'; b.innerHTML = '<span class="t"></span>'; b.firstChild.textContent = state ? 'Thread not found' : 'Thread'; }
      else {
        b.title = t.title + ' · ' + t.machine + ' ' + t.cwd;
        const s = t.state;
        b.innerHTML = '<span class="mark">' + icon(t.harness) + '</span><span class="t"></span>' +
          (t.machineId !== 'local' ? '<span class="m">' + icon('host') + '<span></span></span>' : '') +
          (s === 'running' ? '<span class="s spin"></span>' : s === 'unread' ? '<span class="s dot"></span>' :
            s === 'needs-you' ? '<span class="s needs-you">' + icon('shield') + '</span>' : s === 'failed' ? '<span class="s failed">' + icon('alert') + '</span>' : '');
        b.querySelector('.t').textContent = t.title;
        const m = b.querySelector('.m span'); if (m) m.textContent = t.machine;
        const st = b.querySelector('.s'); if (st) { st.setAttribute('role', 'img'); st.setAttribute('aria-label', STATES[s]); st.title = STATES[s]; }
        b.addEventListener('click', () => skein.open(t.id));
      }
      root.innerHTML = '<style>' + CSS + '</style>';
      root.appendChild(b);
    }
  }
  if (!customElements.get('skein-thread')) customElements.define('skein-thread', SkeinThread);
  // links go as they do in a reply: a click to the default browser, a modifier or middle click to a Browser tab
  // beside, right-click to the link menu; a skein://thread link opens the thread. Other links (another page beside
  // this one, a #hash) stay in the page.
  const linkOf = e => { for (const n of e.composedPath()) if (n.tagName === 'A' && n.href) return n.href; return null; };
  const THREAD = /^skein:\/\/thread\/([^/?#]+)/, FILE = /^skein:\/\/file\/([^/?#]+)\/([^?#]+)/;
  const onLink = (e, how) => {
    const u = linkOf(e); if (!u) return;
    const th = THREAD.exec(u), fl = FILE.exec(u), web = /^https?:/i.test(u);
    if (!th && !fl && !web) return;
    e.preventDefault(); e.stopPropagation();
    if (th) { if (how !== 'menu') send({ open: decodeURIComponent(th[1]) }); return; }
    if (fl) { if (how !== 'menu') send({ file: { machine: decodeURIComponent(fl[1]), path: decodeURIComponent(fl[2]) } }); return; }
    if (how === 'menu') send({ menu: u, x: e.clientX, y: e.clientY });
    else send({ link: u, tab: how === 'tab' || e.metaKey || e.ctrlKey || e.shiftKey });
  };
  document.addEventListener('click', e => { if (e.button === 0) onLink(e, 'click'); }, true);
  document.addEventListener('auxclick', e => { if (e.button === 1) onLink(e, 'tab'); }, true);
  document.addEventListener('contextmenu', e => onLink(e, 'menu'), true);
  send({ hello: true, title: document.title });
  // the page's <title> names its tab (a Page tab): tell the host when it changes
  let told = document.title;
  new MutationObserver(() => { if (document.title !== told) { told = document.title; send({ title: told }); } }).observe(document, { subtree: true, childList: true, characterData: true });
})();
` + ANNOTATE_JS;
