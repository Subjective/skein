// The queue of messages sent while a turn runs (ThreadMeta.queue), for the harnesses that keep none Skein can list,
// reorder and edit (Claude Code, Antigravity, Pi). Each starts a turn of its own when the one before it ends; a stop or
// an error pauses it (as Codex's own does) until you resume it or start a turn.
import type { ChatSend } from '../../shared/api';
import type { Queued, ThreadMeta } from '../../shared/types';
import type { ChatHost } from '../chat';

export abstract class QueuedDriver {
  protected running = false;
  /** The queued message being edited: it waits, and so does the queue once it is the head. */
  private held: string | null = null;

  constructor(protected id: string, protected host: ChatHost) {}

  abstract send(msg: ChatSend): Promise<void>;
  protected get t(): ThreadMeta { return this.host.thread(this.id); }
  protected get queue(): Queued[] { return this.t.queue ?? []; }
  protected setQueue(queue: Queued[], paused = this.t.queuePaused) { this.host.update(this.id, { queue, queuePaused: queue.length > 0 && !!paused }); }

  /** The turn ended: the next one starts, unless a stop or an error paused the queue. */
  protected nextQueued() {
    const [head, ...rest] = this.queue;
    if (!head || this.t.queuePaused || this.running || head.id === this.held) return;
    this.setQueue(rest);
    void this.send({ text: head.text, images: head.images });
  }
  /** Into the running turn, else as the next turn. */
  async steerQueued(id: string): Promise<void> {
    const m = this.queue.find(x => x.id === id); if (!m) return;
    this.setQueue(this.queue.filter(x => x !== m), this.running && this.t.queuePaused);
    await this.send({ text: m.text, images: m.images });
  }
  async dropQueued(id: string): Promise<void> { this.setQueue(this.queue.filter(x => x.id !== id)); }
  async editQueued(id: string, text: string, images?: string[]): Promise<void> { this.setQueue(this.queue.map(x => (x.id === id ? { ...x, text, images: images ?? x.images } : x))); }
  async orderQueue(ids: string[]): Promise<void> {
    const q = this.queue, by = new Map(q.map(x => [x.id, x]));
    this.setQueue([...ids.flatMap(i => by.get(i) ?? []), ...q.filter(x => !ids.includes(x.id))]);
  }
  async resumeQueue(): Promise<void> { this.setQueue(this.queue, false); this.nextQueued(); }
  async holdQueued(id: string | null): Promise<void> { this.held = id; if (!id) this.nextQueued(); }
}
