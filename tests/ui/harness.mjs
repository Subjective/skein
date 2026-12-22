// The UI test harness: one dev:web server, a Chromium per worker, `test(name, fn)` registration and shared helpers.
// Specs (tests/ui/*.spec.mjs) register tests; run.mjs runs them. Each test gets a fresh page.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

export { assert };
export const URL = 'http://localhost:5199/';
export const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const registry = [];
/** Register a test. Specs call this at the top level (awaiting it is harmless). */
export function test(name, fn, o = {}) { registry.push({ name, fn, file: current, ...o }); }
let current = '';
export const _setFile = f => { current = f; };
export const _tests = () => registry;

/** A composer is a CodeMirror field (contenteditable), not a textarea: its value and placeholder read the same way. */
let patched = false;
function patchLocator(p) {
  if (patched) return; patched = true;
  const L = Object.getPrototypeOf(p.locator('body'));
  const inputValue = L.inputValue, getAttribute = L.getAttribute;
  L.inputValue = async function (o) {
    if (await this.evaluate(el => !!el.closest?.('.cm-editor'), undefined, o)) return this.evaluate(el => window.__skein.val(el), undefined, o);
    return inputValue.call(this, o);
  };
  L.getAttribute = async function (name, o) {
    const v = await getAttribute.call(this, name, o);
    if (v == null && name === 'placeholder') return getAttribute.call(this, 'aria-placeholder', o);
    return v;
  };
}

/** A fresh page on the app with page errors collected (a test fails on any). */
export async function page(browser, o = {}) {
  const p = await browser.newPage({ viewport: o.viewport || { width: 1280, height: 800 }, ...(o.dpr ? { deviceScaleFactor: o.dpr } : {}) });
  patchLocator(p);
  p.setDefaultTimeout(o.timeout || 8000);
  p.errors = [];
  p.on('pageerror', e => p.errors.push(e.message));
  // Excalidraw (views/tools/drawing.tsx) listens for unload, which Chromium now refuses with a console notice
  p.on('console', m => { if (m.type() === 'error' && !/^Permissions policy violation: unload /.test(m.text())) p.errors.push(m.text()); });
  // { os: 'mac' | 'win' } runs the app as on that OS (on a Mac cmd is mod), whatever this machine is
  if (o.os === 'mac' || o.os === 'win') await p.addInitScript(os => Object.defineProperty(Navigator.prototype, 'platform', { get: () => os }), o.os === 'mac' ? 'MacIntel' : 'Win32');
  await p.goto(URL);
  await p.waitForSelector('#side');
  return p;
}

/** Wait until `read()` gives `want` (deep-equal), then go on; past `ms`, fail with what it last gave. For anything
 *  the app does a moment later (an agent's answer, a list that loads): reading it once races the app. */
export async function eventually(read, want, msg, ms = 8000) {
  for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 30))) {
    const got = await read();
    if (isDeepStrictEqual(got, want)) return;
    if (Date.now() > end) assert.deepEqual(got, want, msg);
  }
}
export const settle = (p, ms = 120) => p.waitForTimeout(ms);
/** The Vim mode shown in the status bar. */
export const mode = p => p.locator('#status .vim').innerText();
/** Type keys one at a time, as a person would ('j', 'g g', 'Control+d' ...). Space-separated. */
export async function keys(p, seq) { for (const k of seq.split(' ')) { await p.keyboard.press(k); } await settle(p, 60); }
