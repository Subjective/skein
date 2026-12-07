// Markdown edited as it reads (the file's Preview): the text stays the file's own Markdown, byte for byte, and only
// its look changes. Headings, emphasis, inline code, links, lists, task boxes, quotes and rules draw rendered while
// you edit; the syntax marks (`**`, `#`, `- [ ]`, `](url)`) show only on the cursor's line, with the styling kept
// (Josh, 2026-11-23), so they can be changed or deleted in place. An image (`![alt](src)`) draws in place of its
// syntax; on the cursor's line the syntax shows and the image stays, after it. A table draws as a table until the cursor is in it,
// then shows its source in the code font, where it can be edited. Fenced code is the file's text, coloured in its
// language, under a header like a chat reply's code block. A Mermaid diagram draws in its place, as a table does: with
// the cursor in it its source shows, the diagram drawn live under it. Every key is still
// Vim's; nothing here takes one.
import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { fenceLabel } from '../../views/tools/highlight';
import { copyCode } from '../copy';
import { imageSource, imageUrl, type ImgBase } from '../images';
import { openLightbox } from '../Lightbox';
import { drawMermaid, drawnMermaid, isMermaid, onRetheme, ownIds, svgUrl, type Drawn } from '../mermaid';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { markdownLang } from './lang';

class Bullet extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'md-bullet'; s.textContent = '•'; return s; }
}
class Check extends WidgetType {
  constructor(readonly on: boolean, readonly at: number) { super(); }
  eq(o: Check) { return o.on === this.on && o.at === this.at; }
  toDOM(view: EditorView) {
    const b = document.createElement('span');
    b.className = 'md-check' + (this.on ? ' on' : '');
    b.setAttribute('role', 'checkbox'); b.setAttribute('aria-checked', String(this.on));
    // a click ticks the box: one character of the file changes ([ ] and [x]), nothing else
    b.onmousedown = e => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.at + 1, to: this.at + 2, insert: this.on ? ' ' : 'x' } });
    };
    return b;
  }
  ignoreEvent() { return false; }
}
/** A fenced block's header: its language, and Copy code (chat replies' .cblk, ui/copy.ts). A click on the label puts
 *  the cursor on the fence, which shows it as written. */
class FenceHead extends WidgetType {
  constructor(readonly label: string, readonly code: string) { super(); }
  eq(o: FenceHead) { return o.label === this.label && o.code === this.code; }
  toDOM() {
    const h = document.createElement('span'); h.className = 'md-cb-head';
    const t = document.createElement('span'); t.textContent = this.label; h.append(t);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ib sm'; b.title = 'Copy code'; b.setAttribute('aria-label', 'Copy code');
    b.innerHTML = '<svg class="i i-copy" aria-hidden="true"><use href="#i-copy"/></svg>';
    b.onmousedown = e => { e.preventDefault(); e.stopPropagation(); };
    b.onclick = e => { e.preventDefault(); e.stopPropagation(); copyCode(this.code); };
    h.append(b);
    return h;
  }
  ignoreEvent(e: Event) { return (e.target as Element).closest?.('button') != null; }
}
/** An image, loaded from its file or address (ui/images.ts); a click opens it large. One that can't be loaded shows
 *  its alt text (or file name) after an image icon, so the line still says what is there. */
class Img extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly base: ImgBase) { super(); }
  eq(o: Img) { return o.src === this.src && o.alt === this.alt && o.base.machine === this.base.machine && o.base.dir === this.base.dir; }
  toDOM(view: EditorView) {
    const w = document.createElement('span'); w.className = 'md-imgw';
    imageUrl(this.src, this.base).then(url => {
      const img = document.createElement('img');
      img.className = 'md-img'; img.alt = this.alt; img.src = url; img.dataset.zoom = '';
      img.onload = () => view.requestMeasure();
      img.onerror = () => this.broken(w);
      img.onmousedown = e => { if (e.button === 0) e.preventDefault(); };
      img.onclick = e => { e.preventDefault(); openLightbox(url, imageSource(this.src, this.base)); };
      w.replaceChildren(img);
    }, () => this.broken(w));
    return w;
  }
  private broken(w: HTMLElement) {
    const s = document.createElement('span'); s.className = 'md-img-x'; s.title = `Couldn't load ${this.src}`;
    s.innerHTML = '<svg class="i i-image" aria-hidden="true"><use href="#i-image"/></svg>';
    s.append(this.alt || this.src.replace(/[?#].*$/, '').split(/[\\/]/).pop() || this.src);
    w.replaceChildren(s);
  }
  ignoreEvent(e: Event) { return (e.target as Element).tagName === 'IMG'; }
}
class Rule extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'md-rule'; return s; }
}

