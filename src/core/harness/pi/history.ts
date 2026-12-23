// Pi's sessions on a machine: ~/.pi/agent/sessions/--<folder>--/<time>_<session id>.jsonl (Pi's docs/session-format.md).
// Its RPC mode lists no sessions and shows one only by running it, so Skein reads the files. A session is a tree: going
// back to an earlier message starts a new branch, so the conversation is the chain from the last entry to the root.
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Machine } from '../../../shared/types';
import type { Found } from '../../discover';
import { runScript } from '../../exec';
import { sq } from '../../shell';
import { jsonLines, tidy } from '../common';
import { promptText } from './fold';
import type { PiEntry } from './rpc';

export const piRoot = () => join(process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent'), 'sessions');
/** The same on an SSH machine, for its shell. */
const REMOTE_ROOT = '"${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/sessions"';
/** Pi's name for a folder's sessions: its path without the leading separator, every / \ and : a dash. */
export const piSlug = (dir: string) => `--${dir.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
const NAME = /^\d{4}-\d\d-\d\dT[\d-]+Z_(.+)\.jsonl$/;
/** The session a file holds, from its name. */
export const piSessionOf = (file: string) => NAME.exec(file)?.[1];

/** The current branch, oldest first. */
export function branch(entries: PiEntry[]): PiEntry[] {
  const byId = new Map(entries.flatMap(e => (e.id && e.type !== 'session' ? [[e.id, e] as const] : [])));
  // the oldest sessions are a plain list
  if (!byId.size) return entries;
  const out: PiEntry[] = [];
  for (let cur = [...byId.values()].at(-1); cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) { out.push(cur); byId.delete(cur.id!); }
  return out.reverse();
}

/** Is this line someone using the session (a message), or bookkeeping (a model picked, the prompt's setup)? */
export const piTurnLine = (e: PiEntry) => e.type === 'message' && e.message?.role !== 'system';
/** Does it end a turn? */
export const piEndsTurn = (e: PiEntry) => e.type === 'message' && e.message?.role === 'assistant' && e.message.stopReason !== 'toolUse';

/** Whether the last turn is still going. */
export function piTurnState(entries: PiEntry[]): 'running' | 'idle' {
  const last = branch(entries).findLast(piTurnLine);
  return !last || last.message!.role === 'bashExecution' || last.message!.role === 'custom' || piEndsTurn(last) ? 'idle' : 'running';
}

/** How full the context is: what the last reply read and wrote. null right after a compaction, which leaves nothing to
 *  go by. */
export function piContextUsed(text: string): number | null {
  const last = branch(jsonLines(text) as unknown as PiEntry[]).findLast(e => e.type === 'compaction' || !!e.message?.usage?.totalTokens);
  return last?.message?.usage?.totalTokens ?? null;
}

/** A session's file on this computer. A moved session has one in each folder: the one for `dir`, else the newest. */
export async function piFile(id: string, dir: string): Promise<string | null> {
  const root = piRoot(), here = piSlug(dir);
  let best: { path: string; at: number } | null = null;
  for (const d of await readdir(root).catch(() => [] as string[])) {
    for (const f of await readdir(join(root, d)).catch(() => [] as string[])) {
      if (piSessionOf(f) !== id) continue;
      const path = join(root, d, f);
      if (d === here) return path;
      const at = await stat(path).then(s => s.mtimeMs, () => 0);
      if (!best || at > best.at) best = { path, at };
    }
  }
  return best?.path ?? null;
}
/** The same for an SSH machine: a shell word list of the paths to try, best first. */
export const piGlobs = (id: string, dir: string) => `${REMOTE_ROOT}/${sq(piSlug(dir))}/*_${sq(id + '.jsonl')} $(ls -t ${REMOTE_ROOT}/*/*_${sq(id + '.jsonl')} 2>/dev/null)`;

// ---- finding sessions ----

/** A session from some of its lines (its first ones, and any that name it): its folder, and its name or first message. */
export function piFound(text: string, updatedAt: number): Found | null {
  const es = jsonLines(text) as unknown as PiEntry[], head = es.find(e => e.type === 'session');
  if (!head?.id || !head.cwd) return null;
  const name = es.findLast(e => e.type === 'session_info')?.name, first = es.find(e => e.type === 'message' && e.message?.role === 'user');
  return { harness: 'pi', sessionId: head.id, dir: head.cwd, title: tidy(name || (first ? promptText(first.message!) : ''), 80) || undefined, updatedAt, createdAt: Date.parse(head.timestamp ?? '') || updatedAt };
}

const HEAD = 256 * 1024, TAIL = 64 * 1024;
/** This computer's Pi sessions, newest first. */
export async function piLocal(limit: number): Promise<Found[]> {
  const root = piRoot(), all: { path: string; at: number; size: number }[] = [];
  for (const d of await readdir(root).catch(() => [] as string[])) {
    for (const f of await readdir(join(root, d)).catch(() => [] as string[])) {
      const path = join(root, d, f), s = piSessionOf(f) ? await stat(path).catch(() => null) : null;
      if (s) all.push({ path, at: s.mtimeMs, size: s.size });
    }
  }
  const found: Found[] = [];
  for (const x of all.sort((a, b) => b.at - a.at).slice(0, limit)) {
    const h = await open(x.path, 'r').catch(() => null); if (!h) continue;
    try {
      const buf = Buffer.alloc(Math.min(x.size, HEAD + TAIL)), two = x.size > buf.length;
      await h.read(buf, 0, two ? HEAD : buf.length, 0);
      if (two) await h.read(buf, HEAD, TAIL, x.size - TAIL);
      const f = piFound(two ? `${buf.toString('utf8', 0, HEAD)}\n${buf.toString('utf8', HEAD)}` : buf.toString('utf8'), Math.round(x.at));
      if (f && !found.some(y => y.sessionId === f.sessionId)) found.push(f);
    } finally { await h.close(); }
  }
  return found;
}

/** An SSH machine's: each file as a \x1e line (its time), its header, its first message and its last name. */
export async function piRemote(m: Machine, limit: number): Promise<Found[]> {
  const r = await runScript(m, `mt() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0; }
ls -t ${REMOTE_ROOT}/*/*.jsonl 2>/dev/null | head -n ${limit} | while IFS= read -r f; do printf '\\036%s\\n' "$(mt "$f")"; head -n 1 "$f"; grep -m 1 -F '"message":{"role":"user"' "$f"; grep -F '"type":"session_info"' "$f" | tail -n 1; done
true
`, { compress: true, timeout: 90_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop() || `Could not list sessions on ${m.name}`);
  return r.stdout.split('\x1e').flatMap(c => piFound(c, (Number(c.slice(0, c.indexOf('\n'))) || 0) * 1000) ?? []);
}
