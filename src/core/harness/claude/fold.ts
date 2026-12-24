// Folds Claude Code messages into ThreadEvents. The transcript (~/.claude/projects/.../<id>.jsonl) and the
// Agent SDK stream carry the same Anthropic-format messages, so history and the live driver share this,
// and an event has the same id from either source:
//   user        the transcript entry's uuid
//   text        `${message.id}:${n}` where n is the block's index in the API message
//   thinking    same as text
//   tool, edit, todo, sub   the tool_use id
//   a subagent's prompt      `p-${tool_use id}` (the first message of its own transcript)
import { dur as fmtDur } from '../../../shared/duration';
import { commandKind } from '../../../shared/commands';
import { EFFORTS } from '../../../shared/models';
import type { StepKind, ThreadEvent } from '../../../shared/types';
import { clip, countDiff, errorKind, paramsOf, replaceDiff, textOf, tidy } from '../common';
import { exitOf } from '../tasks';

type Block = { type: string; [k: string]: unknown };
type Emit = (e: ThreadEvent, replace: boolean) => void;
type ToolEvent = Extract<ThreadEvent, { t: 'tool' | 'edit' | 'todo' | 'sub' }>;
type SubEvent = Extract<ThreadEvent, { t: 'sub' }> & { events?: ThreadEvent[] };

