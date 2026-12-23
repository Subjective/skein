// Chat state: each thread's events (loaded once, then kept fresh by 'chat' pushes) and each tab's
// composer (draft, images, quotes, the message being edited). Components read through useChat().
import type { QuestionAnswer, ThreadEvent } from '@shared/types';
import { api } from '../../api';
import { machine, thread, useStore } from '../../state/store';

/** `unread`: the thread's machine could not be reached to read it; it is read again once the machine is up (machineUp). */
interface Log { events: ThreadEvent[]; loaded: boolean; unread?: boolean; loading?: Promise<void>; answered: Set<string> }
const logs = new Map<string, Log>();
let version = 0;
const subs = new Set<() => void>();
export function bump() { version++; for (const f of subs) f(); }
const subscribe = (f: () => void) => { subs.add(f); return () => subs.delete(f); };
/** Re-render on any chat change. */
export function useChat() { useStore(subscribe, () => version); }

export function log(thread: string): Log {
  let l = logs.get(thread);
  if (!l) { l = { events: [], loaded: false, answered: new Set() }; logs.set(thread, l); }
  if (!l.loaded && !l.loading && !l.unread) read(thread, l);
  return l;
}
function read(id: string, l: Log, again = false) {
  const at = () => machine(thread(id)?.machine), was = at()?.link;
  l.unread = false;
  l.loading = api.threads.history(id).then(evs => { l.events = mergeSnapshot(evs, l.events); l.loaded = true; }, () => {
    // a read that fails twice on a machine that is up has another reason, which waiting would not mend
    if (at()?.ssh && !(again && was === 'up' && at()?.link === 'up')) l.unread = true; else l.loaded = true;
  }).finally(() => {
    l.loading = undefined;
    // up already: its machineUp has been and gone (it came up during the read), or the drop is not noticed yet
    if (l.unread && at()?.link === 'up') setTimeout(() => { if (l.unread && !l.loading && at()?.link === 'up') read(id, l, true); }, was === 'up' ? 3000 : 0);
    bump();
  });
}
/** A machine is up: read its threads that could not be read before. */
export function machineUp(id: string) {
  for (const [t, l] of logs) if (l.unread && !l.loading && thread(t)?.machine === id) read(t, l);
}

/** Read the thread's history again (a side chat made a thread: it shows the turns it carried over too). */
export function reload(thread: string) {
  const l = logs.get(thread);
  if (l && !l.loading) { l.loaded = l.unread = false; log(thread); }
}

/** A history snapshot plus the events pushed while it loaded. Pushes win: they carry the ids later updates use.
 *  A harness may name the same message differently in its transcript (Codex numbers its rollout lines, the live
 *  prompt carries a client id), so a snapshot message with the same kind and text as a push is that push, once. */
export function mergeSnapshot(snap: ThreadEvent[], pushed: ThreadEvent[]): ThreadEvent[] {
  if (!pushed.length) return snap.slice();
  const ids = new Set(pushed.map(e => e.id));
  const same = new Map<string, number>();
  const sig = (e: ThreadEvent) => ((e.t === 'user' || e.t === 'text') ? e.t + '\0' + e.text.trim() : null);
  for (const e of pushed) { const k = sig(e); if (k) same.set(k, (same.get(k) ?? 0) + 1); }
  // match from the end: what was pushed while loading is the newest
  const kept: ThreadEvent[] = [];
  for (let i = snap.length - 1; i >= 0; i--) {
    const e = snap[i];
    if (ids.has(e.id)) continue;
    const k = sig(e), n = k ? same.get(k) ?? 0 : 0;
    if (n) { same.set(k!, n - 1); continue; }
    kept.push(e);
  }
  // One reversal keeps a long history linear even when its first live event arrived during the read.
  return kept.reverse().concat(pushed);
}

/** Apply a pushed event: replace the one with the same id, else append. */
export function apply(thread: string, e: ThreadEvent) {
  const l = logs.get(thread);
  if (!l) return;
  const i = l.events.findIndex(x => x.id === e.id);
  if (i >= 0) l.events = l.events.map((x, j) => (j === i ? e : x));
  else l.events = [...l.events, e];
  bump();
}

