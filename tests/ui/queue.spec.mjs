// The queue: messages sent while a turn runs wait above the composer (views/chat/QueueTray). Every state and key.
import { assert, keys, mod, mode, settle, test } from './harness.mjs';

async function openChat(p, title) {
  await p.locator('#side').getByText(title, { exact: true }).first().click();
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  await p.waitForSelector('.pane.focus .keep.on .chat .col[data-read] > *');
}
const composer = p => p.locator('.pane.focus .keep.on .compw .cm-content').last();
const rows = p => p.locator('.pane.focus .keep.on .qrow');
const texts = p => rows(p).locator('.qtext').allInnerTexts();
const cur = p => p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on .qrow')].findIndex(r => r.classList.contains('cur')));
const users = p => p.locator('.pane.focus .keep.on .m-user').allInnerTexts();
/** The running sample thread (Claude) with three queued messages. */
async function queued(p, n = 3, title = 'Fix session-restore race') {
  await openChat(p, title);
  for (const m of ['alpha', 'bravo', 'charlie'].slice(0, n)) { await composer(p).fill(m); await composer(p).press('Enter'); await settle(p, 60); }
  await p.waitForFunction(n => document.querySelectorAll('.pane.focus .keep.on .qrow').length === n, n);
}

await test('enter queues while a turn runs; nothing shows in the transcript yet; no tray when idle', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  assert.equal(await p.locator('.qtray').count(), 0);
  await queued(p);
  assert.deepEqual(await texts(p), ['alpha', 'bravo', 'charlie']);
  assert.ok(!(await users(p)).some(t => t.includes('alpha')));
  assert.equal(await composer(p).inputValue(), '');
  assert.equal(await p.locator('.qtray').getAttribute('aria-label'), '3 queued');
});

await test('mod-enter steers while a turn runs: over the composer until it is read, then in the transcript', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).fill('steer this');
  await composer(p).press(`${mod}+Enter`);
  const wait = p.locator('.pane.focus .keep.on .qwait');
  await wait.waitFor();
  assert.match(await wait.innerText(), /steer this\s*Steering/);
  assert.ok(!(await users(p)).some(t => t.includes('steer this')));
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'steer this' }).waitFor();
  assert.equal(await rows(p).count(), 0);
});

await test('a steer carries the turn on: the work before it stays open, as it was while it ran (Josh, 2026-12-21)', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('hello there, slowly'); await composer(p).press('Enter');
  // "slowly" reads a file after 4s: the turn has a step, under its Working header
  await p.locator('.pane.focus .keep.on .reply .tool.turn > summary .v.shine').waitFor({ timeout: 15000 });
  await composer(p).fill('steer this'); await composer(p).press(`${mod}+Enter`);
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'steer this' }).waitFor();
  const before = () => p.evaluate(() => {
    const u = [...document.querySelectorAll('.pane.focus .keep.on .m-user')].find(x => x.textContent.includes('steer this'));
    let r = u.previousElementSibling; while (r && !r.classList.contains('reply')) r = r.previousElementSibling;
    const turn = r.querySelector('details.tool.turn'), runs = [...r.querySelectorAll('details.tool.run')];
    return { turn: turn.open, lastRun: runs[runs.length - 1]?.open, acts: !!r.querySelector('.m-acts') };
  });
  const s = await before();
  assert.ok(s.turn && s.lastRun !== false && !s.acts, `open, its newest run open, no reply actions yet (${JSON.stringify(s)})`);
  // the turn ends: in Compact, its work shuts as any finished turn's does
  await p.waitForFunction(() => window.__skein.S.threads.find(t => t.title === 'Add timestamps to chat rows')?.status === 'idle', null, { timeout: 15000 });
  await p.waitForFunction(() => { const r = [...document.querySelectorAll('.pane.focus .keep.on .reply details.tool.turn')]; return r.length && r.every(d => !d.open); }, null, { timeout: 15000 });
});

await test('setting: enter steers and mod-enter queues', async p => {
  await openChat(p, 'Fix session-restore race');
  // Settings, General: Messages during a turn
  await composer(p).press('Escape'); await keys(p, 'Escape');
  await p.keyboard.type(':'); await p.locator('.menu.cmd').waitFor();
  await p.keyboard.type('settings'); await keys(p, 'Enter');
  const row = p.locator('.settings .s-row').filter({ hasText: 'Messages during a turn' }).first();
  await row.getByRole('button', { name: 'Steer', exact: true }).click();
  await keys(p, 'Escape Escape');
  await p.waitForFunction(() => !document.querySelector('.settings'));
  await composer(p).click();
  await composer(p).fill('now'); await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'now' }).waitFor();
  await composer(p).fill('later'); await composer(p).press(`${mod}+Enter`);
  await rows(p).first().waitFor();
  assert.deepEqual(await texts(p), ['later']);
});

