import { assert, test } from './harness.mjs';

const ids = p => p.locator('.pane [role=tab]').evaluateAll(ts => ts.map(t => t.dataset.id));
const add = p => p.locator('.pane [aria-label="New tab"]').click();
async function grab(p) {
  const r = await p.locator('.pane [role=tab]').first().boundingBox();
  await p.mouse.move(r.x + 18, r.y + 12);
  await p.mouse.down();
}

test('one fast tab move crosses a crowded bar in a single slot change', async p => {
  for (let i = 0; i < 7; i++) await add(p);
  const before = await ids(p);
  const bar = p.locator('.pane .tabs'), r = await bar.boundingBox();
  await grab(p);
  await p.mouse.move(r.x + 40, r.y + 12);
  // Count actual slot insertions, independent of machine speed or frame rate.
  await bar.evaluate(el => {
    window.slotChanges = 0;
    new MutationObserver(rs => {
      for (const r of rs) for (const node of r.addedNodes)
        if (node.classList.contains('ghost')) window.slotChanges++;
    }).observe(el, { childList: true });
  });
  await p.mouse.move(r.x + r.width - 3, r.y + 12);
  assert.equal(await p.evaluate(() => window.slotChanges), 1);
  await p.mouse.up();
  assert.deepEqual(await ids(p), [...before.slice(1), before[0]]);
});

test('moving the last tab to a non-sibling pane leaves focus on its destination', async p => {
  await p.evaluate(async () => {
    const { tree, version } = await window.__skein.layout('get');
    const other = () => ({ active: 0, tabs: [{ kind: 'new' }] });
    await window.__skein.layout('set', { split: 'row', ratio: .5,
      a: { split: 'col', ratio: .5, a: tree, b: other() }, b: other() }, version);
  });
  const panes = p.locator('.pane');
  await panes.nth(2).waitFor();
  const tab = (await ids(p))[0], target = await panes.nth(2).boundingBox();
  await grab(p);
  await p.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
  await p.mouse.up();
  await panes.nth(2).waitFor({ state: 'detached' });
  assert.equal(await p.locator('.pane.focus [role=tab].on').getAttribute('data-id'), tab);
});

test('Escape releases a sidebar drag without opening or moving the thread', async p => {
  const before = await ids(p);
  const row = await p.locator('#side').getByText('Tidy PowerShell profile', { exact: true }).first().boundingBox();
  const r = await p.locator('.pane').boundingBox();
  await p.mouse.move(row.x + 10, row.y + 8); await p.mouse.down();
  await p.mouse.move(r.x + r.width - 40, r.y + r.height / 2);
  await p.locator('body > .drop .tb').waitFor();
  await p.keyboard.press('Escape');
  await p.mouse.up();
  assert.equal(await p.locator('.lift, .drag-source, .dragging-thread, .dragging-tab, .pressing-tab, .ghost, body > .drop').count(), 0);
  assert.deepEqual(await ids(p), before);
});

for (const finish of ['Escape', 'blur', 'drop']) test(`tab preview over an embedded page handles ${finish} and leaves no pending drag`, async p => {
  await add(p);
  const before = await ids(p);
  const pane = p.locator('.pane'), r = await pane.boundingBox();
  // A guest frame would otherwise receive mouse moves and the release instead of Skein.
  await pane.locator('.body').first().evaluate(body => {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:1';
    body.append(frame);
  });
  await grab(p);
  // One fast move can cross the whole bar and arrive over the frame before the drag starts.
  if (finish !== 'drop') await p.mouse.move(r.x + 50, r.y + 12);
  await p.mouse.move(r.x + r.width - 30, r.y + r.height / 2);
  const header = p.locator('body > .drop .tb');
  assert.equal(await header.evaluate(e => getComputedStyle(e).getPropertyValue('-webkit-app-region')), 'no-drag');
  if (finish === 'Escape') await p.keyboard.press('Escape');
  else if (finish === 'blur') await p.evaluate(() => window.dispatchEvent(new Event('blur')));
  else await p.mouse.up();
  assert.equal(await p.locator('body.dragging-tab, body.pressing-tab, .tab.lift, .tab.ghost, .tab.dragging, body > .drop').count(), 0);
  if (finish === 'drop') {
    await pane.nth(1).waitFor();
    assert.equal(await pane.nth(1).locator('[role=tab]').getAttribute('data-id'), before[0]);
  } else {
    await p.mouse.up();
    assert.equal(await pane.count(), 1);
    assert.deepEqual(await ids(p), before);
  }
});
