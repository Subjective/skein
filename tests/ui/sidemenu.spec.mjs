// The sidebar's right-click menus (Josh, 2026-12-03): a thread's (Rename, Pin, Mark as unread, Move, Archive) and a
// project's (Pin, Rename, Reveal, Archive chats, Remove project), by mouse and by keyboard, with letter accelerators.
import { assert, keys, page, settle, test } from './harness.mjs';

const ldr = (p, k) => keys(p, `Control+Space ${k}`);
const S = (p, f) => p.evaluate(f);
const th = (p, id) => p.evaluate(i => window.__skein.S.threads.find(t => t.id === i), id);
const menu = p => p.locator('.menu.side-menu');
const labels = p => menu(p).locator('.mi:not(.head) .ml').allInnerTexts();
const row = (p, title) => p.locator('#side .row', { hasText: title }).first();
const dir = (p, name) => p.locator('#side .s-d', { hasText: name }).first();
/** Focus the sidebar and walk its cursor to `item` (a thread id or 'fold:<key>'). */
async function cursorTo(p, item) {
  await ldr(p, 'h'); await keys(p, 'g g');
  for (let i = 0; i < 40; i++) {
    if (await S(p, () => window.__skein.S.sideCursor) === item) return;
    await keys(p, 'j');
  }
  throw new Error(`cursor never reached ${item}`);
}

test('sidebar menu: a right-click on a thread opens its menu there, with letters; P pins it', async p => {
  const r = row(p, 'Add timestamps to chat rows');
  const box = await r.boundingBox();
  await r.click({ button: 'right', position: { x: 60, y: 10 } }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Rename', 'Pin', 'Mark as unread', 'Move…', 'Add to group…', 'Archive']);
  assert.deepEqual(await menu(p).locator('.mi kbd').allInnerTexts(), ['R', 'P', 'U', 'M', 'G', 'A']);
  assert.equal(await menu(p).locator('.msep').count(), 1, 'a rule before Move and Archive');
  const m = await menu(p).boundingBox();
  assert.ok(Math.abs(m.x - (box.x + 60)) < 3 && m.y - (box.y + 10) >= 0 && m.y - (box.y + 10) < 8, 'opens at the pointer');
  assert.equal(await S(p, () => window.__skein.S.sideCursor), 't3', 'the cursor moves onto the row');
  await keys(p, 'p'); await settle(p, 200);
  assert.equal(await menu(p).count(), 0, 'a letter picks and closes');
  assert.equal((await th(p, 't3')).pinned, true);
  assert.ok(await p.locator('#side .sidebar-group').first().getByText('Add timestamps to chat rows').count(), 'now under Pinned');
  await row(p, 'Add timestamps to chat rows').click({ button: 'right' }); await settle(p, 200);
  assert.equal(await menu(p).locator('.mi').nth(1).locator('.ml').innerText(), 'Unpin');
  await menu(p).getByText('Unpin').click(); await settle(p, 200);
  assert.equal((await th(p, 't3')).pinned, false);
});

test('sidebar menu: Rename edits the row in place; Mark as unread shows the dot and Mark as read clears it', async p => {
  await row(p, 'Tidy PowerShell profile').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'u'); await settle(p, 200);
  assert.equal((await th(p, 't4')).status, 'unread');
  assert.equal(await row(p, 'Tidy PowerShell profile').locator('.st .dot').count(), 1, 'the blue dot');
  await row(p, 'Tidy PowerShell profile').click({ button: 'right' }); await settle(p, 200);
  assert.equal(await menu(p).getByText('Mark as read').count(), 1);
  await keys(p, 'u'); await settle(p, 200);
  assert.equal((await th(p, 't4')).status, 'idle');
  // the thread on screen stays unread once marked, until you open it again
  await row(p, 'Tidy PowerShell profile').click(); await settle(p, 500);
  await row(p, 'Tidy PowerShell profile').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'u'); await settle(p, 500);
  assert.equal((await th(p, 't4')).status, 'unread', 'marked on screen, it stays unread');
  await row(p, 'Tidy PowerShell profile').click(); await settle(p, 500);
  assert.equal((await th(p, 't4')).status, 'idle', 'opening it again reads it');
  // running and waiting threads already show their state: no Mark as unread
  await row(p, 'Fix session-restore race').click({ button: 'right' }); await settle(p, 200);
  assert.equal(await menu(p).locator('.mi.off .ml').innerText(), 'Mark as unread');
  await keys(p, 'Escape'); await settle(p, 100);
  await row(p, 'Tidy PowerShell profile').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'r'); await settle(p, 200);
  const input = p.locator('#side .sidebar-name-input');
  assert.equal(await input.inputValue(), 'Tidy PowerShell profile');
  await input.fill('Tidy shell profile'); await keys(p, 'Enter'); await settle(p, 200);
  assert.equal((await th(p, 't4')).title, 'Tidy shell profile');
});