export interface AssistantIn {
  uuid?: string;
  /** a transcript line's time (history); a live message has none */
  timestamp?: string;
  message: { id?: string; content?: unknown; model?: string };
  isApiErrorMessage?: boolean;
  error?: string;
}
export interface UserIn {
  uuid?: string;
  timestamp?: string;
  parentUuid?: string | null;
  message: { content?: unknown };
  /** Read in the middle of a turn: the id it was sent with (see steerOf). */
  steer?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isVisibleInTranscriptOnly?: boolean;
  isSynthetic?: boolean;
  toolUseResult?: unknown;
  /** What wrote the entry: 'sdk-ts' is Skein's chat (the Agent SDK); 'cli' is Claude Code's own terminal. */
  entrypoint?: string;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SUB_TOOLS = new Set(['Task', 'Agent']);
const INTERRUPTED = /^\[Request interrupted by user/;

/** Text the harness injects into the user's turn (reminders, hook output, command wrappers), not typed by them. */
export function userText(raw: string): string | null {
  const cmd = raw.match(/<command-name>([^<]*)<\/command-name>/);
  if (cmd) {
    const args = raw.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim();
    return (cmd[1].trim().startsWith('/') ? cmd[1].trim() : '/' + cmd[1].trim()) + (args ? ' ' + args : '');
  }
  // a ! line run in the terminal's shell mode: what was run, as typed
  const bash = raw.match(/^\s*<bash-input>([\s\S]*?)<\/bash-input>/)?.[1]?.trim();
  if (bash) return '!' + bash;
  const t = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!t || /^<(local-command-|command-|bash-|user-memory-input|task-notification)/.test(t) || /^Caveat: /.test(t)) return null;
  return t;
}

/** A command Claude Code runs itself (`<command-name>`), as typed: '/model sonnet'. */
function typedCommand(raw: string): string | null {
  const name = raw.match(/<command-name>([^<]*)<\/command-name>/)?.[1]?.trim();
  if (!name) return null;
  const args = raw.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim();
  return (name.startsWith('/') ? name : '/' + name) + (args ? ' ' + args : '');
}

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
/** A skill Claude Code runs as an agent of its own (/code-review), from what the terminal printed when it started it in
 *  the background: its agentId. */
export function forkedLaunch(raw: string): string | null {
  const j = /<forked-skill-launch>([\s\S]*?)<\/forked-skill-launch>/.exec(raw)?.[1];
  if (!j) return null;
  try { const a = (JSON.parse(j) as { agentId?: unknown }).agentId; return typeof a === 'string' ? a : null; } catch { return null; }
}

/** The parent_tool_use_id of a forked skill's messages ('forked-command-code-review'): no tool call started it. */
const FORKED = 'forked-command-';
/** The id of a forked skill's subagent row: after the message that ran it. */
export const forkId = (userId: string) => `skill-${userId}`;

/** What a local command printed, from its `<local-command-stdout>` (the terminal's colours taken out). */
export function localOutput(raw: string): string | null {
  const out = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(raw)?.[1];
  return out == null ? null : out.replace(ANSI, '').trim();
}

/** A model or effort change Claude Code made from its terminal, from what it printed: ['Model', 'Sonnet 5.5']. */
export function settingOf(text: string): [string, string] | null {
  const m = /^Set model to `?([^`\n]+?)`?(?= and saved|\s*\(|\s*$)/.exec(text);
  if (m) return ['Model', m[1].trim()];
  const e = /^Set effort level to ([\w-]+)/.exec(text);
  if (e) return ['Effort', EFFORTS.find(x => x.id === e[1].toLowerCase())?.label ?? e[1]];
  return null;
}

/** The one-line argument a tool row shows. */
export function toolArg(name: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  switch (name) {
    case 'Bash': return s('command');
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return s('file_path') || s('notebook_path');
    case 'Grep': return s('pattern') + (s('path') ? `  ${s('path')}` : '');
    case 'Glob': return s('pattern');
    case 'WebFetch': return s('url');
    case 'WebSearch': return s('query');
    case 'Skill': return s('skill') || s('command');
    default: {
      const first = Object.values(input).find(v => typeof v === 'string') as string | undefined;
      return tidy(first ?? JSON.stringify(input), 200);
    }
  }
}

/** A friendlier tool name: mcp__server__tool reads as "server: tool". */
/** Claude Code names each kind of step as its own tool. */
export const stepKind = (name: string): StepKind =>
  name === 'Read' || name === 'NotebookRead' ? 'read' : name === 'Grep' || name === 'Glob' ? 'search' : name === 'LS' ? 'list'
    : name === 'Bash' || name === 'BashOutput' || name === 'KillShell' ? 'command' : name === 'WebFetch' || name === 'WebSearch' ? 'web'
      : name.startsWith('mcp__') ? 'mcp' : 'other';

export const toolName = (name: string) => {
  const m = name.match(/^mcp__(.+?)__(.+)$/);
  return m ? `${m[1].replace(/_/g, ' ')}: ${m[2].replace(/_/g, ' ')}` : name;
};

function editOf(id: string, name: string, input: Record<string, unknown>): Extract<ThreadEvent, { t: 'edit' }> {
  const path = String(input.file_path ?? input.notebook_path ?? '');
  let diff = '';
  if (name === 'Edit') diff = replaceDiff(path, String(input.old_string ?? ''), String(input.new_string ?? ''));
  else if (name === 'MultiEdit' && Array.isArray(input.edits)) diff = (input.edits as { old_string?: string; new_string?: string }[]).map(e => replaceDiff(path, e.old_string ?? '', e.new_string ?? '')).join('\n');
  else if (name === 'Write') diff = replaceDiff(path, '', String(input.content ?? ''));
  else if (name === 'NotebookEdit') diff = replaceDiff(path, '', String(input.new_source ?? ''));
  return { t: 'edit', id, path, ...countDiff(diff), diff: clip(diff, 20000), status: 'running' };
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(c => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image]' : c?.type === 'tool_reference' && c.tool_name ? String(c.tool_name) : '')).filter(Boolean).join('\n');
  return '';
}

const dataUrl = (b: Block): string | null => {
  const src = b.source as { type?: string; media_type?: string; data?: string; url?: string } | undefined;
  if (src?.type === 'base64' && src.data) return `data:${src.media_type ?? 'image/png'};base64,${src.data}`;
  if (src?.type === 'url' && src.url) return src.url;
  return null;
};

/** What the user typed in this message, 'interrupted' for the interrupt marker, or null for tool results and injected text. */
export function promptOf(m: UserIn): { text: string; images: string[] } | 'interrupted' | null {
  if (m.isMeta || m.isSynthetic || m.isCompactSummary || m.isVisibleInTranscriptOnly) return null;
  const content = m.message.content;
  const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? (content as Block[]) : [];
  if (blocks.some(b => b.type === 'tool_result')) return null;
  const raw = blocks.filter(b => b.type === 'text').map(b => String(b.text)).join('\n');
  if (INTERRUPTED.test(raw.trim())) return 'interrupted';
  const text = userText(raw);
  const images = blocks.filter(b => b.type === 'image').map(dataUrl).filter((x): x is string => !!x);
  if (text == null && !images.length) return null;
  return { text: text ?? '', images };
}

/** A message Claude Code read in the middle of a turn (yours, or its own word that a background task ended). It keeps
 *  these as a `queued_command` attachment, not a user entry: this is the user entry it would have been. */
export function steerOf(e: Record<string, unknown>): UserIn | null {
  const a = e.type === 'attachment' ? e.attachment as { type?: string; prompt?: unknown; source_uuid?: string; isMeta?: boolean } | undefined : undefined;
  if (a?.type !== 'queued_command' || a.prompt == null) return null;
  return { uuid: e.uuid as string, parentUuid: e.parentUuid as string | null, timestamp: e.timestamp as string, message: { content: a.prompt }, steer: a.source_uuid ?? String(e.uuid), ...(a.isMeta ? { isMeta: true } : {}) };
}

/** Whether an entry was written by Claude Code's own terminal (or another front end), not Skein's chat. Entries
 *  without one (older Claude Code) count as the chat's. */
const isTerminal = (entrypoint?: string) => !!entrypoint && !entrypoint.startsWith('sdk');

/** The id of a subagent's prompt event (see the constructor's promptId). */
export const subPromptId = (toolId: string) => `p-${toolId}`;

/** What a <task-notification> message (a background subagent or command ended) says. */
function taskNotification(blocks: Block[]): { toolId?: string; taskId?: string; status: string; ms?: number; summary?: string } | null {
  const raw = blocks.filter(b => b.type === 'text').map(b => String(b.text)).join('\n');
  if (!raw.trimStart().startsWith('<task-notification>')) return null;
  const tag = (n: string) => raw.match(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`))?.[1]?.trim();
  const toolId = tag('tool-use-id'), taskId = tag('task-id'), status = tag('status'), ms = Number(tag('duration_ms'));
  const summary = tag('summary');
  return (toolId || taskId) && status ? { ...(toolId ? { toolId } : {}), ...(taskId ? { taskId } : {}), status, ...(Number.isFinite(ms) ? { ms } : {}), ...(summary ? { summary } : {}) } : null;
}


