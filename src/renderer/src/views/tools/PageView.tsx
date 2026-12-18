// A Page tab: an HTML file shown as a page and nothing else, full bleed: no path bar, no Preview / Source switch. Its
// tab takes the page's <title>, and it reopens with the layout like any tab. The page is the same as an HTML file's
// Preview (HtmlView): the same sandbox, the same keys, the same skein bridge. It follows the file on disk: a thread
// that rewrites the page sees it redrawn. g p opens the file itself (its source) beside it.
import { useEffect } from 'react';
import { api } from '../../api';
import type { Tab } from '../../state/layout';
import { update, useApp } from '../../state/store';
import { Icon } from '../../ui/primitives';
import { docs, fileKey, fromDisk, recheck, watchKey } from './buffers';
import { HtmlView } from './HtmlView';
import { openFile } from './open';
import { ctxOf } from './repo';

export function PageView({ t, focused }: { t: Tab; focused: boolean }) {
  useApp();
  const ctx = ctxOf(t), path = t.path || '', key = fileKey(ctx.machine, ctx.dir, path);
  useEffect(() => watchKey(key), [key]);
  useEffect(() => {
    const d = docs.get(key);
    if (d?.disk != null) { void recheck(key); return; }
    const doc = d ?? { gen: 0 };
    doc.loading = true; doc.err = undefined;
    docs.set(key, doc);
    const at = ctx.dir.replace(/[\\/]+$/, '') + '/' + path;
    api.fs.read(ctx.machine, at).then(raw => { doc.disk = fromDisk(raw).text; }, e => { doc.err = e instanceof Error ? e.message : String(e); })
      .finally(() => { doc.loading = false; update(); });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const doc = docs.get(key);
  if (doc?.disk == null) {
    return <div className="page-v"><div className="r-empty">{doc?.err ? <><Icon name="alert" size="xl" /><span>{`Couldn't open ${path}: ${doc.err}`}</span></> : <span className="dim">Loading…</span>}</div></div>;
  }
  return (
    <div className="page-v">
      <HtmlView tabId={t.id} focused={focused} ctx={ctx} path={path} text={doc.disk}
        onSource={() => openFile(ctx, path, { from: t, split: true })} onSave={() => {}}
        onTitle={title => { if (title && title !== t.title) update(() => { t.title = title; }); }} />
    </div>
  );
}
