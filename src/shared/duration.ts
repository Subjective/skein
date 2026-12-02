import type { ThreadEvent } from './types';

// How long something took, as the app shows it everywhere: 42s, 1m 6s, 1h 5m. No zero padding (Josh, 2026-11-23).
export const dur = (ms: number): string => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

type Worked = Extract<ThreadEvent, { t: 'worked' }>;
/** How long a reply worked, from the start of its first stretch of work to the end of its last: a background subagent
 *  or command that ends after the turn wakes the agent in a turn of its own, and the time waited for it counts. A stop
 *  in between (Codex's Continue) doesn't: the time you took to continue isn't work. Without end times, the stretches
 *  add up. `from`: when a clock would have to start to read that time at the last end (a reply still working counts on
 *  from there); none after a stop. */
export function workedSpan(reply: ThreadEvent[]): { ms: number; from?: number } | undefined {
  let total = 0, start: number | undefined, end: number | undefined, any = false, cut = false;
  for (const e of reply) {
    if (e.t === 'interrupted') { cut = true; continue; }
    if (e.t !== 'worked') continue;
    const w = e as Worked;
    any = true;
    if (w.end != null && end != null && start != null && !cut) { end = Math.max(end, w.end); }
    else {
      if (start != null && end != null) total += end - start;
      if (w.end != null) { start = w.end - w.ms; end = w.end; } else { total += w.ms; start = end = undefined; }
    }
    cut = false;
  }
  if (!any) return undefined;
  return start != null && end != null ? { ms: total + end - start, ...(cut ? {} : { from: start - total }) } : { ms: total };
}
export const workedMs = (reply: ThreadEvent[]) => workedSpan(reply)?.ms;
