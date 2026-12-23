import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Machine } from '../shared/types';
import { spawnOn } from './exec';

const local: Machine = { id: 'local', name: 'This PC', link: 'up', has: [] };

it.runIf(process.platform === 'win32')('runs an npm shim whose path and arguments hold spaces', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'skein-exec-')), 'my tools');
  mkdirSync(dir);
  writeFileSync(join(dir, 'show.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
  writeFileSync(join(dir, 'show.cmd'), '@node "%~dp0show.js" %*\r\n');
  const args = ['--mode', 'rpc', '-e', 'C:\\Users\\Jo Do\\.skein\\pi\\skein.ts', '--url', 'http://127.0.0.1:1/a?b=1&c=2'];
  const p = spawnOn(local, [join(dir, 'show.cmd'), ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  p.stdout!.on('data', d => { out += d; });
  await new Promise(r => p.on('close', r));
  expect(JSON.parse(out)).toEqual(args);
});
