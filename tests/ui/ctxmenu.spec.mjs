// Right-click menus beyond the sidebar (Josh, 2026-12-03): the Files tree, the file editor, tabs and the tab bar, your
// own messages, Changes, the terminal. Each is the shared menu at the pointer; a letter picks a row. Also: mod-c
// copies a chat selection as y does.
import { assert, keys, mod, settle, test as base } from './harness.mjs';

const test = (name, fn, o = {}) => base(name, fn, { viewport: { width: 1600, height: 900 }, ...o });
const THREAD = 'Fix session-restore race';
const menu = p => p.locator('.menu.ctx-menu');
const labels = p => menu(p).locator('.mi:not(.head) .ml').allInnerTexts();
const clip = p => p.evaluate(() => navigator.clipboard.readText());
const grant = p => p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
async function cmd(p, c) {
  await p.keyboard.press('Control+Space'); await p.keyboard.press(':');
  await p.locator('.menu.cmd').waitFor(); await p.keyboard.type(c); await p.keyboard.press('Enter'); await settle(p, 200);
}
async function open(p, title = THREAD) { await p.locator('#side').getByText(title, { exact: true }).first().click(); await settle(p, 300); }
async function files(p) {
  await open(p); await cmd(p, 'filesview');
  const tree = p.locator('.pane.focus .files-v .ptree'); await tree.locator('[role=treeitem]').first().waitFor();
  return tree;
}

test('files tree: a file row\'s menu has the ⋯ menu\'s path rows; Y copies its path, C its contents', async p => {
  await grant(p);
  const tree = await files(p);
  const row = tree.getByText('README.md', { exact: true });
  const box = await row.boundingBox();
  await row.click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual((await labels(p)).slice(1), ['Copy contents', 'Copy relative path', 'Copy remote URL']);
  assert.match((await labels(p))[0], /^(Reveal in|Show in)/);
  assert.deepEqual(await menu(p).locator('.mi kbd').allInnerTexts(), ['O', 'C', 'Y', 'U']);
  const m = await menu(p).boundingBox();
  assert.ok(m.y >= box.y && m.y < box.y + box.height + 4, 'at the pointer');
  await keys(p, 'y'); await settle(p, 200);
  assert.equal(await menu(p).count(), 0);
  assert.equal(await tree.locator('.rowcur .t').innerText(), 'README.md', 'the cursor moved onto the row');
  assert.equal(await clip(p), 'README.md');
  await row.click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'c'); await settle(p, 400);
  assert.match(await clip(p), /^# /, 'the file\'s text');
});

test('files tree: a folder has no Copy contents; shift-f10 opens the cursor row\'s menu', async p => {
  const tree = await files(p);
  await tree.locator('[role=treeitem].dir').first().click({ button: 'right' }); await settle(p, 200);
  assert.ok(!(await labels(p)).includes('Copy contents'));
  assert.equal((await labels(p)).length, 3);
  await keys(p, 'Escape'); await settle(p, 200);
  await keys(p, 'g g j');
  const cur = await p.locator('.pane.focus .files-v .rowcur').boundingBox();
  await keys(p, 'Shift+F10'); await settle(p, 200);
  assert.equal(await menu(p).count(), 1, 'opened from the keyboard');
  const m = await menu(p).boundingBox();
  assert.ok(m.y >= cur.y + cur.height && m.y - (cur.y + cur.height) < 10, 'just under the cursor row');
});