/** Lines whose cursor (or one of several) is on them. */
const cursorLines = (st: EditorState) => st.selection.ranges.map(r => st.doc.lineAt(r.head).number);

/** A table's whole lines, and whether a cursor is in them (then it shows raw). */
function tableSpan(st: EditorState, from: number, to: number) {
  const doc = st.doc, a = doc.lineAt(from);
  let b = doc.lineAt(to);
  if (b.from === to && to > from) b = doc.lineAt(to - 1);
  const ls = cursorLines(st);
  return { from: a.from, to: b.to, a: a.number, b: b.number, raw: ls.some(l => l >= a.number && l <= b.number) };
}

/** A table row's cells: each one's text and where it starts in the file (pipes split it; `\|` does not). */
function cellsOf(text: string, at: number): { text: string; from: number }[] {
  const out: { text: string; from: number }[] = [];
  let i = 0;
  const end = text.replace(/\s+$/, '').length;
  while (i < end && /\s/.test(text[i])) i++;
  if (text[i] === '|') i++;
  let start = i;
  const push = (j: number) => {
    const raw = text.slice(start, j), lead = raw.length - raw.trimStart().length;
    out.push({ text: raw.trim(), from: at + start + lead });
  };
  for (; i < end; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '|') { push(i); start = i + 1; }
  }
  if (start < end) push(end);
  return out;
}

/** A cell's inline Markdown, drawn as DOM text (never HTML from the file): code, bold, italics, strikethrough, links. */
function inline(parent: HTMLElement, s: string) {
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(~~[^~]+~~)|(\[[^\]]+\]\([^)]*\))/g;
  let last = 0, m: RegExpExecArray | null;
  const span = (c: string, t: string, inner = false) => { const e = document.createElement('span'); e.className = c; if (inner) inline(e, t); else e.textContent = t; parent.appendChild(e); };
  while ((m = re.exec(s))) {
    if (m.index > last) parent.append(s.slice(last, m.index).replace(/\\\|/g, '|'));
    const t = m[0];
    if (m[1]) span('md-code', t.slice(1, -1));
    else if (m[2]) span('md-strong', t.slice(2, -2), true);
    else if (m[3]) span('md-em', t.slice(1, -1), true);
    else if (m[4]) span('md-s', t.slice(2, -2), true);
    else span('md-link', /^\[([^\]]+)\]/.exec(t)![1], true);
    last = m.index + t.length;
  }
  if (last < s.length) parent.append(s.slice(last).replace(/\\\|/g, '|'));
}

/** A GFM table, drawn as one: a click on a cell puts the cursor there, which shows the table's source. */
class Table extends WidgetType {
  constructor(readonly src: string, readonly at: number) { super(); }
  eq(o: Table) { return o.src === this.src && o.at === this.at; }
  get estimatedHeight() { return this.src.split('\n').length * 31; }
  toDOM(view: EditorView) {
    // the space around the box is the outer div's padding, not a margin: CodeMirror measures a block widget's box,
    // and a margin it does not see puts every click below the table that far off
    const wrap = document.createElement('div'), box = document.createElement('div'), t = document.createElement('table');
    wrap.className = 'md-tblw'; box.className = 'md-tbl'; box.appendChild(t); wrap.appendChild(box);
    const lines = this.src.split('\n');
    let at = this.at;
    const offs = lines.map(l => { const o = at; at += l.length + 1; return o; });
    const align = cellsOf(lines[1] ?? '', 0).map(c => /^:-+:$/.test(c.text) ? 'center' : /-:$/.test(c.text) ? 'right' : '');
    const head = cellsOf(lines[0], offs[0]), n = head.length;
    const row = (sec: HTMLElement, cs: { text: string; from: number }[], tag: 'th' | 'td', lineAt: number) => {
      const tr = document.createElement('tr');
      for (let j = 0; j < n; j++) {
        const c = document.createElement(tag), cell = cs[j];
        if (align[j]) c.style.textAlign = align[j];
        if (cell) inline(c, cell.text);
        c.dataset.pos = String(cell ? cell.from : lineAt);
        tr.appendChild(c);
      }
      sec.appendChild(tr);
    };
    const th = document.createElement('thead'); row(th, head, 'th', offs[0]); t.appendChild(th);
    if (lines.length > 2) {
      const tb = document.createElement('tbody');
      for (let i = 2; i < lines.length; i++) row(tb, cellsOf(lines[i], offs[i]), 'td', offs[i]);
      t.appendChild(tb);
    }
    wrap.onmousedown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const c = (e.target as HTMLElement).closest<HTMLElement>('[data-pos]');
      view.dispatch({ selection: { anchor: c ? Number(c.dataset.pos) : this.at } });
      view.focus();
    };
    return wrap;
  }
  ignoreEvent() { return true; }
}

