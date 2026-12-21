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

for (const interrupt of ['Escape', 'blur']) test(`tab preview over an embedded page cancels on ${interrupt} and leaves no pending drop`, async p => {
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
  await p.mouse.move(r.x + 50, r.y + 12);
  await p.mouse.move(r.x + r.width - 30, r.y + r.height / 2);
  const header = p.locator('body > .drop .tb');
  assert.equal(await header.evaluate(e => getComputedStyle(e).getPropertyValue('-webkit-app-region')), 'no-drag');
  if (interrupt === 'Escape') await p.keyboard.press('Escape');
  else await p.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await p.locator('body.dragging-tab, .tab.lift, .tab.ghost, .tab.dragging, body > .drop').count(), 0);
  await p.mouse.up();
  assert.equal(await pane.count(), 1);
  assert.deepEqual(await ids(p), before);
});
