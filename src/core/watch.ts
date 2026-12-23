// Open files are watched, so an edit made outside Skein (an agent's, another editor's) shows in the file view.
// The renderer names the files it has open on each machine (fs.watch); a change says which ones (fs.changed), and
// the renderer reads them again and decides what to do with unsaved text (views/tools/buffers.ts).
// - This computer: fs.watch on each file's folder, not the file, so a write that replaces the file (write to a temp
//   file, then rename over it, as editors and agents do) is still seen.
// - SSH: one ssh process per machine runs a small sh loop that checksums the files each second and prints when that
//   changes. POSIX sh + cksum, so it needs nothing installed there, and one connection even on Windows (no mux).
//   It prints a newline each second too: once the connection is gone, the write fails and the loop ends.
import { spawn, type ChildProcess } from 'node:child_process';
import { watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Machine } from '../shared/types';
import { sshBase, sshBin, sshEnv } from './exec';
import { expandLocal } from './files';
import { sq } from './shell';

const SETTLE = 120;   // ms: one save is often several events (truncate, write, rename)

/** The sh loop for an SSH machine: one line per file, in order, "crc size" (empty when the file is not there).
 *  Pure, for tests. `~/` paths stay unquoted at the front so the shell expands them. */
export function remoteScript(paths: string[]): string {
  const args = paths.map(p => (p.startsWith('~/') ? '~/' + sq(p.slice(2)) : sq(p))).join(' ');
  return `p=; while :; do c=; for f in ${args}; do c="$c$(cksum 2>/dev/null < "$f")\n"; done; ` +
    `if [ "$c" != "$p" ]; then printf '\\001%s\\002\\n' "$c" || exit; p=$c; else echo || exit; fi; sleep 1; done`;
}

/** The paths whose line differs between two blocks (a file that went or came counts). Pure, for tests. */
export function changedSums(before: string, now: string, paths: string[]): string[] {
  const a = before.split('\n'), b = now.split('\n');
  return paths.filter((_, i) => (a[i] ?? '') !== (b[i] ?? ''));
}

export class Watcher {
  private local = new Map<string, { w: FSWatcher; files: Map<string, string> }>();   // folder → watcher, name → path asked
  private remote = new Map<string, { paths: string[]; p?: ChildProcess; retry?: ReturnType<typeof setTimeout>; fails: number }>();
  private pending = new Map<string, Set<string>>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private machine: (id: string) => Machine, private onChange: (machine: string, paths: string[]) => void) {}

  /** Watch exactly these files on a machine (the earlier list is replaced). [] stops watching there. */
  set(machineId: string, paths: string[]) {
    if (!paths.length && machineId !== 'local') { this.stopRemote(machineId); return; }   // the machine may be removed already
    const m = this.machine(machineId);
    if (!m.ssh) this.setLocal(machineId, [...new Set(paths)]);
    else this.setRemote(m, [...new Set(paths)].sort());
  }

  /** An SSH machine is back: watch its files again now rather than at the next retry. */
  up(machineId: string) {
    const r = this.remote.get(machineId);
    if (r && !r.p) { if (r.retry) clearTimeout(r.retry); r.fails = 0; this.startRemote(this.machine(machineId)); }
  }

  dispose() {
    for (const { w } of this.local.values()) w.close();
    this.local.clear();
    for (const id of [...this.remote.keys()]) this.stopRemote(id);
    if (this.timer) clearTimeout(this.timer);
  }

  private tell(machine: string, path: string) {
    let s = this.pending.get(machine); if (!s) this.pending.set(machine, (s = new Set()));
    s.add(path);
    this.timer ??= setTimeout(() => {
      this.timer = null;
      const all = [...this.pending]; this.pending.clear();
      for (const [m, ps] of all) this.onChange(m, [...ps]);
    }, SETTLE);
  }

  // ---------------- this computer ----------------
  private setLocal(machineId: string, paths: string[]) {
    const want = new Map<string, Map<string, string>>();
    for (const p of paths) {
      const full = expandLocal(p), dir = dirname(full);
      let f = want.get(dir); if (!f) want.set(dir, (f = new Map()));
      f.set(basename(full), p);
    }
    for (const [dir, x] of this.local) if (!want.has(dir)) { x.w.close(); this.local.delete(dir); }
    for (const [dir, files] of want) {
      const had = this.local.get(dir);
      if (had) { had.files = files; continue; }
      try {
        const entry = { w: null as unknown as FSWatcher, files };
        entry.w = watch(dir, { persistent: false }, (_ev, name) => {
          const n = name == null ? null : String(name);
          // no name (some platforms): any watched file in the folder may have changed
          if (n == null) { for (const p of entry.files.values()) this.tell(machineId, p); return; }
          const p = entry.files.get(n) ?? (process.platform === 'win32' ? [...entry.files].find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1] : undefined);
          if (p) this.tell(machineId, p);
        });
        entry.w.on('error', () => { entry.w.close(); if (this.local.get(dir) === entry) this.local.delete(dir); });
        this.local.set(dir, entry);
      } catch { /* the folder is gone or unreadable: the renderer still reads again on focus */ }
    }
  }

  // ---------------- SSH ----------------
  private setRemote(m: Machine, paths: string[]) {
    const r = this.remote.get(m.id);
    if (r && r.paths.join('\0') === paths.join('\0')) return;
    this.stopRemote(m.id);
    if (!paths.length) return;
    this.remote.set(m.id, { paths, fails: 0 });
    this.startRemote(m);
  }

  private startRemote(m: Machine) {
    const r = this.remote.get(m.id); if (!r) return;
    const p = spawn(sshBin(), [...sshBase(m), 'sh -s'], { windowsHide: true, env: sshEnv(m), stdio: ['pipe', 'pipe', 'ignore'] });
    r.p = p;
    p.on('error', () => {});
    p.stdin?.on('error', () => {});
    p.stdin?.end(remoteScript(r.paths) + '\n');
    let buf = '', last: string | null = null;
    p.stdout?.setEncoding('utf8');
    p.stdout?.on('data', (d: string) => {
      r.fails = 0;
      buf += d;
      let a: number, b: number;
      while ((a = buf.indexOf('\u0001')) >= 0 && (b = buf.indexOf('\u0002', a)) > a) {
        const now = buf.slice(a + 1, b);
        buf = buf.slice(b + 1);
        // the first block is where the files are now: the renderer read them as it opened them
        if (last != null) for (const path of changedSums(last, now, r.paths)) this.tell(m.id, path);
        last = now;
      }
      if (buf.indexOf('\u0001') < 0) buf = '';
    });
    p.on('exit', () => {
      if (this.remote.get(m.id) !== r || r.p !== p) return;
      r.p = undefined;
      // the link dropped or the machine is away: try again, slower each time (up() restarts it when the machine is back)
      r.retry = setTimeout(() => this.startRemote(m), Math.min(60, 5 * 2 ** r.fails++) * 1000);
      // what changed while nobody watched: the renderer reads its files again
      for (const path of r.paths) this.tell(m.id, path);
    });
  }

  private stopRemote(id: string) {
    const r = this.remote.get(id); if (!r) return;
    this.remote.delete(id);
    if (r.retry) clearTimeout(r.retry);
    r.p?.kill();
  }
}
