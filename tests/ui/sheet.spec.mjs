// CSV files in the file view: Preview is a spreadsheet over the file's text (views/tools/SheetView.tsx), Source the
// text. The fake repo's docs/usage.csv has 7 columns: a header, quoted cells (one with a line break), a short row
// (row 5), then 200 plain rows. What an edit does to the text is unit-tested in csv.test.ts.
import { assert, keys, mode, mod, settle, test as base } from './harness.mjs';

const test = (name, fn, o = {}) => base(name, fn, { viewport: { width: 2400, height: 900 }, timeout: 15000, ...o });
const F = p => p.locator('.pane.focus .file-v');
const sheet = p => F(p).locator('.csv-v');
const field = p => sheet(p).locator('textarea');

async function open(p, name = 'usage.csv') {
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
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .files-v .ptree [role=treeitem]').length === 1 || document.querySelectorAll('.pane.focus .files-v .ptree .pr').length < 4);
  await p.keyboard.press('Enter');
  await sheet(p).waitFor();
  await settle(p, 300);
}
const disk = p => p.evaluate(() => window.__skein.api.fs.read('local', '~/projects/skein/docs/usage.csv'));
const lines = async p => (await disk(p)).split('\n');
/** The cursor, as a spreadsheet names it: B3. */
const at = p => sheet(p).evaluate(el => el.querySelector('.sh-col.on')?.textContent + el.querySelector('.sh-n.on')?.textContent);
const cellBox = (p, r, col) => p.evaluate(([r, col]) => {
  const el = document.querySelector('.pane.focus .csv-v'), h = [...el.querySelectorAll('.sh-col')].find(x => x.textContent === col).getBoundingClientRect();
  const row = [...el.querySelectorAll('.sh-r')].find(x => x.querySelector('.sh-n').textContent === String(r)).getBoundingClientRect();
  return { x: h.left + h.width / 2, y: row.top + row.height / 2, right: h.right, head: h.top + h.height / 2, left: el.getBoundingClientRect().left + 12 };
}, [r, col]);
const text = (p, r, col) => sheet(p).evaluate((el, [r, i]) => {
  const row = [...el.querySelectorAll('.sh-r')].find(x => x.querySelector('.sh-n').textContent === String(r)); return row.querySelector(`.sh-c[aria-colindex="${i + 1}"] > span`)?.textContent;
}, [r, col.charCodeAt(0) - 65]);
const save = async p => { await p.keyboard.press(`${mod}+s`); await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty')); };
const dirty = p => p.locator('.pane.focus .tab.on.dirty').count();
const selected = p => sheet(p).locator('.sh-c.in').count();

await test('csv: opens as a spreadsheet, quotes read, header kept in view, only what is on screen drawn', async p => {
  await open(p);
  assert.equal(await F(p).locator('.seg[aria-label="Preview or source"] button.on').innerText(), 'Preview');
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await at(p), 'A1');
  assert.equal(await text(p, 2, 'G'), 'Release week, mostly reviews');
  assert.equal(await text(p, 4, 'G'), 'First line↵Second line');
  assert.ok(await sheet(p).locator('.sh-r').count() < 60, 'a screenful of rows');
  const clipped = await sheet(p).locator('.sh-c > span').evaluateAll(els => els.filter(e => e.scrollWidth > e.clientWidth).map(e => e.textContent));
  assert.deepEqual(clipped, [], 'columns fit what they hold');
  await keys(p, 'G');
  assert.equal(await at(p), 'A205');
  const [h, b] = await sheet(p).evaluate(el => [el.querySelector('.sh-r.head').getBoundingClientRect().top - el.getBoundingClientRect().top, el.querySelector('.sh-c.cur').getBoundingClientRect().bottom - el.getBoundingClientRect().bottom]);
  assert.equal(Math.round(h), 26, 'the header row stays under the letters');
  assert.ok(b <= 1, 'the last row is in view');
});

await test('csv: Vim moves the cell cursor, with counts', async p => {
  await open(p);
  await keys(p, '3 j 2 l'); assert.equal(await at(p), 'C4');
  await keys(p, '$'); assert.equal(await at(p), 'G4');
  await keys(p, 'w'); assert.equal(await at(p), 'A5');
  await keys(p, 'b'); assert.equal(await at(p), 'G4');
  await keys(p, '0 1 2 G'); assert.equal(await at(p), 'A12');
  await keys(p, 'g g'); assert.equal(await at(p), 'A1');
  await keys(p, 'k h'); assert.equal(await at(p), 'A1');
});

