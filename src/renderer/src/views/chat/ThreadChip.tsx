// A thread named by a skein://thread/<id> link (shared/skein), drawn as a chip: harness mark, title, the machine when it
// isn't this one, and its live state (the sidebar's glyphs: spinner, shield = needs you, blue dot = finished and
// unread, alert = failed, none = idle). Click or enter opens the thread.
import * as A from '../../state/actions';
import { S, useApp } from '../../state/store';
import { cx, Dot, Icon, Spinner } from '../../ui/primitives';

export function StateGlyph({ id }: { id: string }) {
  const t = S.threads.find(x => x.id === id);
  switch (t?.status) {
    case 'running': return <Spinner />;
    case 'unread': return <Dot color="blue" label="Finished, unread" />;
    case 'wait': return <span className="thread-state" role="img" aria-label="Needs you" title="Needs you"><Icon name="shield" /></span>;
    case 'error': return <span className="thread-state" role="img" aria-label="Turn failed" title="Turn failed"><Icon name="alert" /></span>;
    default: return null;
  }
}

/** A pill (a reply's link to a thread); `plain` without its box (a step row, a From line). The title is the thread's
 *  own, live, so an old reply shows what the thread is called and how it stands now. */
export function ThreadChip({ id, label, plain }: { id: string; label?: string; plain?: boolean }) {
  useApp();
  const t = S.threads.find(x => x.id === id);
  const m = t && S.machines.find(x => x.id === t.machine);
  if (!t) return <span className="tchip gone"><Icon name="chat" /><span className="tt">{label ?? 'Thread'}</span></span>;
  return (
    <button type="button" className={cx('tchip', plain && 'plain')} data-thread={id} title={`${t.title} · ${m?.name ?? t.machine} ${t.dir}`}
      onClick={e => { e.stopPropagation(); A.openThread(id); }}>
      <Icon name={t.harness} size="hm" />
      <span className="tt">{t.title}</span>
      {m?.ssh && <span className="tm"><Icon name="host" />{m.name}</span>}
      <StateGlyph id={id} />
    </button>
  );
}