export class ClaudeFold {
  /** Event id → the transcript uuid that ends it. Side chats fork there; edits rewind to before a user event. */
  readonly uuidOf = new Map<string, string>();
  /** User event id → the uuid of the entry before it (where an edit-and-resend resumes). */
  readonly before = new Map<string, string | null>();
  private blocks = new Map<string, number>();
  private tools = new Map<string, ToolEvent>();
  private subs = new Map<string, { ev: SubEvent; fold: ClaudeFold; started: number }>();
  private last: string | null = null;
  /** The last prompt was an info or notice command (shared/commands COMMAND_KIND). */
  command: 'info' | 'notice' | undefined;
  /** The last command was typed in Claude Code's own terminal, not sent from the chat: only what it changed in the
   *  thread (its model or effort) shows in the chat. */
  private term = false;
  /** The last command's name ('recap'), while its answer may still come. */
  private named: string | undefined;
  /** A local command's caveat came just before: the command after it is one Claude Code runs itself. */
  private caveat = false;
  /** The settings notice the terminal's commands last wrote, while nothing has followed it. */
  private setting: { id: string; parts: Map<string, string> } | null = null;
  /** The forked skill (/code-review) of the last command, while its agent's row may still change. */
  private fork: { id: string; at: number; agent?: string; ended?: boolean } | null = null;
  private lastPut: string | null = null;

  /** promptId: this fold reads a subagent's transcript, whose first prompt is the task it was given: that event
   *  takes this id, so the prompt shown when it started (live) and the one read back (history) are one event. */
  constructor(private emit: Emit, private now: () => number = Date.now, private promptId?: string) {}