/** Take out events the thread no longer has (it was rewound outside the chat). */
export function drop(thread: string, ids: string[]) {
  const l = logs.get(thread); if (!l) return;
  const gone = new Set(ids), kept = l.events.filter(e => !gone.has(e.id));
  if (kept.length !== l.events.length) { l.events = kept; bump(); }
}

/** Cut the thread back to just before an event (edit and resend). */
export function rewindTo(thread: string, eventId: string) {
  const l = logs.get(thread); if (!l) return;
  const i = l.events.findIndex(x => x.id === eventId);
  if (i >= 0) { l.events = l.events.slice(0, i); bump(); }
}

/** Approvals still waiting, oldest first (G7). Answered ones hide at once, before the harness confirms. */
export function pending(thread: string) {
  const l = log(thread);
  return l.events.filter((e): e is Extract<ThreadEvent, { t: 'approval' }> => e.t === 'approval' && !l.answered.has(e.request.requestId));
}
/** `answers`: a question request's, one per question (shared/api chat.answer). */
export function answer(thread: string, requestId: string, optionId: string, answers?: QuestionAnswer[]) {
  const l = log(thread);
  l.answered.add(requestId); bump();
  void api.chat.answer(thread, requestId, optionId, answers).catch(() => { l.answered.delete(requestId); bump(); });
}

let started = false;
/** Listen for chat pushes once. */
export function startChat() {
  if (started) return; started = true;
  api.on(e => { if (e.type === 'chat') apply(e.thread, e.event); else if (e.type === 'chat.drop') drop(e.thread, e.ids); });
}

// ---------- composers ----------
/** A quoted selection: its text, and where it came from (the data-src element, and the offsets inside it). */
export interface Quote { id: string; text: string; src: string; start?: number; len?: number }
export interface Draft { text: string; images: string[]; quotes: Quote[] }
export const blank = (): Draft => ({ text: '', images: [], quotes: [] });

/** A tab's composer draft, the box that edits one of its messages (G8), and a queued message being edited in the
 *  composer (`saved`: what the composer held before, back when that edit ends). */
export interface TabChat { draft: Draft; edit?: { event: string; draft: Draft; /** Opened from the reader (x i a c on the message, j / k into the box): esc goes back to reading it. */ reader?: boolean }; queued?: { id: string; saved: Draft } }
const tabs = new Map<string, TabChat>();
export function tabChat(tabId: string): TabChat {
  let t = tabs.get(tabId);
  if (!t) { t = { draft: loadDraft(tabId) }; tabs.set(tabId, t); }
  return t;
}

// Drafts survive a relaunch (G12): the text and its quotes (so a chip still sends its words); not images.
const KEY = 'skein.drafts';
let saved: Record<string, string | { text: string; quotes: Quote[] }> = {};
try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { saved = {}; }
function loadDraft(tabId: string): Draft {
  const v = saved[tabId];
  return typeof v === 'object' && v ? { ...blank(), text: withIcons(v.text), quotes: v.quotes || [] } : { ...blank(), text: v || '' };
}
let timer: ReturnType<typeof setTimeout> | null = null;
export function saveDraft(tabId: string, text: string, quotes: Quote[] = []) {
  if (text) saved[tabId] = quotes.length ? { text, quotes } : text; else delete saved[tabId];
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* full or blocked: drafts just don't persist */ } }, 300);
}

