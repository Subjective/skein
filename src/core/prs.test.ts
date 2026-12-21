// A thread's PRs: found from its links and its pushes, kept, and looked up with gh.
import { describe, expect, it } from 'vitest';
import type { Machine, ThreadEvent, ThreadMeta } from '../shared/types';
import { countChecks, prRefs, Prs } from './prs';

const ev: ThreadEvent[] = [
  { t: 'text', id: 'a', text: 'Opened https://github.com/o/r/pull/12 for it.' },
  { t: 'tool', id: 'b', name: 'Bash', arg: 'git push -u origin feat', status: 'done', out: 'To github.com:o/r.git\n * [new branch]      feat -> feat\nbranch \'feat\' set up to track \'origin/feat\'.' },
  { t: 'tool', id: 'c', name: 'Bash', arg: 'git push --force-with-lease', status: 'done', out: ' + 1234567...89abcde stack-2 -> stack-2 (forced update)' },
  { t: 'tool', id: 'd', name: 'Bash', arg: 'git log', status: 'done', out: '* [new branch] not-a-push -> x' },
  { t: 'sub', id: 'e', name: 'x', task: 'y', status: 'done', events: [{ t: 'tool', id: 'f', name: 'Bash', arg: 'gh pr create', status: 'done', out: 'https://github.com/o/r/pull/13\n' }] },
];

describe('prs', () => {
  it('finds PR links anywhere in the thread and the branches it pushed', () => {
    expect(prRefs(ev)).toEqual({ urls: ['https://github.com/o/r/pull/12', 'https://github.com/o/r/pull/13'], branches: ['feat', 'stack-2'] });
  });
  it('counts checks as GitHub rolls them up', () => {
    expect(countChecks([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS' }, { status: 'COMPLETED', conclusion: 'FAILURE' }, { state: 'SUCCESS' }, { state: 'PENDING' }])).toEqual({ pass: 2, fail: 1, pending: 2 });
  });
  it('gathers the PRs of several threads, one PR shared by two, and keeps what it found', async () => {
    const threads = new Map<string, ThreadMeta>([
      ['t1', { id: 't1', harness: 'claude', machine: 'local', dir: '/w', title: 'one', createdAt: 0, updatedAt: 0, status: 'idle' }],
      ['t2', { id: 't2', harness: 'codex', machine: 'local', dir: '/w', title: 'two', createdAt: 0, updatedAt: 0, status: 'idle', prs: ['https://github.com/o/r/pull/12'] }],
    ]);
    const calls: string[][] = [];
    const pr = (n: number, x: object = {}) => ({ number: n, title: 'PR ' + n, state: 'OPEN', isDraft: false, url: `https://github.com/o/r/pull/${n}`, updatedAt: new Date(n * 1000).toISOString(), statusCheckRollup: [], ...x });
    const prs = new Prs({
      thread: id => threads.get(id), machine: () => ({ id: 'local' } as Machine),
      history: async id => (id === 't1' ? ev : []),
      update: (id, p) => threads.set(id, { ...threads.get(id)!, ...p }),
      gh: async (_m, _d, args) => {
        calls.push(args);
        if (args[1] === 'list') return JSON.stringify(args[3] === 'feat' ? [pr(14, { state: 'MERGED' })] : []);
        const n = Number(/(\d+)$/.exec(args[2])![1]);
        return JSON.stringify(pr(n, n === 13 ? { isDraft: true } : {}));
      },
    });
    const got = await prs.of(['t1', 't2']);
    expect(got.map(p => [p.n, p.state, p.threads])).toEqual([[14, 'merged', ['t1']], [13, 'draft', ['t1']], [12, 'open', ['t1', 't2']]]);
    expect(threads.get('t1')!.prs).toEqual(['https://github.com/o/r/pull/12', 'https://github.com/o/r/pull/13', 'https://github.com/o/r/pull/14']);
    // a minute's cache: asking again calls gh no more
    const n = calls.length;
    await prs.of(['t1', 't2']);
    expect(calls.length).toBe(n);
  });
});
