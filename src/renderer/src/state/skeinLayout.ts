// The Skein MCP's get_layout and set_layout: the window's layout as a typed tree a model can read and write. Splits
// and panes keep their ids; a tab is named by what it shows (a thread, a file, a page), and an existing one keeps its
// id so set_layout can move it rather than open it again. `version` is a hash of the tree: a set against a layout
// that changed since it was read fails and gives the current one.
import type { SkeinEvent } from '@shared/api';
import { api } from '../api';
import { fileDirty } from '../views/tools/buffers';
import { activeTab, leaves, mkTab, type Node, type Pane, type Tab, type TabKind } from './layout';
import { S, update, ws } from './store';
import { save } from './actions';

export type TabSpec = { id?: string; kind: TabKind; page?: string; thread?: string; view?: 'chat' | 'term'; sub?: string; machine?: string; dir?: string; path?: string; url?: string };
export type NodeSpec = { split: 'row' | 'col'; id?: string; ratio: number; a: NodeSpec; b: NodeSpec } | { pane: string; active: number; tabs: TabSpec[] };

const FIELDS: (keyof TabSpec)[] = ['thread', 'view', 'sub', 'machine', 'dir', 'path', 'url'];
const tabSpec = (t: Tab): TabSpec => { const o: TabSpec = { id: t.id, kind: t.kind }; for (const f of FIELDS) if (t[f as keyof Tab] != null) (o as Record<string, unknown>)[f] = t[f as keyof Tab]; return o; };

export function specOf(n: Node): NodeSpec {
  if (n.type === 'split') return { split: n.dir, id: n.id, ratio: Math.round(n.ratio * 1000) / 1000, a: specOf(n.a), b: specOf(n.b) };
  return { pane: n.id, active: Math.max(0, n.tabs.indexOf(activeTab(n))), tabs: n.tabs.map(tabSpec) };
}

