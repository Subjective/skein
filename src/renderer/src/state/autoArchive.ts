// Auto-archive (Settings > General): threads with no activity for the days you set go to Archived, with one Undo.
import { ARCHIVE_DAYS, idleThreads } from '@shared/autoArchive';
import { archiveThreads, discover } from './actions';
import { allTabs } from './layout';
import { machine, S } from './store';

export const archiveDays = () => S.settings.archiveDays ?? ARCHIVE_DAYS;

/** The threads due now, on machines that can be asked about them. */
function due() {
  if (!S.settings.autoArchive) return [];
  const open = new Set(S.workspaces.flatMap(w => allTabs(w).flatMap(({ tab }) => tab.thread ?? [])));
  return idleThreads(S.threads, archiveDays(), open).filter(t => machine(t.machine)?.link === 'up');
}
/** An open menu or dialog, or a toast (its Undo would be lost to ours): not now, the next look will do. */
const inTheWay = () => S.layers.length > 0 || S.toasts.length > 0;

const RETRY = 5 * 60_000;
const failed = new Map<string, number>();
let looking = false;
/** Archive what is due. Its machine's sessions are read first: a thread you went on with outside Skein isn't idle. */
export async function archiveIdle() {
  if (looking || inTheWay()) return;
  const ask = [...new Set(due().map(t => t.machine))].filter(m => Date.now() - (failed.get(m) ?? 0) > RETRY);
  if (!ask.length) return;
  looking = true;
  try {
    const looked = new Set<string>();
    await Promise.all(ask.map(m => discover(m).then(() => { looked.add(m); }, () => { failed.set(m, Date.now()); })));
    const ids = due().filter(t => looked.has(t.machine)).map(t => t.id), days = archiveDays();
    if (!ids.length || inTheWay()) return;
    archiveThreads(ids, `Archived ${ids.length === 1 ? '1 thread' : `${ids.length} threads`} idle for ${days === 1 ? 'a day' : `${days} days`}`);
  } finally { looking = false; }
}