await test('csv: typing in a cell edits the file, and only that cell of it', async p => {
  await open(p);
  const was = await lines(p);
  await keys(p, 'j 6 l a');
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await field(p).inputValue(), 'Release week, mostly reviews');
  await p.keyboard.type('!');
  assert.equal(await dirty(p), 1, 'unsaved as it is typed');
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  await save(p);
  const now = await lines(p);
  assert.equal(now[1], was[1].replace('reviews', 'reviews!'), 'the other quoted cells are as they were');
  assert.deepEqual(now.slice(2), was.slice(2));
  await keys(p, 'u');
  assert.equal(await text(p, 2, 'G'), 'Release week, mostly reviews');
  await keys(p, 'Control+r');
  assert.equal(await text(p, 2, 'G'), 'Release week, mostly reviews!');
});

await test('csv: c replaces, jk leaves, tab and enter go on typing, past the last row a new one only if typed in', async p => {
  await open(p);
  await keys(p, 'j j l c c');
  await p.keyboard.type('Cod, ex'); await p.keyboard.press('Tab'); await p.keyboard.type('X'); await p.keyboard.press('Enter');
  assert.equal(await at(p), 'C4');
  assert.equal(await field(p).evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd)), 'Sonnet', 'the next cell, its text selected');
  await p.keyboard.type('Yjk', { delay: 20 });
  assert.equal(await mode(p), 'NORMAL', 'jk, the vimrc\'s insert map');
  assert.equal(await text(p, 4, 'C'), 'Y');
  await keys(p, 'G 0 a'); await p.keyboard.press('Enter');
  assert.equal(await at(p), 'A206');
  await keys(p, 'Escape');
  assert.equal(await at(p), 'A205', 'nothing typed: no row');
  await save(p);
  const now = await lines(p);
  assert.ok(now[2].startsWith('2026-12-01,"Cod, ex",X,6'), now[2]);
  assert.equal(now.length, 207);
});

await test('csv: dd, p, o and yy work on rows; x and v on cells', async p => {
  await open(p);
  const was = await lines(p);
  await keys(p, 'j j d d p');
  assert.equal(await at(p), 'A4');
  await keys(p, 'o'); await p.keyboard.type('new'); await keys(p, 'Escape');
  assert.equal(await text(p, 5, 'A'), 'new');
  await keys(p, 'u');
  assert.notEqual(await text(p, 5, 'A'), 'new', 'the row and its text are one undo step');
  await keys(p, 'u u');
  assert.equal(await dirty(p), 0, 'back to the file as it was');
  await keys(p, 'l v j l');
  assert.equal(await mode(p), 'VISUAL');
  assert.equal(await selected(p), 4);
  await p.locator('.seltb').waitFor();
  await keys(p, 'x');
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await p.locator('.seltb').count(), 0);
  await save(p);
  let now = await lines(p);
  assert.equal(now[2], was[2].replace('Codex,GPT-6.3', ','));
  await keys(p, 'j j j p');
  await save(p);
  now = await lines(p);
  assert.match(now[6], /^2026-12-03,Claude Code,Opus|^2026-12-03,Codex,GPT-6.3/, 'put over the cells at the cursor');
  await keys(p, 'V'); assert.equal(await mode(p), 'V-LINE');
  await keys(p, 'j d');
  await save(p);
  assert.equal((await lines(p)).length, was.length - 2, 'V d takes the rows');
});

await test('csv: a click selects, a drag selects a range, a double click types, a letter takes the column', async p => {
  await open(p);
  let b = await cellBox(p, 3, 'B');
  await p.mouse.click(b.x, b.y);
  assert.equal(await at(p), 'B3'); assert.equal(await mode(p), 'NORMAL');
  const to = await cellBox(p, 5, 'D');
  await p.mouse.move(b.x, b.y); await p.mouse.down(); await p.mouse.move(to.x, to.y, { steps: 5 }); await p.mouse.up();
  await settle(p);
  assert.equal(await selected(p), 9);
  await p.locator('.seltb').getByText('Add to Chat').waitFor();
  await p.mouse.dblclick(b.x, b.y);
  await field(p).waitFor();
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('!');
  await p.mouse.click(to.x, to.y);
  assert.equal(await field(p).count(), 0, 'a click elsewhere keeps the edit and leaves the cell');
  assert.equal(await text(p, 3, 'B'), 'Codex!');
  await p.mouse.click(b.x, b.head);
  assert.ok(await selected(p) > 20, 'the whole column');
  await p.mouse.click(b.left, b.y);
  assert.equal(await selected(p), 7, 'the whole row');
  // a column's edge resizes it, and a double click there fits it
  const w = () => sheet(p).locator('.sh-col').nth(1).evaluate(e => e.offsetWidth), w0 = await w();
  await p.mouse.move(b.right - 1, b.head); await p.mouse.down(); await p.mouse.move(b.right + 59, b.head, { steps: 4 }); await p.mouse.up();
  assert.equal(await w(), w0 + 60);
  await p.mouse.dblclick(b.right + 59, b.head);
  await settle(p);
  assert.ok(Math.abs(await w() - w0) < 12, 'fitted again');
});

