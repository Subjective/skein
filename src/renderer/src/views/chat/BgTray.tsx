// Work that runs on in the background (ThreadMeta.tasks): background shells, subagents and watchers (Claude Code),
// background terminals (Codex). Tucked under the composer's top edge like the queue: one line saying how many run
// ("2 running in background", as Codex's footer does), which opens to a row per task with the last line it printed
// (Codex's /ps), how long it has run, and on hover Output and Stop. An ended task says how (exit code, stopped).
// PREVIEW: the look only; keys, the backend and the tests come with the build.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BgTask } from '@shared/types';
import { dur } from '@shared/duration';
import { openLayer, toast } from '../../state/store';
import { useDialogSurface } from '../../ui/Dialog';
import { placeBy } from '../../ui/place';
import { Button, cx, Icon, IconButton, Spinner } from '../../ui/primitives';

const lastLine = (t?: string) => (t ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n').map(l => l.trim()).filter(Boolean).at(-1) ?? '';
const ICON: Record<BgTask['kind'], string> = { shell: 'terminal', agent: 'agent', monitor: 'bell' };

/** How it ended, or how long it has run. */
export function taskMeta(t: BgTask, now = Date.now()) {
  const d = dur((t.ended ?? now) - t.started);
  if (t.status === 'running') return d;
  if (t.status === 'stopped') return `Stopped · ${d}`;
  if (t.kind === 'shell' && t.exit != null) return `exit ${t.exit} · ${d}`;
  return t.status === 'failed' ? `Failed · ${d}` : d;
}

function useTick(on: boolean) {
  const [, tick] = useState(0);
  useEffect(() => { if (!on) return; const t = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(t); }, [on]);
}

export function BgTray({ tasks, onStop, onDismiss, defaultOpen = false }: { tasks: BgTask[]; onStop(id: string): void; onDismiss(id: string): void; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const box = useRef<HTMLDivElement>(null);
  const live = tasks.filter(t => t.status === 'running');
  useTick(live.length > 0);
  if (!tasks.length) return null;
  const names = live.map(t => t.label).join(', ');
  const show = (t: BgTask) => openTaskOutput(t, box.current!, onStop);
  return (
    <div ref={box} className={cx('bgtray', open && 'open')}>
      <button type="button" className="bghead" aria-expanded={open} onClick={() => setOpen(o => !o)} title={open ? 'Hide background tasks' : 'Show background tasks'}>
        {live.length ? <Spinner label="Running" /> : <Icon name="check" />}
        <span className="bgn">{live.length ? `${live.length} running in background` : `${tasks.length} background task${tasks.length > 1 ? 's' : ''} ended`}</span>
        {!open && names && <span className="bgnames">{names}</span>}
        <span className="sp" />
        <Icon name="down" className="ch" />
      </button>
      {open && (
        <div className="bgrows" role="list" aria-label="Background tasks">
          {tasks.map(t => {
            const line = t.kind === 'agent' ? '' : lastLine(t.tail);
            return (
              <div key={t.id} role="listitem" className={cx('bgrow', t.status)} onDoubleClick={() => show(t)}>
                <span className="bgic">{t.status === 'running' ? <Icon name={ICON[t.kind]} /> : <Icon name={t.status === 'done' ? 'check' : t.status === 'stopped' ? 'stop' : 'alert'} />}</span>
                {t.kind === 'agent' ? <span className="bglabel">{t.label}</span> : <code className="bglabel">{t.label}</code>}
                <span className="bgline">{line}</span>
                <span className={cx('bgmeta', t.status === 'failed' && 'c-del')}>{taskMeta(t)}</span>
                <span className="bgact">
                  {t.kind !== 'agent' && <IconButton icon="terminal" label="Output" keys="o" onClick={() => show(t)} />}
                  {t.status === 'running'
                    ? <IconButton icon="stop" label="Stop" keys="x" onClick={() => onStop(t.id)} />
                    : <IconButton icon="x" label="Dismiss" keys="x" onClick={() => onDismiss(t.id)} />}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** What a shell printed, the end of it, kept at the bottom as it grows (Claude Code's /tasks detail view). */
export function openTaskOutput(t: BgTask, anchor: HTMLElement, onStop: (id: string) => void): () => void {
  return openLayer(close => <TaskOutput t={t} anchor={anchor} onStop={onStop} onClose={close} />);
}

function TaskOutput({ t, anchor, onStop, onClose }: { t: BgTask; anchor: HTMLElement; onStop(id: string): void; onClose(): void }) {
  const ref = useRef<HTMLElement>(null), body = useRef<HTMLPreElement>(null);
  useTick(t.status === 'running');
  useLayoutEffect(() => {
    const el = ref.current as (HTMLElement & { showPopover?(): void }) | null; if (!el) return;
    try { el.showPopover?.(); } catch { /* already open */ }
    const r = anchor.getBoundingClientRect();
    el.style.width = Math.min(r.width, 640) + 'px';
    const at = placeBy(r, el.offsetWidth, el.offsetHeight, 'top', 'start');
    el.style.left = at.left + 'px';
    el.style.top = (at.side === 'top' ? r.top - 6 - Math.min(el.offsetHeight, at.maxHeight ?? Infinity) : r.bottom + 6) + 'px';
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useDialogSurface({ onEsc: onClose, key: k => { if (k === 'q') { onClose(); return true; } if (k === 'x' && t.status === 'running') { onStop(t.id); return true; } return false; } });
  const copy = () => { void navigator.clipboard?.writeText(t.tail ?? '').then(() => toast('Copied', { icon: 'copy' }), () => {}); };
  return (
    <section id="task-output" ref={ref} popover="auto" aria-label={`Output of ${t.label}`} onToggle={e => { if ((e.nativeEvent as ToggleEvent).newState === 'closed') onClose(); }}>
      <div className="ci-h">
        {t.status === 'running' ? <Spinner label="Running" /> : <Icon name={t.status === 'done' ? 'check' : t.status === 'stopped' ? 'stop' : 'alert'} />}
        <code className="to-cmd">{t.label}</code>
        <span className={cx('to-meta', t.status === 'failed' && 'c-del')}>{t.status === 'running' ? `Running · ${taskMeta(t)}` : taskMeta(t)}</span>
        <IconButton small icon="copy" label="Copy" onClick={copy} />
        {t.status === 'running' && <Button small onClick={() => onStop(t.id)}>Stop</Button>}
      </div>
      <pre className="ci-pre to-out" ref={body} tabIndex={-1}>{t.tail || 'Nothing printed yet.'}</pre>
    </section>
  );
}