await test('hover shows Steer, edit and delete (no ⋯ menu); the buttons work', async p => {
  await queued(p);
  const r = rows(p).nth(1);
  assert.equal(await r.locator('.qact').evaluate(el => getComputedStyle(el).opacity), '0');
  await r.hover(); await settle(p, 200);
  assert.equal(await r.locator('.qact').evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal((await r.locator('.qsteer').innerText()).trim(), 'Steer');
  assert.deepEqual(await r.locator('.qact .ib').evaluateAll(b => b.map(x => x.getAttribute('aria-label'))), ['Edit', 'Delete']);
  assert.equal(await r.getByRole('button', { name: 'More' }).count(), 0);
  await r.getByRole('button', { name: 'Delete' }).click();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .qrow').length === 2);
  assert.deepEqual(await texts(p), ['alpha', 'charlie']);
  await rows(p).nth(1).hover(); await rows(p).nth(1).locator('.qsteer').click();
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'charlie' }).waitFor();
  assert.deepEqual(await texts(p), ['alpha']);
});

await test('keys: k from the composer lands on the last row; j / k move; j past the end returns, k past the top reads', async p => {
  await queued(p);
  await composer(p).press('Escape');
  await keys(p, 'k');
  assert.equal(await cur(p), 2);
  assert.equal(await mode(p), 'NORMAL');
  assert.ok(await p.locator('.qtray.kb').count());
  await keys(p, 'k k');
  assert.equal(await cur(p), 0);
  await keys(p, 'G'); assert.equal(await cur(p), 2);
  await keys(p, 'g g'); assert.equal(await cur(p), 0);
  await keys(p, 'k');   // past the top: the reader
  assert.equal(await cur(p), -1);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'reading the thread');
  await composer(p).click(); await composer(p).press('Escape'); await keys(p, 'k j');
  assert.equal(await cur(p), -1);
  assert.ok(await composer(p).evaluate(el => el === document.activeElement));
});

await test('keys: s steers, x deletes with Undo, dd deletes', async p => {
  await queued(p);
  await composer(p).press('Escape');
  await keys(p, 'k s');   // charlie
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'charlie' }).waitFor();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .qrow').length === 2);   // the row leaves after the message shows
  assert.deepEqual(await texts(p), ['alpha', 'bravo']);
  assert.equal(await cur(p), 1);   // the row under it has the keys now
  await keys(p, 'k x');   // alpha
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .qrow').length === 1);
  await p.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  // back where it was: it queues at the end first, then moves up once the queue push lands (after send resolves)
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .keep.on .qrow .qtext')].map(e => e.textContent).join() === 'alpha,bravo');
  await settle(p);
  assert.deepEqual(await texts(p), ['alpha', 'bravo']);
  await composer(p).click(); await composer(p).press('Escape');
  await keys(p, 'k d d');
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .qrow').length === 1);
  assert.deepEqual(await texts(p), ['alpha']);
});

await test('keys: h / l ring the row buttons; enter presses the ringed one', async p => {
  await queued(p);
  await composer(p).press('Escape');
  await keys(p, 'k');
  assert.equal(await rows(p).nth(2).locator('.rng').getAttribute('class').then(c => c.includes('qsteer')), true);
  await keys(p, 'l');
  assert.equal(await rows(p).nth(2).locator('.rng').getAttribute('aria-label'), 'Edit');
  await keys(p, 'Enter');   // into the composer
  assert.equal(await composer(p).inputValue(), 'charlie');
  await keys(p, 'Escape Escape');   // cancel: the composer is empty again
  await p.waitForFunction(() => !document.querySelector('.qrow.editing'));
  assert.equal(await composer(p).inputValue(), '');
  await keys(p, 'k');
  await keys(p, 'l l');   // the last button: Delete
  assert.equal(await rows(p).nth(2).locator('.rng').getAttribute('aria-label'), 'Delete');
  await keys(p, 'Enter');
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .qrow').length === 2);
  assert.deepEqual(await texts(p), ['alpha', 'bravo']);
});