await test('csv: the right-click menu adds and deletes rows and columns', async p => {
  await open(p);
  const was = await lines(p), b = await cellBox(p, 3, 'B');
  const pick = async name => { await p.mouse.click(b.x, b.y, { button: 'right' }); await p.locator('.ctx-menu').getByText(name, { exact: true }).click(); await settle(p); };
  await pick('Insert column left');
  assert.equal(await text(p, 1, 'C'), 'Harness');
  await pick('Delete column');
  await pick('Insert row above');
  assert.equal(await text(p, 4, 'B'), 'Codex');
  await pick('Delete row');
  assert.equal(await dirty(p), 0, 'each undoes the other to the letter');
  await pick('Delete column');
  await save(p);
  const now = await lines(p);
  assert.equal(now[0], was[0].replace('Harness,', ''));
  assert.ok(now.includes('2026-12-02'), 'the short row too');
});

await test('csv: / finds cells; g p and the switch keep the place in Source and back', async p => {
  await open(p);
  await keys(p, '/'); await p.keyboard.type('second line'); await p.keyboard.press('Enter');
  await settle(p);
  assert.equal(await at(p), 'G4');
  assert.ok(await sheet(p).locator('.hit').count(), 'the match is lit');
  await keys(p, 'Escape'); assert.equal(await sheet(p).locator('.hit').count(), 0);
  await keys(p, '9 G 0 l g p');
  await F(p).locator('.cm-editor').waitFor(); await settle(p);
  const pos = await p.evaluate(() => { const c = window.__skein.cm('.pane.focus .src .cm-editor'); return [c.line, c.col]; });
  assert.deepEqual(pos, [10, 11], 'the line and column of B9 (a cell above has a line break)');
  await keys(p, 'j j g p');
  await sheet(p).waitFor(); await settle(p);
  assert.equal(await at(p), 'B11');
});

await test('csv: copy and paste are a spreadsheet\'s (tabs), and one value fills a selection', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(p);
  await keys(p, 'j l v j l'); await p.keyboard.press(`${mod}+c`);
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'Claude Code\tOpus\nCodex\tGPT-6.3');
  await keys(p, 'Escape');
  await p.evaluate(() => navigator.clipboard.writeText('a\tb\r\nc\td\r\n'));
  await keys(p, '6 G 0'); await p.keyboard.press(`${mod}+v`); await settle(p);
  assert.deepEqual([await text(p, 6, 'A'), await text(p, 6, 'B'), await text(p, 7, 'A'), await text(p, 7, 'B')], ['a', 'b', 'c', 'd']);
  await p.evaluate(() => navigator.clipboard.writeText('z'));
  await keys(p, 'v j l'); await p.keyboard.press(`${mod}+v`); await settle(p);
  assert.deepEqual([await text(p, 6, 'A'), await text(p, 7, 'B')], ['z', 'z']);
});

await test('csv: Vim keys off, it is any spreadsheet', async p => {
  await open(p);
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  await settle(p);
  await keys(p, 'ArrowDown ArrowRight');
  assert.equal(await at(p), 'B2');
  await p.keyboard.type('Hi there'); await p.keyboard.press('Enter');
  assert.equal(await text(p, 2, 'B'), 'Hi there', 'typing replaces'); assert.equal(await at(p), 'B3');
  assert.equal(await field(p).count(), 0, 'enter goes down and stops');
  await keys(p, 'F2'); await p.keyboard.type('zzz'); await keys(p, 'Escape');
  assert.equal(await text(p, 3, 'B'), 'Codex', 'esc cancels');
  await keys(p, 'Shift+ArrowDown Shift+ArrowRight'); assert.equal(await selected(p), 4);
  await keys(p, 'Delete'); assert.equal(await text(p, 3, 'B'), '');
  await p.keyboard.press(`${mod}+z`); await p.keyboard.press(`${mod}+z`); await settle(p);
  assert.equal(await text(p, 2, 'B'), 'Claude Code'); assert.equal(await dirty(p), 0);
});

await test('csv: an agent\'s edit on disk shows; a selection quotes into the chat', async p => {
  await open(p);
  await keys(p, '3 j');
  const t = await disk(p);
  await p.evaluate(x => window.__fakeEdit('docs/usage.csv', x), t.replace('Codex,GPT-6.3,6', 'Codex,GPT-7,6'));
  await p.waitForFunction(() => document.querySelector('.pane.focus .csv-v').textContent.includes('GPT-7'));
  assert.equal(await at(p), 'A4', 'the cursor stays'); assert.equal(await dirty(p), 0);
  await keys(p, 'k l v l'); await p.keyboard.press(`${mod}+l`);
  await p.locator('.comp .cm-content', { hasText: 'Codex,GPT-7' }).first().waitFor();
});
