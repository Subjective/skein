// Images and PDFs in the file view (views/tools/MediaView.tsx), against the fake repo's docs/ and resources/:
// docs/screenshot.png (2400 × 1500), resources/icon.png (512², transparent), resources/mark.svg, docs/store-design.pdf
// (4 pages, text), docs/long.pdf (150 pages), docs/scan.pdf (a JPEG 2000 image), docs/broken.pdf (not a PDF).
import { assert, keys, settle, test as base } from './harness.mjs';

const test = (name, fn, o = {}) => base(name, fn, { viewport: { width: 1400, height: 900 }, ...o });
const F = p => p.locator('.pane.focus .file-v');
const pct = p => F(p).locator('.zoomer .pct').innerText();

/** Open a file through the Files view's search, then hide the project tree so the pane is wide. */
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
  try { await F(p).locator(ready).first().waitFor(); } catch (e) { await p.screenshot({ path: '/tmp/claude-0/shots/fail-' + name + '.png' }); throw e; }
  await settle(p, 300);
}
/** Where a screen point falls in the zoomed content, as fractions of its size. */
const frac = (p, x, y) => p.evaluate(([x, y]) => { const c = document.querySelector('.pane.focus .media > *').getBoundingClientRect(); return [(x - c.left) / c.width, (y - c.top) / c.height]; }, [x, y]);
async function pinch(p, x, y, n, dy = -8) {
  await p.mouse.move(x, y);
  for (let i = 0; i < n; i++) { await p.keyboard.down('Control'); await p.mouse.wheel(0, dy); await p.keyboard.up('Control'); }
  await settle(p, 400);
}

await test('image: drawn in the pane, fitted, with the zoom in the header and no size text', async p => {
  await open(p, 'screenshot.png', '.media.img img');
  assert.equal(await F(p).locator('.r-empty.bin').count(), 0, 'no "Binary file" placeholder');
  assert.equal(await F(p).locator('.media-meta').count(), 0, 'no dimensions or size in the header');
  assert.equal(await F(p).locator('[data-k=find]').count(), 0, 'nothing to search in an image');
  const fit = await pct(p);
  assert.ok(parseInt(fit) < 100, `a large image is fitted (${fit})`);
  assert.ok(await F(p).locator('.zoomer .pct.fit').count(), 'the percentage reads as fitted');
  const [w, cw] = await F(p).locator('.media').evaluate(e => [e.querySelector('.frame').getBoundingClientRect().width, e.clientWidth]);
  assert.ok(w <= cw - 40, 'it fits inside the pane');
});

await test('image: 0 actual size, + and - step, = fits again; the header buttons do the same', async p => {
  await open(p, 'screenshot.png', '.media.img img');
  await keys(p, '0'); await settle(p, 300);
  assert.equal(await pct(p), '100%');
  assert.ok(await F(p).locator('.media').evaluate(e => e.scrollWidth > e.clientWidth), 'at 100% the image scrolls');
  await keys(p, '+'); await settle(p, 300);
  assert.equal(await pct(p), '125%');
  await keys(p, '-'); await settle(p, 300);
  assert.equal(await pct(p), '100%');
  await keys(p, '='); await settle(p, 300);
  assert.ok(await F(p).locator('.zoomer .pct.fit').count(), '= fits');
  await F(p).getByRole('button', { name: 'Zoom in' }).click(); await settle(p, 300);
  assert.ok(!(await F(p).locator('.zoomer .pct.fit').count()), 'the + button zooms');
  await F(p).locator('.zoomer .pct').click(); await settle(p, 300);
  assert.ok(await F(p).locator('.zoomer .pct.fit').count(), 'the percentage goes back to fit');
});