test('file editor: a right-click keeps the selection and offers Cut, Copy and Paste; C copies it and V pastes', async p => {
  await grant(p);
  const tree = await files(p);
  await tree.getByText('README.md', { exact: true }).click();
  await p.locator('.pane.focus .file-v .cm-editor').first().waitFor(); await settle(p, 300);
  if (await p.locator('.pane.focus .file-v .md-live').count()) { await keys(p, 'g p'); await p.waitForFunction(() => !document.querySelector('.pane.focus .file-v .md-live')); }
  const line = p.locator('.pane.focus .file-v .cm-line').nth(2);
  await line.dblclick({ position: { x: 20, y: 8 } }); await settle(p, 200);
  const word = await p.evaluate(() => window.__skein.cm('.pane.focus .file-v .src').sel);
  assert.ok(word.length > 1, 'a word selected');
  await line.click({ button: 'right', position: { x: 20, y: 8 } }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Cut', 'Copy', 'Paste']);
  assert.equal(await p.evaluate(() => window.__skein.cm('.pane.focus .file-v .src').sel), word, 'the right-click kept the selection');
  assert.deepEqual(await menu(p).locator('.mi kbd').allInnerTexts(), ['X', 'C', 'V']);
  assert.equal(await menu(p).locator('.mi svg').count(), 0, 'no icons, like a native edit menu');
  await keys(p, 'c'); await settle(p, 200);
  assert.equal(await clip(p), word);
  // nothing selected: Cut and Copy are off, Paste puts the clipboard in at the cursor
  await keys(p, 'Escape g g 0');
  const before = await p.evaluate(() => window.__skein.cm('.pane.focus .file-v .src').text);
  await p.locator('.pane.focus .file-v .cm-line').first().click({ button: 'right', position: { x: 2, y: 8 } }); await settle(p, 200);
  assert.deepEqual(await menu(p).locator('.mi.off .ml').allInnerTexts(), ['Cut', 'Copy']);
  await keys(p, 'v'); await settle(p, 300);
  const after = await p.evaluate(() => window.__skein.cm('.pane.focus .file-v .src').text);
  assert.equal(after.length, before.length + word.length, 'pasted');
});

test('tabs: a thread tab\'s menu has the tab rows then the sidebar\'s; Split right moves it to a new pane', async p => {
  await open(p);
  await cmd(p, 'tabnew'); await settle(p, 200);
  const tabs = p.locator('.pane.focus .tb .tab');
  assert.equal(await tabs.count(), 2);
  await tabs.first().click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Close', 'Close others', 'Split right', 'Split down', 'Pop out', 'Rename', 'Pin', 'Mark as unread', 'Move…', 'Add to group…', 'Archive']);
  // t1 is running: its state already shows, so no Mark as unread (as in the sidebar)

  await menu(p).getByText('Split right').click(); await settle(p, 300);
  assert.equal(await p.locator('.pane').count(), 2, 'a new pane');
  assert.equal(await p.locator('.pane.focus .tb .tab').count(), 1);
  assert.match(await p.locator('.pane.focus .tb .tab').innerText(), /Fix session/);
  // a pane's only tab cannot split
  await p.locator('.pane.focus .tb .tab').click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual(await menu(p).locator('.mi.off .ml').allInnerTexts(), ['Close others', 'Split right', 'Split down', 'Mark as unread']);
});

test('tabs: Close others leaves one tab; Rename opens the sidebar row for editing; :tabmenu opens it from the keyboard', async p => {
  await open(p);
  await cmd(p, 'tabnew'); await cmd(p, 'tabnew'); await settle(p, 200);
  const tabs = p.locator('.pane.focus .tb .tab');
  assert.equal(await tabs.count(), 3);
  await tabs.first().click({ button: 'right' }); await settle(p, 200);
  await menu(p).getByText('Close others').click(); await settle(p, 300);
  assert.equal(await tabs.count(), 1);
  await cmd(p, 'sidebar'); await settle(p, 300);
  assert.equal(await p.evaluate(() => window.__skein.S.sideOpen), false);
  await tabs.first().click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'r'); await settle(p, 300);
  assert.equal(await p.evaluate(() => window.__skein.S.sideEdit), 'thread:t1');
  assert.equal(await p.locator('#side .row input, #side .row [contenteditable]').count() > 0, true, 'editing in the sidebar');
  await keys(p, 'Escape');
  await cmd(p, 'tabmenu'); await settle(p, 200);
  assert.equal(await menu(p).count(), 1);
  assert.equal((await labels(p))[0], 'Close');
});

test('tab bar: a right-click on its empty part offers the pane rows; New tab adds one', async p => {
  await open(p);
  const bar = p.locator('.pane.focus .tb .drag');
  await bar.click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['New tab', 'Split right', 'Split down', 'Zoom pane', 'Close pane']);
  assert.deepEqual(await menu(p).locator('.mi.off .ml').allInnerTexts(), ['Zoom pane'], 'one pane: nothing to zoom');
  await menu(p).getByText('New tab').click(); await settle(p, 300);
  assert.equal(await p.locator('.pane.focus .tb .tab').count(), 2);
});

