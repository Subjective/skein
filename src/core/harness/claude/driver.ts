// The Claude Code chat driver: one Agent SDK query per thread while the chat view drives it (G4).
// Streaming input keeps one CLI process across turns. canUseTool turns permission prompts into approval
// events. Remote machines run the CLI over ssh through spawnClaudeCodeProcess, so the SDK never knows.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import type { CanUseTool, FastModeDisabledReason, FastModeState, McpServerStatus, Options, PermissionMode, PermissionResult, Query, SDKMessage, SDKUserMessage, SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import type { ChatSend } from '../../../shared/api';
import { answeredNote, answerWords } from '../../../shared/questions';
import { CLAUDE_FAST, EFFORTS, effortId, modelId, modelLabel, PERMS, permId } from '../../../shared/models';
import type { ApprovalRequest, BgTask, Machine, Question, QuestionAnswer, Queued, TaskOutput, ThreadEvent, ThreadMeta } from '../../../shared/types';
import type { ChatDriver, ChatHost } from '../../chat';
import { spawnOn } from '../../exec';
import { log } from '../../log';
import { sqPath, which } from '../../shell';
import { contextLine, deferred, errorKind, replaceDiff, Shown, statusRows, Steers, throttle, tidy, type ErrorKind } from '../common';
import { COMMAND_KIND, commandKind, type CommandInfo, type McpAction, type McpDone, type McpServer, type McpState } from '../../../shared/commands';
import { ClaudeFold, forkId, toolArg, toolName } from './fold';
import { parseClaudeTranscript, readClaudeTranscript } from './history';
import { exitOf, TaskList } from '../tasks';

export type QueryFn = (p: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => Query;

/** Modes that may allow what Manual mode asks about: a prompt waiting when one starts goes back to be decided again. */
const LOOSER = new Set<PermissionMode>(['acceptEdits', 'auto', 'bypassPermissions']);

interface Pending { req: ApprovalRequest; tool: string; arg: string; input: Record<string, unknown>; done: (r: PermissionResult) => void; suggestions?: unknown[] }

/** An async iterable fed by push(); end() finishes it. */
class Inbox<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private wait: ((r: IteratorResult<T>) => void) | null = null;
  private ended = false;
  push(v: T) { if (this.wait) { const w = this.wait; this.wait = null; w({ value: v, done: false }); } else this.items.push(v); }
  end() { this.ended = true; if (this.wait) { const w = this.wait; this.wait = null; w({ value: undefined as never, done: true }); } }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return { next: () => (this.items.length ? Promise.resolve({ value: this.items.shift()!, done: false }) : this.ended ? Promise.resolve({ value: undefined as never, done: true }) : new Promise(r => (this.wait = r))) };
  }
}

const MEDIA: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/** Images as Anthropic content blocks: data URLs as they are, local files read from this computer. */
export function imageBlocks(images: string[] = []) {
  return images.flatMap(src => {
    const m = src.match(/^data:([^;,]+);base64,(.*)$/s);
    if (m) return [{ type: 'image' as const, source: { type: 'base64' as const, media_type: m[1], data: m[2] } }];
    try {
      const data = readFileSync(src).toString('base64');
      return [{ type: 'image' as const, source: { type: 'base64' as const, media_type: MEDIA[extname(src).toLowerCase()] ?? 'image/png', data } }];
    } catch (e) { log('claude', 'image', src, e); return []; }
  });
}

/** The SDK's bundled CLI for this computer, if its platform package is installed. Otherwise the CLI on PATH. */
export function localExecutable(): string | undefined {
  try {
    const base = typeof __filename === 'string' ? __filename : join(process.cwd(), 'index.js');
    const sdk = createRequire(base).resolve('@anthropic-ai/claude-agent-sdk');
    const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
    createRequire(sdk).resolve(`${pkg}/package.json`);
    return undefined; // the SDK finds it itself
  } catch { /* not installed: fall through */ }
  if (process.platform === 'linux') {
    try { const base = typeof __filename === 'string' ? __filename : join(process.cwd(), 'index.js'); createRequire(createRequire(base).resolve('@anthropic-ai/claude-agent-sdk')).resolve(`@anthropic-ai/claude-agent-sdk-linux-${process.arch}-musl/package.json`); return undefined; } catch { /* none */ }
  }
  return which('claude') ?? undefined;
}

const expand = (dir: string) => (dir === '~' ? homedir() : dir.startsWith('~/') || dir.startsWith('~\\') ? join(homedir(), dir.slice(2)) : dir);

/** Env the SDK adds for the CLI. Only these cross to a remote machine; the rest of this computer's env stays here. */
const forwardEnv = (env: Record<string, string | undefined>) =>
  Object.entries(env).filter(([k, v]) => v != null && /^(CLAUDE_CODE_|CLAUDE_AGENT_SDK|MCP_)/.test(k) && process.env[k] !== v).map(([k, v]) => `${k}=${v}`);

/** Run the CLI on an SSH machine. The SDK passes its own binary path as the command; the remote uses its `claude`. */
export function sshSpawner(m: Machine, dir: string, onStderr: (s: string) => void) {
  return (o: SpawnOptions): SpawnedProcess => {
    const args = [...o.args];
    while (args.length && /\.(c?js|mjs)$/.test(args[0])) args.shift();
    const env = forwardEnv(o.env);
    const cmd = [...(env.length ? ['env', ...env] : []), 'claude', ...args];
    const p = spawnOn(m, cmd, { posixCwd: sqPath(dir), stdio: ['pipe', 'pipe', 'pipe'] });
    p.stderr?.on('data', d => onStderr(String(d)));
    o.signal.addEventListener('abort', () => { if (!p.killed) p.kill('SIGTERM'); }, { once: true });
    return p as unknown as SpawnedProcess;
  };
}

/** An effort Claude Code takes (its EffortLevel); anything else (Codex's 'ultra', 'minimal') is left to its default. */
const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
/** Claude Code's reasons fast mode didn't run, in its own words where it has them. */
const FAST_OFF: Partial<Record<FastModeDisabledReason | 'cooldown', string>> = {
  cooldown: 'Fast mode is paused after a rate limit',
  not_first_party: 'Fast mode is not available on this provider',
  model_not_allowed: "Fast mode isn't available for this model",
  preference: 'Fast mode is turned off by your settings or organization',
  extra_usage_disabled: 'Fast mode needs extra usage turned on',
  disabled_by_env: 'Fast mode is not available',
};
const claudeEffort = (v?: string) => { const e = effortId(v); return e && CLAUDE_EFFORTS.has(e) ? e : undefined; };

/** Claude Code's context categories that take up the window, MCP's tools and instructions as one. */
export function contextParts(cats: { id?: string; name: string; tokens: number; kind?: string }[] = []) {
  const parts: { id: string; name: string; tokens: number }[] = [];
  for (const c of cats) {
    if ((c.kind && c.kind !== 'used') || c.tokens <= 0) continue;
    const id = c.id?.startsWith('mcp_') ? 'mcp' : c.id ?? c.name, have = parts.find(p => p.id === id);
    if (have) have.tokens += c.tokens; else parts.push({ id, name: id === 'mcp' ? 'MCP' : c.name, tokens: c.tokens });
  }
  return parts;
}

