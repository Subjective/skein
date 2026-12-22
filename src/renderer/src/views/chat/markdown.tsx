// Markdown for replies and your messages: CommonMark with GFM tables, task lists and strikethrough, parsed by
// @lezer/markdown (the editor's parser) and drawn as React. No HTML passes through: tags show as text. A line break
// in a paragraph stays a line break, as you wrote it.
import { parser as base, Strikethrough, Table, TaskList } from '@lezer/markdown';
import { createContext, Fragment, memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../../api';
import { copyCode } from '../../ui/copy';
import { imageSource, imageTarget, imageUrl, type ImgBase } from '../../ui/images';
import { openLightbox } from '../../ui/Lightbox';
import { isMermaid, ownIds, svgUrl, useMermaid } from '../../ui/mermaid';
import { FileIcon } from '../../ui/FileIcon';
import { cx, Icon, IconButton } from '../../ui/primitives';
import { fenceTokens } from '../../ui/editor/lang';
import { fenceLabel, langOfFence, tokenizeAll, type Tok } from '../tools/highlight';
import { chatLink, codePath } from './links';
import { threadOfUrl } from '@shared/skein';
import { ThreadChip } from './ThreadChip';

/** A bare URL in prose, cut where GFM's autolinks end it: trailing punctuation (`.`, `,`, `:`, quotes…) and a
 *  closing `)` or `]` with no opening one in the URL are the sentence's, not the link's. */
export function trimUrl(u: string): string {
  for (;;) {
    const c = u[u.length - 1];
    if (/[.,;:!?'"*_~]/.test(c)) u = u.slice(0, -1);
    else if (c === ')' && u.split('(').length < u.split(')').length) u = u.slice(0, -1);
    else if (c === ']' && u.split('[').length < u.split(']').length) u = u.slice(0, -1);
    else return u;
  }
}

/** A link to a file (a path, a file: URL) rather than to the web: it leads with the file's icon (Codex). */
const toFile = (href: string) => /^(file:|skein:\/\/file\/)/i.test(href) || !/^([a-z][a-z0-9+.-]+:|\/\/|#)/i.test(href.trim());
const clink = (k: number, href: string, label: ReactNode) =>
  // no href: Electron must not navigate. The transcript follows it (ChatView: a click, enter or g x on it)
  <a key={k} className={cx('clink', toFile(href) && 'f')} data-href={href} title={href}>
    {toFile(href) && <FileIcon path={href.replace(/[#?].*$/, '').replace(/:\d+(:\d+)?$/, '')} />}{label}
  </a>;

// a quote chip · a bare URL (GFM's extended autolinks, ended as trimUrl ends them)
const PLAIN = /(⁣[^⁣]*⁣)|((?<![\w/@.-])(?:https?:\/\/|www\.)[^\s<>`]+)/g;

/** Text the parser left as text: quote chips, and bare URLs linked unless `links` is off (inside a link's label, so
 *  a label that is itself a URL does not nest a link). */
function plain(s: string, key: number, links: boolean): ReactNode[] {
  const out: ReactNode[] = [], re = new RegExp(PLAIN);
  let last = 0, m: RegExpExecArray | null, k = key;
  while ((m = re.exec(s))) {
    if (m[2] && !links) continue;
    const t = m[1] ?? trimUrl(m[2]);
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(m[1] ? <span key={k++} className="qtok"><Icon name="chat" />{t.replace(/^⁣(\u2003\u2009)?|⁣$/g, '')}</span> : clink(k++, /^www\./i.test(t) ? `https://${t}` : t, t));
    last = m.index + t.length;
    re.lastIndex = last;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

/** A table cell up to SHORT source characters is a label or a value, kept on one line (`.n`); one longer than PROSE
 *  is prose, which keeps a column wide enough to read (`.w`); one between keeps enough for about two lines (`.m`). */
const SHORT = 24, PROSE = 40;
const fit = (c: { from: number; to: number } | null) => !c ? undefined : c.to - c.from <= SHORT ? 'n' : c.to - c.from > PROSE ? 'w' : 'm';

const parser = base.configure([Table, TaskList, Strikethrough]);
type SyntaxNode = ReturnType<typeof parser.parse>['topNode'];

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', mdash: '—', ndash: '–', hellip: '…', rarr: '→', larr: '←' };
const entity = (e: string) => {
  const n = /^&#(x?)([0-9a-f]+);$/i.exec(e);
  return n ? String.fromCodePoint(parseInt(n[2], n[1] ? 16 : 10) || 0xfffd) : ENT[e.slice(1, -1)] ?? e;
};
const kids = (n: SyntaxNode) => { const out: SyntaxNode[] = []; for (let c = n.firstChild; c; c = c.nextSibling) out.push(c); return out; };

/** Draws one parse of `src`: blocks with the source lines they came from (`data-ml="first-last"`, 0-based,
 *  inclusive), so a linewise yank can copy the Markdown, not the rendering. */
class Draw {
  private starts = [0];
  private k = 0;
  /** Drawing a table's cells: `\|` in code there is a pipe (GFM), escaped so it does not end the cell. */
  private cell = false;
  constructor(private src: string) { for (let i = 0; i < src.length; i++) if (src[i] === '\n') this.starts.push(i + 1); }
  private line(pos: number) { let lo = 0, hi = this.starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.starts[m] <= pos) lo = m; else hi = m - 1; } return lo; }
  private ml(from: number, to: number) { return `${this.line(from)}-${this.line(Math.max(from, to - 1))}`; }

  /** The inline content of `n` from `from` to `to`: its child nodes as marks, the text between them as text. Line
   *  breaks stay breaks; what starts a continuation line (indent, a quote's `>`) is dropped. */
  inline(n: SyntaxNode, from = n.from, to = n.to, links = true): ReactNode[] {
    const out: ReactNode[] = [];
    let at = from, lead = true;
    const text = (a: number, b: number) => {
      if (b <= a) return;
      this.src.slice(a, b).split('\n').forEach((l, j) => {
        if (j > 0) { out.push(<br key={this.k++} />); lead = true; }
        if (lead) l = l.replace(/^[ \t]+/, '');
        if (l) { out.push(...plain(l, (this.k += 100), links)); lead = false; }
      });
    };
    for (const c of kids(n)) {
      if (c.to <= from || c.from >= to) continue;
      text(at, c.from); at = c.to;
      const marks = kids(c), m0 = marks[0], mN = marks[marks.length - 1];
      lead = false;   // what follows a mark keeps its space (a quote's `>` and a list's bullet set it back)
      const inner = (open: string, close = open) => this.inline(c, m0?.name === open ? m0.to : c.from, mN?.name === close && mN !== m0 ? mN.from : c.to, links);
      switch (c.name) {
        case 'QuoteMark': case 'ListMark': case 'TaskMarker': lead = true; break;
        case 'Emphasis': out.push(<i key={this.k++}>{inner('EmphasisMark')}</i>); break;
        case 'StrongEmphasis': out.push(<b key={this.k++}>{inner('EmphasisMark')}</b>); break;
        case 'Strikethrough': out.push(<s key={this.k++}>{inner('StrikethroughMark')}</s>); break;
        case 'InlineCode': {
          let t = this.src.slice(m0?.name === 'CodeMark' ? m0.to : c.from, mN?.name === 'CodeMark' && mN !== m0 ? mN.from : c.to).replace(/\n/g, ' ');
          if (this.cell) t = t.replace(/\\\|/g, '|');
          if (/^ .*[^ ].* $/.test(t)) t = t.slice(1, -1);
          out.push(codePath(t) ? <FileCode key={this.k++} t={t} /> : <code key={this.k++}>{t}</code>);
          break;
        }
        case 'Link': case 'Image': {
          const url = marks.find(x => x.name === 'URL'), close = marks.find(x => x.name === 'LinkMark' && this.src[x.from] === ']');
          if (!url || !close || (!links && c.name === 'Link')) { text(c.from, c.to); break; }   // a reference link ([^1], [x][y]) shows as written
          const href = this.src.slice(url.from, url.to);
          if (c.name === 'Image') { out.push(<MdImage key={this.k++} src={href} alt={this.src.slice(m0.to, close.from)} />); break; }
          { const tid = threadOfUrl(href.trim()); if (tid) { out.push(<ThreadChip key={this.k++} id={tid} label={this.src.slice(m0.to, close.from) || undefined} />); break; } }   // a thread: its live pill
          out.push(clink(this.k++, href, this.inline(c, m0.to, close.from, false)));
          break;
        }
        case 'Autolink': {
          const url = marks.find(x => x.name === 'URL'), u = url ? this.src.slice(url.from, url.to) : '';
          if (links && /^(https?:|mailto:)/i.test(u)) out.push(clink(this.k++, u, u)); else text(c.from, c.to);
          break;
        }
        case 'Escape': out.push(this.src.slice(c.from + 1, c.to)); break;
        case 'Entity': out.push(entity(this.src.slice(c.from, c.to))); break;
        case 'HardBreak': out.push(<br key={this.k++} />); lead = true; break;
        default: text(c.from, c.to);   // HTML, comments: as text
      }
    }
    text(at, to);
    return out;
  }

  blocks(n: SyntaxNode): ReactNode[] { return kids(n).map(c => this.block(c)); }

  block(n: SyntaxNode): ReactNode {
    const k = this.k++, ml = this.ml(n.from, n.to);
    const h = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
    if (h) {
      const H = `h${h[1]}` as 'h1', marks = kids(n).filter(c => c.name === 'HeaderMark');
      const a = n.name.startsWith('ATX') && marks[0]?.from === n.from ? marks[0].to : n.from;
      const z = n.name.startsWith('ATX') && marks.length > 1 ? marks[marks.length - 1].from : n.name.startsWith('Setext') ? marks[0]?.from ?? n.to : n.to;
      return <H key={k} data-ml={ml}>{this.inline(n, a, z)}</H>;
    }
    switch (n.name) {
      case 'Paragraph': return <p key={k} data-ml={ml}>{this.inline(n)}</p>;
      case 'BulletList': case 'OrderedList': {
        const items = kids(n).filter(c => c.name === 'ListItem');
        if (n.name === 'BulletList') return <ul key={k}>{items.map(i => this.item(i))}</ul>;
        const start = parseInt(this.src.slice(items[0]?.firstChild?.from ?? 0, items[0]?.firstChild?.to ?? 0), 10);
        return <ol key={k} start={start > 1 || start === 0 ? start : undefined}>{items.map(i => this.item(i))}</ol>;
      }
      case 'Blockquote': return <blockquote key={k} data-ml={ml}>{this.blocks(n)}</blockquote>;
      case 'HorizontalRule': return <hr key={k} data-ml={ml} />;
      case 'FencedCode': {
        const info = kids(n).find(c => c.name === 'CodeInfo'), body = kids(n).filter(c => c.name === 'CodeText');   // a line each, in a list
        // a fence inside a list or a quote: its lines lose the container's indent (and `>`), as far as the fence's own
        const pre = this.src.slice(this.starts[this.line(n.from)], n.from), cut = new RegExp(`^[ \\t>]{0,${pre.length}}`);
        const code = body.length ? this.src.slice(this.starts[this.line(body[0].from)], body[body.length - 1].to).split('\n').map(l => l.replace(cut, '')).join('\n') : '';
        const lang = info ? this.src.slice(info.from, info.to) : '';
        // a diagram draws once its fence is closed: while a reply streams it, it is code
        if (isMermaid(lang) && kids(n).filter(c => c.name === 'CodeMark').length > 1) return <Diagram key={k} ml={ml} code={code} />;
        return <CodeBlock key={k} ml={ml} lang={lang} code={code} fence />;
      }
      case 'CodeBlock': {   // indented four spaces
        const lines = this.src.slice(this.starts[this.line(n.from)], n.to).split('\n').map(l => l.replace(/^(\t| {1,4})/, ''));
        return <CodeBlock key={k} ml={ml} lang="" code={lines.join('\n').replace(/\n+$/, '')} />;
      }
      case 'Table': return this.table(n, k, ml);
      case 'QuoteMark': case 'ListMark': case 'LinkReference': return null;
      default: return <p key={k} data-ml={ml}>{this.src.slice(n.from, n.to)}</p>;   // HTML blocks, comments: as text
    }
  }

  /** A list item, marked with its own lines: up to a list nested in it, which marks its own. */
  private item(n: SyntaxNode): ReactNode {
    const body = kids(n).filter(c => c.name !== 'ListMark'), own = body.filter(c => !/List$/.test(c.name));
    const end = own.length ? own[own.length - 1].to : n.from + 1;
    const task = body[0]?.name === 'Task' ? body[0] : null, done = task && /\[[xX]\]/.test(this.src.slice(task.firstChild!.from, task.firstChild!.to));
    return (
      <li key={this.k++} data-ml={this.ml(n.from, end)} className={cx(task && 'task', done && 'done') || undefined}>
        {task && <span className="tbox" role="img" aria-label={done ? 'Done' : 'Not done'}>{done && <Icon name="check" />}</span>}
        {body.map((c, j) => {
          if (c.name === 'Task') return <p key={j}>{this.inline(c)}</p>;
          if (c.name === 'Paragraph') return <p key={j}>{this.inline(c)}</p>;
          return this.block(c);
        })}
      </li>
    );
  }

  /** A row's cells by column: the parser makes no cell for an empty one (`|  | A |`), so the cells are counted
   *  between the row's pipes, not listed. Null for an empty column. */
  private cells(r: SyntaxNode): (SyntaxNode | null)[] {
    const out: (SyntaxNode | null)[] = [null], pipes = kids(r).filter(c => c.name === 'TableDelimiter');
    for (const c of kids(r)) if (c.name === 'TableCell') out[out.length - 1] = c; else if (c.name === 'TableDelimiter') out.push(null);
    if (pipes.length && !this.src.slice(r.from, pipes[0].from).trim()) out.shift();   // a leading pipe
    if (pipes.length && !this.src.slice(pipes[pipes.length - 1].to, r.to).trim()) out.pop();   // a trailing pipe
    return out;
  }

  private table(n: SyntaxNode, k: number, ml: string): ReactNode {
    const rows = kids(n).filter(c => c.name === 'TableHeader' || c.name === 'TableRow');
    const sep = kids(n).find(c => c.name === 'TableDelimiter');
    const align = sep ? this.src.slice(sep.from, sep.to).trim().replace(/^\||\|$/g, '').split('|').map(c => {
      c = c.trim(); return c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : undefined;
    }) : [];
    const head = rows[0]?.name === 'TableHeader' ? rows[0] : null;
    const cols = Math.max(align.length, head ? this.cells(head).length : 0, 1);   // GFM: the delimiter row sets the columns
    const tr = (r: SyntaxNode, H: 'th' | 'td') => {
      const cs = this.cells(r);
      this.cell = true;
      const row = <tr key={r.from} data-ml={r === head && sep ? this.ml(r.from, sep.to) : this.ml(r.from, r.to)}>
        {Array.from({ length: cols }, (_, j) => <H key={j} className={H === 'td' ? fit(cs[j]) : undefined} style={align[j] ? { textAlign: align[j] } : undefined}>{cs[j] ? this.inline(cs[j]!) : null}</H>)}
      </tr>;
      this.cell = false;
      return row;
    };
    const body = rows.filter(r => r !== head);
    return (
      <div key={k} className="tbl" data-ml={ml}>
        <table>
          {head && <thead>{tr(head, 'th')}</thead>}
          {body.length > 0 && <tbody>{body.map(r => tr(r, 'td'))}</tbody>}
        </table>
      </div>
    );
  }
}

/** Whether a path on a machine is a file, asked once: the paths a reply names are asked together (one call per
 *  machine), and one that isn't there is asked again after AGAIN (an agent may write it next). */
const known = new Map<string, boolean>(), asked = new Map<string, Promise<boolean>>();
const queue = new Map<string, { path: string; res: (ok: boolean) => void }[]>();
const AGAIN = 30_000;
function isFileAt(machine: string, path: string): Promise<boolean> {
  const key = machine + '\0' + path;
  let p = asked.get(key);
  if (!p) {
    p = new Promise<boolean>(res => {
      if (!queue.size) setTimeout(() => {
        for (const [m, qs] of queue) api.fs.areFiles(m, qs.map(q => q.path)).then(ok => qs.forEach((q, i) => q.res(!!ok[i])), () => qs.forEach(q => q.res(false)));
        queue.clear();
      }, 0);
      queue.set(machine, [...(queue.get(machine) ?? []), { path, res }]);
    }).then(ok => {
      known.set(key, ok);
      if (!ok) setTimeout(() => { asked.delete(key); known.delete(key); }, AGAIN);
      return ok;
    });
    asked.set(key, p);
  }
  return p;
}

/** Inline code that is a whole path (links.codePath): a link to the file (`.flink`, opened as a reply's file links
 *  are) once the thread's machine says the file is there; till then, and when it isn't, code. */
function FileCode({ t }: { t: string }) {
  const base = useContext(ImageBase), to = base ? chatLink(t, base.dir) : null;
  const key = base && to?.kind === 'file' ? base.machine + '\0' + to.dir.replace(/[\\/]+$/, '') + '/' + to.path : '';
  const [ok, setOk] = useState(() => known.get(key) ?? false);
  useEffect(() => {
    if (!key) return;
    let on = true;
    setOk(known.get(key) ?? false);
    const cut = key.indexOf('\0');
    void isFileAt(key.slice(0, cut), key.slice(cut + 1)).then(v => on && setOk(v));
    return () => { on = false; };
  }, [key]);
  return ok ? <code className="flink" data-p={t} title={`Open ${t} · g f`}>{t}</code> : <code>{t}</code>;
}

/** A code block: its language and a copy button over the code (Codex), coloured as diffs and files are. The label is
 *  drawn by CSS, so the reader's cursor and a yank pass over it; `pre` holds the code alone. */
/** Where a reply's image paths are from: its thread's machine and folder (Transcript provides it). */
export const ImageBase = createContext<ImgBase | null>(null);

/** An image in Markdown (ui/images.ts reads a path from the thread's machine): a picture row as your messages'
 *  pictures are (.m-pic), so the reader's cursor lands on it and enter opens it large, as a click does. Its alt text
 *  is the row's text. One that can't be shown is a link to it, as before images were drawn. */
function MdImage({ src, alt }: { src: string; alt: string }) {
  const base = useContext(ImageBase), t = imageTarget(src, base ?? { machine: '', dir: '' });
  const to = t && ('url' in t || base) ? t : null;   // a path needs a thread to be read from
  const [url, setUrl] = useState<string | null | false>(to && 'url' in to ? to.url : to ? null : false);
  useEffect(() => {
    if (!to || 'url' in to || !base) return;
    let ok = true;
    imageUrl(src, base).then(u => ok && setUrl(u), () => ok && setUrl(false));
    return () => { ok = false; };
  }, [src, base?.machine, base?.dir]); // eslint-disable-line react-hooks/exhaustive-deps
  if (url === false) return clink(0, src, alt || src);
  return (
    <span className="m-pic">
      {url && <img className="m-img md-img" src={url} alt={alt} data-zoom onClick={ev => { ev.stopPropagation(); openLightbox(url, imageSource(src, base ?? { machine: '', dir: '' })); }} onError={() => setUrl(false)} />}
      <span className="m-pic-n">{alt || 'Image'}</span>
    </span>
  );
}

/** A code block's coloured lines: by its fence's grammar (ui/editor/lang.ts, as the Markdown preview colours it),
 *  loaded the first time a fence needs it; until then, or for a language with no grammar, by the small highlighter
 *  (views/tools/highlight.ts). Null: plain text. */
function useTokens(lang: string, code: string): Tok[][] | null {
  const f = useMemo(() => (lang ? fenceTokens(lang, code) : null), [lang, code]);
  const [late, setLate] = useState<{ f: typeof f; toks: Tok[][] | null } | null>(null);
  useEffect(() => {
    if (!f || f.now !== undefined) return;
    let ok = true;
    f.later().then(toks => ok && setLate({ f, toks }), () => {});
    return () => { ok = false; };
  }, [f]);
  const lz = f?.now !== undefined ? f.now : late?.f === f ? late.toks : undefined;
  if (lz) return lz;
  const l = lang ? langOfFence(lang) : null;
  return l ? tokenizeAll(code.split('\n'), l) : null;
}

const CodeBlock = memo(function CodeBlock({ ml, lang, code, fence, tool, note }: { ml: string; lang: string; code: string; fence?: boolean; tool?: ReactNode; note?: string }) {
  const name = fenceLabel(lang), toks = useTokens(lang, code);
  return (
    <div className={cx('cblk', !name && 'bare', tool != null && 'mmd src')}>
      <div className="cb-head" data-lang={name || undefined}>{tool}<IconButton small icon="copy" label="Copy code" onClick={() => copyCode(code)} /></div>
      <pre className="out code" data-ml={ml} data-fence={fence ? '' : undefined}>
        {toks ? toks.map((line, i) => <Fragment key={i}>{i > 0 && '\n'}{line.map(([c, t], j) => (c ? <span key={j} className={c}>{t}</span> : t))}</Fragment>) : code}
      </pre>
      {note && <div className="mmd-err">{note}</div>}
    </div>
  );
});

/** A Mermaid diagram (ui/mermaid.ts), in a code block's box: its header has Show code (the source, as a code block,
 *  and back) and Copy code. To the reader the drawing is one row: enter (or a click) opens it large, g p shows its
 *  code, y copies it. One that can't be drawn shows its code and why. */
const Diagram = memo(function Diagram({ ml, code }: { ml: string; code: string }) {
  const [src, setSrc] = useState(false);
  const d = useMermaid(code, !src);
  const svg = useMemo(() => d && 'svg' in d ? ownIds(d) : null, [d]);
  const toggle = <IconButton small icon="code" label={src ? 'Show diagram' : 'Show code'} className="mmd-tg" on={src} onClick={() => setSrc(!src)} />;
  if (src) return <CodeBlock ml={ml} lang="mermaid" code={code} fence tool={toggle} />;
  if (d && 'error' in d) return <CodeBlock ml={ml} lang="mermaid" code={code} fence tool={null} note={`Couldn't draw this diagram: ${d.error}`} />;
  return (
    <div className="cblk mmd" data-ml={ml}>
      <div className="cb-head" data-lang="mermaid">{toggle}<IconButton small icon="copy" label="Copy code" onClick={() => copyCode(code)} /></div>
      <div className={cx('mmd-view', !svg && 'wait')} data-zoom={svg ? '' : undefined} onClick={svg ? ev => { ev.stopPropagation(); openLightbox(svgUrl(svg)); } : undefined}
        dangerouslySetInnerHTML={svg ? { __html: svg } : undefined} />
      <span className="m-pic-n">Mermaid diagram</span>
    </div>
  );
});

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const src = text.replace(/\r\n/g, '\n');
  const d = new Draw(src);
  return <>{d.blocks(parser.parse(src).topNode)}</>;
});

/** The Markdown source behind the part of a rendered message (`el`, rendered by Markdown from `md`) that `range`
 *  covers, in whole source lines: bullets, numbers, emphasis, links and code fences as written. A code block
 *  the range covers only partly gives its fences and the lines covered. Null when the range covers no block. */
export function rawLines(el: Element, md: string, range: Range): string | null {
  const raw = md.replace(/\r\n/g, '\n').split('\n'), keep = new Set<number>();
  for (const b of el.querySelectorAll<HTMLElement>('[data-ml]')) {
    if (!range.intersectsNode(b)) continue;
    const [a, z] = b.dataset.ml!.split('-').map(Number);
    if (b.hasAttribute('data-fence')) {   // the fences, and the body lines the range covers
      const line = (n: Node, o: number) => { const r = document.createRange(); r.selectNodeContents(b); r.setEnd(n, o); return r.toString().split('\n').length - 1; };
      const closed = z > a && /^[\s>]*(```|~~~)/.test(raw[z] ?? ''), last = Math.max(0, z - a - (closed ? 2 : 1));
      const i0 = b.contains(range.startContainer) ? line(range.startContainer, range.startOffset) : 0;
      const i1 = b.contains(range.endContainer) ? line(range.endContainer, range.endOffset) : last;
      keep.add(a); if (closed) keep.add(z);
      for (let j = i0; j <= Math.min(i1, last); j++) keep.add(a + 1 + j);
    } else for (let j = a; j <= z; j++) keep.add(j);
  }
  if (!keep.size) return null;
  const lo = Math.min(...keep), hi = Math.max(...keep), out: string[] = [];
  for (let j = lo; j <= hi; j++) if (keep.has(j) || !raw[j]?.trim()) out.push(raw[j] ?? '');
  return out.join('\n');
}

/** The offset in `md` (the source of `el`, rendered by Markdown) of the rendered point (`node`, `off`): the block
 *  the point is in gives its first source line, and the rendered text before the point is matched char by char
 *  against the source from there, passing over what the source has and the page doesn't (marks, bullets, pipes,
 *  line breaks). */
export function rawAt(el: Element, md: string, node: Node, off: number): number {
  const src = md.replace(/\r\n/g, '\n');
  const blk = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest<HTMLElement>('[data-ml]');
  const host = blk && el.contains(blk) ? blk : el;
  const [a, z] = (host as HTMLElement).dataset?.ml ? (host as HTMLElement).dataset.ml!.split('-').map(Number) : [0, Infinity];
  const starts = [0]; for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  let j = starts[Math.min(a, starts.length - 1)];
  const end = z + 1 < starts.length ? starts[z + 1] - 1 : src.length;
  const r = document.createRange(); r.selectNodeContents(host);
  if (host.contains(node)) r.setEnd(node, off);
  if (host.hasAttribute('data-fence')) j = Math.min(end, src.indexOf('\n', j) + 1 || end);   // past the opening fence
  for (const ch of r.toString()) {
    let k = j; while (k < end && src[k] !== ch) k++;
    if (k < end) j = k + 1;
  }
  // rest on the character the page shows at the point, past marks just before it
  const rest = document.createRange(); rest.selectNodeContents(host);
  if (host.contains(node)) rest.setStart(node, off);
  const next = rest.toString()[0];
  if (next) { let k = j; while (k < end && src[k] !== next) k++; if (k < end) j = k; }
  return Math.min(j, src.length);
}
