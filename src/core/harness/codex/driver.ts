// The Codex chat driver. One `codex app-server` per machine (stdio JSON-RPC; over ssh for remote machines)
// serves every Codex thread on it; notifications and approval requests are routed by thread id.
// A thread started from Skein gets its Codex thread id from thread/start (or thread/fork for a side chat)
// and keeps it as ThreadMeta.sessionId, which links it to the rollout and the TUI's `codex resume`.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatSend } from '../../../shared/api';
import { answeredNote, answerWords } from '../../../shared/questions';
import { EFFORTS, effortId, modelId, modelLabel, PERMS, permId } from '../../../shared/models';
import type { ApprovalRequest, Machine, Question, QuestionAnswer, Queued, TaskOutput, ThreadEvent, ThreadMeta } from '../../../shared/types';
import type { ChatDriver, ChatHost } from '../../chat';
import { spawnOn } from '../../exec';
import { log } from '../../log';
import { which } from '../../shell';
import { contextLine, deferred, errorKind, Shown, statusRows, Steers, throttle, tidy } from '../common';
import { commandKind, type CommandInfo, type McpAction, type McpDone, type McpServer, type McpState } from '../../../shared/commands';
import { codexHistory, continuedId } from './history';
import { agentStates, commandStep, INIT_PROMPT, itemEvents, ReviewItems, turnError } from './items';
import type { ConfigReadResponse } from './protocol/v2/ConfigReadResponse';
import type { ListMcpServerStatusResponse } from './protocol/v2/ListMcpServerStatusResponse';
import type { McpServerStatus } from './protocol/v2/McpServerStatus';
import type { QueuedSubmission } from './protocol/v2/QueuedSubmission';
import type { ThreadItem } from './protocol/v2/ThreadItem';
import type { ToolRequestUserInputQuestion } from './protocol/v2/ToolRequestUserInputQuestion';
import type { ToolRequestUserInputResponse } from './protocol/v2/ToolRequestUserInputResponse';
import type { UserInput } from './protocol/v2/UserInput';
import { Rpc } from './rpc';
import { TaskList } from '../tasks';

type Params = Record<string, unknown> & { threadId?: string; conversationId?: string };
type Window = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null };

export interface ThreadListener {
  notify(method: string, p: Params): void;
  request(method: string, p: Params, rpcId: string | number): Promise<unknown>;
  exited(reason: string): void;
}

const VERSION = '0.1.0';

/** A running app-server and, for a local one, the loopback websocket a TUI can attach to with --remote. */
export interface Launched { rpc: Rpc; attach?: { url: string; token: string } }
/** Starts `codex app-server` on a machine. Injected so tests can run a fake server. */
export type Launch = (m: Machine, signal?: AbortSignal) => Promise<Launched>;

const quoteWin = (a: string) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);

/** Spawn the local codex CLI. npm installs a .cmd shim on Windows, which only runs through the shell. */
function spawnCodex(args: string[], signal?: AbortSignal) {
  const exe = which('codex');
  if (!exe) throw Object.assign(new Error('Codex is not installed on this computer (codex was not found on PATH).'), { code: 'ENOENT' });
  const viaShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe);
  return viaShell
    ? spawn([exe, ...args].map(quoteWin).join(' '), [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: true, env: process.env, signal })
    : spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: process.env, signal });
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const srv = createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => { const a = srv.address(); srv.close(() => (typeof a === 'object' && a ? resolve(a.port) : reject(new Error('no port')))); });
});

/** Local: listen on a loopback websocket with a capability token, so the terminal view can attach to the same
 *  server (`codex --remote`) and both views stay live. Falls back to stdio when that does not come up. */