type UsageReply = Awaited<ReturnType<Query['usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET']>>;
const money = (n: number) => '$' + (n < 1 ? n.toFixed(4) : n.toFixed(2));
const span = (ms: number) => { const s = Math.round(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60); return h ? `${h}h ${m % 60}m` : m ? `${m}m ${s % 60}s` : `${s}s`; };
const kTok = (n: number) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n));
/** /usage from the SDK's structured answer: this session's cost, time and tokens by model, and the plan's limits. */
export function usageInfo(u: UsageReply): CommandInfo {
  const s = u.session, rows: [string, string][] = [];
  if (s) {
    rows.push(['Cost', money(s.total_cost_usd)], ['API time', span(s.total_api_duration_ms)], ['Wall time', span(s.total_duration_ms)]);
    if (s.total_lines_added || s.total_lines_removed) rows.push(['Code changes', `+${s.total_lines_added} −${s.total_lines_removed} lines`]);
    for (const [model, m] of Object.entries(s.model_usage ?? {})) {
      rows.push([modelLabel('claude', model) ?? model, `${kTok(m.inputTokens + m.cacheReadInputTokens + m.cacheCreationInputTokens)} in · ${kTok(m.outputTokens)} out`]);
    }
  }
  const W: [string, string][] = [['five_hour', '5-hour limit'], ['seven_day', 'Weekly limit'], ['seven_day_opus', 'Weekly · Opus'], ['seven_day_sonnet', 'Weekly · Sonnet']];
  const rl = (u.rate_limits ?? {}) as Record<string, { utilization: number | null; resets_at: string | null } | null | undefined>;
  const limits = W.flatMap(([k, label]) => {
    const w = rl[k]; if (!w || w.utilization == null) return [];
    const at = w.resets_at ? Date.parse(w.resets_at) : NaN;
    return [{ label, pct: Math.round(w.utilization), ...(Number.isFinite(at) ? { resets: at } : {}) }];
  });
  return { title: 'Usage', rows, ...(limits.length ? { limits } : {}) };
}

/** Where a server is set up (McpServerStatus.scope / source), as Claude Code's /mcp groups them. */
const MCP_SOURCE: Record<string, string> = { user: 'User', project: 'Project (.mcp.json)', local: 'Local', claudeai: 'claude.ai', plugin: 'Plugin', managed: 'Managed', enterprise: 'Managed', dynamic: 'Session', sdk: 'Skein', agent: 'Agent' };
/** One server for /mcp, from Claude Code's own status (q.mcpServerStatus). It can be reconnected and turned on or
 *  off through the SDK; signing in has no SDK call (Claude Code's /mcp in the terminal does it). */
export function mcpServer(x: McpServerStatus): McpServer {
  const c = x.config as { type?: string; url?: string; command?: string; args?: string[] } | undefined;
  const state: McpState = x.status === 'pending' ? 'connecting' : x.status;
  const src = x.source === 'plugin' ? 'plugin' : x.scope ?? x.source;
  return {
    name: x.name, state,
    ...(src ? { source: MCP_SOURCE[src] ?? src } : {}),
    ...(c?.url && c.type !== 'claudeai-proxy' ? { target: c.url } : c?.command ? { target: [c.command, ...(c.args ?? [])].join(' ') } : {}),
    ...(x.error ? { error: x.error } : {}),
    tools: (x.tools ?? []).map(t => ({ name: t.name, ...(t.description ? { description: t.description } : {}) })),
    // a server waiting for sign-in only fails a reconnect ("Server status: needs-auth")
    can: state === 'disabled' || state === 'needs-auth' ? ['toggle'] : ['reconnect', 'toggle'],
  };
}

export class ClaudeDriver implements ChatDriver {
  private q: Query | null = null;
  private inbox: Inbox<SDKUserMessage> | null = null;
  private fold!: ClaudeFold;
  private pump: Promise<void> | null = null;
  private closing = false;
  private running = false;
  private turnDone = deferred();
  private turnId = '';
  private approvals = new Map<string, Pending>();
  private stderr = '';
  private live: { model?: string; effort?: string; perm?: string; ultra?: boolean; fast?: boolean } = {};
  /** The Ultracode switch as the chat last sent it (session-scoped, as the SDK's setting is). */
  private ultra = false;
  /** Fast mode as the chat last sent it (ChatSend.speed 'fast'; session-scoped like Ultracode). */
  private fast = false;
  /** Why fast mode didn't run, as last told in the chat, so a reason is said once and not after every turn. */
  private fastSaid: string | undefined;
  private stream = new Map<number, { kind: 'text' | 'thinking'; text: string }>();
  private streamMsg = '';
  private partial = throttle<() => void>(60, f => f());
  private lastSend: { id: string; text: string; images?: string[] } | null = null;
  /** This turn was a / command (its name): what Claude Code answers itself (a `<synthetic>` reply) is a notice. */
  private command: string | undefined;
  /** The task of the forked skill (/code-review) the last command runs as an agent, while it runs. */
  private forkTask: string | undefined;
  /** The "Compacting context" notice of a compaction under way (Claude Code's status 'compacting'), until it ends. */
  private compacting: string | undefined;
  /** An info command in flight (info()): its answer, which the transcript doesn't show, and its result. */
  private quiet: ReturnType<typeof deferred<string>> | null = null;
  /** The next result is the info command's turn. */
  private quietSent = false;
  private quietText: string[] = [];
  /** Background processes (ThreadMeta.tasks), from Claude Code's task_* messages. */
  private tasks = new TaskList(tasks => this.host.update(this.id, { tasks }));
  /** Every task Claude Code registered, background or not yet: a foreground one joins the tray when it's sent there. */
  private known = new Map<string, Omit<BgTask, 'status'>>();

  constructor(private id: string, private host: ChatHost, private query: () => Promise<QueryFn>) {
    this.turnDone.resolve();
  }

  private get t(): ThreadMeta { return this.host.thread(this.id); }
  private ev = (e: ThreadEvent, replace = false) => { this.shown.add(e.id); this.host.event(this.id, e, replace); };
  /** What this driver showed in the chat, so a rewind can take it out again. */
  private shown = new Shown();
  private status(s: ThreadMeta['status']) { if (this.t.status !== s) this.host.update(this.id, { status: s }); }

