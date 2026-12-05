// Background processes (ThreadMeta.tasks): Claude Code's background shells, subagents and monitors, Codex's
// background terminals. Tucked under the composer's top edge like the queue: one line says how many run (as Codex's
// "2 background terminals running"), and opens to a row per process with the last line it printed (as Codex's /ps),
// how long it has run or how it ended, and on hover Output (Open for a subagent's popup) and Stop (Dismiss once it ended).
// Keys (a List, VIM-MODEL): k from the composer (past the queue) lands on the tray; j / k move, gg / G the ends; on
// the heading enter / space / l open or shut it; on a row enter / o shows its output (a subagent opens its popup),
// x / dd stop it (dismiss an ended one), h goes back to the heading. j past the last row and esc return.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BgTask, TaskOutput } from '@shared/types';
import { dur } from '@shared/duration';
import { api } from '../../api';
import { registerTab } from '../../input/surfaces';
import { yank } from '../../input/register';
import { openLayer, thread as threadOf, toast, useApp } from '../../state/store';
import { useDialogSurface } from '../../ui/Dialog';
import { animate, MOTION } from '../../ui/motion';
import { placeBy } from '../../ui/place';
import { Button, cx, Icon, IconButton, Spinner } from '../../ui/primitives';
import { Sh } from './Transcript';

const ICON: Record<BgTask['kind'], string> = { shell: 'terminal', agent: 'agent', monitor: 'bell' };
const hasOutput = (t: BgTask) => t.kind !== 'agent';
const lastLine = (s: string) => s.split('\n').map(l => l.trim()).filter(Boolean).at(-1) ?? '';

/** How it ended, or how long it has run. */
export function taskMeta(t: BgTask, now = Date.now()) {
  const d = dur(Math.max(0, (t.ended ?? now) - t.started));
  if (t.status === 'running') return d;
  if (t.status === 'stopped') return `Stopped · ${d}`;
  if (t.exit != null && t.exit !== 0) return `Exit ${t.exit} · ${d}`;
  return t.status === 'failed' ? `Failed · ${d}` : d;
}

function useTick(on: boolean) {
  const [, tick] = useState(0);
  useEffect(() => { if (!on) return; const t = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(t); }, [on]);
}

/** What the running ones printed last, asked every couple of seconds while `on`. */
function useLastLines(thread: string, tasks: BgTask[], on: boolean) {
  const [lines, setLines] = useState<Record<string, string>>({});
  const want = tasks.filter(t => hasOutput(t) && t.status === 'running').map(t => t.id).join(' ');
  const ended = tasks.filter(t => hasOutput(t) && t.status !== 'running').map(t => t.id).join(' ');
  useEffect(() => {
    if (!on) return;
    let live = true;
    const read = (ids: string[]) => ids.forEach(id => void api.chat.taskOutput(thread, id).then(o => { if (live) setLines(l => ({ ...l, [id]: lastLine(o.text) })); }, () => {}));
    read([...want.split(' '), ...ended.split(' ')].filter(Boolean));
    const timer = want ? setInterval(() => read(want.split(' ')), 2000) : undefined;
    return () => { live = false; clearInterval(timer); };
  }, [thread, want, ended, on]);
  return lines;
}

export interface BgTrayProps {
  tabId: string;
  thread: string;
  tasks: BgTask[];
  /** The row with the keys (0 the heading, 1 on the rows), or null. */
  cursor: number | null;
  onCursor(i: number | null): void;
  onLeaveDown(): void;
  onLeaveUp(): void;
  /** A subagent's row opens its popup. */
  onOpenSub(id: string): void;
  /** The rows show (the chat view keeps it, so its keys know where the tray ends). */
  open: boolean;
  onOpen(open: boolean): void;
}

