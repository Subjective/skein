// A stand-in for the main process, for looking at and testing the UI in a plain browser (`pnpm dev:web`).
// Data is a small sample; terminals echo what you type.
import type { SkeinBridge, SkeinEvent } from '@shared/api';
import { oneWriter, type Group, type Harness, type Machine, type PrInfo, type Settings, type ThreadMeta } from '@shared/types';
import { moveBlocked, sidesOf } from '@shared/move';
import { fakeEdit, fakeFs, fakeGit, ROOT } from './fakeRepo';
import { extraThreads, fakeChat } from './fakeChat';
import { fakeCommands, fakeOptions } from './fakeOptions';
import { bundledCommands } from '@shared/commands';
import { bundledOptions } from '@shared/models';
import { fromText, joinFrom } from '@shared/skein';
import { splitQueued } from '@shared/deliver';

const listeners = new Set<(e: SkeinEvent) => void>();
// a push is a copy, as IPC's is: the UI never shares an object the stand-in goes on changing (tests/ui queue Undo)
const emit = (e: SkeinEvent) => { const c = structuredClone(e); setTimeout(() => listeners.forEach(f => f(c)), 0); };
// files the app watches (fs.watch); __fakeEdit(rel, text) is an agent writing one of the project's files
const watched = new Map<string, string[]>();
if (typeof window !== 'undefined') (window as unknown as { __fakeEdit: (rel: string, text: string) => void }).__fakeEdit = (rel, text) => {
  fakeEdit(rel, text);
  for (const [machine, ps] of watched) { const hit = ps.filter(p => p === ROOT + '/' + rel); if (hit.length) emit({ type: 'fs.changed', machine, paths: hit }); }
};
const now = Date.now(), min = 60_000;
/** Files outside the fake project that exist, so a reply's paths to them link (a Windows one among them). */
const ELSEWHERE = new Set(['C:/Users/you/Pictures/fun.png', '/etc/hosts']);
const machines: Machine[] = [
  { id: 'local', name: 'This PC', os: 'Windows', link: 'up', has: ['claude', 'codex', 'agy', 'pi'], home: 'C:\\Users\\you' },
  { id: 'linux', name: 'linux', os: 'Linux', link: 'up', has: ['claude', 'codex'], ssh: { host: 'linux-dev' }, home: '/home/you' },
  { id: 'build', name: 'build-07', os: 'Linux', link: 'down', has: ['codex'], ssh: { host: 'build-07' }, note: 'Connection timed out' },
];
const T = (id: string, harness: Harness, machine: string, dir: string, title: string, ageMin: number, x: Partial<ThreadMeta> = {}): ThreadMeta =>
  ({ id, harness, machine, dir, title, sessionId: id + '-session', createdAt: now - ageMin * min - 3600_000, updatedAt: now - ageMin * min, status: 'idle', drive: oneWriter(harness) ? 'chat' : undefined, ...x });