async function launchLocalWs(signal?: AbortSignal): Promise<Launched> {
  if (typeof WebSocket === 'undefined') throw new Error('no WebSocket');
  const port = await freePort();
  signal?.throwIfAborted();
  const token = randomBytes(24).toString('hex');
  const dir = mkdtempSync(join(tmpdir(), 'skein-codex-'));
  const tokenFile = join(dir, 'token');
  const cleanup = () => {
    // in an event handler a throw is an uncaught exception; Windows can refuse the delete for a moment (EBUSY)
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { log('codex', 'token folder', (e as Error).message); }
  };
  let proc;
  try {
    writeFileSync(tokenFile, token, { mode: 0o600 });
    proc = spawnCodex(['app-server', '--listen', `ws://127.0.0.1:${port}`, '--ws-auth', 'capability-token', '--ws-token-file', tokenFile], signal);
  } catch (e) { cleanup(); throw e; }
  let exited: string | null = null, stderr = '';
  proc.stderr?.on('data', d => { stderr = (stderr + String(d)).slice(-2000); });
  proc.on('exit', code => { exited = `exited with code ${code}`; cleanup(); });
  proc.on('error', e => { exited = e.message; if (!proc.pid) cleanup(); });
  const url = `ws://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !exited) {
    signal?.throwIfAborted();
    const ws = await new Promise<WebSocket | null>(resolve => {
      const w = new (WebSocket as unknown as new (u: string, o: object) => WebSocket)(url, { headers: { Authorization: `Bearer ${token}` } });
      // A server can accept TCP without finishing the handshake. Bound this attempt too.
      const done = (opened: WebSocket | null) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        w.removeEventListener('open', open);
        w.removeEventListener('error', fail);
        w.removeEventListener('close', fail);
        resolve(opened);
      };
      const open = () => done(w), fail = () => done(null), cancel = () => { fail(); w.close(); };
      const timer = setTimeout(cancel, deadline - Date.now());
      signal?.addEventListener('abort', cancel, { once: true });
      w.addEventListener('open', open);
      w.addEventListener('error', fail);
      w.addEventListener('close', fail);
    });
    if (ws) return { rpc: Rpc.overWebSocket(ws, proc), attach: { url, token } };
    signal?.throwIfAborted();
    await new Promise(r => setTimeout(r, 250));
  }
  proc.kill();
  throw new Error(exited ? `${exited}: ${stderr.trim().split('\n').slice(-2).join(' ')}` : 'timed out');
}

export const launchAppServer: Launch = async (m, signal) => {
  if (m.ssh) return { rpc: Rpc.overProcess(spawnOn(m, ['codex', 'app-server'], { stdio: ['pipe', 'pipe', 'pipe'] })) };
  try { return await launchLocalWs(signal); }
  catch (e) {
    signal?.throwIfAborted(); // app shutdown must not start a fallback server
    if ((e as { code?: string }).code === 'ENOENT') throw e;
    log('codex', 'websocket app-server unavailable, using stdio:', (e as Error).message);
    return { rpc: Rpc.overProcess(spawnCodex(['app-server'])) };
  }
};

interface ServerEntry {
  rpc?: Rpc;
  attach?: Launched['attach'];
  ready: Promise<Rpc>;
}

/** One app-server per machine, started on first use and restarted after it exits. */
export class CodexServers {
  private servers = new Map<string, ServerEntry>();
  private listeners = new Map<string, ThreadListener>();
  private shutdown = new AbortController();
  get disposed() { return this.shutdown.signal.aborted; }

  constructor(private launch: Launch = launchAppServer) {}

  listen(threadId: string, l: ThreadListener) { this.listeners.set(threadId, l); return () => { if (this.listeners.get(threadId) === l) this.listeners.delete(threadId); }; }

  /** Where a TUI can attach to this machine's server, if it is running and reachable that way. */
  attachInfo(m: Machine) { return this.servers.get(m.id)?.attach; }

  get(m: Machine): Promise<Rpc> {
    const { signal } = this.shutdown;
    if (signal.aborted) return Promise.reject(signal.reason);
    const cur = this.servers.get(m.id);
    if (cur && (!cur.rpc || cur.rpc.alive)) return cur.ready;
    const entry: ServerEntry = { ready: null as never };
    entry.ready = (async () => {
      const { rpc, attach } = await this.launch(m, signal);
      if (signal.aborted) { rpc.kill(); signal.throwIfAborted(); }
      entry.rpc = rpc; entry.attach = attach;
      rpc.onNotify = (method, p) => { const id = threadOf(p); if (id) this.listeners.get(id)?.notify(method, p as Params); };
      rpc.onRequest = async (method, p, rpcId) => {
        const id = threadOf(p);
        const l = id ? this.listeners.get(id) : undefined;
        if (!l) throw { code: -32601, message: 'No Skein view is driving this thread' };
        return l.request(method, p as Params, rpcId);
      };
      rpc.onExit = (_code, reason) => {
        if (signal.aborted) return;
        if (this.servers.get(m.id) === entry) this.servers.delete(m.id);
        for (const l of this.listeners.values()) l.exited(reason);
      };
      await rpc.request('initialize', { clientInfo: { name: 'skein', title: 'Skein', version: VERSION }, capabilities: { experimentalApi: true, requestAttestation: false, optOutNotificationMethods: ['mcpServer/startupStatus/updated', 'remoteControl/status/changed', 'thread/realtime/outputAudio/delta'] } });
      signal.throwIfAborted();
      rpc.notify('initialized');
      return rpc;
    })();
    entry.ready.catch(() => { if (this.servers.get(m.id) === entry) this.servers.delete(m.id); entry.rpc?.kill(); });
    this.servers.set(m.id, entry);
    return entry.ready;
  }

  /** End a machine's server (it is being removed), without telling the threads on other machines. */
  drop(machineId: string) {
    const s = this.servers.get(machineId); if (!s) return;
    this.servers.delete(machineId);
    void s.ready.then(rpc => { rpc.onExit = () => {}; rpc.kill(); }, () => {});
  }

  dispose() {
    // The local CLI can be listening before the WebSocket handshake gives us an RPC to kill.
    this.shutdown.abort();
    for (const s of this.servers.values()) {
      s.rpc?.kill();
      s.rpc?.ended(null, 'Skein is closing');
    }
    this.servers.clear();
  }
}

/** A Codex queued submission as Skein shows it: its text and images. */
export function queuedOf(q: QueuedSubmission): Queued {
  const text = q.input.flatMap(i => (i.type === 'text' ? [i.text] : [])).join('\n');
  const images = q.input.flatMap(i => (i.type === 'image' && 'url' in i ? [i.url] : i.type === 'localImage' ? [i.path] : []));
  return { id: q.id, text, ...(images.length ? { images } : {}) };
}

const threadOf = (p: unknown): string | undefined => {
  const o = p as Params | undefined;
  return (o?.threadId ?? o?.conversationId ?? (o as { thread?: { id?: string } })?.thread?.id) as string | undefined;
};

/** Approval policy and sandbox for a permission id from shared/models. */
export function codexPerm(id: string | undefined) {
  switch (id) {
    case 'read-only': return { approvalPolicy: 'on-request', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false }, approvalsReviewer: 'user' };
    case 'full-access': return { approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' }, approvalsReviewer: 'user' };
    case 'auto': case 'auto-review': return {
      approvalPolicy: 'on-request', sandbox: 'workspace-write',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
      // who answers the approval requests: you, or Codex's auto-review ("Approve for me")
      approvalsReviewer: id === 'auto-review' ? 'auto_review' : 'user',
    };
    default: return null;
  }
}

/** `$name` in the text names a skill (as the composer's / menu inserts it, and as Codex's own composer does):
 *  each one the folder has goes with the text as a skill input, so Codex loads it. */
export async function skillInputs(rpc: Pick<Rpc, 'request'>, text: string, cwd: string): Promise<UserInput[]> {
  const names = new Set([...text.matchAll(/(?:^|\s)\$([A-Za-z0-9][\w.:-]*)/g)].map(m => m[1]));
  if (!names.size) return [];
  try {
    const r = await rpc.request<{ data: { skills: { name: string; path: string; enabled?: boolean }[] }[] }>('skills/list', { cwds: [cwd] });
    return (r.data ?? []).flatMap(e => e.skills ?? []).filter(k => names.has(k.name) && k.enabled !== false && k.path)
      .map((k): UserInput => ({ type: 'skill', name: k.name, path: k.path }));
  } catch (e) { log('codex', 'skills/list', (e as Error).message); return []; }
}

const expand = (m: Machine, dir: string) => (m.ssh ? (dir.startsWith('~') ? (m.home ? m.home + dir.slice(1) : dir) : dir) : dir === '~' ? homedir() : dir.startsWith('~/') || dir.startsWith('~\\') ? join(homedir(), dir.slice(2)) : dir);

/** What thread/start, thread/resume and thread/fork answer with (the parts Skein reads). */
interface Opened { thread: { id: string }; model?: string; reasoningEffort?: string | null }

interface Pending { req: ApprovalRequest; method: string; params: Params; resolve: (v: unknown) => void; arg: string; rpcId: string }
type SubEv = Extract<ThreadEvent, { t: 'sub' }>;

export class CodexDriver implements ChatDriver {
  private rpc: Rpc | null = null;
  private loaded = false;
  private turn: string | null = null;
  private turnStarted = 0;
  private approvals = new Map<string, Pending>();
  private items = new Map<string, ThreadItem>();
  private text = new Map<string, { kind: 'text' | 'thinking' | 'out'; s: string }>();
  private sent = new Set<string>();
  private unlisten: (() => void) | null = null;
  private flush = throttle<() => void>(60, f => f());
  private lastUser: { id: string; text: string; images?: string[] } | null = null;
  /** The service tier the chat last asked for (ChatSend.speed); unset: the thread's own (Codex keeps it). */
  private speed: string | undefined;
  /** The sub-agents this thread spawned, by sub event id. Each is a Codex thread of its own (its `agent`), listened
   *  to so its turns stream into its popup and its approvals reach this thread's chat. */
  private subs = new Map<string, SubEv>();
  private children = new Map<string, () => void>();
  private resumed = new Set<string>();
  /** A sub-agent thread's running turn, which a follow-up steers. */
  private childTurn = new Map<string, string>();
  /** Background terminals (ThreadMeta.tasks, by Codex's processId): commands still running when their turn ended. */
  private tasks = new TaskList(tasks => this.host.update(this.id, { tasks }));
  /** A command with a terminal of its own (unified exec): its item id to its processId, when it started, and the end of
   *  what it printed. */
  private execs = new Map<string, { pid: string; started: number; out: string }>();
  private polling: ReturnType<typeof setInterval> | null = null;

  constructor(private id: string, private host: ChatHost, private servers: CodexServers) {}

  private get t(): ThreadMeta { return this.host.thread(this.id); }
  private get m(): Machine { return this.host.machine(this.t.machine); }
  private ev = (e: ThreadEvent, replace = false) => {
    if (e.t === 'sub') {
      // the spawn item knows nothing of the turns streamed in since: keep them
      e = { ...this.subs.get(e.id), ...e, events: e.events ?? this.subs.get(e.id)?.events };
      this.subs.set(e.id, e);
      if (e.agent) this.listenChild(e);
    }
    this.shown.add(e.id);
    this.host.event(this.id, e, replace);
  };
  /** What this driver showed in the chat, so a rewind can take it out again. */
  private shown = new Shown();
  /** Settles when the running turn ends (turn/completed, or the app-server exits). */
  private turnEnd = deferred();
  private status(s: ThreadMeta['status']) { if (this.t.status !== s) this.host.update(this.id, { status: s }); }
  private error(text: string, kind = errorKind(text)) {
    if (this.servers.disposed) return;
    if (this.muted) return log('codex', 'open', text);
    this.ev({ t: 'error', id: 'e-' + randomUUID(), kind, text: tidy(text, 600) }); this.status('error');
  }

  async send(msg: ChatSend): Promise<void> {
    if (msg.sub) return this.sendToSub(msg);
    let text = msg.text, images = msg.images;
    const t0 = this.t;
    const patch: Partial<ThreadMeta> = {};
    if (msg.model && msg.model !== t0.model) patch.model = msg.model;
    if (msg.effort && msg.effort !== t0.effort) patch.effort = msg.effort;
    if (msg.perm && msg.perm !== t0.perm) patch.perm = msg.perm;
    if (msg.speed !== undefined) this.speed = msg.speed;
    if ((!t0.title || t0.title === 'New thread') && text.trim()) patch.title = tidy(text, 60);
    if (Object.keys(patch).length) this.host.update(this.id, patch);

    if (!(await this.ensure())) return;
    this.tasks.clearEnded();
    const rpc = this.rpc!, threadId = this.t.sessionId!;
    // the app-server has no slash commands (Codex's TUI acts on them): these call what it has instead
    const cmd = !msg.retry && !msg.rewind && !msg.resume && !images?.length ? /^\/(compact|review|status)(?:\s+([\s\S]+))?$/.exec(text.trim()) : null;
    // an info command sent as a message (the composer opens its popup instead): answered there, not here
    if (cmd?.[1] === 'status') return;
    if (cmd) return this.command(cmd[1] as 'compact' | 'review', cmd[2]?.trim());

    if (msg.retry) {
      const last = this.lastUser ?? (await codexHistory(rpc, threadId)).events.filter((e): e is Extract<ThreadEvent, { t: 'user' }> => e.t === 'user').pop();
      if (!last) return;
      text = last.text; images = last.images;
      if (!(await this.revert(last.id))) return;
    } else if (msg.rewind) {
      if (!(await this.revert(msg.rewind))) return;
    }

    const clientId = randomUUID();
    const input = msg.resume ? [] : await this.inputOf(/^\/init$/.test(text.trim()) ? INIT_PROMPT : text, images);
    // queued: Codex keeps it (thread/queue/*) and starts it as a turn of its own when this one ends; its message
    // shows in the transcript when that turn starts (item/started), so it isn't one of ours to show now
    if (msg.queue && this.turn) {
      // behind a held message: it waits here with it (see holdQueued)
      if (this.pulled.length) { this.pulled.push({ id: clientId, input, clientUserMessageId: clientId, responsesapiClientMetadata: null }); await this.syncQueue(); return; }
      // mirrored at once, so whoever queued it sees it in ThreadMeta.queue when this returns (splitting a batch)
      try { await rpc.request('thread/queue/add', { threadId, input, clientUserMessageId: clientId }); await this.syncQueue(); }
      catch (e) { this.error((e as Error).message); }
      return;
    }
    const mine: Queued = { id: clientId, text, ...(images?.length ? { images } : {}) };
    if (!msg.resume) {
      this.sent.add(clientId);
      this.lastUser = { id: clientId, text, images };
      // into the running turn: it waits above the composer until Codex reads it (its item/started)
      if (this.turn) this.steers.add(mine); else this.ev({ t: 'user', ...mine, at: Date.now() });
    }

    const t = this.t;
    const start = async () => {
      this.status('running');
      const perm = codexPerm(permId('codex', t.perm));
      const r = await rpc.request<{ turn: { id: string } }>('turn/start', {
        threadId, clientUserMessageId: clientId, input,
        // the thread's folder every turn, so a moved thread works in its new one
        cwd: expand(this.m, t.dir),
        ...(modelId('codex', t.model) ? { model: modelId('codex', t.model) } : {}),
        ...(effortId(t.effort) ? { effort: effortId(t.effort) } : {}),
        // this turn and the ones after it ('default' is standard speed)
        ...(this.speed ? { serviceTier: this.speed } : {}),
        ...(perm ? { approvalPolicy: perm.approvalPolicy, approvalsReviewer: perm.approvalsReviewer, sandboxPolicy: perm.sandboxPolicy } : {}),
      });
      this.beginTurn(r.turn.id);
      // a turn with no input goes on from where the stop left it (Codex tells the model the user interrupted)
      if (msg.resume) this.ev({ t: 'notice', id: continuedId(r.turn.id), text: 'Continued' });
    };
    try {
      if (!this.turn) await start();
      // the turn may end between our look and the steer: then the message starts the next one
      else await rpc.request('turn/steer', { threadId, clientUserMessageId: clientId, input, expectedTurnId: this.turn }).catch(async (e: Error) => {
        if (this.turn) throw e;
        if (this.steers.take(clientId)) this.ev({ t: 'user', ...mine, at: Date.now() });   // a turn of its own after all
        await start();
      });
    } catch (e) {
      if (this.steers.take(clientId)) this.ev({ t: 'user', ...mine, at: Date.now() });
      this.error((e as Error).message);
    }
  }
  /** Messages sent into the running turn that Codex hasn't read yet (ThreadMeta.steers). */
  private steers = new Steers(steers => this.host.update(this.id, { steers }));

  /** /compact (thread/compact/start), /review [what to look at] (review/start: the uncommitted changes, or your
   *  instructions), /status (the thread's settings, account/read and account/rateLimits/read). */
  private async command(name: 'compact' | 'review', args?: string) {
    const rpc = this.rpc!, threadId = this.t.sessionId!, id = 'cmd-' + randomUUID();
    // /compact changes the thread: its notice ("Context compacted") is all it shows; /review is a prompt
    if (name === 'review') this.ev({ t: 'user', id, text: '/' + name + (args ? ' ' + args : ''), at: Date.now() });
    if (this.turn) { this.ev({ t: 'notice', id: 'n-' + id, text: `/${name} can run when this turn ends` }); return; }
    this.status('running');
    try {
      const r = name === 'compact'
        ? await rpc.request<{ turn?: { id: string } }>('thread/compact/start', { threadId })
        : await rpc.request<{ turn?: { id: string } }>('review/start', { threadId, target: args ? { type: 'custom', instructions: args } : { type: 'uncommittedChanges' }, delivery: 'inline' });
      if (r?.turn?.id) this.beginTurn(r.turn.id);
    } catch (e) {
      this.error((e as Error).message);
    }
  }

  /** /status and /mcp, for the popup over the composer: the thread's settings, account/read and
   *  account/rateLimits/read; the thread's MCP servers from mcpServerStatus/list. */
  async info(cmd: string): Promise<CommandInfo> {
    if (commandKind('codex', cmd) !== 'info') throw new Error(`${cmd.trim()} isn't an info command`);
    if (!(await this.ensure())) throw new Error("Codex couldn't open this thread");
    const rpc = this.rpc!, t = this.t;
    const ask = <T>(method: string, params: object) => Promise.race([rpc.request<T>(method, params), new Promise<undefined>(r => setTimeout(() => r(undefined), 10_000))]).catch(() => undefined);
    if (/^\/mcp\b/.test(cmd.trim())) {
      const [list, files] = await Promise.all([this.mcpList(), this.mcpFiles()]);
      const servers = list.map(x => codexMcpServer(x, files.get(x.name), !this.m.ssh, this.signInError.get(x.name)));
      return { title: 'MCP servers', empty: 'No MCP servers are set up for this folder.', servers,
        ...(servers.some(x => x.state === 'connecting') || this.signingIn.size ? { settling: true } : {}) };
    }
    const [acct, lim] = await Promise.all([
      ask<{ account: { type: string; email?: string | null; planType?: string } | null }>('account/read', {}),
      ask<{ rateLimits?: { primary: Window | null; secondary: Window | null } }>('account/rateLimits/read', { excludeResetCreditDetails: true }),
    ]);
    const a = acct?.account;
    const perm = PERMS.codex.find(p => p.id === (permId('codex', t.perm) ?? 'auto'))?.label;
    const win = (w: Window | null | undefined) => {
      if (!w) return [];
      const label = w.windowDurationMins ? (w.windowDurationMins >= 1440 ? (Math.round(w.windowDurationMins / 1440) === 7 ? 'Weekly' : `${Math.round(w.windowDurationMins / 1440)}-day`) : `${Math.round(w.windowDurationMins / 60)}-hour`) + ' limit' : 'Limit';
      return [{ label, pct: Math.round(w.usedPercent), ...(w.resetsAt ? { resets: w.resetsAt * 1000 } : {}) }];
    };
    const limits = [...win(lim?.rateLimits?.primary), ...win(lim?.rateLimits?.secondary)];
    return { title: 'Status', rows: statusRows([
      ['Model', t.model ? modelLabel('codex', t.model) : 'Default'], ['Effort', EFFORTS.find(x => x.id === effortId(t.effort))?.label ?? effortId(t.effort)], ['Permissions', perm],
      ['Folder', t.dir], ['Thread', t.sessionId],
      ['Account', a && (a.type === 'chatgpt' ? [a.email, a.planType].filter(Boolean).join(' · ') : a.type === 'apiKey' ? 'API key' : a.type)],
      ['Context', contextLine(t.ctxTokens)],
    ]), ...(limits.length ? { limits } : {}) };
  }

  // ---- MCP servers (/mcp) ----
  /** Servers whose sign-in page is open: /mcp keeps asking until Codex says how it went. */
  private signingIn = new Set<string>();
  /** Why the last sign-in failed, shown on the server in /mcp. */
  private signInError = new Map<string, string>();
  private async mcpList(): Promise<McpServerStatus[]> {
    const out: McpServerStatus[] = [];
    let cursor: string | null = null;
    do {
      // tools and sign-in only: the full detail also lists every server's resources, seconds per server
      const r: ListMcpServerStatusResponse = await this.rpc!.request('mcpServerStatus/list', { threadId: this.t.sessionId, detail: 'toolsAndAuthOnly', ...(cursor ? { cursor } : {}) });
      out.push(...r.data); cursor = r.nextCursor;
    } while (cursor);
    return out;
  }
  /** Each server's config: the config.toml it is set up in (user or project), where turning it off is written, and
   *  the command or URL there. */
  private async mcpFiles(): Promise<Map<string, McpConfig>> {
    const r = await this.rpc!.request<ConfigReadResponse>('config/read', { cwd: this.t.dir }).catch(() => null);
    const conf = (r?.config as { mcp_servers?: Record<string, { command?: string; args?: string[]; url?: string }> } | undefined)?.mcp_servers ?? {};
    const out = new Map<string, McpConfig>();
    for (const [key, o] of Object.entries(r?.origins ?? {})) {
      const m = /^mcp_servers\.([^.]+)\.(command|url)$/.exec(key), l = o?.name;
      if (!m || !l) continue;
      const c = conf[m[1]], target = c?.url ?? (c?.command ? [c.command, ...(c.args ?? [])].join(' ') : undefined);
      const at = l.type === 'user' ? { file: l.file, source: 'User' } : l.type === 'project' ? { file: `${l.dotCodexFolder}/config.toml`, source: 'Project' } : { file: '', source: 'Managed' };
      out.set(m[1], { ...at, ...(target ? { target } : {}) });
    }
    return out;
  }
  /** Reconnect (Codex restarts its servers), turn one on or off in the config.toml it is set up in, or sign in. */
  async mcp(server: string, action: McpAction): Promise<McpDone> {
    if (!(await this.ensure())) throw new Error("Codex couldn't open this thread");
    const rpc = this.rpc!;
    if (action === 'login') {
      const r = await rpc.request<{ authorizationUrl: string }>('mcpServer/oauth/login', { name: server, threadId: this.t.sessionId });
      this.signingIn.add(server);
      setTimeout(() => this.signingIn.delete(server), 5 * 60_000);
      return { open: r.authorizationUrl };
    }
    if (action === 'toggle') {
      const [now, files] = await Promise.all([this.mcpList(), this.mcpFiles()]);
      const x = now.find(s => s.name === server), f = files.get(server)?.file;
      if (!x || !f) throw new Error(`${server} isn't set up in a config file Skein can change`);
      await rpc.request('config/value/write', { keyPath: `mcp_servers.${server}.enabled`, value: x.runtimeStatus === 'disabled', mergeStrategy: 'upsert', filePath: f });
    }
    await rpc.request('config/mcpServer/reload', undefined);
    return {};
  }

  // ---- the queue: Codex's own (thread/queue/*), mirrored into ThreadMeta.queue on every thread/queue/changed ----
  /** A stop pauses it: Codex keeps the queue but starts nothing until thread/queue/start. */
  private paused = false;
  private pause(on: boolean) { this.paused = on; if (!!this.t.queuePaused !== (on && !!this.t.queue?.length)) this.host.update(this.id, { queuePaused: on && !!this.t.queue?.length }); }
  private async queued(): Promise<QueuedSubmission[]> {
    const threadId = this.t.sessionId; if (!this.rpc || !threadId) return [];
    const out: QueuedSubmission[] = [];
    let cursor: string | null = null;
    do {
      const r: { data: QueuedSubmission[]; nextCursor: string | null } = await this.rpc.request('thread/queue/list', { threadId, ...(cursor ? { cursor } : {}) });
      out.push(...r.data); cursor = r.nextCursor;
    } while (cursor);
    return out;
  }
  private async syncQueue() {
    try {
      const queue = [...await this.queued(), ...this.pulled].map(queuedOf);
      this.host.update(this.id, { queue, queuePaused: queue.length > 0 && this.paused });
    } catch (e) { log('codex', 'thread/queue/list', (e as Error).message); }
  }
  async steerQueued(id: string): Promise<void> {
    if (!(await this.ensure())) return;
    const rpc = this.rpc!, threadId = this.t.sessionId!;
    try {
      const p = this.pulled.find(x => x.id === id);
      if (p) {   // waiting behind a held one: back into Codex's queue, then on as any other
        this.pulled = this.pulled.filter(x => x !== p);
        const r = await rpc.request<{ queuedSubmission: QueuedSubmission }>('thread/queue/add', { threadId, input: p.input, clientUserMessageId: p.clientUserMessageId });
        await this.syncQueue();
        id = r.queuedSubmission.id;
      }
      if (!this.turn) { this.pause(false); await rpc.request('thread/queue/start', { threadId, queuedSubmissionId: id }); return; }
      const q = (await this.queued()).find(x => x.id === id); if (!q) return;
      const clientId = randomUUID();
      this.sent.add(clientId);
      this.steers.add({ ...queuedOf(q), id: clientId });
      // refused (the turn just ended): it is still in the queue
      await rpc.request('turn/steer', { threadId, clientUserMessageId: clientId, input: q.input, expectedTurnId: this.turn }).catch(e => { this.steers.take(clientId); throw e; });
      await rpc.request('thread/queue/delete', { threadId, queuedSubmissionId: id });
    } catch (e) { this.error((e as Error).message); }
  }
  async dropQueued(id: string): Promise<void> {
    if (!(await this.ensure())) return;
    if (this.pulled.some(x => x.id === id)) { this.pulled = this.pulled.filter(x => x.id !== id); await this.syncQueue(); return; }
    await this.rpc!.request('thread/queue/delete', { threadId: this.t.sessionId!, queuedSubmissionId: id }).catch(e => this.error((e as Error).message));
  }
  async editQueued(id: string, text: string, images?: string[]): Promise<void> {
    if (!(await this.ensure())) return;
    const p = this.pulled.find(x => x.id === id);
    const q = p ?? (await this.queued()).find(x => x.id === id); if (!q) return;
    const input = await this.inputOf(text, images ?? queuedOf(q).images);
    if (p) { this.pulled = this.pulled.map(x => (x === p ? { ...x, input } : x)); await this.syncQueue(); return; }
    await this.rpc!.request('thread/queue/update', { threadId: this.t.sessionId!, queuedSubmissionId: id, input }).catch(e => this.error((e as Error).message));
  }
  async orderQueue(ids: string[]): Promise<void> {
    if (!(await this.ensure())) return;
    if (this.pulled.length) {   // the held part keeps its own order (a move across the hold isn't one Codex can make)
      const by = new Map(this.pulled.map(x => [x.id, x]));
      this.pulled = [...ids.flatMap(i => by.get(i) ?? []), ...this.pulled.filter(x => !ids.includes(x.id))];
      ids = ids.filter(i => !by.has(i));
      await this.syncQueue();
    }
    await this.rpc!.request('thread/queue/reorder', { threadId: this.t.sessionId!, queuedSubmissionIds: ids }).catch(e => this.error((e as Error).message));
  }
  async resumeQueue(): Promise<void> {
    if (!(await this.ensure())) return;
    this.pause(false);
    if (this.pulled.length && !this.held) await this.serial(() => this.unpull());
    if (this.turn) return;   // it runs: the queue goes on when this turn ends
    await this.rpc!.request('thread/queue/start', { threadId: this.t.sessionId! }).catch(e => this.error((e as Error).message));
  }

  // ---- holding one while it is edited ----
  // Codex starts the head of its queue by itself as a turn ends, so a held message can't just wait there. Once it is
  // the head, it and everything behind it come out of Codex's queue (kept here and shown in place) until the edit
  // ends, then go back in, in order. Before then it sits behind others that are still Codex's to send.
  private held: string | null = null;
  private pulled: QueuedSubmission[] = [];
  private qchain: Promise<unknown> = Promise.resolve();
  private serial(f: () => Promise<void>): Promise<void> { const r = this.qchain.then(f); this.qchain = r.catch(e => log('codex', 'queue', (e as Error).message)); return r; }
  async holdQueued(id: string | null): Promise<void> {
    if (!(await this.ensure())) return;
    this.held = id;
    await this.serial(() => (id ? this.guard() : this.unpull()));
  }
  /** The held one is Codex's head: take it and the rest out before a turn's end starts it. */
  private async guard() {
    if (!this.held || this.pulled.length) return;
    const q = await this.queued();
    if (q[0]?.id !== this.held) return;
    this.pulled = q;
    for (const x of q) await this.rpc!.request('thread/queue/delete', { threadId: this.t.sessionId!, queuedSubmissionId: x.id });
    await this.syncQueue();
  }
  /** The edit ended: what was held goes back into Codex's queue, ahead of what queued since. After a stop it waits
   *  here until the queue resumes (adding while idle would start it). */
  private async unpull() {
    if (this.held || !this.pulled.length || (this.paused && !this.turn)) { await this.syncQueue(); return; }
    const rpc = this.rpc!, threadId = this.t.sessionId!, back = this.pulled;
    const before = new Set((await this.queued()).map(x => x.id));
    for (const x of back) {
      await rpc.request('thread/queue/add', { threadId, input: x.input, clientUserMessageId: x.clientUserMessageId });
      this.pulled = this.pulled.filter(y => y !== x);
    }
    const now = await this.queued(), mine = now.filter(x => !before.has(x.id)).map(x => x.id);
    if (before.size && mine.length) await rpc.request('thread/queue/reorder', { threadId, queuedSubmissionIds: [...mine, ...now.map(x => x.id).filter(i => before.has(i))] });
    await this.syncQueue();
  }

  private async inputOf(text: string, images?: string[]): Promise<UserInput[]> {
    return [
      ...(images ?? []).map((src): UserInput => (/^(data:|https?:)/.test(src) || this.m.ssh ? { type: 'image', url: src.startsWith('data:') || /^https?:/.test(src) ? src : toDataUrl(src) } : { type: 'localImage', path: src })),
      ...(text ? [{ type: 'text' as const, text, text_elements: [] }] : []),
      ...(await skillInputs(this.rpc!, text, expand(this.m, this.t.dir))),
    ];
  }

  /** A follow-up to a sub-agent: a turn on its own thread, which the app-server takes like any other. */
  private async sendToSub(msg: ChatSend): Promise<void> {
    if (!(await this.ensure())) return;
    const rpc = this.rpc!;
    let sub = this.subs.get(msg.sub!);
    if (!sub) {
      const e = (await codexHistory(rpc, this.t.sessionId)).events.find((x): x is SubEv => x.t === 'sub' && x.id === msg.sub);
      if (e) { sub = { ...e, events: [] }; this.subs.set(e.id, sub); }
    }
    if (!sub?.agent) throw new Error("Follow-ups aren't available for this subagent");
    this.listenChild(sub);
    if (!this.resumed.has(sub.agent)) { await rpc.request('thread/resume', { threadId: sub.agent, excludeTurns: true }); this.resumed.add(sub.agent); }
    const clientId = randomUUID();
    const input = await this.inputOf(msg.text, msg.images);
    this.ev({ ...sub, status: 'running', events: [...(sub.events ?? []), { t: 'user', id: clientId, text: msg.text, ...(msg.images?.length ? { images: msg.images } : {}), at: Date.now() }] }, true);
    const turn = this.childTurn.get(sub.agent);
    if (turn) await rpc.request('turn/steer', { threadId: sub.agent, clientUserMessageId: clientId, input, expectedTurnId: turn });
    else await rpc.request('turn/start', { threadId: sub.agent, clientUserMessageId: clientId, input });
  }

  private listenChild(sub: SubEv) {
    const child = sub.agent;
    if (!child || this.children.has(child)) return;
    this.children.set(child, this.servers.listen(child, {
      notify: (method, p) => {
        if (method === 'turn/started') this.childTurn.set(child, String((p.turn as { id?: string } | undefined)?.id));
        else if (method === 'turn/completed') this.childTurn.delete(child);
        this.onChildNotify(sub.id, method, p);
      },
      request: (method, p, rpcId) => this.onRequest(method, p, rpcId, this.subs.get(sub.id)?.name),
      exited: () => { this.resumed.delete(child); },
    }));
  }

  /** A sub-agent's own thread: its items become its popup's events, its turns its running state. */
  private onChildNotify(subId: string, method: string, p: Params) {
    const s = this.subs.get(subId);
    if (!s) return;
    if (method === 'turn/started') { if (s.status !== 'running') this.ev({ ...s, status: 'running' }, true); return; }
    if (method === 'turn/completed') { this.ev({ ...s, status: (p.turn as { status?: string }).status === 'failed' ? 'failed' : 'done' }, true); return; }
    if (method !== 'item/started' && method !== 'item/completed') return;
    const list = [...(s.events ?? [])];
    for (const e of itemEvents(p.item as ThreadItem)) { const i = list.findIndex(x => x.id === e.id); if (i >= 0) list[i] = e; else list.push(e); }
    this.ev({ ...s, events: list }, true);
  }

  async interrupt(): Promise<void> {
    for (const [rid, p] of this.approvals) this.settle(rid, p, decline(p.method, true), 'Cancelled');
    if (this.rpc && this.turn && this.t.sessionId) await this.rpc.request('turn/interrupt', { threadId: this.t.sessionId, turnId: this.turn }).catch(e => log('codex', 'interrupt', e));
  }

  async answer(requestId: string, optionId: string, answers?: QuestionAnswer[]): Promise<void> {
    const p = this.approvals.get(requestId);
    if (!p) return;
    if (p.method === 'item/tool/requestUserInput') {
      const qs = p.req.questions ?? [], as = optionId === 'answers' ? answers ?? [] : [];
      return this.settle(requestId, p, codexAnswers(qs, as), answeredNote(qs, as));
    }
    if (p.method === 'item/permissions/requestApproval') {
      if (optionId === 'decline') return this.settle(requestId, p, { permissions: {}, scope: 'turn' }, 'Denied');
      return this.settle(requestId, p, { permissions: p.params.permissions ?? {}, scope: optionId === 'acceptForSession' ? 'session' : 'turn' }, 'Allowed');
    }
    const legacy = p.method === 'execCommandApproval' || p.method === 'applyPatchApproval';
    const decision = legacy
      ? (optionId === 'accept' ? 'approved' : optionId === 'acceptForSession' ? 'approved_for_session' : { denied: { rejection: 'The user declined.' } })
      : optionId;
    const verb = optionId === 'decline' ? 'Denied' : optionId === 'acceptForSession' ? 'Always allowed' : 'Allowed';
    this.settle(requestId, p, { decision }, `${verb}: ${p.arg}`);
  }

  /** The chat opened the thread: resume it, and Codex sends its last token usage (thread/tokenUsage/updated). */
  async open(): Promise<void> {
    if (this.loaded || !this.t.sessionId) return;
    this.muted = true;
    try { await this.ensure(); } finally { this.muted = false; }
  }
  /** open() is resuming: a thread that can't be opened says so when you send, not when you look. */
  private muted = false;

  /** Create (or fork, or resume) the Codex thread now, so its id is known before any view uses it. */
  async prepare(): Promise<boolean> { return this.ensure(); }

  /** TUI arguments that attach to the same app-server (local machines), so terminal and chat are both live. */
  async attachArgs(): Promise<{ args: string[]; env: Record<string, string> } | null> {
    if (!(await this.ensure())) return null;
    const info = this.servers.attachInfo(this.m);
    if (!info) return null;
    return { args: ['--remote', info.url, '--remote-auth-token-env', 'SKEIN_CODEX_TOKEN', 'resume', this.t.sessionId!], env: { SKEIN_CODEX_TOKEN: info.token } };
  }

  /** Codex needs no handoff: the terminal resumes the same thread id. Nothing to let go of. */
  async release(): Promise<void> {}

  /** Stop listening and let the app-server unload the thread, so the next resume reads its record again. */
  dispose() {
    this.unlisten?.(); this.unlisten = null;
    for (const off of this.children.values()) off();
    this.children.clear(); this.resumed.clear(); this.childTurn.clear();
    const id = this.t.sessionId;
    if (this.rpc?.alive && id && this.loaded) void this.rpc.request('thread/unsubscribe', { threadId: id }).catch(() => undefined);
    this.loaded = false;
  }

  // ---- thread lifecycle ----

  private async ensure(): Promise<boolean> {
    const m = this.m;
    try {
      this.rpc = await this.servers.get(m);
    } catch (e) {
      const text = (e as Error).message || 'Codex app-server did not start.';
      const kind = errorKind(text, (e as { code?: string }).code);
      this.error(kind === 'missing' ? text : `Codex did not start: ${text}`, kind);
      return false;
    }
    if (this.loaded && this.rpc.alive) return true;
    const t = this.t, rpc = this.rpc;
    const perm = codexPerm(permId('codex', t.perm));
    const common = {
      cwd: expand(m, t.dir),
      ...(modelId('codex', t.model) ? { model: modelId('codex', t.model) } : {}),
      ...(perm ? { approvalPolicy: perm.approvalPolicy, sandbox: perm.sandbox } : {}),
    };
    if (!m.ssh && !existsSync(common.cwd)) { this.error(`The folder ${t.dir} does not exist on this computer.`, 'other'); return false; }
    // the Skein MCP (core/skein), for this thread only: a config override, as `codex -c` takes one
    const skein = await this.host.skein?.(this.id);
    if (skein) Object.assign(common, { config: { 'mcp_servers.skein.url': skein } });
    try {
      let threadId = t.sessionId;
      let r: Opened;
      if (threadId) {
        this.listenTo(threadId);
        r = await rpc.request<Opened>('thread/resume', { threadId, ...common, excludeTurns: true });
      } else if (t.parent && this.host.thread(t.parent.id).sessionId) {
        const parent = this.host.thread(t.parent.id).sessionId!;
        const lastTurnId = t.parent.at ? (await codexHistory(rpc, parent)).turnOf.get(t.parent.at) : undefined;
        r = await rpc.request<Opened>('thread/fork', { threadId: parent, ...(lastTurnId ? { lastTurnId } : {}), ...common, excludeTurns: true });
        threadId = r.thread.id;
        this.listenTo(threadId);
        this.host.update(this.id, { sessionId: threadId });
      } else {
        r = await rpc.request<Opened>('thread/start', { ...common, serviceName: 'skein' });
        threadId = r.thread.id;
        this.listenTo(threadId);
        this.host.update(this.id, { sessionId: threadId });
      }
      // A thread with no model of its own (one started outside Skein, or before a pick) runs what Codex chose:
      // record it, so the composer's picker shows the model and effort the next turn really uses.
      const cur = this.t, adopt: Partial<ThreadMeta> = {};
      if (!cur.model && r?.model) adopt.model = r.model;
      if (!cur.effort && r?.reasoningEffort) adopt.effort = r.reasoningEffort;
      if (Object.keys(adopt).length) this.host.update(this.id, adopt);
      this.loaded = true;
      this.paused = true;   // a queue already there when the thread opens waits (Codex doesn't start it on resume)
      void this.syncQueue();
      return true;
    } catch (e) {
      this.error((e as Error).message);
      return false;
    }
  }

  private listenTo(threadId: string) {
    this.unlisten?.();
    this.unlisten = this.servers.listen(threadId, {
      notify: (method, p) => this.onNotify(method, p),
      request: (method, p, rpcId) => this.onRequest(method, p, rpcId),
      exited: reason => this.onExit(reason),
    });
  }

  /** thread/revert to before the turn holding this user message, so the next send replaces it. */
  private async revert(userEventId: string): Promise<boolean> {
    const threadId = this.t.sessionId!;
    // the stopped turn ends first: its last items, its Interrupted and its time come before the chat drops them
    if (this.turn) { const ended = this.turnEnd.promise; await this.interrupt(); await Promise.race([ended, new Promise(r => setTimeout(r, 5000))]); }
    const h = await codexHistory(this.rpc!, threadId);
    const turnId = h.turnOf.get(userEventId) ?? this.turnOfLive.get(userEventId);
    // never reached the rollout: nothing to undo there
    if (turnId) {
      try { await this.rpc!.request('thread/revert', { threadId, beforeTurnId: turnId }); }
      catch (e) { this.error(`Could not rewind: ${(e as Error).message}`, 'other'); return false; }
    }
    // the chat drops that message and all after it, as the thread does
    const at = turnId ? h.events.findIndex(e => h.turnOf.get(e.id) === turnId) : -1;
    this.host.drop?.(this.id, this.shown.rewind(userEventId, h.events, at));
    return true;
  }
  private turnOfLive = new Map<string, string>();
  /** The running turn's review items (a /review turn shows only the review). */
  private review = new ReviewItems();

  private beginTurn(id: string) {
    if (this.turn === id) return;
    this.turn = id; this.turnStarted = Date.now(); this.turnEnd = deferred();
    this.status('running');
  }

  private onExit(reason: string) {
    this.loaded = false;
    this.tasks.stopAll(); this.execs.clear(); this.poll(false);
    this.unread();
    const wasRunning = !!this.turn;
    for (const [rid, p] of this.approvals) this.settle(rid, p, {}, 'Cancelled');
    this.turn = null; this.turnEnd.resolve();
    for (const it of this.items.values()) for (const e of itemEvents(it)) if ('status' in e && e.status === 'running') this.ev({ ...e, status: 'failed' } as ThreadEvent, true);
    this.dropCompacting();
    this.items.clear();
    if (wasRunning || this.t.status === 'running') this.error(`Codex stopped: ${reason}`, errorKind(reason) === 'other' ? 'crash' : errorKind(reason));
  }

  /** A compaction that started and never completed (the turn stopped, Codex went): its "Compacting context" goes. */
  private dropCompacting() {
    const ids = [...this.items.values()].filter(it => it.type === 'contextCompaction').map(it => it.id);
    if (ids.length) this.host.drop?.(this.id, ids);
  }

  // ---- background terminals (ThreadMeta.tasks) ----

  /** A command with a terminal of its own. Returns true when the transcript has nothing more to show of it here. */
  private exec(method: string, item: Extract<ThreadItem, { type: 'commandExecution' }>): boolean {
    if (!item.processId) return false;
    const x = this.execs.get(item.id);
    if (method === 'item/started') { if (!x) this.execs.set(item.id, { pid: item.processId, started: Date.now(), out: '' }); return false; }
    const task = x && this.tasks.get(x.pid);
    if (!task || task.from !== item.id) { if (!task) this.execs.delete(item.id); return false; }
    // it ended after its turn: the row and the tray say how
    this.tasks.end(task.id, item.status === 'completed' && (item.exitCode ?? 0) === 0 ? 'done' : 'failed', item.exitCode ?? undefined);
    for (const e of itemEvents(item)) this.ev({ ...e, bg: task.id } as ThreadEvent, true);
    return true;
  }

  /** The turn ended: a command still running goes on as a background terminal (Codex's /ps lists it). */
  private toBackground() {
    for (const it of this.items.values()) {
      if (it.type !== 'commandExecution' || it.status !== 'inProgress' || !it.processId) continue;
      const x = this.execs.get(it.id) ?? { pid: it.processId, started: this.turnStarted || Date.now(), out: '' };
      this.execs.set(it.id, x);
      const step = commandStep(it);
      this.tasks.add({ id: it.processId, kind: 'shell', label: tidy(step.arg, 200), status: 'running', started: x.started, from: it.id });
      this.ev({ ...step, id: it.id, status: 'running', bg: it.processId, ...(x.out ? { out: x.out.slice(-6000) } : {}) }, true);
    }
    this.poll(this.tasks.running.length > 0);
  }

  /** While some run, ask Codex which are still alive: one that ended without a word from its item has ended. */
  private poll(on: boolean) {
    if (!on) { if (this.polling) clearInterval(this.polling); this.polling = null; return; }
    if (this.polling) return;
    this.polling = setInterval(() => {
      const threadId = this.t.sessionId;
      if (!this.rpc || !threadId || !this.tasks.running.length) return this.poll(false);
      this.rpc.request<Record<string, unknown>>('thread/backgroundTerminals/list', { threadId }).then(r => {
        const list = Object.values(r ?? {}).find(Array.isArray) as Record<string, unknown>[] | undefined;
        if (!list) return;
        const alive = new Set(list.flatMap(x => [x.processId, x.itemId].filter((v): v is string => typeof v === 'string')));
        for (const t of this.tasks.running) if (!alive.has(t.id) && !(t.from && alive.has(t.from))) this.tasks.end(t.id, 'done');
        if (!this.tasks.running.length) this.poll(false);
      }, e => { log('codex', 'background terminals', e); this.poll(false); });
    }, 5000);
  }

  async stopTask(id: string): Promise<void> {
    const threadId = this.t.sessionId;
    if (this.tasks.get(id)?.status !== 'running' || !this.rpc || !threadId) return;
    await this.rpc.request('thread/backgroundTerminals/terminate', { threadId, processId: id });
    this.tasks.end(id, 'stopped');
  }
  async dismissTask(id: string): Promise<void> { if (this.tasks.get(id)?.status !== 'running') this.tasks.dismiss(id); }
  async taskOutput(id: string): Promise<TaskOutput> {
    const from = this.tasks.get(id)?.from, x = from ? this.execs.get(from) : undefined;
    return { text: x?.out ?? '' };
  }

  // ---- notifications ----

  /** The turn ended without reading these: they show where it left them, so what you wrote isn't lost. */
  private unread() { for (const s of this.steers.clear()) this.ev({ t: 'user', ...s, at: Date.now(), steer: true }); }

  private onNotify(method: string, p: Params) {
    // between turns the app-server still writes this thread (a background terminal ended): that is this driver's
    if (!this.turn) this.host.own?.(this.id);
    switch (method) {
      case 'turn/started': this.beginTurn((p.turn as { id: string }).id); this.pause(false); if (this.pulled.length && !this.held) void this.serial(() => this.unpull()); return;
      case 'thread/queue/changed': void this.serial(async () => { await this.syncQueue(); await this.guard(); }); return;
      case 'turn/completed': {
        this.flush.flush();
        this.toBackground();
        const turn = p.turn as { id: string; status: string; error: Parameters<typeof turnError>[1] | null; durationMs: number | null; completedAt?: number | null };
        this.unread();
        const ms = turn.durationMs ?? (this.turnStarted ? Date.now() - this.turnStarted : 0);
        if (turn.status === 'failed' && turn.error) this.ev(turnError('e-' + turn.id, turn.error));
        if (turn.status === 'interrupted') this.ev({ t: 'interrupted', id: 'i-' + turn.id });
        if (ms >= 1000) this.ev({ t: 'worked', id: 'w-' + turn.id, ms, end: turn.completedAt ? turn.completedAt * 1000 : Date.now() });
        for (const [rid, p2] of this.approvals) this.settle(rid, p2, decline(p2.method, true), 'Cancelled');
        this.dropCompacting();
        this.turn = null; this.turnEnd.resolve(); this.items.clear(); this.text.clear(); this.review = new ReviewItems();
        this.host.update(this.id, { status: turn.status === 'failed' ? 'error' : 'idle', updatedAt: Date.now() });
        if (turn.status === 'interrupted') this.pause(true);
        return;
      }
      case 'item/started': case 'item/completed': {
        const item = p.item as ThreadItem;
        if (item.type === 'commandExecution' && this.exec(method, item)) return;
        if (p.turnId && item.type === 'userMessage') this.turnOfLive.set(item.clientId ?? item.id, String(p.turnId));
        if (item.type === 'userMessage' && item.clientId && this.sent.has(item.clientId)) {   // shown when sent, a steer when it is read
          const s = this.steers.take(item.clientId);
          if (s) { this.flush.flush(); this.ev({ t: 'user', ...s, at: Date.now(), steer: true }); }
          return;
        }
        if (!this.review.shows(item)) return;
        if (method === 'item/completed') { this.items.delete(item.id); this.text.delete(item.id); this.flush.flush(); } else this.items.set(item.id, item);
        for (const e of itemEvents(item, method === 'item/started')) this.ev(e, true);
        // a wait or a close says how a sub-agent ended
        for (const [agent, status] of agentStates(item)) for (const sub of this.subs.values()) if (sub.agent === agent && sub.status !== status) this.ev({ ...sub, status }, true);
        return;
      }
      case 'item/agentMessage/delta': return this.delta(String(p.itemId), 'text', String(p.delta ?? ''));
      case 'item/reasoning/summaryTextDelta': case 'item/reasoning/textDelta': return this.delta(String(p.itemId), 'thinking', String(p.delta ?? ''));
      case 'item/commandExecution/outputDelta': {
        const x = this.execs.get(String(p.itemId));
        if (x) x.out = (x.out + String(p.delta ?? '')).slice(-8192);
        if (x && this.tasks.get(x.pid)) return;   // its turn has ended: only its tray row reads it
        return this.delta(String(p.itemId), 'out', String(p.delta ?? ''));
      }
      case 'turn/plan/updated': {
        const plan = (p.plan as { step: string; status: string }[]) ?? [];
        if (plan.length) this.ev({ t: 'todo', id: 'plan-' + p.turnId, items: plan.map(s => ({ text: s.step, done: s.status === 'completed' })) }, true);
        return;
      }
      case 'mcpServer/oauthLogin/completed': {
        const name = String(p.name ?? '');
        this.signingIn.delete(name);
        if (p.success) { this.signInError.delete(name); void this.rpc?.request('config/mcpServer/reload', undefined).catch(e => log('codex', 'mcp reload', e)); }
        else this.signInError.set(name, `Couldn't sign in${p.error ? `: ${tidy(String(p.error), 160)}` : ''}`);
        return;
      }
      case 'thread/name/updated': if (p.threadName) this.host.update(this.id, { title: String(p.threadName) }); return;
      case 'thread/tokenUsage/updated': {
        const u = p.tokenUsage as { last?: { inputTokens?: number; totalTokens?: number }; modelContextWindow?: number | null } | undefined;
        const used = u?.last?.inputTokens ?? u?.last?.totalTokens;
        const max = u?.modelContextWindow;
        if (max && used != null) this.host.update(this.id, { ctx: Math.min(100, Math.round((used / max) * 100)), ctxTokens: { used, max } });
        return;
      }
      case 'serverRequest/resolved': {
        const rid = String(p.requestId);
        for (const [k, pend] of this.approvals) if (pend.rpcId === rid) { this.approvals.delete(k); this.ev({ t: 'notice', id: 'ap-' + k, text: 'Answered in the terminal' }, true); pend.resolve(decline(pend.method, true)); }
        return;
      }
      case 'error': {
        if (p.willRetry) return;
        this.ev(turnError('e-' + randomUUID(), p.error as Parameters<typeof turnError>[1]));
        return;
      }
      default: return;
    }
  }

  private delta(itemId: string, kind: 'text' | 'thinking' | 'out', d: string) {
    if (this.review.hides(itemId)) return;
    const cur = this.text.get(itemId) ?? { kind, s: '' };
    cur.s += d;
    this.text.set(itemId, cur);
    const item = this.items.get(itemId);
    this.flush.push(() => {
      const s = this.text.get(itemId)?.s ?? '';
      if (kind === 'text') this.ev({ t: 'text', id: itemId, text: s, streaming: true }, true);
      else if (kind === 'thinking') this.ev({ t: 'thinking', id: itemId, text: s }, true);
      else if (item?.type === 'commandExecution') this.ev({ ...commandStep(item), id: itemId, out: s.slice(-6000), status: 'running' }, true);
    });
  }

  // ---- approvals and questions ----

  /** `from`: the sub-agent that asks, when it is not this thread. */
  private onRequest(method: string, p: Params, rpcId: string | number, from?: string): Promise<unknown> {
    const asked = this.approvalFor(method, p);
    if (!asked) return Promise.reject({ code: -32601, message: `Skein does not support ${method}` });
    const req = from ? { ...asked, from } : asked;
    return new Promise(resolve => {
      const arg = req.kind === 'command' ? tidy(req.body, 80) : req.detail ?? req.title;
      this.approvals.set(req.requestId, { req, method, params: p, resolve, arg, rpcId: String(rpcId) });
      this.ev({ t: 'approval', id: 'ap-' + req.requestId, request: req });
      this.status('wait');
    });
  }

  private approvalFor(method: string, p: Params): ApprovalRequest | null {
    const requestId = String(p.approvalId ?? p.itemId ?? p.callId ?? randomUUID());
    const opts = [{ id: 'accept', label: 'Allow', primary: true }, { id: 'acceptForSession', label: 'Always allow' }, { id: 'decline', label: 'Deny' }];
    switch (method) {
      case 'item/commandExecution/requestApproval': case 'execCommandApproval': {
        const cmd = Array.isArray(p.command) ? (p.command as string[]).join(' ') : String(p.command ?? (this.items.get(String(p.itemId)) as { command?: string } | undefined)?.command ?? '');
        return { requestId, kind: 'command', title: 'Run this command?', body: cmd, detail: (p.reason as string | null) ?? undefined, options: opts };
      }
      case 'item/fileChange/requestApproval': case 'applyPatchApproval': {
        const item = this.items.get(String(p.itemId));
        const changes = item?.type === 'fileChange' ? item.changes : Object.entries((p.fileChanges as Record<string, { unified_diff?: string; content?: string }>) ?? {}).map(([path, c]) => ({ path, diff: c.unified_diff ?? c.content ?? '' }));
        const paths = changes.map(c => c.path);
        return { requestId, kind: 'edit', title: paths.length === 1 ? `Edit ${paths[0].split(/[\\/]/).pop()}?` : `Edit ${paths.length} files?`, body: changes.map(c => c.diff).join('\n'), detail: paths.join(', ') || ((p.reason as string | null) ?? undefined), options: opts };
      }
      case 'item/permissions/requestApproval':
        return { requestId, kind: 'other', title: 'Allow more access?', body: (p.reason as string | null) ?? JSON.stringify(p.permissions, null, 2), options: opts };
      case 'item/tool/requestUserInput': {
        const questions = codexQuestions(p.questions as ToolRequestUserInputQuestion[] | undefined);
        if (!questions.length) return null;
        return { requestId, kind: 'question', title: questions.length === 1 ? questions[0].text : `Codex has ${questions.length} questions`, body: '', questions, options: [{ id: 'answers', label: 'Submit', primary: true }, { id: 'decline', label: 'Skip' }] };
      }
      default: return null;
    }
  }

  private settle(requestId: string, p: Pending, result: unknown, note: string | { text: string; title?: string; icon?: 'ask' }) {
    if (this.approvals.get(requestId) !== p) return;
    this.approvals.delete(requestId);
    this.ev({ t: 'notice', id: 'ap-' + requestId, ...(typeof note === 'string' ? { text: note } : note) }, true);
    if (!this.approvals.size && this.turn) this.status('running');
    p.resolve(result);
  }
}

