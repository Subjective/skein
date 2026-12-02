// Open files' text: what was read from disk and what is typed but not saved yet, by machine + folder + path, so two
// tabs on one file share it. Unsaved text outlives its tab only until the close prompt (shell/unsaved.tsx) answers;
// the main process is told how many files are unsaved, so closing the window or quitting asks first.
// The vimrc is one of these files: saving it applies it (writeVimrc).
import { api } from '../../api';
import { parseVimrc } from '../../input/keymap';
import { allTabs, type Tab } from '../../state/layout';
import { S, toast, update } from '../../state/store';
import { baseName } from './highlight';
import { ctxOf, join, refreshNow } from './repo';
import { fileNav } from './open';

export interface Doc { disk?: string; err?: string; binary?: boolean; gen: number; base?: string | null; baseGen?: number; loading?: boolean }
export const docs = new Map<string, Doc>();
const bufs = new Map<string, string>();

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
export function dropBuf(key: string) { bufs.delete(key); tell(); }

/** Every file with unsaved text. */
export const dirtyKeys = () => [...bufs.keys()].filter(isDirty);

/** An open file with edits not saved yet: its tab shows a dot after the name. */
export function fileDirty(t: Tab): boolean {
  const c = ctxOf(t);
  return isDirty(fileKey(c.machine, c.dir, t.path || ''));
}

/** Write a file's unsaved text. false (and a toast saying why) when it could not. */
export async function saveKey(key: string, o: { quiet?: boolean } = {}): Promise<boolean> {
  const now = bufs.get(key);
  if (now == null || !isDirty(key)) { dropBuf(key); return true; }
  const { machine, dir, path } = parts(key);
  try {
    const rc = key === vimrcKey();
    if (rc) await writeVimrc(now); else await api.fs.write(machine, join(dir, path), now);
    const d = docs.get(key); if (d) d.disk = now;
    dropBuf(key);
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
