// A side chat is a real fork: the harness's record of it starts with the parent's conversation up to the fork
// point, which the model keeps as context. The side chat shows only what came after (the mockup's side chat: the
// fork marker, then its own messages), so its history drops the turns it carried over.
import type { ThreadEvent } from '../shared/types';

/** How many of your messages a fork at `at` carries over: those up to that event (all of them when it is not found). */
export function carriedPrompts(parent: ThreadEvent[], at?: string): number {
  return carriedEvents(parent, at).filter(e => e.t === 'user').length;
}

/** The parent's events a fork at `at` carries over: the turns up to and including that event's (all of them when it
 *  is not found). */
export function carriedEvents(parent: ThreadEvent[], at?: string): ThreadEvent[] {
  const i = at ? parent.findIndex(e => e.id === at) : -1;
  if (i < 0) return parent;
  const next = parent.findIndex((e, j) => j > i && e.t === 'user');
  return next < 0 ? parent : parent.slice(0, next);
}

/** A side chat's own events: everything from its first message of its own on. */
export function ownEvents(events: ThreadEvent[], carried: number): ThreadEvent[] {
  if (carried <= 0) return events;
  let n = 0;
  const i = events.findIndex(e => e.t === 'user' && ++n > carried);
  return i < 0 ? [] : events.slice(i);
}
