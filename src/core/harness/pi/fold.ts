// Pi's messages as chat events. The live driver (RPC events) and the history (the session file) both go through PiFold
// and give an event the same id either way: a message's own timestamp and a block's place in it.
import type { StepKind, ThreadEvent } from '../../../shared/types';
import { shortPath } from '../agy/fold';
import { toolName } from '../claude/fold';
import { clip, countDiff, errorKind, paramsOf, replaceDiff, textOf, throttle, tidy } from '../common';
import type { Block, PiEntry, PiEvent, PiMessage, ToolResult } from './rpc';

type Status = 'running' | 'done' | 'failed';
interface Call { id: string; name: string; args: Record<string, unknown>; status: Status; out?: string; at?: number; ms?: number; patch?: string }
interface Turn { id: string; start: number; end: number; /** a reply came */ answered?: boolean; /** the last reply asked for no more tools */ over?: boolean; error?: string; aborted?: boolean; cut?: boolean }

const KIND: Record<string, StepKind> = { read: 'read', grep: 'search', find: 'search', ls: 'list', bash: 'command', powershell: 'command' };
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const cap = (s: string) => s[0].toUpperCase() + s.slice(1).replace(/_/g, ' ');

/** What you typed: Pi keeps a skill as the skill's whole text in front of it. */
export function promptText(m: PiMessage): string {
  const text = textOf(m.content);
  const s = /^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/.exec(text);
  return s ? `/skill:${s[1]}${s[2] ? ' ' + s[2].trim() : ''}` : text;
}
const imagesOf = (m: PiMessage) => (Array.isArray(m.content) ? m.content.flatMap(b => (b.type === 'image' && b.data ? [`data:${b.mimeType || 'image/png'};base64,${b.data}`] : [])) : []);

/** A command's result: Pi puts how it ended on the last line of its output. */
function commandResult(out = ''): { out?: string; exit?: number } {
  const m = /(?:^|\n+)Command exited with code (\d+)\s*$/.exec(out);
  const text = (m ? out.slice(0, m.index) : out).trimEnd();
  return { ...(text && text !== '(no output)' ? { out: clip(text) } : {}), ...(m ? { exit: Number(m[1]) } : {}) };
}

export class PiFold {
  /** Your messages' entries in the session, by event id (to go back to one). */
  readonly entryOf = new Map<string, string>();
  private turn: Turn | null = null;
  private calls = new Map<string, Call>();
  private used = new Set<string>();
  /** The reply being streamed: its text and thinking blocks so far. */
  private live: { id: string; blocks: Map<number, string> } | null = null;
  private partial = throttle<() => void>(60, f => f());

  constructor(private emit: (e: ThreadEvent, replace: boolean) => void, private cwd?: string) {}

  /** The turn's last reply was an error. */
  get failed() { return !!this.turn?.error; }

  // two messages delivered together can share a millisecond
  private unique(id: string) { let x = id; for (let n = 2; this.used.has(x); n++) x = `${id}.${n}`; this.used.add(x); return x; }

  /** A finished message. `at`: when it was written; `entry`: its entry in the session. */
  message(m: PiMessage, at = m.timestamp, entry?: string) {
    const t = this.turn;
    if (t) t.end = Math.max(t.end, at);
    if (m.role === 'user') return this.user(m, entry);
    if (m.role === 'assistant') return this.assistant(m);
    if (m.role === 'toolResult') return this.toolEnd(m.toolCallId ?? '', { content: m.content as Block[], details: m.details }, !!m.isError, m.durationMs, m.toolName);
    if (m.role === 'bashExecution') {
      const failed = !!m.exitCode;
      this.emit({ t: 'tool', id: this.unique('b-' + m.timestamp), name: 'Bash', arg: m.command ?? '', status: failed ? 'failed' : 'done', kind: 'command', ...(m.output ? { out: clip(m.output) } : {}), ...(m.exitCode != null ? { exit: m.exitCode } : {}), ...(failed ? { meta: `exit ${m.exitCode}` } : {}) }, false);
    } else if (m.role === 'custom' && m.display) this.note(this.unique('x-' + m.timestamp), m.customType ?? 'Extension', textOf(m.content));
  }

