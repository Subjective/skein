import { describe, expect, it } from 'vitest';
import { idleThreads } from './autoArchive';
import type { ThreadMeta } from './types';

const DAY = 24 * 60 * 60_000, now = 1_000 * DAY;
const T = (id: string, age: number, x: Partial<ThreadMeta> = {}): ThreadMeta =>
  ({ id, harness: 'claude', machine: 'local', dir: '/w', title: id, createdAt: 0, updatedAt: now - age * DAY, status: 'idle', ...x });
const idle = (all: ThreadMeta[], days = 7, open: string[] = []) => idleThreads(all, days, new Set(open), now).map(t => t.id);

describe('auto-archive', () => {
  it('takes threads idle for the days set, whatever their number', () => {
    const all = [T('new', 1), T('week', 7), T('old', 30)];
    expect(idle(all)).toEqual(['week', 'old']);
    expect(idle(all, 8)).toEqual(['old']);
    expect(idle(all, 1)).toEqual(['new', 'week', 'old']);
  });

  it('leaves pinned, open, unread, working and waiting threads, and ones already archived', () => {
    expect(idle([
      T('pinned', 30, { pinned: true }), T('open', 30), T('unread', 30, { status: 'unread' }), T('running', 30, { status: 'running' }),
      T('wait', 30, { status: 'wait' }), T('queued', 30, { queue: [{ id: 'q', text: 'next' }] }), T('elsewhere', 30, { external: 1 }),
      T('bg', 30, { tasks: [{ id: 'b', kind: 'shell', label: 'dev', status: 'running', started: 0 }] }),
      T('archived', 30, { archived: true }),
      T('error', 30, { status: 'error' }), T('bgdone', 30, { tasks: [{ id: 'b', kind: 'shell', label: 'dev', status: 'done', started: 0 }] }),
    ], 7, ['open'])).toEqual(['error', 'bgdone']);
  });

  it('gives a restored thread the same days again', () => {
    expect(idle([T('back', 30, { restoredAt: now - 6 * DAY }), T('again', 30, { restoredAt: now - 8 * DAY })])).toEqual(['again']);
  });

  it('counts side chats as part of their thread, never on their own', () => {
    const side = (id: string, of: string, age: number, x: Partial<ThreadMeta> = {}) => T(id, age, { side: true, parent: { id: of }, ...x });
    expect(idle([T('a', 30), side('a1', 'a', 2), T('b', 30), side('b1', 'b', 20), T('c', 30), side('c1', 'c', 2, { archived: true }), T('d', 30), side('d1', 'd', 20)], 7, ['d1'])).toEqual(['b', 'c']);
  });
});
