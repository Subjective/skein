// A thread's pull requests, for pages (the skein bridge's prs): found in what the thread did, not from the branch it is
// on now (a thread switches branches, and stacks PRs in worktrees). A PR is the thread's once its link shows in the
// thread (a reply, a tool's input or output: `gh pr create` prints it) or it is the PR of a branch the thread pushed
// (`git push` output); it stays the thread's (ThreadMeta.prs). Each PR's title, state and checks come from gh on the
// thread's machine, at most once a minute while a page asks.
import type { Machine, PrInfo, PrState, ThreadEvent, ThreadMeta } from '../shared/types';
import { expandLocal } from './files';
import { log } from './log';
import { run } from './exec';
import { sq, sqPath } from './shell';

const PR_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;
const PUSHED = /(?:\[new branch\]|[0-9a-f]{7,}\.{2,3}[0-9a-f]{7,})\s+\S+\s+->\s+(\S+)/g;

/** The PR links in a thread's events, and the branches it pushed. */
export function prRefs(events: ThreadEvent[]): { urls: string[]; branches: string[] } {
  const urls = new Set<string>(), branches = new Set<string>();
  const scan = (s: string | undefined) => { if (s) for (const m of s.matchAll(PR_URL)) urls.add(`https://github.com/${m[1]}/pull/${m[2]}`); };
  const walk = (list: ThreadEvent[]) => {
    for (const e of list) {
      if (e.t === 'text') scan(e.text);
      else if (e.t === 'tool') {
        scan(e.arg); scan(e.out);
        if (e.out && /\bgit\b[\s\S]*\bpush\b/.test(e.arg ?? '')) for (const m of e.out.matchAll(PUSHED)) branches.add(m[1].replace(/^refs\/heads\//, ''));
      } else if (e.t === 'sub' && e.events) walk(e.events);
    }
  };
  walk(events);
  return { urls: [...urls], branches: [...branches] };
}

type Rollup = { status?: string; conclusion?: string; state?: string }[];
interface GhPr { number: number; title: string; state: string; isDraft: boolean; url: string; updatedAt: string; statusCheckRollup?: Rollup }
const FIELDS = 'number,title,state,isDraft,url,updatedAt,statusCheckRollup';

/** Passed, failed and still running checks, as GitHub's rollup has them (check runs and commit statuses). */
export function countChecks(r: Rollup = []) {
  const c = { pass: 0, fail: 0, pending: 0 };
  for (const x of r) {
    const v = (x.conclusion || x.state || '').toUpperCase(), done = !x.status || x.status.toUpperCase() === 'COMPLETED';
    if (!done || v === 'PENDING' || v === 'EXPECTED' || !v) c.pending++;
    else if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(v)) c.pass++;
    else c.fail++;
  }
  return c;
}
export function toInfo(p: GhPr): Omit<PrInfo, 'threads'> {
  const repo = /github\.com\/([^/]+\/[^/]+)\/pull/.exec(p.url)?.[1] ?? '';
  const st = p.state.toUpperCase(), state: PrState = st === 'MERGED' ? 'merged' : st === 'CLOSED' ? 'closed' : p.isDraft ? 'draft' : 'open';
  return { url: p.url, repo, n: p.number, title: p.title, state, checks: countChecks(p.statusCheckRollup), updated: Date.parse(p.updatedAt) || 0 };
}

/** gh in a folder of a machine: spawned with its cwd here, through sh over ssh there. */
async function gh(m: Machine, dir: string, args: string[]): Promise<string> {
  if (m.ssh) {
    const r = await run(m, `sh -c ${sq(`cd ${sqPath(dir)} && gh ${args.map(sq).join(' ')}`)}`, { timeout: 20_000, batch: true });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `gh exited ${r.code}`);
    return r.stdout;
  }
  const { spawn } = await import('node:child_process');
  return new Promise((res, rej) => {
    const p = spawn('gh', args, { cwd: expandLocal(dir), windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } });
    let out = '', err = '';
    const timer = setTimeout(() => p.kill(), 20_000);
    p.stdout.setEncoding('utf8').on('data', d => (out += d));
    p.stderr.setEncoding('utf8').on('data', d => (err += d));
    p.on('error', e => { clearTimeout(timer); rej(e); });
    p.on('close', code => { clearTimeout(timer); if (code === 0) res(out); else rej(new Error(err.trim() || `gh exited ${code}`)); });
  });
}

