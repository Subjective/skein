// What a harness command leaves in the chat (shared/commands COMMAND_KIND): an info command (/status, /context)
// opens its answer in a popup over the composer and adds nothing to the transcript; a command that changes the
// thread (/compact, a model or permission change) leaves one muted notice line, with no reply actions.
import { test, assert, keys, mode, settle } from './harness.mjs';

async function openChat(p, title) {
  await p.locator('#side').getByText(title, { exact: true }).first().click();
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  await p.waitForSelector('.pane.focus .keep.on .chat .col[data-read] > *');
}
const composer = p => p.locator('.pane.focus .keep.on .compw .cm-content');
const transcript = p => p.locator('.pane.focus .keep.on .chat .col[data-read]').evaluate(c => c.children.length);

await test('/recap: no message of yours; the whole recap stays in the thread as a titled block', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).fill('/recap');
  await p.locator('.composer-menu').waitFor();
  await composer(p).press('Escape');   // the / menu
  await composer(p).press('Enter');
  const block = p.locator('.pane.focus .keep.on .note-block');
  await block.waitFor();
  assert.equal(await block.locator('.note-row').innerText(), 'Recap');
  assert.ok((await block.locator('.prose').innerText()).endsWith('Next: run the full suite and open the PR.'), 'all of it');
  assert.equal(await block.locator('.prose code', { hasText: 'lastActive' }).count(), 1, 'as Markdown');
  assert.equal(await p.locator('.pane.focus .keep.on .m-user', { hasText: '/recap' }).count(), 0);
  assert.equal(await p.locator('#command-info').count(), 0, 'no popup');
});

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
  assert.equal(await p.locator('.pane.focus .keep.on .m-user', { hasText: '/status' }).count(), 0);
  // above the composer, its left edge on the composer's
  const c = await p.locator('.pane.focus .keep.on .comp').boundingBox(), b = await pop.boundingBox();
  assert.ok(b.y + b.height <= c.y, 'above the composer');
  assert.ok(Math.abs(b.x - c.x) < 1.5, 'lined up with the composer');
  await keys(p, 'y');
  await p.locator('.toast', { hasText: 'Copied' }).waitFor();
  await p.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
  assert.ok(await composer(p).evaluate(el => el.contains(document.activeElement) || el === document.activeElement), 'the keys go back to the composer');
});

await test('/context opens the context popup over the ring, split by what fills it; esc closes', async p => {
  await openChat(p, 'Fix session-restore race');
  const before = await transcript(p);
  await composer(p).fill('/context');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  const pop = p.locator('#context-usage');
  await pop.waitFor();
  assert.deepEqual(await pop.locator('.cu-l li span').allInnerTexts(), ['System prompt', 'Tools', 'MCP', 'Memory files', 'Skills', 'Subagents', 'Conversation']);
  assert.equal(await pop.locator('.cu-bar s u').count(), 7);
  // centered over the ring, as when the ring opens it
  const r = await p.locator('.pane.focus .keep.on .cf button[aria-label^="Context usage"]').boundingBox(), b = await pop.boundingBox();
  assert.ok(Math.abs((r.x + r.width / 2) - (b.x + b.width / 2)) < 1.5, 'centered over the ring');
  assert.equal(await transcript(p), before, 'nothing added to the transcript');
  // pointing at a part (its row or its segment) brings out the pair and fades the rest; j / k step through them
  const faded = () => pop.locator('.cu-l li, .cu-bar s u').evaluateAll(els => els.filter(e => getComputedStyle(e).opacity !== '1').length);
  await pop.locator('.cu-l li', { hasText: 'Tools' }).hover();
  await p.waitForFunction(() => document.querySelector('#context-usage')?.dataset.hot === 'system_tools');
  assert.equal(await pop.locator('.hot').count(), 2, 'the row and its segment');
  await pop.locator('.cu-bar s u.cp-messages').hover();
  await p.waitForFunction(() => document.querySelector('#context-usage')?.dataset.hot === 'messages');
  await p.mouse.move(0, 0);
  await p.waitForFunction(() => !document.querySelector('#context-usage')?.dataset.hot);
  await keys(p, 'j j');
  assert.equal(await pop.getAttribute('data-hot'), 'system_tools');
  await p.waitForTimeout(300);
  assert.equal(await faded(), 12, 'the other six rows and segments fade');
  await p.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
});

