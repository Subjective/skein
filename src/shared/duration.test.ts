import { describe, expect, it } from 'vitest';
import { dur, workedMs, workedSpan } from './duration';

describe('dur', () => {
  it('reads without zero padding', () => {
    expect(dur(4_200)).toBe('4s');
    expect(dur(59_400)).toBe('59s');
    expect(dur(59_600)).toBe('1m 0s');
    expect(dur(66_000)).toBe('1m 6s');
    expect(dur(125_000)).toBe('2m 5s');
    expect(dur(3_725_000)).toBe('1h 2m');
  });
});

describe('workedSpan', () => {
  const w = (ms: number, end?: number) => ({ t: 'worked' as const, id: 'w' + ms + ':' + end, ms, ...(end != null ? { end } : {}) });
  it('one stretch is its own time', () => expect(workedSpan([w(9000, 50_000)])).toEqual({ ms: 9000, from: 41_000 }));
  it('a turn the agent started by itself (a background subagent ended) runs on from the first: the wait counts', () => {
    // 40s of work, 3 minutes waiting on subagents, then 20s more
    const t0 = 1_000_000;
    expect(workedMs([w(40_000, t0 + 40_000), { t: 'text', id: 'x', text: 'Waiting on the agents.' }, w(20_000, t0 + 240_000)])).toBe(240_000);
  });
  it('a stop in between: the stretches add up, the time before Continue left out', () => {
    expect(workedSpan([w(10_000, 10_000), { t: 'interrupted', id: 'i' }, w(5000, 600_000)])).toEqual({ ms: 15_000, from: 585_000 });
    expect(workedSpan([w(10_000, 10_000), { t: 'interrupted', id: 'i' }])).toEqual({ ms: 10_000 });
  });
  it('without end times the stretches add up', () => expect(workedSpan([w(3000), w(4000)])).toEqual({ ms: 7000 }));
  it('nothing worked: none', () => expect(workedSpan([{ t: 'text', id: 'x', text: 'hi' }])).toBeUndefined());
});