export interface PrsHost {
  thread(id: string): ThreadMeta | undefined;
  machine(id: string): Machine;
  history(id: string): Promise<ThreadEvent[]>;
  update(id: string, patch: Partial<ThreadMeta>): void;
  /** gh, for tests. */
  gh?(m: Machine, dir: string, args: string[]): Promise<string>;
}

const FRESH = 50_000;

export class Prs {
  private info = new Map<string, { at: number; v: Omit<PrInfo, 'threads'> | null }>();
  private seen = new Map<string, number>();        // thread -> how many events were scanned
  private tried = new Map<string, number>();       // thread + branch -> when gh last looked for its PR
  constructor(private h: PrsHost) {}

  private run(m: Machine, dir: string, args: string[]) { return (this.h.gh ?? gh)(m, dir, args); }

  /** The PRs of these threads, newest first. */
  async of(ids: string[]): Promise<PrInfo[]> {
    const found = await Promise.all(ids.map(async id => {
      const t = this.h.thread(id); if (!t) return [];
      return this.find(t).catch(e => { log('prs', id, (e as Error).message); return t.prs ?? []; });
    }));
    const by = new Map<string, Set<string>>();
    ids.forEach((id, i) => { for (const url of found[i]) { const s = by.get(url) ?? new Set(); s.add(id); by.set(url, s); } });
    const out = await Promise.all([...by].map(async ([url, th]) => {
      const t = this.h.thread([...th][0])!, v = await this.look(url, t);
      return v ? { ...v, threads: [...th] } : null;
    }));
    return out.filter((x): x is PrInfo => !!x).sort((a, b) => b.updated - a.updated);
  }

  /** The thread's PR links: what it had, and what its new events add. */
  private async find(t: ThreadMeta): Promise<string[]> {
    const have = new Set(t.prs ?? []);
    const ev = await this.h.history(t.id);
    const n = ev.length;
    if (this.seen.get(t.id) !== n) {
      this.seen.set(t.id, n);
      const r = prRefs(ev);
      for (const u of r.urls) have.add(u);
      const m = this.h.machine(t.machine), now = Date.now();
      for (const b of r.branches) {
        const k = t.id + '\0' + b;
        if (now - (this.tried.get(k) ?? 0) < FRESH) continue;
        this.tried.set(k, now);
        const list = JSON.parse(await this.run(m, t.dir, ['pr', 'list', '--head', b, '--state', 'all', '--limit', '3', '--json', FIELDS]).catch(() => '[]')) as GhPr[];
        for (const p of list) { have.add(p.url); this.info.set(p.url, { at: now, v: toInfo(p) }); }
      }
    }
    const urls = [...have];
    if (urls.length !== (t.prs ?? []).length) this.h.update(t.id, { prs: urls });
    return urls;
  }

  private async look(url: string, t: ThreadMeta): Promise<Omit<PrInfo, 'threads'> | null> {
    const c = this.info.get(url);
    if (c && Date.now() - c.at < FRESH) return c.v;
    try {
      // a PR's link needs no repository: run it from home, since the thread's folder may be gone (a worktree)
      const p = JSON.parse(await this.run(this.h.machine(t.machine), '~', ['pr', 'view', url, '--json', FIELDS])) as GhPr;
      const v = toInfo(p); this.info.set(url, { at: Date.now(), v }); return v;
    } catch (e) {
      log('prs', url, (e as Error).message);
      this.info.set(url, { at: Date.now(), v: c?.v ?? null });
      return c?.v ?? null;
    }
  }
}
