// An info command's answer (/status, /mcp, /context, /usage, /recap: shared/commands COMMAND_KIND), in a popup over the
// composer, like the context popup: a quick look at how things are now, so nothing of it goes in the transcript.
// Keys: j / k (and the arrows) scroll, ctrl-d / ctrl-u half a screen, gg / G the ends, y copies it, esc / q / enter
// close and the keys go back to the composer. /mcp is a list of servers instead: j / k move over them, enter / l open
// one (its details and tools; h / esc come back), r reconnects it, space turns it on or off, s signs in.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MCP_STATE, type CommandInfo, type McpAction, type McpServer } from '@shared/commands';
import { api } from '../../api';
import { yank } from '../../input/register';
import { openLayer, toast } from '../../state/store';
import { useDialogSurface } from '../../ui/Dialog';
import { placeBy } from '../../ui/place';
import { cx, Icon, IconButton } from '../../ui/primitives';
import { Markdown } from './markdown';

/** Ask the thread's harness and show the answer above `anchor` (the composer). */
export function openCommandInfo(thread: string, cmd: string, anchor: HTMLElement): () => void {
  return openLayer(close => <CommandPopup thread={thread} cmd={cmd} anchor={anchor} onClose={close} />);
}

/** Claude Code's /context is Markdown (headings, tables) and /recap is prose; /usage is plain text lined up in
 *  columns, kept as it is. */
const isMarkdown = (t: string) => /^#{1,6} |^\|.*\|$|\*\*[^*]+\*\*|^[-*] /m.test(t) || !/\S {2,}\S/.test(t);

/** The answer as text, for y and the copy button. */
export const infoText = (i: CommandInfo) => [...(i.servers ?? []).map(x => `${x.name}: ${mcpLine(x)}`), ...(i.rows ?? []).map(([k, v]) => `${k}: ${v}`), ...(i.limits ?? []).map(l => `${l.label}: ${l.pct}% used${l.resets ? `, resets ${when(l.resets)}` : ''}`)].join('\n') || i.text || i.empty || '';