await test('image: a pinch zooms smoothly about the pointer', async p => {
  await open(p, 'screenshot.png', '.media.img img');
  await keys(p, '0'); await settle(p, 300);
  const b = await F(p).locator('.media').boundingBox(), x = b.x + b.width * 0.4, y = b.y + b.height * 0.5;
  const before = await frac(p, x, y);
  await pinch(p, x, y, 12);
  const after = await frac(p, x, y);
  assert.ok(parseInt(await pct(p)) > 150, 'zoomed in');
  assert.ok(Math.abs(before[0] - after[0]) < 0.01 && Math.abs(before[1] - after[1]) < 0.01, `the point under the pointer stays (${before} → ${after})`);
  assert.ok(await F(p).locator('.media.px').count(), 'past 200% pixels stay sharp');
});

await test('image: a small transparent PNG stays at 100% over the checkerboard', async p => {
  await open(p, 'icon.png', '.media.img img');
  assert.equal(await pct(p), '100%', 'a small image is not blown up');
  assert.match(await F(p).locator('.frame').evaluate(e => getComputedStyle(e).backgroundImage), /conic-gradient/);
});

await test('image: an SVG shows drawn, with Preview and Source', async p => {
  await open(p, 'mark.svg', '.media.img img');
  assert.equal(await F(p).getByRole('button', { name: 'Preview', exact: true }).getAttribute('aria-pressed'), 'true');
  await F(p).getByRole('button', { name: 'Source', exact: true }).click();
  await F(p).locator('.src .cm-editor').waitFor();
  assert.match(await F(p).locator('.cm-content').innerText(), /<svg/);
  assert.equal(await F(p).locator('.zoomer').count(), 0, 'no zoom over the source');
});

await test('pdf: pages drawn, the page in the header, J K gg G move through them', async p => {
  await open(p, 'store-design.pdf', '.pdf-page canvas');
  assert.equal(await F(p).locator('.pdf-page').count(), 4);
  assert.equal(await F(p).locator('.media-meta').innerText(), 'Page 1 of 4');
  await keys(p, 'J'); await settle(p, 700);
  assert.equal(await F(p).locator('.media-meta').innerText(), 'Page 2 of 4');
  await keys(p, 'G'); await settle(p, 900);
  assert.equal(await F(p).locator('.media-meta').innerText(), 'Page 4 of 4');
  await keys(p, 'K'); await settle(p, 700);
  assert.equal(await F(p).locator('.media-meta').innerText(), 'Page 3 of 4');
  await keys(p, 'g g'); await settle(p, 900);
  assert.equal(await F(p).locator('.media-meta').innerText(), 'Page 1 of 4');
});

await test('pdf: / searches the text, marks every match, n moves, esc clears', async p => {
  await open(p, 'store-design.pdf', '.textLayer span');
  await keys(p, '/');
  await p.keyboard.type('crash');
  await settle(p, 300);
  assert.ok(await p.locator('.menu.rsearch .mi, .menu.rsearch [role=option]').count() > 3, 'the prompt lists the matches');
  await p.keyboard.press('Enter');
  await settle(p, 400);
  assert.ok(await F(p).locator('.textLayer mark').count() > 3, 'every match marked');
  assert.equal(await F(p).locator('.textLayer mark.now').count(), 1, 'the current one stands out');
  assert.equal((await F(p).locator('.textLayer mark.now').innerText()).toLowerCase(), 'crash');
  const at = async () => F(p).locator('.textLayer mark.now').evaluate(e => { const r = e.getBoundingClientRect(); return `${Math.round(r.top)},${Math.round(r.left)}`; });
  const a = await at();
  await keys(p, 'n'); await settle(p, 300);
  assert.notEqual(await at(), a, 'n goes to the next match');
  await keys(p, 'Escape'); await settle(p);
  assert.equal(await F(p).locator('.textLayer mark').count(), 0, 'esc clears the search');
});

await test('pdf: a match on a later page scrolls there', async p => {
  await open(p, 'store-design.pdf', '.textLayer span');
  await keys(p, '/');
  await p.keyboard.type('Appendix');
  await p.keyboard.press('Enter');
  await settle(p, 1200);
  assert.equal(await F(p).locator('.media-meta').innerText(), 'Page 4 of 4');
  assert.ok(await F(p).locator('.textLayer mark.now').isVisible(), 'the match is on screen');
});