const threads: ThreadMeta[] = [
  T('t1', 'claude', 'local', '~/projects/skein', 'Fix session-restore race', 0, { status: 'running' }),
  T('t2', 'claude', 'local', '~/projects/skein', 'Plan image paste over SSH', 5, { status: 'wait', pinned: true }),
  T('t3', 'codex', 'local', '~/projects/skein', 'Add timestamps to chat rows', 1440),
  T('t4', 'claude', 'local', '~/projects/dotfiles', 'Tidy PowerShell profile', 5760),
  T('t5', 'codex', 'linux', '~/repo/trade-ticker', 'Refactor queue worker', 2, { status: 'running' }),
  T('t6', 'codex', 'linux', '~/repo/trade-ticker', 'Profile slow orders query', 14),
  T('t7', 'claude', 'linux', '~/repo/etl-config', 'Migrate ETL config to TOML', 30, { status: 'unread' }),
  T('t8', 'codex', 'build', '~/ci', 'Bump lockfile to fix CI', 300, { status: 'error' }),
];
threads.push(...extraThreads(T));
// thread groups (?groups): a coordinator (g0) started the rest with the Skein MCP; g4 was started by g3. Behind a
// flag, so the other specs keep their sample
const groupScene = typeof location !== 'undefined' && new URLSearchParams(location.search).has('groups');
if (groupScene) {
  const G = (id: string, h: Harness, m: string, dir: string, title: string, age: number, created: number, x: Partial<ThreadMeta>) => T(id, h, m, dir, title, age, { createdAt: now - created * min, ...x });
  threads.push(
    G('g0', 'claude', 'local', '~/projects/skein', 'Coordinate thread groups', 0, 200, { status: 'running', group: 'skein', queue: [
      { id: 'qn1', text: fromText('g6', 'Group menus', 'Group menus are in: rename, colour and archive with Undo. Ready for a look.') },
      { id: 'qn2', text: 'Then check the sidebar on Windows' },
      // messages from threads that waited together: one batch (shared/deliver)
      { id: 'qn3', text: joinFrom([fromText('g1', 'Thread store and groups', 'Store migration is merged; archived threads kept their groups.'), fromText('g3', 'Skein MCP server', 'Blocked: the ssh -R forward needs your approval.')]) },
    ] }),
    G('g1', 'codex', 'local', '~/projects/skein', 'Thread store and groups', 12, 190, { status: 'unread', group: 'skein', spawnedBy: 'g0', branch: 'store/groups' }),
    G('g2', 'claude', 'local', '~/projects/skein', 'Groups view in the sidebar', 0, 180, { status: 'running', group: 'skein', spawnedBy: 'g0' }),
    G('g3', 'claude', 'linux', '~/src/skein-mcp', 'Skein MCP server', 3, 170, { status: 'wait', group: 'skein', spawnedBy: 'g0', ask: 'Run this command: ssh -R 0:127.0.0.1:4977 linux' }),
    G('g4', 'codex', 'linux', '~/src/skein-mcp', 'Eval the MCP tool picks', 0, 120, { status: 'running', group: 'skein', spawnedBy: 'g3' }),
    G('g5', 'agy', 'local', '~/projects/skein', 'Thread chips in replies', 9, 160, { status: 'error', group: 'skein', spawnedBy: 'g0' }),
    G('g6', 'claude', 'local', '~/projects/skein', 'Group menus', 1, 150, { status: 'unread', group: 'skein', spawnedBy: 'g0' }),
    G('a1', 'claude', 'local', '~/projects/skein', 'Spike: tmux control mode', 9000, 9100, { archived: true }),
    G('a2', 'codex', 'linux', '~/repo/trade-ticker', 'Old orders index', 12000, 12100, { archived: true }),
    G('a3', 'claude', 'local', '~/projects/dotfiles', 'Try zsh plugins', 15000, 15100, { archived: true }),
    G('g7', 'codex', 'local', '~/projects/skein', 'Group colour tokens', 95, 140, { group: 'skein', spawnedBy: 'g0' }),
  );
  for (const [id, g, by] of [['t6', 'ticker', undefined], ['t5', 'ticker', 't6'], ['t8', 'ticker', 't6'], ['t7', 'etl', undefined]] as const) Object.assign(threads.find(t => t.id === id)!, { group: g, spawnedBy: by });
}
// the group scene's pull requests (core/prs finds them in a thread's output and pushes); #226 is shared by two threads
const ago = (m: number) => Date.now() - m * 60_000;
const fakePrs: PrInfo[] = !groupScene ? [] : [
  { url: 'https://github.com/Subjective/skein/pull/226', repo: 'Subjective/skein', n: 226, title: 'groups: thread store, sidebar view and skein MCP', state: 'open', checks: { pass: 2, fail: 0, pending: 1 }, updated: ago(4), threads: ['g1', 'g2'] },
  { url: 'https://github.com/Subjective/skein/pull/224', repo: 'Subjective/skein', n: 224, title: 'mcp: start, message and read threads', state: 'draft', checks: { pass: 0, fail: 1, pending: 0 }, updated: ago(30), threads: ['g3'] },
  { url: 'https://github.com/Subjective/skein/pull/221', repo: 'Subjective/skein', n: 221, title: 'tokens: group colours', state: 'merged', checks: { pass: 3, fail: 0, pending: 0 }, updated: ago(180), threads: ['g7'] },
];
let groups: Group[] = !groupScene ? [] : [
  { id: 'skein', name: 'Skein: thread groups', color: 'violet', createdAt: now - 200 * min },
  { id: 'ticker', name: 'Trade ticker latency', color: 'green', createdAt: now - 300 * min },
  { id: 'etl', name: 'ETL to TOML', color: 'orange', createdAt: now - 400 * min },
];
const setGroups = (g: Group[]) => { groups = g; emit({ type: 'groups', groups }); };
// ?threads=N adds N older threads across a few projects (for measuring speed with a long sidebar)
const manyScene = typeof location !== 'undefined' ? Number(new URLSearchParams(location.search).get('threads') || 0) : 0;
for (let i = 0; i < manyScene; i++) threads.push(T('m' + i, i % 3 ? 'claude' : 'codex', i % 4 ? 'local' : 'linux', `~/projects/app-${i % 12}`, `Older thread ${i + 1}`, 60 * 24 * 2 + i * 37));
// what the background processes print (fakeChat's "background"): chat.taskOutput
const devLog = `> skein@0.1.0 dev /Users/you/projects/skein
> electron-vite dev

vite v6.3.5 building SSR bundle for development...
✓ 41 modules transformed.
out/main/index.js  212.48 kB
built in 1.21s.

build the electron main process successfully

-----

dev server running for the electron renderer process at:

  ➜  Local:   http://localhost:5173/
  ➜  Network: use --host to expose

start electron app...
[main] restored 8 threads, 3 panes
11:42:07 [vite] hmr update /src/views/chat/ChatView.tsx
11:42:31 [vite] hmr update /src/views/chat/Transcript.tsx`;
const tails: Record<string, string> = {
  bg1: devLog,
  bg2: ' ✓ sessions/store.test.ts (12 tests) 41ms\n ✓ sessions/lock.test.ts (9 tests) 18ms\n\n Test Files  2 passed (2)\n      Tests  21 passed (21)\n\n Waiting for file changes...',
  bg4: 'vite v6.3.5 building for production...\n✓ 412 modules transformed.\nbuilt in 4.12s',
};
Object.assign(threads[0], { model: 'opus', effort: 'medium', perm: 'acceptEdits', ctx: 38, ctxTokens: { used: 76_400, max: 200_000, compactAt: 167_000, parts: [
  // Claude Code's breakdown (getContextUsage categories), adding up to `used`
  { id: 'system_prompt', name: 'System prompt', tokens: 3_100 }, { id: 'system_tools', name: 'System tools', tokens: 14_700 }, { id: 'mcp', name: 'MCP', tokens: 3_100 },
  { id: 'memory_files', name: 'Memory files', tokens: 4_300 }, { id: 'skills', name: 'Skills', tokens: 2_700 }, { id: 'custom_agents', name: 'Custom agents', tokens: 500 },
  { id: 'messages', name: 'Messages', tokens: 48_000 },
] }, branch: 'fix/restore-race' });
// Codex reports used of the window, not where it compacts
Object.assign(threads[2], { ctx: 12, ctxTokens: { used: 31_200, max: 258_400 } });
Object.assign(threads[6], { drive: 'term' });
// ?ctx=N fills a Claude and a Codex thread's context to N% (for looking at the context popup at other levels)
const ctxScene = typeof location !== 'undefined' ? Number(new URLSearchParams(location.search).get('ctx') || NaN) : NaN;
if (ctxScene >= 0) for (const t of [threads[0], threads[2]]) { t.ctx = ctxScene; t.ctxTokens!.used = Math.round(ctxScene / 100 * t.ctxTokens!.max); delete t.ctxTokens!.parts; }
const chat = fakeChat(emit, threads);
let settings: Settings = { theme: 'dark', vim: true, leader: 'ctrl-space', sideView: 'grouped', defaultView: 'chat', notify: 'waiting', vimrc: '" Skein vimrc\n\ninoremap jk <Esc>\n' };
const kv = new Map<string, unknown>();
let ptyN = 0;
const lines = new Map<string, string>();
// the shell's last command and the spec it runs under, so `claude` / `codex` typed in a shell is adopted (pty.adopt)
const ran = new Map<string, { cmd: string; machine: string; cwd: string; thread?: string }>();
/** Which thread each fake terminal runs. */
const termOf = new Map<string, string>();