// ---------- quotes ----------
// A quote lives in the draft's text as one item between invisible marks (U+2063), so it can sit
// anywhere among the words; the composer paints it as a chip. On send it becomes the full quoted text.
export const TK = '⁣';
export const TOK = /⁣[^⁣]*⁣/g;
/** A chip's lead: an em space and a thin space, which hold the chat icon the composer draws over them (as Cursor's). */
export const QI = '\u2003\u2009';
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
// A large selection is represented by the same short chip across many keystrokes.
const tokens = new WeakMap<Quote, { text: string; token: string }>();
export function tokenOf(q: Quote) {
  const prev = tokens.get(q);
  if (prev?.text === q.text) return prev.token;
  const token = `${TK}${QI}“${clip(q.text.replace(/\s+/g, ' '), 40)}”${TK}`;
  tokens.set(q, { text: q.text, token });
  return token;
}
/** A draft saved before chips had their icon: give each of its quotes the icon's space, so it still sends. */
export function withIcons(t: string) { return t.replace(/⁣“([^⁣]*)⁣/g, (_, x: string) => `${TK}${QI}“${x}${TK}`); }
/** A quote as Markdown: a block quote on lines of its own. */
const asMd = (s: string) => s.trim().split('\n').map(l => (l.trim() ? `> ${l}` : '>')).join('\n');
/** The text the harness receives: each chip becomes its whole quote as a Markdown block quote, so the sent message
 *  shows it as a quote and editing it gives the chip back (`incoming`); a chip with no quote, its own words. */
export function outgoing(d: Draft): string {
  const pool = [...d.quotes];
  let out = '', last = 0, lead = false;
  for (const m of d.text.matchAll(TOK)) {
    let words = d.text.slice(last, m.index);
    if (lead) words = words.replace(/^\s+/, '');
    const i = pool.findIndex(q => tokenOf(q) === m[0]);
    if (i < 0) { out += words + m[0].replace(new RegExp(TK, 'g'), ''); lead = false; }
    else { out = (out + words).replace(/\s+$/, ''); out += (out ? '\n\n' : '') + asMd(pool.splice(i, 1)[0].text) + '\n\n'; lead = true; }
    last = m.index + m[0].length;
  }
  const rest = d.text.slice(last);
  return (out + (lead ? rest.replace(/^\s+/, '') : rest)).trim();
}
/** Where each sent quote came from, by its words, for the session: the harness keeps only the Markdown, so without
 *  this a quote edited back into a chip would no longer point at (or light up) its source. */
const sentFrom = new Map<string, Pick<Quote, 'src' | 'start' | 'len'>>();
/** Remember the sources of a draft's quotes as it is sent. */
export function rememberQuotes(d: Draft) {
  for (const q of d.quotes) if (q.src) sentFrom.set(q.text.trim(), { src: q.src, start: q.start, len: q.len });
}
/** A sent message back in the edit box: each Markdown block quote (outside code fences) is a chip again, pointing at
 *  its source when it was sent from this session. `at` maps an offset in the message to one in the draft (inside a
 *  quote: just after its chip). */
export function incoming(msg: string): { text: string; quotes: Quote[]; at: (n: number) => number } {
  const lines = msg.split('\n'), quotes: Quote[] = [], marks: { a: number; z: number; b: number; e: number }[] = [];
  let text = '', pos = 0, fence = false;
  for (let i = 0; i < lines.length;) {
    if (lines[i].startsWith('```')) fence = !fence;
    if (fence || !lines[i].startsWith('>')) { text += lines[i] + (i < lines.length - 1 ? '\n' : ''); pos += lines[i].length + 1; i++; continue; }
    const a = pos, b = text.length, body: string[] = [];
    while (i < lines.length && lines[i].startsWith('>')) { body.push(lines[i].replace(/^>\s?/, '')); pos += lines[i].length + 1; i++; }
    const words = body.join('\n').trim();
    const q: Quote = { id: `sent${quotes.length}`, text: words, src: '', ...sentFrom.get(words) };
    quotes.push(q);
    text += tokenOf(q) + (i < lines.length ? '\n' : '');
    marks.push({ a, z: pos, b, e: text.length });
  }
  const at = (n: number) => {
    const m = marks.filter(x => x.a <= n).pop();
    return !m ? n : n < m.z ? m.b + tokenOf(quotes[marks.indexOf(m)]).length : m.e + n - m.z;
  };
  return { text, quotes, at };
}
/** Quotes whose chip was deleted, by chip, so undo (u) brings back the quote and not just its words. */
const gone = new Map<string, Quote>();
/** Keep quotes in step with the chips in the text, in text order: one was deleted, the text was replaced, a
 *  chip was yanked and put again (the copy points at the same place), or a deletion was undone. */