/** requestUserInput's questions. Codex's own prompt takes notes beside any option, so an answer of your own is
 *  always open; a question with no options takes only that. */
export function codexQuestions(raw: ToolRequestUserInputQuestion[] | undefined): Question[] {
  return (raw ?? []).map(q => ({
    id: q.id, text: q.question, ...(q.header ? { header: q.header } : {}),
    options: (q.options ?? []).map(o => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })),
    other: true, ...(q.isSecret ? { secret: true } : {}),
  }));
}

/** requestUserInput's answers, by question id: the labels picked, then what was typed. A skipped question has none. */
export function codexAnswers(qs: Question[], as: QuestionAnswer[]): ToolRequestUserInputResponse {
  return { answers: Object.fromEntries(qs.map((q, i) => [q.id, { answers: answerWords(q, as[i]) ?? [] }])) };
}

const decline = (method: string, cancel = false): unknown =>
  method === 'item/tool/requestUserInput' ? { answers: {} }
    : method === 'item/permissions/requestApproval' ? { permissions: {}, scope: 'turn' }
    : method === 'execCommandApproval' || method === 'applyPatchApproval' ? { decision: cancel ? 'abort' : { denied: { rejection: 'The user declined.' } } }
    : { decision: cancel ? 'cancel' : 'decline' };