/** A mermaid fence's code, and where its first line of code starts (null for a fence of another language). */
function mermaidOf(st: EditorState, n: { from: number; to: number; node: { getChild(name: string): { from: number; to: number } | null; getChildren(name: string): { from: number }[] } }) {
  const info = n.node.getChild('CodeInfo');
  if (!info || !isMermaid(st.sliceDoc(info.from, info.to))) return null;
  const doc = st.doc, a = doc.lineAt(n.from).number, b = doc.lineAt(n.to).number, marks = n.node.getChildren('CodeMark');
  const shut = marks.length > 1 && b > a && doc.lineAt(marks[marks.length - 1].from).number === b, last = shut ? b - 1 : b;
  return { code: last > a ? st.sliceDoc(doc.line(a + 1).from, doc.line(last).to) : '', at: a < doc.lines ? doc.line(a + 1).from : doc.line(a).to };
}

/** Draw a diagram into `el`, and again when the theme changes. While its source is edited (`live`), the last
 *  drawing stays until the next is made. */
const drawings = new WeakMap<HTMLElement, { code: string; off: () => void; t?: ReturnType<typeof setTimeout> }>();
function paint(el: HTMLElement, code: string, view: EditorView, live: boolean) {
  let w = drawings.get(el);
  if (!w) { w = { code, off: onRetheme(() => paint(el, w!.code, view, false)) }; drawings.set(el, w); }
  w.code = code; clearTimeout(w.t);
  const put = (d: Drawn) => {
    if (w!.code !== code) return;
    if ('svg' in d) { el.innerHTML = ownIds(d); el.className = 'md-mmd-view'; el.dataset.zoom = ''; }
    else { el.textContent = `Couldn't draw this diagram: ${d.error}`; el.className = 'md-mmd-view err'; delete el.dataset.zoom; }
    view.requestMeasure();
  };
  const now = drawnMermaid(code);
  if (now) put(now);
  else if (live) w.t = setTimeout(() => void drawMermaid(code).then(put), 150);
  else void drawMermaid(code).then(put);
}

/** A Mermaid diagram, drawn (`live` false: in place of its fence, under a header with Show code and Copy code; a click
 *  on the header puts the cursor in its code) or under its source while the cursor is in it (`live`). A click on the
 *  drawing opens it large. */