export function syncQuotes(d: Draft): Quote[] {
  if (!d.quotes.length && !d.text.includes(TK)) return d.quotes;
  const chips = d.text.match(TOK) || [];
  if (chips.length === d.quotes.length && chips.every((m, i) => m === tokenOf(d.quotes[i]))) return d.quotes;
  const pool = [...d.quotes];
  const out = chips.map(m => {
    const i = pool.findIndex(q => tokenOf(q) === m);
    if (i >= 0) return pool.splice(i, 1)[0];
    const twin = d.quotes.find(q => tokenOf(q) === m);
    if (twin) return { ...twin, id: twin.id + '+' + Math.random().toString(36).slice(2, 6) };
    const back = gone.get(m);
    if (back) gone.delete(m);
    return back ?? null;
  }).filter((q): q is Quote => !!q);
  for (const q of pool) gone.set(tokenOf(q), q);
  return out;
}
export const plain = (s: string) => s.replace(new RegExp(TK, 'g'), '');

// ---------- where quotes point ----------
// Every quote waiting in a composer lights up its source text where that is on screen (CSS highlight 'note');
// the one under the pointer, or just jumped to, is brighter ('note-hot'). As the mockup's Annot.paint.
const HL = typeof CSS !== 'undefined' && 'highlights' in CSS ? (CSS as unknown as { highlights: Map<string, unknown> }).highlights : null;
declare const Highlight: { new (...r: Range[]): { add(r: Range): void } };
const srcSel = (k: string) => `[data-src="${k.replace(/"/g, '\\"')}"]`;
/** The DOM range of [start, start + len) of an element's text. */
export function rangeIn(el: Element, start: number, len: number): Range | null {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), r = document.createRange(), end = start + len;
  let n: Node | null, pos = 0, open = false;
  while ((n = w.nextNode())) {
    const L = (n as Text).data.length;
    if (!open && start < pos + L) { r.setStart(n, start - pos); open = true; }
    if (open && end <= pos + L) { r.setEnd(n, end - pos); return r; }
    pos += L;
  }
  return null;
}
/** Where a range sits inside an element's text. */
export function offsetsIn(el: Element, range: Range): { start: number; len: number } {
  const pre = document.createRange(); pre.selectNodeContents(el); pre.setEnd(range.startContainer, range.startOffset);
  const start = pre.toString().length;
  return { start, len: Math.max(1, Math.min(range.toString().length, (el.textContent || '').length - start)) };
}
/** The quotes waiting in composers. A deleted (archived) thread's are left out, so deleting a side chat started from
 *  a selection takes its mark off the reply; Undo brings the draft, and the mark, back. */
function* allQuotes(): Generator<Quote> {
  for (const [k, t] of tabs) {
    if (!t.draft.quotes.length && !t.edit?.draft.quotes.length) continue;
    if (thread(k.split(':')[0])?.archived) continue;
    yield* t.draft.quotes; if (t.edit) yield* t.edit.draft.quotes;
  }
}
let hotQuote: string | null = null, flash: string | null = null;
/** Live DOM ranges collapse when their source is removed, even when both endpoints remain connected. */
interface Mark { id: string; range: Range }
let painted = '', drawn: Mark[] = [], later = 0;
const live = ({ range: r }: Mark) => !r.collapsed && r.startContainer.isConnected && r.endContainer.isConnected;
function colorMarks() {
  if (!HL) return;
  const norm = new Highlight(), hot = new Highlight();
  for (const { id, range } of drawn) (id === hotQuote || id === flash ? hot : norm).add(range);
  HL.set('note', norm); HL.set('note-hot', hot);
}
/** Light up every waiting quote's source. Composers call this on every render, so it does the page-wide work only
 *  when the quotes or a lit source changed; otherwise it looks again once typing pauses (a source that
 *  appeared since, such as a thread opened in another pane). */
/** Quotes of things outside Skein's own DOM (an element of a web page, views/tools/annotate): told every paint, so
 *  their pages keep them lit. */
