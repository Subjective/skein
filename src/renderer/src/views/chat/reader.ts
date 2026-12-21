// The reader: a Vim cursor over a thread's read-only text (VIM-MODEL: Reader).
// NORMAL h j k l w b e 0 $ gg G { } [[ ]] (with counts: 3w, 5j), v / V select, y yanks, esc / q go back to
// the composer. / ? n N search the transcript (ui/search.tsx); esc clears a search before it leaves.
// A line that is one thing (a tool row, a subagent, a request's buttons) is a row: the cursor takes the
// whole row, h / l fold and unfold it, enter opens or presses it. A row of buttons (a request's answers, a
// reply's copy / fork / side chat) is one line too: h / l (w / b, 0 / $) move between its buttons, enter or
// space presses the ringed one. On one of your own messages, i a x c edit it (edit and resend). The mouse
// does the same: click moves the cursor, drag is v, triple-click V. With Vim keys off the mouse leaves the reader
// alone (clicks and drags select as in any app) and only the arrows, enter, esc, page keys and / move it.
// A selection (v, V, a mouse drag) stays inside one message: a whole reply (prose, code, tool rows) or
// one of your bubbles; in VISUAL gg / G go to that message's first and last character.
//
// It works on the DOM, not on the events, so whatever the transcript renders can be read.
import type { Mode, Surface } from '../../input/dispatcher';
import { Count, findAll } from '../../input/readerkeys';
import { yank } from '../../input/register';
import { registerTab } from '../../input/surfaces';
import { S, update } from '../../state/store';
import { ReaderSearch } from '../../ui/search';
import { rawAt, rawLines } from './markdown';
import { menuKey, menuOn } from '../../ui/contextmenu';
import { canon } from '../../input/platform';

/** Keys a count repeats. */
const COUNTED = new Set(['h', 'l', 'w', 'b', 'e', 'j', 'k', '{', '}', 'left', 'right', 'up', 'down']);

interface Pt { n: Text; o: number }
export interface ReaderHost {
  tabId: string;
  /** Back to the composer: 'normal' keeps NORMAL, 'insert' types, 'end' puts the cursor on its last line. */
  /** 'down': j (or } / ]]) past the last line, on to what is below the transcript (background processes, the queue, the composer). */
  exit(how: 'normal' | 'insert' | 'end' | 'down'): void;
  /** Edit one of your messages, with the cursor at `offset` in its text, then run `key` there. */
  edit(eventId: string, offset: number, key: string): void;
  /** j / k reached the open edit box: its text takes the keys ('above': j from the reader above it, on its first line),
   *  or its row of controls ('below': k from the reader below it, as j from its text would have gone). */
  toEdit?(from: 'above' | 'below'): void;
  /** y with a selection while a request waits is still yank; this is for a bare y / n in NORMAL. */
  answer?(yes: boolean): boolean;
  selection?(text: string | null): void;
  /** zr / zm: one step more (1) or less (-1) of the agent's work in this view. */
  density?(d: 1 | -1): void;
}

const HL = typeof CSS !== 'undefined' && 'highlights' in CSS ? (CSS as unknown as { highlights: Map<string, unknown> }).highlights : null;
declare const Highlight: { new (...r: Range[]): unknown };

/** Lines that are a single thing rather than prose. */
export const ROWS = '.tool > summary, .tool > .sum, .ag, .prose .tchip, .m-from .tchip, .sc-link, .sc-anchor, .appr .af, .m-acts, .err-row, .note-row, .think > summary, .m-pic, .mmd:not(.src), .m-more, .ec-head, .ec-file, .ec-more';
/** Rows of buttons: h / l move between the buttons, enter / space press one. */
const KROWS = '.af, .m-acts, .ec-head';
const BLOCKS = '[data-src], .ag, .sc-link, .sc-anchor';
/** The margin reveal keeps between the cursor and the transcript's edges. */
const MARGIN = 24;
/** How near a long message's fold (its cut-off bottom) a line must come before the message opens to show it. */
const FOLD = 32;
/** What bounds a selection: one message, a whole reply (everything up to the next message of yours) or one of
 * your bubbles. Code blocks, paragraphs and tool rows inside a reply are not bounds of their own. */
const SEL_BLOCK = '[data-read] > *';
/** Text a selection may cover: not a reply's action row (copy, fork, side chat and its age), nor its "Worked for"
 *  header. */
const selectable = (n: Node) => !n.parentElement?.closest('.m-acts, .turn > summary, .m-pic, .mmd:not(.src), .m-more, .ec-view, .ec-more');
/** A reply's work (under "Worked for") and its answer are selected apart: a selection stays on the side it began. */
const part = (n: Node) => n.parentElement?.closest('.turn') ?? null;

/** Find just the first or last matching text. A single reply can hold thousands of highlighted code tokens. */
function textEdge(el: Node, last: boolean, accept: (n: Text) => boolean): Text | null {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  if (last) { let n: Node = el; while (n.lastChild) n = n.lastChild; w.currentNode = n; }
  for (let n: Node | null = last ? w.currentNode : w.nextNode(); n; n = last ? w.previousNode() : w.nextNode())
    if (n.nodeType === 3 && (n as Text).data.trim() && accept(n as Text)) return n as Text;
  return null;
}

/** A mouse drag stays inside the message where it began, as VISUAL does. */
export function boundDrag(root: Element) {
  const s = getSelection(); if (!s || s.isCollapsed || !s.anchorNode || !root.contains(s.anchorNode)) return;
  const an = s.anchorNode.nodeType === 1 ? s.anchorNode as Element : s.anchorNode.parentElement, block = an?.closest(SEL_BLOCK);
  if (!block || !s.focusNode || block.contains(s.focusNode)) return;
  const forward = !!(s.anchorNode.compareDocumentPosition(s.focusNode) & Node.DOCUMENT_POSITION_FOLLOWING);
  const end = textEdge(block, forward, selectable);
  if (end) s.extend(end, forward ? end.length : 0);
}

export class Reader {
  on = false;
  mode: 'n' | 'v' | 'V' = 'n';
  root: HTMLElement | null = null;
  a: Pt | null = null;
  f: Pt | null = null;
  /** Where the cursor was when the reader last let go of the keys. */
  private mem: Pt | null = null;
  /** Where it was left before a send forgot it: leader [ still goes back there; k reads from the newest lines. */
  private kept: Pt | null = null;
  /** The next draw leaves the scroll where it is ('view' entry). */
  private still = false;
  row: HTMLElement | null = null;
  private bound: Element | null = null;
  private x: number | null = null;
  private g = false;
  private z = false;
  private br: string | null = null;
  private unreg: (() => void) | null = null;
  private count = new Count();
  private nodes: Text[] = [];
  readonly search = new ReaderSearch(() => ({
    items: () => (this.nodes = this.root ? this.texts(this.root) : []).map(n => n.data),
    at: () => { const f = this.f, i = f ? this.nodes.indexOf(f.n) : -1; return i >= 0 ? { i, o: f!.o } : { i: 0, o: -1 }; },
    go: h => {
      const n = this.nodes[h.i]; if (!n || !this.root) return;
      for (let d = n.parentElement?.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) (d as HTMLDetailsElement).open = true;
      if (!this.on) { this.begin(this.root, 'n', { n, o: h.o }); return; }
      this.f = { n, o: h.o }; if (this.mode === 'n') { this.a = this.f; this.bound = null; }
      this.draw();
    },
    paint: q => this.paintHits(q),
    anchor: () => (this.root?.closest('.thread') ?? this.root)?.getBoundingClientRect() ?? null,
  }));
  constructor(private host: ReaderHost) {}

  /** Every match of the search, highlighted (CSS highlight `rsearch`). */
  private paintHits(q: string) {
    if (!HL) return;
    if (!q || !this.root) { HL.delete('rsearch'); return; }
    const ns = this.texts(this.root), rs: Range[] = [];
    for (const h of findAll(ns.map(n => n.data), q, 2000)) { const r = document.createRange(); r.setStart(ns[h.i], h.o); r.setEnd(ns[h.i], h.o + h.len); rs.push(r); }
    HL.set('rsearch', new Highlight(...rs));
  }

