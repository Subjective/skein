// Run every UI spec in Chromium against `pnpm dev:web` (the fake API). Starts the server if nothing answers.
// Usage: pnpm test:ui [name-filter] [--workers=N] [--shard=I/N]
//   pnpm test:ui changes     only tests whose name or spec file matches
//   --workers=N              tests run at once, each worker in its own Chromium (default: half the CPUs)
//   --shard=2/4              the second quarter of the tests (CI splits the suite across machines)
import { spawn } from 'node:child_process';
import { readdirSync, mkdirSync, rmSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { URL, _setFile, _tests, page } from './harness.mjs';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { workers: { type: 'string' }, shard: { type: 'string', default: '1/1' } } });
const only = positionals[0] ? new RegExp(positionals[0], 'i') : null;
const workers = Number(opt.workers ?? Math.max(1, availableParallelism() >> 1));
const [shard, shards] = opt.shard.split('/').map(Number);
if (!(workers >= 1 && shard >= 1 && shard <= shards)) { console.error('Bad --workers or --shard'); process.exit(1); }

async function up() { try { await fetch(URL); return true; } catch { return false; } }
let server = null;
if (!(await up())) {
  server = spawn(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['dev:web'], { stdio: 'ignore', shell: process.platform === 'win32', detached: process.platform !== 'win32' });
  for (let i = 0; i < 120 && !(await up()); i++) await new Promise(r => setTimeout(r, 500));
  if (!(await up())) { console.error('dev:web did not start on :5199'); process.exit(1); }
}

for (const f of readdirSync(here).filter(f => f.endsWith('.spec.mjs')).sort()) {
  _setFile(f.replace('.spec.mjs', ''));
  await import(pathToFileURL(join(here, f)).href);
}

const shots = join(here, 'failures');
rmSync(shots, { recursive: true, force: true });
const tests = _tests().filter(t => !only || only.test(t.name) || only.test(t.file)).filter((_, i) => i % shards === shard - 1);
const queue = [...tests], failures = [];

async function run(browser, t) {
  const p = await page(browser, t);
  const t0 = Date.now();
  try {
    await t.fn(p);
    assert.deepEqual(p.errors, [], 'no page errors');
    console.log(`  ✓ ${t.file}: ${t.name} \x1b[2m${Date.now() - t0}ms\x1b[0m`);
  } catch (e) {
    const why = `  ✗ ${t.file}: ${t.name}\n      ${String(e.message).split('\n').slice(0, 14).join('\n      ')}`;
    failures.push(why);
    console.log(why);
    mkdirSync(shots, { recursive: true });
    await p.screenshot({ path: join(shots, `${t.file}-${t.name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
  }
  await p.close();
}
// a Chromium each, not just a page: the clipboard belongs to the whole browser
await Promise.all(Array.from({ length: Math.min(workers, tests.length) }, async () => {
  const browser = await chromium.launch();
  for (let t; (t = queue.shift());) await run(browser, t);
  await browser.close();
}));
if (server) { try { process.kill(-server.pid); } catch { server.kill(); } }
if (failures.length) console.log(`\nFailed:\n${failures.join('\n')}`);
console.log(`\n${tests.length - failures.length} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