// SSH scenes (G5), chosen with ?ssh= in the URL so other UI tests see no dialogs:
//   auth: connecting build-07 asks for a key passphrase   code: a verification code   hostkey: a new host key
//   drop: linux drops its link after a second and reconnects   (no flag: build-07 stays down)
const sshScene = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('ssh') : null;
const setM = (m: Machine, p: Partial<Machine>) => { if (!machines.some(x => x.id === m.id)) return; Object.assign(m, p); emit({ type: 'machine', machine: { ...m } }); };
const waiting = new Map<string, Machine>();
// __fakeLink(id, link) is a machine's connection changing on its own
if (typeof window !== 'undefined') (window as unknown as { __fakeLink: (id: string, link: Machine['link']) => void }).__fakeLink = (id, link) => setM(machines.find(m => m.id === id)!, { link });
async function fakeConnect(id: string): Promise<Machine> {
  const m = machines.find(x => x.id === id)!;
  if (!m.ssh) return m;
  if (m.link === 'up') {
    if (sshScene === 'drop' && id === 'linux') setTimeout(() => { setM(m, { link: 'reconnecting', persist: 'tmux' }); setTimeout(() => setM(m, { link: 'up' }), 3000); }, 1000);
    return m;
  }
  setM(m, { link: 'connecting', note: undefined });
  const kind = sshScene === 'auth' ? 'passphrase' : sshScene === 'code' ? 'code' : sshScene === 'hostkey' ? 'hostkey' : null;
  setTimeout(() => {
    if (!kind) { setM(m, { link: 'down', note: 'Connection timed out' }); return; }
    const pid = 'ap-' + Math.random().toString(36).slice(2, 8);
    waiting.set(pid, m);
    setM(m, { link: 'auth' });
    emit({ type: 'auth', prompt: kind === 'hostkey'
      ? { machine: id, id: pid, kind, secret: false, host: m.ssh!.host, fingerprint: 'ED25519 SHA256:9vVq3b+Kd2h0Lr7XcP1mN8tYw4sQe6uJ5aZ0fG2iH1o', text: `The authenticity of host '${m.ssh!.host}' can't be established.` }
      : kind === 'code' ? { machine: id, id: pid, kind, secret: false, text: 'Verification code: ' }
      : { machine: id, id: pid, kind, secret: true, text: "Enter passphrase for key '/home/you/.ssh/id_ed25519': " } });
  }, 400);
  return m;
}
async function fakeAnswer(pid: string, v: string | null) {
  const m = waiting.get(pid); if (!m) return;
  waiting.delete(pid);
  emit({ type: 'auth.done', id: pid });
  if (v === null) { setM(m, { link: 'down', note: 'Sign-in cancelled' }); return; }
  setM(m, { link: 'connecting' });
  setTimeout(() => setM(m, { link: 'up', note: undefined, persist: 'tmux' }), 600);
}

