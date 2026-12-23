// Open files' text: what was read from disk and what is typed but not saved yet, by machine + folder + path, so two
// tabs on one file share it. Unsaved text outlives its tab only until the close prompt (shell/unsaved.tsx) answers;
// the main process is told how many files are unsaved, so closing the window or quitting asks first.
// The vimrc is one of these files: saving it applies it (writeVimrc).
// Open files are watched (core/watch.ts), and read again when one changes on disk, as VS Code does: with no unsaved
// text the view just shows the new text; with unsaved text that text stays, the file is marked changed on disk
// (Doc.newer), and saving asks first (shell/conflict.tsx: compare, overwrite or revert) rather than writing over it.
import { api } from '../../api';
import { parseVimrc } from '../../input/keymap';
import { allTabs, type Tab } from '../../state/layout';
import { S, toast, update } from '../../state/store';
import { baseName } from './highlight';
import { ctxOf, join, refreshNow } from './repo';
import { fileNav } from './open';

/** `disk`: the file's text as last read or saved, what unsaved text was typed over. `newer`: the file's text now,
 *  when it changed on disk under unsaved text (cleared once that is saved, reverted or the same again). */
export interface Doc { disk?: string; newer?: string; eol?: '\r\n'; err?: string; binary?: boolean; gen: number; base?: string | null; baseGen?: number; loading?: boolean }
export const docs = new Map<string, Doc>();
const bufs = new Map<string, string>();

/** Text as the editor holds it: CodeMirror keeps every line break as \n, so a CRLF file (Windows) is held with \n
 *  and written back with \r\n. Comparing raw CRLF text with the editor's left an edit-then-undo "unsaved" for good. */
export function fromDisk(text: string): { text: string; eol?: '\r\n' } {
  const i = text.indexOf('\n');
  return i > 0 && text[i - 1] === '\r' ? { text: text.replace(/\r\n/g, '\n'), eol: '\r\n' } : { text };
}
const toDisk = (text: string, d?: Doc) => (d?.eol ? text.replace(/\n/g, d.eol) : text);

export const fileKey = (machine: string, dir: string, path: string) => `${machine}\u0000${dir}\u0000${path}`;
const parts = (key: string) => { const [machine, dir, path] = key.split('\u0000'); return { machine, dir, path }; };

export const bufText = (key: string) => bufs.get(key);
export const isDirty = (key: string) => bufs.has(key) && bufs.get(key) !== docs.get(key)?.disk;

let told = -1;
/** Tell the main process how many files are unsaved, when that changes (an edit, a save, a file read again). */
export function tell() {
  const n = dirtyKeys().length;
  if (n === told) return;
  told = n;
  api.app.unsaved(n);
}
/** Typed text: the same as on disk is no longer unsaved. */
export function setBuf(key: string, text: string) { if (text === docs.get(key)?.disk) bufs.delete(key); else bufs.set(key, text); tell(); }
/** Let unsaved text go: the file as it is on disk shows. */
export function dropBuf(key: string) {
  bufs.delete(key);
  const d = docs.get(key); if (d?.newer != null) { d.disk = d.newer; d.newer = undefined; }
  tell();
}

/** Every file with unsaved text. */
export const dirtyKeys = () => [...bufs.keys()].filter(isDirty);

/** An open file with edits not saved yet: its tab shows a dot after the name. */
export function fileDirty(t: Tab): boolean {
  const c = ctxOf(t);
  return isDirty(fileKey(c.machine, c.dir, t.path || ''));
}

/** The file changed on disk under unsaved text: what saving it should do (shell/conflict.tsx asks). */
export type Conflict = 'overwrite' | 'revert' | 'compare' | 'cancel';
let askConflict: (key: string, compare: boolean) => Promise<Conflict> = async () => 'cancel';
export const setConflictAsk = (f: typeof askConflict) => { askConflict = f; };

/** Write a file's unsaved text. false (and a toast saying why) when it could not, or when it changed on disk and
 *  the answer was not to write over it. `compare`: show the two side by side (the file view offers it). `force`:
 *  write over a change on disk without asking (Overwrite, already chosen). */
export function saveKey(key: string, o: SaveOpts = {}): Promise<boolean> {
  const p = (saving.get(key) ?? Promise.resolve()).then(() => write(key, o)).finally(() => { if (saving.get(key) === p) saving.delete(key); });
  saving.set(key, p);
  return p;
}
interface SaveOpts { quiet?: boolean; compare?: () => void; force?: boolean }
/** Saves under way, by file: one at a time, so a second never takes the first's write for someone else's. */
const saving = new Map<string, Promise<boolean>>();
async function write(key: string, o: SaveOpts): Promise<boolean> {
  const now = bufs.get(key);
  if (now == null || !isDirty(key)) { dropBuf(key); return true; }
  const { machine, dir, path } = parts(key);
  try {
    const rc = key === vimrcKey();
    const d = docs.get(key);
    // what is on disk now: a change the watcher has not reported yet counts too
    if (!rc && d && !o.force) {
      const cur = await api.fs.read(machine, join(dir, path)).then(t => fromDisk(t).text, () => undefined);
      if (cur != null && cur !== d.disk && cur !== now) {
        d.newer = cur; update();
        const a = await askConflict(key, !!o.compare);
        if (a === 'revert') { dropBuf(key); update(); return true; }
        if (a === 'compare') { o.compare?.(); return false; }
        if (a === 'cancel') return false;
      }
    }
    if (rc) await writeVimrc(now); else await api.fs.write(machine, join(dir, path), toDisk(now, d));
    if (d) { d.disk = now; d.newer = undefined; }
    // what was typed while the write ran stays, unsaved
    if (bufs.get(key) === now) dropBuf(key); else tell();
    const errs = rc ? parseVimrc(now).errors : [];
    if (errs.length) toast(`Saved ${baseName(path)}. Ignored ${errs[0]}${errs.length > 1 ? ` and ${errs.length - 1} more` : ''}`, { icon: 'alert' });
    else if (!o.quiet) toast(`Saved ${baseName(path)}`, { icon: 'check' });
    void refreshNow(machine, dir);
    update();
    return true;
  } catch (e) {
    toast(`Could not save ${baseName(path)}: ${e instanceof Error ? e.message : e}`, { icon: 'alert' });
    return false;
  }
}