  /** A block an extension (or Pi) put in the conversation for you to read. */
  private note(id: string, title: string, text: string) { if (text.trim()) this.emit({ t: 'notice', id, title: cap(title.replace(/-/g, ' ')), text }, false); }
  notice(id: string, text: string, live = false) { this.emit({ t: 'notice', id, text, ...(live ? { live } : {}) }, true); }

  private user(m: PiMessage, entry?: string) {
    const id = this.unique('u-' + m.timestamp), images = imagesOf(m);
    // Pi reads a steer between two of the turn's steps, which goes on with it; one it reads after its last reply starts a turn
    const steer = !!this.turn?.answered && !this.turn.over;
    if (!steer) { this.settle(); this.turn = { id, start: m.timestamp, end: m.timestamp }; }
    if (entry) this.entryOf.set(id, entry);
    this.emit({ t: 'user', id, text: promptText(m), ...(images.length ? { images } : {}), at: m.timestamp, ...(steer ? { steer } : {}) }, false);
  }

  private assistant(m: PiMessage) {
    const t = this.turn ??= { id: 'a-' + m.timestamp, start: m.timestamp, end: m.timestamp };
    this.partial.flush();
    const id = this.live?.id ?? this.unique('a-' + m.timestamp);
    this.live = null;
    const failed = m.stopReason === 'error' || m.stopReason === 'aborted';
    t.answered = true; t.over = m.stopReason !== 'toolUse';
    // an error Pi retries is followed by another reply, which clears it
    t.error = m.stopReason === 'error' ? m.errorMessage || 'The model returned an error.' : undefined;
    t.aborted = m.stopReason === 'aborted'; t.cut = m.stopReason === 'length';
    (Array.isArray(m.content) ? m.content : []).forEach((b, i) => {
      if (b.type === 'toolCall') this.call(`${id}:${i}`, b, failed);
      else this.block(`${id}:${i}`, b.type === 'thinking', b.type === 'thinking' ? b.thinking : b.text);
    });
  }

  private block(id: string, thinking: boolean, text = '', streaming = false) {
    if (!text.trim()) return;
    this.emit(thinking ? { t: 'thinking', id, text: text.trim() } : { t: 'text', id, text, ...(streaming ? { streaming } : {}) }, true);
  }

  // ---- live ----

  start(m: PiMessage) { if (m.role === 'assistant') this.live = { id: this.unique('a-' + m.timestamp), blocks: new Map() }; }

  stream(e: NonNullable<PiEvent['assistantMessageEvent']>) {
    const l = this.live, i = e.contentIndex; if (!l || i == null) return;
    const id = `${l.id}:${i}`, thinking = e.type.startsWith('thinking');
    if (e.type === 'text_delta' || e.type === 'thinking_delta') {
      const text = (l.blocks.get(i) ?? '') + (e.delta ?? '');
      l.blocks.set(i, text);
      this.partial.push(() => this.block(id, thinking, text, true));
    } else if (e.type === 'text_end' || e.type === 'thinking_end') { this.partial.flush(); this.block(id, thinking, e.content); }
    else if (e.type === 'toolcall_end' && e.toolCall) { this.partial.flush(); this.call(id, e.toolCall, false); }
  }

  // ---- tools ----

  private call(id: string, b: Block, failed: boolean) {
    const had = this.calls.get(b.id ?? '');
    if (had?.id === id && !failed) return;
    const c: Call = { id, name: b.name ?? '', args: b.arguments ?? {}, status: failed ? 'failed' : 'running' };
    this.calls.set(b.id ?? '', c);
    this.show(c);
  }

  toolStart(id: string, at = Date.now()) { const c = this.calls.get(id); if (c) { c.at = at; this.show(c); } }
  toolUpdate(id: string, r?: ToolResult) { const c = this.calls.get(id); if (c && c.status === 'running') { c.out = resultText(r); this.show(c); } }
  toolEnd(id: string, r: ToolResult | undefined, isError: boolean, ms?: number, name?: string) {
    let c = this.calls.get(id);
    if (!c) { if (!name) return; this.calls.set(id, c = { id: 't-' + id, name, args: {}, status: 'running' }); }
    c.status = isError ? 'failed' : 'done'; c.out = resultText(r); c.ms = ms ?? c.ms; c.patch = r?.details?.patch;
    this.show(c);
  }

