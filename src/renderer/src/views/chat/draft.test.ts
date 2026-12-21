import { describe, expect, it, vi } from 'vitest';
import { draftStore, wordAt } from './draft';

describe('composer drafts', () => {
  it('only redraws the controls when the send state, images or quotes change', () => {
    const draft = { text: '', images: [], quotes: [] };
    const store = draftStore({ draft });
    const initial = store.controls();
    store.set({ ...draft, text: '  ' });
    expect(store.controls()).toBe(initial);
    store.set({ ...draft, text: 'Begin' });
    const ready = store.controls();
    expect(ready).not.toBe(initial);
    store.set({ ...draft, text: 'Begin typing' });
    expect(store.controls()).toBe(ready);
    const withImage = { ...draft, images: ['sample'] };
    store.set(withImage);
    const image = store.controls();
    expect(image).not.toBe(ready);
    store.set({ ...withImage, quotes: [{ id: 'q', text: 'quote', src: 'ev:1:id' }] });
    expect(store.controls()).not.toBe(image);
    const quote = store.controls();
    store.set(draft);
    expect(store.controls()).not.toBe(quote);
  });

  it('updates every view of a shared draft synchronously, leaving a separate edit box alone', () => {
    const draft = { text: '', images: [], quotes: [] };
    const thread = { draft }, edit = { draft };
    const first = vi.fn(), second = vi.fn(() => thread.draft.text), other = vi.fn();
    const store = draftStore(thread), initial = store.snapshot();
    const off = store.subscribe(first);
    draftStore(thread).subscribe(second);
    draftStore(edit).subscribe(other);
    store.set({ ...draft, text: 'H' });
    expect(store.snapshot()).not.toBe(initial);
    off();
    store.set({ ...draft, text: 'Hi' });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second.mock.results.map(x => x.value)).toEqual(['H', 'Hi']);
    expect(other).not.toHaveBeenCalled();
    expect(edit.draft).toBe(draft);
  });
});

describe('composer menu word', () => {
  it('looks up a word at the caret, including after Unicode spaces or a line break', () => {
    expect(wordAt('/model', 0)).toBeNull();
    expect(wordAt('/model', 1)).toEqual({ kind: 'slash', from: 0, q: '/' });
    expect(wordAt('x\u2003/skill:a-b_2 later', 14)).toEqual({ kind: 'slash', from: 2, q: '/skill:a-b_2' });
    expect(wordAt('x\n@src/ui.ts', 12)).toEqual({ kind: 'at', from: 2, q: 'src/ui.ts' });
    expect(wordAt('x\t@dir', 3)).toEqual({ kind: 'at', from: 2, q: '' });
  });
  it('keeps long paths intact and checks their real word boundary', () => {
    const q = 'folder/'.repeat(30), text = 'before @' + q;
    expect(wordAt(text, text.length)).toEqual({ kind: 'at', from: 7, q });
    const embedded = 'a@' + 'b'.repeat(127);
    expect(wordAt(embedded, embedded.length)).toBeNull();
  });
  it('rejects embedded markers, duplicate @ and path separators in a command', () => {
    for (const text of ['bare', 'a@b', '/model ', 'a/x', ' /usr/bin', '@one@two']) {
      expect(wordAt(text, text.length)).toBeNull();
    }
  });
});