class Diagram extends WidgetType {
  constructor(readonly code: string, readonly at: number, readonly live: boolean) { super(); }
  eq(o: Diagram) { return o.code === this.code && o.at === this.at && o.live === this.live; }
  get estimatedHeight() { return 240; }
  toDOM(view: EditorView) {
    const wrap = document.createElement('div'), box = document.createElement('div'), pic = document.createElement('div');
    wrap.className = 'md-mmdw' + (this.live ? ' edit' : ''); box.className = 'md-mmd'; pic.className = 'md-mmd-view wait';
    if (!this.live) {
      const h = document.createElement('div'); h.className = 'md-cb-head';
      const t = document.createElement('span'); t.textContent = 'mermaid'; h.append(t);
      const btn = (icon: string, label: string, cls: string) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'ib sm ' + cls; b.title = label; b.setAttribute('aria-label', label);
        b.innerHTML = `<svg class="i i-${icon}" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
        h.append(b);
      };
      btn('code', 'Show code', 'md-mmd-tg'); btn('copy', 'Copy code', 'md-mmd-copy');
      box.append(h);
    }
    box.append(pic); wrap.append(box);
    wrap.onmousedown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const t = e.target as Element;
      if (t.closest('.md-mmd-copy')) { copyCode(this.code); return; }
      if (t.closest('[data-zoom]')) { openLightbox(svgUrl(t.closest('[data-zoom]')!.innerHTML)); return; }
      if (!this.live) { view.dispatch({ selection: { anchor: this.at } }); view.focus(); }
    };
    paint(pic, this.code, view, false);
    return wrap;
  }
  updateDOM(dom: HTMLElement, view: EditorView) {
    if (!this.live || !dom.classList.contains('edit')) return false;
    paint(dom.querySelector<HTMLElement>('.md-mmd-view')!, this.code, view, true);
    return true;
  }
  destroy(dom: HTMLElement) { const pic = dom.querySelector<HTMLElement>('.md-mmd-view'), w = pic && drawings.get(pic); if (w) { w.off(); clearTimeout(w.t); } }
  ignoreEvent() { return true; }
}

/** The tables the cursor is not in, drawn as tables, and the Mermaid diagrams (block widgets, so they come from
 *  state, not a view plugin). */
function tables(st: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  syntaxTree(st).iterate({
    enter: n => {
      if (n.name === 'Table') {
        const sp = tableSpan(st, n.from, n.to);
        if (!sp.raw) out.push(Decoration.replace({ widget: new Table(st.sliceDoc(sp.from, sp.to), sp.from), block: true }).range(sp.from, sp.to));
        return false;
      }
      if (n.name === 'FencedCode') {
        const m = mermaidOf(st, n), sp = m && tableSpan(st, n.from, n.to);
        if (m && sp) out.push(sp.raw ? Decoration.widget({ widget: new Diagram(m.code, m.at, true), block: true, side: 1 }).range(sp.to)
          : Decoration.replace({ widget: new Diagram(m.code, m.at, false), block: true }).range(sp.from, sp.to));
        return false;
      }
      // only block containers can hold a table
      if (!/^(Document|Blockquote|BulletList|OrderedList|ListItem)$/.test(n.name)) return false;
    },
  });
  return Decoration.set(out, true);
}

const tableField = StateField.define<DecorationSet>({
  create: tables,
  update(v, tr) {
    return tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state) ? tables(tr.state) : v;
  },
  provide: f => EditorView.decorations.from(f),
});

const hide = Decoration.replace({});
const cls = (c: string) => Decoration.mark({ class: c });
const line = (c: string) => Decoration.line({ class: c });
const selMark = Decoration.mark({ class: 'md-sel' });
const MARK: Record<string, string> = { Emphasis: 'md-em', StrongEmphasis: 'md-strong', Strikethrough: 'md-s', InlineCode: 'md-code' };
const INLINE_MARK = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark']);

function build(view: EditorView, base?: ImgBase): DecorationSet {
  const st: EditorState = view.state, doc = st.doc, out: Range<Decoration>[] = [];
  // the lines the cursor (or each cursor) is on: their marks show
  const lines = cursorLines(st);
  const on = (from: number, to: number) => { const a = doc.lineAt(from).number, b = doc.lineAt(to).number; return lines.some(l => l >= a && l <= b); };
  /** Hide a syntax mark unless the cursor is on its line. A selection keeps the look too: y still copies the Markdown. */
  const mark = (from: number, to: number) => { if (from < to) out.push((on(from, to) ? cls('md-dim') : hide).range(from, to)); };
  /** The selection over a block's lines (a code block, a table's source), marked on the text: their own background
   *  covers CodeMirror's selection layer, which is drawn under the lines. */
  const sel = st.selection.ranges.filter(r => !r.empty);
  const selIn = (a: number, b: number) => {
    const from = doc.line(a).from, to = doc.line(b).to;
    for (const r of sel) if (r.from < to && r.to > from) out.push(selMark.range(Math.max(r.from, from), Math.min(r.to, to)));
  };
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(st).iterate({
      from, to,
      enter: n => {
        const name = n.name;
        const h = /^(ATX|Setext)Heading(\d)$/.exec(name);
        if (h) { out.push(line('md-h md-h' + h[2]).range(doc.lineAt(n.from).from)); return; }
        if (name === 'HeaderMark') {
          const ln = doc.lineAt(n.from);
          // the leading #s and their space; a Setext underline (=== / ---) stays visible, dimmed
          if (n.from === ln.from) mark(n.from, Math.min(ln.to, n.to + 1)); else if (ln.text.trim().match(/^[=-]+$/)) out.push(cls('md-dim').range(n.from, n.to));
          return;
        }
        if (MARK[name]) { if (n.from < n.to) out.push(cls(MARK[name]).range(n.from, n.to)); return; }
        if (INLINE_MARK.has(name)) {
          // a fence's ``` is a CodeMark too: leave fenced code raw
          if (n.node.parent?.name === 'FencedCode') return;
          mark(n.from, n.to); return;
        }
        if (name === 'Link') {
          const marks = n.node.getChildren('LinkMark');
          if (marks.length >= 2) {
            const open = marks[0], close = marks[1];
            if (close.from > open.to) out.push(cls('md-link').range(open.to, close.from));
            mark(open.from, open.to);
            // ](url "title") as one mark: it shows while the cursor is anywhere on it, so the address can be edited
            mark(close.from, n.to);
          }
          return false;
        }
        if (name === 'Image' && base) {
          const marks = n.node.getChildren('LinkMark'), url = n.node.getChild('URL');
          if (marks.length < 2 || !url) return false;   // a reference image (![x][y]) stays as written
          const open = marks[0], close = marks[1];
          const img = new Img(st.sliceDoc(url.from, url.to), st.sliceDoc(open.to, close.from), base);
          if (!on(n.from, n.to)) { out.push(Decoration.replace({ widget: img }).range(n.from, n.to)); return false; }
          // the cursor's line: the syntax, as a link's, and the image after it
          if (close.from > open.to) out.push(cls('md-link').range(open.to, close.from));
          mark(n.from, open.to); mark(close.from, n.to);
          out.push(Decoration.widget({ widget: img, side: 1 }).range(n.to));
          return false;
        }
        if ((name === 'BulletList' || name === 'OrderedList') && n.node.parent?.name !== 'ListItem') {
          // a list sits indented from the text's edge, as in a chat reply (Cursor); a nested one keeps its own indent
          for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) out.push(line('md-li').range(doc.line(l).from));
          return;
        }
        if (name === 'ListMark') {
          const p = n.node.parent?.parent?.name;
          // a task's box stands where its bullet would (a chat reply's li.task)
          if (p === 'BulletList' && n.node.parent?.getChild('Task')) mark(n.from, Math.min(doc.lineAt(n.from).to, n.to + 1));
          else if (p === 'BulletList' && !on(n.from, n.to)) out.push(Decoration.replace({ widget: new Bullet() }).range(n.from, n.to));
          else out.push(cls('md-dim').range(n.from, n.to));
          return;
        }
        if (name === 'TaskMarker') {
          if (!on(n.from, n.to)) out.push(Decoration.replace({ widget: new Check(/x/i.test(st.sliceDoc(n.from, n.to)), n.from) }).range(n.from, n.to));
          return;
        }
        if (name === 'Blockquote') {
          for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) out.push(line('md-quote').range(doc.line(l).from));
          return;
        }
        if (name === 'QuoteMark') { const ln = doc.lineAt(n.from); mark(n.from, Math.min(ln.to, n.to + (st.sliceDoc(n.to, n.to + 1) === ' ' ? 1 : 0))); return; }
        if (name === 'HorizontalRule') {
          const ln = doc.lineAt(n.from);
          if (!on(ln.from, ln.to)) out.push(Decoration.replace({ widget: new Rule() }).range(n.from, n.to));
          return;
        }
        if (name === 'Table') {
          // drawn as a table by the state field; its source, in the code font, while the cursor is in it
          const sp = tableSpan(st, n.from, n.to);
          if (sp.raw) { for (let l = sp.a; l <= sp.b; l++) out.push(line('md-table' + (l === sp.a ? ' md-first' : '') + (l === sp.b ? ' md-last' : '')).range(doc.line(l).from)); selIn(sp.a, sp.b); }
          return false;
        }
        if (name === 'FencedCode' && !tableSpan(st, n.from, n.to).raw && mermaidOf(st, n)) return false;   // drawn by the state field
        if (name === 'FencedCode' || name === 'CodeBlock') {
          const a = doc.lineAt(n.from).number, b = doc.lineAt(n.to).number, c = 'md-fence';
          // a fenced block as a chat reply draws it: its opening fence is a header (the language and Copy code), its
          // closing fence the block's bottom edge; either shows as written while the cursor is on it
          const kids = n.node.getChildren('CodeMark'), info = n.node.getChild('CodeInfo');
          const head = name === 'FencedCode' && !lines.includes(a), shut = kids.length > 1 && b > a && doc.lineAt(kids[kids.length - 1].from).number === b;
          for (let l = a; l <= b; l++) {
            const x = l === a && head ? (info ? ' md-fhead' : ' md-fhead bare') : l === b && shut && !lines.includes(b) ? ' md-fend' : '';
            out.push(line(c + (l === a ? ' md-first' : '') + (l === b ? ' md-last' : '') + x).range(doc.line(l).from));
          }
          if (head) {
            const ln = doc.line(a), body = a + 1 <= (shut ? b - 1 : b) ? st.sliceDoc(doc.line(a + 1).from, doc.line(shut ? b - 1 : b).to) : '';
            out.push(Decoration.replace({ widget: new FenceHead(info ? fenceLabel(st.sliceDoc(info.from, info.to)) : '', body) }).range(ln.from, ln.to));
          }
          if (shut && !lines.includes(b)) { const ln = doc.line(b); if (ln.from < ln.to) out.push(hide.range(ln.from, ln.to)); }
          selIn(a, b);
          return false;
        }
      },
    });
    // a blank line between blocks is a paragraph's gap, not a whole line of space (not inside code, where it is text)
    for (let pos = from; pos <= to;) {
      const ln = doc.lineAt(pos);
      if (!ln.text.trim()) {
        let inCode = false;
        for (let x: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(st).resolveInner(ln.from, 1); x; x = x.parent) if (x.name === 'FencedCode' || x.name === 'CodeBlock') { inCode = true; break; }
        if (!inCode) out.push(line('md-blank').range(ln.from));
      }
      pos = ln.to + 1;
    }
  }
  return Decoration.set(out, true);
}