await test('keys: K / J move a row; the cursor goes with it', async p => {
  await queued(p);
  await composer(p).press('Escape');
  await keys(p, 'k Shift+K');
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .qrow')[1]?.innerText.includes('charlie'));
  assert.deepEqual(await texts(p), ['alpha', 'charlie', 'bravo']);
  assert.equal(await cur(p), 1);
  await keys(p, 'Shift+J'); await settle(p);
  assert.deepEqual(await texts(p), ['alpha', 'bravo', 'charlie']);
  assert.equal(await cur(p), 2);
});

const send = p => p.locator('.pane.focus .keep.on .send');

await test('edit: e puts the message in the composer (a check mark saves); the row lights with a pencil; what you were typing comes back', async p => {
  await queued(p);
  await composer(p).fill('half typed');
  await composer(p).press('Escape');
  await keys(p, 'k k e');
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await composer(p).inputValue(), 'bravo');
  const row = rows(p).nth(1);
  assert.ok((await row.getAttribute('class')).includes('editing'));
  assert.equal(await row.locator('.qact button').innerText(), 'Cancel');
  assert.equal(await send(p).getAttribute('aria-label'), 'Save');
  await p.keyboard.type(' two');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .keep.on .qtext')].some(x => x.textContent === 'bravo two'));
  assert.deepEqual(await texts(p), ['alpha', 'bravo two', 'charlie']);
  assert.equal(await composer(p).inputValue(), 'half typed');
  assert.equal(await p.locator('.qrow.editing').count(), 0);
  assert.notEqual(await send(p).getAttribute('aria-label'), 'Save');
  assert.ok(!(await users(p)).some(t => t.includes('bravo')), 'saved, not sent');
});

await test('edit: esc esc or Cancel keeps it as it was; the Edit button and double-click open it; . opens no menu', async p => {
  await queued(p);
  await rows(p).nth(1).hover(); await rows(p).nth(1).getByRole('button', { name: 'Edit' }).click();
  await p.waitForFunction(() => document.querySelector('#status .vim')?.textContent === 'INSERT');
  assert.equal(await composer(p).inputValue(), 'bravo');
  await p.keyboard.type(' nope');
  await keys(p, 'Escape Escape');
  await p.waitForFunction(() => !document.querySelector('.qrow.editing'));
  assert.deepEqual(await texts(p), ['alpha', 'bravo', 'charlie']);
  assert.equal(await composer(p).inputValue(), '');
  await rows(p).first().dblclick();
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .qrow.editing'));
  assert.equal(await composer(p).inputValue(), 'alpha');
  await p.locator('.pane.focus .keep.on .qrow.editing').getByRole('button', { name: 'Cancel' }).click();
  await p.waitForFunction(() => !document.querySelector('.qrow.editing'));
  assert.equal(await composer(p).inputValue(), '');
  await composer(p).press('Escape'); await keys(p, 'k .');
  assert.equal(await p.locator('.menu').count(), 0);
});

await test('a message being edited is held: when its turn comes nothing starts until the edit is saved', async p => {
  await queued(p, 3);
  await composer(p).press('Escape'); await keys(p, 'Escape Escape');   // stop: the queue pauses
  await p.locator('.pane.focus .keep.on .qhead').waitFor();
  await rows(p).nth(1).dblclick();
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .qrow.editing'));
  await p.locator('.pane.focus .keep.on .qhead').getByRole('button', { name: 'Resume' }).click();
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'alpha' }).waitFor();
  // alpha's turn ends; bravo is the head and still being edited, so it waits, and charlie behind it
  await settle(p, 3500);   // a sample turn takes about 1.5 s
  assert.ok(!(await users(p)).some(t => t.includes('bravo') || t.includes('charlie')));
  assert.equal(await rows(p).count(), 2);
  await composer(p).click(); await p.keyboard.press('End'); await p.keyboard.type(' two'); await p.keyboard.press('Enter');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'bravo two' }).waitFor();
  assert.deepEqual(await texts(p), ['charlie']);
});

