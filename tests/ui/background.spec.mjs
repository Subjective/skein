// Background processes (views/chat/BgTray): one line over the composer that opens to a row each, the output popup,
// stop and dismiss, the transcript row's tag, and the keys (a List: k from the composer, j / k, enter, o, x, h, l).
import { assert, keys, page, settle, test } from './harness.mjs';

const tray = p => p.locator('.pane.focus .keep.on .bgtray');
const rows = p => p.locator('.pane.focus .keep.on .bgrow');
const composer = p => p.locator('.pane.focus .keep.on .compw .cm-content').last();
// opens a thread; unless `start` is false, asks the preview's agent for background processes (dev/fakeChat) and
// waits for its turn to end
async function openChat(p, title = 'Tidy PowerShell profile', start = true) {
  await p.locator('#side').getByText(title, { exact: true }).first().click();
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  await p.waitForSelector('.pane.focus .keep.on .chat .col[data-read] > *');
  if (!start) return;
  await composer(p).click();
  await p.keyboard.insertText('Start the dev server in the background'); await p.keyboard.press('Enter');
  await tray(p).waitFor();
  await p.locator('.pane.focus .keep.on .m-asst', { hasText: 'browser preview' }).waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
}
const cur = p => p.evaluate(() => {
  const t = document.querySelector('.pane.focus .keep.on .bgtray'); if (!t) return null;
  if (t.querySelector('.bghead.cur')) return 0;
  const i = [...t.querySelectorAll('.bgrow')].findIndex(r => r.classList.contains('cur'));
  return i < 0 ? null : i + 1;
});

await test('the closed tray says how many run and names them; a thread with none has no tray', async p => {
  await openChat(p, 'Add timestamps to chat rows', false);
  assert.equal(await tray(p).count(), 0);
  await openChat(p);
  assert.equal(await tray(p).locator('.bgn').innerText(), '3 background processes running');
  assert.match(await tray(p).locator('.bgnames').innerText(), /^Start the dev server, pnpm vitest --watch sessions, Test runner/);
  assert.equal(await rows(p).count(), 0);
});

// the room above the tray's first line and below its last, before the next tray or the composer covers it
const insets = p => p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on :is(.bgtray, .qtray)')].map(t => {
  const r = t.getBoundingClientRect(), items = t.querySelectorAll(':is(.bghead, .bgrow, .qhead, .qrow)');
  const first = items[0].getBoundingClientRect(), last = items[items.length - 1].getBoundingClientRect();
  return { top: first.top - r.top - t.clientTop, bottom: t.nextElementSibling.getBoundingClientRect().top - last.bottom };
}));

await test('the trays sit on the composer (and on each other) with the same room below their rows as above', async p => {
  for (const dpr of [1, 1.5]) {
    const q = await page(p.context().browser(), { dpr });
    await openChat(q, 'Tidy PowerShell profile', false);
    await composer(q).click();
    await q.keyboard.insertText('Start the dev server in the background'); await q.keyboard.press('Enter');
    await tray(q).waitFor();
    // a message queued while the turn runs stacks a second tray between it and the composer
    await q.keyboard.insertText('Hold this one'); await q.keyboard.press('Enter');
    await q.locator('.pane.focus .keep.on .qtray').waitFor(); await settle(q, 400);
    const both = await insets(q);
    assert.equal(both.length, 2);
    for (const [i, x] of both.entries()) assert.equal(x.bottom, x.top, `tray ${i} over the ${i ? 'composer' : 'queue'} at ${dpr}x`);
    await q.locator('.pane.focus .keep.on .qtray').waitFor({ state: 'detached', timeout: 15000 });
    await q.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'), null, { timeout: 15000 });
    await settle(q, 300);
    const shut = await insets(q);
    assert.equal(shut[0].bottom, shut[0].top, `closed at ${dpr}x`);
    await tray(q).locator('.bghead').click(); await rows(q).first().waitFor(); await settle(q, 300);
    const open = await insets(q);
    assert.equal(open[0].bottom, open[0].top, `open at ${dpr}x`);
    await q.close();
  }
});

