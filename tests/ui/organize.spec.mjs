// The sidebar's Organize menu (Josh, 2026-12-18, Codex's filter menu): Organize by folder, group, harness or as a
// recent list; Sort by last updated, created or name; Show all, needs me or running. One button, f in the sidebar.
import { assert, keys, settle, test } from './harness.mjs';

const menu = p => p.locator('.menu.organize');
const checked = p => menu(p).locator('.mi:has(svg.i-check) .ml, .mi:has(.mr svg) .ml').allInnerTexts();
const open = async p => { await p.locator('#side [aria-label="Organize"]').click(); await menu(p).waitFor(); };
const heads = p => p.locator('#side .s-h > :first-child').allInnerTexts();
/** Thread rows as drawn, top to bottom, leaving out Archived (folded). */
const drawn = p => p.locator('#side .s-list .row[data-thread]').evaluateAll(rs => rs.filter(r => r.offsetParent && !r.closest('[inert]')).map(r => r.dataset.thread));
/** The threads j visits, top to bottom, until Archived. */
async function walked(p) {
  await keys(p, 'Control+Space h'); await keys(p, 'g g');
  const out = [];
  for (let i = 0; i < 60; i++) {
    const c = await p.evaluate(() => window.__skein.S.sideCursor);
    if (c === 'fold:h:archived') return out;
    if (c !== 'new' && !c.startsWith('fold:')) out.push(c);
    await keys(p, 'j');
  }
  throw new Error('never reached Archived');
}

test('organize: one button opens Organize, Sort by and Show, with the current choice in each checked', async p => {
  await open(p);
  assert.deepEqual(await menu(p).locator('.mi.head').allInnerTexts(), ['Organize', 'Sort by', 'Show']);
  assert.deepEqual(await menu(p).locator('.mi:not(.head) .ml').allInnerTexts(),
    ['By folder', 'By group', 'By harness', 'Recent list', 'Last updated', 'Created', 'Name', 'All threads', 'Needs me', 'Running']);
  assert.deepEqual(await menu(p).locator('.mi:not(.head) kbd').allInnerTexts(), ['F', 'G', 'H', 'R', 'U', 'C', 'N', 'A', 'M', 'W']);
  assert.deepEqual(await checked(p), ['By folder', 'Last updated', 'All threads']);
  const b = await p.locator('#side [aria-label="Organize"]').boundingBox(), m = await menu(p).boundingBox();
  assert.ok(m.y >= b.y + b.height - 1 && Math.abs(m.x + m.width - (b.x + b.width)) < 3, 'hangs under the button, right edges lined up');
});

test('organize: H lists threads by harness; the menu stays open and its check moves; j / k follow the rows', async p => {
  await open(p);
  await keys(p, 'H'); await settle(p, 200);
  assert.equal(await menu(p).count(), 1, 'stays open');
  assert.deepEqual(await checked(p), ['By harness', 'Last updated', 'All threads']);
  assert.equal(await p.evaluate(() => window.__skein.S.settings.sideView), 'harness');
  await keys(p, 'Escape'); await settle(p, 200);
  const hs = await heads(p);
  assert.ok(hs.includes('Claude Code') && hs.includes('Codex'), hs.join());
  assert.ok(!hs.includes('Antigravity'), 'a harness with no threads has no heading');
  const rows = await drawn(p);
  assert.deepEqual(await walked(p), rows);
  const t3 = await p.evaluate(() => window.__skein.S.threads.find(t => t.id === 't3').harness);
  assert.equal(t3, 'codex');
  assert.ok(await p.locator('#side .s-h', { hasText: 'Codex' }).locator('xpath=following-sibling::*[1]').locator('[data-thread="t3"]').count(), 't3 is under Codex');
});

test('organize: f in the sidebar opens it; Sort by Name orders each folder by title', async p => {
  await keys(p, 'Control+Space h'); await keys(p, 'f');
  await menu(p).waitFor();
  await keys(p, 'N'); await keys(p, 'Escape'); await settle(p, 200);
  assert.equal(await p.evaluate(() => window.__skein.S.settings.sideSort), 'name');
  const titles = await p.locator('#side .project-threads').first().locator('.row .t').allInnerTexts();
  assert.ok(titles.length > 1);
  assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b)));
  assert.deepEqual(await walked(p), await drawn(p));
});

test('organize: Needs me leaves only threads waiting on you or with unread replies; Running only running ones', async p => {
  await open(p); await menu(p).locator('.mi', { hasText: 'Needs me' }).click(); await keys(p, 'Escape'); await settle(p, 200);
  const st = ids => p.evaluate(xs => xs.map(i => window.__skein.S.threads.find(t => t.id === i).status), ids);
  let rows = await drawn(p);
  assert.ok(rows.length > 0);
  assert.ok((await st(rows)).every(s => s === 'wait' || s === 'unread'), (await st(rows)).join());
  assert.deepEqual(await walked(p), rows);
  await open(p); await menu(p).locator('.mi', { hasText: 'Running' }).click(); await keys(p, 'Escape'); await settle(p, 200);
  rows = await drawn(p);
  assert.ok(rows.length > 0 && (await st(rows)).every(s => s === 'running'));
});

test('organize: Settings > Sidebar offers the same four ways to organize', async p => {
  await keys(p, 'Escape'); await p.keyboard.type(':'); await p.locator('.menu.cmd').waitFor();
  await p.keyboard.type('settings'); await keys(p, 'Enter'); await p.locator('.settings').waitFor();
  const seg = p.locator('.settings .s-row', { hasText: 'How threads are listed' }).locator('.seg button');
  assert.deepEqual(await seg.allInnerTexts(), ['Folder', 'Group', 'Harness', 'Recent']);
  await seg.getByText('Harness').click(); await settle(p, 200);
  assert.equal(await p.evaluate(() => window.__skein.S.settings.sideView), 'harness');
});
