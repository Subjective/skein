// When a thread can move (DECISIONS "Moving a thread"). Shared so the confirm dialog says why before main refuses.
import type { Harness, Machine, ThreadMeta } from './types';

const NAME: Record<Harness, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', pi: 'Pi' };

/** The side chats that go with a thread when it moves: they run where it runs. */
export const sidesOf = (all: ThreadMeta[], id: string) => all.filter(x => x.side && x.parent?.id === id);

/** Why the thread can't move to `dir` on `to`, in plain words, or null when it can. Its side chats move with it,
 *  so one of them working or waiting holds it too. */
export function moveBlocked(t: ThreadMeta, to: Machine, dir: string, sides: ThreadMeta[] = []): string | null {
  if (t.status === 'running') return 'It is working. It can move once its turn ends.';
  if (t.status === 'wait') return 'It is waiting on you. Answer it, then move it.';
  if (sides.some(x => x.status === 'running')) return 'One of its side chats is working. It can move once that turn ends.';
  if (sides.some(x => x.status === 'wait')) return 'One of its side chats is waiting on you. Answer it, then move it.';
  if (t.machine === to.id && t.dir === dir) return 'It is already there.';
  if (to.ssh && to.link !== 'up') return `${to.name} isn’t connected.`;
  if (!to.has.includes(t.harness)) return `${NAME[t.harness]} isn’t installed on ${to.name}.`;
  // agy keeps its conversations in a store of its own, with no way to hand one to another machine
  if (t.harness === 'agy' && t.machine !== to.id && t.sessionId) return 'An Antigravity thread can only move to another folder on the same machine.';
  return null;
}