/** A short hash of the tree: what get_layout's version is. */
export function versionOf(spec: NodeSpec): string {
  let h = 5381; const s = JSON.stringify(spec);
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function current() {
  const w = ws(), tree = specOf(w.tree);
  return { version: versionOf(tree), workspace: w.name, focus: w.focus, tree };
}

const KINDS: TabKind[] = ['thread', 'shell', 'new', 'changes', 'files', 'file', 'browser', 'sub', 'page'];

/** The tree a spec describes, built from the workspace's own tabs and panes where it names them. Throws with what is
 *  wrong. `closing`: the tabs it leaves out. Pure apart from reading S.threads, for tests. */
export function build(spec: NodeSpec, old: Node): { tree: Node; closing: Tab[] } {
  const tabs = new Map(leaves(old).flatMap(p => p.tabs.map(t => [t.id, t] as const)));
  const panes = new Map(leaves(old).map(p => [p.id, p] as const));
  const used = new Set<string>();
  let n = 0;
  const node = (x: NodeSpec, at: string): Node => {
    if (!x || typeof x !== 'object') throw new Error(`${at}: not a split or a pane`);
    if ('split' in x) {
      if (x.split !== 'row' && x.split !== 'col') throw new Error(`${at}: split is "row" or "col"`);
      const ratio = Number(x.ratio ?? 0.5);
      if (!(ratio > 0.05 && ratio < 0.95)) throw new Error(`${at}: ratio is between 0.05 and 0.95`);
      return { type: 'split', id: x.id && !used.has(x.id) ? (used.add(x.id), x.id) : `x${Date.now().toString(36)}${n++}`, dir: x.split, ratio, a: node(x.a, at + '.a'), b: node(x.b, at + '.b') };
    }
    if (!Array.isArray((x as { tabs?: unknown }).tabs) || !x.tabs.length) throw new Error(`${at}: a pane needs tabs`);
    const ts = x.tabs.map((t, i) => tab(t, `${at}.tabs[${i}]`));
    const keep = x.pane && panes.has(x.pane) && !used.has(x.pane) ? x.pane : undefined;
    if (keep) used.add(keep);
    const p: Pane = { type: 'pane', id: keep ?? `p${Date.now().toString(36)}${n++}`, tabs: ts, active: ts[Math.min(ts.length - 1, Math.max(0, x.active | 0))].id };
    return p;
  };
  const tab = (t: TabSpec, at: string): Tab => {
    if (t.id) {
      const hit = tabs.get(t.id);
      if (!hit) throw new Error(`${at}: no tab ${t.id} (leave id out to open a new one)`);
      if (used.has(t.id)) throw new Error(`${at}: tab ${t.id} is in the layout twice`);
      used.add(t.id);
      // a thread tab may switch views; the rest of an existing tab stays as it is
      if (hit.kind === 'thread' && (t.view === 'chat' || t.view === 'term')) hit.view = t.view;
      return hit;
    }
    if (t.page && !t.kind) t = { ...t, kind: 'page', path: t.page };   // { page: path } is a Page tab
    if (!KINDS.includes(t.kind)) throw new Error(`${at}: kind is one of ${KINDS.join(', ')}`);
    if ((t.kind === 'thread' || t.kind === 'sub') && !S.threads.some(x => x.id === t.thread)) throw new Error(`${at}: no thread ${t.thread}`);
    if ((t.kind === 'file' || t.kind === 'page') && !t.path) throw new Error(`${at}: a ${t.kind} tab needs a path`);
    if (t.kind === 'browser' && !/^https?:\/\//.test(t.url ?? '')) throw new Error(`${at}: a browser tab needs an http(s) url`);
    const th = t.thread ? S.threads.find(x => x.id === t.thread) : undefined;
    const machine = t.machine ?? th?.machine ?? 'local', dir = t.dir ?? th?.dir ?? '~';
    let path = t.path, d = dir;
    // a file named by its absolute path opens in its folder
    if (path && !t.dir && /^([/~]|[A-Za-z]:[\\/])/.test(path)) { const cut = path.replace(/\\/g, '/').lastIndexOf('/'); d = path.slice(0, cut) || '/'; path = path.slice(cut + 1); }
    return mkTab(t.kind, {
      ...(t.kind === 'thread' ? { thread: t.thread, view: t.view ?? S.settings.defaultView } : {}),
      ...(t.kind === 'sub' ? { thread: t.thread, sub: t.sub } : {}),
      ...(['shell', 'new', 'changes', 'files', 'file', 'page'].includes(t.kind) ? { machine, dir: d } : {}),
      ...(t.kind === 'file' || t.kind === 'page' ? { path } : {}),
      ...(t.kind === 'browser' ? { url: t.url, ...(th ? { thread: th.id } : {}) } : {}),
    });
  };
  const tree = node(spec, 'layout');
  return { tree, closing: [...tabs.values()].filter(t => !used.has(t.id)) };
}

/** Apply a layout to the workspace on screen. A tab it leaves out closes, unless it is a file with unsaved edits or a
 *  shell: then nothing changes and the error names them. */
export function apply(spec: NodeSpec, version?: string) {
  const w = ws(), now = current();
  if (version !== now.version) throw Object.assign(new Error('The layout changed since you read it. This is the current one.'), { current: now });
  const { tree, closing } = build(spec, w.tree);
  const held = closing.filter(t => (t.kind === 'file' && fileDirty(t)) || t.kind === 'shell');
  if (held.length) throw new Error(`These tabs would close but can't: ${held.map(t => (t.kind === 'shell' ? `shell ${t.id} (${t.dir})` : `${t.path} ${t.id} (unsaved edits)`)).join(', ')}. Keep them in the layout.`);
  update(s => {
    w.tree = tree; w.zoom = false;
    if (!leaves(tree).some(p => p.id === w.focus)) w.focus = leaves(tree)[0].id;
    s.tick++;
  });
  save();
  return current();
}

/** Answer the main process's layout request (SkeinEvent 'layout'). */
export function answer(e: Extract<SkeinEvent, { type: 'layout' }>) {
  try {
    if (e.op === 'get') return api.layout.answer(e.id, current());
    api.layout.answer(e.id, apply(e.layout as NodeSpec, e.version));
  } catch (err) {
    const cur = (err as { current?: unknown }).current;
    api.layout.answer(e.id, null, (err as Error).message + (cur ? '\n' + JSON.stringify(cur) : ''));
  }
}


