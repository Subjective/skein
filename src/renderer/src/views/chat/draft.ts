import type { Draft } from './state';

/** A thread (shared by any tabs showing it), an edit box or a launcher. These outlive changes of their draft. */
export interface DraftBox { draft: Draft }

// A keystroke only changes the composer. Notify its other views too, without asking the transcript or unrelated
// chats to redraw. Replacing a whole box (starting an edit, changing threads) still comes from the parent.
function changesFor(box: DraftBox) {
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe(f: () => void) { listeners.add(f); return () => listeners.delete(f); },
    snapshot: () => version,
    set(draft: Draft) { box.draft = draft; version++; for (const f of listeners) f(); },
  };
}
const changes = new WeakMap<DraftBox, ReturnType<typeof changesFor>>();
export function draftStore(box: DraftBox) {
  let store = changes.get(box);
  if (!store) { store = changesFor(box); changes.set(box, store); }
  return store;
}

export type Pop = { kind: 'slash' | 'at'; from: number; q: string } | null;

/** Only the word just before the caret can open a menu. Avoid scanning the whole draft on every change. */
export function wordAt(text: string, pos: number): Pop {
  // Search a small suffix first. A long path or command with no boundary in that suffix needs the full prefix.
  const start = Math.max(0, pos - 128), tail = text.slice(start, pos);
  const before = start && !/\s/.test(tail) ? text.slice(0, pos) : tail;
  const word = /(?:^|\s)(\/[\w:-]*|@[^\s@]*)$/.exec(before)?.[1];
  if (!word) return null;
  const from = pos - word.length;
  return word[0] === '/' ? { kind: 'slash', from, q: word } : { kind: 'at', from, q: word.slice(1) };
}
