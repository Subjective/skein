import { describe, expect, it, vi } from 'vitest';
import type { ThreadEvent } from '@shared/types';
import { drop, incoming, log, mergeSnapshot, outgoing, QI, rememberQuotes, syncQuotes, TK, tokenOf, withIcons } from './state';

const history = vi.hoisted(() => ({ events: [] as ThreadEvent[] }));
vi.mock('../../api', () => ({ api: { threads: { history: async () => history.events } } }));

describe('mergeSnapshot', () => {
  it('leaves the original snapshot intact, with or without a push arriving during the read', () => {
    const snap: ThreadEvent[] = Array.from({ length: 500 }, (_, i) => ({ t: 'text', id: String(i), text: String(i) }));
    const pushed: ThreadEvent[] = [{ t: 'user', id: 'live', text: 'hello' }];
    const original = snap.slice();
    expect(mergeSnapshot(snap, [])).toEqual(original);
    expect(mergeSnapshot(snap, pushed)).toEqual([...original, ...pushed]);
    expect(snap).toEqual(original);
  });
  it('a Codex first prompt shows once: the rollout line and the live prompt are one message', () => {
    // the history load starts as the thread opens; the prompt is pushed (client id) before the rollout comes back (u-0)
    const snap: ThreadEvent[] = [{ t: 'user', id: 'u-0', text: 'Fix the build' }];
    const pushed: ThreadEvent[] = [{ t: 'user', id: 'c1d2', text: 'Fix the build', at: 1 }];
    expect(mergeSnapshot(snap, pushed)).toEqual(pushed);
  });
  it('keeps an earlier message with the same words, and anything not pushed', () => {
    const snap: ThreadEvent[] = [{ t: 'user', id: 'u-0', text: 'go on' }, { t: 'text', id: 'a-1', text: 'Done.' }, { t: 'user', id: 'u-2', text: 'go on' }];
    const pushed: ThreadEvent[] = [{ t: 'user', id: 'c9', text: 'go on' }];
    expect(mergeSnapshot(snap, pushed).map(e => e.id)).toEqual(['u-0', 'a-1', 'c9']);
  });
  it('same ids: the push wins (Claude names the transcript line with the id it sent)', () => {
    const snap: ThreadEvent[] = [{ t: 'user', id: 'x', text: 'hi' }, { t: 'text', id: 'y', text: 'Hel' }];
    const pushed: ThreadEvent[] = [{ t: 'text', id: 'y', text: 'Hello' }];
    expect(mergeSnapshot(snap, pushed).map(e => e.id)).toEqual(['x', 'y']);
  });
});

describe('drop', () => {
  it('a rewind outside the chat takes out the turns it left, and keeps the rest in order', async () => {
    history.events = [{ t: 'user', id: 'u1', text: 'ONE' }, { t: 'text', id: 'm1', text: 'one' }, { t: 'user', id: 'u2', text: 'TWO' }, { t: 'text', id: 'm2', text: 'two' }];
    await log('rw').loading;
    drop('rw', ['u2', 'm2', 'never-shown']);
    expect(log('rw').events.map(e => e.id)).toEqual(['u1', 'm1']);
  });
});

