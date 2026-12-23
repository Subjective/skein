// An in-memory git repository for the browser stand-in (fakeApi), so Changes, Files and the open file have
// something real to show and change under `pnpm dev:web` and in the UI tests. Folder: ~/projects/skein.
import type { Branch, Commit, FileDiff, RepoState, RevertUndo, ScopeCounts, ScopeSpec, SkeinApi } from '@shared/api';
import type { DirEntry } from '@shared/types';
import { diffLines, toHunks } from '../views/tools/linediff';

type Tree = Map<string, string>;
export const ROOT = '~/projects/skein';

const T = (o: Record<string, string>): Tree => new Map(Object.entries(o));
const store = `// Sessions persist to disk and restore on launch.
import { readFile, writeFile } from 'node:fs/promises';
import type { Session } from './types';

export interface Store {
  path: string;
  sessions: Session[];
}

const VERSION = 2;

export async function load(path: string): Promise<Store> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    if (raw.version !== VERSION) return { path, sessions: [] };
    return { path, sessions: raw.sessions };
  } catch {
    return { path, sessions: [] };
  }
}

export async function save(s: Store) {
  const body = JSON.stringify({ version: VERSION, sessions: s.sessions }, null, 2);
  await writeFile(s.path, body);
}

export function find(s: Store, id: string) {
  return s.sessions.find(x => x.id === id);
}

export function remove(s: Store, id: string) {
  s.sessions = s.sessions.filter(x => x.id !== id);
}

export function count(s: Store) {
  return s.sessions.length;
}
`;
/** Images and PDFs in the fake project: the text stands in (it has a zero byte, as binaries do); fakeMedia has the bytes. */
const BIN = '\u0000';
// plain paths the dev server answers (src/renderer is its root), so a production build carries none of them
export const fakeMedia: Record<string, string> = {
  'docs/screenshot.png': '/src/dev/media/screenshot.png',
  'docs/store-design.pdf': '/src/dev/media/sample.pdf',
  'docs/long.pdf': '/src/dev/media/long.pdf',
  'docs/scan.pdf': '/src/dev/media/scan.pdf',
  'resources/icon.png': '/src/dev/media/icon.png',
};
/** A spreadsheet to open: words, numbers, a quoted cell with commas, one with a line break, a short row, then enough rows to scroll. */
const usage = 'Date,Harness,Model,Threads,Tokens,Cost,Notes\n'
  + '2026-12-01,Claude Code,Opus,14,"1,204,500",$18.42,"Release week, mostly reviews"\n'
  + '2026-12-01,Codex,GPT-6.3,6,412000,$5.10,\n'
  + '2026-12-02,Claude Code,Sonnet,9,"688,120",$4.75,"First line\nSecond line"\n'
  + '2026-12-02,Pi\n'
  + Array.from({ length: 200 }, (_, i) => `2026-12-${String(3 + (i >> 3)).padStart(2, '0')},${['Claude Code', 'Codex', 'Antigravity', 'Pi'][i % 4]},${['Opus', 'GPT-6.3', 'Gemini', 'Sonnet'][i % 4]},${(i * 7) % 23},${(i * 7919) % 900000},$${((i * 37) % 900 / 100).toFixed(2)},${i % 9 ? '' : 'Checked'}\n`).join('');