await test('pdf: text selects with the mouse, with the Add to Chat bar; y copies it', async p => {
  await open(p, 'store-design.pdf', '.textLayer span');
  const s = await F(p).locator('.textLayer span', { hasText: 'Sessions are written' }).first().boundingBox();
  await p.mouse.move(s.x + 2, s.y + s.height / 2);
  await p.mouse.down();
  await p.mouse.move(s.x + 260, s.y + s.height / 2, { steps: 6 });
  await p.mouse.up();
  await settle(p, 300);
  const sel = await p.evaluate(() => getSelection().toString());
  assert.match(sel, /^Sessions are written/, 'the selection is the page text');
  assert.ok(await p.locator('.seltb').isVisible(), 'the Add to Chat bar');
  await keys(p, 'y');
  const reg = await p.evaluate(async () => (await import('/src/input/register.ts')).getReg().text);
  assert.equal(reg, sel, 'y copies the selection');
  assert.equal(await p.locator('.seltb').count(), 0, 'and lets it go');
});

await test('pdf: a pinch keeps the text under the pointer, then redraws sharp', async p => {
  await open(p, 'store-design.pdf', '.pdf-page canvas');
  const cw = await F(p).locator('.pdf-page canvas').first().evaluate(c => c.width);
  const t = await F(p).locator('.textLayer span', { hasText: 'Sessions are written' }).first().boundingBox(), x = t.x + 40, y = t.y + t.height / 2;
  const word = () => p.evaluate(([x, y]) => document.elementsFromPoint(x, y).find(e => e.matches('.textLayer span'))?.textContent, [x, y]);
  const w0 = await word();
  await pinch(p, x, y, 10);
  assert.ok(parseInt(await pct(p)) > 130, 'zoomed in');
  assert.equal(await word(), w0, 'the same text is under the pointer');
  await settle(p, 400);
  assert.ok(await F(p).locator('.pdf-page canvas').first().evaluate(c => c.width) > cw * 1.2, 'the page is drawn again at the new size');
});

await test('pdf: a long one keeps canvases only near the screen', async p => {
  await open(p, 'long.pdf', '.pdf-page canvas');
  assert.equal(await F(p).locator('.media-meta').innerText(), 'Page 1 of 150');
  assert.ok(await F(p).locator('.pdf-page canvas').count() <= 8, 'only nearby pages drawn');
  await F(p).locator('.media').evaluate(e => { e.scrollTop = e.scrollHeight / 2; });
  await settle(p, 1000);
  assert.match(await F(p).locator('.media-meta').innerText(), /^Page 7\d of 150$/);
  assert.ok(await F(p).locator('.pdf-page canvas').count() <= 8, 'pages scrolled past are let go');
  assert.equal(await F(p).locator('.pdf-page[data-page="1"] canvas').count(), 0, 'the first page among them');
  assert.ok(await F(p).locator('.pdf-page[data-page="76"] canvas').count(), 'the page in view is drawn');
});

await test('pdf: a scanned page (JPEG 2000) draws', async p => {
  await open(p, 'scan.pdf', '.pdf-page canvas');
  await settle(p, 500);
  const blue = await F(p).locator('.pdf-page canvas').evaluate(c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height / 2).data; let n = 0; for (let i = 0; i < d.length; i += 16) if (d[i + 2] > 200 && d[i] < 120) n++; return n; });
  assert.ok(blue > 100, 'the image is decoded');
});

await test('pdf: a file that is not a PDF says so', async p => {
  await open(p, 'broken.pdf', '.r-empty.bin');
  assert.equal(await F(p).locator('.r-empty.bin').innerText(), 'Not a PDF this viewer can read');
  assert.equal(await F(p).locator('[data-k=find]').count(), 0, 'no search on an error');
});