export const fakeApi: SkeinBridge = {
  on: fn => { listeners.add(fn); return () => listeners.delete(fn); },
  setTheme: () => {},
  app: {
    info: async () => ({ platform: /Mac/.test(navigator.platform) ? 'mac' : 'win', version: 'dev', home: '~', pty: true }),
    load: async k => kv.get(k), save: async (k, v) => { kv.set(k, v); },
    settings: async () => settings, setSettings: async p => (settings = { ...settings, ...p }),
    openPath: async p => { (window as unknown as { __opened?: string[] }).__opened = [...((window as unknown as { __opened?: string[] }).__opened || []), p]; },
    reveal: async p => { (window as unknown as { __revealed?: string[] }).__revealed = [...((window as unknown as { __revealed?: string[] }).__revealed || []), p]; },
    openExternal: async url => { (window as unknown as { __external?: string[] }).__external = [...((window as unknown as { __external?: string[] }).__external || []), url]; }, notify: async () => {},
    unsaved: n => { (window as unknown as { __unsaved?: number }).__unsaved = n; }, leave: async () => { (window as unknown as { __left?: number }).__left = ((window as unknown as { __left?: number }).__left || 0) + 1; },
  },
  machines: {
    list: async () => machines, add: async (name, ssh) => { const m: Machine = { id: name, name, ssh, link: 'down', has: [] }; machines.push(m); emit({ type: 'machine', machine: { ...m } }); for (const t of threads) if (t.machine === m.id) emit({ type: 'thread', thread: t }); return m; },
    remove: async id => { machines.splice(machines.findIndex(m => m.id === id), 1); }, connect: async id => fakeConnect(id), answer: async (id, v) => fakeAnswer(id, v), sshHosts: async () => ['devbox', 'gpu-01'],
  },
  fs: {
    list: async (_m, dir) => fakeFs.owns(dir) ? fakeFs.list(dir) : /\.config\/skein\/?$/.test(dir) ? [{ name: 'vimrc', dir: false, hidden: false }] : (dir.split(/[\\/]/).length > 4 ? [] : ['projects', 'repo', 'scratch', '.config', 'notes.md'].map(n => ({ name: n, dir: !n.includes('.') || n === '.config', hidden: n.startsWith('.') }))),
    read: async (_m, p) => (fakeFs.owns(p) ? fakeFs.read(p) : /\.config\/skein\/vimrc$/.test(p) ? settings.vimrc : ''), readBytes: async (_m, p) => (fakeFs.owns(p) ? fakeFs.readBytes(p) : new Uint8Array()), copyFile: async (m, p) => { (window as unknown as { __copiedFile?: string }).__copiedFile = m + ':' + p; }, write: async (_m, p, t) => { if (fakeFs.owns(p)) await fakeFs.write(p, t); }, resolve: async (_m, p) => p, page: async (_m, root, r, text) => (fakeFs.owns(root) ? fakeFs.page(r, text) : 'about:blank'),
    watch: (m, ps) => { watched.set(m, ps); },
    areFiles: async (_m, ps) => ps.map(p => (fakeFs.owns(p) ? fakeFs.isFile(p) : ELSEWHERE.has(p))),
    find: async (_m, dir) => (fakeFs.owns(dir) ? fakeFs.files() : ['README.md', 'package.json', 'src/main/index.ts', 'src/core/pty.ts', 'src/core/files.ts', 'src/renderer/src/shell/App.tsx', 'src/renderer/src/shell/overlays.tsx', 'docs/VIM-MODEL.md']),
  },
  threads: {
    list: async () => structuredClone(threads), discover: async () => [],
    create: async spec => {
      // a new worktree lands under ~/.skein/worktrees/<repo>/<name>, as core/git addWorktree makes it (outside a
      // repository the thread starts in the folder)
      const dir = spec.worktree && fakeFs.owns(spec.dir) ? `~/.skein/worktrees/${spec.dir.split('/').pop()}/a1b2c3` : spec.dir;
      const t = T('n' + Date.now(), spec.harness, spec.machine, dir, spec.side ? 'New side chat' : 'New thread', 0, { parent: spec.parent, side: spec.side, model: spec.model, effort: spec.effort, perm: spec.perm, group: spec.group });
      threads.unshift(t); chat.fork(spec, t); return t;
    },
    update: async (id, patch) => {
      const t = threads.find(x => x.id === id)!, before = { ...t };
      Object.assign(t, before.archived && patch.archived === false ? { restoredAt: Date.now() } : {}, patch); emit({ type: 'thread', thread: t });
      if (patch.model !== undefined || patch.effort !== undefined || patch.perm !== undefined) chat.settings.changed(before, t);
      return t;
    },
    history: async id => chat.history(id),
    // a subagent's turns are all in its event here
    sub: async () => ({ events: [] }),
    // moving copies nothing here: the record follows after a short wait, or the reason it can't comes back
    move: async (id, machine, dir) => {
      const t = threads.find(x => x.id === id)!, m = machines.find(x => x.id === machine)!;
      const sides = sidesOf(threads, id), why = moveBlocked(t, m, dir, sides);
      await new Promise(r => setTimeout(r, 250));
      if (why) throw new Error(why);
      // its side chats go along (main/services)
      for (const x of [t, ...sides]) { Object.assign(x, { machine, dir, status: 'idle', updatedAt: Date.now() }); emit({ type: 'thread', thread: { ...x } }); }
      return { ...t };
    },
    prs: async ids => fakePrs.map(p => ({ ...p, threads: p.threads.filter(t => ids.includes(t)) })).filter(p => p.threads.length),
  },
  // Claude Code's one writer (core/handoff): chat's first send closes the thread's parked terminal, which resumes later
  chat: {
    send: async (id, msg) => {
      const t = threads.find(x => x.id === id);
      if (t && oneWriter(t.harness)) for (const [pid, th] of termOf) if (th === id) { termOf.delete(pid); emit({ type: 'pty.exit', id: pid, code: null, handoff: true }); }
      return chat.send(id, msg);
    },
    interrupt: chat.interrupt, answer: chat.answer, drive: async (id, view) => { await fakeApi.threads.update(id, { drive: view }); }, follow: () => {}, steerQueued: chat.queue.steer, dropQueued: chat.queue.remove, editQueued: chat.queue.edit, orderQueue: chat.queue.order, resumeQueue: chat.queue.resume, holdQueued: chat.queue.hold, splitQueued: (id, q) => splitQueued({ send: (t, m) => fakeApi.chat.send(t, m), editQueued: chat.queue.edit, dropQueued: chat.queue.remove, orderQueue: chat.queue.order }, x => threads.find(t => t.id === x)!, id, q), info: chat.info, mcp: chat.mcp,
    taskOutput: async (_id, task) => ({ text: tails[task] ?? '' }),
    stopTask: async (id, task) => { const t = threads.find(x => x.id === id)!; await fakeApi.threads.update(id, { tasks: t.tasks?.map(x => (x.id === task ? { ...x, status: 'stopped' as const, ended: Date.now() } : x)) }); },
    dismissTask: async (id, task) => { const t = threads.find(x => x.id === id)!; await fakeApi.threads.update(id, { tasks: t.tasks?.filter(x => x.id !== task) }); },
  },
  pty: {
    spawn: async spec => {
      const id = 'fake' + ++ptyN; lines.set(id, ''); if (spec.run.kind === 'shell') ran.set(id, { cmd: '', machine: spec.machine, cwd: spec.cwd });
      if (spec.thread) termOf.set(id, spec.thread);
      const prompt = spec.run.kind === 'shell' ? 'PS ' + spec.cwd + '> ' : `\x1b[1m${spec.run.kind}\x1b[0m (mock terminal: no harness in a browser)\r\n> `;
      emit({ type: 'pty.data', id, data: prompt });
      return id;
    },
    write: (id, d) => {
      // a shell ends on `exit [code]`, or ctrl-d on an empty line
      const quit = ran.has(id) && ((d === '\x04' && !lines.get(id)) || (d === '\r' && /^\s*exit(\s+\d+)?\s*$/.test(lines.get(id) || '')));
      if (quit) { const code = Number(/\d+/.exec(lines.get(id) || '')?.[0] || 0); lines.delete(id); ran.delete(id); emit({ type: 'pty.data', id, data: '\r\n' }); emit({ type: 'pty.exit', id, code }); return; }
      if (d === '\r' && ran.has(id)) ran.get(id)!.cmd = lines.get(id) || '';
      if (d === '\r') { emit({ type: 'pty.data', id, data: '\r\n' + (lines.get(id) ? 'mock: ' + lines.get(id) + '\r\n' : '') + '> ' }); lines.set(id, ''); return; }
      if (d === '\x7f') { lines.set(id, (lines.get(id) || '').slice(0, -1)); emit({ type: 'pty.data', id, data: '\b \b' }); return; }
      lines.set(id, (lines.get(id) || '') + d); emit({ type: 'pty.data', id, data: d });
    },
    resize: () => {}, kill: id => { termOf.delete(id); },
    adopt: async id => {
      const r = ran.get(id), h = r?.cmd.trim().split(/\s+/)[0];
      if (!r || r.thread || (h !== 'claude' && h !== 'codex')) return null;
      const t = await fakeApi.threads.create({ harness: h, machine: r.machine, dir: r.cwd, view: 'term' });
      r.thread = t.id; if (h === 'claude') t.drive = 'term'; emit({ type: 'thread', thread: { ...t } });
      return t;
    },
  },
  // a forward "succeeds" on the port itself (the page loads from this computer); a machine that is down fails
  browser: {
    forward: async (m, port) => { await new Promise(r => setTimeout(r, 150)); const x = machines.find(y => y.id === m); if (x?.ssh && x.link !== 'up') throw new Error(x.note || 'Connection timed out'); return port; },
    keys: () => {},
  },
  images: { toInbox: async (_m, _png, name) => '~/.skein/inbox/' + (name || 'paste.png') },
  git: fakeGit,
  // what the harnesses answer (fakeOptions: Claude Code 2.1.329's list, Codex model/list shaped); a machine that is down can't be asked
  groups: {
    list: async () => structuredClone(groups),
    create: async (name, ids) => {
      const g: Group = { id: 'grp' + Date.now(), name, color: (['blue', 'pink', 'cyan', 'red'] as const)[groups.length % 4], createdAt: Date.now() };
      setGroups([...groups, g]);
      for (const id of ids ?? []) { const t = threads.find(x => x.id === id); if (t) { t.group = g.id; emit({ type: 'thread', thread: t }); } }
      return g;
    },
    update: async (id, patch) => { const g = { ...groups.find(x => x.id === id)!, ...patch } as Group; setGroups(groups.map(x => (x.id === id ? g : x))); return g; },
    move: async (id, target, edge) => { const g = groups.find(x => x.id === id), rest = groups.filter(x => x.id !== id), i = rest.findIndex(x => x.id === target); if (!g || i < 0) return; rest.splice(edge === 'before' ? i : i + 1, 0, g); setGroups(rest); },
    remove: async id => { for (const t of threads) if (t.group === id) { t.group = undefined; emit({ type: 'thread', thread: t }); } setGroups(groups.filter(g => g.id !== id)); },
  },
  layout: { answer: (id, result, error) => { (window as unknown as { __layout?: Record<string, unknown> }).__layout = { ...(window as unknown as { __layout?: Record<string, unknown> }).__layout, [id]: error ?? result }; } },
  harness: {
    options: async (m, h) => {
      await new Promise(r => setTimeout(r, 60));
      const x = machines.find(y => y.id === m);
      return x?.ssh && x.link !== 'up' ? bundledOptions(h, x.note || 'Connection timed out') : fakeOptions(h);
    },
    commands: async (m, h, dir) => {
      await new Promise(r => setTimeout(r, 60));
      const x = machines.find(y => y.id === m);
      return x?.ssh && x.link !== 'up' ? bundledCommands(h, x.note || 'Connection timed out') : fakeCommands(h, dir);
    },
  },
};