  // ---------- where the cursor may go ----------
  inside(n: Node | null): n is Text {
    const root = this.root; if (!n || !root || !root.contains(n)) return false;
    const e = n.parentElement; if (!e) return false;
    if (e.closest('input, textarea, .comp, .dl > .n, .ticks, .tick-pop, .mmd-view, .m-from > .lbl')) return false;   // a diagram's words are a drawing's; a From line is its pill alone
    if (e.closest('button') && !e.closest('.ag, .sc-link, .sc-anchor, .af, .m-more, .ec-more, .prose .tchip, .m-from .tchip')) return false;   // a reply's thread pill reads as a link
    return true;
  }
  /** The text of the messages on screen or a screen away: what a line on screen can be found in, without measuring
   *  every line of a long transcript. */
  private near(band: { lo: number; hi: number }): Text[] {
    const h = band.hi - band.lo, out: Text[] = [];
    for (const el of this.root!.children) {
      const r = el.getBoundingClientRect();
      if (r.bottom >= band.lo - h && r.top <= band.hi + h) for (const n of this.texts(el)) out.push(n);
    }
    return out;
  }
  /** The first (or last) of `texts(el)`, without walking all of them: a long transcript has thousands. */
  private edgeText(el: Node, last: boolean): Text | null {
    return textEdge(el, last, n => this.inside(n) && !folded(n));
  }
  /** Last text outside a shut fold, falling back to the first text if all are folded. */
  private lastShown(root: Element) {
    return this.edgeText(root, true) ?? textEdge(root, false, n => this.inside(n));
  }
  texts(el: Node): Text[] {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), out: Text[] = [];
    let n: Node | null;
    while ((n = w.nextNode())) if ((n as Text).data.trim() && this.inside(n)) out.push(n as Text);
    return out;
  }
  private textAt(node: Node, off: number): Pt | null {
    if (node.nodeType === 3) { const t = node as Text; return { n: t, o: solid(t, Math.max(0, Math.min(off, t.data.length - 1))) }; }
    const kid = node.childNodes[off] || node.childNodes[node.childNodes.length - 1] || node;
    if (kid.nodeType === 3 && (kid as Text).data.trim()) return { n: kid as Text, o: 0 };
    const n = textEdge(kid, false, n => this.inside(n)); return n ? { n, o: 0 } : null;
  }
  private firstText(el: Element): Pt | null { const n = textEdge(el, false, n => this.inside(n)); return n ? { n, o: n.data.length - n.data.trimStart().length } : null; }
  private blockOf(p: Pt) { return p.n.parentElement?.closest(SEL_BLOCK) ?? null; }
  private ok(p: Pt) { return this.mode === 'n' || ((!this.bound || this.bound.contains(p.n)) && selectable(p.n) && (!this.a || part(p.n) === part(this.a.n))); }
  /** The first or last character a selection can reach in a message (on the anchor's side of "Worked for"). */
  private edge(el: Element, last: boolean, from: Pt | null = this.a): Pt | null {
    const side = from && el.contains(from.n) ? part(from.n) : undefined;
    const n = textEdge(el, last, n => this.inside(n) && selectable(n) && !folded(n) && (side === undefined || part(n) === side)); if (!n) return null;
    return last ? { n, o: Math.max(0, n.data.trimEnd().length - 1) } : { n, o: n.data.length - n.data.trimStart().length };
  }

  // ---------- entering and leaving ----------
  /** From the keyboard. 'end': the last line above the composer, so k then j retrace the same lines. 'view': where
   *  the reader's cursor was left if that is still on screen, else the bottom line on screen; it never scrolls (k from
   *  the field below). 'back': where the cursor was left, scrolled to (leader [). */
  enter(root: HTMLElement, where: 'end' | 'block' | 'view' | 'back' = 'end'): boolean {
    this.root = root;
    const n = this.lastShown(root); if (!n) return false;
    const m = this.mem ?? (where === 'back' ? this.kept : null);
    const mem = m && m.n.isConnected && root.contains(m.n) && this.inside(m.n) && !folded(m.n) ? m : null;
    if (where === 'back' && mem) { this.begin(root, 'n', mem); return true; }
    if (where === 'view') {
      const rest = (p: Pt) => { this.still = true; this.begin(root, 'n', p); this.still = false; return true; };
      const band = this.band(), seen = (r: DOMRect) => r.height > 0 && (!band || (r.top >= band.lo && r.bottom <= band.hi));
      if (mem) { const r = document.createRange(); r.setStart(mem.n, mem.o); r.setEnd(mem.n, Math.min(mem.o + 1, mem.n.data.length)); if (seen(r.getBoundingClientRect())) return rest(mem); }
      const p = band && this.lastSeen(this.near(band), band, seen);
      if (p) return rest(p);
    }
    // the last line that shows: a running command's timer, or anything else in a shut fold, is drawn nowhere, so
    // the cursor would vanish there and j / k could find no line from it; the fold's own row stands for it
    this.begin(root, 'n', { n, o: Math.max(0, n.data.trimEnd().length - 1) });
    if (where === 'end' && !this.row) this.key('0');
    if (where === 'block') this.key('block-start');
    return true;
  }
  /** Out of the open edit box into the conversation beside it: k from its first line reads the line above it, j from
   *  its last row the line below it. False when there is nothing that way. */
  fromEdit(root: HTMLElement, box: Element, d: -1 | 1): boolean {
    this.root = root;
    const n = d < 0 ? this.edgeBefore(box) : this.edgeAfter(box); if (!n) return false;
    this.begin(root, 'n', d < 0 ? { n, o: Math.max(0, n.data.trimEnd().length - 1) } : { n, o: n.data.length - n.data.trimStart().length });
    if (d < 0 && !this.row) this.key('0');
    return true;
  }
  /** The last text before `el`, and the first after it, without walking the whole transcript. */
  private edgeBefore(el: Element): Text | null {
    for (let s: Element | null = el; s && s !== this.root; s = s.parentElement)
      for (let p = s.previousElementSibling; p; p = p.previousElementSibling) { const n = this.edgeText(p, true); if (n) return n; }
    return null;
  }
  private edgeAfter(el: Element): Text | null {
    for (let s: Element | null = el; s && s !== this.root; s = s.parentElement)
      for (let p = s.nextElementSibling; p; p = p.nextElementSibling) { const n = this.edgeText(p, false); if (n) return n; }
    return null;
  }
  /** j / k on their way to `to` (null: nothing more that way) would pass the open edit box: it is a stop like any line,
   *  so the keys go into it instead. */
  private intoEdit(d: number, to: Node | null): boolean {
    const box = this.root?.querySelector('.m-edit'), f = this.f;
    if (!box || !f || this.mode !== 'n' || !this.host.toEdit || box.contains(f.n)) return false;
    const P = Node.DOCUMENT_POSITION_PRECEDING, F = Node.DOCUMENT_POSITION_FOLLOWING;
    if (!(box.compareDocumentPosition(f.n) & (d > 0 ? P : F))) return false;   // the box is behind the cursor
    if (to && !(box.compareDocumentPosition(to) & (d > 0 ? F : P))) return false;   // a line comes before the box
    this.clear(); getSelection()?.removeAllRanges();
    this.host.toEdit(d > 0 ? 'above' : 'below');
    return true;
  }
  begin(root: HTMLElement, mode: 'n' | 'v' | 'V', f: Pt, a?: Pt) {
    this.clear(); this.unghost();
    if (document.activeElement && document.activeElement !== document.body) (document.activeElement as HTMLElement).blur();
    Object.assign(this, { on: true, mode, root, f, a: a || f, bound: null, g: false, br: null });
    if (mode !== 'n') {
      const bd = this.blockOf(this.a!); this.bound = bd;
      if (bd && (!bd.contains(f.n) || !selectable(f.n) || part(f.n) !== part(this.a!.n))) {   // a drag that ran past its message is cut back to the message's edge
        const after = this.a!.n.compareDocumentPosition(f.n) & Node.DOCUMENT_POSITION_FOLLOWING, e = this.edge(bd, !!after);
        if (e) this.f = e;
      }
    }
    this.own();
    this.draw();
    this.watch(root);
  }
  // Any press outside the quote bar ends reading. A click on the text starts it again on mouseup.
  private offDown = (e: MouseEvent) => {
    const el = e.target as Element | null; if (el?.closest?.('.seltb')) return;
    this.quiet = !!el && !!this.root?.parentElement?.contains(el);   // a press in the transcript moves the cursor there: no ghost meanwhile
    try { this.clear(); } finally { this.quiet = false; }
  };
  private onWheel = () => { this.keep = 0; };   // you scrolled: the view is yours
  private own() {
    document.addEventListener('mousedown', this.offDown, true);
    document.addEventListener('wheel', this.onWheel, { capture: true, passive: true });
    this.unreg?.(); this.unreg = registerTab(this.host.tabId, this.surface); this.pilled = this.mode; update(s => { s.tick++; });
  }
  /** Text under the cursor that changes in place (a running turn's timer ticking) collapses the drawn range to
   *  nothing, so the cursor vanished: draw it again on the new text, where it was, without scrolling. */
  private watch(root: HTMLElement) {
    this.seen?.disconnect();
    this.seen = new MutationObserver(rs => {
      const f = this.f, a = this.a; if (!this.on || !f || !a) return;
      // Keep the old offset for lost(), but a change before it can shift every following text node.
      if (this.place) this.place.node = null;
      if (!f.n.isConnected || !a.n.isConnected) { this.lost(); return; }
      if (this.mode === 'n' && folded(f.n)) { this.shut(f.n); return; }   // a fold shut over it (a turn that ended folds its work)
      if (!rs.some(r => r.target === f.n || r.target === a.n)) return;
      for (const p of [f, a]) p.o = Math.max(0, Math.min(p.o, p.n.data.length - 1));
      if (!this.alive()) return;
      this.still = true; try { this.draw(); } finally { this.still = false; }
    });
    this.seen.observe(root, { characterData: true, childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    // a reply not drawn yet (content-visibility) stands in at an estimated height and takes its real one a few frames
    // after it comes near the screen, moving everything under it: the cursor a key just brought into view is put back
    // in view, before that frame is painted
    this.sized?.disconnect();
    this.sized = new ResizeObserver(() => {
      if (!this.on || !this.f || performance.now() > this.keep) return;
      const sc = this.scroller(), at = this.row ?? (() => { const c = document.createRange(); c.setStart(this.f!.n, this.f!.o); c.setEnd(this.f!.n, Math.min(this.f!.o + 1, this.f!.n.data.length)); return c; })();
      if (sc) this.into(sc, at.getBoundingClientRect());
    });
    this.sized.observe(root);
  }
  private seen: MutationObserver | null = null;
  private sized: ResizeObserver | null = null;
  /** Until when the cursor is kept in view as the transcript under it settles (set by a move that revealed it). */
  private keep = 0;
  /** Where the cursor is as a message and a character offset in its text (set on each draw), so a cursor whose text
   *  is replaced (a streaming reply rendered again, a running turn's "Working" line swapped for its work) goes back to
   *  the same character. */
  private place: { el: Element; off: number; node: Text | null; base: number } | null = null;
  private mark() {
    const f = this.f, el = f?.n.parentElement?.closest(SEL_BLOCK), prev = this.place;
    this.place = null; if (!f || !el || !f.n.data.trim() || !this.inside(f.n)) return;
    // The position counts only readable text, as in texts(). On an unchanged reply, count from the
    // preceding cursor instead of walking thousands of syntax tokens before it on each motion.
    const from = prev?.el === el && prev.node && el.contains(prev.node) ? prev : null;
    let base = from?.base ?? 0;
    if (from?.node !== f.n) {
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const back = from?.node && (from.node.compareDocumentPosition(f.n) & Node.DOCUMENT_POSITION_PRECEDING);
      if (from?.node) { w.currentNode = from.node; if (!back) base += from.node.length; }
      let n: Node | null;
      while ((n = back ? w.previousNode() : w.nextNode()) && n !== f.n)
        if (this.inside(n) && n.data.trim()) base += back ? -n.length : n.length;
      if (!n) return;
      if (back) base -= f.n.length;
    }
    this.place = { el, off: base + f.o, node: f.n, base };
  }
  /** The text under the cursor went away while it was drawn: the same character if its message is still there, else
   *  the conversation's last line; in NORMAL (a selection that lost its end ends), without scrolling. */
  /** The cursor's line went into a shut fold: it goes to the fold's row, the outermost shut one, without scrolling. */
  private shut(n: Node) {
    let d: Element | null = null;
    for (let e = n.parentElement?.closest('details:not([open])'); e; e = e.parentElement?.closest('details:not([open])') ?? null)
      if (![...e.children].some(c => c.matches('summary') && c.contains(n))) d = e;
    const sum = d && [...d.children].find(c => c.matches('summary')), t = sum ? this.texts(sum)[0] : null;
    if (!t) { this.lost(); return; }
    const p = { n: t, o: t.data.length - t.data.trimStart().length };
    Object.assign(this, { f: p, a: p, bound: null });
    this.still = true; try { this.draw(); } finally { this.still = false; }
  }
  private lost() {
    const root = this.root; if (!root?.isConnected) return;
    let p: Pt | null = null;
    const pl = this.place;
    if (pl && pl.el.isConnected && root.contains(pl.el)) {
      const ns = this.texts(pl.el); let off = pl.off;
      for (const n of ns) { if (off < n.data.length) { p = { n, o: off }; break; } off -= n.data.length; }
      if (!p && ns.length) { const n = ns[ns.length - 1]; p = { n, o: Math.max(0, n.data.trimEnd().length - 1) }; }
    }
    if (!p) { const n = this.lastShown(root); if (n) p = { n, o: n.data.length - n.data.trimStart().length }; }
    if (!p) return;
    Object.assign(this, { f: p, a: p, mode: 'n', bound: null });
    this.still = true; try { this.draw(); } finally { this.still = false; }
  }
  /** Stop drawing and release the document listeners, which otherwise keep a closed tab's transcript alive. */
  clear() {
    this.seen?.disconnect(); this.seen = null;
    this.sized?.disconnect(); this.sized = null;
    this.place = null;
    if (!this.on) return;
    document.removeEventListener('mousedown', this.offDown, true);
    document.removeEventListener('wheel', this.onWheel, true);
    this.mem = this.f; this.kept = null;   // where k from the field below (or leader [) comes back to
    this.ghostOn();
    HL?.delete('vcur');
    this.root?.querySelectorAll('.rowcur, .kcur').forEach(x => x.classList.remove('rowcur', 'kcur'));
    this.root?.classList.remove('rd', 'rv');
    if (this.search.active) { this.search.q = ''; HL?.delete('rsearch'); }
    this.count.clear();
    this.row = null; this.on = false; this.mode = 'n';
    this.unreg?.(); this.unreg = null; this.pilled = null;
    this.host.selection?.(null);
    update(s => { s.tick++; });
  }
  // ---------- the ghost ----------
  /** A hollow cursor where the reader's cursor was left, as the composer keeps one while the reader reads: it shows
   *  where k from the field below comes back to, so it shows only while that is on screen (rule 7). Drawn over the
   *  transcript, not in it: the text the cursor reads stays as it is. */
  private ghost: { el: HTMLElement; at: Element | null; host: HTMLElement; ro: ResizeObserver; mo: MutationObserver; redraw: () => void } | null = null;
  /** A press in the transcript ends reading on its way to a new cursor: no ghost for that moment. */
  private quiet = false;
  /** Set the ghost on the cursor being let go of (called as reading ends, while the cursor's marks are still on). */
  private ghostOn() {
    this.unghost();
    const f = this.f, root = this.root, host = root?.parentElement;
    if (!S.settings.vim || this.quiet || !f || !root?.isConnected || !host) return;
    // on a row, what the cursor lit: the ringed button of a row of buttons, a picture's image, else the row itself
    const row = this.row, at = !row ? null : row.matches(KROWS) ? row.querySelector('.kcur') : row.matches('.m-pic') ? row.querySelector('.m-img') : row;
    const el = document.createElement('div'); el.className = 'rghost'; el.setAttribute('aria-hidden', 'true'); el.hidden = true;
    if (at) { const cs = getComputedStyle(at); el.style.setProperty('--r', cs.borderTopLeftRadius); el.classList.toggle('wide', at === row && cs.boxShadow !== 'none'); }
    host.appendChild(el);
    let raf = 0;
    const redraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; this.ghostDraw(); }); };
    const ro = new ResizeObserver(redraw), mo = new MutationObserver(redraw);
    ro.observe(root); ro.observe(host); mo.observe(root, { characterData: true, childList: true, subtree: true });
    host.addEventListener('scroll', redraw, { passive: true });
    this.ghost = { el, at, host, ro, mo, redraw };
    this.ghostDraw();
  }
  /** A new turn was sent: k from the field below reads from the newest lines on screen, not from where you last read. */
  forget() { if (this.on) return; if (this.mem) this.kept = this.mem; this.mem = null; this.unghost(); }
  /** Take the ghost away (the reader has the keys again, or the transcript is going). */
  unghost() {
    const g = this.ghost; if (!g) return;
    g.ro.disconnect(); g.mo.disconnect(); g.host.removeEventListener('scroll', g.redraw); g.el.remove();
    this.ghost = null;
  }
  /** Place the ghost, or hide it while where it stands is off screen (k would then land on the bottom line instead). */
  private ghostDraw() {
    const g = this.ghost, m = this.mem, root = this.root; if (!g) return;
    let box: DOMRect | null = null;
    if (!this.on && m && root && m.n.isConnected && root.contains(m.n) && this.inside(m.n) && !folded(m.n)) {
      const c = document.createRange(); c.setStart(m.n, m.o); c.setEnd(m.n, Math.min(m.o + 1, m.n.data.length));
      const r = c.getBoundingClientRect(), band = this.band();
      const lit = g.at ? (g.at.isConnected ? g.at : null) : m.n.parentElement;
      if (lit && r.height > 0 && (!band || (r.top >= band.lo && r.bottom <= band.hi)) && !hidden(lit, root)) box = g.at ? g.at.getBoundingClientRect() : r;
    }
    g.el.hidden = !box; if (!box) return;
    const h = g.host, b = h.getBoundingClientRect();
    Object.assign(g.el.style, {
      left: `${box.left - b.left - h.clientLeft + h.scrollLeft}px`, top: `${box.top - b.top - h.clientTop + h.scrollTop}px`,
      width: `${box.width}px`, height: `${box.height}px`,
    });
  }
  /** The link the cursor is on: a link in a reply (.clink) or a file named in one (.flink). */
  private linkAt() { const el = this.f?.n.parentElement; return el?.closest<HTMLElement>('.clink') || el?.closest<HTMLElement>('.flink') || el?.closest<HTMLElement>('.prose .tchip, .m-from .tchip') || null; }
  /** Follow a link: the transcript's click handler (ChatView onLinkClick) opens it; the cursor stays on it. */
  private follow(link: HTMLElement, split = false) {
    getSelection()?.removeAllRanges();
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0, shiftKey: split }));
    if (this.on && this.alive()) this.draw();
  }
  exit(how: 'normal' | 'insert' | 'end' | 'down' = 'normal') { this.clear(); getSelection()?.removeAllRanges(); this.host.exit(how); }
  /** The node under the cursor went away (the transcript changed): start again at the end. */
  private alive() { return !!this.f && this.f.n.isConnected && !!this.root?.isConnected; }

  // ---------- painting ----------
  /** The transcript's scrolling box. */
  private scroller(): HTMLElement | null {
    let sc: HTMLElement | null = this.root;
    while (sc && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    return sc;
  }
  /** The part of the scrolling box a cursor rests in without reveal moving it (null when nothing scrolls). */
  private band() { const sc = this.scroller(); if (!sc) return null; const b = sc.getBoundingClientRect(); return { lo: b.top + MARGIN, hi: b.bottom - MARGIN }; }
  /** The start of the bottom line on screen. */
  private lastSeen(ns: Text[], band: { lo: number; hi: number }, seen: (r: DOMRect) => boolean): Pt | null {
    for (let i = ns.length - 1; i >= 0; i--) {
      const n = ns[i], r = document.createRange(); r.selectNodeContents(n);
      if (r.getBoundingClientRect().bottom < band.lo) return null;   // everything before is above the screen
      if (folded(n)) continue;
      const line = [...r.getClientRects()].reverse().find(seen); if (!line) continue;
      const c = document.caretRangeFromPoint?.(line.left + 1, (line.top + line.bottom) / 2);
      const o = c && c.startContainer === n ? c.startOffset : 0;
      return { n, o: Math.min(Math.max(o, n.data.length - n.data.trimStart().length), n.data.length - 1) };
    }
    return null;
  }
  /** Bring the cursor into view. On the conversation's first or last line (gg, G) the transcript goes all the way to
   *  its edge, padding and all: showing just the cursor's line leaves the top of the first message (or the last
   *  reply's actions) a few pixels out of sight. Otherwise just enough, with a line of margin. */
  private reveal(at: Element | Range) {
    // a cursor below the fold of a long message opens it (Show more) before it is brought into view
    const node = at instanceof Range ? at.startContainer : at, clip = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest('.m-clip.shut');
    const low = at instanceof Element && at.matches('.m-pic') ? at.getBoundingClientRect().top + 32 : at.getBoundingClientRect().bottom;   // a picture is on screen once its top is
    if (clip && low > clip.getBoundingClientRect().bottom - FOLD) clip.dispatchEvent(new Event('skein-open'));
    if (at instanceof Range) sideways(at);
    if (this.still) return;
    const root = this.root, sc = this.scroller(); if (!root || !sc) return;
    const f = this.f, first = f && this.mode === 'n' ? this.edgeText(root, false) : null;
    if (f && first) {
      const last = this.edgeText(root, true)!;
      if (f.n === first || this.row && this.row.contains(first)) { sc.scrollTop = 0; return; }
      if (f.n === last || this.row && this.row.contains(last)) { sc.scrollTop = sc.scrollHeight; return; }
    }
    this.into(sc, at.getBoundingClientRect());
    this.keep = performance.now() + 1000;
  }
  /** Scroll just enough to show `r`, with a line of margin. */
  private into(sc: HTMLElement, r: DOMRect) {
    const b = sc.getBoundingClientRect(), m = MARGIN;
    if (r.top < b.top + m || r.height > b.height - 2 * m) sc.scrollTop += r.top - b.top - m;
    else if (r.bottom > b.bottom - m) sc.scrollTop += r.bottom - b.bottom + m;
  }
  /** The status bar's mode pill redraws when the mode changes, not on every move (a redraw is the whole window). */
  private pilled: string | null = null;
  private pill() { if (this.pilled !== this.mode) { this.pilled = this.mode; update(x => { x.tick++; }); } }
  draw() {
    const s = getSelection()!, { a, f, mode, root } = this; if (!f || !a || !root) return;
    const end = (p: Pt) => Math.min(p.o + 1, p.n.data.length);
    root.classList.add('rd'); root.classList.toggle('rv', mode !== 'n');
    // only the last row drawn carries the marks (rowcur, and kcur on one of its buttons): no need to search the transcript
    const prev = this.row, row = mode === 'n' ? f.n.parentElement?.closest<HTMLElement>(ROWS) : null;
    this.row = row && root.contains(row) ? row : null;
    if (prev && prev !== this.row) { prev.classList.remove('rowcur'); prev.querySelectorAll('.kcur').forEach(x => x.classList.remove('kcur')); }
    if (this.row) {
      this.row.classList.add('rowcur'); HL?.delete('vcur'); s.removeAllRanges();
      if (this.row.matches(KROWS) && !this.row.querySelector('.kcur')) (this.row.querySelector('.primary') || this.row.querySelector('button'))?.classList.add('kcur');
      this.reveal(this.row); this.mark(); this.host.selection?.(null); this.pill(); return;
    }
    if (mode === 'n') { if (HL) s.removeAllRanges(); else s.setBaseAndExtent(f.n, f.o, f.n, end(f)); }
    else {
      const r = document.createRange(); r.setStart(a.n, a.o); r.collapse(true);
      const [st, en] = r.comparePoint(f.n, f.o) >= 0 ? [a, f] : [f, a];
      if (mode === 'v') s.setBaseAndExtent(st.n, st.o, en.n, end(en));
      else {   // whole lines, never outside the block
        const bd = this.bound, within = (n: Node | null) => !!n && (!bd || bd.contains(n));
        s.setBaseAndExtent(st.n, st.o, st.n, st.o); s.modify('move', 'backward', 'lineboundary');
        const [sn, so] = within(s.focusNode) ? [s.focusNode!, s.focusOffset] : [st.n, 0];
        s.setBaseAndExtent(en.n, en.o, en.n, en.o); s.modify('move', 'forward', 'lineboundary');
        const [fn, fo] = within(s.focusNode) ? [s.focusNode!, s.focusOffset] : [en.n, en.n.data.length];
        s.setBaseAndExtent(sn, so, fn, fo);
      }
    }
    { const c = document.createRange(); c.setStart(f.n, f.o); c.setEnd(f.n, end(f)); this.reveal(c); }
    if (HL) { const c = document.createRange(); c.setStart(f.n, f.o); c.setEnd(f.n, end(f)); HL.set('vcur', new Highlight(c)); }
    this.mark();
    this.host.selection?.(mode === 'n' ? null : s.toString());
    this.pill();
  }

  /** V then y in a reply copies the Markdown behind the lines (bullets, numbers, emphasis, links, fences);
   *  tool rows and other rendered parts in the selection come as their text. Null: nothing from Markdown. */
  private markdown(s: Selection): string | null {
    if (!s.rangeCount || !this.bound) return null;
    const r = s.getRangeAt(0), parts: string[] = []; let any = false;
    for (const el of this.bound.children) {
      if (!r.intersectsNode(el) || el.matches('.m-acts')) continue;
      const md = (el as HTMLElement).dataset.md, t = md != null ? rawLines(el, md, r) : null;
      if (t != null) { any = true; parts.push(t); continue; }
      const c = document.createRange(); c.selectNodeContents(el);
      if (r.compareBoundaryPoints(Range.START_TO_START, c) > 0) c.setStart(r.startContainer, r.startOffset);
      if (r.compareBoundaryPoints(Range.END_TO_END, c) < 0) c.setEnd(r.endContainer, r.endOffset);
      const x = c.toString().trim(); if (x) parts.push(x);
    }
    return any ? parts.join('\n\n') : null;
  }

  // ---------- motions ----------
  private land(node: Node | null, off: number) {
    if (!node) return false;
    const p = this.inside(node) || node.nodeType !== 3 ? this.textAt(node, off) : null;
    if (!p || !this.inside(p.n) || !this.ok(p)) return false;
    this.f = p; return true;
  }
  private word(k: 'w' | 'b' | 'e'): Pt | null {
    // Walk only as far as the next word. Keep whitespace nodes between inline runs as word boundaries.
    const w = document.createTreeWalker(this.root!, NodeFilter.SHOW_TEXT);
    w.currentNode = this.f!.n;
    const step = (p: Pt, d: number): Pt | null => {
      const o = p.o + d; if (o >= 0 && o < p.n.data.length) return { n: p.n, o };
      let n: Node | null;
      while ((n = d > 0 ? w.nextNode() : w.previousNode()))
        if (this.inside(n) && n.length) return { n, o: d > 0 ? 0 : n.length - 1 };
      return null;
    };
    const sp = (p: Pt) => (p.n.data[p.o] ?? ' ').trim() === '';
    const blk = (p: Pt) => p.n.parentElement?.closest('p, li, td, th, div, summary, pre, h1, h2, h3, h4, h5, h6, figcaption, button');
    const gap = (a: Pt, b: Pt) => a.n !== b.n && blk(a) !== blk(b);
    let q: Pt | null = this.f!, r: Pt | null;
    if (k === 'w') {
      let crossed = sp(q);
      for (;;) { r = step(q, 1); if (!r) return null; if (gap(q, r)) crossed = true; q = r; if (sp(q)) crossed = true; else if (crossed) return q; }
    }
    const d = k === 'e' ? 1 : -1;
    q = step(q, d); if (!q) return null;
    while (sp(q)) { q = step(q, d); if (!q) return null; }
    for (;;) { r = step(q, d); if (!r || sp(r) || gap(q, r)) return q; q = r; }
  }
  /** ctrl-d / ctrl-u: the thread scrolls half its height and the cursor stays where it was on screen (as in Vim), on
   *  whatever line is there now. Near the end of the thread, where it can't scroll the whole way, the cursor makes up
   *  the rest, so at the very end it goes on toward the last (or first) line. It never steps line by line, so a tall
   *  block (a picture, a long message, a folded group) can't hold it back, and the screen is not scrolled back to it. */
  private half(d: number): boolean {
    const sc = this.scroller() || this.root!, b = sc.getBoundingClientRect(), band = { lo: b.top + MARGIN, hi: b.bottom - MARGIN };
    const f = this.f!, fr = document.createRange(); fr.setStart(f.n, f.o); fr.setEnd(f.n, Math.min(f.o + 1, f.n.data.length));
    const cur = this.row && this.mode === 'n' ? seen(this.row) : fr.getClientRects()[0] ?? fr.getBoundingClientRect();
    const x = this.row && this.mode === 'n' ? (this.x ?? cur.left + 12) : cur.left + 2;
    const at = Math.min(Math.max(cur.top, band.lo), band.hi), step = Math.round(sc.clientHeight / 2), before = sc.scrollTop;
    sc.scrollTop += d * step;
    const y = Math.min(Math.max(at + d * step - (sc.scrollTop - before), band.lo), band.hi);   // what the scroll did not cover
    const to = this.lineAt(y, x, band);
    if (to) this.f = to.p;
    return !!to?.seen;
  }
  /** The line of text (or row) nearest a height on screen, preferring one that shows; seen when it does. */
  private lineAt(y: number, x: number, band: { lo: number; hi: number }, all = false): { p: Pt; seen: boolean } | null {
    let best: { n: Text; q: DOMRect; row: Element | null } | null = null, bd = Infinity, bs = false;
    const rows = new Set<Element>();
    for (const n of all ? this.texts(this.root!) : this.near(band)) {
      const row = this.mode === 'n' ? n.parentElement?.closest(ROWS) ?? null : null;
      if (row) { if (rows.has(row)) continue; rows.add(row); }
      const p = { n, o: n.data.length - n.data.trimStart().length }; if (!this.ok(p) || folded(n)) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      const clip = n.parentElement?.closest('.m-clip.shut'), cut = clip ? clip.getBoundingClientRect().bottom - 8 : Infinity;
      const qs = row ? [seen(row)] : [...r.getClientRects()].filter(q => q.width > 0 && q.height > 0 && q.top < cut);
      for (const q of qs) {
        if (q.height <= 0) continue;
        // on screen: wholly, or for a row taller than the screen (a big picture), across the middle of it
        const shows = q.height > band.hi - band.lo ? q.bottom > band.lo && q.top < band.hi : q.top >= band.lo - MARGIN && q.bottom <= band.hi + MARGIN, dist = y < q.top ? q.top - y : y > q.bottom ? y - q.bottom : 0;
        if ((shows && !bs) || (shows === bs && dist < bd)) { best = { n, q, row }; bd = dist; bs = shows; }
      }
    }
    if (!all && !bs) return this.lineAt(y, x, band, true);   // no line on screen: the nearest one, wherever it is
    if (!best) return null;
    const { n, q, row } = best;
    if (row) { const p = this.firstText(row); return p && { p, seen: bs }; }
    const c = bs ? caretAt(Math.min(Math.max(x, q.left + 1), q.right - 1), (Math.max(q.top, band.lo) + Math.min(q.bottom, band.hi)) / 2) : null;
    return { p: { n, o: solid(n, Math.min(c && c.startContainer === n ? c.startOffset : lineStart(n, q), n.data.length - 1)) }, seen: bs };
  }
  /** Up or down a line by geometry, which works on any static text. */
  private vert(d: number): boolean {
    const f = this.f!, root = this.root!;
    const fr = document.createRange(); fr.setStart(f.n, f.o); fr.setEnd(f.n, Math.min(f.o + 1, f.n.data.length));
    const row = this.mode === 'n' ? this.row : null, box = () => row ? seen(row) : fr.getClientRects()[0];
    const sc = (root.closest('.thread') as HTMLElement) || root;
    let rect = box(); if (!rect) return false;
    // a cursor off screen (Show more opened a tall message above or around it) comes back into view first: the probe
    // only reaches lines on screen, and finding none would leave the reader for the composer
    const sb = sc.getBoundingClientRect();
    if (rect.top > sb.bottom - MARGIN || rect.bottom < sb.top + MARGIN) {
      sc.scrollTop += rect.top > sb.bottom - MARGIN ? rect.bottom - sb.bottom + MARGIN : rect.top - sb.top - MARGIN;
      rect = box(); if (!rect) return false;
    }
    const x = row ? (this.x ?? rect.left + 12) : rect.left + 2; if (!row) this.x = x;
    const lh = row ? 18 : Math.max(14, rect.height);
    // in a box that scrolls on its own (a command's output): its next line in this direction may be scrolled out of
    // it, and the probe would pass over it to the line beyond the box. Scroll the box a line first
    const inner = row ? null : innerScroller(f.n, root);
    if (inner) {
      const cs = getComputedStyle(inner), ilh = parseFloat(cs.lineHeight) || lh * 1.4;
      const pad = d < 0 ? parseFloat(cs.paddingTop) : parseFloat(cs.paddingBottom);
      const ib = inner.getBoundingClientRect(), top = ib.top + inner.clientTop + pad, bottom = ib.top + inner.clientTop + inner.clientHeight - pad;
      const more = d < 0 ? inner.scrollTop > 0.5 : inner.scrollTop + inner.clientHeight < inner.scrollHeight - 0.5;
      // the line next to the cursor's isn't wholly inside the box's text area: bring it in
      const want = d < 0 ? rect.top - (ilh - rect.height) / 2 - ilh : rect.bottom + (ilh - rect.height) / 2 + ilh;
      if (more && (d < 0 ? want < top - 1 : want > bottom + 1)) { inner.scrollTop += d < 0 ? want - top : want - bottom; rect = box(); if (!rect) return false; }
    }
    // `moved`: how far the probe has scrolled the transcript, so each step goes on from where the last one looked (the
    // cursor's rect is from before the scroll); without it every step past the edge scrolled again and lines were skipped
    let moved = 0;
    const probe = (y: number) => {
      // nearest the cursor's column first, so the first line found is the one to land on
      const b = sc.getBoundingClientRect(), xs = [x]; for (let px = b.left + 10; px < b.right - 4; px += 18) xs.push(px);
      xs.sort((p, q) => Math.abs(p - x) - Math.abs(q - x));
      for (const px of xs) {
        const c = caretAt(px, y);
        if (!c || c.startContainer.nodeType !== 3 || !this.inside(c.startContainer) || !(c.startContainer as Text).data.trim() || folded(c.startContainer)) continue;
        // a blank line in a code block has no character to draw the cursor on: go on to the line beyond it
        if (blank(c.startContainer as Text, c.startOffset)) continue;
        if (row && row.contains(c.startContainer)) continue;
        const cr = c.getClientRects()[0];
        // the cursor's own line is where its rect was before the probe scrolled (`moved`): a line the scroll brought
        // to that height is the next one, not the cursor's
        if (cr && ((!row && Math.abs(cr.top - (rect.top - moved)) < 3) || y < cr.top - 3 || y > cr.bottom + 3)) continue;
        // going up into a long message that is cut short (k from its Show more): the lines fading out at its fold
        // would open it (reveal), so the cursor goes on to the last line above the fade and the message stays shut
        const clip = d < 0 && cr ? c.startContainer.parentElement?.closest('.m-clip.shut') : null;
        if (clip && cr && cr.bottom > clip.getBoundingClientRect().bottom - FOLD) continue;
        return c;
      }
      return null;
    };
    for (let i = 1; i <= 16; i++) {
      let y = (d > 0 ? rect.bottom + i * lh * 0.55 - 3 : rect.top - i * lh * 0.55 + 3) - moved;
      const b = sc.getBoundingClientRect();
      if (y > b.bottom - 4 || y < b.top + 4) { const before = sc.scrollTop; sc.scrollTop += d * lh * 4; moved += sc.scrollTop - before; y -= sc.scrollTop - before; if (y > b.bottom - 4 || y < b.top + 4) return this.intoEdit(d, null); }
      const c = probe(y); if (!c) continue;
      return this.intoEdit(d, c.startContainer) || this.land(c.startContainer, c.startOffset);
    }
    const now = row ? seen(row) : fr.getClientRects()[0];   // the probe may have scrolled
    return (!!now && this.across(d, now, x, row, sc)) || this.intoEdit(d, null);
  }
  /** j / k over a gap taller than the probe reaches (an image, a tall block of anything without text): the next line
   *  of text in that direction, wherever it is, scrolled into view, at the column nearest the cursor's. */
  private across(d: number, rect: DOMRect, x: number, row: HTMLElement | null, sc: HTMLElement): boolean {
    const from = this.f!.n; if (!from.data.trim() || !this.inside(from)) return false;
    const w = document.createTreeWalker(this.root!, NodeFilter.SHOW_TEXT); w.currentNode = from;
    let n: Node | null;
    while ((n = d > 0 ? w.nextNode() : w.previousNode())) {
      if (!this.inside(n) || !n.data.trim()) continue;
      if (row?.contains(n) || folded(n)) continue;   // a shut fold's lines still have boxes, drawn nowhere
      const r = document.createRange(); r.selectNodeContents(n);
      const lines = () => [...r.getClientRects()].filter(q => q.width > 0 && q.height > 0), rs = lines();
      const k = d > 0 ? rs.findIndex(q => q.top >= rect.bottom - 2) : rs.findLastIndex(q => q.bottom <= rect.top + 2); if (k < 0) continue;
      // text hidden below a long message's fold is not a line on screen; going up, the fold is passed over
      const clip = n.parentElement?.closest('.m-clip.shut');
      if (d < 0 && clip && rs[k].top > clip.getBoundingClientRect().bottom - 8) continue;
      if (this.intoEdit(d, n)) return true;
      const b = sc.getBoundingClientRect();
      if (rs[k].bottom > b.bottom - MARGIN) sc.scrollTop += rs[k].bottom - b.bottom + MARGIN;
      else if (rs[k].top < b.top + MARGIN) sc.scrollTop += rs[k].top - b.top - MARGIN;
      const ln = lines()[k] ?? rs[k];
      const c = caretAt(Math.min(Math.max(x, ln.left + 1), ln.right - 1), (ln.top + ln.bottom) / 2);
      if (c && c.startContainer === n) return this.land(n, c.startOffset);
      return this.land(n, d > 0 ? n.data.length - n.data.trimStart().length : 0);
    }
    return false;
  }
  private jump(list: Element[], d: number) {
    const f = this.f!, rel = d < 0 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
    const hits = list.filter(el => !el.contains(f.n) && (el.compareDocumentPosition(f.n) & rel)), el = d < 0 ? hits[hits.length - 1] : hits[0], p = el && this.firstText(el);
    if (!p || !this.ok(p)) return false; this.f = p; return true;
  }
  private go(dir: 'backward' | 'forward', gran: 'character' | 'lineboundary') {
    const s = getSelection()!, f = this.f!; s.setBaseAndExtent(f.n, f.o, f.n, f.o); s.modify('move', dir, gran);
    // the caret before the first character of a text node in the line (inline code, bold, a link) can come back as
    // the end of the text before it, the same place to the browser: land(), which keeps the cursor on a character,
    // would put it on that text's last character (l stuck outside inline code, h out of it skipping its first letter)
    const n = s.focusNode;
    if (gran === 'character' && n?.nodeType === 3 && s.focusOffset >= (n as Text).data.length) {
      const w = document.createTreeWalker(this.root!, NodeFilter.SHOW_TEXT); w.currentNode = n;
      for (let m = w.nextNode() as Text | null; m; m = w.nextNode() as Text | null) if (m.data.length && this.inside(m)) return this.land(m, 0);
    }
    return this.land(n, gran === 'lineboundary' && dir === 'forward' ? Math.max(0, s.focusOffset - 1) : s.focusOffset);
  }
  private blocks() { return [...this.root!.querySelectorAll(BLOCKS)].filter(el => !el.parentElement?.closest('[data-src]')); }

  /** The mouse: click moves the cursor, a drag is v, a triple click is V. Called after mouseup. */
  fromMouse(e: MouseEvent, root: HTMLElement, down?: { x: number; y: number }) {
    this.root = root;
    const s = getSelection()!;
    const gut = (e.target as Element).closest?.('.diff .dl > .n');   // a diff's line number: the start of that line
    if (gut) { s.removeAllRanges(); const p = gut.nextElementSibling && this.firstText(gut.nextElementSibling); if (p) this.begin(root, 'n', p); return; }
    const actionable = (e.target as Element).closest('button, input, textarea, summary, img, a:not(.clink), [data-act]');
    const c = caretAt(e.clientX, e.clientY);
    const icon = (e.target as Element).closest?.('.clink');   // a link's file icon: the link's first character
    const at = c && c.startContainer.nodeType === 3 && this.inside(c.startContainer) && (c.startContainer as Text).data.trim() ? this.textAt(c.startContainer, c.startOffset) : icon ? this.firstText(icon) : null;
    // a triple click in the blank space beside a line (outside the column) is still that line's
    if (s.isCollapsed && (actionable || (!root.contains(e.target as Node) && !(e.detail >= 3 && at && root.contains(at.n))))) return;
    // a triple click: the paragraph (or list item, heading, code block) under the pointer, as the browser shows it,
    // in VISUAL; V would keep only the one wrapped line clicked, and the browser's own end runs into the next block
    // A drag after the third click runs from the paragraph it started in to the one under the pointer (in the same
    // message); one that ends off the text keeps the paragraph it started in.
    const pt = (x: number, y: number) => { const r = caretAt(x, y); return r && r.startContainer.nodeType === 3 && this.inside(r.startContainer) && (r.startContainer as Text).data.trim() ? this.textAt(r.startContainer, r.startOffset) : null; };
    const from = e.detail >= 3 && down ? pt(down.x, down.y) ?? at : at;
    if (e.detail >= 3 && from) {
      const PARA = 'p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, td, th, .mt, summary';
      const edges = (p: Pt) => { const para = p.n.parentElement?.closest(PARA); if (para?.matches('pre')) return this.codeLine(para, p); const ns = para ? this.texts(para).filter(n => n.data.trim()) : []; return ns.length ? { a: { n: ns[0], o: ns[0].data.length - ns[0].data.trimStart().length }, z: { n: ns[ns.length - 1], o: Math.max(0, ns[ns.length - 1].data.trimEnd().length - 1) } } : null; };
      const p0 = edges(from), bd = this.blockOf(from), to = at && bd?.contains(at.n) && edges(at) ? at : from, p1 = edges(to);
      if (p0 && p1) {
        const back = !!(to.n.compareDocumentPosition(from.n) & Node.DOCUMENT_POSITION_FOLLOWING);
        return back ? this.begin(root, 'v', p1.a, p0.z) : this.begin(root, 'v', p1.z, p0.a);
      }
      return this.begin(root, 'V', from);
    }
    if (!s.isCollapsed && s.anchorNode && root.contains(s.anchorNode)) {
      const fwd = !!(s.anchorNode.compareDocumentPosition(s.focusNode!) & Node.DOCUMENT_POSITION_FOLLOWING) || (s.anchorNode === s.focusNode && s.focusOffset >= s.anchorOffset);
      const a = this.textAt(s.anchorNode, fwd ? s.anchorOffset : s.anchorOffset - 1);
      const f = this.textAt(s.focusNode!, fwd ? s.focusOffset - 1 : s.focusOffset);
      if (a && f && e.detail === 2 && fwd) while (f.o > 0 && f.n.data[f.o].trim() === '' && (f.n !== a.n || f.o > a.o)) f.o--;
      if (a && f) return this.begin(root, 'v', f, a);
    }
    if (at) this.begin(root, 'n', at);
  }

  /** The line of a code block (`pre`) that `p` is on, from its first character to its last: one line of code, as a
   *  triple click shows it with Vim keys off, not the whole block. Its text runs over many nodes (one per coloured
   *  token, the line breaks between them), so the line is found in the block's whole text. */
  private codeLine(pre: Element, p: Pt): { a: Pt; z: Pt } | null {
    const w = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT), ns: Text[] = [], at: number[] = [];
    let all = '', i0 = -1;
    for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) { if (n === p.n) i0 = all.length + p.o; ns.push(n); at.push(all.length); all += n.data; }
    if (i0 < 0) return null;
    const s = all.lastIndexOf('\n', i0 - 1) + 1, e = all.indexOf('\n', i0), line = all.slice(s, e < 0 ? all.length : e);
    if (!line.trim()) return null;
    const a = s + line.length - line.trimStart().length, z = a + line.trim().length - 1;
    const pt = (g: number): Pt => { let k = ns.length - 1; while (k > 0 && at[k] > g) k--; return { n: ns[k], o: g - at[k] }; };
    return { a: pt(a), z: pt(z) };
  }

  /** Put the cursor at the start of an element (a quote's source, a timeline tick's message). */
  at(el: Element) { const p = this.firstText(el); if (!p || !this.root) return; this.begin(this.root, 'n', p); }

  /** Folds, as in Vim: zr / zm more or less of the agent's work, zR / zM open or close every fold. Takes the key after z. */
  fold(k: string, root: Element): boolean {
    if (k === 'r' || k === 'm') { this.host.density?.(k === 'r' ? 1 : -1); return false; }
    if (k !== 'R' && k !== 'M') return false;
    root.querySelectorAll<HTMLDetailsElement>('details.tool').forEach(d => { d.open = k === 'R'; });
    // a cursor that is now inside a shut fold goes to the row that folds it
    const f = this.on ? this.f : null; if (!f) return false;
    let shut: Element | null | undefined = null;
    for (let d = f.n.parentElement?.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) shut = d;
    const p = shut && this.firstText(shut.querySelector(':scope > summary')!);
    if (p && this.ok(p)) this.f = p;
    return true;
  }

  // ---------- keys ----------
  surface: Surface = {
    kind: 'reader',
    mode: (): Mode => (this.mode === 'v' ? 'VISUAL' : this.mode === 'V' ? 'V-LINE' : 'NORMAL'),
    // with Vim keys off a letter is not a command: the arrows, enter, esc, page keys and / still read
    key: k => { if (!this.on || (!S.settings.vim && k.length === 1 && k !== '/')) return false; return this.key(k); },
  };

  /** A key, with a count before it (3w, 5j) and the shared search keys. */
  key(k: string): boolean {
    // mod-c (ctrl-c on Windows, cmd-c on a Mac) copies a selection as y does, as in any app
    if (k === canon('mod-c') && this.mode !== 'n') k = 'y';
    if (!this.br && !this.g && !this.z && this.count.feed(k)) return true;
    const n = this.count.take();
    if (this.search.key(k, n)) return true;
    if (n > 1 && COUNTED.has(k)) { let used = false; for (let i = 0; i < n && this.on; i++) used = this.key1(k) || used; return used; }
    return this.key1(k);
  }

  private key1(k: string): boolean {
    if (!this.alive()) { if (!this.root || !this.enter(this.root)) { this.exit(); return true; } }
    const f = this.f!;
    const settle = () => { if (this.mode === 'n') { this.a = this.f; this.bound = null; } this.draw(); return true; };
    if (k === 'block-start') { const b = this.blocks().find(el => el.contains(f.n)), p = b && this.firstText(b); if (p && this.ok(p)) this.f = p; return settle(); }
    if (this.br) {   // [[ and ]]: your messages before / after
      const b = this.br; this.br = null; if (k !== b) return true;
      const mine = [...this.root!.querySelectorAll('[data-user]')];
      if (!this.jump(mine, b === '[' ? -1 : 1) && b === ']' && this.mode === 'n') { this.exit('down'); return true; }
      return settle();
    }
    if (this.z) { this.z = false; if (this.fold(k, this.root!)) return settle(); return true; }
    if (this.g) {
      this.g = false;
      if (k === 'g') {   // the top; in VISUAL the start of the message the selection is in
        const p = this.mode !== 'n' && this.bound ? this.edge(this.bound, false) : this.firstText(this.root!);
        if (p && this.ok(p)) this.f = p; return settle();
      }
      // g x / g f: follow the link under the cursor (a link in a reply, a path in a reply or a tool row)
      const link = k === 'x' || k === 'f' ? this.linkAt() || this.row?.querySelector<HTMLElement>('.flink') : null;
      if (link) this.follow(link);
      // g p: a diagram's code, or the diagram again (as g p switches a Markdown file's Preview and source)
      const dg = k === 'p' ? f.n.parentElement?.closest<HTMLElement>('.mmd') : null;
      if (dg) {
        const par = dg.parentElement!, i = [...par.children].indexOf(dg);   // the block is drawn anew: find it by its place
        dg.querySelector<HTMLButtonElement>('.mmd-tg')?.click();
        requestAnimationFrame(() => { const el = par.children[i], p = el && this.on && this.firstText(el); if (p) { this.f = this.a = p; this.x = null; this.draw(); } });
      }
      return true;
    }
    if (this.row && this.mode === 'n') {
      const row = this.row, det = row.matches('summary') ? row.parentElement as HTMLDetailsElement : null;
      if (row.matches(KROWS)) {   // a row of buttons (a request's answers, a reply's actions): h / l choose, enter presses
        const bs = [...row.querySelectorAll<HTMLButtonElement>('button:not([disabled])')], c = row.querySelector<HTMLButtonElement>('.kcur') || row.querySelector<HTMLButtonElement>('.primary') || bs[0], i = bs.indexOf(c);
        const d = ['l', 'right', 'w', 'e'].includes(k) ? 1 : ['h', 'left', 'b'].includes(k) ? -1 : 0;
        const to = d ? i + d : k === '0' || k === 'home' ? 0 : k === '$' || k === 'end' ? bs.length - 1 : null;
        if (to != null && bs.length) { bs.forEach(b => b.classList.remove('kcur')); bs[Math.max(0, Math.min(bs.length - 1, to))].classList.add('kcur'); return true; }
        if ((k === 'enter' || k === 'o' || k === 'space') && c) {
          if (row.matches('.af')) { this.clear(); c.click(); this.host.exit('normal'); return true; }
          c.click(); if (this.on && this.alive()) this.draw();   // copy keeps the cursor here; fork and side chat move on
          return true;
        }
        if (row.matches('.m-acts') && (k === 'v' || k === 'V')) {   // nothing to select on it: start at the reply's last character
          const bd = row.closest(SEL_BLOCK), p = bd && this.edge(bd, true, null); if (!p) return true; this.f = p;
        }
      }
      if (row.matches('.mmd') && k === 'y') { row.querySelector<HTMLButtonElement>('.mmd-tg + .ib')?.click(); return true; }   // a diagram's code
      if (row.matches('.turn > summary') && (k === 'v' || k === 'V')) {   // nor on "Worked for": start at the answer below it
        const bd = row.closest(SEL_BLOCK), ns = bd ? this.texts(bd).filter(n => selectable(n) && !part(n)) : [];
        if (!ns[0]) return true; this.f = { n: ns[0], o: ns[0].data.length - ns[0].data.trimStart().length };
      }
      if (row.matches('.tchip')) {   // a thread pill in the text is one step: h / l (w / b / e) to the text either side of it
        const d = ['l', 'right', 'w', 'e'].includes(k) ? 1 : ['h', 'left', 'b'].includes(k) ? -1 : 0;
        if (d) {
          const bd = row.closest(SEL_BLOCK) ?? row.parentElement!, ns = this.texts(bd).filter(n => selectable(n) && n.data.trim());
          const i = d > 0 ? ns.findIndex(n => !row.contains(n) && (row.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)) : ns.map(n => !row.contains(n) && !!(row.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING)).lastIndexOf(true);
          const n = i >= 0 ? ns[i] : null;
          if (n) { const o = d > 0 ? n.data.length - n.data.trimStart().length : Math.max(0, n.data.trimEnd().length - 1); this.f = this.a = { n, o }; this.x = null; this.draw(); }
          return true;
        }
      }
      if (row.matches('.sc-link')) {   // a reply's side chat links sit on one line: h / l (w / b / e, 0 / $) step along them
        const ls = [...row.parentElement!.querySelectorAll<HTMLElement>(':scope > .sc-link')], i = ls.indexOf(row);
        const d = ['l', 'right', 'w', 'e'].includes(k) ? 1 : ['h', 'left', 'b'].includes(k) ? -1 : 0;
        const to = d ? i + d : k === '0' || k === 'home' ? 0 : k === '$' || k === 'end' ? ls.length - 1 : null;
        if (to != null) { const p = ls[Math.max(0, Math.min(ls.length - 1, to))]; const q = p !== row && this.firstText(p); if (q) { this.f = this.a = q; this.x = null; this.draw(); } return true; }
      }
      // an Edited card's Show N more files: l shows them, h collapses them, as a fold
      // a command's row: y copies the command, Y what it printed; l / h also show and hide the rest of a long command
      const box = det?.matches('.cx') ? det.querySelector<HTMLElement>('.cx-box') : null;
      if (box && (k === 'y' || k === 'Y')) { box.querySelector<HTMLButtonElement>(k === 'y' ? '.cx-cmd > .ib' : '.cx-ob > .ib')?.click(); return true; }
      const more = row.matches('.ec-more') ? row as HTMLButtonElement : box && det!.open ? box.querySelector<HTMLButtonElement>('.cx-more') : null;
      if (k === 'l' || k === 'right') { if (det && !det.open) det.open = true; else if (more?.ariaExpanded === 'false') more.click(); this.draw(); return true; }
      if (k === 'h' || k === 'left') { if (box && more?.ariaExpanded === 'true') more.click(); else if (det) det.open = false; else if (more?.ariaExpanded === 'true') more.click(); this.draw(); return true; }
      if (k === 'enter' || k === 'o') {
        if (det) { det.open = !det.open; this.draw(); return true; }
        // nothing to unfold: a row that names a file (Read) opens it; a button row is pressed
        const link = row.querySelector<HTMLElement>('.flink'), zoom = row.querySelector<HTMLElement>('[data-zoom]'), b = row.matches('button') ? row as HTMLButtonElement : row.querySelector('button');
        if (link) { this.clear(); getSelection()?.removeAllRanges(); link.click(); }
        else if (zoom) zoom.click();   // an image, a diagram, opens large
        // Show more / less stays on its row. Otherwise the reader lets go after the press, not before: a popup the press
        // opens (a subagent, a side chat) notes the reading cursor as the place to come back to (rule 15)
        else if (b) { const keep = row.matches('.m-more, .ec-more'); b.click(); if (keep && this.on && this.alive()) this.draw(); else if (!keep && this.on) this.clear(); }
        return true;
      }
      if ('wbe0$'.includes(k) && k.length === 1) return true;
    }
    // shift-f10 / the menu key on a link: its menu (a web link's New tab / Default browser), as a right-click opens it;
    // on one of your messages, that message's (Edit and resend, Copy)
    if (this.mode === 'n' && menuKey(k)) { const l = this.linkAt() ?? f.n.parentElement?.closest('.m-user[data-ev]'); menuOn(l); return !!l; }
    // enter (o, or shift-enter / O for a new split, or a Browser tab for a web link) on a link in the text follows it, as g x does
    const here = this.mode === 'n' && !this.row && ['enter', 'o', 'shift-enter', 'O'].includes(k) ? this.linkAt() : null;
    if (here) { this.follow(here, k === 'shift-enter' || k === 'O'); return true; }
    // on one of your messages, an editing key edits it (edit and resend)
    const mine = this.mode === 'n' && !this.row ? f.n.parentElement?.closest<HTMLElement>('.m-user.can-edit[data-ev]') : null;
    if (mine && ['i', 'a', 'I', 'A', 'c', 'C', 'd', 'D', 'x'].includes(k)) {
      const box = mine.querySelector<HTMLElement>(':scope > .m-clip > .mt') || mine;
      const offset = box.contains(f.n) ? rawAt(box, box.dataset.md ?? box.textContent ?? '', f.n, f.o) : 0;
      this.clear(); getSelection()?.removeAllRanges();
      this.host.edit(mine.dataset.ev!, offset, k);
      return true;
    }
    switch (k) {
      case 'g': this.g = true; return true;
      case 'z': this.z = true; return true;
      case '[': case ']': this.br = k; return true;
      case '{': this.jump(this.blocks(), -1); break;
      case '}': if (!this.jump(this.blocks(), 1) && this.mode === 'n') { this.exit('down'); return true; } break;
      case 'h': case 'left': this.go('backward', 'character'); break;
      case 'l': case 'right': this.go('forward', 'character'); break;
      case 'w': case 'e': case 'b': { const p = this.word(k); if (p && this.ok(p)) this.f = p; break; }
      case '0': case 'home': this.go('backward', 'lineboundary'); break;
      case '$': case 'end': this.go('forward', 'lineboundary'); break;
      case 'k': case 'up': this.vert(-1); if (!this.on) return true; break;   // into the edit box
      case 'ctrl-d': case 'pagedown': case 'ctrl-u': case 'pageup': {   // the screen already moved: don't move it back
        this.still = this.half(k === 'ctrl-d' || k === 'pagedown' ? 1 : -1);
        try { return settle(); } finally { this.still = false; }
      }
      case 'j': case 'down': if (!this.vert(1) && this.mode === 'n') { this.exit('down'); return true; } if (!this.on) return true; break;
      case 'v': case 'V':
        if (this.mode === 'n') this.a = this.f;
        this.mode = this.mode === k ? 'n' : k;
        this.bound = this.mode === 'n' ? null : this.blockOf(this.a!);
        break;
      case 'y':
        if (this.mode === 'n') { if (this.host.answer?.(true)) return true; break; }
        { const s = getSelection()!; yank(this.mode === 'V' ? this.markdown(s) ?? s.toString() : s.toString(), this.mode === 'V'); }
        this.mode = 'n'; break;
      case 'n': if (this.mode === 'n' && this.host.answer?.(false)) return true; return true;
      case 'esc': if (this.mode !== 'n') { this.mode = 'n'; break; } if (this.search.clear()) break; this.exit(); return true;
      case 'q': this.exit(); return true;
      case 'G': {   // the last line of the conversation, just above the composer: the last reply's actions when it has them
        if (this.mode !== 'n') { const p = this.bound ? this.edge(this.bound, true) : null; if (p && this.ok(p)) this.f = p; return settle(); }   // VISUAL: the end of the message
        this.enter(this.root!, 'end'); return true;
      }
      case 'i': case 'a': this.exit('insert'); return true;
      default: return false;   // other keys go on to the app's NORMAL layer (: H L | \\ ?), which drops the rest
    }
    return settle();
  }
}

