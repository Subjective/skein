// A thread's background processes (ThreadMeta.tasks), kept by its driver: each change goes to the thread at once.
import type { BgTask } from '../../shared/types';

export class TaskList {
  private list: BgTask[] = [];
  constructor(private push: (tasks: BgTask[] | undefined) => void) {}

  get all(): readonly BgTask[] { return this.list; }
  get(id: string) { return this.list.find(t => t.id === id); }
  get running() { return this.list.filter(t => t.status === 'running'); }

  /** A new one (or news of one already listed). */
  add(t: BgTask) {
    const i = this.list.findIndex(x => x.id === t.id);
    if (i < 0) this.list = [...this.list, t];
    else this.list = this.list.map((x, j) => (j === i ? { ...x, ...t, started: x.started } : x));
    this.emit();
  }

  /** It ended: how, and with what exit code when it was a command. An ended one keeps how it first ended. */
  end(id: string, status: Exclude<BgTask['status'], 'running'>, exit?: number) {
    const t = this.get(id);
    if (!t || (t.status !== 'running' && !(t.status === 'done' && status !== 'done'))) return;
    this.patch(id, { status, ended: t.ended ?? Date.now(), ...(exit != null ? { exit } : {}) });
  }

  patch(id: string, p: Partial<BgTask>) {
    if (!this.get(id)) return;
    this.list = this.list.map(t => (t.id === id ? { ...t, ...p } : t));
    this.emit();
  }

  dismiss(id: string) { const n = this.list.length; this.list = this.list.filter(t => t.id !== id); if (this.list.length !== n) this.emit(); }

  /** Your next message clears the ended ones. */
  clearEnded() { const n = this.list.length; this.list = this.list.filter(t => t.status === 'running'); if (this.list.length !== n) this.emit(); }

  /** The harness process went away, and its background processes with it. */
  stopAll() {
    if (!this.running.length) return;
    const now = Date.now();
    this.list = this.list.map(t => (t.status === 'running' ? { ...t, status: 'stopped', ended: now } : t));
    this.emit();
  }

  private emit() { this.push(this.list.length ? this.list : undefined); }
}

/** The exit code a summary names ("Background command "pnpm dev" failed with exit code 1"). */
export const exitOf = (s?: string): number | undefined => {
  const m = s?.match(/exit code:? ?(-?\d+)/i);
  return m ? Number(m[1]) : undefined;
};