const live = (base?: ImgBase) => ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(v: EditorView) { this.decorations = build(v, base); }
  update(u: ViewUpdate) {
    if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = build(u.view, base);
  }
}, { decorations: v => v.decorations });

/** The live Preview: Markdown (with GFM tables, tasks, strikethrough) drawn as it reads. `base` is where its images'
 *  paths are from (the file's folder); without one they stay as written. */
export const livePreview = (base?: ImgBase): Extension => [
  markdownLang(),
  live(base),
  tableField,
  EditorView.editorAttributes.of({ class: 'md-live' }),
  EditorView.lineWrapping,
];

/** The file's links, in order: the text's range and where it goes. */
export function mdLinks(state: EditorState): { from: number; to: number; href: string }[] {
  const out: { from: number; to: number; href: string }[] = [];
  syntaxTree(state).iterate({
    enter: n => {
      if (n.name === 'Autolink') { const u = n.node.getChild('URL'); if (u) out.push({ from: n.from, to: n.to, href: state.sliceDoc(u.from, u.to) }); return false; }
      if (n.name !== 'Link') return;
      const u = n.node.getChild('URL');
      if (u) out.push({ from: n.from, to: n.to, href: state.sliceDoc(u.from, u.to) });
      return false;
    },
  });
  return out;
}

