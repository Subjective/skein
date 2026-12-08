// HTML and Excalidraw files in the file view: an HTML page drawn in a sandboxed frame (views/tools/HtmlView.tsx,
// served here by scripts/dev-pages.mjs) and a drawing in Excalidraw (views/tools/drawing.tsx), each with Preview and
// Source. The fake repo has docs/report.html (report.css beside it, ../resources/icon.png, a script),
// docs/flow.excalidraw (two shapes, an arrow, two labels) and docs/broken.excalidraw (cut short).
import { assert, keys, mode, mod, settle, test as base } from './harness.mjs';

const test = (name, fn, o = {}) => base(name, fn, { viewport: { width: 1400, height: 900 }, timeout: 15000, ...o });
const F = p => p.locator('.pane.focus .file-v');
const seg = p => F(p).locator('.seg[aria-label="Preview or source"] button.on').innerText();

async function open(p, name, ready) {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await settle(p, 450);
  await p.keyboard.press('Control+Space');
  await p.keyboard.press(':');
  await p.locator('.menu.cmd').waitFor();
  await p.keyboard.type('filesview');
  await p.keyboard.press('Enter');
  await p.locator('.pane.focus .files-v .ptree [role=treeitem]').first().waitFor();
  await keys(p, '/');
  await p.keyboard.type(name);
  await p.keyboard.press('Enter');
  await F(p).locator(ready).first().waitFor();
  await settle(p, 300);
}
const page = p => p.frameLocator('.pane.focus .file-v .html-page iframe');
const disk = (p, rel) => p.evaluate(r => window.__skein.api.fs.read('local', '~/projects/skein/' + r), rel);

// ---------------- HTML ----------------

await test('html: opens as a Preview with its script run, its stylesheet and its relative image', async p => {
  await open(p, 'report.html', '.html-page iframe');
  assert.equal(await seg(p), 'Preview');
  const sb = await F(p).locator('.html-page iframe').getAttribute('sandbox');
  assert.ok(sb.includes('allow-scripts'), 'scripts run');
  assert.ok(!sb.includes('allow-same-origin'), 'but never with the app\'s origin');
  await page(p).locator('#out', { hasText: 'Scripts run in the preview.' }).waitFor();
  assert.equal(await page(p).locator('h1').evaluate(e => getComputedStyle(e).color), 'rgb(180, 68, 28)', 'report.css beside it applies');
  await page(p).locator('img').evaluate(e => e.complete || new Promise(r => { e.onload = r; }));
  assert.ok(await page(p).locator('img').evaluate(e => e.naturalWidth > 0), '../resources/icon.png loads');
  assert.equal(await F(p).locator('[data-k=find]').count(), 0, 'no find over a page');
  assert.equal(await mode(p), 'NORMAL');
});

await test('html: i gives the page the keyboard (TERMINAL); the page takes clicks', async p => {
  await open(p, 'report.html', '.html-page iframe');
  await keys(p, 'i');
  assert.equal(await mode(p), 'TERMINAL', 'i enters the page');
  await page(p).locator('#count').click();
  await page(p).locator('#count', { hasText: 'Clicked 1 times' }).waitFor();
});

await test('html: g p shows the source; an unsaved edit there is what Preview shows', async p => {
  await open(p, 'report.html', '.html-page iframe');
  await keys(p, 'g p');
  await F(p).locator('.cm-editor').waitFor();
  assert.equal(await seg(p), 'Source');
  await keys(p, 'G');
  await keys(p, 'O');
  await p.keyboard.type('<p id="added">Added in Source</p>');
  await p.keyboard.press('Escape');
  await settle(p);
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 1, 'the edit is unsaved');
  await F(p).getByRole('button', { name: 'Preview' }).click();
  await page(p).locator('#added', { hasText: 'Added in Source' }).waitFor();
  assert.ok(!(await disk(p, 'docs/report.html')).includes('added'), 'nothing is written until a save');
});

// ---------------- Excalidraw ----------------

const X = p => F(p).locator('.draw-v');
async function drawRect(p) {
  const c = await X(p).locator('canvas.interactive').boundingBox();
  await keys(p, 'r');
  await p.mouse.move(c.x + c.width * 0.3, c.y + c.height * 0.7);
  await p.mouse.down();
  await p.mouse.move(c.x + c.width * 0.45, c.y + c.height * 0.85, { steps: 6 });
  await p.mouse.up();
  await settle(p, 400);
}

await test('excalidraw: opens as an editable drawing in the app\'s theme, fitted, in NORMAL', async p => {
  await open(p, 'flow.excalidraw', '.draw-v .excalidraw canvas');
  assert.equal(await seg(p), 'Preview');
  assert.ok(await X(p).locator('.excalidraw.theme--dark').count(), 'dark like the app');
  assert.match(await X(p).locator('.excalidraw').evaluate(e => getComputedStyle(e).getPropertyValue('--theme-filter')), /invert\(87\.1%\)/, 'the dark canvas lands on --bg');
  assert.equal(await X(p).locator('.welcome-screen-center').count(), 0, 'no welcome screen');
  assert.ok(await X(p).locator('.App-toolbar').count(), 'the tools are there');
  assert.equal(await mode(p), 'NORMAL', 'the canvas has the keys only once entered');
  assert.equal(await F(p).locator('[data-k=find]').count(), 0);
});