/** When a limit resets: a time today, else the weekday and time. */
const when = (ms: number) => new Date(ms).toLocaleString([], new Date(ms).toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** Claude Code heads /context with "## Context Usage": the popup's own title says it already. */
const body1 = (t: string, title: string) => t.replace(/^#{1,6} (.*)\n+/, (all, h: string) => (h.toLowerCase().startsWith(title.toLowerCase()) ? '' : all));

/** A server's line in the list: only what differs from a healthy server. A connected one says how many tools it
 *  has (its dot says the rest); any other says its state, in one word or two (the error is in its details). */
const mcpLine = (x: McpServer) => (x.state === 'connected' ? (x.tools.length ? `${x.tools.length} tool${x.tools.length === 1 ? '' : 's'}` : '') : MCP_STATE[x.state].label);

const MCP_ACTIONS: Record<McpAction, { key: string; icon: string; label: (x: McpServer) => string }> = {
  login: { key: 's', icon: 'external', label: () => 'Sign in' },
  reconnect: { key: 'r', icon: 'retry', label: () => 'Reconnect' },
  toggle: { key: 'space', icon: 'power', label: x => (x.state === 'disabled' ? 'Turn on' : 'Turn off') },
};

const TITLES: Record<string, string> = { status: 'Status', mcp: 'MCP servers', context: 'Context', usage: 'Usage', cost: 'Usage', recap: 'Recap' };

function CommandPopup({ thread, cmd, anchor, onClose }: { thread: string; cmd: string; anchor: HTMLElement; onClose(): void }) {
  const ref = useRef<HTMLElement>(null), body = useRef<HTMLDivElement>(null);
  const [got, setGot] = useState<{ info?: CommandInfo; error?: string }>({});
  // asked again after an MCP action; `again` restarts the polling
  const [again, setAgain] = useState(0);
  useEffect(() => {
    // an answer still settling (MCP servers connecting) is asked for again until it settles, for up to a minute
    let live = true, timer = 0, tries = 0;
    const ask = () => api.chat.info(thread, cmd).then(info => {
      if (!live) return;
      setGot({ info });
      if (info.settling && ++tries < 60) timer = window.setTimeout(ask, 1000);
    }, e => live && setGot(was => (was.info ? was : { error: errText(e) })));
    void ask();
    return () => { live = false; clearTimeout(timer); };
  }, [thread, cmd, again]);

  // /mcp: the cursor's server, the one open (its details), and the ones an action is running on
  const servers = got.info?.servers;
  const [cur, setCur] = useState(0), [open, setOpen] = useState<string | null>(null), [busy, setBusy] = useState<Set<string>>(new Set());
  const shown = servers?.find(x => x.name === open);
  const act = (x: McpServer, a: McpAction) => {
    if (!x.can.includes(a) || busy.has(x.name)) return;
    setBusy(b => new Set(b).add(x.name));
    api.chat.mcp(thread, x.name, a)
      .then(r => { if (r.open) void api.app.openExternal(r.open); }, e => toast(errText(e), { icon: 'alert' }))
      .finally(() => { setBusy(b => { const n = new Set(b); n.delete(x.name); return n; }); setAgain(n => n + 1); });
  };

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
  }, [got, open]); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = () => { if (!got.info) return; yank(infoText(got.info)); toast('Copied', { icon: 'copy' }); };
  const g = useRef(false);
  useDialogSurface({
    onEsc: () => { if (shown) setOpen(null); else onClose(); },
    key: k => {
      const b = body.current, was = g.current; g.current = false;
      if (servers?.length && !shown) {
        const x = servers[Math.min(cur, servers.length - 1)], go = (i: number) => { setCur(Math.max(0, Math.min(servers.length - 1, i))); return true; };
        if (k === 'j' || k === 'down') return go(cur + 1);
        if (k === 'k' || k === 'up') return go(cur - 1);
        if (k === 'G' || k === 'end') return go(servers.length - 1);
        if (k === 'home' || (k === 'g' && was)) return go(0);
        if (k === 'g') { g.current = true; return true; }
        if (k === 'enter' || k === 'l' || k === 'right') { setOpen(x.name); return true; }
        const a = (Object.keys(MCP_ACTIONS) as McpAction[]).find(n => MCP_ACTIONS[n].key === k);
        if (a) { act(x, a); return true; }
      }
      if (shown) {
        if (k === 'h' || k === 'left') { setOpen(null); return true; }
        const a = (Object.keys(MCP_ACTIONS) as McpAction[]).find(n => MCP_ACTIONS[n].key === k);
        if (a) { act(shown, a); return true; }
      }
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
      <div className="ci-h">
        {shown ? <span className="ci-back"><IconButton small icon="chev" className="flip" label="Back" keys="h" onClick={() => setOpen(null)} />{shown.name}</span> : <span>{title}</span>}
        {shown ? <McpActions x={shown} busy={busy.has(shown.name)} act={act} /> : info && <IconButton small icon="copy" label="Copy" onClick={copy} />}
      </div>
      <div className="ci-b" ref={body} tabIndex={-1}>
        {got.error ? <div className="ci-note">{got.error}</div>
          : shown ? <McpDetails x={shown} busy={busy.has(shown.name)} />
          : servers?.length ? <ul className="ci-mcp" role="listbox" aria-label={title}>{servers.map((x, i) => (
            <li key={x.name} role="option" aria-selected={i === cur} className={cx('mi', i === cur && 'sel', x.state === 'disabled' && 'dim')} onMouseMove={() => i !== cur && setCur(i)} onClick={() => setOpen(x.name)}>
              <McpDot x={x} busy={busy.has(x.name)} />
              <span className="mn">{x.name}</span>
              <span className="mh">{busy.has(x.name) ? 'Working…' : mcpLine(x)}</span>
              <McpActions x={x} busy={busy.has(x.name)} act={act} />
              <Icon name="chev" className="mr" />
            </li>))}</ul>
          : !info ? <div className="ci-note">Loading…</div>
            : info.rows?.length || info.limits?.length ? <>
              {!!info.rows?.length && <dl className="ci-rows">{info.rows.map(([k, v, tone], i) => <div key={i}><dt>{k}</dt><dd>{tone && <i className={cx('dot', tone)} />}{v}</dd></div>)}</dl>}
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

const errText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function McpDot({ x, busy }: { x: McpServer; busy: boolean }) {
  return <i className={cx('dot', busy ? 'wait' : MCP_STATE[x.state].tone)} aria-hidden="true" />;
}

/** A server's actions: on the row (shown on hover and under the cursor) and in its details' header. */
function McpActions({ x, busy, act }: { x: McpServer; busy: boolean; act(x: McpServer, a: McpAction): void }) {
  if (!x.can.length) return null;
  return (
    <span className="wact" onClick={e => e.stopPropagation()}>
      {(['login', 'reconnect', 'toggle'] as McpAction[]).filter(a => x.can.includes(a)).map(a => (
        <IconButton key={a} small icon={MCP_ACTIONS[a].icon} label={MCP_ACTIONS[a].label(x)} keys={MCP_ACTIONS[a].key} disabled={busy} onClick={() => act(x, a)} />
      ))}
    </span>
  );
}

/** One server: where it comes from, its state (the whole error), and its tools with what each does. */
function McpDetails({ x, busy }: { x: McpServer; busy: boolean }) {
  return <>
    <dl className="ci-rows">
      <div><dt>Status</dt><dd><McpDot x={x} busy={busy} />{busy ? 'Working…' : MCP_STATE[x.state].label}</dd></div>
      {x.source && <div><dt>Source</dt><dd>{x.source}</dd></div>}
      {x.target && <div><dt>{/^https?:/.test(x.target) ? 'URL' : 'Command'}</dt><dd className="mono">{x.target}</dd></div>}
      {x.error && <div><dt>Error</dt><dd className="err">{x.error}</dd></div>}
      {x.state === 'needs-auth' && !x.can.includes('login') && <div><dt /><dd className="hint">Sign in from the terminal view with /mcp</dd></div>}
    </dl>
    {x.tools.length > 0 && <>
      <div className="ci-sh">Tools <em>{x.tools.length}</em></div>
      <ul className="ci-tools">{x.tools.map(t => <li key={t.name}><b>{t.name}</b>{t.description && <span>{t.description}</span>}</li>)}</ul>
    </>}
  </>;
}