// ---------- copying (the ⋯ menu, y / mod-c and a right-click on an image) ----------
/** Catch what goes to the system clipboard: each image's type and size. */
const catchClip = p => p.evaluate(() => {
  window.__clip = [];
  navigator.clipboard.write = async items => {
    for (const it of items) for (const t of it.types) { const bm = await createImageBitmap(await it.getType(t)); window.__clip.push({ t, w: bm.width, h: bm.height }); }
  };
});
const clipped = async (p, n) => { await p.waitForFunction(n => window.__clip.length >= n, n); return p.evaluate(() => window.__clip.at(-1)); };
const reg = p => p.evaluate(async () => (await import('/src/input/register.ts')).getReg().text);
const fileMenu = p => p.locator('.menu.file-menu');
const menuRows = p => fileMenu(p).locator('.mi:not(.head)').evaluateAll(es => es.map(e => e.querySelector('.ml').textContent));
const toastSays = (p, re) => p.waitForFunction(s => new RegExp(s).test(document.querySelector('.toast')?.textContent || ''), re.source);

await test('copy: an image goes to the clipboard as a PNG from the ⋯ menu, y, mod-c and a right-click', async p => {
  await open(p, 'screenshot.png', '.media.img img');
  await catchClip(p);
  await F(p).locator('[data-k=more]').click();
  const rs = await menuRows(p);
  assert.ok(rs.includes('Copy image'), 'Copy image in the menu');
  await fileMenu(p).getByText('Copy image').click();
  assert.deepEqual(await clipped(p, 1), { t: 'image/png', w: 2400, h: 1500 }, 'the image at its own size');
  await toastSays(p, /Copied screenshot\.png as an image/);
  await keys(p, 'y');
  await clipped(p, 2);
  await p.keyboard.press('Control+c');
  await clipped(p, 3);
  const b = await F(p).locator('.media .frame').boundingBox();
  await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: 'right' });
  await fileMenu(p).waitFor();
  assert.deepEqual(await menuRows(p), ['Copy image'], 'a right-click offers Copy image');
  await p.keyboard.press('Enter');
  await clipped(p, 4);
  await fileMenu(p).waitFor({ state: 'detached' });
});

await test('copy: an SVG\'s Preview copies the image, its Source the contents', async p => {
  await open(p, 'mark.svg', '.media.img img');
  await catchClip(p);
  await F(p).locator('[data-k=more]').click();
  let rs = await menuRows(p);
  assert.ok(rs.includes('Copy image') && !rs.includes('Copy contents'), 'Preview: Copy image only');
  await fileMenu(p).getByText('Copy image').click();
  assert.equal((await clipped(p, 1)).t, 'image/png');
  await F(p).getByRole('button', { name: 'Source', exact: true }).click();
  await F(p).locator('.src .cm-editor').waitFor();
  await F(p).locator('[data-k=more]').click();
  rs = await menuRows(p);
  assert.ok(rs.includes('Copy contents') && !rs.includes('Copy image'), 'Source: Copy contents only');
  await fileMenu(p).getByText('Copy contents').click();
  await toastSays(p, /Copied the contents of mark\.svg/);
  assert.match(await reg(p), /^<svg/, 'the source');
});

await test('copy: a PDF\'s ⋯ menu copies the PDF itself, as a file', async p => {
  await open(p, 'store-design.pdf', '.textLayer span');
  await F(p).locator('[data-k=more]').click();
  const rs = await menuRows(p);
  assert.ok(rs.includes('Copy PDF') && !rs.includes('Copy image') && !rs.includes('Copy contents'), 'one row: Copy PDF');
  await fileMenu(p).getByText('Copy PDF').click();
  await toastSays(p, /Copied store-design\.pdf/);
  assert.match(await p.evaluate(() => window.__copiedFile), /:.*\/docs\/store-design\.pdf$/, 'the file, on its machine');
});