/** The files a tab has been showing (the one on screen and those back in its history). */
function tabKeys(t: Tab, all: boolean): string[] {
  if (t.kind !== 'file') return [];
  const c = ctxOf(t), paths = new Set([t.path || '', ...(all ? fileNav(t).hist.map(h => h.path) : [])]);
  return [...paths].map(p => fileKey(c.machine, c.dir, p));
}

/** Unsaved files that closing these tabs would leave on no tab: a file another open tab shows is not asked about. */
export function unsavedClosing(closing: Tab[]): string[] {
  const ids = new Set(closing.map(t => t.id));
  const kept = new Set(S.workspaces.flatMap(w => allTabs(w)).filter(x => !ids.has(x.tab.id)).flatMap(x => tabKeys(x.tab, false)));
  return [...new Set(closing.flatMap(t => tabKeys(t, true)))].filter(k => isDirty(k) && !kept.has(k));
}

/** What the close prompt shows for a file. */
export const keyLabel = (key: string) => { const { path } = parts(key); return { name: baseName(path), path }; };

// ---------------- changes on disk ----------------
const watched = new Map<string, number>();   // key → open views
const reading = new Map<string, Promise<void>>();

/** Read a file again and take in what changed on disk: no unsaved text, the view shows it; unsaved text stays
 *  and the file is marked changed on disk (Doc.newer). A file that won't read now keeps what it showed. */
export function recheck(key: string): Promise<void> {
  const d = docs.get(key);
  if (!d || d.disk == null || d.loading) return Promise.resolve();
  const ours = saving.get(key); if (ours) return ours.then(() => recheck(key));   // our own write is not someone else's change
  const busy = reading.get(key); if (busy) return busy;
  const { machine, dir, path } = parts(key);
  const p = api.fs.read(machine, join(dir, path)).then(raw => {
    if (raw.slice(0, 8000).includes('\u0000')) return;
    const { text, eol } = fromDisk(raw);
    d.eol = eol;
    if (takeDisk(d, key, text)) { tell(); update(); }
  }, () => {}).finally(() => reading.delete(key));
  reading.set(key, p);
  return p;
}
/** The rule above, on text just read. true when anything changed. Exported for tests. */
export function takeDisk(d: Doc, key: string, text: string): boolean {
  const buf = bufs.get(key);
  if (text === d.disk) { if (d.newer == null) return false; d.newer = undefined; return true; }
  if (buf == null || buf === d.disk || buf === text) { d.disk = text; d.newer = undefined; bufs.delete(key); return true; }
  if (d.newer === text) return false;
  d.newer = text;
  return true;
}

let syncing: ReturnType<typeof setTimeout> | null = null;
const watchTold = new Map<string, string>();
/** Tell main which files are open on each machine (soon, once for a burst of opens and closes). */
function syncWatch() {
  syncing ??= setTimeout(() => {
    syncing = null;
    const by = new Map<string, string[]>();
    for (const k of watched.keys()) { const { machine, dir, path } = parts(k); if (k !== vimrcKey()) by.set(machine, [...(by.get(machine) || []), join(dir, path)]); }
    for (const m of new Set([...by.keys(), ...watchTold.keys()])) {
      const ps = (by.get(m) || []).sort(), sig = ps.join('\u0000');
      if (watchTold.get(m) === sig) continue;
      if (ps.length) watchTold.set(m, sig); else watchTold.delete(m);
      api.fs.watch(m, ps);
    }
  }, 50);
}
/** A view shows this file: watch it until the returned function is called. */
export function watchKey(key: string): () => void {
  watched.set(key, (watched.get(key) || 0) + 1);
  syncWatch();
  return () => { const n = (watched.get(key) || 1) - 1; if (n) watched.set(key, n); else watched.delete(key); syncWatch(); };
}
let listening = false;
/** Start taking in changes main reports (once, at boot). */
export function listenDisk() {
  if (listening) return; listening = true;
  api.on(e => {
    if (e.type !== 'fs.changed') return;
    const hit = new Set(e.paths);
    for (const k of watched.keys()) { const { machine, dir, path } = parts(k); if (machine === e.machine && hit.has(join(dir, path))) void recheck(k); }
  });
}

// ---------------- the vimrc ----------------
/** Where the vimrc is: ~/.config/skein/vimrc on this computer (main/services.ts reads and writes it). */
export const vimrcDir = (home = S.info.home) => home.replace(/[\\/]+$/, '') + '/.config/skein';
export const vimrcKey = () => fileKey('local', vimrcDir(), 'vimrc');

/** Write the vimrc and apply it: the keymap rebuilds from the settings. An open vimrc shows the new text. */
export async function writeVimrc(text: string) {
  const s = await api.app.setSettings({ vimrc: text });
  const d = docs.get(vimrcKey()); if (d) d.disk = s.vimrc;
  tell();
  update(x => { x.settings = s; });
}
