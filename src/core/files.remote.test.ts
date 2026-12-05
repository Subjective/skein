// The remote code paths (one POSIX sh line per round trip) run through a local sh instead of ssh.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Machine } from '../shared/types';

vi.mock('./exec', () => ({
  run: async (_m: Machine, line: string) => {
    const r = spawnSync('/bin/sh', ['-c', line], { encoding: 'utf8' });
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