const c1 = T({
  'README.md': '# Skein\n\nThreads for Claude Code and Codex.\n\n## Build\n\n1. Install pnpm\n2. Run `pnpm dev`\n',
  'package.json': '{\n  "name": "skein",\n  "version": "0.1.0",\n  "private": true\n}\n',
  'sessions/store.ts': store,
  'sessions/types.ts': 'export interface Session {\n  id: string;\n  title: string;\n}\n',
  'docs/screenshot.png': BIN, 'docs/store-design.pdf': BIN, 'docs/long.pdf': BIN, 'docs/scan.pdf': BIN, 'docs/broken.pdf': 'not really a PDF\n', 'resources/icon.png': BIN, 'resources/font.woff2': BIN,
  'resources/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="256" height="256">\n  <circle cx="32" cy="32" r="26" fill="none" stroke="#4aa3ff" stroke-width="5"/>\n  <path d="M18 34c6-10 22-10 28 0M22 26c4 8 16 8 20 0" fill="none" stroke="#e2a53c" stroke-width="4" stroke-linecap="round"/>\n</svg>\n',
  'ui/theme.css': ':root {\n  --bg: #212121;\n  --fg: #ececec;\n}\n\nbody {\n  margin: 0;\n}\n',
  'docs/notes.txt': 'Notes\n',
  'docs/PLAN.md': '# Release plan\n\nShip the **CodeMirror editor** behind a draft PR, then make *Preview* editable. See [the guide](GUIDE.md) and `pnpm test`.\n\n## Checklist\n\n- [x] Rebase on main\n- [ ] Try it on Windows\n- [ ] Write the ~~old~~ new docs\n\n> Josh: keep the preview rendered while editing, where it makes sense.\n\n## Numbers\n\n| Suite | Tests |\n|-------|------:|\n| Unit  |   239 |\n| UI    |   263 |\n\n```ts\nexport const live = true;\n```\n\n```python\ndef restore(store, ids: list[str]) -> int:\n    \"\"\"Reopen saved threads; returns how many came back.\"\"\"\n    n = 0\n    for i in ids:  # oldest first\n        if store.load(i) is not None:\n            n += 1\n    return n\n```\n\n---\n\n1. Rendered headings, emphasis and links\n2. Tables drawn, code raw\n',
  'docs/TABLES.md': '# Harnesses\n\nWhat each one gives Skein:\n\n| Harness | Transport | Subagents | Notes |\n|:--------|:---------:|----------:|-------|\n| Claude Code | SDK | **yes** | sessions in `~/.claude` |\n| Codex | app-server | v2 | |\n| Antigravity | ACP | yes | *preview* |\n\nThe end.\n',
  'docs/usage.csv': usage,
  'docs/FLOW.md': '# Flow\n\nHow a thread starts:\n\n```mermaid\nsequenceDiagram\n  participant Y as You\n  participant S as Skein\n  participant A as Agent\n  Y->>S: New thread\n  S->>A: Start session\n  A-->>S: Ready\n  S-->>Y: Composer\n```\n\nThe end.\n',
  'docs/SHOTS.md': '# Screenshots\n\nThe app, from this folder:\n\n![The app](screenshot.png)\n\nThe icon, from the project root: ![Icon](/resources/icon.png) and one that is gone: ![Old logo](old-logo.png)\n\nThe end.\n',
  'docs/report.html': "<!doctype html>\n<html>\n<head>\n  <meta charset=\"utf-8\">\n  <title>Release report</title>\n  <link rel=\"stylesheet\" href=\"report.css\">\n</head>\n<body>\n  <h1>Release report</h1>\n  <p class=\"lede\">Session restore, before and after the race fix.</p>\n  <img src=\"../resources/icon.png\" alt=\"Skein\" width=\"64\" height=\"64\">\n  <p id=\"out\">Scripts are off.</p>\n  <button id=\"count\" type=\"button\">Clicked 0 times</button>\n  <script>\n    document.getElementById('out').textContent = 'Scripts run in the preview.';\n    let n = 0;\n    document.getElementById('count').addEventListener('click', e => { e.target.textContent = `Clicked ${++n} times`; });\n  </script>\n</body>\n</html>\n",
  'docs/report.css': "body { font: 15px/1.5 system-ui, sans-serif; margin: 32px; color: #1f2933; background: #f7f4ee; }\nh1 { color: #b4441c; margin: 0 0 4px; }\n.lede { color: #52606d; }\n",
  'docs/flow.excalidraw': "{\n  \"type\": \"excalidraw\",\n  \"version\": 2,\n  \"source\": \"https://excalidraw.com\",\n  \"elements\": [\n    {\n      \"type\": \"rectangle\",\n      \"id\": \"box-a\",\n      \"x\": 40,\n      \"y\": 40,\n      \"width\": 180,\n      \"height\": 80,\n      \"strokeColor\": \"#1e1e1e\",\n      \"backgroundColor\": \"#a5d8ff\",\n      \"fillStyle\": \"solid\",\n      \"roundness\": {\n        \"type\": 3\n      }\n    },\n    {\n      \"type\": \"text\",\n      \"id\": \"label-a\",\n      \"x\": 80,\n      \"y\": 68,\n      \"width\": 100,\n      \"height\": 25,\n      \"text\": \"Thread\",\n      \"fontSize\": 20,\n      \"fontFamily\": 5,\n      \"strokeColor\": \"#1e1e1e\"\n    },\n    {\n      \"type\": \"ellipse\",\n      \"id\": \"box-b\",\n      \"x\": 340,\n      \"y\": 40,\n      \"width\": 180,\n      \"height\": 80,\n      \"strokeColor\": \"#1e1e1e\",\n      \"backgroundColor\": \"#b2f2bb\",\n      \"fillStyle\": \"solid\"\n    },\n    {\n      \"type\": \"text\",\n      \"id\": \"label-b\",\n      \"x\": 390,\n      \"y\": 68,\n      \"width\": 80,\n      \"height\": 25,\n      \"text\": \"Agent\",\n      \"fontSize\": 20,\n      \"fontFamily\": 5,\n      \"strokeColor\": \"#1e1e1e\"\n    },\n    {\n      \"type\": \"arrow\",\n      \"id\": \"arrow\",\n      \"x\": 228,\n      \"y\": 80,\n      \"width\": 104,\n      \"height\": 0,\n      \"points\": [\n        [\n          0,\n          0\n        ],\n        [\n          104,\n          0\n        ]\n      ],\n      \"strokeColor\": \"#1e1e1e\",\n      \"endArrowhead\": \"arrow\"\n    }\n  ],\n  \"appState\": {\n    \"viewBackgroundColor\": \"#ffffff\",\n    \"gridSize\": 20\n  },\n  \"files\": {}\n}\n",
  'docs/broken.excalidraw': '{ "type": "excalidraw", "elements": [\n',
  'docs/GUIDE.md': '# Guide\n\nRead [the readme](../README.md), [its build steps](../README.md#build), [the types](/sessions/types.ts#L2) and [the theme](../ui/theme.css). [The sessions folder](../sessions/) holds the code. Skip to [later on](#later-on).\n\nBroken: [a missing file](nope.md), [a missing heading](#nowhere), [an odd scheme](ftp://example.com/x). Outside: [the web](https://example.com/skein) and <https://example.com/auto>.\n\nParagraph 1 of the guide, here so the preview scrolls.\n\nParagraph 2 of the guide, here so the preview scrolls.\n\nParagraph 3 of the guide, here so the preview scrolls.\n\nParagraph 4 of the guide, here so the preview scrolls.\n\nParagraph 5 of the guide, here so the preview scrolls.\n\nParagraph 6 of the guide, here so the preview scrolls.\n\nParagraph 7 of the guide, here so the preview scrolls.\n\nParagraph 8 of the guide, here so the preview scrolls.\n\nParagraph 9 of the guide, here so the preview scrolls.\n\nParagraph 10 of the guide, here so the preview scrolls.\n\nParagraph 11 of the guide, here so the preview scrolls.\n\nParagraph 12 of the guide, here so the preview scrolls.\n\nParagraph 13 of the guide, here so the preview scrolls.\n\nParagraph 14 of the guide, here so the preview scrolls.\n\nParagraph 15 of the guide, here so the preview scrolls.\n\nParagraph 16 of the guide, here so the preview scrolls.\n\nParagraph 17 of the guide, here so the preview scrolls.\n\nParagraph 18 of the guide, here so the preview scrolls.\n\nParagraph 19 of the guide, here so the preview scrolls.\n\nParagraph 20 of the guide, here so the preview scrolls.\n\nParagraph 21 of the guide, here so the preview scrolls.\n\nParagraph 22 of the guide, here so the preview scrolls.\n\nParagraph 23 of the guide, here so the preview scrolls.\n\nParagraph 24 of the guide, here so the preview scrolls.\n\nParagraph 25 of the guide, here so the preview scrolls.\n\nParagraph 26 of the guide, here so the preview scrolls.\n\nParagraph 27 of the guide, here so the preview scrolls.\n\nParagraph 28 of the guide, here so the preview scrolls.\n\nParagraph 29 of the guide, here so the preview scrolls.\n\nParagraph 30 of the guide, here so the preview scrolls.\n\n## Later on\n\nBack to [the top](#guide).\n',
});
const c2 = new Map(c1); c2.set('sessions/types.ts', 'export interface Session {\n  id: string;\n  title: string;\n  updatedAt: number;\n}\n');
const c3 = new Map(c2); c3.set('README.md', c1.get('README.md')! + '\n## Test\n\nRun `pnpm test`.\n');