  private show(c: Call) { this.emit(toolEvent(c, this.cwd), true); }

  // ---- the turn's end ----

  /** The turn is over (its last message is in): how it ended, and how long it took. */
  settle(aborted = false, now?: number) {
    const t = this.turn; if (!t) return;
    this.partial.flush();
    this.turn = null; this.live = null;
    for (const c of this.calls.values()) if (c.status === 'running') { c.status = 'failed'; this.show(c); }
    this.calls.clear();
    const id = t.id.replace(/^\w-/, '');
    if (aborted || t.aborted) this.emit({ t: 'interrupted', id: 'i-' + id }, true);
    else if (t.error) this.emit({ t: 'error', id: 'e-' + id, kind: errorKind(t.error), text: tidy(t.error, 600) }, true);
    else if (t.cut) this.notice('n-' + id, "Stopped at the model's output limit");
    const end = now ?? t.end, ms = end - t.start;
    if (ms >= 1000) this.emit({ t: 'worked', id: 'w-' + id, ms, end }, true);
  }
}

const resultText = (r?: ToolResult) => (r?.content ?? []).map(b => (b.type === 'text' ? b.text ?? '' : b.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n');

function toolEvent(c: Call, cwd?: string): ThreadEvent {
  const { id, name, args, status } = c, path = shortPath(str(args.path) || str(args.file_path), cwd);
  if (name === 'edit' || name === 'write') {
    const edits = Array.isArray(args.edits) ? args.edits as { oldText?: string; newText?: string }[] : [args as { oldText?: string; newText?: string }];
    const diff = c.patch || (name === 'write' ? replaceDiff(path, '', str(args.content).replace(/\n$/, '')) : edits.map(e => replaceDiff(path, str(e?.oldText), str(e?.newText))).join('\n'));
    return { t: 'edit', id, path, ...countDiff(diff), diff: clip(diff, 20000), status, ...(status === 'failed' && c.out ? { out: clip(c.out) } : {}) };
  }
  const kind = KIND[name] ?? (name.startsWith('mcp__') ? 'mcp' : 'other');
  if (kind === 'command') {
    const { out, exit } = commandResult(c.out);
    return { t: 'tool', id, name: cap(name), arg: str(args.command), status, kind, ...(out ? { out } : {}), ...(exit != null ? { exit, meta: `exit ${exit}` } : {}), ...(c.at ? { at: c.at } : {}), ...(c.ms != null ? { ms: Math.round(c.ms) } : {}) };
  }
  const first = str(Object.values(args).find(v => typeof v === 'string'));
  const arg = kind === 'read' || kind === 'list' ? path || '.' : kind === 'search' ? [str(args.pattern), path].filter(Boolean).join('  ') : tidy(first, 200);
  const params = paramsOf(args);
  return { t: 'tool', id, name: kind === 'mcp' ? toolName(name) : cap(name || 'tool'), arg, status, kind, ...(c.out ? { out: clip(c.out) } : {}), ...(params ? { params } : {}) };
}

/** A session's entries (one branch, oldest first) as events. `running`: its last turn is still going. */
export function foldEntries(entries: PiEntry[], cwd?: string, running = false): { events: ThreadEvent[]; fold: PiFold } {
  const events: ThreadEvent[] = [], at = new Map<string, number>();
  const fold = new PiFold(e => { const i = at.get(e.id); if (i != null) events[i] = e; else { at.set(e.id, events.length); events.push(e); } }, cwd);
  for (const e of entries) {
    if (e.type === 'message' && e.message) fold.message(e.message, Date.parse(e.timestamp ?? '') || e.message.timestamp, e.id);
    else if (e.type === 'compaction') fold.notice(compactionId(e.firstKeptEntryId), 'Context compacted');
    else if (e.type === 'custom_message') fold.message({ role: 'custom', timestamp: Date.parse(e.timestamp ?? '') || 0, content: e.content, customType: e.customType, display: e.display });
    else if (e.type === 'branch_summary' && e.summary) events.push({ t: 'notice', id: 's-' + e.id, title: 'Summary of the other branch', text: e.summary });
  }
  if (!running) fold.settle();
  return { events, fold };
}
export const compactionId = (firstKept?: string) => 'c-' + (firstKept ?? '');