test('sidebar menu: from the keyboard, . shift-f10 and the menu key open it under the cursor row; esc gives the keys back', async p => {
  await cursorTo(p, 't3');
  for (const k of ['Period', 'Shift+F10', 'ContextMenu']) {
    await keys(p, k); await settle(p, 200);
    assert.equal(await menu(p).count(), 1, `${k} opens the menu`);
    const m = await menu(p).boundingBox(), r = await row(p, 'Add timestamps to chat rows').boundingBox();
    assert.ok(m.y >= r.y + r.height - 2 && m.y < r.y + r.height + 8, `${k}: under the row`);
    await keys(p, 'j'); await settle(p, 60);
    assert.equal(await menu(p).locator('.mi.sel .ml').innerText(), 'Pin', 'j moves in the menu');
    await keys(p, 'Escape'); await settle(p, 150);
    assert.equal(await menu(p).count(), 0);
    assert.equal(await S(p, () => window.__skein.S.sideFocus), true, 'the sidebar has the keys again');
  }
  // the sidebar's own keys: r renames, u marks unread, without the menu
  await keys(p, 'u'); await settle(p, 150);
  assert.equal((await th(p, 't3')).status, 'unread');
  await keys(p, 'r'); await settle(p, 150);
  assert.equal(await p.locator('#side .sidebar-name-input').count(), 1);
  await keys(p, 'Escape'); await settle(p, 150);
  assert.equal((await th(p, 't3')).title, 'Add timestamps to chat rows');
});

test('sidebar menu: a project pins to the top of its machine, saved with the UI state; p pins from the keyboard too', async p => {
  const order = () => p.$$eval('#side .s-d[data-machine="local"]', ds => ds.map(d => d.dataset.dir));
  assert.deepEqual((await order()).slice(0, 2), ['~/projects/skein', '~/projects/dotfiles']);
  await dir(p, 'dotfiles').click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Pin', 'Rename', 'Reveal in File Explorer', 'Archive chats', 'Remove project']);
  assert.equal(await menu(p).locator('.msep').count(), 3);
  await keys(p, 'p'); await settle(p, 300);
  assert.equal((await order())[0], '~/projects/dotfiles', 'pinned first');
  assert.equal(await dir(p, 'dotfiles').locator('.dpin').count(), 1, 'with a pin mark');
  // on hover the pin fades for the compose button in its place, which takes the click
  await dir(p, 'dotfiles').hover(); await settle(p, 300);
  assert.ok(await dir(p, 'dotfiles').locator('.add').evaluate(b => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), 'compose button under the pointer');
  await settle(p, 500);   // the UI state saves after 400 ms
  assert.deepEqual((await S(p, () => window.__skein.api.app.load('ui'))).pinnedDirs, { local: ['~/projects/dotfiles'] }, 'saved with the UI state');
  await cursorTo(p, 'fold:local:~/projects/dotfiles');
  await keys(p, 'p'); await settle(p, 200);
  assert.equal((await order())[0], '~/projects/skein', 'p unpins it');
});

test('sidebar menu: Reveal on this computer; a remote project says why it cannot', async p => {
  await dir(p, 'dotfiles').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'o'); await settle(p, 200);
  assert.deepEqual(await S(p, () => window.__revealed), ['~/projects/dotfiles']);
  await dir(p, 'trade-ticker').click({ button: 'right' }); await settle(p, 200);
  const rv = menu(p).locator('.mi', { hasText: 'Reveal' });
  assert.ok(await rv.evaluate(e => e.classList.contains('off')), 'disabled on an SSH machine');
  assert.equal(await rv.locator('.mh').innerText(), 'Not on this computer');
});

