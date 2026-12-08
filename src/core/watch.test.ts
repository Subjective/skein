// Watching open files: on this computer through fs.watch, over SSH through the sh loop (run here by a local sh).
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Machine } from '../shared/types';

vi.mock('./exec', () => ({ sshBin: () => '/bin/sh', sshBase: () => ['-c'], sshEnv: () => process.env }));
const { Watcher, changedSums, remoteScript } = await import('./watch');

const local: Machine = { id: 'local', name: 'This PC', link: 'up', has: [] } as never;
const remote: Machine = { id: 'r', name: 'r', link: 'up', has: [], ssh: { host: 'nowhere' } } as never;
const until = async (f: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await new Promise(r => setTimeout(r, 30)); return f(); };
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

let w: InstanceType<typeof Watcher> | null = null;
afterEach(() => { w?.dispose(); w = null; });
const watcher = (m: Machine) => {
  const seen: string[] = [];
  w = new Watcher(() => m, (_m, ps) => seen.push(...ps));
  return { w, seen };
};

describe('changedSums', () => {
  it('names the files whose line changed, came or went', () => {
    expect(changedSums('1 2\n3 4\n\n', '1 2\n5 4\n7 8\n', ['a', 'b', 'c'])).toEqual(['b', 'c']);
    expect(changedSums('1 2\n', '\n', ['a'])).toEqual(['a']);
  });
});

describe('local files', () => {
  it('sees a write in place and a write that replaces the file, and nothing else in the folder', async () => {
    const d = mkdtempSync(join(tmpdir(), 'skein-watch-')), f = join(d, 'plan.md');
    writeFileSync(f, 'one'); writeFileSync(join(d, 'other.md'), 'x');
    const { w, seen } = watcher(local);
    w.set('local', [f]);
    // macOS (FSEvents) can still deliver the writes made just before watching began: let them pass
    await pause(600);
    seen.length = 0;
    writeFileSync(join(d, 'other.md'), 'y');
    await pause(400);
    expect(seen).toEqual([]);
    writeFileSync(f, 'two');
    expect(await until(() => seen.includes(f))).toBe(true);
    seen.length = 0;
    writeFileSync(join(d, '.plan.md.tmp'), 'three'); renameSync(join(d, '.plan.md.tmp'), f);
    expect(await until(() => seen.includes(f))).toBe(true);
    w.set('local', []);
    await pause(300);
    seen.length = 0;
    writeFileSync(f, 'four');
    await pause(400);
    expect(seen).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('remote files (the sh loop)', () => {
  it('quotes paths so odd names work', () => {
    expect(remoteScript(["/a b/it's.md", '~/x y.md'])).toContain(`'/a b/it'\\''s.md' ~/'x y.md'`);
  });
  it('sees a change, a file going and one coming, but not how they were at the start', async () => {
    const d = mkdtempSync(join(tmpdir(), "skein watch '")), a = join(d, 'a b.md'), b = join(d, 'b.md');
    writeFileSync(a, 'one'); writeFileSync(b, 'one');
    const { w, seen } = watcher(remote);
    w.set('r', [a, b]);
    await pause(1500);
    expect(seen).toEqual([]);
    writeFileSync(a, 'two');
    expect(await until(() => seen.includes(a))).toBe(true);
    expect(seen).not.toContain(b);
    seen.length = 0;
    rmSync(b);
    expect(await until(() => seen.includes(b))).toBe(true);
    seen.length = 0;
    writeFileSync(b, 'back');
    expect(await until(() => seen.includes(b))).toBe(true);
  });
});
