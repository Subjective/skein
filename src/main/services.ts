// The implementation of SkeinApi: thin glue from IPC to the core modules. No Electron imports here except
// through the `shell` argument, so the same object could sit behind another transport.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { SkeinApi } from '../shared/api';
import { bundledCommands } from '../shared/commands';
import { bundledOptions, SettingsNotices } from '../shared/models';
import { oneWriter, type Machine, type Settings, type ThreadMeta } from '../shared/types';
import { unimplemented, type ChatDriver, type Harnesses } from '../core/chat';
import { emit } from '../core/events';
import { Watcher } from '../core/watch';
import { Forwards, Reverses } from '../core/forward';
import { Groups } from '../core/groups';
import { SkeinMcp } from '../core/skein/mcp';
import { skeinTools } from '../core/skein/tools';
import { deliver, splitQueued } from '../shared/deliver';
import { askLine } from '../shared/skein';
import { log } from '../core/log';
import * as files from '../core/files';
import { LINK_FAILED, run } from '../core/exec';
import { installSkill } from '../core/skein/skill';
import * as git from '../core/git';
import { Pages } from '../core/pages';
import { toInbox } from '../core/images';
import { Machines } from '../core/machines';
import { machineIO, moveBlocked, moveSession, sidesOf } from '../core/move';
import { Ptys, ptyAvailable } from '../core/pty';
import { Handoff } from '../core/handoff';
import { claudeSessionOf, cwdOf, harnessOf, harnessUnder, listProcs, treeOf } from '../core/detect';
import { Follows, locate } from '../core/follow';
import { claudeContextUsed } from '../core/harness/claude/history';
import { piContextUsed } from '../core/harness/pi/history';
import { extensionArgs } from '../core/harness/pi/rpc';
import type { Store } from '../core/store';
import { carriedEvents, carriedPrompts, ownEvents } from '../core/side';
import { Threads } from '../core/threads';
import { Prs } from '../core/prs';

export const DEFAULT_VIMRC = `" Skein vimrc
" Applies to composers, readers (terminal scrollback included) and app NORMAL.
" A terminal's input line belongs to the program running in it, so these maps do not apply there.

inoremap jk <Esc>
`;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system', vim: true, leader: 'ctrl-space', sideView: 'grouped', defaultView: 'chat', notify: 'waiting', vimrc: DEFAULT_VIMRC,
};

export interface ShellHooks {
  version: string;
  home: string;
  openExternal(url: string): Promise<void>;
  /** Show a local file in the system's file manager. */
  reveal(path: string): void;
  /** Put a local file on the system clipboard as a file. */
  copyFile(path: string): Promise<void>;
  /** Open a local file in its default app: '' when it opened, else the error. */
  openPath(path: string): Promise<string>;
  notify(title: string, body: string, thread?: string): void;
  /** The keys Skein keeps while a Browser tab's page has focus (main's before-input-event reads them). */
  browserKeys?(keys: string[]): void;
  /** How many open files have unsaved text (closing the window asks first while any do). */
  unsaved(n: number): void;
  /** Go on with the close or quit the unsaved prompt held back. */
  leave(): void;
}

