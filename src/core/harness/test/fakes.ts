// Test doubles shared by the harness tests: an in-memory ChatHost.
import type { ChatHost } from '../../chat';
import type { Machine, ThreadEvent, ThreadMeta } from '../../../shared/types';

export function fakeHost(threads: Partial<ThreadMeta>[], machine: Partial<Machine> = {}) {
  const map = new Map<string, ThreadMeta>();
  for (const t of threads) map.set(t.id!, { harness: 'claude', machine: 'local', dir: process.cwd(), title: 'New thread', createdAt: 0, updatedAt: 0, status: 'idle', ...t } as ThreadMeta);
  const events: { thread: string; e: ThreadEvent; replace?: boolean }[] = [];
  /** host.drop calls, each with how many events had come before it. */
  const drops: { at: number; ids: string[] }[] = [];
  const statuses: string[] = [];
  const closings: boolean[] = [];
  let owns = 0;
  const m: Machine = { id: 'local', name: 'This computer', link: 'up', has: ['claude', 'codex'], ...machine };
  const host: ChatHost = {
    machine: () => m,
    thread: id => { const t = map.get(id); if (!t) throw new Error('no thread ' + id); return t; },
    update: (id, patch) => { const t = { ...map.get(id)!, ...patch }; map.set(id, t); if (patch.status) statuses.push(patch.status); },
    event: (thread, e, replace) => { events.push({ thread, e, replace }); },
    closing: (_id, on) => { closings.push(on); },
    own: () => { owns++; },
    drop: (_thread, ids) => { drops.push({ at: events.length, ids }); },
  };
  /** Events as the UI would hold them: replaces applied in place, drops taking events out. `cut` also does what the
   *  chat does on an edit before the harness answers: cuts back to just before that event, after the first n events. */
  const view = (cut?: { id: string; after: number }) => {
    let out: ThreadEvent[] = [];
    const dropAt = (n: number) => { for (const d of drops) if (d.at === n) out = out.filter(x => !d.ids.includes(x.id)); };
    events.forEach(({ e }, n) => {
      dropAt(n);
      if (cut && cut.after === n) { const i = out.findIndex(x => x.id === cut.id); if (i >= 0) out = out.slice(0, i); }
      const i = out.findIndex(x => x.id === e.id); if (i >= 0) out[i] = e; else out.push(e);
    });
    dropAt(events.length);
    return out;
  };
  return { host, events, drops, statuses, closings, owns: () => owns, view, thread: (id: string) => map.get(id)! };
}

export const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
export async function until(f: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error('timed out waiting'); await tick(5); }
}
