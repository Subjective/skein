// A selection the page's own selection may not hold: a code editor's Vim VISUAL, which CodeMirror draws itself. The
// editor that has the keys registers it under its tab, so Add to Chat (mod-l, mod-shift-s, the bar) can still quote it.
export interface Picked { text: string; src: string; rect: DOMRect | null;
  /** A picture to attach with the quote (an annotated page element), taken once it is quoted. */ shot?: () => Promise<string | null> }

/** `get`: the selection, if any; `done`: it was quoted (the editor leaves VISUAL, as the thread reader does). */
export interface SelSource { get(): Picked | null; done(): void }

const by = new Map<string, SelSource>();
export function registerSel(tabId: string, f: SelSource): () => void {
  by.set(tabId, f);
  return () => { if (by.get(tabId) === f) by.delete(tabId); };
}
export const selOf = (tabId: string): Picked | null => by.get(tabId)?.get() ?? null;
export const selDone = (tabId: string) => by.get(tabId)?.done();