export function createServices(store: Store, shell: ShellHooks, harnesses: Harnesses = unimplemented) {
  const machines = new Machines(store);
  const pages = new Pages((m, p, cap) => files.readBytes(M(m), p, cap));
  const threads = new Threads(store);
  const groups = new Groups(store);
  const ptys = new Ptys(id => machines.get(id), { whenUp: id => machines.whenUp(id) });
  // each time an SSH machine comes up, pick up sessions that were started there outside Skein
  const sessionsOn = async (m: Machine, limit: number) => (harnesses.sessions ? harnesses.sessions(m, limit) : []);
  machines.onUp(m => { sessionsOn(m, 60).then(f => threads.discover(m.id, f, true), e => log('ssh', m.id, 'discovery failed', (e as Error).message)); });
  const drivers = new Map<string, ChatDriver>();
  // While Skein's chat driver runs a turn (and a few seconds after, for trailing writes), the transcript's new lines
  // are ours: the driver pushes them itself. Other writers are followed from the transcript (core/follow).
  const ownUntil = new Map<string, number>();
  // Every chat push goes through here, so a settings notice knows whether it is still the thread's last line
  const settings = new SettingsNotices((thread, e, replace) => chatEvent(thread, e, replace), randomUUID);
  const chatEvent = (thread: string, event: import('../shared/types').ThreadEvent, replace?: boolean) => {
    settings.seen(thread, event.id);
    // what the thread waits on you for, in a line, for pages (the bridge's thread.ask); it goes when the wait ends
    if (event.t === 'approval') threads.update(thread, { ask: askLine(event.request) });
    emit({ type: 'chat', thread, event, replace });
  };
  const host = {
    machine: (id: string) => machines.get(id),
    thread: (id: string) => threads.get(id),
    update: (id: string, patch: Partial<import('../shared/types').ThreadMeta>) => {
      if (patch.status) ownUntil.set(id, patch.status === 'running' || patch.status === 'wait' ? Infinity : Date.now() + 5000);
      threads.update(id, patch.status && patch.status !== 'wait' && threads.get(id).ask ? { ...patch, ask: undefined } : patch);
    },
    event: (thread: string, event: import('../shared/types').ThreadEvent, replace?: boolean) => chatEvent(thread, event, replace),
    // what the driver's process writes as it exits is its own; a turn that starts meanwhile keeps the thread
    closing: (id: string, on: boolean) => ownUntil.set(id, on || ['running', 'wait'].includes(threads.get(id).status) ? Infinity : Date.now() + 5000),
    drop: (thread: string, ids: string[]) => { if (ids.length) emit({ type: 'chat.drop', thread, ids }); },
    own: (id: string) => { if ((ownUntil.get(id) ?? 0) < Date.now() + 5000) ownUntil.set(id, Date.now() + 5000); },
    skein: (id: string) => skeinUrl(id),
  };
  const driver = (id: string) => {
    let d = drivers.get(id);
    if (!d) { d = harnesses.driver(threads.get(id), host); drivers.set(id, d); }
    return d;
  };
  /** The chat opened a thread with no context count: its driver asks the harness for one (ChatDriver.open). What a
   *  resumed session writes meanwhile is the driver's, not another writer's. Claude Code and Pi: only while chat drives. */
  const opened = (id: string) => {
    const t = threads.get(id);
    if (t.ctxTokens || !t.sessionId || t.external || (oneWriter(t.harness) && (t.drive === 'term' || ptys.hasThread(id)))) return;
    const d = driver(id); if (!d.open) return;
    ownUntil.set(id, Infinity);
    void d.open().catch(e => log('chat', 'open', (e as Error).message)).finally(() => { if (!['running', 'wait'].includes(threads.get(id).status)) ownUntil.set(id, Date.now() + 5000); });
  };
  const M = (id: string) => machines.get(id);
  /** The threads Skein lists. A removed machine's stay in the store, out of every list, and are back if it is added again. */
  const listed = () => threads.list().filter(t => machines.has(t.machine));
  const watcher = new Watcher(M, (machine, paths) => emit({ type: 'fs.changed', machine, paths }));
  machines.onUp(m => watcher.up(m.id));
  // Skein's skills (skein-pages, skein-coordinator) in every harness's skills folder, on this computer now and on each machine as it comes up
  const putSkill = (m: Machine) => { installSkill(m, files).then(w => { if (w.length) log('skill', m.id, 'wrote', w.join(', ')); }, e => log('skill', m.id, 'not installed', (e as Error).message)); };
  machines.onUp(putSkill);
  putSkill(machines.get('local'));
  const forwards = new Forwards(M);
  // The Skein MCP (core/skein): every session Skein starts gets it, with a URL of its own that says which thread asks
  /** The queue item each thread's composer is editing (holdQueued): delivery leaves it alone. */
  const held = new Map<string, string | null>();
  const layoutAsks = new Map<string, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  const mcp = new SkeinMcp(skeinTools({
    threads: listed,
    thread: id => threads.find(id),
    update: (id, patch) => threads.update(id, patch),
    configure: (id, patch) => api.threads.update(id, patch),
    machines: () => machines.all(),
    groups,
    create: spec => api.threads.create({ ...spec, view: 'chat' }),
    // Antigravity can't steer a turn: a message to one waits for its turn to end
    send: (id, text, o) => deliver(api.chat, threads.get.bind(threads), id, text, { ...o, held: held.get(id), ...(threads.get(id).harness === 'agy' ? { deliver: 'queue' } : {}) }),
    history: id => historyOf(id),
    options: (m, h) => api.harness.options(m, h),
    save: async (m, path, text) => { await files.write(M(m), path, text); return files.resolve(M(m), path); },
    layout: (op, layout, version, at) => new Promise((ok, fail) => {
      const id = randomUUID();
      const timer = setTimeout(() => { layoutAsks.delete(id); fail(new Error("Skein's window didn't answer.")); }, 10_000);
      layoutAsks.set(id, { ok: v => { clearTimeout(timer); ok(v); }, fail: e => { clearTimeout(timer); fail(e); } });
      emit(op === 'get' ? { type: 'layout', id, op, workspace: at?.workspace } : { type: 'layout', id, op, layout, version, workspace: at?.workspace, switch: at?.switch });
    }),
  }));
  const mcpUp = mcp.start();
  const reverses = new Reverses(M, () => mcp.port);
  /** The Skein MCP's address for a thread's session, as its machine reaches it. null when it can't be reached. */
  const skeinUrl = async (id: string): Promise<string | null> => {
    try { await mcpUp; const t = threads.get(id); return `http://127.0.0.1:${await reverses.port(t.machine)}${mcp.path(id)}`; }
    catch (e) { log('mcp', id, 'no Skein MCP:', (e as Error).message); return null; }
  };
  // Live follow (core/follow): sessions written outside Skein's chat driver show up as they happen, and one
  // written by another process is that process's until you take over (ThreadMeta.external).
  const follows = new Follows({
    machine: M,
    thread: id => threads.find(id),
    bySession: sid => threads.bySession(sid),
    owner: id => ((ownUntil.get(id) ?? 0) > Date.now() ? 'driver' : ptys.hasThread(id) ? 'pty' : null),
    event: (thread, event, replace) => chatEvent(thread, event, replace),
    drop: (thread, ids) => emit({ type: 'chat.drop', thread, ids }),
    activity: (id, a) => {
      const t = threads.find(id); if (!t) return;
      const patch: Partial<import('../shared/types').ThreadMeta> = t.external ? {} : { external: Date.now() };
      if (a.state === 'running' && t.status !== 'running' && t.status !== 'wait') patch.status = 'running';
      else if (a.state === 'idle' && t.status === 'running') patch.status = 'idle';
      // a whole turn landed between two looks: still go through running, so an unseen thread gets its blue dot
      else if (a.state === 'idle' && a.ended) { threads.update(id, { ...patch, status: 'running' }); patch.status = 'idle'; }
      if (Object.keys(patch).length) threads.update(id, patch);
      if (patch.external) watchOwner();
    },
    read: t => harnesses.history(t, M(t.machine)),
    unknown: () => { void sessionsOn(M('local'), 150).then(f => { for (const t of threads.discover('local', f)) emit({ type: 'thread', thread: t }); }, () => {}); },
    moved: async (harness, sid) => {
      const open = ptys.threads().filter(p => p.pid && !M(p.machine).ssh && threads.find(p.thread)?.harness === 'claude');
      if (harness !== 'claude' || !open.length) return undefined;
      // Claude Code may write the new transcript a moment before it notes the new session for its process
      for (let i = 0; i < 4; i++) {
        const procs = await listProcs().catch(() => []);
        for (const p of open) {
          for (const pid of treeOf(procs, p.pid!)) {
            if (await claudeSessionOf(pid) !== sid) continue;
            log('detect', p.thread, 'moved to session', sid);
            return threads.update(p.thread, { sessionId: sid });
          }
        }
        await new Promise(r => setTimeout(r, 500));
      }
      return undefined;
    },
  });
  /** Back in the chat after the terminal drove: the context ring counts what the terminal's turns (or its /compact)
   *  left. Read from the transcript, as the parked terminal still owns the session. The split by kind is dropped:
   *  it is for the old count. */
  const termContext = async (id: string) => {
    const t = threads.get(id), max = t.ctxTokens?.max;
    if (!oneWriter(t.harness) || !max) return;
    const found = await locate(t, M(t.machine)); if (!found) return;
    const used = t.harness === 'pi' ? piContextUsed(found.text) : claudeContextUsed(found.text);
    if (used == null || used === t.ctxTokens!.used) return;
    const compactAt = t.ctxTokens!.compactAt;
    threads.update(id, { ctx: Math.min(100, Math.round((used / max) * 100)), ctxTokens: { used, max, ...(compactAt ? { compactAt } : {}) } });
  };
  /** A thread's whole record, read through the follower, so live pushes pick up exactly where it ends. */
  const historyOf = async (id: string) => {
    const t = threads.get(id);
    return (await follows.history(id).catch(() => null)) ?? harnesses.history(t, M(t.machine));
  };
  // a thread's pull requests, for pages (core/prs)
  const prs = new Prs({ thread: id => listed().find(t => t.id === id), machine: id => M(id), history: historyOf, update: (id, p) => { threads.update(id, p); } });
  // Claude Code and Pi: one writer per session between the chat driver and Skein's terminal (core/handoff)
  const handoff = new Handoff({
    hasTerm: id => ptys.hasThread(id),
    closeTerm: id => ptys.killThread(id, { handoff: true }),
    turnState: (id, o) => follows.turnState(id, o),
  });
  // The outside writer is gone: its process exited (this computer), or it has been quiet for half an hour (an SSH
  // machine, or a platform where a process can't be matched to its session). Then Skein may drive again.
  let ownerTimer: ReturnType<typeof setInterval> | null = null;
  const QUIET = 30 * 60_000;
  const checkOwners = async () => {
    const out = listed().filter(t => t.external);
    if (!out.length) { if (ownerTimer) clearInterval(ownerTimer); ownerTimer = null; return; }
    const local = out.some(t => !M(t.machine).ssh) ? await listProcs().catch(() => null) : null;
    // Skein's own processes (its chat's Claude Code, which runs with --resume <session>; its terminals' programs) are
    // not the other writer
    const mine = local ? treeOf(local, process.pid) : new Set<number>();
    for (const t of out) {
      if (ptys.hasThread(t.id)) { threads.update(t.id, { external: 0 }); continue; }   // a Skein terminal has it now
      const quiet = Date.now() - Math.max(t.external || 0, t.updatedAt) > QUIET;
      if (M(t.machine).ssh || !local) { if (quiet) threads.update(t.id, { external: 0, ...(t.status === 'running' ? { status: 'idle' as const } : {}) }); continue; }
      const tuis = local.filter(p => !mine.has(p.pid) && (harnessOf(p.cmd) ?? (/\bcodex\b.*\bapp-server\b/.test(p.cmd) ? 'codex' : null)) === t.harness);
      const byId = tuis.some(p => !!t.sessionId && p.cmd.includes(t.sessionId));
      // Linux tells a process's folder: a TUI there may be this session (started plainly, then /resume)
      const byDir = process.platform === 'linux' && tuis.some(p => cwdOf(p.pid) === t.dir);
      // elsewhere a process can't be matched to its session: any of that harness may be it, for a while; none is
      const alive = byId || byDir || (process.platform !== 'linux' && !quiet && tuis.length > 0);
      if (!alive && t.status !== 'running') threads.update(t.id, { external: 0 });
    }
  };
  const watchOwner = () => { if (!ownerTimer) { ownerTimer = setInterval(() => void checkOwners(), process.platform === 'win32' ? 60_000 : 15_000); ownerTimer.unref?.(); } };
  if (listed().some(t => t.external)) watchOwner();
  // A thread adopted from a shell learns its session id once the harness writes its transcript: look for a new
  // one of that harness (started after adoption, not known yet, its folder first) until it shows or the terminal ends.
  const watchSession = (thread: string, ptyId: string, since: number) => {
    let n = 0;
    const tick = async () => {
      const t = threads.find(thread);
      if (!t || t.sessionId || !ptys.info(ptyId) || ++n > 1200) return;
      const m = M(t.machine);
      const found = (await sessionsOn(m, 10).catch(() => []))
        .filter(f => f.harness === t.harness && f.createdAt >= since - 5000 && !threads.bySession(f.sessionId))
        .sort((a, b) => Number(b.dir === t.dir) - Number(a.dir === t.dir) || b.createdAt - a.createdAt)[0];
      if (found) {
        log('detect', thread, 'session', found.sessionId);
        threads.update(thread, { sessionId: found.sessionId, dir: found.dir || t.dir, branch: found.branch, updatedAt: found.updatedAt, ...(t.title === 'New thread' && found.title ? { title: found.title } : {}) });
        return;
      }
      setTimeout(() => void tick(), m.ssh ? 6000 : 3000);
    };
    setTimeout(() => void tick(), 3000);
  };

  // The vimrc is a file, ~/.config/skein/vimrc: it opens in the file view like any other file, and saving it there
  // applies it (the renderer saves it through setSettings). The copy in the settings is the fallback: a vimrc kept
  // there from before the file existed is written out the first time it is read.
  const vimrcPath = join(shell.home, '.config', 'skein', 'vimrc');
  const writeVimrc = async (text: string) => { await mkdir(dirname(vimrcPath), { recursive: true }); await writeFile(vimrcPath, text); };
  const loadSettings = async (): Promise<Settings> => {
    const s = { ...DEFAULT_SETTINGS, ...store.get<Partial<Settings>>('settings') };
    try { return { ...s, vimrc: await readFile(vimrcPath, 'utf8') }; } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') await writeVimrc(s.vimrc).catch(err => log('settings', 'vimrc', (err as Error).message));
      else log('settings', 'vimrc', (e as Error).message);
      return s;
    }
  };

  const api: SkeinApi = {
    app: {
      info: async () => ({ platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux', version: shell.version, home: shell.home, pty: ptyAvailable() }),
      load: async key => store.get(key),
      save: async (key, value) => store.set(key, value),
      settings: loadSettings,
      setSettings: async patch => {
        if (patch.vimrc !== undefined) await writeVimrc(patch.vimrc);
        store.set('settings', { ...DEFAULT_SETTINGS, ...store.get<Partial<Settings>>('settings'), ...patch });
        return loadSettings();
      },
      openExternal: url => shell.openExternal(url),
      reveal: async p => shell.reveal(files.expandLocal(p)),
      openPath: async p => { const err = await shell.openPath(files.expandLocal(p)); if (err) throw new Error(err); },
      notify: async (title, body, thread) => shell.notify(title, body, thread),
      unsaved: n => shell.unsaved(n),
      leave: async () => shell.leave(),
    },
    machines: {
      list: async () => machines.all(),
      add: async (name, ssh) => {
        const m = machines.add(name, ssh);
        for (const thread of threads.list()) if (thread.machine === m.id) emit({ type: 'thread', thread });
        return m;
      },
      remove: async id => {
        const m = M(id), mine = threads.list().filter(t => t.machine === id);
        if (!m.ssh) throw new Error('This computer can\'t be removed');
        if (mine.some(t => t.status === 'running' || t.status === 'wait')) throw new Error(`A thread on ${m.name} is still working`);
        // let go of everything that runs there: chat drivers, terminals, followers, forwards, the harnesses' servers
        const ended = Promise.all(mine.map(async t => {
          const d = drivers.get(t.id); drivers.delete(t.id);
          follows.forget(t.id);
          await Promise.all([d?.release(), ptys.killThread(t.id)]);
          harnesses.forget?.(t.id);
        })).catch(e => log('ssh', id, 'remove', (e as Error).message));
        watcher.set(id, []); forwards.stop(id); reverses.stop(id); harnesses.forgetMachine?.(id);
        machines.remove(id, ended);
      },
      connect: id => machines.connect(id),
      answer: async (id, value) => machines.answer(id, value),
      sshHosts: async () => machines.sshHosts(),
    },
    fs: {
      list: (m, dir) => files.list(M(m), dir),
      read: (m, p) => files.read(M(m), p),
      readBytes: (m, p, cap) => files.readBytes(M(m), p, cap),
      write: (m, p, text) => files.write(M(m), p, text),
      areFiles: (m, ps) => files.areFiles(M(m), ps),
      resolve: (m, p) => files.resolve(M(m), p),
      find: (m, d) => files.find(M(m), d),
      watch: (m, ps) => watcher.set(m, ps),
      page: async (m, root, rel, text) => pages.url(m, root, rel, text),
      copyFile: async (m, p) => {
        if (!M(m).ssh) return shell.copyFile(files.expandLocal(p));
        // the clipboard holds a path, so a remote file needs a copy here that outlives the paste: kept until the next
        const dir = join(tmpdir(), 'skein-copy');
        await rm(dir, { recursive: true, force: true });
        const local = join(dir, randomUUID(), basename(p));
        await mkdir(dirname(local), { recursive: true });
        await writeFile(local, await files.readBytes(M(m), p));
        return shell.copyFile(local);
      },
    },
    threads: {
      list: async () => listed(),
      discover: async m => { const ssh = !!M(m).ssh; return threads.discover(m, await sessionsOn(M(m), ssh ? 60 : 150), ssh); },
      create: async spec => {
        // store the folder as an absolute path, the way discovered sessions record it, so both land in one project
        // a fork counts the messages it carries over now, while the parent still holds them (an edit there can drop
        // them): a side chat leaves them out, a fork marks where its own begin
        const parent = spec.parent ? { ...spec.parent, carried: carriedPrompts(await historyOf(spec.parent.id).catch(() => []), spec.parent.at) } : spec.parent;
        // a new worktree first (Launcher's branch chip): the thread starts in it
        const dir = spec.worktree ? await git.addWorktree(M(spec.machine), spec.dir) : spec.dir;
        const t = threads.create({ ...spec, parent, dir: await files.resolve(M(spec.machine), dir).catch(() => dir) });
        if (!harnesses.start) return t;
        // Codex: the thread exists on the app-server before either view opens, so both views share one session id
        try {
          const s = await harnesses.start(t, host);
          if (!s.sessionId || s.sessionId === t.sessionId) return t;
          // A driver can have published the new session already. Avoid a duplicate SQLite write
          // and a second identical sidebar event on creation.
          const current = threads.get(t.id);
          return s.sessionId === current.sessionId ? current : threads.update(t.id, { sessionId: s.sessionId });
        }
        catch (e) { log('chat', 'start failed', (e as Error).message); return t; }
      },
      update: async (id, patch) => {
        const before = threads.get(id), now = threads.update(id, patch);
        if (patch.model !== undefined || patch.effort !== undefined || patch.perm !== undefined) settings.changed(before, now);
        // a new mode takes effect at once, not at the next message (the model and effort wait for it)
        if (patch.perm !== undefined && patch.perm !== before.perm) void drivers.get(id)?.modeChanged?.().catch(e => log('chat', 'mode', (e as Error).message));
        return now;
      },
      history: async id => {
        const t = threads.get(id), m = M(t.machine), was = m.link, evs = await historyOf(id);
        // nothing read while the machine was out of reach is not an empty thread: the chat waits and asks again
        if (!evs.length && m.ssh && (was !== 'up' || m.link !== 'up' || (await run(m, 'true')).code === LINK_FAILED)) throw new Error(`${m.name} could not be reached`);
        opened(id);
        // a fork whose harness hasn't recorded it yet (Claude Code over SSH forks at the first message) shows the
        // turns it carries over from its parent, up to the fork point
        if (!t.side && t.parent && !evs.length) return carriedEvents(await historyOf(t.parent.id).catch(() => []), t.parent.at);
        if (!t.side || !t.parent) return evs;
        // a side chat shows only its own turns; the parent's stay with the model as context. Side chats made before
        // `carried` was recorded count against the parent as it is now.
        const carried = t.parent.carried ?? carriedPrompts(await historyOf(t.parent.id).catch(() => []), t.parent.at);
        return ownEvents(evs, carried);
      },
      sub: async (id, sub) => {
        const t = threads.get(id);
        return harnesses.subHistory ? harnesses.subHistory(t, M(t.machine), sub) : { events: [] };
      },
      prs: async ids => prs.of(ids),
      move: async (id, machine, dir) => {
        const t = threads.get(id), to = M(machine);
        const abs = await files.resolve(to, dir).catch(() => dir);
        // its side chats go along: they run where it runs, and one left behind starts on the old machine
        const sides = sidesOf(threads.list(), id);
        const why = moveBlocked(t, to, abs, sides);
        if (why) throw new Error(why);
        const moveOne = async (x: ThreadMeta, parent?: ThreadMeta) => {
          const from = M(x.machine);
          // let go of the old place first: the chat driver, and any terminal running the harness there
          const d = drivers.get(x.id);
          if (d) { await d.release(); drivers.delete(x.id); }
          harnesses.forget?.(x.id);
          follows.forget(x.id);
          await ptys.killThread(x.id);
          // a fork that hasn't forked yet takes its parent's transcript along (core/move)
          const pt = parent ?? (x.parent ? threads.find(x.parent.id) : undefined);
          const r = await moveSession(x, from, to, abs, { ...machineIO, log }, pt && machines.has(pt.machine) ? { t: pt, m: M(pt.machine) } : undefined);
          log('move', x.id, `${from.id}:${x.dir} -> ${to.id}:${abs}`, r.copied.map(c => c.join(' -> ')).join('; ') || 'nothing copied');
          return threads.update(x.id, { ...r.patch, machine: to.id, dir: abs, status: 'idle' });
        };
        const moved = await moveOne(t);
        // the thread is already there, so an unsent side chat forks from its copy at the new place
        for (const sc of sides) {
          if (sc.machine === to.id && sc.dir === abs) continue;
          await moveOne(sc, moved).catch(e => log('move', sc.id, 'side chat stayed behind:', (e as Error).message));
        }
        return moved;
      },
    },
    chat: {
      send: async (id, msg) => {
        // one writer per session: another process has this one until you take over
        const t = threads.get(id);
        if (t.external) throw new Error('This thread is running in another terminal. Take over to send from here.');
        if (oneWriter(t.harness)) {
          if (t.drive === 'term' && !msg.sub) throw new Error('The terminal is driving this thread. Take it back to send from chat.');
          // the terminal's TUI holds the conversation from before this message: close it, its view resumes later
          await handoff.beforeSend(id);
        }
        return driver(id).send(msg);
      },
      info: async (id, cmd) => {
        const t = threads.get(id), d = driver(id);
        if (!d.info) throw new Error(`${cmd} isn't available here`);
        if (oneWriter(t.harness)) {
          if (t.drive === 'term') throw new Error('The terminal is driving this thread. Take it back to ask from chat.');
          await handoff.beforeSend(id);
        }
        return d.info(cmd);
      },
      mcp: async (id, server, action) => {
        const t = threads.get(id), d = driver(id);
        if (!d.mcp) throw new Error("MCP servers can't be changed here");
        if (oneWriter(t.harness) && t.drive === 'term') throw new Error('The terminal is driving this thread. Take it back to change MCP servers from chat.');
        return d.mcp(server, action);
      },
      interrupt: id => driver(id).interrupt(),
      answer: (id, req, opt, answers) => driver(id).answer(req, opt, answers),
      drive: async (id, view) => {
        if (view === 'term') {
          handoff.cancel(id);
          const d = drivers.get(id); if (d) { await d.release(); drivers.delete(id); }
          await follows.ready(id);
          ownUntil.delete(id);   // the chat's process has exited: what comes now is the terminal's
        } else if (!(await handoff.toChat(id))) return; // the terminal took it back while its turn ran
        threads.update(id, { drive: view });
        if (view === 'chat') void termContext(id).catch(e => log('chat', 'context', (e as Error).message));
      },
      follow: (id, on) => follows.follow(id, on),
      steerQueued: (id, q) => driver(id).steerQueued(q),
      dropQueued: (id, q) => driver(id).dropQueued(q),
      editQueued: (id, q, text, images) => driver(id).editQueued(q, text, images),
      orderQueue: (id, ids) => driver(id).orderQueue(ids),
      resumeQueue: id => driver(id).resumeQueue(),
      holdQueued: (id, q) => { held.set(id, q); return driver(id).holdQueued(q); },
      splitQueued: (id, q) => splitQueued(api.chat, threads.get.bind(threads), id, q),
      stopTask: async (id, task) => { await drivers.get(id)?.stopTask?.(task); },
      dismissTask: async (id, task) => { await drivers.get(id)?.dismissTask?.(task); },
      taskOutput: async (id, task) => (await drivers.get(id)?.taskOutput?.(task)) ?? { text: '' },
    },
    pty: {
      spawn: async spec => {
        // a Codex thread's terminal attaches to the app-server the chat view drives (one live session, G4)
        const t = spec.thread ? threads.find(spec.thread) : undefined;
        if (t && spec.run.kind === 'codex' && harnesses.attach) {
          const a = await harnesses.attach(t).catch(() => null);
          if (a) return ptys.spawn({ ...spec, run: { kind: 'codex', args: [...a.args, ...(spec.run.args || [])] } }, a.env);
        }
        // a thread's TUI gets the Skein MCP too (an attached Codex TUI has it from the app-server's thread)
        const url = t && spec.run.kind !== 'shell' ? await skeinUrl(t.id) : null;
        if (url && spec.run.kind === 'claude') spec = { ...spec, run: { ...spec.run, args: [...(spec.run.args || []), '--mcp-config', JSON.stringify({ mcpServers: { skein: { type: 'http', url } } }), '--allowedTools', 'mcp__skein'] } };
        if (url && spec.run.kind === 'codex') spec = { ...spec, run: { ...spec.run, args: ['-c', `mcp_servers.skein.url=${JSON.stringify(url)}`, ...(spec.run.args || [])] } };
        if (t && spec.run.kind === 'pi') spec = { ...spec, run: { ...spec.run, args: [...(spec.run.args || []), ...await extensionArgs(M(spec.machine), url)] } };
        return ptys.spawn(spec);
      },
      write: (id, data) => ptys.write(id, data),
      resize: (id, c, r) => ptys.resize(id, c, r),
      kill: id => ptys.kill(id),
      adopt: async (id, seen) => {
        const p = ptys.info(id);
        if (!p || p.spec.run.kind !== 'shell' || p.spec.thread) return null;
        const m = M(p.spec.machine);
        // this computer's shells: what really runs under the shell; an SSH shell: what the renderer saw
        const hit = !m.ssh && p.pid ? harnessUnder(await listProcs(), p.pid) : null;
        const harness = hit?.harness ?? (m.ssh ? seen : undefined);
        if (!harness) return null;
        const dir = (hit && cwdOf(hit.pid)) || await files.resolve(m, p.spec.cwd || '~').catch(() => p.spec.cwd);
        const made = threads.create({ harness, machine: m.id, dir, view: 'term' });
        // the session id comes from the harness's transcript, not from us (it was started without --session-id)
        const t = threads.update(made.id, { sessionId: undefined, status: 'idle' });
        ptys.tie(id, t.id);
        log('detect', id, `${harness} in a shell on ${m.id}: thread ${t.id}`);
        watchSession(t.id, id, Date.now());
        return t;
      },
    },
    images: { toInbox: (m, png, name) => toInbox(M(m), png, name) },
    git: {
      status: (m, d) => git.status(M(m), d),
      diff: (m, d, o) => git.diff(M(m), d, o),
      stage: (m, d, p, on) => git.stage(M(m), d, p, on),
      revert: (m, d, p) => git.revert(M(m), d, p),
      unrevert: (m, d, u) => git.unrevert(M(m), d, u),
      commit: (m, d, msg, o) => git.commit(M(m), d, msg, o),
      log: (m, d, n) => git.log(M(m), d, n),
      repo: (m, d) => git.repo(M(m), d),
      changes: (m, r, s) => git.changes(M(m), r, s),
      counts: (m, r, s) => git.counts(M(m), r, s),
      show: (m, r, p, rev) => git.show(M(m), r, p, rev),
      commits: (m, r, n) => git.commits(M(m), r, n),
      branches: (m, r) => git.branches(M(m), r),
      switch: (m, r, b, c) => git.switchBranch(M(m), r, b, c),
      push: (m, r) => git.push(M(m), r),
      snapshot: (m, r) => git.snapshot(M(m), r),
      files: (m, r) => git.files(M(m), r),
      webUrl: (m, r, p) => git.webUrl(M(m), r, p),
    },
    browser: {
      forward: (m, port) => forwards.forward(m, port),
      keys: keys => shell.browserKeys?.(keys),
    },
    groups: {
      list: async () => groups.list(),
      create: async (name, ids) => { const g = groups.create(name); for (const id of ids ?? []) threads.update(id, { group: g.id }); return g; },
      update: async (id, patch) => groups.update(id, patch),
      move: async (id, target, edge) => groups.move(id, target, edge),
      remove: async id => { for (const t of threads.list()) if (t.group === id) threads.update(t.id, { group: undefined }); groups.remove(id); },
    },
    layout: {
      answer: (id, result, error) => { const a = layoutAsks.get(id); if (!a) return; layoutAsks.delete(id); if (error) a.fail(new Error(error)); else a.ok(result); },
    },
    harness: {
      // asked from the harness on that machine (core/harness/options.ts); the bundled lists when it can't be
      options: async (m, h) => {
        try { return harnesses.options ? await harnesses.options(M(m), h) : bundledOptions(h, 'Not asked: no chat backend'); }
        catch (e) { return bundledOptions(h, (e as Error).message); }
      },
      commands: async (m, h, dir) => {
        try { return harnesses.commands ? await harnesses.commands(M(m), h, dir) : bundledCommands(h, 'Not asked: no chat backend'); }
        catch (e) { return bundledCommands(h, (e as Error).message); }
      },
    },
  };
  return { api, pages, dispose: () => { ptys.dispose(); forwards.dispose(); machines.dispose(); follows.dispose(); watcher.dispose(); mcp.dispose(); reverses.dispose(); if (ownerTimer) clearInterval(ownerTimer); } };
}
