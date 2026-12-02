// An info command's answer (/status, /mcp, /context, /usage: shared/commands COMMAND_KIND), in a popup over the
// composer, like the context popup: a quick look at how things are now, so nothing of it goes in the transcript.
// Keys: j / k (and the arrows) scroll, ctrl-d / ctrl-u half a screen, gg / G the ends, y copies it, esc / q / enter
// close and the keys go back to the composer.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CommandInfo } from '@shared/commands';
import { api } from '../../api';
import { yank } from '../../input/register';
import { openLayer, toast } from '../../state/store';
import { useDialogSurface } from '../../ui/Dialog';
import { placeBy } from '../../ui/place';
import { cx, IconButton } from '../../ui/primitives';
import { Markdown } from './markdown';

/** Ask the thread's harness and show the answer above `anchor` (the composer). */
export function openCommandInfo(thread: string, cmd: string, anchor: HTMLElement): () => void {
  return openLayer(close => <CommandPopup thread={thread} cmd={cmd} anchor={anchor} onClose={close} />);
}

/** Claude Code's /context is Markdown (headings, tables); /usage is plain text lined up in columns, kept as it is. */
const isMarkdown = (t: string) => /^#{1,6} |^\|.*\|$|\*\*[^*]+\*\*|^[-*] /m.test(t);

/** The answer as text, for y and the copy button. */
export const infoText = (i: CommandInfo) => [...(i.rows ?? []).map(([k, v]) => `${k}: ${v}`), ...(i.limits ?? []).map(l => `${l.label}: ${l.pct}% used${l.resets ? `, resets ${when(l.resets)}` : ''}`)].join('\n') || i.text || i.empty || '';

/** When a limit resets: a time today, else the weekday and time. */
const when = (ms: number) => new Date(ms).toLocaleString([], new Date(ms).toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** Claude Code heads /context with "## Context Usage": the popup's own title says it already. */
const body1 = (t: string, title: string) => t.replace(/^#{1,6} (.*)\n+/, (all, h: string) => (h.toLowerCase().startsWith(title.toLowerCase()) ? '' : all));

const TITLES: Record<string, string> = { status: 'Status', mcp: 'MCP servers', context: 'Context', usage: 'Usage', cost: 'Usage' };

function CommandPopup({ thread, cmd, anchor, onClose }: { thread: string; cmd: string; anchor: HTMLElement; onClose(): void }) {
  const ref = useRef<HTMLElement>(null), body = useRef<HTMLDivElement>(null);
  const [got, setGot] = useState<{ info?: CommandInfo; error?: string }>({});
  useEffect(() => {
    // an answer still settling (MCP servers connecting) is asked for again until it settles, for up to a minute
    let live = true, timer = 0, tries = 0;
    const ask = () => api.chat.info(thread, cmd).then(info => {
      if (!live) return;
      setGot({ info });
      if (info.settling && ++tries < 60) timer = window.setTimeout(ask, 1000);
    }, e => live && setGot(was => (was.info ? was : { error: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })));
    void ask();
    return () => { live = false; clearTimeout(timer); };
  }, [thread, cmd]);

  // above the composer, as wide as it (up to the popup's own width), its left edge on the composer's; below it when
  // there is no room above (an edit box near the top of the window)
  useLayoutEffect(() => {
    const el = ref.current as (HTMLElement & { showPopover?(): void }) | null; if (!el) return;
    try { el.showPopover?.(); } catch { /* already open */ }
    const r = anchor.getBoundingClientRect();
    el.style.width = Math.min(r.width, 520) + 'px';
    el.style.maxHeight = '';
    const at = placeBy(r, el.offsetWidth, el.offsetHeight, 'top', 'start');
    const h = Math.min(el.offsetHeight, at.maxHeight ?? Infinity);
    el.style.left = at.left + 'px';
    el.style.top = (at.side === 'top' ? r.top - 6 - h : r.bottom + 6) + 'px';
    if (at.maxHeight != null) el.style.maxHeight = at.maxHeight + 'px';
  }, [got]); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = () => { if (!got.info) return; yank(infoText(got.info)); toast('Copied', { icon: 'copy' }); };
  const g = useRef(false);
  useDialogSurface({
    onEsc: onClose,
    key: k => {
      const b = body.current, was = g.current; g.current = false;
      if (k === 'q' || k === 'enter' || k === 'space') { onClose(); return true; }
      if (k === 'y') { copy(); return true; }
      if (!b) return false;
      const line = 24, half = Math.max(line, Math.round(b.clientHeight / 2));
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

  const info = got.info, title = info?.title ?? TITLES[cmd.replace(/^\//, '')] ?? cmd;
  return (
    <section id="command-info" ref={ref} popover="auto" aria-label={title} onToggle={e => { if ((e.nativeEvent as ToggleEvent).newState === 'closed') onClose(); }}>
      <div className="ci-h"><span>{title}</span>{info && <IconButton small icon="copy" label="Copy" onClick={copy} />}</div>
      <div className="ci-b" ref={body} tabIndex={-1}>
        {got.error ? <div className="ci-note">{got.error}</div>
          : !info ? <div className="ci-note">Loading…</div>
            : info.rows?.length || info.limits?.length ? <>
              {!!info.rows?.length && <dl className="ci-rows">{info.rows.map(([k, v, tone], i) => <div key={i}><dt>{k}</dt><dd>{tone && <i className={tone} />}{v}</dd></div>)}</dl>}
              {!!info.limits?.length && <div className="ci-lim">{info.limits.map(l => (
                <div key={l.label}>
                  <div className="lh"><span>{l.label}{l.resets ? ` · resets ${when(l.resets)}` : ''}</span><b>{l.pct}%</b></div>
                  <div className={cx('lb', l.pct >= 90 ? 'full' : l.pct >= 70 && 'warn')} role="meter" aria-label={l.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={l.pct} style={{ ['--p' as string]: Math.min(100, l.pct) }}><i /></div>
                </div>))}</div>}
            </>
              : info.text ? (isMarkdown(info.text) ? <div className="prose ci-md"><Markdown text={body1(info.text, title)} /></div> : <pre className="ci-pre">{info.text}</pre>)
                : <div className="ci-note">{info.empty ?? 'Nothing to show.'}</div>}
      </div>
    </section>
  );
}
