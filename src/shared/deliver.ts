// How message_thread puts a message into another thread: steer it into the running turn, start a turn, or wait in
// its queue. Messages from threads that wait next to each other in a queue are one batch (one item, each part with
// its own sender line), so the receiver takes them in one turn; the user's own queued messages are never merged.
import { fromText, joinFrom, splitFrom } from './skein';
import type { Queued, ThreadMeta } from './types';

export type Deliver = 'steer' | 'queue';

/** What happened: steered into the running turn (with `took` of the sender's own queued messages), sent as a new
 *  turn, or queued with `ahead` items before it; `batch` counts the thread messages in its queue item. */
export type Delivery = { how: 'steered' | 'sent' | 'queued'; took?: number; ahead?: number; batch?: number };

/** The parts of the thread's queue it needs (api.chat's). */
export interface QueueChat {
  send(id: string, msg: { text: string; queue?: boolean }): Promise<void>;
  editQueued(id: string, q: string, text: string): Promise<void>;
  dropQueued(id: string, q: string): Promise<void>;
  orderQueue(id: string, ids: string[]): Promise<void>;
}

const partText = (p: { thread: string; title: string; text: string }) => fromText(p.thread, p.title, p.text);

/** Deliver `text` (already carrying its sender line, from `from`) to thread `id`. `held` is the queue item being
 *  edited in the composer, which nothing touches. */
export async function deliver(chat: QueueChat, get: (id: string) => ThreadMeta, id: string, text: string, opts: { from?: string; deliver?: Deliver; held?: string | null } = {}): Promise<Delivery> {
  const t = get(id), queue = (): Queued[] => get(id).queue ?? [];
  const free = (q: Queued) => q.id !== opts.held && !q.images?.length;
  if (t.status !== 'running' && t.status !== 'wait') { await chat.send(id, { text, queue: true }); return { how: 'sent' }; }

  // steer: only into a turn at work (one waiting on the user keeps it queued), taking along what the sender
  // already queued there, so its messages arrive in order; other threads' messages stay where they are
  if ((opts.deliver ?? 'steer') === 'steer' && t.status === 'running') {
    const mine: string[] = [];
    if (opts.from) for (const q of queue().filter(free)) {
      const parts = splitFrom(q.text); if (!parts) continue;
      const own = parts.filter(p => p.thread === opts.from), rest = parts.filter(p => p.thread !== opts.from);
      if (!own.length) continue;
      mine.push(...own.map(partText));
      if (rest.length) await chat.editQueued(id, q.id, joinFrom(rest.map(partText)));
      else await chat.dropQueued(id, q.id);
    }
    await chat.send(id, { text: joinFrom([...mine, text]) });
    return { how: 'steered', ...(mine.length ? { took: mine.length } : {}) };
  }

  // queue: onto the batch at the end of the queue when there is one, else as an item of its own
  const q = queue(), tail = q[q.length - 1], parts = tail && free(tail) ? splitFrom(tail.text) : null;
  if (tail && parts) {
    await chat.editQueued(id, tail.id, joinFrom([tail.text, text]));
    // the turn may have taken it meanwhile: then it goes in on its own
    if (queue().some(x => x.id === tail.id && x.text.endsWith(text))) return { how: 'queued', ahead: q.length - 1, batch: parts.length + 1 };
  }
  const before = queue().length;
  await chat.send(id, { text, queue: true });
  return { how: 'queued', ahead: before, batch: 1 };
}

/** Split a batch in a thread's queue into one item per message, in its place. Only while a turn runs: with none, a
 *  new message would start one rather than wait. */
export async function splitQueued(chat: QueueChat, get: (id: string) => ThreadMeta, id: string, q: string): Promise<void> {
  const t = get(id), item = t.queue?.find(x => x.id === q), parts = item ? splitFrom(item.text) : null;
  if (!item || !parts || parts.length < 2) return;
  if (t.status !== 'running' && t.status !== 'wait') throw new Error('A batch splits while a turn runs. Resume the queue, or steer it.');
  await chat.editQueued(id, q, partText(parts[0]));
  const before = new Set((get(id).queue ?? []).map(x => x.id));
  for (const p of parts.slice(1)) await chat.send(id, { text: partText(p), queue: true });
  const now = (get(id).queue ?? []).map(x => x.id), added = now.filter(x => !before.has(x));
  // the new ones right under the first part, where the batch was
  const rest = now.filter(x => before.has(x)), at = rest.indexOf(q) + 1;
  if (added.length && at > 0 && at < rest.length) await chat.orderQueue(id, [...rest.slice(0, at), ...added, ...rest.slice(at)]);
}