interface CommitRec { hash: string; subject: string; when: string; tree: Tree; parent: number }
const hex = (n: number) => (n * 2654435761 >>> 0).toString(16).padStart(8, '0');
const commits: CommitRec[] = [
  { hash: hex(3) + 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3', subject: 'Document the test command', when: '2 hours ago', tree: c3, parent: 1 },
  { hash: hex(2) + 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2', subject: 'Track when a session last changed', when: '1 day ago', tree: c2, parent: 2 },
  { hash: hex(1) + 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1', subject: 'First version of session restore', when: '3 days ago', tree: c1, parent: -1 },
];
let branch = 'fix/restore-race';
const branches: Record<string, number> = { main: 0, 'fix/restore-race': 0 };
let head = (): CommitRec => commits[branches[branch] ?? 0];

// working tree and index
const work: Tree = new Map(c3);
work.set('sessions/store.ts', store
  .replace("const VERSION = 2;", "const VERSION = 3;")
  .replace("    if (raw.version !== VERSION) return { path, sessions: [] };", "    if (raw.version !== VERSION) return migrate(path, raw);")
  .replace("export function count(s: Store) {\n  return s.sessions.length;\n}\n", "export function count(s: Store) {\n  return s.sessions.length;\n}\n\nfunction migrate(path: string, raw: { sessions?: Session[] }): Store {\n  return { path, sessions: raw.sessions ?? [] };\n}\n"));
work.set('sessions/restore.test.ts', "import { expect, test } from 'vitest';\nimport { load } from './store';\n\ntest('restores an empty store', async () => {\n  const s = await load('/nope.json');\n  expect(s.sessions).toEqual([]);\n});\n");
work.set('ui/theme.css', ':root {\n  --bg: #1e1e1e;\n  --fg: #ececec;\n  --accent: #4aa3ff;\n}\n\nbody {\n  margin: 0;\n}\n');
work.delete('docs/notes.txt');
const index: Tree = new Map(c3);
index.set('ui/theme.css', work.get('ui/theme.css')!);
const ignored = ['node_modules', 'dist', '.git'];

// trees by id, so snapshots and scopes are plain lookups
const trees = new Map<string, Tree>();
let treeN = 0;
const treeId = (t: Tree) => { const id = 'tree' + (++treeN).toString(16).padStart(6, '0'); trees.set(id, new Map(t)); return id; };
const resolveTree = (rev: string): Tree => {
  if (rev === 'worktree') return work;
  if (rev === 'index') return index;
  if (trees.has(rev)) return trees.get(rev)!;
  if (rev === 'HEAD') return head().tree;
  const c = commits.find(x => x.hash.startsWith(rev.replace(/\^$/, '')));
  if (!c) throw new Error(`bad revision ${rev}`);
  if (rev.endsWith('^')) return c.parent >= 0 ? commits[c.parent].tree : new Map();
  return c.tree;
};

function diffTrees(a: Tree, b: Tree, only?: string): FileDiff[] {
  const out: FileDiff[] = [];
  for (const p of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    if (only && p !== only) continue;
    const x = a.get(p), y = b.get(p);
    if (x === y) continue;
    const hunks = toHunks(diffLines(x == null ? [] : x.replace(/\n$/, '').split('\n'), y == null ? [] : y.replace(/\n$/, '').split('\n')));
    const add = hunks.reduce((n, h) => n + h.lines.filter(l => l.k === '+').length, 0), del = hunks.reduce((n, h) => n + h.lines.filter(l => l.k === '-').length, 0);
    out.push({ path: p, status: x == null ? 'A' : y == null ? 'D' : 'M', add, del, hunks });
  }
  return out;
}
const sides = (s: ScopeSpec): [Tree, Tree] => {
  switch (s.scope) {
    case 'staged': return [head().tree, index];
    case 'unstaged': return [index, work];
    case 'turn': if (!s.base) throw new Error('No agent turn yet'); return [resolveTree(s.base), s.head ? resolveTree(s.head) : work];
    case 'commits': return [resolveTree(s.base! + '^'), resolveTree(s.head!)];
    default: return [head().tree, work];
  }
};
const delay = <T,>(v: T, ms = 40) => new Promise<T>(r => setTimeout(() => r(v), ms));
const inRepo = (dir: string) => dir === ROOT || dir.startsWith(ROOT + '/');
const rel = (p: string) => p.slice(ROOT.length + 1);
const undos = new Map<string, { path: string; work?: string; index?: string }[]>();
let gen = 0;
const touch = () => { gen++; };

export const fakeGit: SkeinApi['git'] = {
  repo: async (_m, dir) => delay(inRepo(dir) ? ({ root: ROOT, prefix: dir === ROOT ? '' : rel(dir), branch, head: head().hash, ahead: 1, behind: 0, upstream: `origin/${branch}`, trunk: 'main', key: String(gen), changed: Object.fromEntries(diffTrees(head().tree, work).map(f => [f.path, f.status])) } as RepoState) : null),
  changes: async (_m, _r, s) => { const [a, b] = sides(s); const fs = diffTrees(a, b, s.path); if (s.scope !== 'commits' && s.scope !== 'turn') for (const f of fs) { const st = head().tree.get(f.path) !== index.get(f.path), un = index.get(f.path) !== work.get(f.path); f.staged = st ? (un ? 'part' : 'yes') : 'no'; } return delay(fs); },
  counts: async (_m, _r, specs) => delay(specs.map((s): ScopeCounts => { try { const fs = diffTrees(...sides(s)); return { files: fs.length, add: fs.reduce((n, f) => n + f.add, 0), del: fs.reduce((n, f) => n + f.del, 0) }; } catch { return { files: 0, add: 0, del: 0 }; } })),
  show: async (_m, _r, p, rev) => { const t = resolveTree(rev).get(p); if (t == null) throw new Error(`${p} is not in ${rev}`); return delay(t); },
  commits: async (_m, _r, n) => delay(commits.slice(branches[branch] ?? 0, (branches[branch] ?? 0) + n).map((c): Commit => ({ hash: c.hash, short: c.hash.slice(0, 7), subject: c.subject, when: c.when, author: 'You' }))),
  branches: async () => delay(Object.keys(branches).map((name): Branch => ({ name, current: name === branch, when: name === branch ? '2 hours ago' : '3 days ago' }))),
  switch: async (_m, _r, b, create) => { if (create) { if (branches[b] != null) throw new Error(`a branch named '${b}' already exists`); branches[b] = branches[branch]; } else if (branches[b] == null) throw new Error(`invalid reference: ${b}`); branch = b; touch(); },
  push: async () => { await delay(0, 200); return { pr: `https://github.com/example/skein/compare/${branch}?expand=1` }; },
  snapshot: async () => treeId(work),
  files: async () => delay([...work.keys()].sort()),
  webUrl: async (_m, _r, p) => `https://github.com/example/skein/blob/${branch}/${p}`,
  stage: async (_m, _d, ps, on) => { for (const p of ps) { const src = on ? work : head().tree; if (src.has(p)) index.set(p, src.get(p)!); else index.delete(p); } touch(); },
  revert: async (_m, _d, ps): Promise<RevertUndo> => {
    const id = 'u' + Date.now();
    undos.set(id, ps.map(p => ({ path: p, work: work.get(p), index: index.get(p) })));
    for (const p of ps) { const h = head().tree.get(p); if (h == null) { work.delete(p); index.delete(p); } else { work.set(p, h); index.set(p, h); } }
    touch(); return { id, paths: ps };
  },
  unrevert: async (_m, _d, u) => { for (const x of undos.get(u.id) || []) { if (x.work == null) work.delete(x.path); else work.set(x.path, x.work); if (x.index == null) index.delete(x.path); else index.set(x.path, x.index); } undos.delete(u.id); touch(); },
  commit: async (_m, _d, message, o = {}) => {
    if (o.branch) await fakeGit.switch('local', ROOT, o.branch, true);
    const staged = diffTrees(head().tree, index).length > 0;
    if (!staged && o.all) for (const [p, t] of work) index.set(p, t);
    if (!staged && o.all) for (const p of [...index.keys()]) if (!work.has(p)) index.delete(p);
    if (!diffTrees(head().tree, index).length) throw new Error('nothing to commit, working tree clean');
    commits.unshift({ hash: hex(commits.length + 1) + 'd4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4', subject: message.split('\n')[0], when: 'just now', tree: new Map(index), parent: branches[branch] });
    for (const b of Object.keys(branches)) if (b !== branch) branches[b]++;
    branches[branch] = 0; touch();
  },
  log: async (_m, _d, n) => (await fakeGit.commits('local', ROOT, n)).map(c => ({ hash: c.short, subject: c.subject, when: c.when })),
  status: async () => ({ isRepo: true, branch, files: [] }),
  diff: async () => '',
};

/** fs over the fake project; anything outside it is left to the caller. */
export const fakeFs = {
  owns: (p: string) => inRepo(p),
  files: async () => [...work.keys()].sort(),
  isFile: (p: string) => work.has(rel(p)) || !!fakeMedia[rel(p)],
  list: async (dir: string): Promise<DirEntry[]> => {
    dir = dir.replace(/[\/]+$/, '');
    const r = dir === ROOT ? '' : rel(dir) + '/';
    const kids = new Map<string, boolean>();
    for (const p of work.keys()) if (p.startsWith(r)) { const rest = p.slice(r.length); kids.set(rest.split('/')[0], rest.includes('/')); }
    if (!r) for (const d of ignored) kids.set(d, true);
    return delay([...kids].map(([name, d]) => ({ name, dir: d, hidden: name.startsWith('.') })).sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1)));
  },
  readBytes: async (p: string): Promise<Uint8Array> => {
    const r = rel(p);
    if (fakeMedia[r]) return new Uint8Array(await (await fetch(fakeMedia[r])).arrayBuffer());
    const t = work.get(r); if (t == null) throw new Error(`ENOENT: no such file, open '${p}'`);
    return new TextEncoder().encode(t);
  },
  read: async (p: string) => { const t = work.get(rel(p)); if (t == null) throw new Error(`ENOENT: no such file, open '${p}'`); return delay(t); },
  write: async (p: string, text: string) => { work.set(rel(p), text); touch(); await delay(0, 30); },
  /** An HTML preview's address: the project's files go to the dev server (scripts/dev-pages.mjs), which serves them
   *  as main serves skein-page:// in the app, the page's own text standing in for its file. */
  page: async (r: string, text: string): Promise<string> => {
    const files: Record<string, string> = {};
    const b64 = (u: Uint8Array) => { let s = ''; for (const c of u) s += String.fromCharCode(c); return btoa(s); };
    for (const f of new Set([...work.keys(), ...Object.keys(fakeMedia)])) if (!f.endsWith('.pdf')) files[f] = b64(await fakeFs.readBytes(ROOT + '/' + f));
    files[r] = b64(new TextEncoder().encode(text));
    await fetch('/__page/fake', { method: 'POST', body: JSON.stringify(files) });
    return `${location.origin}/__page/fake/${r.split('/').map(encodeURIComponent).join('/')}`;
  },
};
/** Mark a change from outside (an agent edited a file), for tests. */
export const fakeEdit = (p: string, text: string) => { work.set(p, text); touch(); };
