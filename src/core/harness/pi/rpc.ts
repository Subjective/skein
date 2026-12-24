// Pi's RPC mode (`pi --mode rpc`): one process per session, JSON lines both ways. Commands carry an id and get a
// `response`; everything else Pi writes is an event. Written against Pi 1.11 (its docs/rpc-commands.md, docs/json.md);
// the shapes below are as much of them as Skein reads.
import type { ChildProcess } from 'node:child_process';
import type { Machine } from '../../../shared/types';
import { spawnOn } from '../../exec';
import * as files from '../../files';
import { log } from '../../log';
import { sqPath, which } from '../../shell';
import { home } from '../common';

export interface Block { type: string; text?: string; thinking?: string; data?: string; mimeType?: string; id?: string; name?: string; arguments?: Record<string, unknown> }
export interface PiMessage {
  role: string; timestamp: number; content?: string | Block[];
  // assistant
  stopReason?: string; errorMessage?: string; usage?: { totalTokens?: number };
  // toolResult
  toolCallId?: string; toolName?: string; isError?: boolean; durationMs?: number; details?: { patch?: string } | null;
  // bashExecution (a `!` command in Pi's TUI)
  command?: string; output?: string; exitCode?: number;
  // custom (an extension's message)
  customType?: string; display?: boolean;
}
/** A line of a session file, and what get_entries lists. */
export interface PiEntry {
  type: string; id?: string; parentId?: string | null; timestamp?: string; message?: PiMessage;
  cwd?: string; name?: string; summary?: string; firstKeptEntryId?: string;
  customType?: string; content?: string | Block[]; display?: boolean;
}
export interface PiModel { id: string; name?: string; provider: string; reasoning?: boolean; thinkingLevelMap?: Record<string, string | null>; contextWindow?: number }
export interface PiState { model?: PiModel; thinkingLevel?: string; isStreaming?: boolean; sessionId: string }
export interface PiCommand { name: string; description?: string; source: string }
export interface PiEvent {
  type: string; message?: PiMessage; assistantMessageEvent?: { type: string; contentIndex?: number; delta?: string; content?: string; toolCall?: Block };
  toolCallId?: string; toolName?: string; args?: Record<string, unknown>; partialResult?: ToolResult; result?: ToolResult & { firstKeptEntryId?: string }; isError?: boolean; durationMs?: number;
  aborted?: boolean; errorMessage?: string; name?: string; attempt?: number; maxAttempts?: number; success?: boolean; error?: string;
  // extension_ui_request
  id?: string; method?: string; title?: string; options?: string[]; placeholder?: string; prefill?: string; timeout?: number; notifyType?: string;
}
export interface ToolResult { content?: Block[]; details?: PiMessage['details'] }

export class PiRpc {
  private next = 1;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private buf = '';
  private gone!: () => void;
  private readonly exited = new Promise<void>(r => { this.gone = r; });
  alive = true;
  stderr = '';
  onEvent: (e: PiEvent) => void = () => {};
  onExit: (reason: string) => void = () => {};

  constructor(private proc: Pick<ChildProcess, 'stdin' | 'stdout' | 'stderr' | 'on' | 'kill'>) {
    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (d: string) => this.feed(d));
    proc.stderr?.on('data', d => { this.stderr = (this.stderr + String(d)).slice(-4000); });
    proc.stdin?.on('error', e => log('pi', 'stdin', e.message));
    proc.on('error', e => this.ended(e.message));
    proc.on('close', code => this.ended(this.stderr.trim().split('\n').slice(-3).join('\n') || `exited with code ${code}`));
  }

  request<T = unknown>(type: string, params: object = {}): Promise<T> {
    if (!this.alive) return Promise.reject(new Error('Pi is not running'));
    const id = String(this.next++);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ id, type, ...params });
    });
  }
  /** Answer a dialog an extension opened (extension_ui_request). */
  reply(id: string, answer: { value: string } | { confirmed: boolean } | { cancelled: true }) { this.write({ type: 'extension_ui_response', id, ...answer }); }

  private write(o: object) { if (this.alive) this.proc.stdin?.write(JSON.stringify(o) + '\n'); }

  // split on LF alone: a JSON string may hold the Unicode line separators readline also splits on
  private feed(d: string) {
    this.buf += d;
    const lines = this.buf.split('\n');
    this.buf = lines.pop()!;
    for (const l of lines) {
      if (!l.trim()) continue;
      let o: PiEvent & { data?: unknown };
      try { o = JSON.parse(l); } catch { log('pi', 'bad line', l.slice(0, 200)); continue; }
      if (o.type !== 'response') { try { this.onEvent(o); } catch (e) { log('pi', 'event', o.type, e); } continue; }
      const p = this.pending.get(o.id ?? '');
      if (!p) continue;
      this.pending.delete(o.id!);
      if (o.success) p.resolve(o.data); else p.reject(new Error(o.error || 'Pi refused the command'));
    }
  }

  private ended(reason: string) {
    if (!this.alive) return;
    this.alive = false;
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
    this.gone();
    this.onExit(reason);
  }

  /** Pi exits once its input ends. Resolves when it has. */
  async close(): Promise<void> {
    if (!this.alive) return;
    this.proc.stdin?.end();
    const t = setTimeout(() => this.proc.kill(), 5000);
    await this.exited;
    clearTimeout(t);
  }
}