await test('queueing a row grows the tray without overflowing it (no scrollbar flash); past its max height the new row scrolls into sight', async p => {
  await openChat(p, 'Fix session-restore race');
  // every frame for a while after each send: the rows never overflow until there are more than fit
  const watch = () => p.evaluate(() => new Promise(res => {
    const seen = []; const t0 = performance.now();
    const tick = () => {
      const r = document.querySelector('.pane.focus .keep.on .qrows');
      if (r) seen.push({ over: r.scrollHeight > r.clientHeight, n: r.querySelectorAll('.qrow').length, h: document.querySelector('.pane.focus .keep.on .qtray').offsetHeight });
      if (performance.now() - t0 < 400) requestAnimationFrame(tick); else res(seen);
    };
    requestAnimationFrame(tick);
  }));
  const fits = 5;   // .qrows max-height 186px at 34px a row
  let last = 0;
  for (const [i, m] of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'].entries()) {
    await composer(p).fill(m);
    const w = watch(); await composer(p).press('Enter'); const seen = await w;
    if (i < fits) {
      assert.ok(seen.every(s => !s.over), `row ${i + 1} overflowed the tray for a frame`);
      const hs = seen.filter(s => s.n === i + 1).map(s => s.h);
      assert.ok(hs.length > 2 && hs[0] < hs.at(-1) && hs.every((h, j) => j === 0 || h >= hs[j - 1]), `the tray grows smoothly: ${hs}`);
      assert.ok(hs[0] >= last - 1, 'it grows from where it was');
      last = hs.at(-1);
    }
  }
  const box = p.locator('.pane.focus .keep.on .qrows');
  const [st, sh, ch] = await box.evaluate(r => [r.scrollTop, r.scrollHeight, r.clientHeight]);
  assert.ok(sh > ch && Math.abs(st + ch - sh) <= 1, 'scrolled to the newest row');
});

await test('drag a row by its grip to reorder', async p => {
  await queued(p);
  await rows(p).nth(2).dragTo(rows(p).nth(0));
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .qrow .qtext')?.textContent === 'charlie');
  assert.deepEqual(await texts(p), ['charlie', 'alpha', 'bravo']);
});

await test('a stop pauses the queue: Resume (or r) starts the next; then it drains in order', async p => {
  await queued(p, 2);
  await composer(p).press('Escape');
  await keys(p, 'Escape Escape');
  const head = p.locator('.pane.focus .keep.on .qhead');
  await head.waitFor();
  assert.ok((await head.innerText()).includes('Queue paused after stop'));
  assert.equal((await rows(p).first().locator('.qsteer').innerText()).trim(), 'Send now');
  await keys(p, 'k r');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'alpha' }).waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .qhead'));
  assert.deepEqual(await texts(p), ['bravo']);
  // alpha's turn ends, then bravo starts by itself
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'bravo' }).waitFor({ timeout: 12000 });
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .qtray'));
});

await test('Codex: after a stop, an empty composer continues the turn (▶, enter): a Continued note, no message', async p => {
  await openChat(p, 'Refactor queue worker');
  const send = p.locator('.pane.focus .keep.on .send');
  assert.equal(await send.getAttribute('aria-label'), 'Stop');
  await composer(p).press('Escape'); await keys(p, 'Escape Escape');
  await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Interrupted' }).waitFor();
  assert.equal(await send.getAttribute('aria-label'), 'Continue the stopped turn');
  assert.equal(await send.isDisabled(), false);
  await composer(p).click(); await composer(p).fill('x');
  assert.equal(await send.getAttribute('aria-label'), 'Send');   // typing makes it send again
  await composer(p).fill('');
  const before = (await users(p)).length;
  await composer(p).press('Enter');
  await p.locator('.pane.focus', { hasText: 'Continued' }).waitFor();
  assert.equal((await users(p)).length, before);
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .send')?.getAttribute('aria-label') === 'Stop');
});

await test('Claude Code: no continue after a stop (send stays disabled); a new message resumes a paused queue', async p => {
  await queued(p, 1);
  await composer(p).press('Escape'); await keys(p, 'Escape Escape');
  await p.locator('.pane.focus .keep.on .qhead').waitFor();
  const send = p.locator('.pane.focus .keep.on .send');
  assert.equal(await send.getAttribute('aria-label'), 'Send');
  assert.ok(await send.isDisabled());
  await composer(p).click(); await composer(p).press('Enter'); await settle(p, 200);
  assert.ok(!(await p.locator('.pane.focus').innerText()).includes('Continued'));
  await composer(p).fill('go on'); await composer(p).press('Enter');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .qhead'));
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'alpha' }).waitFor({ timeout: 12000 });
});

await test('Codex: continue with a paused queue, and the queue goes on after the continued turn', async p => {
  await queued(p, 1, 'Refactor queue worker');
  await composer(p).press('Escape'); await keys(p, 'Escape Escape');
  await p.locator('.pane.focus .keep.on .qhead').waitFor();
  await p.locator('.pane.focus .keep.on .send').click();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .qhead'));
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'alpha' }).waitFor({ timeout: 12000 });
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .qtray'));
});