await test('open: a row each with its last line and time; an ended one says so; hover shows Output and Stop', async p => {
  await openChat(p);
  await tray(p).locator('.bghead').click();
  await rows(p).first().waitFor();
  assert.equal(await rows(p).count(), 4);
  assert.equal(await rows(p).nth(0).locator('.bglabel').innerText(), 'Start the dev server');
  assert.equal(await rows(p).nth(0).locator('.bglabel').evaluate(e => e.tagName), 'SPAN', 'a summary is words, not code');
  assert.equal(await rows(p).nth(1).locator('.bglabel').evaluate(e => e.tagName), 'CODE', 'a bare command is code');
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .bgrow .bgline')?.textContent.includes('hmr update'));
  assert.equal(await rows(p).nth(1).locator('.bgline').innerText(), 'Waiting for file changes...');
  assert.match(await rows(p).nth(0).locator('.bgmeta').innerText(), /^4m \d+s$/);
  assert.equal(await rows(p).nth(3).getAttribute('class').then(c => c.includes('done')), true);
  assert.equal(await rows(p).nth(3).locator('.bgmeta').innerText(), '1m 12s');
  // its kind on the left whatever its state; on the right a spinner while it runs, a tick once it ended well
  assert.equal(await rows(p).nth(3).locator('.bgic svg.i-terminal').count(), 1);
  assert.equal(await rows(p).nth(0).locator('.bgend .spin').count(), 1);
  assert.equal(await rows(p).nth(3).locator('.bgend svg.i-check').count(), 1);
  // which its actions take the place of on hover
  const act = rows(p).nth(0).locator('.bgact'), end = rows(p).nth(0).locator('.bgend');
  assert.equal(await act.evaluate(el => getComputedStyle(el).opacity), '0');
  await rows(p).nth(0).hover(); await settle(p, 200);
  assert.equal(await act.evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await end.evaluate(el => getComputedStyle(el).opacity), '0');
  assert.ok(await rows(p).nth(0).getByRole('button', { name: /^Output/ }).isVisible());
  assert.ok(await rows(p).nth(3).getByRole('button', { name: /^Dismiss/ }).count());
  assert.ok(await rows(p).nth(2).getByRole('button', { name: /^Open/ }).count());
  assert.equal(await rows(p).nth(2).locator('.bgact svg.i-popout').count(), 1, "a subagent's Open shows the popup icon");
  // the time sits right beside the spinner or tick, and goes with it on hover
  const gap = await rows(p).nth(3).evaluate(r => r.querySelector('.bgst svg').getBoundingClientRect().left - r.querySelector('.bgmeta').getBoundingClientRect().right);
  assert.ok(gap >= 4 && gap <= 10, `time ${gap}px from the tick`);
  assert.ok(await end.locator('.bgmeta').count(), 'the time is part of what hover swaps out');
  // closes again
  await tray(p).locator('.bghead').click();
  assert.equal(await rows(p).count(), 0);
});

await test('Stop ends a running one (the row says Stopped); Dismiss clears an ended one', async p => {
  await openChat(p);
  await tray(p).locator('.bghead').click();
  await rows(p).nth(1).hover(); await rows(p).nth(1).getByRole('button', { name: /^Stop/ }).click();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .bgrow')[1]?.classList.contains('stopped'));
  assert.match(await rows(p).nth(1).locator('.bgmeta').innerText(), /^Stopped · /);
  assert.equal(await tray(p).locator('.bgn').innerText(), '2 background processes running');
  await rows(p).nth(3).hover(); await rows(p).nth(3).getByRole('button', { name: /^Dismiss/ }).click();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .bgrow').length === 3);
});

await test('the right-hand action takes a real click once the hover fade has settled (the spinner or tick under it does not)', async p => {
  await openChat(p);
  await tray(p).locator('.bghead').click();
  // what a pointer at each action's centre lands on, after the fade: the status it replaced stays painted over it
  const hits = () => p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on .bgrow:hover .bgact button')].map(b => {
    const r = b.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return b.contains(at);
  }));
  for (const i of [0, 3]) { await rows(p).nth(i).hover(); await settle(p, 300); assert.deepEqual(await hits(), [true, true], `row ${i}`); }
  // a plain mouse press, no retries: a running one stops, an ended one goes
  const press = async (row, name) => { await row.hover(); await settle(p, 300); const b = await row.getByRole('button', { name }).boundingBox(); await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };
  await press(rows(p).nth(1), /^Stop/);
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .bgrow')[1]?.classList.contains('stopped'));
  await press(rows(p).nth(3), /^Dismiss/);
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .bgrow').length === 3);
});

await test('Output opens the end of what it printed over the composer; esc closes it', async p => {
  await openChat(p);
  await tray(p).locator('.bghead').click();
  await rows(p).nth(0).hover(); await rows(p).nth(0).getByRole('button', { name: /^Output/ }).click();
  const pop = p.locator('#task-output');
  await pop.waitFor();
  assert.equal(await pop.locator('.to-cmd').innerText(), 'Start the dev server');
  assert.equal(await pop.locator('.to-line').innerText(), '$ pnpm dev', 'the command over what it printed');
  assert.match(await pop.locator('.to-meta').innerText(), /^Running · 4m/);
  await p.waitForFunction(() => document.querySelector('#task-output .to-out')?.textContent.includes('restored 8 threads'));
  // kept at the end
  assert.ok(await pop.locator('.to-out').evaluate(b => b.scrollHeight - b.scrollTop - b.clientHeight < 8));
  const box = await pop.boundingBox(), comp = await p.locator('.pane.focus .keep.on .comp').boundingBox();
  assert.ok(box.y + box.height <= comp.y, 'above the composer');
  await keys(p, 'Escape');
  assert.equal(await pop.count(), 0);
});

