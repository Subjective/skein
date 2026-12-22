// Messages sent while a turn runs wait here, stacked on the composer's top edge, each for a turn of its own.
// A row: its text, then Steer (send it into the running turn now), edit and delete. The pointer drags a row by its
// grip to reorder.
// Keys (a List, VIM-MODEL rule 16 for the row's buttons): k from the composer's first line lands on the last row;
// j / k move, j past the last row goes back to the composer and k past the first reads the thread. On a row h / l move
// a ring over its buttons and enter / space press the ringed one (Steer first); s steers, x / dd delete, e / i / c
// edit it in the composer (VIEWS: ChatView; its row stays lit with a pencil and Cancel), K / J move it up / down, r resumes a paused queue.
// Messages from other threads that wait together are one batch (shared/deliver): one row, "N messages" with the
// senders' pills, that o (or its chevron) opens into a row per message; j / k step through those too, and x / dd on
// one drops just it. m merges a row of thread messages into the one above, M splits a batch back into rows.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Queued } from '@shared/types';
import { registerTab } from '../../input/surfaces';
import { Button, cx, Icon, IconButton } from '../../ui/primitives';
import { animate, MOTION } from '../../ui/motion';
import { ThreadChip } from './ThreadChip';
import { joinFrom, splitFrom, type FromPart } from '@shared/skein';
import { fromText } from '@shared/skein';

export interface QueueTrayProps {
  tabId: string;
  items: Queued[];
  /** Messages sent into the running turn, until the agent reads them (ThreadMeta.steers): over the queue, with
   *  nothing to do on them. */
  steers?: Queued[];
  paused?: boolean;
  /** The row with the keys, or null when the composer or the reader has them. */
  cursor: number | null;
  onCursor(i: number | null): void;
  /** j past the last row (back to the composer), k past the first (the thread above). */
  onLeaveDown(): void;
  onLeaveUp(): void;
  /** A turn runs, so Steer sends into it (else it starts the next turn). */
  running: boolean;
  onSteer(id: string): void;
  onDrop(id: string): void;
  /** Saves an edit; the hold on it ends once the new text is in (the caller lets it go). */
  /** The row whose text is in the composer for editing (it is held meanwhile), or null. */
  editing: string | null;
  /** Edit this one in the composer; cancel that edit. */
  onEdit(id: string): void;
  onCancelEdit(): void;
  onOrder(ids: string[]): void;
  onResume(): void;
  /** Replace a queued message's text (merging a batch, dropping one message of it). */
  onRewrite(id: string, text: string): void;
  /** Split a batch into one queued message each. */
  onSplit(id: string): void;
}

const partText = (p: FromPart) => fromText(p.thread, p.title, p.text);

/** The tray with no rows (its border and padding, mostly tucked under the composer): a new tray grows from there. */
const shell = (el: HTMLElement) => { const s = getComputedStyle(el); return parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop) + parseFloat(s.paddingBottom); };

/** A waiting message on one line: its words; one from another thread leads with who sent it; a batch shows how many. */
function Words({ m }: { m: Queued }) {
  const parts = splitFrom(m.text), from = parts?.length === 1 ? parts[0] : null, batch = parts && parts.length > 1 ? parts : null;
  if (batch) return <>
    <span className="qcount">{batch.length} messages</span>
    <span className="qsenders">{[...new Set(batch.map(x => x.thread))].map(id => <span key={id} className="qfrom"><ThreadChip id={id} /></span>)}</span>
  </>;
  const text = from ? from.text : m.text;
  return <>
    {from && <span className="qfrom"><ThreadChip id={from.thread} /></span>}
    <span className="qtext" title={text}>{text.replace(/\s+/g, ' ')}</span>
  </>;
}
const Images = ({ m }: { m: Queued }) => (m.images?.length ? <span className="qimgs">{m.images.slice(0, 3).map((src, j) => <img key={j} src={src} alt="" />)}</span> : null);