await test('/usage shows cost and time as rows and plan limits as bars; Codex\'s /status, picked from the / menu, has its limits', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).fill('/usage');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  const pop = p.locator('#command-info');
  await pop.locator('.ci-lim').waitFor();
  assert.deepEqual((await pop.locator('.ci-rows dt').allInnerTexts()).slice(0, 2), ['Cost', 'API time']);
  assert.deepEqual(await pop.locator('.ci-lim .lb').evaluateAll(bs => bs.map(b => [b.getAttribute('aria-label'), b.getAttribute('aria-valuenow'), b.className])),
    [['5-hour limit', '41', 'lb'], ['Weekly limit', '73', 'lb warn']]);
  await p.keyboard.press('Escape');
  await openChat(p, 'Add timestamps to chat rows');
  const before = await transcript(p);
  await composer(p).pressSequentially('/sta');
  await p.locator('.composer-menu').waitFor();
  await composer(p).press('Enter');
  await pop.locator('.ci-lim .lb.full[aria-label="Weekly limit"]').waitFor();
  assert.equal(await composer(p).inputValue(), '');
  assert.equal(await transcript(p), before);
  await p.keyboard.press('Escape');
});

const openMcp = async (p, title) => {
  await openChat(p, title);
  await composer(p).fill('/mcp');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  await p.locator('#command-info .ci-mcp').waitFor();
};
const dots = p => p.locator('#command-info .ci-mcp .dot').evaluateAll(is => is.map(i => i.classList[1]));
const row = (p, name) => p.locator('#command-info .ci-mcp .mi', { has: p.locator('.mn', { hasText: name }) });

await test('/mcp lists each server with a dot for its state, and asks again while one connects', async p => {
  await openMcp(p, 'Tidy PowerShell profile');
  assert.deepEqual(await dots(p), ['wait', 'ok', 'warn', 'bad']);
  assert.equal(await row(p, 'linear').locator('.mh').innerText(), 'Connecting…');
  await p.waitForFunction(() => document.querySelector('#command-info .ci-mcp .dot')?.classList.contains('ok'));
  assert.deepEqual(await dots(p), ['ok', 'ok', 'warn', 'bad']);
  assert.equal(await row(p, 'linear').locator('.mh').innerText(), '12 tools', 'a healthy server shows only its tools (its dot says the rest)');
  assert.equal(await row(p, 'sentry').locator('.mh').innerText(), 'Failed', 'the error is in its details');
  await keys(p, 'q');
  await p.locator('#command-info').waitFor({ state: 'detached' });
});

await test('/mcp: j / k move over the servers, enter opens one with its tools, h and esc come back, esc closes', async p => {
  await openMcp(p, 'Tidy PowerShell profile');
  const sel = () => p.locator('#command-info .ci-mcp .mi.sel .mn').innerText();
  assert.equal(await sel(), 'linear');
  await keys(p, 'j');
  assert.equal(await sel(), 'github');
  await keys(p, 'G');
  assert.equal(await sel(), 'sentry');
  await keys(p, 'g g j');
  assert.equal(await sel(), 'github');
  await p.keyboard.press('Enter');
  const pop = p.locator('#command-info');
  await pop.locator('.ci-tools').waitFor();
  assert.equal(await pop.locator('.ci-back').innerText(), 'github');
  assert.equal(await pop.locator('.ci-tools li').count(), 41);
  assert.equal(await pop.locator('.ci-rows dd.mono').innerText(), 'npx -y @modelcontextprotocol/server-github');
  await keys(p, 'h');
  await pop.locator('.ci-mcp').waitFor();
  assert.equal(await sel(), 'github', 'back on the same server');
  await keys(p, 'l');
  await pop.locator('.ci-tools').waitFor();
  await p.keyboard.press('Escape');
  await pop.locator('.ci-mcp').waitFor();
  // the mouse: a click on a row opens it, Back comes back
  await row(p, 'sentry').click();
  await pop.locator('.ci-rows dd.err', { hasText: 'spawn npx ENOENT' }).waitFor();
  await pop.getByRole('button', { name: 'Back' }).click();
  await pop.locator('.ci-mcp').waitFor();
  await p.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
  assert.ok(await composer(p).evaluate(el => el.contains(document.activeElement) || el === document.activeElement), 'the keys go back to the composer');
});