/** The Mermaid diagram the cursor is in: its code. */
export function mdDiagramAt(state: EditorState, pos: number): string | null {
  for (let x: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(pos, 1); x; x = x.parent)
    if (x.name === 'FencedCode') return mermaidOf(state, x)?.code ?? null;
  return null;
}

/** The file's images, in order: their range and source. */
export function mdImages(state: EditorState): { from: number; to: number; src: string }[] {
  const out: { from: number; to: number; src: string }[] = [];
  syntaxTree(state).iterate({
    enter: n => {
      if (n.name !== 'Image') return;
      const u = n.node.getChild('URL');
      if (u) out.push({ from: n.from, to: n.to, src: state.sliceDoc(u.from, u.to) });
      return false;
    },
  });
  return out;
}

/** The file's ATX headings, in order: where each starts and its text as read (marks and link addresses dropped).
 *  Read from the lines, not the syntax tree, so it works before the Markdown parser has run (a link that opened the
 *  file at a heading). */
export function mdHeadings(state: EditorState): { pos: number; text: string }[] {
  const out: { pos: number; text: string }[] = [];
  let fence = '';
  for (let i = 1; i <= state.doc.lines; i++) {
    const l = state.doc.line(i), f = /^\s*(```|~~~)/.exec(l.text);
    if (f) { fence = fence ? (f[1] === fence ? '' : fence) : f[1]; continue; }
    const m = !fence && /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(l.text);
    if (m) out.push({ pos: l.from, text: m[1].replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[`*_]/g, '') });
  }
  return out;
}

