// The host end of the skein bridge (shared/pageBridge): an HTML preview's page asks with hello, and gets the threads,
// groups and theme now and again whenever they change; open(id) opens that thread, a file link opens a File tab. A
// group's pull requests come once the page asks (skein.prs), and again about once a minute while it is open. What a page sees is only what the
// sidebar shows (titles, states, where threads run), and nothing it sends can change a thread.
import { openLink, openLinkMenu, webUrl } from './linkmenu';
import type { BridgeRequest, BridgeState, BridgeThreadState } from '../../../../shared/pageBridge';
import { absPath } from '../../../../shared/skein';
import type { PrInfo, ThreadMeta } from '../../../../shared/types';
import { api } from '../../api';
import * as A from '../../state/actions';
import { S, subscribe, toast } from '../../state/store';
import { FILL, STROKE } from '../../ui/icons';
import type { Frame } from './pageframe';

const STATE: Record<ThreadMeta['status'], BridgeThreadState> = { running: 'running', wait: 'needs-you', unread: 'unread', idle: 'idle', error: 'failed' };
// the theme's colours and fonts a page may use, as --skein-<name>
const VARS = ['bg', 'bg-2', 'side', 'pop', 'code', 'hover', 'active', 'line', 'line-2', 'fg', 'fg-2', 'fg-3', 'fg-4', 'link', 'blue', 'amber', 'red', 'green', 'violet', 'pink', 'claude', 'add-bg', 'del-bg', 'sans', 'mono',
  'grp-grey', 'grp-blue', 'grp-violet', 'grp-pink', 'grp-red', 'grp-orange', 'grp-green', 'grp-cyan'];
const ICONS = ['claude', 'codex', 'agy', 'pi', 'shield', 'alert', 'host', 'laptop', 'chat', 'branch'] as const;

const svg = (n: string) => {
  const f = (FILL as Record<string, string>)[n], s = (STROKE as Record<string, string>)[n];
  if (f) return `<svg viewBox="0 0 24 24" fill="currentColor" stroke="none" class="i-${n}"${n === 'claude' ? ' style="color:var(--skein-claude)"' : ''}>${f}</svg>`;
  return s ? `<svg viewBox="0 0 24 24" class="i-${n}">${s}</svg>` : '';
};

export function bridgeState(): BridgeState {
  const cs = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const v of VARS) { const x = cs.getPropertyValue('--' + v).trim(); if (x) vars[v] = x; }
  const icons: Record<string, string> = {};
  for (const n of ICONS) icons[n] = svg(n);
  const name = (m: string) => S.machines.find(x => x.id === m)?.name ?? m;
  return {
    threads: S.threads.filter(t => !t.side).sort((a, b) => b.updatedAt - a.updatedAt).map(t => ({
      id: t.id, title: t.title, state: STATE[t.status] ?? 'idle', harness: t.harness, machine: name(t.machine), machineId: t.machine, cwd: t.dir,
      ...(t.group ? { group: t.group } : {}), ...(t.spawnedBy ? { parent: t.spawnedBy } : {}), ...(t.branch ? { branch: t.branch } : {}),
      updated: t.updatedAt, ...(t.archived ? { archived: true } : {}), ...(t.status === 'wait' && t.ask ? { ask: t.ask } : {}),
    })),
    groups: S.groups.map(g => ({ id: g.id, name: g.name, color: g.color, colorValue: vars['grp-' + g.color] ?? '', ...(g.workspace ? { workspace: g.workspace } : {}) })),
    theme: { dark: document.documentElement.dataset.theme !== 'light', vars, icons },
  };
}

/** Serve one page's bridge: answer its hello, follow the app's state while it is open, open the threads it asks
 *  for. The returned function stops it. */
export function serveBridge(fr: () => Frame | undefined, onTitle?: (t: string) => void): { request(r: BridgeRequest): void; dispose(): void } {
  let last = '', live = false, gone = false;
  // the groups whose PRs the page asked for, and what gh said last
  const prs = new Map<string, PrInfo[] | undefined>();
  let prTimer: ReturnType<typeof setInterval> | null = null;
  const fetchPrs = async (g: string) => {
    const ids = S.threads.filter(t => t.group === g && !t.side).map(t => t.id);
    const l = ids.length ? await api.threads.prs(ids).catch(() => prs.get(g) ?? []) : [];
    if (gone || !prs.has(g)) return;
    prs.set(g, l); push();
  };
  const push = (force = false) => {
    const f = fr();
    if (!f || !live) return;
    const st: BridgeState = bridgeState();
    const known = [...prs].filter((e): e is [string, PrInfo[]] => !!e[1]);
    if (known.length) st.prs = Object.fromEntries(known);
    const j = JSON.stringify(st);
    if (!force && j === last) return;
    last = j;
    f.push(st);
  };
  // store updates come many to a frame; the page hears at most one change per 150 ms
  let timer: ReturnType<typeof setTimeout> | null = null;
  const off = subscribe(() => { if (live && !timer) timer = setTimeout(() => { timer = null; push(); }, 150); });
  // the theme can change without a store update (the system's appearance): the root's data-theme says
  const mo = new MutationObserver(() => push());
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
  return {
    request: r => {
      if ('title' in r && typeof r.title === 'string') onTitle?.(r.title.slice(0, 200));
      if ('hello' in r) { live = true; push(true); }
      else if ('open' in r && typeof r.open === 'string' && S.threads.some(t => t.id === r.open)) A.openThread(r.open);
      else if ('prs' in r && typeof r.prs === 'string' && S.groups.some(g => g.id === r.prs)) {
        if (prs.has(r.prs)) return;
        prs.set(r.prs, undefined); void fetchPrs(r.prs);
        prTimer ??= setInterval(() => { for (const g of prs.keys()) void fetchPrs(g); }, 60_000);
      } else if ('file' in r && r.file && typeof r.file.path === 'string' && typeof r.file.machine === 'string') {
        const want = r.file.machine, m = S.machines.find(x => x.id === want) ?? S.machines.find(x => x.name.toLowerCase() === want.toLowerCase());
        if (!m) { toast(`No machine ${want}`); return; }
        const p = absPath(r.file.path), cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
        A.openFile(m.id, p.slice(0, cut) || '/', p.slice(cut + 1));
      }
      else if ('link' in r && webUrl(r.link)) openLink(r.link, r.tab ? 'tab' : 'os');
      else if ('menu' in r && webUrl(r.menu)) {
        const box = fr()?.el.getBoundingClientRect(), x = (box?.left ?? 0) + (Number(r.x) || 0), y = (box?.top ?? 0) + (Number(r.y) || 0);
        openLinkMenu(r.menu, new DOMRect(x, y, 0, 0));
      }
    },
    dispose: () => { gone = true; off(); mo.disconnect(); if (timer) clearTimeout(timer); if (prTimer) clearInterval(prTimer); },
  };
}
