// A thread's events as a conversation: your messages as bubbles, each reply as one block of prose,
// tool rows, diffs, plans and requests. Rows the reader treats as one line carry the classes in reader.ts ROWS.
import { openLightbox } from '../../ui/Lightbox';
import { Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { BgTask, Density, Harness, StepKind, ThreadEvent, ThreadMeta } from '@shared/types';
import { dur, workedMs, workedSpan } from '@shared/duration';
import { api } from '../../api';
import { machine, S, Shown, toast } from '../../state/store';
import type { IconName } from '../../ui/icons';
import { Button, cx, Icon, IconButton, Spinner } from '../../ui/primitives';
import { harnessName, subName } from '../../shell/meta';
import { ImageBase, Markdown } from './markdown';
import { MOTION, reduced } from '../../ui/motion';
import { INSTALL } from './options';
import { Nums } from '../tools/code';
import { openTurnChanges } from '../tools/open';
import { answer, pending, plain } from './state';
import { exactTime, replyAgo, useNow } from './when';
import { ThreadChip } from './ThreadChip';
import { splitFrom, skeinTool, type FromPart } from '@shared/skein';

type Ev<T extends ThreadEvent['t']> = Extract<ThreadEvent, { t: T }>;

export interface TranscriptCtx {
  thread: ThreadMeta;
  /** a prefix for data-src keys: 'ev:<thread>' or 'sub:<id>' */
  src: string;
  /** main transcript of a thread (not a subagent's) */
  main: boolean;
  editing?: string;
  editBox?: ReactNode;
  /** Open your message for editing; x and y are where it was clicked (the caret goes there). */
  onEdit?(eventId: string, x?: number, y?: number): void;
  onSide?(eventId: string): void;
  onFork?(eventId: string): void;
  onOpenSub?(subId: string): void;
  onOpenSide?(threadId: string): void;
  onFix?(e: Ev<'error'>): void;
  /** How much of the agent's steps a turn shows (Settings, or zr / zm in this view). */
  density: Density;
}

// A step's verb and icon: by its tool's name where the name says more than its kind, else by its kind.
const VERB: Record<string, [string, IconName]> = {
  Write: ['Wrote', 'file'], Glob: ['Listed', 'search'], WebSearch: ['Searched the web', 'globe'], 'Web search': ['Searched the web', 'globe'],
  'Open page': ['Opened', 'globe'], 'View image': ['Viewed', 'image'], Task: ['Started', 'agent'], TodoWrite: ['Planned', 'check'], AskUserQuestion: ['Asked', 'ask'],
};
const KIND: Record<StepKind, [string, IconName]> = {
  read: ['Read', 'file'], search: ['Searched', 'search'], list: ['Listed', 'folder'], command: ['Ran', 'terminal'], web: ['Fetched', 'globe'], mcp: ['', 'plug'], other: ['', 'wrench'],
};
/** Events from before steps had kinds (and the browser samples) name the tool only. */
const kindOf = (e: Ev<'tool'>): StepKind => e.kind ?? ({ Read: 'read', Grep: 'search', Glob: 'search', Bash: 'command', Shell: 'command', WebFetch: 'web', WebSearch: 'web' } as Record<string, StepKind>)[e.name] ?? (/^[^:]+: /.test(e.name) ? 'mcp' : 'other');
export const ago = (t: number) => { const m = (Date.now() - t) / 60000; return m < 1 ? 'now' : m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };

/** Unified diff text to numbered lines. */
const Diff = memo(function Diff({ text }: { text: string }) {
  const rows: { k: string; n: number | ''; c: string }[] = [];
  let a = 1, b = 1;   // a hunk header resets these; a bare body (a new file's lines) counts from 1
  for (const l of text.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (h) { a = +h[1]; b = +h[2]; continue; }
    if (/^(diff |index |--- |\+\+\+ )/.test(l)) continue;
    const k = l[0] === '+' ? '+' : l[0] === '-' ? '-' : ' ';
    rows.push({ k, n: k === '-' ? a : b, c: l.slice(1) });
    if (k !== '+') a++; if (k !== '-') b++;
  }
  return <div className="diff">{rows.map((r, i) => <div key={i} className={cx('dl', r.k === '+' && 'add', r.k === '-' && 'del')}><span className="n">{r.n}</span><span className="c">{r.c}</span></div>)}</div>;
});

/** Which folds are open: each has a default (from the density, and whether its work is still going) that the
 *  person can override by opening or closing it. A changed density starts over from its defaults. */
interface Folds { open(key: string, def: boolean): boolean; toggled(key: string, def: boolean, open: boolean): void }
function useFolds(density: Density): Folds {
  const [ov, setOv] = useState<Record<string, boolean>>({});
  useEffect(() => setOv({}), [density]);
  return useMemo(() => ({
    open: (k, d) => ov[k] ?? d,
    // React's own changes to `open` fire toggle too: those match the default, and leave nothing to remember
    toggled: (k, d, o) => setOv(m => { if ((m[k] ?? d) === o) return m; const n = { ...m }; if (o === d) delete n[k]; else n[k] = o; return n; }),
  }), [ov]);
}

/** A fold: a row whose summary opens what is under it. */
function Fold({ f, k, def, className, src, head, children }: { f: Folds; k: string; def: boolean; className?: string; src?: string; head: ReactNode; children: ReactNode }) {
  return (
    <details className={cx('tool', className)} data-src={src} open={f.open(k, def)} onToggle={e => f.toggled(k, def, e.currentTarget.open)}>
      <summary>{head}<Icon name="chev" className="ch" /></summary>{children}
    </details>
  );
}

function Row({ icon, verb, arg, meta, body, box, open = false, src, status, f, k }: { icon: IconName; verb: string; arg?: ReactNode; meta?: ReactNode; body?: ReactNode; box?: boolean; open?: boolean; src: string; status: 'running' | 'done' | 'failed'; f: Folds; k: string }) {
  const head = <>{status === 'running' ? <Spinner /> : <Icon name={icon} />}<span className="v">{verb}</span>{arg}{meta != null && <span className={cx('meta', status === 'failed' && 'c-del')}>{meta}</span>}</>;
  if (!body) return <div className="tool" data-src={src}><div className="sum">{head}</div></div>;
  return <Fold f={f} k={k} def={open} className={box ? 'cx' : undefined} src={src} head={head}>{body}</Fold>;
}

function Approval({ e, thread, count }: { e: Ev<'approval'>; thread: ThreadMeta; count: number }) {
  const r = e.request, plan = r.kind === 'plan';
  const opts = [...r.options].reverse();   // the main answer last, on the right
  return (
    <div className={cx('appr', plan && 'plan')} data-src={`appr:${e.id}`} role="group" aria-label={r.title}>
      <div className="ah"><Icon name={plan ? 'file' : 'shield'} /><span>{r.title}</span>{r.from && <span className="dim">{r.from}</span>}
        {count > 1 && <><span className="sp" /><span className="count" title="Requests waiting: y and n answer the oldest first">1 of {count}</span></>}</div>
      {plan ? <div className="prose plan-body"><Markdown text={r.body} /></div> : <pre className="out">{r.body}</pre>}
      {r.detail && <div className="dim why">{r.detail}</div>}
      <div className="af">{opts.map((o, i) => (
        <Button key={o.id} small variant={o.primary ? 'primary' : i === 0 ? 'ghost' : 'default'} onClick={() => answer(thread.id, r.requestId, o.id)}>{o.label}</Button>
      ))}</div>
    </div>
  );
}

const ERR: Record<Ev<'error'>['kind'], { act?: string; icon: string }> = {
  crash: { act: 'Restart', icon: 'alert' }, rate: { act: 'Retry now', icon: 'alert' }, auth: { act: 'Sign in', icon: 'alert' },
  missing: { act: 'Copy install command', icon: 'alert' }, other: { icon: 'alert' },
};
export function errorText(e: Ev<'error'>, h: Harness, m?: string) {
  if (e.text) return e.text;
  const n = harnessName(h);
  return { crash: `${n} stopped unexpectedly`, rate: 'Rate limit reached', auth: `Signed out of ${n}${m ? ' on ' + m : ''}`, missing: `${n} isn't installed${m ? ' on ' + m : ''}`, other: 'Something went wrong' }[e.kind];
}
export function fixError(th: ThreadMeta, e: Ev<'error'>, signIn: () => void) {
  if (e.kind === 'crash' || e.kind === 'rate') void api.chat.send(th.id, { text: '', retry: true });
  else if (e.kind === 'auth') signIn();
  else if (e.kind === 'missing') { void navigator.clipboard?.writeText(INSTALL[th.harness]).then(() => toast(`Copied ${INSTALL[th.harness]}`, { icon: 'copy' })).catch(() => toast(INSTALL[th.harness])); }
}

/** The status line of a running turn with no steps yet, without a time ("Thinking for 0s" read oddly): once it has
 *  steps, its header ("Working for 12s") takes over. */
function Live() {
  return <div className="live" role="status"><span className="shine">Thinking</span></div>;
}

type Step = Ev<'thinking'> | Ev<'tool'> | Ev<'edit'>;
/** A step's state. A background command whose process is gone (the harness stopped, the app restarted) without a
 *  word of how it ended isn't running any more. */
const stepStatus = (e: Step, th: ThreadMeta): 'running' | 'done' | 'failed' =>
  e.t === 'thinking' ? 'done' : e.t === 'tool' && e.bg && e.status === 'running' && th.tasks?.find(x => x.id === e.bg)?.status !== 'running' ? 'done' : e.status;
const isStep = (e: ThreadEvent): e is Step => e.t === 'thinking' || e.t === 'tool' || e.t === 'edit';
/** Part of the turn's work, folded under "Worked for": a step, or a subagent (a group of its own, see Agents). */
const isWork = (e: ThreadEvent): e is Step | Ev<'sub'> => isStep(e) || e.t === 'sub';

/** Subagents started together, where they were started: a group like a run of steps ("Ran 2 subagents"), open, with a
 *  row each (its type, task and time) that opens its transcript in a popup. */
function Agents({ subs, c, f }: { subs: Ev<'sub'>[]; c: TranscriptCtx; f: Folds }) {
  // "Ran 3 subagents"; while some run, how many: "Running 3 subagents", "Running 1 of 3 subagents"
  const running = subs.filter(g => g.status === 'running').length, n = plural(subs.length, 'subagent').replace(/^1 /, 'a ');
  const label = !running ? `Ran ${n}` : running === subs.length ? `Running ${n}` : `Running ${running} of ${n}`;
  return (
    <Fold f={f} k={'agents:' + subs[0].id} def className="agents" src={`${c.src}:${subs[0].id}:agents`}
      head={<>{running ? <Spinner /> : <Icon name="agent" />}<span className="v">{label}</span></>}>
      <div className="ag-list">{subs.map(g => (
        <button key={g.id} type="button" className="ag" title="Open its transcript" onClick={() => c.onOpenSub?.(g.id)}>
          {g.status === 'running' ? <Spinner /> : <Icon name="agent" />}<b>{subName(g.name)}</b><span className="at">{g.task}</span>
          {g.status === 'failed' ? <span className="dim c-del">{['Failed', g.dur].filter(Boolean).join(' · ')}</span> : g.dur && <span className="dim">{g.dur}</span>}
        </button>
      ))}</div>
    </Fold>
  );
}

/** The thread a Skein MCP start_thread step started: the id its answer gives. */
const startedId = (e: ThreadEvent) => (e.t === 'tool' && skeinTool(e.name) === 'start_thread' && e.status === 'done' ? /skein:\/\/thread\/([\w-]+)/.exec(e.out ?? '')?.[1] : undefined);

/** One step: a thought, a tool call or an edit. An edit's diff starts open only in Detailed; a failed one opens to
 *  why, over the change it tried. */
function StepRow({ e, c, f }: { e: Step; c: TranscriptCtx; f: Folds }) {
  const src = `${c.src}:${e.id}`, k = e.id;
  // trimmed: Claude's thinking ends in blank lines, which pre-wrap would show as an empty line under the text
  if (e.t === 'thinking') return <Row src={src} f={f} k={k} icon="brain" verb="Thought" status="done" body={<div className="prose think-b">{e.text.trim()}</div>} />;
  if (e.t === 'edit') {
    const why = e.status === 'failed' ? e.out : undefined;
    return <Row src={src} f={f} k={k} icon="diff" verb="Edited" status={e.status} open={!!e.diff && c.density === 'detailed'} box={!!why}
      arg={<code className="flink" data-p={e.path} title={`Open ${e.path} · g f`}>{e.path}</code>} meta={e.status === 'failed' ? 'Failed' : <><span className="c-add">+{e.add}</span> <span className="c-del">−{e.del}</span></>}
      body={why || e.diff ? <>{why && <ToolBox e={{ out: why }} failed />}{e.diff && <Diff text={e.diff} />}</> : undefined} />;
  }
  // the Skein MCP's thread tools read as what they did, with the thread's chip; their box is the standard one
  const sk = e.t === 'tool' ? skeinTool(e.name) : null;
  if (e.t === 'tool' && (sk === 'start_thread' || sk === 'message_thread')) {
    const id = sk === 'start_thread' ? startedId(e) : e.params?.find(p => p[0] === 'thread')?.[1];
    const title = sk === 'start_thread' ? e.params?.find(p => p[0] === 'title')?.[1] : undefined;
    const failed = e.status === 'failed';
    return <Row src={src} f={f} k={k} icon={sk === 'start_thread' ? 'compose' : 'chat'} verb={sk === 'start_thread' ? (e.status === 'running' ? 'Starting thread' : 'Started thread') : 'Messaged'} status={e.status}
      arg={id ? <ThreadChip id={id} plain /> : title ? <code>{title}</code> : undefined} box
      body={<ToolBox e={{ ...e, params: e.params?.map(([n, v]) => [n, n === 'thread' ? S.threads.find(x => x.id === v)?.title ?? v : v]) }} failed={failed} />} />;
  }
  const kind = kindOf(e), [verb, icon] = VERB[e.name] || [KIND[kind][0] || e.name, KIND[kind][1]];
  // a command, in the foreground or the background
  if (kind === 'command' && e.arg && e.name !== 'BashOutput' && e.name !== 'KillShell') return <Command e={e} c={c} f={f} src={src} />;
  const file = kind === 'read' && !!e.arg;   // a read names a file: its path opens it
  // started in the background: running for as long as it does (Background processes over the composer lists it)
  const st = stepStatus(e, c.thread);
  if (e.bg && e.desc) return <Row src={src} f={f} k={k} icon={icon} verb={e.desc} status={st} meta={e.meta} />;
  return <Row src={src} f={f} k={k} icon={icon} verb={verb} status={st} arg={file ? <code className="flink" data-p={e.arg} title={`Open ${e.arg} · g f`}>{e.arg}</code> : e.arg ? <code>{e.arg}</code> : undefined}
    meta={e.meta} box body={e.out != null && e.out !== '' ? <ToolBox e={e} failed={st === 'failed'} /> : undefined} />;
}

/** A tool's box, as a command's: what it was given (a line per argument) on top, then what it gave back, and bottom
 *  right how long it took and how it ended. */
function ToolBox({ e, failed }: { e: Pick<Ev<'tool'>, 'params' | 'out' | 'ms'>; failed: boolean }) {
  const args = e.params?.length ? e.params : null, out = e.out ?? '';
  const ended = failed ? ['Failed', e.ms != null ? took(e.ms) : ''].filter(Boolean).join(' · ') : null;
  return (
    <div className="cx-box" data-out={out}>
      {args && <div className="cx-cmd">
        <code className="cx-args">{args.map(([n, v], i) => <span key={i}><span className="cx-k">{n}</span> {v}{i < args.length - 1 ? '\n' : ''}</span>)}</code>
        <IconButton small icon="copy" label="Copy input" keys="y" onClick={() => copyOf(args.map(([n, v]) => `${n}: ${v}`).join('\n'), 'input')} />
      </div>}
      <div className="cx-ob"><CmdOut text={out} live={false} /><IconButton small icon="copy" label="Copy output" keys="Y" onClick={() => copyOf(out, 'output')} /></div>
      <div className={cx('cx-end', failed && 'c-del')}>{ended ? <span>{ended}</span> : <>{e.ms != null && <span>{took(e.ms)}</span>}<Icon name="check" /></>}</div>
    </div>
  );
}

/** A shell command in colour: each command's program, variables, strings, flags, and the operators between commands.
 *  A heredoc's body is another language (python - <<'EOF' …), so it stays plain up to its closing word. */
export const Sh = memo(function Sh({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let i = 0, rest = text;
  while (rest) {
    const doc = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n/.exec(rest);
    const line = doc ? rest.slice(0, doc.index + doc[0].length) : rest;
    out.push(...shLine(line, () => i++));
    if (!doc) break;
    rest = rest.slice(line.length);
    const close = new RegExp(`^\\s*${doc[2]}\\s*$`, 'm').exec(rest), body = close ? rest.slice(0, close.index) : rest;
    out.push(body);
    if (!close) break;
    out.push(<span key={i++} className="sh-op">{close[0]}</span>);
    rest = rest.slice(close.index + close[0].length);
  }
  return <>{out}</>;
});
/** $NAME and ${NAME}, in a word or a double-quoted string. */
const shVars = (t: string, key: () => number): ReactNode[] =>
  t.split(/(\$\{?\w+\}?)/).map(x => (/^\$\{?\w/.test(x) ? <span key={key()} className="sh-var">{x}</span> : x)).filter(x => x !== '');
function shLine(text: string, key: () => number): ReactNode[] {
  const out: ReactNode[] = [];
  let head = true, open = false;   // open: an assignment waiting for its quoted value (A="x y" cmd)
  for (const [t] of text.matchAll(/"(?:[^"\\]|\\.)*"?|'[^']*'?|&&|\|\||[|;&]|\d?>>?(?:&\d)?|<+|\s+|[^\s|;&<>"']+/g)) {
    if (/^\s+$/.test(t)) { out.push(t); continue; }
    const op: boolean = /^(&&|\|\||[|;&]|\d?>>?(&\d)?|<+)$/.test(t), env: boolean = head && /^\w+=/.test(t);
    if (/^"/.test(t)) out.push(<span key={key()} className="sx-s">{shVars(t, key)}</span>);
    else if (/^'/.test(t)) out.push(<span key={key()} className="sx-s">{t}</span>);
    else if (env) { const n = t.indexOf('='); out.push(<span key={key()} className="sh-env">{t.slice(0, n)}</span>, <span key={key()} className="sh-op">=</span>, ...shVars(t.slice(n + 1), key)); }
    else if (op) out.push(<span key={key()} className="sh-op">{t}</span>);
    else if (head) out.push(<span key={key()} className="sh-cmd">{t}</span>);
    else if (/^--?[\w-]/.test(t)) out.push(<span key={key()} className="sh-fl">{t}</span>);
    else out.push(...shVars(t, key));
    head = op || env || (open && /^["']/.test(t)); open = env && /=$/.test(t);
  }
  return out;
}

/** How long a command took: tenths under ten seconds (Codex's 1.9s), then as everywhere else. */
const took = (ms: number) => (ms < 9950 ? `${(ms / 1000).toFixed(1)}s` : dur(ms));
/** When a running command was first seen, for one whose harness gives no start (Codex): its clock starts here. */
const SEEN = new Map<string, number>();
function Ticking({ since }: { since: number }) {
  const [, tick] = useState(0), shown = useContext(Shown);
  useEffect(() => { if (!shown) return; const t = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(t); }, [shown]);
  return <>{dur(Date.now() - since)}</>;
}

/** What a background process has printed, read while its row is open (again each second while it runs). */
function useTaskOut(thread: string, task: BgTask | undefined, open: boolean): string | undefined {
  const [text, setText] = useState<string>();
  const id = task?.id, running = task?.status === 'running';
  useEffect(() => {
    if (!open || !id) return;
    let live = true;
    const read = () => void api.chat.taskOutput(thread, id).then(o => { if (live) setText(o.text); }, () => {});
    read();
    const t = running ? setInterval(read, 1000) : undefined;
    return () => { live = false; clearInterval(t); };
  }, [thread, id, open, running]);
  return id ? text : undefined;
}

/** What a command printed: its end stays in view while it runs, unless you scrolled up to read. */
function CmdOut({ text, live }: { text: string; live: boolean }) {
  const r = useRef<HTMLPreElement>(null), end = useRef(true);
  useLayoutEffect(() => { const b = r.current; if (live && b && end.current) b.scrollTop = b.scrollHeight; }, [text, live]);
  return <pre ref={r} className="cx-out" onScroll={ev => { const b = ev.currentTarget; end.current = b.scrollHeight - b.scrollTop - b.clientHeight < 8; }}>{text}</pre>;
}

const copyOf = (text: string, what: string) => void navigator.clipboard?.writeText(text).then(() => toast(`Copied ${what}`, { icon: 'copy' }), () => {});
/** Measure an element once it has been laid out, and again each time its size changes. Not on mount: reading a size
 *  then would lay out the whole transcript at once, replies scrolled out of view included (content-visibility skips
 *  them until they near the screen). A ResizeObserver runs before paint, so the measured state still lands in the
 *  first frame the element shows in. */
function observeSize(el: Element, measure: () => void) {
  // one observer for all of them, so the replies that come into view together redraw once
  sizes ??= new ResizeObserver(measureSizes);
  sized.set(el, measure); sizes.observe(el);
  return () => { sized.delete(el); sizes?.unobserve(el); };
}
const sized = new Map<Element, () => void>();
let sizes: ResizeObserver | undefined;
// The shared observer outlives every tab. Its callback must not share the first cleanup's closure over el.
function measureSizes(es: ResizeObserverEntry[]) {
  flushSync(() => { for (const e of es) sized.get(e.target)?.(); });
}
/** A long command shows its first lines, fading, with Show more on the fade; the choice is kept per command. */
const CMD_LINES = 6, CMD_ALL = new Set<string>();

/** A shell command. Its row reads as the harness's summary of it ("Run the config loader tests"), or as Ran and the
 *  command when there is none (Codex). Open (also while it runs), the box has the whole command on top, then what it
 *  printed, and bottom right how it ended: the time it has run, a grey tick and its time, or its exit code. Copy
 *  buttons for the command and the output show on hover and on the reader's cursor (y / Y). */
function Command({ e, c, f, src }: { e: Ev<'tool'>; c: TranscriptCtx; f: Folds; src: string }) {
  // in the background: its process says how it is doing, and what it printed comes from there while the row is open
  const task = e.bg ? c.thread.tasks?.find(x => x.id === e.bg) : undefined;
  const st = !task ? stepStatus(e, c.thread) : task.status === 'running' ? 'running' : task.status === 'done' ? 'done' : 'failed', live = st === 'running';
  const out = useTaskOut(c.thread.id, task, f.open(e.id, false)) ?? (e.bg ? undefined : e.out);
  const ms = e.ms ?? (task?.ended != null ? task.ended - task.started : undefined);
  if (live && e.at == null && !SEEN.has(e.id)) SEEN.set(e.id, Date.now());
  const cmd = useRef<HTMLElement>(null), [long, setLong] = useState(false), [all, setAll] = useState(() => CMD_ALL.has(src));
  useLayoutEffect(() => {
    const el = cmd.current; if (!el) return;
    return observeSize(el, () => { const lh = parseFloat(getComputedStyle(el).lineHeight) || 19; setLong(el.scrollHeight > lh * (CMD_LINES + 1.5)); });
  }, [e.arg]);
  const showAll = (on: boolean) => { if (on) CMD_ALL.add(src); else CMD_ALL.delete(src); setAll(on); };
  const failed = st === 'failed', exit = e.exit ?? task?.exit ?? (failed ? Number(/exit (\d+)/.exec(e.meta ?? '')?.[1] ?? NaN) : NaN);
  const ended = failed ? [Number.isFinite(exit) ? `Exit ${exit}` : e.meta?.includes('stopped') || task?.status === 'stopped' ? 'Stopped' : 'Failed', ms != null ? took(ms) : ''].filter(Boolean).join(' · ') : null;
  const since = e.at ?? task?.started ?? SEEN.get(e.id);
  const head = <>
    {live ? <Spinner /> : <Icon name="terminal" />}
    {e.desc ? <span className="v cx-sum">{e.desc}</span> : <><span className="v">Ran</span><code>{e.arg}</code></>}
    {failed && <span className="meta c-del cx-shut">{Number.isFinite(exit) ? `Exit ${exit}` : task?.status === 'stopped' ? 'Stopped' : 'Failed'}</span>}
  </>;
  return (
    <Fold f={f} k={e.id} def={false} className="cx" src={src} head={head}>
      <div className="cx-box" data-cmd={e.arg} data-out={out ?? ''}>
        <div className={cx('cx-cmd', long && !all && 'shut')}>
          {/* cut short, its faded lines open it too (unless you are selecting them) */}
          <code ref={cmd} onClick={() => { if (long && !all && !getSelection()?.toString()) showAll(true); }}><span className="cx-ps" aria-hidden>$ </span><Sh text={e.arg} /></code>
          <IconButton small icon="copy" label="Copy command" keys="y" onClick={() => copyOf(e.arg, 'command')} />
          {/* as a long message's: on the fade while shut, under the command once open */}
          {long && <button type="button" className="m-more cx-more" aria-expanded={all} title={all ? 'Show less of the command' : 'Show the whole command'}
            onClick={() => showAll(!all)}><span>{all ? 'Show less' : 'Show more'}</span><Icon name="down" /></button>}
        </div>
        {out && <div className="cx-ob"><CmdOut text={out} live={live} /><IconButton small icon="copy" label="Copy output" keys="Y" onClick={() => copyOf(out, 'output')} /></div>}
        <div className={cx('cx-end', failed && 'c-del')}>
          {/* running, a small spinner holds the tick's place: when it ends the tick takes it, and the time stays put */}
          {live ? <>{since != null && <Ticking since={since} />}<Spinner /></>
            : failed ? <span>{ended}</span>
              : <>{ms != null && <span>{took(ms)}</span>}<Icon name="check" /></>}
        </div>
      </div>
    </Fold>
  );
}

/** What a run of steps did, weightiest first ("Edited 2 files, read 3 files, ran a command"), and the icon of the first. */
function summary(run: Step[]): { text: string; icon: IconName } {
  const n = { edit: new Set<string>(), start: 0, msg: 0, read: 0, search: 0, list: 0, command: 0, web: 0, ask: 0, tool: 0, think: 0 };
  for (const e of run) {
    if (e.t === 'edit') n.edit.add(e.path);
    else if (e.t === 'thinking') n.think++;
    else if (skeinTool(e.name) === 'start_thread') n.start++;   // the Skein MCP's thread tools count as what they did
    else if (skeinTool(e.name) === 'message_thread') n.msg++;
    else if (e.name === 'AskUserQuestion') n.ask += parseInt(e.meta ?? '', 10) || 1;   // its row's meta: "3 questions"
    else { const k = kindOf(e); if (k === 'mcp' || k === 'other') n.tool++; else n[k]++; }
  }
  const files = (x: number) => `${x} file${x > 1 ? 's' : ''}`, times = (x: number) => (x === 1 ? 'once' : x === 2 ? 'twice' : `${x} times`);
  const parts: [number, string, IconName][] = [
    [n.edit.size, `edited ${files(n.edit.size)}`, 'diff'],
    [n.start, `started ${n.start === 1 ? 'a thread' : n.start + ' threads'}`, 'compose'], [n.msg, `messaged ${n.msg === 1 ? 'a thread' : n.msg + ' threads'}`, 'chat'], [n.read, `read ${files(n.read)}`, 'file'], [n.search, `searched ${times(n.search)}`, 'search'],
    [n.list, `listed ${n.list} folder${n.list > 1 ? 's' : ''}`, 'folder'], [n.command, `ran ${n.command === 1 ? 'a command' : n.command + ' commands'}`, 'terminal'],
    [n.web, `fetched ${n.web === 1 ? 'a page' : n.web + ' pages'}`, 'globe'], [n.ask, `asked ${n.ask === 1 ? 'a question' : n.ask + ' questions'}`, 'ask'], [n.tool, `used ${n.tool === 1 ? 'a tool' : n.tool + ' tools'}`, 'wrench'], [n.think, 'thought', 'brain'],
  ];
  const on = parts.filter(p => p[0] > 0), t = on.map(p => p[1]).join(', ');
  return { text: t[0].toUpperCase() + t.slice(1), icon: on[0][2] };
}

/** Steps between two of the agent's notes: one row each when it is a single step, else one row that opens to them. */
function Run({ run, c, f, open }: { run: Step[]; c: TranscriptCtx; f: Folds; open: boolean }) {
  if (run.length === 1) return <StepRow e={run[0]} c={c} f={f} />;
  const sm = summary(run), live = run.some(e => stepStatus(e, c.thread) === 'running');
  return (
    <Fold f={f} k={'run:' + run[0].id} def={open} className="run" src={`${c.src}:${run[0].id}:run`} head={<>{live ? <Spinner /> : <Icon name={sm.icon} />}<span className="v">{sm.text}</span></>}>
      <div className="fold-b">{run.map(e => <StepRow key={e.id} e={e} c={c} f={f} />)}</div>
    </Fold>
  );
}

/** The files a turn edited, under its answer (as Codex): a card with the totals and View changes, then a row per file
 *  with its counts. Past FEW files the rest wait behind Show N more files; the choice is kept per turn, as Show more is. */
const FEW = 3;
const SHOWN = new Set<string>();
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** A path as the thread shows it: relative to the thread's folder when inside it. */
const relTo = (p: string, dir: string) => {
  const d = dir.replace(/[\\/]+$/, '');
  return d && p.length > d.length + 1 && p.startsWith(d) && /[\\/]/.test(p[d.length]) ? p.slice(d.length + 1) : p;
};

function Edited({ edits, c, since, until }: { edits: Ev<'edit'>[]; c: TranscriptCtx; since?: number; until?: number }) {
  const key = edits[0].id;
  const [all, setAll] = useState(() => SHOWN.has(key));
  const by = new Map<string, { add: number; del: number }>();
  for (const e of edits) { const x = by.get(e.path) || { add: 0, del: 0 }; x.add += e.add; x.del += e.del; by.set(e.path, x); }
  const files = [...by], add = files.reduce((a, [, x]) => a + x.add, 0), del = files.reduce((a, [, x]) => a + x.del, 0);
  const more = files.length - FEW, shown = more > 0 && !all ? files.slice(0, FEW) : files;
  const toggle = () => { const v = !all; if (v) SHOWN.add(key); else SHOWN.delete(key); setAll(v); };
  return (
    <div className="edited" data-src={`${c.src}:${key}:edited`}>
      <div className="ec-head">
        <Icon name="diff" />
        <span className="v">Edited {plural(files.length, 'file')}</span>
        <Nums add={add} del={del} small />
        {since != null && c.main && <Button small className="ec-view" title="Open this turn in Changes" onClick={() => openTurnChanges({ thread: c.thread.id, since, until })}>View changes</Button>}
      </div>
      {shown.map(([p, x]) => {
        const r = relTo(p, c.thread.dir), cut = Math.max(r.lastIndexOf('/'), r.lastIndexOf('\\')) + 1;
        return (
          <div key={p} className="ec-file">
            <code className="flink" data-p={p} title={`Open ${r} · enter`}>{cut > 0 && <span className="ec-dir">{r.slice(0, cut)}</span>}{r.slice(cut)}</code>
            <Nums add={x.add} del={x.del} small />
          </div>
        );
      })}
      {more > 0 && <button type="button" className="ec-more" aria-expanded={all} onClick={toggle}>{all ? 'Collapse files' : `Show ${plural(more, 'more file')}`}<Icon name="down" /></button>}
    </div>
  );
}

/** A long message shows its first lines, fading out, with Show more (as Codex): CLIP px of it, once it is a quarter
 *  taller than that. The choice is kept per message, so it survives the edit box and a remount. */
const CLIP = 280;
const OPEN = new Set<string>();

/** A message another thread sent here (message_thread): who sent it, then its words as a message. Not editable: they
 *  aren't yours. A batch (several threads' messages taken in one turn) shows each sender over its own words. */
function FromMsg({ e, c, src, parts }: { e: Ev<'user'>; c: TranscriptCtx; src: string; parts: FromPart[] }) {
  return (
    <>
      {parts.map((from, i) => (
        <Fragment key={i}>
          <div className="m-from"><span className="lbl">From</span><ThreadChip id={from.thread} label={S.threads.some(t => t.id === from.thread) ? undefined : from.title} /></div>
          <UserMsg e={{ ...e, text: from.text, ...(i < parts.length - 1 ? { images: undefined } : {}) }} c={{ ...c, onEdit: undefined }} src={i ? `${src}#${i}` : src} inner />
        </Fragment>
      ))}
    </>
  );
}

function UserMsg({ e, c, src, inner }: { e: Ev<'user'>; c: TranscriptCtx; src: string; inner?: boolean }) {
  const parts = inner ? null : splitFrom(e.text);
  if (parts) return <FromMsg e={e} c={c} src={src} parts={parts} />;
  const clip = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false), [open, setOpen] = useState(() => OPEN.has(src));
  const shut = long && !open;
  useLayoutEffect(() => {
    const el = clip.current; if (!el) return;
    return observeSize(el, () => setLong(el.scrollHeight > CLIP * 1.25));
  }, [src, e.text, e.images?.length]);
  // the reader moving onto words below the fold opens the message (j, w, a search), so the cursor is never hidden
  useEffect(() => {
    const el = clip.current; if (!el) return;
    const on = () => { OPEN.add(src); flushSync(() => setOpen(true)); };
    el.addEventListener('skein-open', on); return () => el.removeEventListener('skein-open', on);
  }, [src]);
  const toggle = () => {
    const el = clip.current; if (!el) return;
    const from = el.getBoundingClientRect().height;
    if (!open) {
      OPEN.add(src); flushSync(() => setOpen(true));
      if (!reduced()) el.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${el.scrollHeight}px`, overflow: 'hidden' }], { duration: MOTION.slow, easing: MOTION.ease });
      return;
    }
    const done = () => {
      OPEN.delete(src); flushSync(() => setOpen(false));
      const u = el.closest('.m-user'); if (u && u.getBoundingClientRect().top < 0) u.scrollIntoView({ block: 'start' });
      else el.parentElement?.querySelector('.m-more')?.scrollIntoView({ block: 'nearest' });
    };
    if (reduced()) return done();
    const a = el.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${CLIP}px`, overflow: 'hidden' }], { duration: MOTION.base, easing: MOTION.ease, fill: 'forwards' });
    void a.finished.then(() => { done(); a.cancel(); }, () => {});
  };
  return (
    <div className={cx('m-user', c.onEdit && 'can-edit', long && 'long')} data-user data-ev={e.id} data-src={src} title={c.onEdit ? 'Click to edit and resend' : undefined}
      onClick={ev => { if (!c.onEdit || getSelection()?.toString()) return; if ((ev.target as Element).closest('img, .m-more, .clink, .flink')) return; c.onEdit(e.id, ev.clientX, ev.clientY); }}>
      <div ref={clip} className={cx('m-clip', shut && 'shut')}>
        {/* an image is a row for the reader (j / k stop on it, enter opens it); the hidden word is the line it lands on */}
        {e.images?.map((u, i) => <span key={i} className="m-pic"><img className="m-img" src={u} alt="" data-zoom onClick={ev => { ev.stopPropagation(); openLightbox(u); }} /><span className="m-pic-n">Image</span></span>)}
        {/* your words as you wrote them: line breaks kept, Markdown (lists, code, bold, links) as in a reply */}
        {e.text && <div className="mt prose" data-md={e.text}><Markdown text={e.text} /></div>}
      </div>
      {long && (
        <button type="button" className="m-more" aria-expanded={open} title={open ? 'Show less' : 'Show the whole message'}
          onClick={ev => { ev.stopPropagation(); toggle(); }}><span>{open ? 'Show less' : 'Show more'}</span><Icon name="down" /></button>
      )}
    </div>
  );
}

/** One event. */
function Event({ e, c, f, folded }: { e: ThreadEvent; c: TranscriptCtx; f: Folds; folded?: boolean }): ReactNode {
  const src = `${c.src}:${e.id}`;
  switch (e.t) {
    case 'user':
      if (c.editing === e.id) return <div className="m-edit" data-user key={e.id}>{c.editBox}</div>;
      return <UserMsg e={e} c={c} src={src} />;
    case 'text': {
      return <>
        <div className={cx('m-asst prose', e.streaming && 'streaming')} data-src={src} data-md={e.text}><Markdown text={e.text} /></div>
        {!folded && <SideLinks at={e.id} c={c} />}
      </>;
    }
    case 'thinking': case 'tool': case 'edit': return <StepRow e={e} c={c} f={f} />;
    case 'sub': return <Agents subs={[e]} c={c} f={f} />;
    case 'todo':
      return <div className="todo" data-src={src}>{e.items.map((it, i) => {
        const now = !it.done && e.items.findIndex(x => !x.done) === i;
        return <div key={i} className={cx('ti', it.done ? 'is-done' : now ? 'is-now' : 'is-todo')}><span className="box">{it.done && <Icon name="check" />}</span>{it.text}</div>;
      })}</div>;
    case 'image': return <figure className="m-fig" data-src={src}><img src={e.src} alt="" data-zoom onClick={() => openLightbox(e.src)} />{e.cap && <figcaption>{e.cap}</figcaption>}</figure>;
    case 'approval': {
      // questions wait on the composer's top edge (QuestionTray); the rest here, one card: the oldest; y / n answer it
      const p = pending(c.thread.id).filter(x => x.request.kind !== 'question');
      if (p[0]?.id !== e.id) return null;
      return <Approval e={e} thread={c.thread} count={p.length} />;
    }
    case 'error': {
      const x = ERR[e.kind];
      return (
        <div className={cx('err-row', x.act && 'kbrow')} data-src={src} role="alert"><Icon name={x.icon} /><span>{errorText(e, c.thread.harness, machine(c.thread.machine)?.name)}</span>
          {x.act && <><span className="sp" /><Button small onClick={() => c.onFix?.(e)}>{x.act}</Button></>}</div>
      );
    }
    case 'notice': return e.title
      ? <div className="note-block" data-src={src} role="status"><div className="note-row"><Icon name={e.icon ?? 'layers'} /><span>{e.title}</span></div><div className="prose"><Markdown text={e.text} /></div></div>
      : <div className="note-row" data-src={src} role="status"><Icon name={e.icon ?? 'layers'} /><span className={e.live ? 'shine' : undefined}>{e.text}</span></div>;
    case 'interrupted': return <div className="note-row" data-src={src}><Icon name="stop" /><span>Interrupted</span></div>;
    case 'worked': return null;   // the duration heads the turn's work: see Turn
  }
}

/** How long ago, kept current; the exact time on hover. */
function When({ t }: { t: number }) {
  const now = useNow();
  return <span className="dim" title={exactTime(t)}>{replyAgo(t, now)}</span>;
}

/** When a reply finished: its message's time plus how long it worked, both from the harness's record, so the time
 *  stays put when a later message is edited, resent or rewound. Without a message time, the next message's (or, for
 *  the latest reply, the thread's last activity) stands in. */
export function replyEnd(user: Ev<'user'> | undefined, reply: ThreadEvent[], fallback?: number): number | undefined {
  if (user?.at == null) return fallback;
  // a steer came in the middle of the turn, whose time counts from before it: its record says when it ended
  const end = user.steer && reply.findLast(e => e.t === 'worked')?.end;
  if (end) return end;
  return user.at + (workedMs(reply) ?? 0);
}

/** Copy, fork and side chat, under the last reply of each finished turn (a side chat's has Copy only). */
function Acts({ c, at, text, last, when }: { c: TranscriptCtx; at: string; text: string; last: boolean; when?: number }) {
  return (
    <div className={cx('m-acts', !last && 'old')}>
      <IconButton small icon="copy" label="Copy" onClick={() => void navigator.clipboard?.writeText(plain(text)).then(() => toast('Copied', { icon: 'copy' }), () => {})} />
      {c.onFork && <IconButton small icon="branch" label="Fork into a new thread" onClick={() => c.onFork!(at)} />}
      {c.onSide && <IconButton small icon="chat" label="Side chat about this reply" keys="mod-shift-s" onClick={() => c.onSide!(at)} />}
      {when != null && <When t={when} />}
    </div>
  );
}

/** A run of events as they come. */
function inOrder(list: ThreadEvent[], c: TranscriptCtx, f: Folds): ReactNode[] {
  return list.map(e => <Event key={e.id} e={e} c={c} f={f} />);
}

/** One reply. Its work (the agent's notes and steps) sits under "Worked for", a fold at the top; the notes after the
 *  last step are the answer, below it. What needs you or went wrong (requests, errors, the latest to-do list,
 *  images) stays out of the fold. While the turn runs, the fold is open with its newest run of steps open too;
 *  a run folds when the agent writes its next note, and in Compact the whole turn folds when it ends. */
/** Links to the side chats started from a note. A note in the turn's work shows them below the fold, so they stay in view when it is shut. */
function SideLinks({ at, c }: { at: string; c: TranscriptCtx }) {
  const sides = c.main ? S.threads.filter(t => t.side && !t.archived && t.parent?.id === c.thread.id && t.parent.at === at) : [];
  if (!sides.length) return null;
  return <div className="sc-links">{sides.map(x => <button key={x.id} type="button" className="sc-link" onClick={() => c.onOpenSide?.(x.id)}><Icon name="chat" /><span>{x.title}</span></button>)}</div>;
}

/** `cont`: a message of yours steered the turn on from here, and it still runs: this part stays as it was while it ran
 *  (open, its notes in the fold, its newest run open), as the turn hasn't ended. */
function Turn({ reply, c, f, live, cont, since, until, start }: { reply: ThreadEvent[]; c: TranscriptCtx; f: Folds; live: boolean; cont?: boolean; since?: number; until?: number; start?: number }): ReactNode[] {
  const worked = workedMs(reply);
  const open = live || !!cont;
  const evs = reply.filter(e => e.t !== 'worked');
  let last = -1; evs.forEach((e, i) => { if (isWork(e)) last = i; });
  if (last < 0) return inOrder(evs, c, f);   // nothing but words: a plain answer
  const lastTodo = evs.filter(e => e.t === 'todo').pop();
  // your answers to the agent's questions stay in view, as what you said does
  const pinned = (e: ThreadEvent) => e.t === 'approval' || e.t === 'error' || e.t === 'interrupted' || e.t === 'image' || e === lastTodo || (e.t === 'notice' && e.icon === 'ask');
  const end = open ? evs.length : last + 1;
  const work = evs.slice(0, end).filter(e => !pinned(e) && e.t !== 'todo');
  const nodes: ReactNode[] = [];
  for (let i = 0; i < work.length; i++) {
    const e = work[i];
    if (e.t === 'sub') {
      const subs: Ev<'sub'>[] = [];
      while (work[i]?.t === 'sub') subs.push(work[i++] as Ev<'sub'>);
      i--;
      nodes.push(<Agents key={'agents:' + subs[0].id} subs={subs} c={c} f={f} />);
      continue;
    }
    if (!isStep(e)) { nodes.push(<Event key={e.id} e={e} c={c} f={f} folded />); continue; }
    const run: Step[] = [];
    while (work[i] && isStep(work[i])) run.push(work[i++] as Step);
    i--;
    nodes.push(<Run key={'run:' + run[0].id} run={run} c={c} f={f} open={c.density === 'detailed' || (open && i === work.length - 1)} />);
  }
  const k = 'turn:' + evs[0].id, def = open || c.density !== 'compact';
  const edits = work.filter((e): e is Ev<'edit'> => e.t === 'edit' && e.status !== 'failed');   // a failed edit changed nothing
  return [
    <Fold key={k} f={f} k={k} def={def} className="turn" src={`${c.src}:${evs[0].id}:turn`} head={live ? <span className="v shine">{start != null ? <>Working for <Ticking since={start} /></> : 'Working'}</span>
      : <span className="v">{worked ? `Worked for ${dur(worked)}` : 'Worked'}</span>}>
      <div className="fold-b">{nodes}</div>
    </Fold>,
    ...(work.filter(e => e.t === 'text').map(e => <SideLinks key={'sides:' + e.id} at={e.id} c={c} />)),
    ...inOrder(evs.filter(pinned), c, f),
    ...inOrder(evs.slice(end).filter(e => !pinned(e)), c, f),
    ...(!open && edits.length ? [<Edited key="edited" edits={edits} c={c} since={since} until={until} />] : []),
  ];
}

/** What the transcript shows besides its events, as one string: a turn is drawn again only when its events or this
 *  change (a key in the reader or the composer redraws the app, and redrawing a long thread took tens of ms). The
 *  context object is one the chat view keeps and updates in place, so a turn's handlers are always the current ones. */
export function transcriptDeps(c: TranscriptCtx): string {
  const th = c.thread, sides = c.main ? S.threads.filter(t => t.side && !t.archived && t.parent?.id === th.id).map(t => `${t.id}:${t.parent?.at}:${t.title}`) : [];
  return [th.id, th.harness, th.dir, th.tasks?.map(x => x.id + x.status), machine(th.machine)?.name, c.src, c.main, c.density, c.editing,
    !!c.onEdit, !!c.onSide, !!c.onFork, pending(th.id).map(e => e.id), sides].join('|');
}

/** The whole transcript, grouped into your messages and replies. */
export function Transcript({ events, c, running, since, deps, fork }: { events: ThreadEvent[]; c: TranscriptCtx; running: boolean; since: number; deps: string;
  /** A fork: how many of your messages it carried over, and the line drawn after their turns. */
  fork?: { carried: number; line: ReactNode } }) {
  const f = useFolds(c.density);
  // group: a user message, then everything until the next one is its reply
  const groups: { user?: Ev<'user'>; reply: ThreadEvent[] }[] = [];
  for (const e of events) {
    if (e.t === 'user') groups.push({ user: e, reply: [] });
    else { if (!groups.length) groups.push({ reply: [] }); groups[groups.length - 1].reply.push(e); }
  }
  const waiting = pending(c.thread.id).length > 0;
  let n = 0;
  const own = !fork ? -1 : groups.findIndex(g => g.user && ++n > fork.carried), cut = own < 0 ? groups.length : own;
  const imgs = useMemo(() => ({ machine: c.thread.machine, dir: c.thread.dir }), [c.thread.machine, c.thread.dir]);
  // the running turn began at its last message that wasn't steered into it: the replies before a steer are part of it
  let turnFrom = groups.length - 1;
  if (running || waiting) while (turnFrom > 0 && groups[turnFrom].user?.steer) turnFrom--;
  return <ImageBase.Provider value={imgs}>{groups.map((g, gi) => {
    const last = gi === groups.length - 1;
    return <Fragment key={g.user?.id ?? 'g' + gi}>
      {fork && gi === cut && fork.line}
      <Group user={g.user} reply={g.reply} c={c} f={f} live={last && running} waiting={last && waiting} cont={!last && gi >= turnFrom} last={last}
        nextAt={groups[gi + 1]?.user?.at} end={last ? c.thread.updatedAt : undefined} since={last ? since : 0} deps={deps} />
    </Fragment>;
  })}{fork && cut === groups.length && fork.line}</ImageBase.Provider>;
}

interface GroupProps { user?: Ev<'user'>; reply: ThreadEvent[]; c: TranscriptCtx; f: Folds; live: boolean; waiting: boolean; cont: boolean; last: boolean; nextAt?: number; end?: number; since: number; deps: string }
/** One of your messages and its reply. A turn whose events did not change is not drawn again: a streaming reply
 *  redraws only itself. */
const Group = memo(function Group({ user, reply, c, f, live, waiting, cont, last, nextAt, end: upd, since }: GroupProps) {
  // notices after the reply (a settings change, a compaction) come after its actions: they aren't part of it. So does
  // a compaction still running after a finished reply (/compact, or before a turn's first step): the reply stays as it
  // was, the notice shimmers below it and then says how it ended, in the same place. One after a step is part of the turn.
  let end = reply.length;
  while (end > 0 && (reply[end - 1].t === 'notice' || reply[end - 1].t === 'worked')) end--;
  const tail = reply.slice(end);
  const compacting = tail.some(e => e.t === 'notice' && e.live);
  const apart = !live || (compacting && (end === 0 || !isWork(reply[end - 1])));
  const after = apart ? tail.filter(e => e.t === 'notice') : [];
  const own = apart ? [...reply.slice(0, end), ...tail.filter(e => e.t === 'worked')] : reply;
  const running = live && !apart;
  // a turn the agent started by itself (a background subagent ended) carries on the reply's time
  const prior = running ? workedSpan(own) : undefined;
  const start = !running ? undefined : !prior ? since : prior.from != null ? Math.min(since, prior.from) : since - prior.ms;
  const body = Turn({ reply: own, c, f, live: running || waiting, cont, since: user?.at, until: nextAt, start });   // a turn waiting on your answer is still open
  const streaming = reply.some(e => e.t === 'text' && e.streaming);
  if (running && !streaming && !reply.some(isWork)) body.push(<Live key="live" />);
  const texts = own.filter((e): e is Ev<'text'> => e.t === 'text');
  if (!running && !cont && texts.length && (c.main || c.thread.side && c.src.startsWith('ev:'))) body.push(<Acts key="acts" c={c} at={texts[texts.length - 1].id} text={texts.map(x => x.text).join('\n\n')} last={last} when={replyEnd(user, own, last ? upd : nextAt)} />);
  for (const e of after) body.push(<Event key={e.id} e={e} c={c} f={f} />);
  // data-edits: the turn changed files (the timeline marks its tick)
  const edited = reply.some(e => e.t === 'edit' && e.status !== 'failed');
  return <>
    {user && <Event e={user} c={c} f={f} />}
    {body.length > 0 && <div className="reply" data-edits={edited ? '' : undefined}>{body}</div>}
  </>;
}, (a, b) => !b.c.editBox && a.user === b.user && a.f === b.f && a.live === b.live && a.waiting === b.waiting && a.cont === b.cont && a.last === b.last
  && a.nextAt === b.nextAt && a.end === b.end && a.since === b.since && a.deps === b.deps && a.reply.length === b.reply.length && a.reply.every((e, i) => e === b.reply[i]));
