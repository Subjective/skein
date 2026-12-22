// Claude Code history: ~/.claude/projects/<slug>/<session-id>.jsonl folded into ThreadEvents.
// A transcript is a tree: an edit-and-resend or a rewind starts a new branch from an older entry, so the
// conversation is the chain from the newest entry back through parentUuid, not the file in order.
import type { Machine, SubHistory, ThreadEvent, ThreadMeta } from '../../../shared/types';
import { harnessFileWith, jsonLines, readHarnessFile } from '../common';
import { ClaudeFold, collector, forkedLaunch, localOutput, promptOf, steerOf, subPromptId, type AssistantIn, type UserIn } from './fold';

type Entry = Record<string, unknown> & { uuid?: string; parentUuid?: string | null; logicalParentUuid?: string | null; type?: string; isSidechain?: boolean; timestamp?: string };

const CHAIN = new Set(['user', 'assistant', 'system', 'attachment']);

/** The entries of the current branch, oldest first. */
export function currentChain(entries: Entry[], sidechain = false): Entry[] {
  const byId = new Map<string, Entry>();
  for (const e of entries) if (e.uuid && CHAIN.has(String(e.type)) && !!e.isSidechain === sidechain) byId.set(e.uuid, e);
  // The newest leaf: the last chain entry in the file. A `last-prompt` record names it explicitly when present.
  let leafId: string | undefined;
  for (let i = entries.length - 1; i >= 0 && !leafId; i--) {
    const e = entries[i];
    if (e.uuid && byId.has(e.uuid)) leafId = e.uuid;
  }
  const out: Entry[] = [];
  const seen = new Set<string>();
  let cur = leafId ? byId.get(leafId) : undefined;
  while (cur && cur.uuid && !seen.has(cur.uuid)) {
    seen.add(cur.uuid);
    out.push(cur);
    const next = cur.parentUuid ?? cur.logicalParentUuid ?? null;
    cur = next ? byId.get(next) : undefined;
  }
  return out.reverse();
}

/** `model`: the model the last reply came from (a subagent's popup shows it). */
export interface ClaudeHistory { events: ThreadEvent[]; fold: ClaudeFold; model?: string }

/** Fold transcript text (or its already parsed lines) into events. Pure, for tests. `sub`: the transcript is the
 *  subagent started by that tool call (its entries are a sidechain; its first prompt is the task it was given). */
export function parseClaudeTranscript(text: string | Record<string, unknown>[], sub?: string): ClaudeHistory {
  const c = collector();
  const fold = new ClaudeFold(c.emit, Date.now, sub ? subPromptId(sub) : undefined);
  const chain = currentChain((typeof text === 'string' ? jsonLines(text) : text) as Entry[], !!sub);
  let turnStart: number | null = null, turnEnd = 0, turnId = '';
  // Claude Code records each stretch of work (a turn_duration): your message's, then one for each turn it starts by
  // itself when a background subagent or command ends. Each is kept, with when it ended: the reply's time spans them.
  let stretches = 0, timedEnd = 0, said = 0, model: string | undefined;
  const sent = new Map<string, number>();   // your messages' times (a turn's changes are found by them)
  const endTurn = () => {
    // a subagent's time shows on its row in the thread, not as a line of its own
    if (!sub && turnStart != null) {
      if (!stretches) { if (turnEnd - turnStart >= 1000) fold.worked('w-' + turnId, turnEnd - turnStart, turnEnd); }
      // a stretch with no record of its own (Claude Code was stopped mid-way): it ran until its last message
      else if (said - timedEnd >= 1000) fold.worked(`w-${turnId}:${stretches}`, said - timedEnd, said);
    }
    turnStart = null; stretches = 0; timedEnd = 0; said = 0;
  };
  for (const e of chain) {
    const at = e.timestamp ? Date.parse(e.timestamp) : NaN;
    if (e.type === 'user') {
      const p = promptOf(e as unknown as UserIn);
      if (p && p !== 'interrupted') { endTurn(); turnStart = at; turnId = String(e.uuid); if (e.uuid && !Number.isNaN(at)) sent.set(e.uuid, at); }
      fold.user(e as unknown as UserIn);
      if (!Number.isNaN(at)) turnEnd = at;
    } else if (e.type === 'attachment') {
      // read at a step of the turn, which goes on
      const s = steerOf(e);
      if (s) { fold.user(s); if (!Number.isNaN(at)) sent.set(s.steer!, at); }
    } else if (e.type === 'assistant') {
      fold.assistant(e as unknown as AssistantIn);
      const mm = (e as unknown as AssistantIn).message?.model;
      if (mm && mm !== '<synthetic>') model = mm;
      if (!Number.isNaN(at)) turnEnd = said = at;
    } else if (e.type === 'system') {
      if (e.subtype === 'compact_boundary') fold.notice('c-' + e.uuid, 'Context compacted');
      // a local command (Claude Code answered it, not the model) and what it printed: see fold.said
      else if (!sub && e.subtype === 'local_command') {
        const raw = String((e as { content?: unknown }).content ?? '');
        const out = localOutput(raw), launch = forkedLaunch(raw);
        if (launch) fold.forkLaunched(launch);
        else if (out != null) fold.said('lc-' + e.uuid, out, Number.isNaN(at) ? undefined : at); else fold.localCommand(raw, typeof e.entrypoint === 'string' ? e.entrypoint : undefined);
      }
      else if (!sub && e.subtype === 'turn_duration' && typeof e.durationMs === 'number' && turnStart != null) {
        const end = Number.isNaN(at) ? Math.max(turnEnd, timedEnd) : at;
        fold.worked(stretches ? `w-${turnId}:${stretches}` : 'w-' + turnId, e.durationMs, end);
        stretches++; timedEnd = end;
      }
    }
  }
  endTurn();
  for (const e of c.list) if (e.t === 'user' && e.at == null && sent.has(e.id)) e.at = sent.get(e.id);
  return { events: c.list, fold, ...(model ? { model } : {}) };
}

