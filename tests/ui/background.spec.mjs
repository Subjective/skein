// Background processes (views/chat/BgTray): one line over the composer that opens to a row each, the output popup,
// stop and dismiss, the transcript row's tag, and the keys (a List: k from the composer, j / k, enter, o, x, h, l).
import { assert, keys, settle, test } from './harness.mjs';

const tray = p => p.locator('.pane.focus .bgtray');
const rows = p => p.locator('.pane.focus .bgrow');
const composer = p => p.locator('.pane.focus .compw .cm-content').last();
// opens a thread; unless `start` is false, asks the preview's agent for background processes (dev/fakeChat) and
// waits for its turn to end
async function openChat(p, title = 'Tidy PowerShell profile', start = true) {
  await p.locator('#side').getByText(title, { exact: true }).first().click();
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  await p.waitForSelector('.pane.focus .chat .col[data-read] > *');
  if (!start) return;
  await composer(p).click();
  await p.keyboard.insertText('Start the dev server in the background'); await p.keyboard.press('Enter');
  await tray(p).waitFor();
  await p.locator('.pane.focus .m-asst', { hasText: 'browser preview' }).waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .live, .pane.focus .shine'));
}
const cur = p => p.evaluate(() => {
  const t = document.querySelector('.pane.focus .bgtray'); if (!t) return null;
  if (t.querySelector('.bghead.cur')) return 0;
  const i = [...t.querySelectorAll('.bgrow')].findIndex(r => r.classList.contains('cur'));
  return i < 0 ? null : i + 1;
});

await test('the closed tray says how many run and names them; a thread with none has no tray', async p => {
  await openChat(p, 'Add timestamps to chat rows', false);
  assert.equal(await tray(p).count(), 0);
  await openChat(p);
  assert.equal(await tray(p).locator('.bgn').innerText(), '3 background processes running');
  assert.match(await tray(p).locator('.bgnames').innerText(), /^pnpm dev, pnpm vitest --watch sessions, Test runner/);
  assert.equal(await rows(p).count(), 0);
});

await test('open: a row each with its last line and time; an ended one says so; hover shows Output and Stop', async p => {
  await openChat(p);
  await tray(p).locator('.bghead').click();
  await rows(p).first().waitFor();
  assert.equal(await rows(p).count(), 4);
  assert.equal(await rows(p).nth(0).locator('.bglabel').innerText(), 'pnpm dev');
  await p.waitForFunction(() => document.querySelector('.pane.focus .bgrow .bgline')?.textContent.includes('hmr update'));
  assert.equal(await rows(p).nth(1).locator('.bgline').innerText(), 'Waiting for file changes...');
  assert.match(await rows(p).nth(0).locator('.bgmeta').innerText(), /^4m \d+s$/);
  assert.equal(await rows(p).nth(3).getAttribute('class').then(c => c.includes('done')), true);
  assert.equal(await rows(p).nth(3).locator('.bgmeta').innerText(), '1m 12s');
  const act = rows(p).nth(0).locator('.bgact');
  assert.equal(await act.evaluate(el => getComputedStyle(el).opacity), '0');
  await rows(p).nth(0).hover(); await settle(p, 200);
  assert.equal(await act.evaluate(el => getComputedStyle(el).opacity), '1');
  assert.ok(await rows(p).nth(0).getByRole('button', { name: /^Output/ }).isVisible());
  assert.ok(await rows(p).nth(3).getByRole('button', { name: /^Dismiss/ }).count());
  assert.ok(await rows(p).nth(2).getByRole('button', { name: /^Open/ }).count());
  // closes again
  await tray(p).locator('.bghead').click();
  assert.equal(await rows(p).count(), 0);
});

await test('Stop ends a running one (the row says Stopped); Dismiss clears an ended one', async p => {
  await openChat(p);
  await tray(p).locator('.bghead').click();
  await rows(p).nth(1).hover(); await rows(p).nth(1).getByRole('button', { name: /^Stop/ }).click();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .bgrow')[1]?.classList.contains('stopped'));
  assert.match(await rows(p).nth(1).locator('.bgmeta').innerText(), /^Stopped · /);
  assert.equal(await tray(p).locator('.bgn').innerText(), '2 background processes running');
  await rows(p).nth(3).hover(); await rows(p).nth(3).getByRole('button', { name: /^Dismiss/ }).click();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .bgrow').length === 3);
});

await test('Output opens the end of what it printed over the composer; esc closes it', async p => {
  await openChat(p);
  await tray(p).locator('.bghead').click();
  await rows(p).nth(0).hover(); await rows(p).nth(0).getByRole('button', { name: /^Output/ }).click();
  const pop = p.locator('#task-output');
  await pop.waitFor();
  assert.equal(await pop.locator('.to-cmd').innerText(), 'pnpm dev');
  assert.match(await pop.locator('.to-meta').innerText(), /^Running · 4m/);
  await p.waitForFunction(() => document.querySelector('#task-output .to-out')?.textContent.includes('restored 8 threads'));
  // kept at the end
  assert.ok(await pop.locator('.to-out').evaluate(b => b.scrollHeight - b.scrollTop - b.clientHeight < 8));
  const box = await pop.boundingBox(), comp = await p.locator('.pane.focus .comp').boundingBox();
  assert.ok(box.y + box.height <= comp.y, 'above the composer');
  await keys(p, 'Escape');
  assert.equal(await pop.count(), 0);
});

await test('a background command in the transcript is tagged, and runs while its process does', async p => {
  await openChat(p);
  // the finished turn is shut under "Worked for": open it and its runs
  await p.evaluate(() => [...document.querySelectorAll('.pane.focus .reply')].pop().querySelectorAll('details').forEach(d => { d.open = true; }));
  const dev = p.locator('.pane.focus .sum', { has: p.locator('code', { hasText: /^pnpm dev$/ }) }).first();
  await dev.waitFor();
  assert.ok(await dev.locator('.bgtag').isVisible());
  assert.equal(await dev.locator('.spin').count(), 1);
  const build = p.locator('.pane.focus .sum', { has: p.locator('code', { hasText: /^pnpm build$/ }) }).first();
  assert.equal(await build.locator('.spin').count(), 0);
  assert.match(await build.locator('.meta').innerText(), /background\s+1m 12s/);
});

await test('keys: k from the composer lands on the tray; enter opens it, j / k move, o shows output, x stops, h back', async p => {
  await openChat(p);
  await composer(p).click(); await keys(p, 'Escape');
  await keys(p, 'k');
  assert.equal(await cur(p), 0);
  await keys(p, 'Enter');
  await rows(p).first().waitFor();
  await keys(p, 'j');
  assert.equal(await cur(p), 1);
  await keys(p, 'G');
  assert.equal(await cur(p), 4);
  await keys(p, 'k k');
  assert.equal(await cur(p), 2);
  await keys(p, 'o');
  await p.locator('#task-output').waitFor();
  assert.equal(await p.locator('#task-output .to-cmd').innerText(), 'pnpm vitest --watch sessions');
  await keys(p, 'Escape');
  await p.waitForFunction(() => !document.querySelector('#task-output'));
  assert.equal(await cur(p), 2, 'the cursor comes back to its row');
  await keys(p, 'x');
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .bgrow')[1]?.classList.contains('stopped'));
  await keys(p, 'h');
  assert.equal(await cur(p), 0);
  await keys(p, 'h');
  assert.equal(await rows(p).count(), 0);
  // j past the tray is the composer
  await keys(p, 'j');
  assert.equal(await cur(p), null);
  assert.ok(await composer(p).evaluate(el => el.closest('.cm-editor').classList.contains('cm-focused')));
});