  async send(msg: ChatSend): Promise<void> {
    // Claude Code takes no messages for a subagent from outside it (its popup's composer says so)
    if (msg.sub) throw new Error("Follow-ups aren't available for this subagent");
    // queued: Skein keeps it (Claude Code's own queue can't be listed, reordered or edited, and merges what waits
    // into one turn) and sends it when this turn ends, as a turn of its own
    if (msg.queue && this.running) { this.setQueue([...this.queue, { id: randomUUID(), text: msg.text, ...(msg.images?.length ? { images: msg.images } : {}) }]); return; }
    let text = msg.text, images = msg.images;
    let rewind = msg.rewind;
    if (msg.retry) {
      const last = await this.lastUser();
      if (!last) return;
      // the run being retried goes, your message with it (it is sent again)
      rewind = last.id; text = last.text; images = last.images;
    }
    const t = this.t;
    const patch: Partial<ThreadMeta> = {};
    if (msg.model && msg.model !== t.model) patch.model = msg.model;
    if (msg.effort && msg.effort !== t.effort) patch.effort = msg.effort;
    if (msg.perm && msg.perm !== t.perm) patch.perm = msg.perm;
    if (msg.ultra !== undefined) this.ultra = msg.ultra;
    if (msg.speed !== undefined) this.fast = msg.speed === CLAUDE_FAST.id;
    if ((!t.title || t.title === 'New thread') && text.trim()) patch.title = tidy(text, 60);
    if (Object.keys(patch).length) this.host.update(this.id, patch);

    if (rewind) await this.rewindTo(rewind);
    try { await this.ensure(); } catch (e) { log('claude', 'start', e); return; }
    await this.applySettings();
    // an info command sent as a message (the composer opens its popup instead): answered there, not here
    const kind = !rewind && !images?.length ? commandKind('claude', text) : undefined;
    if (kind === 'info') return;

    const uuid = randomUUID();
    const m: Queued = { id: uuid, text, ...(images?.length ? { images } : {}) };
    this.sentText.set(uuid, text);
    const content = [...imageBlocks(images), ...(text ? [{ type: 'text' as const, text }] : [])];
    // into the running turn: it waits above the composer until Claude Code says it read it (onRead). An older one
    // (over SSH) never says, so there it shows where it was sent
    if (this.running && this.lifecycle && kind !== 'notice') this.steers.add(m);
    else this.begin(m, kind !== 'notice');
    this.tasks.clearEnded();
    // a turn you start resumes a paused queue: it goes on when this turn ends (as Codex's does)
    if (this.t.queuePaused) this.setQueue(this.queue, false);
    if (!this.running) this.startTurn(uuid);
    this.inbox!.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: uuid as SDKUserMessage['uuid'] } as SDKUserMessage);
  }

  /** Your message is the one Claude works on from here. */
  private begin(m: Queued, show = true) {
    this.lastSend = m;
    // a command's turn: what Claude Code answers itself (not the model) is a notice; one that changes the thread
    // (/compact) shows no message of yours (`show`), only that notice
    this.command = /^\/([\w:-]+)(?:\s|$)/.exec(m.text.trim())?.[1];
    this.fold.newPrompt();
    if (show) this.ev({ t: 'user', ...m, at: Date.now(), ...(this.running && !this.carried ? { steer: true as const } : {}) });
    if (this.carried) { this.carried = false; this.turnId = m.id; }
  }
  /** Messages sent into the running turn that Claude Code hasn't read yet (ThreadMeta.steers). */
  private steers = new Steers(steers => this.host.update(this.id, { steers }));
  /** Claude Code says when it starts on each message (command_lifecycle). */
  private lifecycle = false;
  /** The turn ended before it read a steer, which starts the next one: that turn runs, and its message is still to come. */
  private carried = false;
  /** Claude Code read a steer: at a step of the running turn, or as a turn of its own. */
  private onRead(id: string) {
    const m = this.steers.take(id); if (!m) return;
    this.partial.flush();
    const own = !this.running;
    this.begin(m);
    if (own) this.startTurn(id);
  }

  /** Info commands, for the popup over the composer. /status and /mcp are answered from what the SDK reports
   *  (Claude Code says they "aren't available" outside its TUI); /context, /usage and /cost are Claude Code's own,
   *  sent as a turn the transcript doesn't show (`quiet`), its answer taken from the reply Claude Code writes. */
  async info(cmd: string): Promise<CommandInfo> {
    const name = /^\/([\w-]+)/.exec(cmd.trim())?.[1] ?? '';
    if (COMMAND_KIND.claude[name] !== 'info') throw new Error(`/${name} isn't an info command`);
    try { await this.ensure(); } catch (e) { throw new Error((e as Error).message); }
    const q = this.q!;
    const ask = <T>(p: Promise<T>) => Promise.race([p, new Promise<undefined>(r => setTimeout(() => r(undefined), 10_000))]).catch(() => undefined);
    if (name === 'mcp') {
      // a status as of now: servers connect in the background after Claude Code starts (which opening the popup on
      // a fresh thread does), so a 'pending' one is still connecting and the popup asks again (`settling`)
      const list = (await ask(q.mcpServerStatus())) ?? [];
      return { title: 'MCP servers', empty: 'No MCP servers are set up for this folder.', ...(list.some(x => x.status === 'pending') ? { settling: true } : {}),
        servers: list.map(mcpServer) };
    }
    if (name === 'status') {
      const t = this.t, a = await ask(q.accountInfo());
      const perm = PERMS.claude.find(p => p.id === (permId('claude', t.perm) ?? 'default'))?.label;
      return { title: 'Status', rows: statusRows([
        ['Model', t.model ? modelLabel('claude', t.model) : 'Default'], ['Effort', EFFORTS.find(x => x.id === effortId(t.effort))?.label ?? effortId(t.effort)], ['Permissions', perm],
        ['Folder', t.dir], ['Session', t.sessionId],
        ['Account', a && [a.email ?? a.organization, a.subscriptionType].filter(Boolean).join(' · ') || a?.apiKeySource && `API key (${a.apiKeySource})`],
        ['Context', contextLine(t.ctxTokens)],
      ]) };
    }
    // what fills the window: ThreadMeta.ctxTokens, which the context popup draws (Composer ContextUsage)
    if (name === 'context') { await this.contextUsage(); return { title: 'Context' }; }
    if (name === 'usage' || name === 'cost') {
      const u = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET ? await ask(q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })) : undefined;
      if (u) return usageInfo(u);
    }
    // Claude Code's own answer, as text: an SDK without the structured /usage
    // one at a time, and after the turn that runs (a message sent into a turn would steer it)
    while (this.running || this.quiet) await (this.quiet?.promise.catch(() => {}) ?? this.turnDone.promise);
    const quiet = this.quiet = deferred<string>();
    const timer = setTimeout(() => quiet.reject(new Error("Claude Code didn't answer")), 20_000);
    this.quietSent = true; this.quietText = [];
    this.inbox!.push({ type: 'user', message: { role: 'user', content: '/' + name }, parent_tool_use_id: null } as SDKUserMessage);
    try { return { title: 'Usage', text: await quiet.promise }; }
    finally { clearTimeout(timer); if (this.quiet === quiet) this.quiet = null; }
  }

  /** /mcp's actions: Claude Code reconnects a server or turns it on or off (kept per folder, as its own /mcp does). */
  async mcp(server: string, action: McpAction): Promise<McpDone> {
    await this.ensure();
    const q = this.q!;
    if (action === 'reconnect') await q.reconnectMcpServer(server);
    else if (action === 'toggle') {
      const now = (await q.mcpServerStatus()).find(x => x.name === server);
      if (!now) throw new Error(`There's no MCP server called ${server}`);
      await q.toggleMcpServer(server, now.status === 'disabled');
    } else throw new Error('Sign in from the terminal view with /mcp: Claude Code has no other way to sign in yet');
    return {};
  }

  // ---- the queue (ThreadMeta.queue) ----
  private get queue(): Queued[] { return this.t.queue ?? []; }
  private setQueue(queue: Queued[], paused = this.t.queuePaused) { this.host.update(this.id, { queue, queuePaused: queue.length > 0 && !!paused }); }
  /** The turn ended: the next one starts, unless a stop or an error paused the queue. */
  /** The queued message being edited: it waits, and so does the queue once it is the head. */
  private held: string | null = null;
  private nextQueued() {
    const [head, ...rest] = this.queue;
    if (!head || this.t.queuePaused || this.running || head.id === this.held) return;
    this.setQueue(rest);
    void this.send({ text: head.text, images: head.images });
  }
  async steerQueued(id: string): Promise<void> {
    const m = this.queue.find(x => x.id === id); if (!m) return;
    this.setQueue(this.queue.filter(x => x !== m), this.running && this.t.queuePaused);
    await this.send({ text: m.text, images: m.images });
  }
  async dropQueued(id: string): Promise<void> { this.setQueue(this.queue.filter(x => x.id !== id)); }
  async editQueued(id: string, text: string, images?: string[]): Promise<void> { this.setQueue(this.queue.map(x => (x.id === id ? { ...x, text, images: images ?? x.images } : x))); }
  async orderQueue(ids: string[]): Promise<void> {
    const q = this.queue, by = new Map(q.map(x => [x.id, x]));
    this.setQueue([...ids.flatMap(i => by.get(i) ?? []), ...q.filter(x => !ids.includes(x.id))]);
  }
  async resumeQueue(): Promise<void> { this.setQueue(this.queue, false); this.nextQueued(); }
  async holdQueued(id: string | null): Promise<void> { this.held = id; if (!id) this.nextQueued(); }

  // ---- background processes (ThreadMeta.tasks) ----
  async stopTask(id: string): Promise<void> {
    if (this.tasks.get(id)?.status !== 'running' || !this.q) return;
    await this.q.stopTask(id).catch(e => log('claude', 'stop task', e));
  }
  async dismissTask(id: string): Promise<void> { if (this.tasks.get(id)?.status !== 'running') this.tasks.dismiss(id); }
  /** The last 8 KiB a shell or monitor printed, as Claude Code's /tasks view reads it. */
  async taskOutput(id: string): Promise<TaskOutput> {
    const q = this.q as (Query & { getTaskOutput?(id: string): Promise<{ output: string; truncated: boolean }> }) | null;
    if (!q?.getTaskOutput) return { text: '' };
    const r = await q.getTaskOutput(id).catch(() => null);
    return r ? { text: r.output.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, ''), ...(r.truncated ? { truncated: true } : {}) } : { text: '' };
  }

  /** Every live background task (a level, so a missed start or end can't leave the tray wrong): one that left it ended. */
  private onTaskLevel(level: { task_id: string; task_type: string; description: string; subagent_type?: string; ambient?: boolean }[]) {
    const live = new Set(level.map(x => x.task_id));
    for (const t of this.tasks.running) if (!live.has(t.id)) this.tasks.end(t.id, 'done');
    for (const x of level) {
      if (x.ambient || this.tasks.get(x.task_id)) continue;
      const k = this.known.get(x.task_id);
      const kind: BgTask['kind'] = x.task_type === 'local_agent' ? 'agent' : x.task_type === 'local_bash' ? 'shell' : 'monitor';
      this.tasks.add({ ...(k ?? { id: x.task_id, kind, label: tidy(kind === 'agent' && x.subagent_type ? `${x.subagent_type}: ${x.description}` : x.description, 200), started: Date.now() }), status: 'running' });
    }
  }

  private onTask(m: SDKMessage & { type: 'system' }) {
    const x = m as unknown as { subtype: string; task_id: string; tool_use_id?: string; task_type?: string; description?: string; subagent_type?: string; is_backgrounded?: boolean;
      skip_transcript?: boolean; ambient?: boolean; status?: string; summary?: string; patch?: { status?: string; is_backgrounded?: boolean; description?: string }; usage?: { duration_ms?: number } };
    if (x.subtype === 'task_started') {
      // a skill Claude Code runs as an agent of its own (/code-review): a subagent's row after your message, that its
      // messages fill (they come when it ends)
      if (x.task_type === 'local_agent' && !x.tool_use_id && this.command && this.lastSend && x.description?.startsWith('/' + this.command)) {
        this.forkTask = x.task_id;
        this.fold.forkStarted(forkId(this.lastSend.id), x.subagent_type ?? 'general-purpose', x.description, x.task_id);
        return;
      }
      if (x.skip_transcript || x.ambient) return;
      const kind: BgTask['kind'] = x.task_type === 'local_agent' ? 'agent' : x.task_type === 'local_bash' ? 'shell' : 'monitor';
      const label = kind === 'agent' && x.subagent_type ? `${x.subagent_type}: ${x.description ?? ''}` : x.description ?? '';
      const cmd = kind === 'shell' && x.tool_use_id ? this.fold?.commandOf(x.tool_use_id) : undefined;
      const k = { id: x.task_id, kind, label: tidy(label, 200), started: Date.now(), ...(x.tool_use_id ? { from: x.tool_use_id } : {}), ...(cmd && cmd !== label ? { cmd } : {}) };
      this.known.set(x.task_id, k);
      if (x.is_backgrounded) this.tasks.add({ ...k, status: 'running' });
    } else if (x.subtype === 'task_updated') {
      const k = this.known.get(x.task_id);
      if (k && x.patch?.is_backgrounded && !this.tasks.get(x.task_id)) this.tasks.add({ ...k, status: 'running' });
      const st = x.patch?.status;
      if (st === 'completed' || st === 'failed' || st === 'killed') this.tasks.end(x.task_id, st === 'completed' ? 'done' : st === 'killed' ? 'stopped' : 'failed');
    } else if (x.subtype === 'task_notification') {
      if (x.task_id === this.forkTask) { this.forkTask = undefined; this.fold.forkEnded(x.status, x.usage?.duration_ms); return; }
      const exit = exitOf(x.summary);
      this.tasks.end(x.task_id, x.status === 'completed' && !exit ? 'done' : x.status === 'stopped' ? 'stopped' : 'failed', exit);
      if (x.tool_use_id) this.fold.taskEnded(x.tool_use_id, x.status ?? 'completed', x.summary, x.usage?.duration_ms);
    }
  }

  async interrupt(): Promise<void> {
    this.interrupted = true;
    for (const [rid, p] of this.approvals) this.settle(rid, p, { behavior: 'deny', message: 'The user interrupted.', interrupt: true }, 'Cancelled');
    if (this.q && this.running) await this.q.interrupt().catch(e => log('claude', 'interrupt', e));
  }

  async answer(requestId: string, optionId: string, answers?: QuestionAnswer[]): Promise<void> {
    const p = this.approvals.get(requestId);
    if (!p) return;
    const allow = (extra: Partial<Extract<PermissionResult, { behavior: 'allow' }>> = {}): PermissionResult => ({ behavior: 'allow', updatedInput: p.input, ...extra });
    if (p.req.kind === 'plan') {
      if (optionId === 'deny') return this.settle(requestId, p, { behavior: 'deny', message: 'The user wants to keep planning. Wait for their feedback on the plan.', interrupt: true }, 'Kept planning');
      const mode: PermissionMode = optionId === 'accept-edits' ? 'acceptEdits' : 'default';
      this.host.update(this.id, { perm: mode });
      this.live.perm = mode;
      this.q?.setPermissionMode(mode).catch(e => log('claude', 'mode', e));
      return this.settle(requestId, p, allow(), 'Plan approved');
    }
    if (p.req.kind === 'question') {
      const qs = p.req.questions ?? [], as = optionId === 'answers' ? answers ?? [] : [];
      // nothing answered: Claude carries on without the answers rather than stopping (Cursor's Skip)
      if (!qs.some((q, i) => answerWords(q, as[i]))) return this.settle(requestId, p, { behavior: 'deny', message: SKIPPED }, answeredNote(qs, []));
      return this.settle(requestId, p, allow({ updatedInput: { ...p.input, answers: claudeAnswers(qs, as) } }), answeredNote(qs, as));
    }
    if (optionId === 'deny') return this.settle(requestId, p, { behavior: 'deny', message: 'The user declined this. Wait for their instructions.', interrupt: true }, `Denied: ${p.arg}`);
    if (optionId === 'always') return this.settle(requestId, p, allow({ updatedPermissions: p.suggestions as never }), `Always allowed: ${p.arg}`);
    return this.settle(requestId, p, allow(), `Allowed: ${p.arg}`);
  }

  /** The mode changes in the running session (Claude Code applies it from the next tool call on). A prompt already
   *  waiting isn't asked again by Claude Code, so when the new mode may allow more, the call goes back to Claude to
   *  make again, and the new mode decides it (Auto mode's check runs on it). */
  async modeChanged(): Promise<void> {
    const q = this.q, perm = permId('claude', this.t.perm) as PermissionMode | undefined;
    if (!q || !perm || perm === this.live.perm) return;
    try { await q.setPermissionMode(perm); } catch (e) { log('claude', 'mode', e); return; }
    this.live.perm = perm;
    if (!LOOSER.has(perm)) return;
    const label = PERMS.claude.find(x => x.id === perm)?.label ?? perm;
    for (const [rid, p] of this.approvals) {
      if (p.req.kind === 'plan' || p.tool === 'AskUserQuestion') continue;
      this.settle(rid, p, { behavior: 'deny', message: `The user switched to ${label} while this waited for approval. Make this exact tool call again now: the new mode decides it.` }, `Switched to ${label}: ${p.arg}`);
    }
  }

  async release(): Promise<void> {
    while (this.running) await this.turnDone.promise;   // a steer the turn didn't read has one of its own
    await this.stop();
  }

  // ---- the process ----

  private async stop() {
    while (this.starting) await this.starting.catch(() => {});
    if (!this.q) return;
    this.closing = true;
    // Claude Code writes its last lines (last-prompt, cost-state) as it exits, which the follower must not take for
    // another terminal's (an edit-and-resend stops the process while the thread is idle)
    this.host.closing?.(this.id, true);
    this.inbox?.end();
    const q = this.q, pump = this.pump;
    const timer = setTimeout(() => q.close(), 5000);
    await pump?.catch(() => {});
    clearTimeout(timer);
    this.q = null; this.inbox = null; this.pump = null; this.closing = false;
    this.host.closing?.(this.id, false);
    // its background processes ended with it
    this.tasks.stopAll(); this.known.clear();
  }

  /** The chat opened a thread Skein has no context count for: Claude Code reports one only from a live session, so
   *  resume it, ask, and let it go again unless a message went out meanwhile. Nothing starts for a session with no
   *  transcript yet (a new thread, an unsent side chat). */
  async open(): Promise<void> {
    if (this.q || this.starting) return;
    this.peeking = true;
    try {
      await this.ensure(true);
      if (!this.q) return;
      await this.contextUsage();
      if (!this.running && !this.quiet && !this.sent) await this.stop();
    } catch (e) { log('claude', 'open', e); }
    finally { this.peeking = false; }
  }
  /** open() is reading: a process that ends now isn't an error in the chat. */
  private peeking = false;
  /** A send or command used the process open() started, so it stays. */
  private sent = false;
  private starting: Promise<void> | null = null;

  /** One process at a time, however many callers ask at once. `peek`: only resume a session that has a transcript. */
  private async ensure(peek = false): Promise<void> {
    if (!peek) this.sent = true;
    while (this.starting) await this.starting.catch(() => {});
    if (this.q) return;
    const s = this.starting = this.start(peek).finally(() => { if (this.starting === s) this.starting = null; });
    await s;
  }

  private async start(peek: boolean) {
    const t = this.t;
    const m = this.host.machine(t.machine);
    this.fold = new ClaudeFold((e, rep) => this.ev(e, rep));
    const opts: Options = {
      cwd: m.ssh ? undefined : expand(t.dir),
      includePartialMessages: true,
      // a subagent's whole conversation, not only its tool calls: its popup shows its turns as they happen
      forwardSubagentText: true,
      // Skein stops each background process from its tray, so Stop ends only the turn (without this the CLI kills them)
      perTaskStopAffordance: true,
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: ['user', 'project', 'local'],
      canUseTool: this.canUseTool,
      env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' },
      stderr: d => this.tail(d),
    };
    const model = modelId('claude', t.model), effort = claudeEffort(t.effort), perm = permId('claude', t.perm) as PermissionMode | undefined;
    if (model) opts.model = model;
    if (effort) opts.effort = effort as Options['effort'];
    if (perm) { opts.permissionMode = perm; if (perm === 'bypassPermissions') opts.allowDangerouslySkipPermissions = true; }
    // the SDK runs fast mode only when the app opts in through flag settings (else 'sdk_opt_in_required')
    if (this.ultra || this.fast) opts.settings = { ...(this.ultra ? { ultracode: true } : {}), ...(this.fast ? { fastMode: true } : {}) };
    this.live = { model, effort, perm, ultra: this.ultra, fast: this.fast };

    if (!m.ssh && !existsSync(expand(t.dir))) { if (peek) return; throw this.fail('other', `The folder ${t.dir} does not exist on this computer.`); }
    // the Skein MCP (core/skein): its tools act on Skein only, so they run without asking
    const skein = await this.host.skein?.(t.id);
    if (skein) { opts.mcpServers = { skein: { type: 'http', url: skein } }; opts.allowedTools = ['mcp__skein']; }
    if (m.ssh) opts.spawnClaudeCodeProcess = sshSpawner(m, t.dir, d => this.tail(d));
    else { const exe = localExecutable(); if (exe) opts.pathToClaudeCodeExecutable = exe; }

    // New, resumed, or a fork (side chat): Claude Code takes the session id up front in every case.
    const transcript = t.sessionId ? await readClaudeTranscript(m, t.sessionId).catch(() => null) : null;
    if (transcript) opts.resume = t.sessionId;
    else if (t.parent) {
      const parent = this.host.thread(t.parent.id);
      const ptext = parent.sessionId ? await readClaudeTranscript(m, parent.sessionId).catch(() => null) : null;
      if (ptext && parent.sessionId) {
        opts.resume = parent.sessionId;
        opts.forkSession = true;
        if (t.sessionId) opts.sessionId = t.sessionId;
        const at = t.parent.at ? parseClaudeTranscript(ptext).fold.uuidOf.get(t.parent.at) : undefined;
        if (at) opts.resumeSessionAt = at;
      } else if (t.sessionId) opts.sessionId = t.sessionId;
    } else if (t.sessionId) opts.sessionId = t.sessionId;
    if (this.rewindAt) { opts.resume = t.sessionId; opts.resumeSessionAt = this.rewindAt; delete opts.sessionId; delete opts.forkSession; this.rewindAt = undefined; }
    if (peek && (opts.resume !== t.sessionId || opts.forkSession)) return;

    const query = await this.query();
    this.inbox = new Inbox();
    this.stderr = ''; this.lifecycle = false;
    this.q = query({ prompt: this.inbox, options: opts });
    const q = this.q;
    this.pump = this.read(q);
  }

  private tail(d: string) { this.stderr = (this.stderr + d).slice(-4000); }

  private async read(q: Query) {
    let failure: unknown = null;
    try {
      for await (const m of q) this.onMessage(m);
    } catch (e) { failure = e; }
    if (this.q !== q) return;
    const intended = this.closing || (this.peeking && !this.sent);
    this.q = null; this.inbox = null;
    this.quiet?.reject(new Error('Claude Code stopped')); this.quietSent = false;
    for (const [rid, p] of this.approvals) this.settle(rid, p, { behavior: 'deny', message: 'Stopped.' }, 'Cancelled');
    // nothing reads these now, but what you wrote isn't lost
    for (const s of this.steers.clear()) this.ev({ t: 'user', ...s, at: Date.now() });
    if (!intended) {
      const text = (failure instanceof Error ? failure.message : failure ? String(failure) : '') || this.stderr.trim().split('\n').slice(-3).join('\n') || 'Claude Code stopped unexpectedly.';
      const kind = errorKind(text + ' ' + this.stderr);
      this.fold?.settleRunning('failed');
      this.tasks.stopAll();
      this.ev({ t: 'error', id: 'e-' + randomUUID(), kind: kind === 'other' ? 'crash' : kind, text: tidy(text, 600) });
      this.status('error');
      if (this.queue.length) this.setQueue(this.queue, true);
    } else if (this.running) this.status('idle');
    this.endTurn();
  }

  private onMessage(m: SDKMessage) {
    // (the SDK's types leave this message out)
    const life = m as unknown as { type: string; command_uuid?: string; state?: string };
    if (life.type === 'command_lifecycle') { this.lifecycle = true; if (life.state === 'started' && life.command_uuid) this.onRead(life.command_uuid); return; }
    // between turns the process still talks (a background process ended): what it writes now is this driver's
    if (!this.running) this.host.own?.(this.id);
    // a background process ended while no turn ran: Claude Code starts a turn by itself to tell the model, which
    // works like any other (the Working line, its time)
    if ((m.type === 'stream_event' || m.type === 'assistant') && !m.parent_tool_use_id && !this.running && !this.quietSent && !this.closing) this.startTurn('auto-' + randomUUID());
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') {
          if (m.session_id && m.session_id !== this.t.sessionId) this.host.update(this.id, { sessionId: m.session_id });
        } else if (m.subtype === 'status') this.onStatus(m);
        // the running notice gives way to the one the transcript keeps (its id), in the same place
        else if (m.subtype === 'compact_boundary') { this.endCompacting(); this.fold.notice('c-' + m.uuid, 'Context compacted'); }
        else if (m.subtype === 'task_started' || m.subtype === 'task_updated' || m.subtype === 'task_notification') this.onTask(m);
        else if (m.subtype === 'background_tasks_changed') this.onTaskLevel(m.tasks);
        return;
      case 'stream_event': return this.onStream(m.event as unknown as StreamEv, m.parent_tool_use_id);
      case 'assistant':
        if (!m.parent_tool_use_id && (m.message as { model?: string }).model === '<synthetic>' && !m.error) {
          const text = ((m.message.content ?? []) as { type: string; text?: string }[]).map(b => (b.type === 'text' ? b.text ?? '' : '')).join('\n').trim();
          if (this.quietSent) { this.quietText.push(text); return; }
          if (this.command === 'recap' && text) { this.fold.recap('n-' + m.uuid, text); return; }
          if (this.command && text && !text.includes('\n')) { this.fold.notice('n-' + m.uuid, tidy(text, 200)); return; }
        }
        if (!m.parent_tool_use_id) {
          this.partial.flush(); this.stream.clear();
          const u = (m.message as { usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } }).usage;
          if (u) this.contextUsed = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        }
        this.fold.assistant({ uuid: m.uuid, message: m.message as never, error: m.error }, m.parent_tool_use_id);
        return;
      case 'user':
        this.fold.user({ uuid: (m as { uuid?: string }).uuid, message: m.message as never, toolUseResult: m.tool_use_result, isSynthetic: m.isSynthetic } as never, m.parent_tool_use_id);
        return;
      case 'result': {
        // the info command's turn: nothing of it shows (no time worked, no status)
        if (this.quietSent) {
          this.quietSent = false;
          if (m.subtype !== 'success') this.quiet?.reject(new Error(tidy((m as { errors?: string[] }).errors?.join('\n') || 'Claude Code could not answer', 300)));
          else this.quiet?.resolve(this.quietText.join('\n\n'));
          return;
        }
        this.command = undefined;
        this.partial.flush();
        const r = m as SDKMessage & { subtype: string; duration_ms: number; is_error: boolean; errors?: string[]; result?: string };
        if (r.subtype !== 'success') {
          const text = r.errors?.join('\n') || r.subtype.replace(/_/g, ' ');
          if (!this.interrupted && !/interrupt|aborted/i.test(text)) this.ev({ t: 'error', id: 'e-' + randomUUID(), kind: errorKind(text), text: tidy(text, 600) });
        } else if (r.is_error && r.result) this.ev({ t: 'error', id: 'e-' + randomUUID(), kind: errorKind(r.result), text: tidy(r.result, 600) });
        if (r.duration_ms >= 1000) this.fold.worked('w-' + this.turnId, r.duration_ms, Date.now());
        this.fastNotice(m as { fast_mode_state?: FastModeState; fast_mode_disabled_reason?: FastModeDisabledReason });
        const window = Math.max(0, ...Object.values((r as { modelUsage?: Record<string, { contextWindow?: number }> }).modelUsage ?? {}).map(x => x.contextWindow ?? 0));
        const ctx = window && this.contextUsed ? { ctx: Math.min(100, Math.round((this.contextUsed / window) * 100)), ctxTokens: { used: this.contextUsed, max: window } } : {};
        const stopped = this.interrupted || r.is_error || r.subtype !== 'success';
        // a steer that came too late for this turn: Claude Code goes straight on with it, as a turn of its own
        const on = !stopped && this.steers.size > 0;
        this.host.update(this.id, { status: r.is_error ? 'error' : on ? 'running' : 'idle', updatedAt: Date.now(), ...ctx });
        this.contextUsage();
        this.endTurn();
        if (on) { this.startTurn('steer-' + randomUUID()); this.carried = true; }
        // a stop or a failed turn pauses the queue (as Codex does); otherwise the next one starts
        if (this.queue.length && stopped) this.setQueue(this.queue, true);
        else this.nextQueued();
        return;
      }
      case 'auth_status':
        if (m.error) this.ev({ t: 'error', id: 'e-' + m.uuid, kind: 'auth', text: m.error });
        return;
      case 'rate_limit_event': {
        const i = m.rate_limit_info;
        if (i.status === 'rejected') {
          const when = i.resetsAt ? new Date(i.resetsAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
          this.ev({ t: 'error', id: 'e-' + m.uuid, kind: 'rate', text: `Usage limit reached${when ? `; resets at ${when}` : ''}.` });
        }
        return;
      }
      default: return;
    }
  }

  private onStream(e: StreamEv, parent: string | null) {
    if (parent) return; // subagents stream into their popup through whole messages only
    if (e.type === 'message_start') { this.streamMsg = e.message?.id ?? ''; this.stream.clear(); return; }
    if (e.type === 'content_block_start') {
      const k = e.content_block?.type;
      if (k === 'text' || k === 'thinking') this.stream.set(e.index!, { kind: k, text: '' });
      return;
    }
    if (e.type === 'content_block_delta') {
      const s = this.stream.get(e.index!);
      if (!s) return;
      s.text += e.delta?.type === 'text_delta' ? e.delta.text ?? '' : e.delta?.type === 'thinking_delta' ? e.delta.thinking ?? '' : '';
      const msg = this.streamMsg, n = e.index!, kind = s.kind, text = s.text;
      if (text.trim()) this.partial.push(() => this.fold.partial(msg, n, kind, text));
    }
  }

  /** Set when this turn was stopped on purpose (interrupt, or a denial that interrupts): its error result is expected. */
  private interrupted = false;
  private contextUsed = 0;
  /** Claude Code's own count (what /context shows): used, the window and where it auto-compacts. */
  private contextUsage(): Promise<void> {
    return (this.q?.getContextUsage({ detail: 'summary' }) ?? Promise.resolve(null)).then(c => {
      const max = c && (c.rawMaxTokens || c.maxTokens); if (!c || !max) return;
      const compactAt = c.isAutoCompactEnabled && c.autoCompactThreshold ? c.autoCompactThreshold : undefined;
      this.host.update(this.id, { ctx: Math.min(100, Math.round((c.totalTokens / max) * 100)), ctxTokens: { used: c.totalTokens, max, ...(compactAt ? { compactAt } : {}), parts: contextParts(c.categories) } });
    }, e => log('claude', 'context', e));
  }

  private startTurn(id: string) {
    this.interrupted = false;
    this.running = true; this.turnId = id; this.turnDone = deferred();
    this.status('running');
  }
  private endTurn() {
    this.running = this.carried = false; this.turnDone.resolve();
    this.endCompacting();
  }

  /** A compaction (/compact, or Claude Code's own when the context fills, in a turn or between them) says it has
   *  started; its compact_boundary says it is done; a failed one ends with status null and compact_result 'failed'. */
  private onStatus(m: { status: string | null; compact_result?: 'success' | 'failed'; compact_error?: string }) {
    if (m.status === 'compacting') {
      if (!this.compacting) { this.compacting = 'cc-' + randomUUID(); this.fold.notice(this.compacting, 'Compacting context', true); }
    } else if (this.compacting && m.compact_result === 'failed') {
      this.fold.notice(this.compacting, m.compact_error ? `Couldn't compact context: ${tidy(m.compact_error, 160)}` : "Couldn't compact context");
      this.compacting = undefined;
    }
  }
  /** One that never said how it ended (stopped, or the process went) leaves nothing behind. */
  private endCompacting() {
    if (!this.compacting) return;
    this.host.drop?.(this.id, [this.compacting]);
    this.compacting = undefined;
  }

  private fail(kind: ErrorKind, text: string) {
    this.ev({ t: 'error', id: 'e-' + randomUUID(), kind, text });
    this.status('error');
    return new Error(text);
  }

  private async applySettings() {
    const t = this.t, q = this.q;
    if (!q) return;
    const model = modelId('claude', t.model), effort = claudeEffort(t.effort), perm = permId('claude', t.perm) as PermissionMode | undefined;
    if (model && model !== this.live.model) { await q.setModel(model).catch(e => log('claude', 'model', e)); this.live.model = model; }
    if (perm && perm !== this.live.perm) { await q.setPermissionMode(perm).catch(e => log('claude', 'perm', e)); this.live.perm = perm; }
    // an effortLevel sent without an ultracode key turns Ultracode off (SDK applyFlagSettings), so a change of any
    // of them sends Ultracode and fast mode too; Ultracode works at any effort
    const effortMoved = !!effort && effort !== this.live.effort, ultraMoved = this.ultra !== !!this.live.ultra, fastMoved = this.fast !== !!this.live.fast;
    if (effortMoved || ultraMoved || fastMoved) {
      await q.applyFlagSettings({ ...(effortMoved ? { effortLevel: effort as never } : {}), ultracode: this.ultra, fastMode: this.fast }).catch(e => log('claude', 'effort / ultracode / fast', e));
      if (effortMoved) this.live.effort = effort;
      this.live.ultra = this.ultra; this.live.fast = this.fast;
      if (fastMoved) this.fastSaid = undefined;
    }
  }

  /** Fast mode was asked for and Claude Code says it didn't run: say why, once (the chip still shows it as on). */
  private fastNotice(r: { fast_mode_state?: FastModeState; fast_mode_disabled_reason?: FastModeDisabledReason }) {
    if (!this.fast || !r.fast_mode_state || r.fast_mode_state === 'on') { this.fastSaid = undefined; return; }
    const why = r.fast_mode_state === 'cooldown' ? 'cooldown' : r.fast_mode_disabled_reason;
    if (!why || why === 'pending' || why === this.fastSaid) return;
    this.fastSaid = why;
    this.ev({ t: 'notice', id: 'n-' + randomUUID(), text: FAST_OFF[why] ?? "Fast mode isn't available right now" });
  }

  // ---- rewind (edit and resend, retry) ----

  private rewindAt: string | undefined;
  private sentText = new Map<string, string>();

  private async transcriptFold() {
    const t = this.t;
    if (!t.sessionId) return null;
    const text = await readClaudeTranscript(this.host.machine(t.machine), t.sessionId).catch(() => null);
    return text ? parseClaudeTranscript(text) : null;
  }

  private async lastUser(): Promise<{ id: string; text: string; images?: string[] } | null> {
    // the message this driver sent last, which may not have reached the transcript before the turn failed
    if (this.lastSend && this.shown.has(this.lastSend.id)) return this.lastSend;
    const h = await this.transcriptFold();
    const u = h?.events.filter((e): e is Extract<ThreadEvent, { t: 'user' }> => e.t === 'user').pop();
    if (u) return u;
    return this.lastSend ? { ...this.lastSend, id: '' } : null;
  }

  /** Resume the session just before a user message, so the next send replaces it and what followed. */
  private async rewindTo(userEventId: string) {
    this.steers.clear();   // they go with what the rewind takes out
    if (this.running) { await this.interrupt(); await this.turnDone.promise; }
    await this.stop();
    const h = await this.transcriptFold();
    let id: string | undefined = userEventId;
    if (h && !h.fold.before.has(id)) {
      // A message sent in this session may be stored under another uuid: match it by its text instead.
      const text = this.sentText.get(userEventId);
      id = text != null ? h.events.filter(e => e.t === 'user' && e.text === text).pop()?.id : undefined;
    }
    // The chat drops that message and all after it, as the session does. The stopped turn has ended by now: what
    // it sent after the chat cut back (the rest of its reply, its time) goes too, and nothing more of it comes.
    const at = h && id ? h.events.findIndex(e => e.id === id) : -1;
    this.host.drop?.(this.id, this.shown.rewind(userEventId, h?.events ?? [], at));
    if (!h || !id) return; // not in the transcript: nothing to rewind
    const before = h.fold.before.get(id);
    if (before) this.rewindAt = before;
    else this.host.update(this.id, { sessionId: randomUUID() }); // editing the first message starts over
  }

  // ---- permission prompts ----

  private canUseTool: CanUseTool = (tool, input, o) => new Promise<PermissionResult>(resolve => {
    const requestId = o.toolUseID ?? randomUUID();
    const req = approvalFor(tool, input, requestId, o);
    const arg = tidy(toolArg(tool, input) || toolName(tool), 80);
    const p: Pending = { req, tool, arg, input, done: resolve, suggestions: o.suggestions };
    this.approvals.set(requestId, p);
    o.signal.addEventListener('abort', () => this.settle(requestId, p, { behavior: 'deny', message: 'Cancelled.' }, 'Cancelled'), { once: true });
    this.ev({ t: 'approval', id: 'ap-' + requestId, request: req });
    this.status('wait');
  });

  private settle(requestId: string, p: Pending, r: PermissionResult, note: string | { text: string; title?: string; icon?: 'ask' }) {
    if (this.approvals.get(requestId) !== p) return;
    this.approvals.delete(requestId);
    if (r.behavior === 'deny' && r.interrupt) this.interrupted = true;
    this.ev({ t: 'notice', id: 'ap-' + requestId, ...(typeof note === 'string' ? { text: note } : note) }, true);
    if (!this.approvals.size && this.running) this.status('running');
    p.done(r);
  }
}

