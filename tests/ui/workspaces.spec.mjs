// Workspaces stay ready: going to another and back rebuilds nothing.
import { test, assert, keys, settle } from './harness.mjs';

const make = async (p, name) => { await keys(p, 'Escape Control+w :'); await p.keyboard.type('workspace ' + name); await keys(p, 'Enter'); await settle(p, 200); };
const go = make;   // the same command goes to a workspace that exists
const on = p => p.locator('.desk.on');
const first = p => p.evaluate(() => window.__skein.S.workspaces[0].name);

test('workspaces: coming back shows the same chat, where it was scrolled, with its draft', async p => {
  const home = await first(p);
  await p.locator('#side').getByText('Walk through the backlog').click();
  const chat = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if (await chat.getAttribute('aria-pressed') !== 'true') await chat.click();
  await on(p).locator('.keep.on .m-user').first().waitFor(); await settle(p, 400);
  await on(p).locator('.keep.on .compw .cm-content').click(); await p.keyboard.type('half a thought');
  const th = on(p).locator('.keep.on .thread');
  await th.hover(); await p.mouse.wheel(0, -600); await settle(p, 300);
  const [at, end] = await th.evaluate(e => { e.dataset.mark = 'same'; return [e.scrollTop, e.scrollHeight - e.clientHeight]; });
  assert.ok(end - at > 100, 'scrolled up');
  await make(p, 'other');
  assert.equal(await on(p).locator('.tab').count(), 1);
  assert.equal(await on(p).locator('[data-mark]').count(), 0);
  assert.equal(await p.locator('[data-mark]').isVisible(), false);
  await go(p, home);
  const t = on(p).locator('.keep.on .thread[data-mark="same"]');
  assert.equal(await t.isVisible(), true, 'the same transcript, not a new one');
  assert.equal(await t.evaluate(e => e.scrollTop), at);
  assert.equal(await on(p).locator('.keep.on .compw .cm-content').innerText(), 'half a thought');
});

test('workspaces: the keys go to the panes on screen, never to a workspace behind them', async p => {
  const home = await first(p);
  await keys(p, 'Escape Control+w v'); await settle(p, 200);
  assert.equal(await on(p).locator('.pane').count(), 2);
  await make(p, 'other');
  await keys(p, 'Escape Control+w v Escape'); await settle(p, 200);
  const ids = () => on(p).locator('.pane').evaluateAll(es => es.map(e => e.dataset.pane));
  const focus = () => p.evaluate(() => { const S = window.__skein.S; return S.workspaces.find(w => w.id === S.wid).focus; });
  const [l, r] = await ids();
  await keys(p, 'Alt+h'); assert.equal(await focus(), l);
  await keys(p, 'Alt+l'); assert.equal(await focus(), r);
  await go(p, home);
  assert.ok((await ids()).includes(await focus()));
  assert.equal(await on(p).locator('.pane.focus').count(), 1);
});

test('workspaces: only the last four are kept', async p => {
  for (const n of ['a', 'b', 'c', 'd', 'e']) await make(p, n);
  assert.equal(await p.evaluate(() => window.__skein.S.workspaces.length), 6);
  assert.equal(await p.locator('.desk').count(), 4);
  assert.equal(await p.locator('.desk:visible').count(), 1);
});
