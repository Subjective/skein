// What a harness command leaves in the chat (shared/commands COMMAND_KIND): an info command (/status, /context)
// opens its answer in a popup over the composer and adds nothing to the transcript; a command that changes the
// thread (/compact, a model or permission change) leaves one muted notice line, with no reply actions.
import { test, assert, keys, mode, settle } from './harness.mjs';

async function openChat(p, title) {
  await p.locator('#side').getByText(title, { exact: true }).first().click();
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  await p.waitForSelector('.pane.focus .chat .col[data-read] > *');
}
const composer = p => p.locator('.pane.focus .compw .cm-content');
const transcript = p => p.locator('.pane.focus .chat .col[data-read]').evaluate(c => c.children.length);

await test('/status opens its answer over the composer and leaves the transcript as it was', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const before = await transcript(p);
  await composer(p).fill('/status');
  await composer(p).press('Escape');   // the / menu
  await composer(p).press('Enter');
  const pop = p.locator('#command-info');
  await pop.waitFor();
  assert.equal(await pop.locator('.ci-h').innerText(), 'Status');
  await pop.locator('.ci-rows dt', { hasText: 'Account' }).waitFor();
  assert.deepEqual((await pop.locator('.ci-rows dt').allInnerTexts()).slice(0, 3), ['Model', 'Effort', 'Permissions']);
  assert.equal(await composer(p).inputValue(), '', 'the command left the draft');
  assert.equal(await transcript(p), before, 'nothing added to the transcript');
  assert.equal(await p.locator('.pane.focus .m-user', { hasText: '/status' }).count(), 0);
  // above the composer, its left edge on the composer's
  const c = await p.locator('.pane.focus .comp').boundingBox(), b = await pop.boundingBox();
  assert.ok(b.y + b.height <= c.y, 'above the composer');
  assert.ok(Math.abs(b.x - c.x) < 1.5, 'lined up with the composer');
  await keys(p, 'y');
  await p.locator('.toast', { hasText: 'Copied' }).waitFor();
  await p.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
  assert.ok(await composer(p).evaluate(el => el.contains(document.activeElement) || el === document.activeElement), 'the keys go back to the composer');
});

await test('/context shows Claude Code\'s breakdown as a table; j / k, ctrl-d and G G scroll it; q closes', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await p.setViewportSize({ width: 1280, height: 520 });
  await composer(p).fill('/context');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  const pop = p.locator('#command-info');
  await pop.locator('table').waitFor();
  assert.equal(await pop.locator('.ci-h').innerText(), 'Context');
  assert.equal(await pop.locator('.ci-md h2').count(), 0, 'its "Context Usage" heading is the popup\'s title');
  assert.ok((await pop.locator('th').allInnerTexts()).includes('Category'));
  const body = pop.locator('.ci-b'), top = () => body.evaluate(b => Math.round(b.scrollTop));
  if (await body.evaluate(b => b.scrollHeight > b.clientHeight + 4)) {
    await keys(p, 'j');
    assert.ok((await top()) > 0, 'j scrolls');
    await keys(p, 'G');
    assert.ok((await top()) > 0);
    await keys(p, 'g g');
    assert.equal(await top(), 0, 'gg back to the top');
  }
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'q');
  await pop.waitFor({ state: 'detached' });
});

await test('/usage keeps Claude Code\'s columns; Codex\'s /status, picked from the / menu, has its limits', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).fill('/usage');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  const pre = p.locator('#command-info .ci-pre');
  await pre.waitFor();
  assert.match(await pre.innerText(), /Estimated cost: {8}\$/);
  await p.keyboard.press('Escape');
  await openChat(p, 'Add timestamps to chat rows');
  const before = await transcript(p);
  await composer(p).pressSequentially('/sta');
  await p.locator('.composer-menu').waitFor();
  await composer(p).press('Enter');
  await p.locator('#command-info .ci-rows dt', { hasText: '5-hour limit' }).waitFor();
  assert.equal(await composer(p).inputValue(), '');
  assert.equal(await transcript(p), before);
});

await test('/compact leaves one notice and no message of yours; a settings change leaves one line, rewritten as it changes', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('/compact');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  const note = p.locator('.pane.focus .note-row', { hasText: 'Context compacted' });
  await note.waitFor();
  assert.equal(await p.locator('.pane.focus .m-user', { hasText: '/compact' }).count(), 0, 'no /compact message');
  assert.equal(await note.locator('.m-acts').count(), 0, 'no reply actions');

  await openChat(p, 'Tidy PowerShell profile');
  await p.locator('.pane.focus .cf .chip[title="Model and effort"]').click();
  await p.locator('.menu .mi', { hasText: 'Sonnet 5.5' }).click();
  const line = p.locator('.pane.focus .note-row', { hasText: 'Model:' });
  await line.waitFor();
  assert.equal(await line.innerText(), 'Model: Sonnet 5.5');
  await p.locator('.pane.focus .cf .chip[title="Permissions"]').click();
  await p.locator('.menu .mi', { hasText: 'Plan mode' }).click();
  await p.locator('.pane.focus .note-row', { hasText: 'Permissions: Plan mode' }).waitFor();
  assert.equal(await line.count(), 1, 'one line for the changes made together');
  assert.equal(await line.innerText(), 'Model: Sonnet 5.5 · Permissions: Plan mode');
  // something else happens in the thread: the next change gets a line of its own
  await composer(p).fill('Go on');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .m-asst', { hasText: 'browser preview' }).last().waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .live'));
  await composer(p).fill('/model haiku');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .note-row', { hasText: 'Model: Haiku 5.5' }).waitFor();
  assert.equal(await p.locator('.pane.focus .note-row', { hasText: 'Model:' }).count(), 2);
  await settle(p);
});

await test('info commands are not offered where there is no thread to ask (a new thread)', async p => {
  await keys(p, `${process.platform === 'darwin' ? 'Meta' : 'Control'}+n`);
  const c = p.locator('.newp .cm-content');
  await c.waitFor();
  await c.pressSequentially('/sta');
  await settle(p, 200);
  const rows = await p.locator('.composer-menu .mi').allInnerTexts().catch(() => []);
  assert.ok(!rows.some(r => r.startsWith('/status')), `no /status (saw ${rows.join(', ')})`);
});