function toDataUrl(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase();
  const type = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/png';
  return `data:${type};base64,${readFileSync(path).toString('base64')}`;
}

interface McpConfig { file: string; source: string; target?: string }

/** One server for /mcp, from Codex's mcpServerStatus/list. Plugin and managed servers can't be turned off from here
 *  (their config isn't a file of the user's); signing in opens a page whose callback is on this computer, so it is
 *  offered for local threads only. */
export function codexMcpServer(x: McpServerStatus, f: McpConfig | undefined, local: boolean, signIn?: string): McpServer {
  const r = x.runtimeStatus;
  const auth = r === 'authenticationRequired' || x.authStatus === 'notLoggedIn';
  const state: McpState = r === 'disabled' ? 'disabled' : auth ? 'needs-auth' : r === 'connected' ? 'connected' : r === 'failed' || r === 'cancelled' ? 'failed' : r === 'notStarted' ? 'idle' : 'connecting';
  const err = state === 'failed' ? x.toolsError ?? undefined : state === 'needs-auth' ? signIn : undefined;
  return {
    name: x.name, state,
    ...(x.pluginId ? { source: 'Plugin' } : f ? { source: f.source } : {}),
    ...(f?.target ? { target: f.target } : x.httpOrigin ? { target: x.httpOrigin } : {}),
    // Codex quotes its transport's type names in a failure: the first line of it is the reason
    ...(err ? { error: err.replace(/: Send message error Transport \[.*$/s, '') } : {}),
    tools: Object.values(x.tools).flatMap(t => (t ? [{ name: t.name, ...(t.description ? { description: t.description } : {}) }] : [])),
    can: [...(state !== 'disabled' ? ['reconnect' as const] : []), ...(!x.pluginId && f?.file ? ['toggle' as const] : []), ...(state === 'needs-auth' && local ? ['login' as const] : [])],
  };
}