test('sidebar menu: Archive chats archives the project\'s threads with one Undo; the project stays', async p => {
  await dir(p, 'skein').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'a'); await settle(p, 300);
  const live = () => S(p, () => window.__skein.S.threads.filter(t => t.dir === '~/projects/skein' && t.machine === 'local' && !t.side && !t.archived).map(t => t.id));
  assert.deepEqual(await live(), []);
  assert.equal(await dir(p, 'skein').count(), 1, 'the project is still listed');
  assert.match(await p.locator('.toast').innerText(), /Archived \d+ threads in skein/);
  await p.locator('.toast').getByText('Undo').click(); await settle(p, 300);
  assert.ok((await live()).length >= 3, 'Undo brings them all back');
  assert.ok(!(await S(p, () => window.__skein.S.projects.local || [])).includes('~/projects/skein'), 'and forgets the kept empty project');
});

test('sidebar menu: Remove project takes it out of the sidebar, archiving its threads; Undo puts it back', async p => {
  await dir(p, 'dotfiles').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'p'); await settle(p, 200);   // pinned, to check Undo keeps that
  await dir(p, 'dotfiles').click({ button: 'right' }); await settle(p, 200);
  await menu(p).getByText('Remove project').click(); await settle(p, 300);
  assert.equal(await dir(p, 'dotfiles').count(), 0);
  assert.equal((await th(p, 't4')).archived, true, 'its threads are archived');
  assert.match(await p.locator('.toast').innerText(), /Removed dotfiles/);
  await p.locator('.toast').getByText('Undo').click(); await settle(p, 300);
  assert.equal(await dir(p, 'dotfiles').count(), 1);
  assert.equal((await th(p, 't4')).archived, false);
  assert.equal(await dir(p, 'dotfiles').locator('.dpin').count(), 1, 'still pinned');
});

test('sidebar menu: an archived thread offers Restore; a machine heading opens its own menu', async p => {
  await p.evaluate(() => window.__skein.api.threads.update('t4', { archived: true }));
  await p.waitForFunction(() => window.__skein.S.threads.find(t => t.id === 't4').archived);
  await p.locator('#side .s-h', { hasText: 'Archived' }).click(); await settle(p, 400);
  await row(p, 'Tidy PowerShell profile').click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual(await labels(p), ['Restore']);
  await keys(p, 'a'); await settle(p, 200);
  assert.equal((await th(p, 't4')).archived, false);
  await p.locator('#side .s-h[data-machine="linux"]').click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual(await p.locator('.menu .mi .ml').allInnerTexts(), ['Collapse section', 'Machine settings']);
});

// Josh, 2026-12-04: pinned threads and projects reorder by drag (a line shows where) and by J / K on the cursor.
const pinnedIds = p => p.$$eval('#side [data-k="h:pinned"] .row[data-thread]', rs => rs.map(r => r.dataset.thread));
async function dragTo(p, from, to, half) {
  const a = await from.boundingBox(), b = await to.boundingBox();
  await p.mouse.move(a.x + 60, a.y + a.height / 2); await p.mouse.down();
  const y = half === 'top' ? b.y + 4 : b.y + b.height - 4;
  for (let i = 1; i <= 8; i++) await p.mouse.move(a.x + 60, a.y + a.height / 2 + (y - a.y - a.height / 2) * i / 8);
  await settle(p, 60);
}

