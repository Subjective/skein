import { describe, expect, it } from 'vitest';
import type { BgTask } from '../../shared/types';
import { exitOf, TaskList } from './tasks';

describe('background processes (TaskList)', () => {
  const shell = (id: string): BgTask => ({ id, kind: 'shell', label: id, status: 'running', started: 1 });

  it('adds, ends once (a later failure or stop corrects a guessed done), dismisses only ended ones, and clears them', () => {
    let seen: BgTask[] | undefined;
    const l = new TaskList(t => (seen = t));
    l.add(shell('a')); l.add(shell('b')); l.add({ ...shell('a'), label: 'a2' });
    expect(seen?.map(t => [t.id, t.label])).toEqual([['a', 'a2'], ['b', 'b']]);
    l.end('a', 'done'); l.end('a', 'failed', 1); l.end('a', 'stopped');
    expect(l.get('a')).toMatchObject({ status: 'failed', exit: 1 });
    l.dismiss('a');
    expect(seen?.map(t => t.id)).toEqual(['b']);
    l.stopAll();
    expect(l.get('b')?.status).toBe('stopped');
    l.clearEnded();
    expect(seen).toBeUndefined();
  });

  it('reads the exit code from a summary', () => {
    expect(exitOf('Background command "x" completed (exit code 0)')).toBe(0);
    expect(exitOf('failed with exit code 127')).toBe(127);
    expect(exitOf('Agent "Explore" finished')).toBeUndefined();
  });
});