/** How full the context window is, from the transcript (the terminal drove the last turns): what the last reply
 *  read in, or what a compaction after it left. null when neither says. */
export function claudeContextUsed(text: string): number | null {
  const chain = currentChain(jsonLines(text) as Entry[]);
  for (let i = chain.length - 1; i >= 0; i--) {
    const e = chain[i];
    if (e.type === 'system' && e.subtype === 'compact_boundary') {
      const n = (e.compactMetadata as { postTokens?: unknown } | undefined)?.postTokens;
      return typeof n === 'number' ? n : null;
    }
    if (e.type !== 'assistant') continue;
    const u = (e.message as { usage?: Record<string, unknown> } | undefined)?.usage;
    const n = (k: string) => (typeof u?.[k] === 'number' ? (u[k] as number) : 0);
    const used = n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens');
    if (used) return used;   // Claude Code's own answers (model <synthetic>) read nothing
  }
  return null;
}

/** The transcript of a session on a machine, or null when it does not exist (yet). */
export function readClaudeTranscript(m: Machine, sessionId: string): Promise<string | null> {
  if (!/^[\w-]+$/.test(sessionId)) return Promise.resolve(null);
  return readHarnessFile(m, [...configDir(m), 'projects', '*', `${sessionId}.jsonl`]);
}

/** ~/.claude, or CLAUDE_CONFIG_DIR when it is set for this computer and lives under the home folder. */
function configDir(m: Machine): string[] {
  const dir = !m.ssh ? process.env.CLAUDE_CONFIG_DIR : undefined;
  if (dir) {
    const home = (process.env.HOME || process.env.USERPROFILE || '').replace(/[\\/]+$/, '');
    if (home && dir.startsWith(home)) return dir.slice(home.length).split(/[\\/]+/).filter(Boolean);
  }
  return ['.claude'];
}

export async function claudeHistory(m: Machine, sessionId: string | undefined): Promise<ThreadEvent[]> {
  if (!sessionId) return [];
  const text = await readClaudeTranscript(m, sessionId);
  return text ? parseClaudeTranscript(text).events : [];
}

/** A subagent's turns: the transcript Claude Code keeps for it beside the session's
 *  (<session>/subagents/agent-<agentId>.jsonl). `agent` is its agentId when the thread knows it; otherwise it is
 *  found from the .meta.json beside each transcript, which names the tool call that started it. */
export async function claudeSubHistory(m: Machine, sessionId: string | undefined, toolId: string, agent?: string): Promise<SubHistory> {
  if (!sessionId || !/^[\w-]+$/.test(sessionId) || !/^[\w-]+$/.test(toolId)) return { events: [] };
  const dir = [...configDir(m), 'projects', '*', sessionId, 'subagents'];
  if (!agent || !/^[\w-]+$/.test(agent)) {
    // a forked skill's agent (fold.forkId): its transcript shares the promptId of the message that ran it
    const promptId = toolId.startsWith('skill-') ? await promptIdOf(m, sessionId, toolId.slice(6)) : undefined;
    const hit = promptId ? await harnessFileWith(m, [...dir, 'agent-*.jsonl'], `"promptId":"${promptId}"`) : await harnessFileWith(m, [...dir, 'agent-*.meta.json'], toolId);
    agent = hit?.match(/^agent-([\w-]+)\.(?:meta\.json|jsonl)$/)?.[1];
    if (!agent) return { events: [] };
  }
  const text = await readHarnessFile(m, [...dir, `agent-${agent}.jsonl`]);
  if (!text) return { events: [] };
  const h = parseClaudeTranscript(text, toolId);
  return { events: h.events, ...(h.model ? { model: h.model } : {}) };
}

/** The promptId Claude Code gave a message of yours (the turn it started shares it). */
async function promptIdOf(m: Machine, sessionId: string, uuid: string): Promise<string | undefined> {
  const text = await readClaudeTranscript(m, sessionId).catch(() => null);
  const e = text ? jsonLines(text).find(x => x.uuid === uuid) : undefined;
  return typeof e?.promptId === 'string' && /^[\w-]+$/.test(e.promptId) ? e.promptId : undefined;
}

export type ForkFn = (sessionId: string, o: { upToMessageId?: string }) => Promise<{ sessionId: string }>;
const sdkFork: ForkFn = async (id, o) => (await import('@anthropic-ai/claude-agent-sdk')).forkSession(id, o);

/** A fork (not a side chat) on this computer gets its own session now, through the Agent SDK's forkSession: its
 *  transcript holds the parent's turns up to the fork point from the start, so the chat shows them before the first
 *  message and after a restart. forkSession works on this computer's files: over SSH (or when it fails) the first
 *  message forks it instead (ClaudeDriver), and the chat shows the parent's turns until then (main/services). */
export async function forkClaude(m: Machine, t: ThreadMeta, parent: ThreadMeta | undefined, fork: ForkFn = sdkFork): Promise<string | undefined> {
  if (m.ssh || t.side || !t.parent || !parent?.sessionId) return undefined;
  const text = await readClaudeTranscript(m, parent.sessionId).catch(() => null);
  if (!text) return undefined;
  const at = t.parent.at ? parseClaudeTranscript(text).fold.uuidOf.get(t.parent.at) : undefined;
  return (await fork(parent.sessionId, at ? { upToMessageId: at } : {})).sessionId;
}