await test('Output is a reader: the cursor on the last line, j / k / gg / G / counts move it, V y copies lines, / searches, esc backs out', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(p);
  await tray(p).locator('.bghead').click();
  await rows(p).nth(0).hover(); await rows(p).nth(0).getByRole('button', { name: /^Output/ }).click();
  await p.waitForFunction(() => document.querySelector('#task-output .to-out')?.textContent.includes('restored 8 threads'));
  const ls = p.locator('#task-output .to-l');
  const at = () => p.evaluate(() => [...document.querySelectorAll('#task-output .to-l')].findIndex(l => l.classList.contains('cur')));
  const n = await ls.count();
  assert.equal(await at(), n - 1, 'starts on the last line');
  await keys(p, 'g g'); assert.equal(await at(), 0);
  assert.equal(await p.locator('#task-output .to-out').evaluate(b => b.scrollTop), 0);
  await keys(p, 'j'); assert.equal(await at(), 1);
  await keys(p, '3 j'); assert.equal(await at(), 4);
  await keys(p, 'k'); assert.equal(await at(), 3);
  await keys(p, 'Control+d'); assert.ok(await at() > 3, 'half a screen down');
  await keys(p, 'G'); assert.equal(await at(), n - 1);
  await keys(p, '4 G'); assert.equal(await at(), 3);
  // V selects lines, y copies them and ends the selection
  await keys(p, 'V j'); assert.equal(await p.locator('#task-output .to-l.sel').count(), 2);
  await keys(p, 'y');
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'vite v6.3.5 building SSR bundle for development...\n✓ 41 modules transformed.\n', 'linewise, as Vim copies lines');
  assert.equal(await p.locator('#task-output .to-l.sel').count(), 0);
  // / shows its prompt over the popup; enter goes to the match, n to the next
  await keys(p, '/'); await p.keyboard.insertText('hmr');
  const prompt = p.locator('.menu.rsearch');
  await prompt.waitFor();
  const pr = await prompt.boundingBox();
  assert.ok(await p.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.menu.rsearch'), [pr.x + pr.width / 2, pr.y + pr.height / 2]), 'the prompt is over the popup');
  await keys(p, 'Enter');
  assert.equal(await at(), n - 2);
  await keys(p, 'n'); assert.equal(await at(), n - 1);
  // esc clears the search first, then closes
  await keys(p, 'Escape'); assert.equal(await p.locator('#task-output').count(), 1);
  await keys(p, 'Escape'); assert.equal(await p.locator('#task-output').count(), 0);
});

await test('a click outside the output closes it; a click on a line puts the cursor there', async p => {
  await openChat(p);
  await tray(p).locator('.bghead').click();
  await rows(p).nth(0).hover(); await rows(p).nth(0).getByRole('button', { name: /^Output/ }).click();
  await p.waitForFunction(() => document.querySelector('#task-output .to-out')?.textContent.includes('restored 8 threads'));
  await p.locator('#task-output .to-l').nth(2).click();
  assert.ok(await p.locator('#task-output .to-l').nth(2).evaluate(l => l.classList.contains('cur')));
  await keys(p, 'j');
  assert.ok(await p.locator('#task-output .to-l').nth(3).evaluate(l => l.classList.contains('cur')));
  await p.mouse.click(5, 300);
  await p.waitForFunction(() => !document.querySelector('#task-output'));
});