await test('excalidraw: follows the theme to light', async p => {
  await open(p, 'flow.excalidraw', '.draw-v .excalidraw canvas');
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await p.waitForFunction(() => !document.querySelector('.pane.focus .draw-v .excalidraw.theme--dark'));
});

await test('excalidraw: i enters; a drawn shape is an unsaved edit; ctrl-s writes it', async p => {
  await open(p, 'flow.excalidraw', '.draw-v .excalidraw canvas');
  await keys(p, 'i');
  assert.equal(await mode(p), 'TERMINAL', 'the canvas has the keyboard');
  await drawRect(p);
  await p.locator('.pane.focus .tab.on.dirty').waitFor();
  assert.equal(JSON.parse(await disk(p, 'docs/flow.excalidraw')).elements.length, 5, 'not written yet');
  await p.keyboard.press(`${mod}+s`);
  await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty'));
  const saved = JSON.parse(await disk(p, 'docs/flow.excalidraw'));
  assert.equal(saved.type, 'excalidraw');
  assert.equal(saved.elements.filter(e => !e.isDeleted).length, 6, 'the new rectangle is in the file');
});

await test('excalidraw: esc cancels in Excalidraw first, then takes the keyboard back', async p => {
  await open(p, 'flow.excalidraw', '.draw-v .excalidraw canvas');
  await keys(p, 'i');
  await keys(p, 'r');   // the rectangle tool
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'TERMINAL', 'esc put the tool down; the canvas keeps the keys');
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL', 'nothing left to cancel: back to NORMAL');
  await keys(p, 'g p');
  await F(p).locator('.cm-editor').waitFor();
  assert.match(await F(p).locator('.cm-content').innerText(), /"type": "excalidraw"/, 'Source is the JSON');
  await keys(p, 'g p');
  await X(p).locator('canvas').first().waitFor();
});

await test('excalidraw: undoing back to the drawing as loaded is no edit; closing an edit asks to save', async p => {
  await open(p, 'flow.excalidraw', '.draw-v .excalidraw canvas');
  await keys(p, 'i');
  await drawRect(p);
  await p.locator('.pane.focus .tab.on.dirty').waitFor();
  await p.keyboard.press(`${mod}+z`);
  await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty'));
  await p.keyboard.press(`${mod}+Shift+z`);
  await p.locator('.pane.focus .tab.on.dirty').waitFor();
  await keys(p, 'Escape'); await keys(p, 'Escape');
  await p.locator('.pane.focus .tab.on .tx').hover();
  await p.locator('.pane.focus .tab.on .tx .i-x').click();
  await p.locator('[role=dialog].unsaved').waitFor();
  assert.equal(await p.locator('[role=dialog].unsaved h3').innerText(), 'Save changes to flow.excalidraw?');
});

await test('excalidraw: the menu keeps Export image (PNG, SVG, copy) and drops open and save-as', async p => {
  await open(p, 'flow.excalidraw', '.draw-v .excalidraw canvas');
  await X(p).locator('.main-menu-trigger').click();
  const items = await X(p).locator('.dropdown-menu-item').allInnerTexts();
  assert.ok(items.some(t => /Export image/i.test(t)), `Export image is there (${items})`);
  assert.ok(!items.some(t => /^Open|Save to|Live collaboration|GitHub|Discord/i.test(t)), `no open, save-as or links (${items})`);
  await X(p).locator('.dropdown-menu-item', { hasText: /Export image/i }).click();
  const dlg = p.locator('.ImageExportModal');
  await dlg.waitFor();
  const names = await dlg.locator('button').evaluateAll(bs => bs.map(b => (b.getAttribute('aria-label') || '') + ' ' + b.textContent));
  for (const b of ['PNG', 'SVG', 'clipboard']) assert.ok(names.some(n => new RegExp(b, 'i').test(n)), `${b} is offered (${names})`);
});

await test('excalidraw: a file that is not a drawing says so, and Source still opens it', async p => {
  await open(p, 'broken.excalidraw', '.r-empty');
  await F(p).locator('.r-empty', { hasText: 'Not an Excalidraw drawing' }).waitFor();
  await F(p).getByRole('button', { name: 'Source' }).click();
  await F(p).locator('.cm-editor').waitFor();
});

await test('excalidraw: an agent’s edit to the file loads into the open drawing (buffers.ts)', async p => {
  await open(p, 'flow.excalidraw', '.draw-v .excalidraw canvas');
  const scene = JSON.parse(await disk(p, 'docs/flow.excalidraw'));
  scene.elements[0].x += 333; scene.elements[0].version += 1;
  await p.evaluate(t => window.__fakeEdit('docs/flow.excalidraw', t), JSON.stringify(scene, null, 2));
  await settle(p, 400);
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 0, 'nothing unsaved');
  // a shape drawn now joins the drawing as the agent left it
  await keys(p, 'i');
  await drawRect(p);
  await p.locator('.pane.focus .tab.on.dirty').waitFor();
  await p.keyboard.press(`${mod}+s`);
  await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty'));
  const saved = JSON.parse(await disk(p, 'docs/flow.excalidraw'));
  assert.equal(saved.elements.find(e => e.id === scene.elements[0].id).x, scene.elements[0].x, 'the agent’s move is kept');
  assert.equal(saved.elements.filter(e => !e.isDeleted).length, 6, 'and the new shape is added');
});