/** Faded out (a reply's action row away from the pointer and the cursor): its ghost would ring nothing. */
function hidden(el: Element, root: Element): boolean {
  for (let e: Element | null = el; e && e !== root; e = e.parentElement) if (getComputedStyle(e).opacity === '0') return true;
  return false;
}
/** Is the point over a character (not the blank space beside a line, a margin, the gap next to a bubble)? With
 *  `beside`, the blank space beside a line counts too (the same row): a triple click there selects that line's
 *  paragraph, as the browser does. */
export function onText(x: number, y: number, beside = false): boolean {
  const c = caretAt(x, y), n = c?.startContainer; if (!c || !n || n.nodeType !== 3) return false;
  const t = n as Text, r = document.createRange();
  let back = c.startOffset - 1; if (beside) while (back > 0 && !t.data[back]?.trim()) back--;   // a wrapped line ends in a space
  for (const o of [back, c.startOffset]) {
    if (o < 0 || o >= t.data.length || !t.data[o].trim()) continue;
    r.setStart(t, o); r.setEnd(t, o + 1);
    for (const b of r.getClientRects()) if ((beside || (x >= b.left - 2 && x <= b.right + 2)) && y >= b.top - 2 && y <= b.bottom + 2) return true;
  }
  return false;
}
/** A triple click's selection, as the browser makes it, takes in a line's indent and runs on to the start of the next
 *  line or block, so the next line flashed until mouseup put the selection on the text. Trim it to its first and last
 *  characters (not the time and actions after a reply); called before the frame is painted, on the press and on each move of a drag after it. */
