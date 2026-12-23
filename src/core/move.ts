// Moving a thread to another folder or machine (DECISIONS "Moving a thread").
// Skein's record follows (machine, folder); the harness's own session file goes where the harness will look for it:
//   Claude Code: ~/.claude/projects/<slug of the cwd>/<session id>.jsonl (and its <session id>/ folder, if any).
//     The CLI resumes only transcripts under the project of its cwd, so a new folder needs a copy, on the
//     same machine too. The original is left where it was: nothing of the user's is deleted.
//   Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*-<id>.jsonl. Resumed by id with the new cwd, so the same
//     machine needs no copy; another machine gets the rollout at the same relative path.
//   Pi: ~/.pi/agent/sessions/--<folder>--/<time>_<id>.jsonl. Pi looks in its folder's own, and runs where the file says
//     the session is, so a new folder needs a copy that says so.
// Every touch of a machine goes through MoveIO, so tests run the whole plan against fakes.
import { spawn } from 'node:child_process';
import { cp, mkdir, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { oneWriter, type Harness, type Machine, type ThreadMeta } from '../shared/types';
import { piSlug } from './harness/pi/history';
import { runScript, spawnOn } from './exec';
import * as files from './files';
import { sq } from './shell';

/** Claude Code's folder name for a cwd under ~/.claude/projects: every character but letters and digits
 *  becomes a dash (/home/me/my.app -> -home-me-my-app, C:\\work\\app -> C--work-app). */
export const claudeSlug = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

export { moveBlocked, sidesOf } from '../shared/move';

/** What moving touches on the machines. */
export interface MoveIO {
  /** The harness's config folder on the machine, absolute: ~/.claude or ~/.codex (CLAUDE_CONFIG_DIR, CODEX_HOME). */
  root(m: Machine, h: Harness): Promise<string>;
  /** The session's file on the machine, absolute, or null when it has none (yet). */
  find(m: Machine, h: Harness, sessionId: string): Promise<string | null>;
  isDir(m: Machine, path: string): Promise<boolean>;
  /** Copy a file (or a folder's contents) within one machine, making parent folders. */
  copy(m: Machine, from: string, to: string, folder: boolean): Promise<void>;
  /** Copy a file (or a folder's contents) from one machine to another. `edit` changes a file's text on the way. */
  send(from: Machine, src: string, to: Machine, dst: string, folder: boolean, edit?: (text: string) => string): Promise<void>;
  log?(...a: unknown[]): void;
}

/** Path joining on the machine's side: POSIX over SSH, this computer's own separators locally. */
const pj = (m: Machine, ...parts: string[]) => (m.ssh ? parts.join('/').replace(/\/+/g, '/') : join(...parts));

export interface MoveResult {
  /** [from, to] of every copy made. */
  copied: [string, string][];
  /** Changes to the thread record beyond machine and folder (a Codex thread with no rollout starts afresh). */
  patch: Partial<ThreadMeta>;
}

/** Where the fork that a thread is comes from: its parent's record and the machine the parent is on. */
export interface MoveParent { t: ThreadMeta; m: Machine }

/** Put the thread's session where the harness will find it at `dir` on `to`. `dir` is absolute. Does not touch
 *  Skein's record; the caller updates it once this resolves. Throws with a plain reason. */
export async function moveSession(t: ThreadMeta, from: Machine, to: Machine, dir: string, io: MoveIO, parent?: MoveParent): Promise<MoveResult> {
  const out: MoveResult = { copied: [], patch: {} };
  if (!(await io.isDir(to, dir))) throw new Error(`${dir} doesn’t exist on ${to.name}.`);
  const same = from.id === to.id;
  if (!t.sessionId || (same && !oneWriter(t.harness))) return out;
  // agy keeps conversations in a store of its own: the same conversation goes on in the new folder on the same machine
  if (t.harness === 'agy') throw new Error('An Antigravity thread can only move to another folder on the same machine.');
  const src = await io.find(from, t.harness, t.sessionId);
  if (src) { await place(t.harness, t.sessionId, from, src, to, dir, io, out); return out; }
  // nothing written yet: Claude Code starts the session under its id wherever it runs; Codex needs a new thread there
  if (!same && t.harness === 'codex') out.patch.sessionId = undefined;
  // A Claude fork with no message of its own yet forks at its first one (ClaudeDriver), from its parent's transcript
  // in the project of its folder. Bring that transcript along, or the fork starts with nothing of its parent's.
  if (t.harness === 'claude' && t.parent && parent?.t.sessionId && parent.t.harness === 'claude') {
    const psrc = await io.find(parent.m, 'claude', parent.t.sessionId);
    if (psrc) await place('claude', parent.t.sessionId, parent.m, psrc, to, dir, io, out);
  }
  return out;
}

/** Copy session `sid`, at `src` on `from`, to where its harness looks for it at `dir` on `to`. */
async function place(h: Harness, sid: string, from: Machine, src: string, to: Machine, dir: string, io: MoveIO, out: MoveResult) {
  const same = from.id === to.id;
  const root = await io.root(to, h);
  if (h === 'pi') {
    const dst = pj(to, root, 'sessions', piSlug(dir), src.split(/[\\/]/).pop()!);
    if (same && src === dst) return;
    await io.send(from, src, to, dst, false, text => text.replace(/^.*/, head => JSON.stringify({ ...JSON.parse(head), cwd: dir })));
    out.copied.push([src, dst]);
    return;
  }
  let dst: string;
  if (h === 'claude') dst = pj(to, root, 'projects', claudeSlug(dir), `${sid}.jsonl`);
  else {
    // keep the date folders: sessions/YYYY/MM/DD/rollout-....jsonl
    const rel = src.split(/[\\/]sessions[\\/]/).pop()!.split(/[\\/]/);
    dst = pj(to, root, 'sessions', ...rel);
  }
  if (same && src === dst) return;
  if (same) await io.copy(from, src, dst, false); else await io.send(from, src, to, dst, false);
  out.copied.push([src, dst]);
  // Claude Code keeps a session's subagent transcripts and large tool results in <id>/ next to the transcript
  if (h === 'claude') {
    const sdir = src.replace(/\.jsonl$/, ''), ddir = dst.replace(/\.jsonl$/, '');
    if (await io.isDir(from, sdir)) {
      try { if (same) await io.copy(from, sdir, ddir, true); else await io.send(from, sdir, to, ddir, true); out.copied.push([sdir, ddir]); }
      catch (e) { io.log?.('move', `could not copy ${sdir}`, (e as Error).message); }
    }
  }
}

// ---------- the real machines ----------

/** Harnesses whose sessions are files Skein can copy (not Antigravity's store). */
const ROOT_ENV: Partial<Record<Harness, [string, string]>> = { claude: ['CLAUDE_CONFIG_DIR', '.claude'], codex: ['CODEX_HOME', '.codex'], pi: ['PI_CODING_AGENT_DIR', '.pi/agent'] };

async function sh(m: Machine, script: string): Promise<string> {
  const r = await runScript(m, script, { timeout: 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop() || `Failed on ${m.name}`);
  return r.stdout;
}
const exists = (p: string) => stat(p).then(s => s, () => null);

/** Session file patterns under the config root. */
const pattern = (h: Harness, id: string) => (h === 'claude' ? ['projects', '*', `${id}.jsonl`] : h === 'pi' ? ['sessions', '*', `*_${id}.jsonl`] : ['sessions', '*', '*', '*', `rollout-*${id}.jsonl`]);

/** The newest file the pattern names: a session moved before has one in each folder it was in. */
async function findLocal(dir: string, parts: string[]): Promise<{ path: string; at: number } | null> {
  if (!parts.length) { const s = await exists(dir); return s?.isFile() ? { path: dir, at: s.mtimeMs } : null; }
  const [p, ...rest] = parts;
  if (!p.includes('*')) return findLocal(join(dir, p), rest);
  const re = new RegExp('^' + p.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  let best: { path: string; at: number } | null = null;
  for (const n of (await readdir(dir).catch(() => [] as string[])).filter(n => re.test(n))) { const f = await findLocal(join(dir, n), rest); if (f && (!best || f.at > best.at)) best = f; }
  return best;
}

function wait(p: ReturnType<typeof spawn>, what: string): Promise<void> {
  return new Promise((res, rej) => {
    let err = '';
    p.stderr?.setEncoding('utf8'); p.stderr?.on('data', d => (err += d));
    p.on('error', e => rej(e));
    p.on('close', code => (code === 0 ? res() : rej(new Error(err.trim().split('\n').pop() || `${what} exited with ${code}`))));
  });
}

export const machineIO: MoveIO = {
  async root(m, h) {
    const r = ROOT_ENV[h];
    if (!r) throw new Error(`Skein can't copy ${h} sessions`);
    const [env, dot] = r;
    if (!m.ssh) return process.env[env] || join(homedir(), dot);
    return (await sh(m, `printf %s "\${${env}:-$HOME/${dot}}"`)).trim();
  },
  async find(m, h, id) {
    if (!/^[\w-]+$/.test(id)) return null;
    const root = await this.root(m, h);
    if (!m.ssh) return (await findLocal(root, pattern(h, id)))?.path ?? null;
    const glob = pattern(h, id).map(p => p.split('*').map(x => (x ? sq(x) : '')).join('*')).join('/');
    const r = await runScript(m, `ls -t ${sq(root)}/${glob} 2>/dev/null | head -n 1\n`, { timeout: 60_000 });
    return r.stdout.trim() || null;
  },
  async isDir(m, p) {
    if (!m.ssh) return !!(await exists(files.expandLocal(p)))?.isDirectory();
    const r = await runScript(m, `test -d ${sq(p)}\n`, { timeout: 30_000 });
    return r.code === 0;
  },
  async copy(m, from, to, folder) {
    if (!m.ssh) { await mkdir(folder ? to : dirname(to), { recursive: true }); await cp(from, to, { recursive: folder, force: true }); return; }
    await sh(m, folder ? `mkdir -p ${sq(to)} && cp -R ${sq(from)}/. ${sq(to)}/\n` : `mkdir -p "$(dirname ${sq(to)})" && cp ${sq(from)} ${sq(to)}\n`);
  },
  async send(from, src, to, dst, folder, edit) {
    // a transcript is text: core/files reads it on one machine and writes it on the other
    if (!folder) { const b = await files.readBytes(from, src); await files.write(to, dst, edit ? edit(Buffer.from(b).toString('utf8')) : b); return; }
    // a folder goes as a tar stream from one machine's tar to the other's
    if (!to.ssh) await mkdir(dst, { recursive: true });
    const a = spawnOn(from, ['tar', '-C', src, '-cf', '-', '.'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const b = spawnOn(to, to.ssh ? ['sh', '-c', 'mkdir -p "$1" && exec tar -C "$1" -xf -', 'sh', dst] : ['tar', '-C', dst, '-xf', '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
    a.stdout!.pipe(b.stdin!);
    await Promise.all([wait(a, 'tar'), wait(b, 'tar')]);
  },
};
