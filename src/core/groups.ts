// Thread groups: Skein's own, kept apart from where a thread runs. A thread names its group (ThreadMeta.group);
// the groups themselves (name, colour, default workspace) are one list in the store.
import { randomUUID } from 'node:crypto';
import { GROUP_COLORS, type Group, type GroupColor } from '../shared/types';
import { emit } from './events';
import type { Store } from './store';

export class Groups {
  private list_: Group[];
  constructor(private store: Store) { this.list_ = store.get<Group[]>('groups') ?? []; }

  list() { return this.list_; }
  get(id: string) { return this.list_.find(g => g.id === id); }
  /** By id, else by name (case ignored): how the Skein MCP's tools name a group. */
  find(ref: string) { return this.get(ref) ?? this.list_.find(g => g.name.toLowerCase() === ref.trim().toLowerCase()); }

  create(name: string, color?: GroupColor): Group {
    // the next colour no group has yet, as Chrome picks one
    const used = new Set(this.list_.map(g => g.color));
    const g: Group = { id: 'g-' + randomUUID().slice(0, 8), name: name.trim() || 'Group', color: color ?? GROUP_COLORS.find(c => c !== 'grey' && !used.has(c)) ?? 'blue', createdAt: Date.now() };
    this.save([...this.list_, g]);
    return g;
  }

  update(id: string, patch: Partial<Omit<Group, 'id' | 'createdAt'>>): Group {
    const g = this.get(id);
    if (!g) throw new Error(`No group ${id}`);
    if (patch.color && !GROUP_COLORS.includes(patch.color)) throw new Error(`Not a group colour: ${patch.color}. One of ${GROUP_COLORS.join(', ')}`);
    const next = { ...g, ...patch, ...(patch.name !== undefined ? { name: patch.name.trim() || g.name } : {}) };
    if (patch.workspace === null) delete next.workspace;
    this.save(this.list_.map(x => (x.id === id ? next : x)));
    return next;
  }

  /** Put group `id` just before or after `target` (the sidebar's drag, J / K). */
  move(id: string, target: string, edge: 'before' | 'after') {
    const g = this.get(id); if (!g || id === target || !this.get(target)) return;
    const rest = this.list_.filter(x => x.id !== id), i = rest.findIndex(x => x.id === target);
    rest.splice(edge === 'before' ? i : i + 1, 0, g);
    this.save(rest);
  }

  remove(id: string) { this.save(this.list_.filter(g => g.id !== id)); }

  private save(next: Group[]) { this.list_ = next; this.store.set('groups', next); emit({ type: 'groups', groups: next }); }
}
