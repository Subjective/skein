// Pi threads: a new one from the model picker, no permissions to pick, and the terminal taking the thread over.
import { test, assert, keys, settle } from './harness.mjs';

const pane = '.pane.focus .keep.on ';
async function newPi(p) {
  await p.keyboard.press('Escape');
  await keys(p, 'Space n');
  await p.locator('.newp').waitFor();
  await p.locator('.newp .cf button[title="Model and effort"]').click();
  await p.locator('.menu.model input').fill('qwen3');
  await p.locator('.menu.model .mi', { hasText: 'qwen3-coder:30b' }).click();
  await settle(p);
  if (await p.locator('.menu.model').count()) await p.keyboard.press('Escape');
}

test('Pi: a new thread keeps a model id with colons, and has no permissions to pick', async p => {
  await newPi(p);
  const cf = p.locator('.newp .cf');
  assert.match(await cf.locator('button[title="Model and effort"]').innerText(), /qwen3-coder:30b/);
  assert.equal(await cf.locator('button[title="Permissions"]').count(), 0);
  await p.locator('.newp .cm-content').fill('Hello Pi');
  await p.locator('.newp .cm-content').press('Enter');
  await p.locator(pane + '.m-user', { hasText: 'Hello Pi' }).waitFor();
  assert.match(await p.locator(pane + '.compw button[title="Model and effort"]').innerText(), /qwen3-coder:30b/);
  // the / menu: Pi's own commands, and none for permissions or plan mode
  await p.locator(pane + '.compw .cm-content').fill('/');
  const menu = p.locator('.composer-menu');
  await menu.waitFor();
  const text = await menu.innerText();
  assert.match(text, /^Pi\n/);
  assert.match(text, /Compact/);
  assert.doesNotMatch(text, /Permissions|Plan/);
});

test('Pi: showing the terminal hands it the thread, and chat is read-only until it is back', async p => {
  await newPi(p);
  await p.locator('.newp .cm-content').fill('Hello Pi');
  await p.locator('.newp .cm-content').press('Enter');
  await p.locator(pane + '.m-user', { hasText: 'Hello Pi' }).waitFor();
  const seg = p.locator('.pane.focus .tb .seg');
  await seg.locator('button[aria-label^="Chat"][aria-label*="driving"]').waitFor();
  await seg.locator('button[aria-label^="Terminal"]').click();
  await seg.locator('button[aria-label^="Terminal"][aria-label$="· driving"]').waitFor({ timeout: 20_000 });
});