await test('/mcp: space turns a server off and on, r reconnects it; the row buttons do the same', async p => {
  await openMcp(p, 'Tidy PowerShell profile');
  await keys(p, 'G');
  await p.keyboard.press('Space');
  await row(p, 'sentry').locator('.mh', { hasText: 'Off' }).waitFor();
  assert.ok(await row(p, 'sentry').evaluate(r => r.classList.contains('dim')), 'its name dims');
  assert.equal((await dots(p))[3], 'off');
  assert.deepEqual(await row(p, 'sentry').locator('.wact button').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label'))), ['Turn on'], 'a disabled server can only be turned on');
  await p.keyboard.press('Space');
  await row(p, 'sentry').locator('.mh', { hasText: '12 tools' }).waitFor();
  await keys(p, 'k');
  await row(p, 'figma').hover();
  await row(p, 'figma').getByRole('button', { name: 'Reconnect' }).click();
  await row(p, 'figma').locator('.mh', { hasText: '12 tools' }).waitFor();
  await keys(p, 'q');
});

await test('/mcp on Codex: a server that needs sign-in offers Sign in (s) on its row and in its details', async p => {
  await openMcp(p, 'Add timestamps to chat rows');
  await keys(p, 'j j');
  assert.ok((await row(p, 'figma').locator('.wact button').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label')))).includes('Sign in'));
  await p.keyboard.press('Enter');
  await p.locator('#command-info .ci-h').getByRole('button', { name: 'Sign in' }).waitFor();
  assert.equal(await p.locator('#command-info .ci-rows dd.hint').count(), 0, 'no "sign in from the terminal" hint where Skein can sign in');
  await keys(p, 's');
  await keys(p, 'q');
});

await test('/compact leaves one notice and no message of yours; a settings change leaves one line, rewritten as it changes', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('/compact');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  const note = p.locator('.pane.focus .keep.on .note-row', { hasText: 'Context compacted' });
  await note.waitFor();
  assert.equal(await p.locator('.pane.focus .keep.on .m-user', { hasText: '/compact' }).count(), 0, 'no /compact message');
  assert.equal(await note.locator('.m-acts').count(), 0, 'no reply actions');

  await openChat(p, 'Tidy PowerShell profile');
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]').click();
  await p.locator('.menu .mi', { hasText: 'Sonnet 5.5' }).click();
  const line = p.locator('.pane.focus .keep.on .note-row', { hasText: 'Model:' });
  await line.waitFor();
  assert.equal(await line.innerText(), 'Model: Sonnet 5.5');
  await p.locator('.pane.focus .keep.on .cf .chip[title="Permissions"]').click();
  await p.locator('.menu .mi', { hasText: 'Plan mode' }).click();
  await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Permissions: Plan mode' }).waitFor();
  assert.equal(await line.count(), 1, 'one line for the changes made together');
  assert.equal(await line.innerText(), 'Model: Sonnet 5.5 · Permissions: Plan mode');
  // something else happens in the thread: the next change gets a line of its own
  await composer(p).fill('Go on');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-asst', { hasText: 'browser preview' }).last().waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  await composer(p).fill('/model haiku');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Model: Haiku 5.5' }).waitFor();
  assert.equal(await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Model:' }).count(), 2);
  await settle(p);
});

await test('/compact: one line below the reply that shimmers "Compacting context", then reads "Context compacted" in place', async p => {
  await openChat(p, 'Add timestamps to chat rows');   // its last reply has a step, so a "Worked" header
  const acts = p.locator('.pane.focus .keep.on .reply').last().locator('.m-acts');
  await composer(p).fill('/compact');
  await composer(p).press('Escape');
  await composer(p).press('Enter');
  const rows = p.locator('.pane.focus .keep.on .note-row');
  const running = rows.filter({ hasText: 'Compacting context' });
  await running.waitFor();
  assert.equal(await running.locator('.shine').count(), 1, 'the running line shimmers');
  assert.equal(await rows.count(), 1, 'one line');
  assert.equal(await p.locator('.pane.focus .keep.on .live').count(), 0, 'no "Thinking for" line');
  assert.equal(await p.locator('.pane.focus .keep.on .reply .tool.turn > summary .v.shine').count(), 0, 'the reply above keeps its "Worked" header');
  assert.equal(await acts.count(), 1, 'and its actions');
  const y = (await running.boundingBox()).y;
  assert.ok(y > (await acts.boundingBox()).y, 'below the reply\'s actions');
  const done = rows.filter({ hasText: 'Context compacted' });
  await done.waitFor({ timeout: 4000 });
  assert.equal(await rows.count(), 1, 'the same one line, now saying how it ended');
  assert.equal(await done.locator('.shine').count(), 0);
  assert.equal(Math.round((await done.boundingBox()).y), Math.round(y), 'in the same place');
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