export function BgTray(p: BgTrayProps) {
  const open = p.open;
  const box = useRef<HTMLDivElement>(null);
  const props = useRef(p); props.current = p;
  const pend = useRef('');
  const live = p.tasks.filter(t => t.status === 'running');
  const lines = useLastLines(p.thread, p.tasks, open);
  useTick(live.length > 0);

  const toggle = (to = !open) => {
    props.current.onOpen(to);
    if (to) requestAnimationFrame(() => { const r = box.current?.querySelector<HTMLElement>('.bgrows'); if (r) animate(r, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], MOTION.fast); });
    if (!to && (props.current.cursor ?? 0) > 0) props.current.onCursor(0);
  };
  const show = (t: BgTask) => {
    if (t.kind === 'agent') { if (t.from) props.current.onOpenSub(t.from); return; }
    openTaskOutput(props.current.thread, t.id, box.current!);
  };
  const stop = (t: BgTask) => void (t.status === 'running' ? api.chat.stopTask(props.current.thread, t.id) : api.chat.dismissTask(props.current.thread, t.id));

  // the row with the keys stays in view
  useLayoutEffect(() => { if (p.cursor) box.current?.querySelectorAll<HTMLElement>('.bgrow')[p.cursor - 1]?.scrollIntoView({ block: 'nearest' }); }, [p.cursor]);
  // a row that went away takes the cursor to the one above
  useEffect(() => { if (p.cursor != null && p.cursor > p.tasks.length) p.onCursor(p.tasks.length); }, [p.tasks.length, p.cursor]); // eslint-disable-line react-hooks/exhaustive-deps

  const on = p.cursor != null;
  useEffect(() => {
    if (!on) return;
    return registerTab(p.tabId, {
      kind: 'list',
      mode: () => 'NORMAL',
      key: k => {
        const q = props.current, i = q.cursor ?? 0, last = open ? q.tasks.length : 0, it = i > 0 ? q.tasks[i - 1] : undefined;
        const pending = pend.current; pend.current = '';
        switch (k) {
          case 'j': case 'down': if (i >= last) q.onLeaveDown(); else q.onCursor(i + 1); return true;
          case 'k': case 'up': if (i <= 0) q.onLeaveUp(); else q.onCursor(i - 1); return true;
          case 'g': if (pending === 'g') { q.onCursor(0); return true; } pend.current = 'g'; return true;
          case 'G': q.onCursor(last); return true;
          case 'enter': case 'space': case 'o': if (it) show(it); else if (k !== 'o') toggle(); return true;
          case 'l': case 'right': if (!it && !open) toggle(true); return true;
          case 'h': case 'left': if (it) q.onCursor(0); else if (open) toggle(false); return true;
          case 'x': if (it) stop(it); return true;
          case 'd': if (pending === 'd') { if (it) stop(it); return true; } pend.current = 'd'; return true;
          case 'esc': q.onLeaveDown(); return true;
          default: return false;
        }
      },
    });
  }, [on, p.tabId, open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!p.tasks.length) return null;
  const names = live.map(t => t.label).join(', ');
  const n = live.length;
  return (
    <div ref={box} className={cx('bgtray', open && 'open', on && 'kb')}>
      <button type="button" className={cx('bghead', p.cursor === 0 && 'cur')} aria-expanded={open} title={open ? 'Hide background processes' : 'Show background processes'}
        onClick={() => toggle()}>
        {n ? <Spinner label="Running" /> : <Icon name="layers" />}
        <span className="bgn">{n ? `${n} background process${n > 1 ? 'es' : ''} running` : 'Background processes'}</span>
        {!open && names && <span className="bgnames">{names}</span>}
        <span className="sp" />
        <Icon name="down" className="ch" />
      </button>
      {open && (
        <div className="bgrows" role="list" aria-label="Background processes">
          {p.tasks.map((t, i) => (
            <div key={t.id} role="listitem" data-id={t.id} className={cx('bgrow', t.status, p.cursor === i + 1 && 'cur')}
              onMouseDown={e => { if (!(e.target as Element).closest('button')) p.onCursor(i + 1); }} onDoubleClick={() => show(t)}>
              <span className="bgic"><Icon name={ICON[t.kind]} /></span>
              {/* a task or a command's summary reads as words; a bare command as code */}
              {t.kind === 'agent' || t.cmd ? <span className="bglabel" title={t.cmd}>{t.label}</span> : <code className="bglabel">{t.label}</code>}
              <span className="bgline">{hasOutput(t) ? lines[t.id] ?? '' : ''}</span>
              {/* how long and how it is doing (a spinner, then a tick once it ended well), swapped for its actions on hover or the cursor */}
              <span className="bgslot">
              <span className="bgend">
                <span className={cx('bgmeta', t.status === 'failed' && 'c-del')}>{taskMeta(t)}</span>
                <span className="bgst">{t.status === 'running' ? <Spinner label="Running" /> : t.status === 'done' ? <Icon name="check" /> : null}</span>
              </span>
              <span className={cx('bgact', p.cursor === i + 1 && 'on')}>
                {t.kind === 'agent'
                  ? <IconButton icon="popout" label="Open" keys="enter" onClick={() => show(t)} />
                  : <IconButton icon="terminal" label="Output" keys="o" onClick={() => show(t)} />}
                {t.status === 'running'
                  ? <IconButton icon="stop" label="Stop" keys="x" onClick={() => stop(t)} />
                  : <IconButton icon="x" label="Dismiss" keys="x" onClick={() => stop(t)} />}
              </span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** What a process printed, the end of it, kept at the bottom as it grows (Claude Code's /tasks detail view). */
export function openTaskOutput(thread: string, id: string, anchor: HTMLElement): () => void {
  return openLayer(close => <TaskOutputPopup thread={thread} id={id} anchor={anchor} onClose={close} />);
}

function TaskOutputPopup({ thread, id, anchor, onClose }: { thread: string; id: string; anchor: HTMLElement; onClose(): void }) {
  const ref = useRef<HTMLElement>(null), body = useRef<HTMLPreElement>(null);
  const t = useTask(thread, id);
  const [out, setOut] = useState<TaskOutput | null>(null);
  const running = t?.status === 'running';
  useTick(running);
  useEffect(() => {
    let live = true;
    const read = () => void api.chat.taskOutput(thread, id).then(o => live && setOut(o), () => live && setOut({ text: '' }));
    read();
    const timer = running ? setInterval(read, 1000) : undefined;
    return () => { live = false; clearInterval(timer); };
  }, [thread, id, running]);
  // above the tray, as wide as the composer (up to the popup's own width)
  useLayoutEffect(() => {
    const el = ref.current as (HTMLElement & { showPopover?(): void }) | null; if (!el) return;
    try { el.showPopover?.(); } catch { /* already open */ }
    const r = anchor.getBoundingClientRect();
    el.style.width = Math.min(r.width, 640) + 'px';
    el.style.maxHeight = '';
    const at = placeBy(r, el.offsetWidth, el.offsetHeight, 'top', 'start');
    const h = Math.min(el.offsetHeight, at.maxHeight ?? Infinity);
    el.style.left = at.left + 'px';
    el.style.top = (at.side === 'top' ? r.top - 6 - h : r.bottom + 6) + 'px';
    if (at.maxHeight != null) el.style.maxHeight = at.maxHeight + 'px';
  }, [out == null]); // eslint-disable-line react-hooks/exhaustive-deps
  // stays at the end as it grows, unless you scrolled up to read
  const atEnd = useRef(true);
  useLayoutEffect(() => { const b = body.current; if (b && atEnd.current) b.scrollTop = b.scrollHeight; }, [out?.text]);

  const copy = () => { yank(out?.text ?? ''); toast('Copied', { icon: 'copy' }); };
  const g = useRef(false);
  useDialogSurface({
    onEsc: onClose,
    key: k => {
      const b = body.current, was = g.current; g.current = false;
      if (k === 'q' || k === 'enter') { onClose(); return true; }
      if (k === 'y') { copy(); return true; }
      if (k === 'x') { if (running) void api.chat.stopTask(thread, id); return true; }
      if (!b) return false;
      const line = 20, half = Math.max(line, Math.round(b.clientHeight / 2));
      if (k === 'j' || k === 'down') b.scrollBy({ top: line });
      else if (k === 'k' || k === 'up') b.scrollBy({ top: -line });
      else if (k === 'ctrl-d' || k === 'pagedown') b.scrollBy({ top: half });
      else if (k === 'ctrl-u' || k === 'pageup') b.scrollBy({ top: -half });
      else if (k === 'G' || k === 'end') b.scrollTo({ top: b.scrollHeight });
      else if (k === 'home' || (k === 'g' && was)) b.scrollTo({ top: 0 });
      else if (k === 'g') g.current = true;
      else return false;
      return true;
    },
  });

  const label = t?.label ?? '', cmd = t?.cmd ?? label;
  return (
    <section id="task-output" ref={ref} popover="auto" aria-label={`Output of ${label}`} onToggle={e => { if ((e.nativeEvent as ToggleEvent).newState === 'closed') onClose(); }}>
      <div className="ci-h">
        {t ? <Icon name={ICON[t.kind]} /> : <Spinner label="Running" />}
        {t?.cmd ? <span className="to-cmd to-sum" title={label}>{label}</span> : <code className="to-cmd" title={cmd}>{cmd}</code>}
        {t && <span className={cx('to-meta', t.status === 'failed' && 'c-del')}>{running ? `Running · ${taskMeta(t)}` : taskMeta(t)}</span>}
        <IconButton small icon="copy" label="Copy" keys="y" onClick={copy} />
        {running && <Button small title="Stop it · x" onClick={() => void api.chat.stopTask(thread, id)}>Stop</Button>}
      </div>
      {/* a summary heads it: the command goes on top of what it printed, as in the chat's box */}
      {t?.cmd && <code className="to-line"><span className="cx-ps" aria-hidden>$ </span><Sh text={t.cmd} /></code>}
      <pre className="to-out" ref={body} tabIndex={-1} onScroll={e => { const b = e.currentTarget; atEnd.current = b.scrollHeight - b.scrollTop - b.clientHeight < 8; }}>
        {out == null ? '' : out.truncated ? <span className="to-note">Showing the end of the output{'\n'}</span> : null}
        {out == null ? 'Loading…' : out.text || 'Nothing printed yet.'}
      </pre>
    </section>
  );
}

/** The task as the thread has it now (it ends, or is dismissed, while the popup shows). */
function useTask(thread: string, id: string): BgTask | undefined {
  useApp();
  return threadOf(thread)?.tasks?.find(x => x.id === id);
}
