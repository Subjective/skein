// H / L (and the OS tab keys) leave every kind of tab: no surface may keep them and strand you there (Josh, 2026-12-02).
// Each test puts the surface in a pane beside another tab, then steps away and back.
import { assert, keys, mode, settle, test } from './harness.mjs';

const on = p => p.locator('.pane.focus .tb .tab.on').innerText();
async function cmd(p, c) {
  await keys(p, 'Control+Space'); await p.keyboard.press(':');
  await p.locator('.menu.cmd').waitFor(); await p.keyboard.type(c); await p.keyboard.press('Enter');
  await settle(p, 500);
}
async function thread(p) {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await settle(p, 500);
}
/** A file opened through the Files tree's search: the pane then has Files and the file. */
async function openFile(p, name, ready) {
  await thread(p); await cmd(p, 'files');
  await p.locator('.pane.focus .files-v .ptree [role=treeitem]').first().waitFor();
  await keys(p, '/'); await p.keyboard.type(name); await p.keyboard.press('Enter');
  await p.locator(`.pane.focus .file-v ${ready}`).first().waitFor();
  await settle(p, 400);
}
/** A second tab (a new thread) beside the surface, then back to the surface in NORMAL. */
async function besideNew(p) {
  await keys(p, 'Control+Space c'); await settle(p, 300);
  await keys(p, 'Escape Shift+H'); await settle(p, 400);
}
/** From the surface, `prev` leaves it and `next` comes back. */
async function steps(p, prev, next, why) {
  const here = await on(p);
  await keys(p, prev); await settle(p, 300);
  assert.notEqual(await on(p), here, `${prev} leaves ${why}`);
  await keys(p, next); await settle(p, 300);
  assert.equal(await on(p), here, `${next} comes back to ${why}`);
}
async function both(p, why) {
  assert.equal(await mode(p), 'NORMAL', `${why} is in NORMAL`);
  await steps(p, 'Shift+H', 'Shift+L', why);
  await steps(p, 'Control+PageUp', 'Control+PageDown', why);
}

for (const [what, name, ready] of [
  ['an image', 'screenshot.png', '.media.img img'],
  ['an SVG', 'mark.svg', '.media'],
  ['a PDF', 'store-design.pdf', '.media.pdf .pdf-page'],
  ['a PDF that will not open', 'broken.pdf', '.r-empty'],
  ['a binary file', 'font.woff2', '.r-empty'],
  ['a text file', 'package.json', '.cm-editor'],
  ['a Markdown preview', 'README.md', '.cm-editor'],
]) test(`tab keys: H / L and ctrl-pageup / down leave ${what} and come back`, async p => {
  await openFile(p, name, ready);
  await keys(p, 'Escape');
  await both(p, what);
}, { os: 'win' });

test('tab keys: Files after a search opened a file is the tree again, in NORMAL, and H / L step on', async p => {
  await openFile(p, 'package.json', '.cm-editor');
  await keys(p, 'Escape Shift+H'); await settle(p, 300);
  assert.equal(await on(p), 'Files');
  assert.equal(await mode(p), 'NORMAL', 'the search box no longer has the keys');
  await both(p, 'Files');
}, { os: 'win' });

test('tab keys: Changes after a tree search (f, enter) steps away and back', async p => {
  await thread(p); await cmd(p, 'changes');
  await p.locator('.pane.focus .changes .cfile').first().waitFor();
  await keys(p, 'f'); await p.keyboard.type('s'); await keys(p, 'Enter');
  await besideNew(p);
  assert.equal(await on(p), 'Changes');
  await both(p, 'Changes');
}, { os: 'win' });

test('tab keys: a terminal\'s scrollback (leader [) lets H / L through', async p => {
  await thread(p); await cmd(p, 'shell'); await settle(p, 600);
  await besideNew(p);
  await keys(p, 'Control+Space BracketLeft');
  assert.equal(await mode(p), 'NORMAL');
  await steps(p, 'Shift+H', 'Shift+L', 'the scrollback');
}, { os: 'win' });

test('tab keys: H / L onto a terminal land in its scrollback (NORMAL) and step on; typing keys land typing', async p => {
  await thread(p); await cmd(p, 'shell'); await settle(p, 600);
  await besideNew(p);
  // reached by H from NORMAL: NORMAL (the scrollback), so the next H / L step on
  assert.equal(await mode(p), 'NORMAL', 'H from NORMAL lands in the scrollback');
  await steps(p, 'Shift+L', 'Shift+H', 'the shell');
  // i types again; ctrl-pageup / down from TERMINAL land in TERMINAL
  await keys(p, 'i'); assert.equal(await mode(p), 'TERMINAL');
  await keys(p, 'Control+PageDown'); await settle(p, 300);
  await p.locator('.pane.focus .comp .cm-content:visible').first().click(); await settle(p, 200);
  await keys(p, 'Control+PageUp'); await settle(p, 400);
  assert.equal(await mode(p), 'TERMINAL', 'from typing, the shell takes the keys');
}, { os: 'win' });

test('tab keys: a thread\'s terminal view reached by H / L steps on too', async p => {
  await thread(p); await cmd(p, 'term'); await settle(p, 600);
  await besideNew(p);
  assert.equal(await mode(p), 'NORMAL');
  await both(p, 'the thread\'s terminal');
}, { os: 'win' });

test('tab keys: an empty Browser tab reached by H / L stays in NORMAL, not its address bar', async p => {
  await thread(p); await cmd(p, 'browser'); await settle(p, 300);
  assert.equal(await mode(p), 'INSERT', 'a new Browser tab starts in its address bar');
  await besideNew(p);
  assert.equal(await on(p), 'Browser');
  await both(p, 'the Browser tab');
}, { os: 'win' });

test('tab keys: a Browser tab whose page had the keys, reached by H / L, is in NORMAL', async p => {
  await p.route('**/preview/*', r => r.fulfill({ contentType: 'text/html', body: '<title>Page one</title><h1>One</h1>' }));
  await p.locator('.cards .card', { hasText: 'Browser' }).click();
  await p.locator('.pane.focus .browser-v').waitFor();
  await p.keyboard.type('localhost:5199/preview/one.html'); await keys(p, 'Enter');
  await p.frameLocator('.pane.focus .br-page iframe').locator('h1').waitFor(); await settle(p, 200);
  await keys(p, 'i'); assert.equal(await mode(p), 'TERMINAL');
  await keys(p, 'Control+Space c'); await settle(p, 300);
  await keys(p, 'Escape Shift+H'); await settle(p, 400);
  assert.equal(await on(p), 'Page one');
  await both(p, 'the page');
}, { os: 'win' });