export function trimToText(root: Element) {
  const s = getSelection(); if (!s || s.isCollapsed || !s.anchorNode || !root.contains(s.anchorNode)) return;
  const r = s.getRangeAt(0), w = document.createTreeWalker(r.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const ns: Text[] = [];
  if (r.commonAncestorContainer.nodeType === 3) ns.push(r.commonAncestorContainer as Text);
  else for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) if (r.intersectsNode(n) && selectable(n)) ns.push(n);   // not the reply's time and actions after it
  const lo = (n: Text) => (n === r.startContainer ? r.startOffset : 0), hi = (n: Text) => (n === r.endContainer ? r.endOffset : n.data.length);
  let a: [Text, number] | null = null, z: [Text, number] | null = null;
  for (const n of ns) { const i = n.data.slice(lo(n), hi(n)).search(/\S/); if (i >= 0) { a = [n, lo(n) + i]; break; } }
  for (const n of [...ns].reverse()) { const t = n.data.slice(lo(n), hi(n)), i = t.search(/\S\s*$/); if (i >= 0) { z = [n, lo(n) + i + 1]; break; } }
  if (!a || !z) return;
  if (a[0] === r.startContainer && a[1] === r.startOffset && z[0] === r.endContainer && z[1] === r.endOffset) return;
  const fwd = s.anchorNode === r.startContainer && s.anchorOffset === r.startOffset;
  if (fwd) s.setBaseAndExtent(a[0], a[1], z[0], z[1]); else s.setBaseAndExtent(z[0], z[1], a[0], a[1]);
}
/** Inside a shut fold (and not on the summary that folds it): the browser still gives such text boxes, but it is
 *  not on screen. */