test('chat: your message\'s menu edits it or copies it; shift-f10 on it in the reader opens the same menu', async p => {
  await grant(p);
  await open(p);
  const msg = p.locator('.pane.focus .keep.on .m-user').first();
  await msg.click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Edit and resend', 'Copy']);
  assert.equal(await p.locator('.pane.focus .keep.on .m-edit').count(), 0, 'a right-click does not start editing');
  await keys(p, 'y'); await settle(p, 200);
  assert.match(await clip(p), /stale `lastActive`/, 'the message as written');
  await msg.click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'e'); await settle(p, 300);
  assert.equal(await p.locator('.pane.focus .keep.on .m-edit').count(), 1, 'editing');
  await keys(p, 'Escape Escape'); await settle(p, 300);
  // from the keyboard: the reader on your message (g g from a reply), then shift-f10
  await open(p, 'Profile slow orders query');
  await p.locator('.pane.focus .keep.on .m-asst').getByText('build it on a', { exact: false }).first().click(); await settle(p);
  await keys(p, 'g g Shift+F10'); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Edit and resend', 'Copy'], 'the same menu from the keyboard');
  await keys(p, 'Escape'); await settle(p, 200);
  // a reply has no menu of its own (its links still do)
  await p.locator('.pane.focus .keep.on .m-asst').getByText('build it on a', { exact: false }).first().click({ button: 'right' }); await settle(p, 200);
  assert.equal(await menu(p).count(), 0);
});

for (const os of ['mac', 'win']) {
  test(`chat (${os}): ${os === 'mac' ? 'cmd' : 'ctrl'}-c copies a reader selection as y does`, async p => {
    await grant(p);
    await p.evaluate(() => navigator.clipboard.writeText('-'));
    await open(p, 'Profile slow orders query');
    await p.locator('.pane.focus .keep.on .m-asst').getByText('build it on a', { exact: false }).first().click(); await settle(p);
    await keys(p, `0 v $ ${os === 'mac' ? 'Meta' : 'Control'}+c`);
    assert.equal(await clip(p), 'build it on a replica first');
  }, { os });
}

test('changes: a tree row\'s menu stages and reverts; a folder\'s works on every file in it; a header has the same menu', async p => {
  await open(p); await cmd(p, 'changes');
  const tree = p.locator('.pane.focus .changes .ctree'); await tree.locator('.tf').nth(1).waitFor(); await settle(p, 300);
  const row = tree.locator('.tf', { hasText: 'store.ts' }).filter({ hasNotText: 'test' }).first();
  await row.click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Open file', 'Copy relative path', 'Stage', 'Revert']);
  await keys(p, 's'); await settle(p, 500);
  await row.click({ button: 'right' }); await settle(p, 200);
  assert.equal((await labels(p))[2], 'Unstage', 'staged now');
  await keys(p, 'Escape');
  await tree.locator('.td').first().click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual((await labels(p)).slice(1), ['Revert all']);
  await keys(p, 'Escape');
  await p.locator('.pane.focus .changes .cfile summary').first().click({ button: 'right', position: { x: 8, y: 8 } }); await settle(p, 200);
  assert.equal((await labels(p))[0], 'Open file');
  await keys(p, 'Escape');
  // the cursor's file from the keyboard
  await p.locator('.pane.focus .changes .tool-b').click({ position: { x: 300, y: 4 } }).catch(() => {});
  await keys(p, 'Escape g g Shift+F10'); await settle(p, 200);
  assert.equal(await menu(p).count(), 1);
});

test('terminal: a right-click offers Copy, Paste and Select all; Select all then Copy copies the screen', async p => {
  await grant(p);
  await open(p); await cmd(p, 'shell'); await settle(p, 800);
  const term = p.locator('.pane.focus .xterm').first(); await term.waitFor();
  await term.click({ button: 'right', position: { x: 100, y: 40 } }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Copy', 'Paste', 'Select all']);
  assert.deepEqual(await menu(p).locator('.mi.off .ml').allInnerTexts(), ['Copy'], 'nothing selected');
  await keys(p, 'a'); await settle(p, 200);
  await term.click({ button: 'right', position: { x: 100, y: 40 } }); await settle(p, 200);
  assert.deepEqual(await menu(p).locator('.mi.off .ml').allInnerTexts(), []);
  await keys(p, 'c'); await settle(p, 200);
  assert.ok((await clip(p)).trim().length > 0, 'copied the text');
});