describe('quote chips', () => {
  const q = { id: 'q1', text: 'Most of the time is spent in the profile', src: 'ev:t:e' };
  it('a chip leads with the space its chat icon is drawn over, then the clipped words in quotes', () => {
    expect(tokenOf(q)).toBe(`${TK}${QI}“Most of the time is spent in the profile”${TK}`);
    expect(tokenOf({ ...q, text: 'x'.repeat(60) })).toBe(`${TK}${QI}“${'x'.repeat(39)}…”${TK}`);
  });
  it('sends the whole quote as a Markdown block quote on its own lines', () => {
    expect(outgoing({ text: `${tokenOf(q)} why?`, images: [], quotes: [q] })).toBe('> Most of the time is spent in the profile\n\nwhy?');
    const two = { id: 'q2', text: 'line one\n\nline two', src: '' };
    expect(outgoing({ text: `see ${tokenOf(q)} and ${tokenOf(two)}`, images: [], quotes: [q, two] }))
      .toBe('see\n\n> Most of the time is spent in the profile\n\nand\n\n> line one\n>\n> line two');
  });
  it('a quote sent from this session points at its source again when edited back, and keeps it through a resend', () => {
    const at = { id: 'q3', text: 'the cache is cold on first run', src: 'ev:t:e7', start: 12, len: 30 };
    const d = { text: `${tokenOf(at)} why?`, images: [], quotes: [at] };
    expect(incoming(outgoing(d)).quotes[0]).toMatchObject({ src: '' });   // not sent yet: nothing known
    rememberQuotes(d);
    const back = incoming(outgoing(d));
    expect(back.quotes[0]).toMatchObject({ text: at.text, src: 'ev:t:e7', start: 12, len: 30 });
    rememberQuotes({ ...back, images: [] });
    expect(incoming(outgoing({ ...back, images: [] })).quotes[0]).toMatchObject({ src: 'ev:t:e7', start: 12, len: 30 });
    // a block quote typed by hand, never a chip, has no source
    expect(incoming('> something else').quotes[0].src).toBe('');
  });
  it('a chip with no quote sends its own words', () => {
    expect(outgoing({ text: `${tokenOf(q)} why?`, images: [], quotes: [] })).toBe('“Most of the time is spent in the profile” why?');
  });
  it('editing a sent message gives its quotes back as chips, and resending sends the same text', () => {
    const sent = outgoing({ text: `see ${tokenOf(q)} why?`, images: [], quotes: [q] });
    const back = incoming(sent);
    expect(back.text).toBe(`see\n\n${tokenOf({ ...q, id: 'sent0', src: '' })}\n\nwhy?`);
    expect(back.quotes.map(x => x.text)).toEqual([q.text]);
    expect(outgoing({ ...back, images: [] })).toBe(sent);
    // a click in the words after the quote keeps its place; one in the quote lands after the chip
    expect(back.text.slice(back.at(sent.indexOf('why')))).toBe('why?');
    expect(back.at(sent.indexOf('time'))).toBe(back.text.indexOf('\n\nwhy'));
    expect(back.at(1)).toBe(1);
  });
  it('a > inside a code fence stays text', () => {
    const msg = '```\n> not a quote\n```';
    expect(incoming(msg)).toMatchObject({ text: msg, quotes: [] });
  });
  it('a draft saved before the icon still matches its quote and sends it', () => {
    const old = `see ${TK}“Most of the time is spent in the profile”${TK} here`;
    const text = withIcons(old);
    expect(text).toBe(`see ${tokenOf(q)} here`);
    expect(syncQuotes({ text, images: [], quotes: [q] })).toEqual([q]);
    expect(withIcons(text)).toBe(text);
  });
  it('undoing a deleted chip brings its quote back', () => {
    const text = `${tokenOf(q)} why?`;
    expect(syncQuotes({ text: ' why?', images: [], quotes: [q] })).toEqual([]);
    expect(syncQuotes({ text, images: [], quotes: [] })).toEqual([q]);
  });
  it('typing around unchanged chips reuses their sources and a reordered or copied chip still follows its source', () => {
    const other = { id: 'q2', text: 'another answer '.repeat(500), src: 'ev:t:e2' };
    const a = tokenOf(q), b = tokenOf(other), quotes = [q, other];
    expect(syncQuotes({ text: `before ${a} between ${b} after`, images: [], quotes })).toBe(quotes);
    const next = syncQuotes({ text: `${b} ${a} ${b}`, images: [], quotes });
    expect(next.map(x => x.src)).toEqual([other.src, q.src, other.src]);
    expect(next[2].id).not.toBe(other.id);
    expect(outgoing({ text: `${b}`, images: [], quotes: [other] })).toBe(`> ${other.text.trim()}`);
  });
  it('equal clipped labels still send each original quote in order', () => {
    const prefix = 'a shared beginning '.repeat(4);
    const quotes = [1, 2].map(i => ({ id: String(i), text: prefix + i, src: `ev:t:e${i}` }));
    const draft = { text: quotes.map(tokenOf).join(' '), images: [], quotes };
    expect(tokenOf(quotes[0])).toBe(tokenOf(quotes[1]));
    expect(outgoing({ ...draft, quotes: syncQuotes(draft) })).toBe(`> ${prefix}1\n\n> ${prefix}2`);
  });
});