function folded(n: Node): boolean {
  for (let d = n.parentElement?.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])'))
    if (![...d.children].some(c => c.matches('summary') && c.contains(n))) return true;
  return false;
}
/** The nearest box between a text and the transcript that scrolls by itself (a command's output), if any. */
function innerScroller(n: Node, root: Element): HTMLElement | null {
  for (let el = n.parentElement; el && el !== root && root.contains(el); el = el.parentElement)
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  return null;
}

/** A cursor in a box that scrolls sideways (a wide table, a long line of code): scroll the box just enough to show
 *  it, with a little margin, as the transcript does up and down. */
function sideways(at: Range) {
  const r = at.getBoundingClientRect();
  for (let el = (at.startContainer.nodeType === 1 ? at.startContainer as Element : at.startContainer.parentElement); el && !el.matches('.chat'); el = el.parentElement) {
    if (!(el instanceof HTMLElement) || el.scrollWidth <= el.clientWidth + 1 || !/auto|scroll/.test(getComputedStyle(el).overflowX)) continue;
    const b = el.getBoundingClientRect(), m = Math.min(MARGIN, el.clientWidth / 4), left = b.left + el.clientLeft, right = left + el.clientWidth;
    if (r.left < left + m) el.scrollLeft += r.left - left - m;
    else if (r.right > right - m) el.scrollLeft += r.right - right + m;
    return;
  }
}
/** A blank line of a code block's text: the line break there is all there is, and it draws nothing. */
function blank(n: Text, o: number): boolean { return n.data[o] === '\n' && (o === 0 || n.data[o - 1] === '\n'); }
/** A character the cursor shows on. A line break draws nothing (a code block's text keeps its line breaks): at the
 *  end of a line, its last character; on a blank line, the first character after it. */