await test('a background command in the transcript is a plain step that runs while its process does, and opens like any command', async p => {
  await openChat(p);
  // the finished turn is shut under "Worked for": open it and its runs
  await p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on .reply')].pop().querySelectorAll('details.turn, details.run').forEach(d => { d.open = true; }));
  const dev = p.locator('.pane.focus .keep.on details.cx', { has: p.locator(':scope > summary', { hasText: 'Start the dev server' }) }).first();
  await dev.waitFor();
  assert.equal(await p.locator('.pane.focus .keep.on .bgtag').count(), 0, 'no background tag: the tray shows it');
  assert.equal(await dev.locator(':scope > summary .spin').count(), 1);
  // open, the box has the command and what the process has printed so far, and how long it has run
  await dev.locator(':scope > summary').click(); await p.waitForTimeout(350);   // the box unfolds
  assert.equal(await dev.locator('.cx-cmd code').innerText(), '$ pnpm dev');
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .keep.on details.cx .cx-out')].some(o => o.textContent.includes('restored 8 threads')));
  assert.match(await dev.locator('.cx-end').innerText(), /^4m \d+s$/);
  const build = p.locator('.pane.focus .keep.on details.cx', { has: p.locator(':scope > summary code', { hasText: /^pnpm build$/ }) }).first();
  assert.equal(await build.locator(':scope > summary .spin').count(), 0);
  await build.locator(':scope > summary').click(); await p.waitForTimeout(350);
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .keep.on details.cx .cx-out')].some(o => o.textContent.includes('built in 4.12s')));
  assert.equal((await build.locator('.cx-end').innerText()).trim(), '1m 12s');
  assert.equal(await build.locator('.cx-end svg.i').count(), 1, 'and the tick');
});

await test('keys: j past the thread\'s last line lands on the tray\'s heading, as k from the composer does, then j the composer', async p => {
  await openChat(p);
  await composer(p).click(); await keys(p, 'Escape k');
  assert.equal(await cur(p), 0, 'k: the tray');
  await keys(p, 'k'); assert.equal(await cur(p), null, 'k again: the thread');
  await keys(p, 'Shift+G j');
  assert.equal(await cur(p), 0, 'j off the last line: the tray, not past it');
  await keys(p, 'j');
  assert.equal(await cur(p), null);
  assert.ok(await composer(p).evaluate(el => el === document.activeElement), 'then the composer');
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
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .bgrow')[1]?.classList.contains('stopped'));
  await keys(p, 'h');
  assert.equal(await cur(p), 0);
  await keys(p, 'h');
  assert.equal(await rows(p).count(), 0);
  // j past the tray is the composer
  await keys(p, 'j');
  assert.equal(await cur(p), null);
  assert.ok(await composer(p).evaluate(el => el.closest('.cm-editor').classList.contains('cm-focused')));
});

await test('k up a command\'s output scrolls its box a line at a time to its first line before going on to the command', async p => {
  await openChat(p);
  await p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on .reply')].pop().querySelectorAll('details.turn, details.run').forEach(d => { d.open = true; }));
  const dev = p.locator('.pane.focus .keep.on details.cx', { has: p.locator(':scope > summary', { hasText: 'Start the dev server' }) }).first();
  await dev.locator(':scope > summary').click(); await settle(p, 350);
  const out = dev.locator('.cx-out');
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .keep.on .cx-out')].some(o => o.textContent.includes('restored 8 threads')));
  assert.ok(await out.evaluate(o => o.scrollTop > 0), 'the box shows the end of the output');
  // the reader's cursor on the last line of the output
  await out.evaluate(o => o.scrollTop = o.scrollHeight);
  const last = await out.evaluate(o => { const r = document.createRange(); r.selectNodeContents(o); const q = [...r.getClientRects()].filter(x => x.height > 0).pop(); return { x: q.left + 4, y: (q.top + q.bottom) / 2 }; });
  await p.mouse.click(last.x, last.y); await settle(p);
  const where = () => p.evaluate(() => {
    const h = [...(CSS.highlights.get('vcur') || [])][0], el = h?.startContainer.parentElement;
    const o = el?.closest('.cx-out'), line = h && o ? o.textContent.slice(0, h.startOffset + o.textContent.indexOf(h.startContainer.data)).split('\n').length : 0;
    return { inOut: !!o, inCmd: !!el?.closest('.cx-cmd'), top: o?.scrollTop ?? null, line };
  });
  let w = await where(), prev = w;
  assert.ok(w.inOut, 'on the output');
  for (let i = 0; i < 60 && w.inOut; i++) { prev = w; await keys(p, 'k'); w = await where(); }
  assert.ok(w.inCmd, `k went on to the command (${JSON.stringify(w)})`);
  assert.equal(prev.top, 0, 'the box was scrolled to its top first');
  assert.equal(prev.line, 1, 'from the first line of the output');
  // and j back down: the box scrolls to its end before the cursor leaves it
  const end = () => out.evaluate(o => o.scrollHeight - o.clientHeight);
  for (let i = 0; i < 4 && !w.inOut; i++) { await keys(p, 'j'); w = await where(); }
  assert.ok(w.inOut, 'j from the command goes into the output');
  for (let i = 0; i < 60 && w.inOut; i++) { prev = w; await keys(p, 'j'); w = await where(); }
  assert.ok(Math.abs(prev.top - await end()) < 2, `the box was scrolled to its end first (${prev.top})`);
});