// ---------- a composer's light preview ----------
// Inline marks only (inline code, bold, italic, strikethrough, links) and quote lines, drawn as a chat reply draws
// them; headings, lists, fences and tables stay as typed, since prompts are short and those get in the way. A mark's
// syntax shows while the cursor (or a selection) touches that span, not the whole line: a prompt is mostly one line,
// and it would never read rendered. A quote's `>` shows while the cursor is on its line. Hidden marks are still the
// text, so Vim's motions, the register and the text sent are the Markdown as typed.
const INLINE = new Set(['Emphasis', 'StrongEmphasis', 'Strikethrough', 'InlineCode', 'Link']);
const SKIP = /^(FencedCode|CodeBlock|HTMLBlock|Table|ATXHeading\d|SetextHeading\d|CommentBlock|ProcessingInstructionBlock)$/;

function buildInline(view: EditorView, skip: () => RegExp | undefined): DecorationSet {
  const st = view.state, doc = st.doc, out: Range<Decoration>[] = [];
  const sel = view.hasFocus ? st.selection.ranges : [];
  const touched = (from: number, to: number) => sel.some(r => r.from <= to && r.to >= from);
  const lines = view.hasFocus ? cursorLines(st) : [];
  // text that reads as one item (a quoted selection's chip) is left alone, and so is anything that crosses one
  const re = skip(), chips: [number, number][] = [];
  if (re) { const g = new RegExp(re.source, 'g'), t = doc.toString(); for (let m; (m = g.exec(t));) { chips.push([m.index, m.index + m[0].length]); if (!m[0].length) g.lastIndex++; } }
  const inChip = (from: number, to: number) => chips.some(([a, z]) => from < z && to > a);
  const hideOr = (from: number, to: number, show: boolean) => { if (from < to) out.push((show ? cls('md-dim') : hide).range(from, to)); };
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(st).iterate({
      from, to,
      enter: n => {
        if (SKIP.test(n.name)) return false;
        if (n.name === 'Blockquote') {
          if (inChip(n.from, n.to)) return false;
          for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) out.push(line('md-quote').range(doc.line(l).from));
          return;
        }
        if (n.name === 'QuoteMark') {
          const ln = doc.lineAt(n.from);
          hideOr(n.from, Math.min(ln.to, n.to + (st.sliceDoc(n.to, n.to + 1) === ' ' ? 1 : 0)), lines.includes(ln.number));
          return;
        }
        if (!INLINE.has(n.name)) return;
        if (inChip(n.from, n.to)) return false;
        const show = touched(n.from, n.to);
        if (n.name === 'Link') {
          const marks = n.node.getChildren('LinkMark');
          if (marks.length < 2) return false;
          const open = marks[0], close = marks[1];
          if (close.from > open.to) out.push(cls('md-link').range(open.to, close.from));
          hideOr(open.from, open.to, show);
          hideOr(close.from, n.to, show);
          return false;
        }
        out.push(cls(MARK[n.name]).range(n.from, n.to));
        for (const k of ['EmphasisMark', 'StrikethroughMark', 'CodeMark']) for (const m of n.node.getChildren(k)) hideOr(m.from, m.to, show);
        // marks nested inside (a bold word in italics, a link in bold) are their own spans
      },
    });
  }
  return Decoration.set(out, true);
}

/** The composer's light Markdown preview (see above). `chips` is the field's quoted-selection pattern, if any. */
export const inlinePreview = (chips: () => RegExp | undefined = () => undefined): Extension => [
  // no Markdown keymap: enter, shift-enter and backspace stay the field's own
  markdown({ base: markdownLanguage, addKeymap: false }),
  ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(v: EditorView) { this.decorations = buildInline(v, chips); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = buildInline(u.view, chips);
    }
  }, { decorations: v => v.decorations }),
  EditorView.editorAttributes.of({ class: 'md-inline' }),
];