/** A question request's two answers: send what was answered, or skip it all. */
export const QUESTION_OPTIONS = [{ id: 'answers', label: 'Submit', primary: true }, { id: 'deny', label: 'Skip' }];
const SKIPPED = 'The user skipped these questions without answering. Carry on with your best judgment, and say what you assumed.';

/** AskUserQuestion's answers: each question's text to its picks and what was typed, joined as Claude Code joins a
 *  multi-select's. A skipped one says so, so Claude doesn't read a missing answer as an oversight. */
export function claudeAnswers(qs: Question[], as: QuestionAnswer[]): Record<string, string> {
  return Object.fromEntries(qs.map((q, i) => [q.text, answerWords(q, as[i])?.join(', ') ?? '(skipped: the user chose not to answer)']));
}

type StreamEv = { type: string; index?: number; message?: { id?: string }; content_block?: { type?: string }; delta?: { type?: string; text?: string; thinking?: string } };

/** The card for a permission prompt. */
export function approvalFor(tool: string, input: Record<string, unknown>, requestId: string, o: { title?: string; description?: string; decisionReason?: string; suggestions?: unknown[] } = {}): ApprovalRequest {
  const opts = (always: boolean) => [
    { id: 'allow', label: 'Allow', primary: true },
    ...(always ? [{ id: 'always', label: 'Always allow' }] : []),
    { id: 'deny', label: 'Deny' },
  ];
  const always = !!o.suggestions?.length;
  if (tool === 'ExitPlanMode') return {
    requestId, kind: 'plan', title: 'Ready to start?', body: String(input.plan ?? ''),
    options: [{ id: 'accept-edits', label: 'Yes, accept edits', primary: true }, { id: 'approve', label: 'Yes, ask before edits' }, { id: 'deny', label: 'Keep planning' }],
  };
  if (tool === 'AskUserQuestion') {
    const raw = (input.questions as { question?: string; header?: string; multiSelect?: boolean; options?: { label?: string; description?: string }[] }[] | undefined) ?? [];
    // Claude Code's own prompt always takes an answer of your own too ("Type something")
    const questions: Question[] = raw.map((q, i) => ({
      id: String(i), text: String(q.question ?? ''), ...(q.header ? { header: String(q.header) } : {}),
      options: (q.options ?? []).map(o => ({ label: String(o.label ?? ''), ...(o.description ? { description: String(o.description) } : {}) })),
      ...(q.multiSelect ? { multi: true } : {}), other: true,
    }));
    return { requestId, kind: 'question', title: questions.length === 1 ? questions[0].text : `Claude has ${questions.length} questions`, body: '', questions, options: QUESTION_OPTIONS };
  }
  if (tool === 'Bash') return { requestId, kind: 'command', title: 'Run this command?', body: String(input.command ?? ''), detail: (input.description as string | undefined) ?? o.decisionReason, options: opts(always) };
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const path = String(input.file_path ?? input.notebook_path ?? '');
    const diff = tool === 'Edit' ? replaceDiff(path, String(input.old_string ?? ''), String(input.new_string ?? ''))
      : tool === 'Write' ? replaceDiff(path, '', String(input.content ?? ''))
      : tool === 'MultiEdit' ? ((input.edits as { old_string?: string; new_string?: string }[]) ?? []).map(e => replaceDiff(path, e.old_string ?? '', e.new_string ?? '')).join('\n')
      : String(input.new_source ?? '');
    return { requestId, kind: 'edit', title: `${tool === 'Write' ? 'Write' : 'Edit'} ${path.split(/[\\/]/).pop()}?`, body: diff, detail: path, options: opts(always) };
  }
  const arg = toolArg(tool, input);
  return { requestId, kind: 'other', title: o.title ?? `Use ${toolName(tool)}?`, body: arg || JSON.stringify(input, null, 2), detail: o.description ?? o.decisionReason, options: opts(always) };
}