export function QueueTray(p: QueueTrayProps) {
  const box = useRef<HTMLDivElement>(null);
  const [ring, setRing] = useState(0);
  // the batches opened into their messages, and the message of the cursor's batch the keys are on (null: the row)
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [sub, setSub] = useState<number | null>(null);
  const toggle = (id: string) => setOpen(o => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const props = useRef(p); props.current = p;
  const openNow = useRef(open); openNow.current = open;
  const subNow = useRef(sub); subNow.current = sub;
  const pend = useRef('');

  const order = (from: number, to: number) => {
    const ids = props.current.items.map(x => x.id), [id] = ids.splice(from, 1);
    ids.splice(Math.max(0, Math.min(ids.length, to)), 0, id);
    props.current.onOrder(ids);
  };

  // the row with the keys stays in view
  useLayoutEffect(() => {
    if (p.cursor == null) return;
    box.current?.querySelectorAll<HTMLElement>('.qrow')[p.cursor]?.scrollIntoView({ block: 'nearest' });
  }, [p.cursor]);
  // A new row slides up out of the composer: the tray's height eases from what it was (or from the part tucked under
  // the composer) to its new height, and the tray clips its rows meanwhile. Moving the rows instead (a transform)
  // overflowed the scrolling rows for a few frames, which flashed their scrollbar. Past the rows' max height the
  // tray stops growing and the rows scroll to the new one instead.
  const seen = useRef(new Set(p.items.map(x => x.id)));
  const was = useRef(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) { was.current = 0; return; }
    const rows = el.querySelector<HTMLElement>('.qrows');
    let fresh = false;
    for (const r of rows?.querySelectorAll<HTMLElement>('.qrow') ?? []) {
      if (seen.current.has(r.dataset.id!)) continue;
      seen.current.add(r.dataset.id!); fresh = true;
      animate(r, [{ opacity: 0 }, { opacity: 1 }], MOTION.base);
    }
    if (fresh && rows && p.cursor == null) rows.scrollTop = rows.scrollHeight;
    const from = was.current || shell(el), to = el.offsetHeight;
    was.current = to;
    if (from !== to) animate(el, [{ height: `${from}px` }, { height: `${to}px` }], MOTION.base);
  }, [p.items, p.steers, p.paused]); // eslint-disable-line react-hooks/exhaustive-deps

  const startEdit = (id: string) => props.current.onEdit(id);
  const editing = p.editing;

  // the keys, while a row has them
  const on = p.cursor != null;
  useEffect(() => {
    if (!on) return;
    return registerTab(p.tabId, {
      kind: 'list',
      mode: () => 'NORMAL',
      key: k => {
        const q = props.current, i = q.cursor ?? 0, it = q.items[i];
        if (!it) return false;
        const pending = pend.current; pend.current = '';
        // the one being edited in the composer: e goes back to it; steer and delete wait for the edit to end
        if (it.id === q.editing && /^[sxd]$/.test(k)) return true;
        const btns = () => [...(box.current?.querySelectorAll<HTMLButtonElement>('.qrow')[i]?.querySelectorAll<HTMLButtonElement>('.qact button') ?? [])];
        const parts = splitFrom(it.text), shown = (x: Queued | undefined) => (x && openNow.current.has(x.id) ? splitFrom(x.text)?.length ?? 0 : 0);
        const n = parts && parts.length > 1 ? shown(it) : 0, at = subNow.current;
        // on one message of an open batch: x / dd drop it, the rest of the keys act on its batch
        if (at != null && parts && (k === 'x' || (k === 'd' && pending === 'd'))) {
          const rest = parts.filter((_, j) => j !== at);
          q.onRewrite(it.id, joinFrom(rest.map(partText)));
          setSub(rest.length > 1 ? Math.min(at, rest.length - 1) : null);
          return true;
        }
        switch (k) {
          case 'j': case 'down':
            if (n && (at ?? -1) < n - 1) { setSub((at ?? -1) + 1); return true; }
            if (i >= q.items.length - 1) q.onLeaveDown(); else { q.onCursor(i + 1); setSub(null); setRing(0); } return true;
          case 'k': case 'up':
            if (at != null) { setSub(at ? at - 1 : null); return true; }
            if (i <= 0) q.onLeaveUp(); else { const up = shown(q.items[i - 1]); q.onCursor(i - 1); setSub(up > 1 ? up - 1 : null); setRing(0); } return true;
          case 'o': case 'z': if (parts && parts.length > 1) { toggle(it.id); setSub(null); } return true;
          case 'm': {
            const above = q.items[i - 1];
            if (!parts || !above || !splitFrom(above.text) || above.id === q.editing || it.images?.length || above.images?.length) return true;
            q.onRewrite(above.id, joinFrom([above.text, it.text])); q.onDrop(it.id); q.onCursor(i - 1); setSub(null);
            return true;
          }
          case 'M': if (parts && parts.length > 1) { q.onSplit(it.id); setSub(null); } return true;
          case 'g': if (pending === 'g') { q.onCursor(0); return true; } pend.current = 'g'; return true;
          case 'G': q.onCursor(q.items.length - 1); return true;
          case 'h': case 'left': setRing(r => Math.max(0, r - 1)); return true;
          case 'l': case 'right': setRing(r => Math.min(btns().length - 1, r + 1)); return true;
          case 'enter': case 'space': btns()[ring]?.click(); return true;
          case 's': q.onSteer(it.id); return true;
          case 'x': q.onDrop(it.id); return true;
          case 'd': if (pending === 'd') { q.onDrop(it.id); return true; } pend.current = 'd'; return true;
          case 'e': case 'i': case 'a': case 'c': startEdit(it.id); return true;
          case 'K': if (i > 0) { order(i, i - 1); q.onCursor(i - 1); } return true;
          case 'J': if (i < q.items.length - 1) { order(i, i + 1); q.onCursor(i + 1); } return true;
          case 'r': if (q.paused) { q.onResume(); return true; } return false;
          case 'esc': q.onLeaveDown(); return true;
          default: return false;
        }
      },
    });
  }, [on, p.tabId, ring]); // eslint-disable-line react-hooks/exhaustive-deps
  // the cursor leaving the tray, or its row, leaves the batch's messages too
  useEffect(() => { setSub(null); }, [p.cursor]);

  const steers = p.steers ?? [];
  if (!p.items.length && !steers.length) return null;
  return (
    <div ref={box} className={cx('qtray', p.cursor != null && 'kb')} role="list" aria-label={[steers.length && `${steers.length} steering`, p.items.length && `${p.items.length} queued`].filter(Boolean).join(', ')}>
      {steers.map(m => (
        <div key={m.id} role="listitem" className="qwait" title="The agent reads it at its next step">
          <Icon name="steer" className="qic" /><Words m={m} /><Images m={m} /><span className="qstate shine">Steering</span>
        </div>
      ))}
      {p.paused && (
        <div className="qhead"><Icon name="clock" /><span>Queue paused after stop</span><span className="sp" />
          <Button small variant="ghost" title="Start the next one · r" onClick={p.onResume}>Resume</Button></div>
      )}
      <div className="qrows">
        {p.items.map((it, i) => {
          const cur = p.cursor === i;
          // a batch of messages from other threads opens into one row each
          const parts = splitFrom(it.text), batch = parts && parts.length > 1 ? parts : null;
          const isOpen = !!batch && open.has(it.id);
          return (<div key={it.id} className={cx('qitem', batch && 'batch', isOpen && 'open')}>
            {(
            <div data-id={it.id} role="listitem" className={cx('qrow', cur && sub == null && 'cur', editing === it.id && 'editing', drag?.id === it.id && 'dragging', drag && drag.id !== it.id && drag.over === i && 'over')}
              draggable={editing !== it.id}
              onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-skein-queued', it.id); setDrag({ id: it.id, over: i }); }}
              onDragOver={e => { if (!drag) return; e.preventDefault(); if (drag.over !== i) setDrag({ ...drag, over: i }); }}
              onDrop={e => { e.preventDefault(); if (drag) order(p.items.findIndex(x => x.id === drag.id), i); setDrag(null); }}
              onDragEnd={() => setDrag(null)}
              onMouseDown={e => { if (!(e.target as Element).closest('button, textarea')) p.onCursor(i); }}
              onDoubleClick={() => startEdit(it.id)}>
              <span className="qgrip" aria-hidden="true"><Icon name="grip" /></span>
              <Icon name={editing === it.id ? 'pencil' : parts ? 'up' : 'queue'} className="qic" />
              <Words m={it} />
              {batch && <button type="button" className={cx('qopen', isOpen && 'on')} aria-label={isOpen ? 'Fold the messages' : 'Show the messages'} title={`${isOpen ? 'Fold' : 'Show'} the messages · o`} aria-expanded={isOpen} onClick={() => toggle(it.id)}><Icon name="chev" /></button>}
              <Images m={it} />
              {editing === it.id ? (
                <span className="qact on">
                  <button type="button" className={cx('qsteer', cur && ring === 0 && 'rng')} title="Keep it as it was · esc" onClick={p.onCancelEdit}>Cancel</button></span>
              ) : (
                <span className={cx('qact', cur && 'on')}>
                  <button type="button" className={cx('qsteer', cur && ring === 0 && 'rng')} title={p.running ? 'Send into the running turn now · s' : 'Send now · s'} onClick={() => p.onSteer(it.id)}>
                    <Icon name="steer" />{p.running ? 'Steer' : 'Send now'}</button>
                  <IconButton icon="pencil" label="Edit" keys="e" className={cx(cur && ring === 1 && 'rng')} onClick={() => startEdit(it.id)} />
                  <IconButton icon="trash" label="Delete" keys="x" className={cx(cur && ring === 2 && 'rng')} onClick={() => p.onDrop(it.id)} />
                </span>
              )}
            </div>
            )}
            {isOpen && batch.map((x, j) => (
              <div key={j} className={cx('qpart', cur && sub === j && 'cur')} onMouseDown={e => { if (!(e.target as Element).closest('button')) { p.onCursor(i); setTimeout(() => setSub(j)); } }}>
                <span className="qfrom"><ThreadChip id={x.thread} /></span>
                <span className="qtext" title={x.text}>{x.text.replace(/\s+/g, ' ')}</span>
                <span className={cx('qact', cur && sub === j && 'on')}>
                  <IconButton icon="trash" label="Delete this message" keys="x" onClick={() => p.onRewrite(it.id, joinFrom(batch.filter((_, k) => k !== j).map(partText)))} /></span>
              </div>
            ))}
          </div>);
        })}
      </div>
    </div>
  );
}