let outside: ((qs: Quote[], hot: string | null, flash: string | null) => void) | null = null;
export const onPaintQuotes = (f: typeof outside) => { outside = f; };
/** Scroll a quote's source into view when it is outside Skein's DOM; false when it is not one of those. */
let revealOutside: ((q: Quote) => boolean) | null = null;
export const onRevealQuote = (f: typeof revealOutside) => { revealOutside = f; };

export function paintQuotes(force = false) {
  outside?.([...allQuotes()], hotQuote, flash);
  if (!HL) return;
  const qs = [...allQuotes()].filter(q => q.src && q.start != null && q.len != null);
  const key = `${flash}|` + qs.map(q => `${q.id}:${q.src}:${q.start}:${q.len}`).join(',');
  if (!force && key === painted && drawn.every(live)) {
    if (qs.length) { clearTimeout(later); later = window.setTimeout(() => paintQuotes(true), 300); }
    return;
  }
  clearTimeout(later);
  const ranges: Mark[] = [];
  // one pass over the page for all the sources, not one per quote
  const want = new Set(qs.map(q => q.src!)), els = new Map<string, Element[]>();
  if (want.size) for (const el of document.querySelectorAll('[data-src]')) {
    const k = el.getAttribute('data-src')!;
    if (want.has(k)) { const l = els.get(k); if (l) l.push(el); else els.set(k, [el]); }
  }
  for (const q of qs) for (const el of els.get(q.src!) ?? []) {
    const r = rangeIn(el, q.start!, q.len!);
    if (r) ranges.push({ id: q.id, range: r });
  }
  painted = key; drawn = ranges;
  colorMarks();
}
/** Hover changes only the colour of a known source. Reuse its range instead of searching every open transcript. */
export function hoverQuote(id: string | null) {
  if (hotQuote === id) return;
  hotQuote = id;
  if ((!id || drawn.some(mark => mark.id === id)) && drawn.every(live)) colorMarks();
  else paintQuotes(true);
}
/** Scroll a quote's source into view and flash it. false when it is not on screen. */
export function revealQuote(q: Quote): boolean {
  if (!q.src) return false;
  if (revealOutside?.(q)) { flash = q.id; paintQuotes(); setTimeout(() => { if (flash === q.id) { flash = null; paintQuotes(); } }, 1400); return true; }
  const el = document.querySelector(srcSel(q.src)); if (!el) return false;
  const r = q.start != null && q.len != null ? rangeIn(el, q.start, q.len) : null;
  ((r?.startContainer.parentElement) || el).scrollIntoView({ block: 'center', behavior: 'smooth' });
  flash = q.id; paintQuotes();
  setTimeout(() => { if (flash === q.id) { flash = null; paintQuotes(); } }, 1400);
  return true;
}

// ---------- Ultracode ----------
// ThreadMeta has no field for it, so it is kept here, per thread (or per new-thread tab until it starts), for the
// session; each chat send carries it to Claude Code (ChatSend.ultra, the SDK's session setting `ultracode`).
const ultras = new Map<string, boolean>();
export const ultraOf = (id: string) => !!ultras.get(id);
export function setUltra(id: string, on: boolean) { if (on) ultras.set(id, true); else ultras.delete(id); bump(); }

// ---------- Speed (Claude Code's fast mode, Codex's service tier) ----------
// Kept the same way, per thread for the session: a ModelDef `speeds` id, or STANDARD_SPEED; unset, the harness's
// default for the model (Codex's catalog default; Claude Code: standard).
const speeds = new Map<string, string>();
export const speedOf = (id: string) => speeds.get(id);
export function setSpeed(id: string, speed: string | undefined) { if (speed) speeds.set(id, speed); else speeds.delete(id); bump(); }

/** What a chat send carries for the session-scoped switches: Ultracode (Claude Code only) and the speed. */
export const sessionFor = (t: { id: string; harness: string }) => {
  const speed = speedOf(t.id);
  return { ...(t.harness === 'claude' ? { ultra: ultraOf(t.id) } : {}), ...(speed ? { speed } : {}) };
};