  assistant(m: AssistantIn, parentTool?: string | null) {
    if (parentTool?.startsWith(FORKED)) parentTool = this.forkFor(parentTool);
    if (parentTool) {
      const s = this.subs.get(parentTool), model = m.message.model;
      if (s && model && model !== '<synthetic>' && s.ev.model !== model) this.update(parentTool, { model } as Partial<SubEvent>);
      return this.toSub(parentTool, f => f.assistant(m));
    }
    const msgId = m.message.id ?? m.uuid ?? 'm' + this.now();
    const content = Array.isArray(m.message.content) ? (m.message.content as Block[]) : [];
    if (m.isApiErrorMessage || m.error) {
      const text = textOf(content) || m.error || 'The request failed.';
      this.put({ t: 'error', id: m.uuid ?? msgId, kind: errorKind(text, m.error), text }, m.uuid);
      return;
    }
    for (const b of content) {
      const n = this.blocks.get(msgId) ?? 0;
      this.blocks.set(msgId, n + 1);
      const id = `${msgId}:${n}`;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) this.put({ t: 'text', id, text: b.text }, m.uuid);
      else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) this.put({ t: 'thinking', id, text: b.thinking }, m.uuid);
      else if (b.type === 'tool_use' || b.type === 'server_tool_use' || b.type === 'mcp_tool_use') this.toolUse(String(b.id), String(b.name), (b.input ?? {}) as Record<string, unknown>, m.uuid, this.at(m));
    }
  }

  /** Streaming: the text or thinking of block n of message msgId so far. */
  partial(msgId: string, n: number, kind: 'text' | 'thinking', text: string) {
    const id = `${msgId}:${n}`;
    if (kind === 'text') this.put({ t: 'text', id, text, streaming: true }); else this.put({ t: 'thinking', id, text });
  }

  user(m: UserIn, parentTool?: string | null) {
    if (parentTool?.startsWith(FORKED)) parentTool = this.forkFor(parentTool);
    if (parentTool) return this.toSub(parentTool, f => f.user(m));
    const content = m.message.content;
    const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? (content as Block[]) : [];
    const results = blocks.filter(b => b.type === 'tool_result');
    for (const r of results) this.toolResult(String(r.tool_use_id), r.content, !!r.is_error, m.toolUseResult, m.uuid, this.at(m));
    if (results.length || m.isMeta || m.isSynthetic || m.isCompactSummary || m.isVisibleInTranscriptOnly) {
      if (m.isMeta && blocks.some(b => b.type === 'text' && String(b.text).includes('<local-command-caveat>'))) this.caveat = true;
      if (m.uuid) this.last = m.uuid;
      return;
    }
    const raw = blocks.filter(b => b.type === 'text').map(b => String(b.text)).join('\n');
    const out = localOutput(raw);
    if (out != null) { this.said('lc-' + (m.uuid ?? this.now()), out); if (m.uuid) this.last = m.uuid; return; }
    const note = taskNotification(blocks);
    if (note) {
      if (note.toolId) this.taskEnded(note.toolId, note.status, note.summary, note.ms);
      else if (note.taskId && this.fork?.agent === note.taskId) this.forkEnded(note.status, note.ms, this.at(m));
      if (m.uuid) this.last = m.uuid; return;
    }
    const p = promptOf(m);
    if (p === 'interrupted') { this.put({ t: 'interrupted', id: m.uuid ?? 'i' + this.now() }, m.uuid); return; }
    if (!p) { if (m.uuid) this.last = m.uuid; return; }
    // an info command (/context) shows nothing; one that changes the thread (/compact) only its notice; a local
    // command typed in the terminal stays there
    const local = this.caveat && !!typedCommand(raw);
    // a skill Claude Code ran as a local command (no <command-name>): one it runs as an agent of its own (/code-review)
    const forked = this.caveat && !local && !p.images.length && /^\/[\w:-]+(\s|$)/.test(p.text);
    this.caveat = false;
    this.fork = null;
    this.command = p.images.length ? undefined : commandKind('claude', p.text);
    this.named = typedCommand(raw)?.slice(1).split(' ')[0];
    this.term = local && isTerminal(m.entrypoint);
    if (this.command || this.term) { if (m.uuid) this.last = m.uuid; return; }
    const id = this.promptId ?? m.steer ?? m.uuid ?? 'u' + this.now();
    this.promptId = undefined;
    this.before.set(id, m.parentUuid ?? this.last);
    this.put({ t: 'user', id, text: p.text, ...(p.images.length ? { images: p.images } : {}), ...(m.steer ? { steer: true as const } : {}) }, m.uuid);
    if (forked) this.forkStarted(forkId(id), 'general-purpose', p.text, undefined, this.at(m));
  }

  /** A skill Claude Code runs as an agent of its own (/code-review: a "forked" skill): its row, as a subagent's, that
   *  its turns fill. No tool call starts it; its messages name `forked-command-<name>` as their parent. */
  forkStarted(id: string, name: string, task: string, agent?: string, at = this.now()) {
    if (this.fork?.id === id) { if (agent && !this.fork.agent) { this.fork.agent = agent; this.update(id, { agent } as Partial<SubEvent>); } return; }
    this.fork = { id, at, ...(agent ? { agent } : {}) };
    const ev: SubEvent = { t: 'sub', id, name, task, status: 'running', events: [], ...(agent ? { agent } : {}) };
    this.subs.set(id, { ev, started: at, fold: new ClaudeFold((se, rep) => this.subEvent(id, se, rep), this.now, subPromptId(id)) });
    this.tools.set(id, ev);
    this.put(ev);
  }
  /** The terminal sent the forked skill's agent to the background ("Running in the background as @code-review"): its
   *  row stays running until the task notification with this agentId. */
  forkLaunched(agent: string) { if (this.fork && !this.fork.ended) this.forkStarted(this.fork.id, '', '', agent); }
  /** A new message of yours: a forked skill's messages after it belong to its own row. */
  newPrompt() { this.fork = null; }
  /** The forked skill's agent ended: how, and how long it ran. */
  forkEnded(status = 'completed', ms?: number, at = this.now()) {
    const f = this.fork;
    if (!f || f.ended) return;
    f.ended = true;
    const run = ms && ms > 0 ? ms : at - f.at;
    this.update(f.id, { status: status === 'completed' ? 'done' : 'failed', ...(run >= 1000 ? { dur: fmtDur(run) } : {}) } as Partial<SubEvent>);
  }
  /** The row a forked skill's message belongs to: the one started for it, else one started now. */
  private forkFor(parent: string): string {
    if (!this.fork) this.forkStarted(forkId(parent), 'general-purpose', '/' + parent.slice(FORKED.length));
    return this.fork!.id;
  }

  /** /recap's answer: the whole of it, as a titled block (not a reply, and not cut to a line). */
  recap(id: string, text: string) { this.put({ t: 'notice', id, text, title: 'Recap', icon: 'clock' }); }
  notice(id: string, text: string, live?: boolean) { this.put({ t: 'notice', id, text, ...(live ? { live } : {}) }); }
  /** A command Claude Code ran itself, kept as a system `local_command` entry (no message of yours is shown). */
  localCommand(raw: string, entrypoint?: string) {
    const typed = typedCommand(raw); if (!typed) return;
    this.caveat = false;
    this.command = commandKind('claude', typed);
    this.named = typed.slice(1).split(' ')[0];
    this.term = isTerminal(entrypoint);
  }
  /** What a local command printed (Claude Code answered it, not the model): nothing for an info command, whose
   *  answer was its popup, or a notice command (/compact), which leaves its own line; otherwise a line is a notice
   *  and more than a line reads as a reply. One typed in the terminal was answered there: only a model or effort
   *  change shows, as the line the chat's own pickers leave. */
  said(id: string, text: string, at?: number) {
    text = text.replace(ANSI, '').trim();
    // what a forked skill's agent found ends its row; when the terminal sent it to the background, its row says so
    if (this.fork && !this.fork.ended && !this.fork.agent) this.forkEnded('completed', undefined, at);
    // a recap is part of the conversation, wherever it was asked for
    if (this.named === 'recap') { if (text) this.recap(id, text); return; }
    if (this.term) { const s = settingOf(text); if (s) this.changed(id, s); return; }
    if (this.command || !text) return;
    if (text.includes('\n')) this.put({ t: 'text', id, text }); else this.notice(id, tidy(text, 200));
  }
  /** One "Model: X · Effort: Y" line for changes made one after another (as SettingsNotices does for the chat). */
  private changed(id: string, [k, v]: [string, string]) {
    const open = this.setting && this.lastPut === this.setting.id ? this.setting : null;
    const s = open ?? { id: 'set-' + id, parts: new Map<string, string>() };
    s.parts.delete(k); s.parts.set(k, v);
    this.setting = s;
    const text = ['Model', 'Effort'].filter(x => s.parts.has(x)).map(x => `${x}: ${s.parts.get(x)}`).join(' · ');
    this.put({ t: 'notice', id: s.id, text, icon: 'sliders' });
  }
  worked(id: string, ms: number, end?: number) { this.put({ t: 'worked', id, ms, ...(end != null ? { end } : {}) }); }
  error(id: string, kind: ErrorKindArg, text: string) { this.put({ t: 'error', id, kind, text }); }

  /** Mark every running tool as failed (the process died) or done (an interrupt). */
  settleRunning(status: 'failed' | 'done') {
    for (const e of this.tools.values()) if ('status' in e && e.status === 'running') this.update(e.id, { status } as Partial<ToolEvent>);
  }

  get lastUuid() { return this.last; }
  /** The command a Bash call ran (the tray shows its summary, and the command in its output view). */
  commandOf(toolId: string): string | undefined { const e = this.tools.get(toolId); return e?.t === 'tool' && e.kind === 'command' ? e.arg : undefined; }
  /** When a message happened: its transcript time, else now. */
  private at(m: { timestamp?: string }) { const t = m.timestamp ? Date.parse(m.timestamp) : NaN; return Number.isNaN(t) ? this.now() : t; }

  /** A background subagent or command ended (the SDK's task_notification, or the <task-notification> the transcript
   *  keeps): its row says how. */
  taskEnded(toolId: string, status: string, summary?: string, ms?: number) {
    const e = this.tools.get(toolId);
    if (e?.t === 'sub') { this.update(toolId, { status: status === 'completed' ? 'done' : 'failed', ...(ms && ms > 0 ? { dur: fmtDur(ms) } : {}) }); return; }
    if (e?.t !== 'tool' || !e.bg || e.status !== 'running') return;
    const exit = exitOf(summary);
    const failed = status === 'failed' || (exit != null && exit !== 0);
    const meta = [status === 'stopped' ? 'stopped' : exit != null && exit !== 0 ? `exit ${exit}` : '', ms && ms > 0 ? fmtDur(ms) : ''].filter(Boolean).join(' · ');
    this.update(toolId, { status: failed ? 'failed' : 'done', ...(meta ? { meta } : {}) } as Partial<ToolEvent>);
  }

  private toolUse(id: string, name: string, input: Record<string, unknown>, uuid?: string, at = this.now()) {
    let e: ToolEvent;
    if (EDIT_TOOLS.has(name)) e = editOf(id, name, input);
    else if (name === 'TodoWrite' && Array.isArray(input.todos)) e = { t: 'todo', id, items: (input.todos as { content?: string; status?: string }[]).map(x => ({ text: String(x.content ?? ''), done: x.status === 'completed' })) };
    else if (SUB_TOOLS.has(name)) {
      const prompt = typeof input.prompt === 'string' ? input.prompt : '';
      const ev: SubEvent = { t: 'sub', id, name: String(input.subagent_type ?? 'Subagent'), task: String(input.description ?? prompt), status: 'running', events: prompt ? [{ t: 'user', id: subPromptId(id), text: prompt }] : [] };
      this.subs.set(id, { ev, started: this.now(), fold: new ClaudeFold((se, rep) => this.subEvent(id, se, rep), this.now, subPromptId(id)) });
      e = ev;
    } else {
      e = { t: 'tool', id, name: toolName(name), arg: toolArg(name, input), status: 'running', kind: stepKind(name), at };
      // a question: the row says how many ("Asked 3 questions"); the questions and your answers are on the composer,
      // then in the answers' own block
      if (name === 'AskUserQuestion') { const n = Array.isArray(input.questions) ? input.questions.length : 1; Object.assign(e, { arg: '', meta: n === 1 ? '1 question' : `${n} questions` }); }
      const desc = name === 'Bash' && typeof input.description === 'string' ? input.description.trim() : '';
      if (desc) e.desc = desc;
      const params = name === 'Bash' || name === 'AskUserQuestion' ? undefined : paramsOf(input);
      if (params) e.params = params;
    }
    this.tools.set(id, e);
    this.put(e, uuid);
  }

  private toolResult(id: string, content: unknown, isError: boolean, extra: unknown, uuid?: string, at = this.now()) {
    const e = this.tools.get(id);
    if (!e) return;
    const status = isError ? 'failed' : 'done';
    if (uuid) this.uuidOf.set(id, uuid);
    if (e.t === 'todo') return;
    if (e.t === 'sub') {
      const r = (extra ?? {}) as { totalDurationMs?: number; agentId?: string; status?: string };
      const agent = typeof r.agentId === 'string' ? { agent: r.agentId } : {};
      // launched in the background: it runs on, and a task notification says when it ends (taskEnded)
      if (r.status === 'async_launched' && !isError) { this.update(id, agent); return; }
      const s = this.subs.get(id);
      const ms = r.totalDurationMs ?? (s ? this.now() - s.started : 0);
      this.update(id, { status, ...agent, ...(ms > 0 ? { dur: fmtDur(ms) } : {}) });
      return;
    }
    let text = resultText(content).replace(/^<tool_use_error>([\s\S]*)<\/tool_use_error>$/, '$1');
    if (e.t === 'edit') { this.update(id, { status, ...(isError && text ? { out: clip(text) } : {}) }); return; }
    // sent to the background (run_in_background, or ctrl-b): it runs on, and a task notification says how it ended
    const bg = (extra as { backgroundTaskId?: string } | undefined)?.backgroundTaskId;
    if (bg && !isError) { this.update(id, { status: 'running', bg } as Partial<ToolEvent>); return; }
    const ms = e.at != null ? { ms: Math.max(0, at - e.at) } : {};
    // questions you skipped come back as an error, but nothing failed
    if (e.name === 'AskUserQuestion') { this.update(id, { status: 'done', out: clip(text), ...ms } as Partial<ToolEvent>); return; }
    if (e.kind !== 'command') { this.update(id, { status, out: clip(text), ...ms } as Partial<ToolEvent>); return; }
    // a command: how long it ran, and the exit code a failed one leads its output with ("Exit code 1")
    const code = isError ? /^Exit code (\d+)\n?/.exec(text) : null;
    if (code) text = text.slice(code[0].length);
    this.update(id, { status, out: clip(text), ...ms, ...(code ? { exit: +code[1] } : {}) } as Partial<ToolEvent>);
  }

  private toSub(toolId: string, f: (fold: ClaudeFold) => void) {
    const s = this.subs.get(toolId);
    if (s) f(s.fold);
  }

  private subEvent(toolId: string, e: ThreadEvent, replace: boolean) {
    const s = this.subs.get(toolId);
    if (!s) return;
    const list = s.ev.events ?? (s.ev.events = []);
    const i = replace ? list.findIndex(x => x.id === e.id) : -1;
    if (i >= 0) list[i] = e; else list.push(e);
    this.update(toolId, { events: [...list] } as Partial<SubEvent>);
  }

  private update(id: string, patch: Partial<ToolEvent>) {
    const e = this.tools.get(id);
    if (!e) return;
    const next = { ...e, ...patch } as ToolEvent;
    this.tools.set(id, next);
    if (next.t === 'sub') { const s = this.subs.get(id); if (s) s.ev = next as SubEvent; }
    this.emit(next, true);
  }

  private seen = new Set<string>();
  private put(e: ThreadEvent, uuid?: string) {
    if (uuid) { this.uuidOf.set(e.id, uuid); this.last = uuid; }
    const replace = this.seen.has(e.id);
    this.seen.add(e.id);
    this.lastPut = e.id;
    this.emit(e, replace);
  }
}

type ErrorKindArg = Extract<ThreadEvent, { t: 'error' }>['kind'];

/** Collects folded events into a list, applying replaces in place: what history() returns. */
export function collector() {
  const list: ThreadEvent[] = [];
  const at = new Map<string, number>();
  const emit: Emit = (e, replace) => {
    const i = at.get(e.id);
    if (replace && i != null) list[i] = e;
    else if (i == null) { at.set(e.id, list.length); list.push(e); }
    else list[i] = e;
  };
  return { list, emit };
}