test('pinned threads: drag one above another to reorder, the rows part to show where; kept with the UI state', async p => {
  await p.evaluate(() => { for (const id of ['t3', 't4']) window.__skein.api.threads.update(id, { pinned: true }); });
  await p.waitForFunction(() => window.__skein.S.threads.filter(t => t.pinned).length === 3); await settle(p, 200);
  assert.deepEqual(await pinnedIds(p), ['t2', 't3', 't4']);
  const pinRow = id => p.locator(`#side [data-k="h:pinned"] .row[data-thread="${id}"]`);
  const ys = () => p.$$eval('#side [data-k="h:pinned"] .row[data-thread]', rs => Object.fromEntries(rs.map(r => [r.dataset.thread, Math.round(r.getBoundingClientRect().top)])));
  const y0 = await ys();
  await dragTo(p, pinRow('t4'), pinRow('t2'), 'top'); await settle(p, 400);
  const y1 = await ys();
  assert.equal(y1.t4, y0.t2, 'the dimmed row previews its place at the top');
  assert.ok(y1.t2 === y0.t3 && y1.t3 === y0.t4, `the others slide down a row (${JSON.stringify(y1)})`);
  assert.equal(await p.locator('.drop-into').count(), 0, 'no project lights up');
  await p.mouse.up(); await settle(p, 300);
  assert.deepEqual(await pinnedIds(p), ['t4', 't2', 't3']);
  assert.deepEqual(await ys(), { t4: y0.t2, t2: y0.t3, t3: y0.t4 }, 'each row in its new place, none left shifted');
  assert.deepEqual(await p.$$eval('#side .row', rs => rs.filter(r => r.style.transform).length), 0);
  assert.equal(await S(p, () => window.__skein.S.threads.find(t => t.id === 't4').dir), '~/projects/dotfiles', 'not moved to another project');
  await dragTo(p, pinRow('t4'), pinRow('t3'), 'bottom'); await p.mouse.up(); await settle(p, 300);
  assert.deepEqual(await pinnedIds(p), ['t2', 't3', 't4'], 'below the last row');
  await settle(p, 500);
  assert.deepEqual((await S(p, () => window.__skein.api.app.load('ui'))).pinOrder, ['t2', 't3', 't4']);
});

test('pinned threads: J / K move the cursor row down and up; a new pin goes last', async p => {
  await cursorTo(p, 't3');
  await keys(p, 'p'); await settle(p, 300);   // pinned: after t2
  assert.deepEqual(await pinnedIds(p), ['t2', 't3']);
  await keys(p, 'K'); await settle(p, 200);
  assert.deepEqual(await pinnedIds(p), ['t3', 't2']);
  assert.equal(await S(p, () => window.__skein.S.sideCursor), 't3', 'the cursor stays on it');
  await keys(p, 'K'); await settle(p, 200);
  assert.deepEqual(await pinnedIds(p), ['t3', 't2'], 'K at the top stays');
  await keys(p, 'J'); await settle(p, 200);
  assert.deepEqual(await pinnedIds(p), ['t2', 't3']);
});

test('pinned projects: J / K and drag reorder them among the pinned; the rest keep to their own group', async p => {
  const order = m => p.$$eval(`#side .s-d[data-machine="${m}"]`, ds => ds.map(d => d.dataset.dir.split('/').pop()));
  const [a, b] = await order('local');
  for (const d of [a, b, 'etl-config']) { await dir(p, d).click({ button: 'right' }); await settle(p, 150); await keys(p, 'p'); await settle(p, 200); }
  assert.deepEqual(await order('local'), [a, b]);
  assert.deepEqual(await order('linux'), ['etl-config', 'trade-ticker']);
  await cursorTo(p, `fold:local:${await dir(p, b).getAttribute('data-dir')}`);
  await keys(p, 'K'); await settle(p, 200);
  assert.deepEqual(await order('local'), [b, a]);
  assert.equal(await S(p, () => window.__skein.S.sideCursor), `fold:local:${await dir(p, b).getAttribute('data-dir')}`, 'the cursor stays on it');
  await keys(p, 'J'); await keys(p, 'J'); await settle(p, 200);
  assert.deepEqual(await order('local'), [a, b], 'J stops at the last pinned project');
  await dragTo(p, dir(p, b), dir(p, a), 'top'); await p.mouse.up(); await settle(p, 300);
  assert.deepEqual(await order('local'), [b, a]);
  assert.deepEqual((await S(p, () => window.__skein.S.pinnedDirs)).local.map(d => d.split('/').pop()), [b, a], 'kept as the pinned order');
  await dragTo(p, dir(p, 'trade-ticker'), dir(p, 'etl-config'), 'top');
  assert.equal(await p.locator('#side [data-drop-edge]').count(), 0, 'no line among the pinned for an unpinned project');
  await p.mouse.up(); await settle(p, 300);
  assert.deepEqual(await order('linux'), ['etl-config', 'trade-ticker']);
});