/** Starts `pi --mode rpc` in a folder. Injected so tests can run a fake. */
export type PiLaunch = (m: Machine, dir: string, args: string[]) => PiRpc;

export const launchPi: PiLaunch = (m, dir, args) => {
  const argv = ['--mode', 'rpc', ...args], stdio = ['pipe', 'pipe', 'pipe'] as ('pipe')[];
  if (m.ssh) return new PiRpc(spawnOn(m, ['pi', ...argv], { stdio, posixCwd: sqPath(dir) }));
  const exe = which('pi');
  if (!exe) throw Object.assign(new Error('Pi is not installed on this computer (pi was not found on PATH).'), { code: 'ENOENT' });
  return new PiRpc(spawnOn(m, [exe, ...argv], { stdio, cwd: files.expandLocal(dir) }));
};

/** The command Skein's extension adds to Pi's RPC mode: go back to before an entry of the session. */
export const REWIND = 'skein-rewind';
const FILE = '~/.skein/pi/skein.ts';
/** Pi can go back to an earlier message only from its TUI or an extension, and takes a session's own MCP server only
 *  from an extension; its terminal title has no sign of a running turn. The entry written after going back keeps the place: Pi itself notes it only with the next message. */
export const EXTENSION = `// Written by Skein, which loads it into the Pi sessions it starts. Changes here are overwritten.
export default function (pi: any) {
  pi.registerFlag("skein-mcp", { type: "string", description: "Skein's MCP server for this session" });
  pi.on("session_start", () => {
    const url = pi.getFlag("skein-mcp");
    if (url) pi.registerMcpServer?.("skein", { url, exposure: "direct" });
  });
  if (!process.argv.includes("rpc")) {
    // Pi's own title doesn't say that a turn runs: a spinner in front does, as other harnesses have it
    const title = (ctx: any, mark: string) => ctx.ui.setTitle(mark + ["π", pi.getSessionName(), ctx.cwd.split(/[\\\\/]/).pop()].filter(Boolean).join(" - "));
    pi.on("agent_start", (_: any, ctx: any) => title(ctx, "⠋ "));
    pi.on("agent_settled", (_: any, ctx: any) => title(ctx, ""));
    return;
  }
  pi.registerCommand("${REWIND}", {
    description: "Skein: go back to before a message",
    handler: async (id: string, ctx: any) => {
      const r = await ctx.navigateTree(id.trim(), { summarize: false });
      if (!r.cancelled) pi.appendEntry("${REWIND}");
    },
  });
}
`;

const written = new Map<string, Promise<void>>();
/** The arguments that load Skein's extension into a session on the machine, written there first when it's missing or
 *  old. None when it can't be written: the session runs without it. */
export async function extensionArgs(m: Machine, mcp: string | null | undefined): Promise<string[]> {
  let w = written.get(m.id);
  if (!w) {
    w = files.read(m, FILE).catch(() => '').then(now => (now === EXTENSION ? undefined : files.write(m, FILE, EXTENSION)));
    written.set(m.id, w);
    w.catch(e => { written.delete(m.id); log('pi', m.id, 'extension', (e as Error).message); });
  }
  try { await w; } catch { return []; }
  return ['-e', home(m) + FILE.slice(1), ...(mcp ? ['--skein-mcp', mcp] : [])];
}
