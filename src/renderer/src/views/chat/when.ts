import { useSyncExternalStore } from 'react';

/** How long ago a reply finished, as the row under it reads: "just now", "5m ago", "2h ago", "3d ago", then the date. */
export function replyAgo(t: number, now = Date.now()): string {
  const m = Math.max(0, now - t) / 60_000;
  if (m < 1) return 'just now';
  if (m < 60) return `${Math.floor(m)}m ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  if (m < 7 * 1440) return `${Math.floor(m / 1440)}d ago`;
  const y = new Date(t).getFullYear() !== new Date(now).getFullYear();
  return (y ? (dayYear ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })) : (day ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }))).format(t);
}
// formatters made once: a date string with options builds a new one on every call (~0.3 ms, for every reply)
let day: Intl.DateTimeFormat | undefined, dayYear: Intl.DateTimeFormat | undefined;

/** The exact time, for the tooltip. */
let exact: Intl.DateTimeFormat | undefined;   // one formatter: making one per reply was a noticeable part of opening a long thread
export const exactTime = (t: number) => (exact ??= new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })).format(t);

// one clock for every reply's time, ticking only while one is on screen
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined, now = Date.now();
function subscribe(f: () => void) {
  subs.add(f);
  if (!timer) { now = Date.now(); timer = setInterval(() => { now = Date.now(); subs.forEach(s => s()); }, 15_000); }
  return () => { subs.delete(f); if (!subs.size) { clearInterval(timer); timer = undefined; } };
}
/** The current time, updated every 15 seconds while a component uses it. */
export const useNow = () => useSyncExternalStore(subscribe, () => now);
