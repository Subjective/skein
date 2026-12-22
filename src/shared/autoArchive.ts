// Which threads auto-archive puts away (Settings > General): the ones nothing has happened in for a number of days.
import type { ThreadMeta } from './types';

/** The days it starts on when it is first turned on. */
export const ARCHIVE_DAYS = 7;
export const MAX_ARCHIVE_DAYS = 999;
const DAY = 24 * 60 * 60_000;

/** It works, waits on you, or holds something you haven't seen or sent. */
const busy = (t: ThreadMeta) => ['running', 'wait', 'unread'].includes(t.status) || !!t.external
  || !!t.queue?.length || !!t.steers?.length || !!t.tasks?.some(x => x.status === 'running');

/** The threads with no activity for `days`, leaving out pinned and busy ones and those in `open` (shown in a tab).
 *  A thread's side chats count as part of it: they are never archived on their own, and one in use keeps it. */
export function idleThreads(all: ThreadMeta[], days: number, open: ReadonlySet<string>, now = Date.now()): ThreadMeta[] {
  const since = now - days * DAY;
  const kept = (t: ThreadMeta) => busy(t) || open.has(t.id) || Math.max(t.updatedAt, t.restoredAt ?? 0) > since;
  const bySide = new Set(all.filter(t => t.side && !t.archived && t.parent && kept(t)).map(t => t.parent!.id));
  return all.filter(t => !t.archived && !t.side && !t.pinned && !kept(t) && !bySide.has(t.id));
}
