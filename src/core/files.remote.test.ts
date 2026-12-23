// The remote code paths (one POSIX sh line per round trip) run through a local sh instead of ssh.
import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Machine } from '../shared/types';

const cut = vi.hoisted(() => ({ at: undefined as number | undefined }));
vi.mock('./exec', () => ({
  // `cut`: the connection drops after this many bytes of what is sent, which ends the command's stdin
  run: async (_m: Machine, line: string, o: { input?: string } = {}) => {
    const r = spawnSync('/bin/sh', ['-c', line], { encoding: 'utf8', input: o.input?.slice(0, cut.at) });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  },
}));
const files = await import('./files');
const remote: Machine = { id: 'r', name: 'r', link: 'up', has: [], ssh: { host: 'nowhere' } };

describe.skipIf(process.platform === 'win32')('areFiles over a remote shell', () => {
  it('asks about every path in one line, quoting each', async () => {
    const d = mkdtempSync(join(tmpdir(), "skein are '"));
    writeFileSync(join(d, 'x.md'), '');
    expect(await files.areFiles(remote, [join(d, 'x.md'), d, join(d, 'gone.md')])).toEqual([true, false, false]);
    expect(await files.areFiles(remote, [])).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('write over a remote shell', () => {
  it('writes the text, making the folder, and keeps the file\'s mode and link', async () => {
    const d = mkdtempSync(join(tmpdir(), "skein wr '")), p = join(d, 'sub dir', 'a.sh');
    await files.write(remote, p, 'one é\n');
    expect(readFileSync(p, 'utf8')).toBe('one é\n');
    chmodSync(p, 0o755); symlinkSync(p, join(d, 'link'));
    await files.write(remote, join(d, 'link'), 'two\n');
    expect(readFileSync(p, 'utf8')).toBe('two\n');
    expect(statSync(p).mode & 0o777).toBe(0o755);
    expect(lstatSync(join(d, 'link')).isSymbolicLink()).toBe(true);
    await files.write(remote, p, '');
    expect(readFileSync(p, 'utf8')).toBe('');
  });
  it('leaves the file as it was when the connection drops on the way', async () => {
    const p = join(mkdtempSync(join(tmpdir(), 'skein-cut-')), 'a.txt');
    writeFileSync(p, 'what was there\n');
    cut.at = 4;
    await expect(files.write(remote, p, 'a longer new text\n')).rejects.toThrow('The connection closed');
    cut.at = undefined;
    expect(readFileSync(p, 'utf8')).toBe('what was there\n');
  });
});
