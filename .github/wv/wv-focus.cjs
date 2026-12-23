// Throwaway check (not for main): on Windows, does a Browser tab's address bar take OS-level clicks and typing,
// before and after the page inside it has been clicked? Drives the built app over CDP for reading state, and
// pyautogui (real OS input) for clicks and keys.
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), http = require('http');
const root = process.cwd(), OUT = path.join(root, process.env.WV_OUT || 'wv-out');
fs.mkdirSync(OUT, { recursive: true });
const bin = path.join(root, 'node_modules/electron/dist', fs.readFileSync(path.join(root, 'node_modules/electron/path.txt'), 'utf8').trim());
http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<!doctype html><title>P ${q.url}</title><body style="font:20px sans-serif"><h1>Page ${q.url}</h1><input id=i placeholder="page input"></body>`); }).listen(8765);
const ud = fs.mkdtempSync(path.join(require('os').tmpdir(), 'skein-wv-'));
const p = spawn(bin, ['--remote-debugging-port=9339', `--user-data-dir=${ud}`, root], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; p.stdout.on('data', d => log += d); p.stderr.on('data', d => log += d);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const os = (...a) => execFileSync('python', [path.join(__dirname, 'osinput.py'), ...a.map(String)]).toString().trim();
(async () => {
  let b; for (let i = 0; i < 120 && !b; i++) { try { b = await chromium.connectOverCDP('http://127.0.0.1:9339'); } catch { await sleep(500); } }
  let pg; for (let i = 0; i < 120 && !pg; i++) { pg = b.contexts().flatMap(c => c.pages()).find(x => /index\.html/.test(x.url())); if (!pg) await sleep(500); }
  await pg.waitForFunction(() => window.__skein && document.querySelector('#side'), null, { timeout: 60000 });
  await sleep(2000);
  const res = [];
  const state = () => pg.evaluate(() => { const f = document.querySelector('.br-f'); return { value: f?.value, barFocused: document.activeElement === f, active: document.activeElement?.tagName + '.' + (document.activeElement?.className || '') }; });
  // screen position of an element in the app window (CSS px -> screen px)
  const at = async (sel, inPage) => pg.evaluate(([s, inPage]) => {
    const el = document.querySelector(inPage ? 'webview' : s); const r = el.getBoundingClientRect(), d = devicePixelRatio;
    const bx = window.screenX + (window.outerWidth - window.innerWidth) / 2, by = window.screenY + (window.outerHeight - window.innerHeight) - (window.outerWidth - window.innerWidth) / 2;
    const x = inPage ? r.left + 120 : r.left + r.width / 2, y = inPage ? r.top + 120 : r.top + r.height / 2;
    return [Math.round((bx + x) * d), Math.round((by + y) * d)];
  }, [sel, inPage]);
  const open = async (name, url) => {
    const got = await pg.evaluate(() => window.__skein.layout('get'));
    await pg.evaluate(a => window.__skein.layout('set', a.tree, a.v), { tree: { pane: name, active: 0, tabs: [{ kind: 'browser', url }] }, v: got.version });
    await pg.waitForSelector('webview'); await sleep(3000);
  };
  for (const vim of [true, false]) {
    await pg.evaluate(v => { window.__skein.S.settings.vim = v; window.__skein.S.tick++; }, vim);
    for (const pageFirst of [false, true]) {
      const name = `vim-${vim}-pageFirst-${pageFirst}`;
      await open(name, 'http://localhost:8765/start');
      os('focuswin');
      const r = { name, start: await state() };
      if (pageFirst) {
        const [px, py] = await at(null, true); os('click', px, py); await sleep(600);
        r.afterPageClick = await state();
      }
      const [x, y] = await at('.br-f'); os('click', x, y); await sleep(500);
      r.afterBarClick = await state();
      os('hotkey', 'ctrl', 'a'); os('type', 'localhost:8765/typed'); await sleep(400);
      r.afterType = await state();
      os('press', 'enter'); await sleep(2000);
      r.afterEnter = await state();
      r.webviewUrl = await pg.evaluate(() => document.querySelector('webview')?.getURL());
      r.pageInput = await pg.evaluate(() => document.querySelector('webview').executeJavaScript('document.getElementById("i") ? document.getElementById("i").value : null').catch(() => null));
      await pg.screenshot({ path: path.join(OUT, name + '.png') });
      res.push(r);
      os('press', 'esc'); os('press', 'esc');
    }
  }
  // a neighbouring pane's composer, clicked after the page had the keys
  const th = await pg.evaluate(async () => (await window.__skein.api.threads.create({ harness: 'claude', machine: 'local', dir: '~' })).id);
  for (const vim of [true, false]) {
    await pg.evaluate(v => { window.__skein.S.settings.vim = v; window.__skein.S.tick++; }, vim);
    const name = `composer-vim-${vim}`;
    const got = await pg.evaluate(() => window.__skein.layout('get'));
    await pg.evaluate(a => window.__skein.layout('set', a.tree, a.v), { tree: { split: 'row', ratio: 0.5, a: { pane: name + 'b', active: 0, tabs: [{ kind: 'browser', url: 'http://localhost:8765/c' }] }, b: { pane: name + 't', active: 0, tabs: [{ kind: 'thread', thread: th, view: 'chat' }] } }, v: got.version });
    await pg.waitForSelector('webview'); await pg.waitForSelector('.compw .cm-content'); await sleep(3000);
    os('focuswin');
    const cs = () => pg.evaluate(() => { const c = document.querySelector('.compw .cm-content'); return { text: c?.textContent, inComposer: !!document.activeElement?.closest('.compw'), active: document.activeElement?.tagName + '.' + (document.activeElement?.className || '').toString().slice(0, 40) }; });
    const [px, py] = await at(null, true); os('click', px, py); await sleep(600);
    const r = { name, afterPageClick: await cs() };
    const [x, y] = await at('.compw .cm-content'); os('click', x, y); await sleep(500);
    r.afterComposerClick = await cs();
    os('type', 'hello'); await sleep(400);
    r.afterType = await cs();
    r.pageInput = await pg.evaluate(() => document.querySelector('webview').executeJavaScript('document.getElementById("i").value'));
    await pg.screenshot({ path: path.join(OUT, name + '.png') });
    res.push(r);
    os('press', 'esc'); os('press', 'esc');
  }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(res, null, 1));
  console.log(JSON.stringify(res, null, 1));
  await b.close().catch(() => {}); p.kill(); process.exit(0);
})().catch(e => { console.error(e, log.slice(-3000)); p.kill(); process.exit(1); });