function solid(n: Text, o: number): number {
  if (n.data[o] !== '\n') return o;
  if (!blank(n, o)) return o - 1;
  const i = n.data.slice(o).search(/\S/); if (i >= 0) return o + i;
  const j = n.data.slice(0, o).search(/\S\s*$/); return j >= 0 ? j : o;
}
/** The first character of a text node on the line of a box (one of its getClientRects). */
function lineStart(n: Text, line: DOMRect): number {
  const r = document.createRange(); let lo = 0, hi = n.data.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; r.setStart(n, m); r.setEnd(n, m + 1); if ((r.getClientRects()[0]?.bottom ?? 0) <= line.top + 1) lo = m + 1; else hi = m; }
  while (lo < n.data.length - 1 && !n.data[lo].trim()) lo++;
  return lo;
}
/** A row's box as far as it shows: a picture in a long message that is cut short ends at the fold. */
function seen(row: Element): DOMRect {
  const r = row.getBoundingClientRect(), clip = row.closest('.m-clip.shut'); if (!clip) return r;
  const c = clip.getBoundingClientRect(), bottom = Math.min(r.bottom, c.bottom);
  return new DOMRect(r.left, r.top, r.width, Math.max(0, bottom - r.top));
}
function caretAt(x: number, y: number): Range | null {
  const d = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
  if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
  const p = d.caretPositionFromPoint?.(x, y); if (!p) return null;
  const r = document.createRange(); r.setStart(p.offsetNode, p.offset); return r;
}
