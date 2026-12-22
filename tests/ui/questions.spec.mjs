// Questions the agent asks (views/chat/QuestionTray): on the composer's top edge, one at a time with ‹ 1 of 3 ›,
// options, multi-select, an answer of your own, Skip, Skip all, Submit. Every state, by keys and by mouse.
import { assert, keys, mode, settle, test } from './harness.mjs';

async function openChat(p, title = 'Add timestamps to chat rows') {
  await p.locator('#side').getByText(title, { exact: true }).first().click();
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  await p.waitForSelector('.pane.focus .keep.on .chat .col[data-read] > *');
}
const composer = p => p.locator('.pane.focus .keep.on .compw .cm-content').last();
const tray = p => p.locator('.pane.focus .keep.on .asktray');
const question = p => tray(p).locator('.ask-t').innerText();
const pager = p => tray(p).locator('.ask-n').innerText();
const cur = p => p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on .asktray .ask-o')].findIndex(r => r.classList.contains('cur')));
const chosen = p => p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on .asktray .ask-o')].flatMap((r, i) => (r.classList.contains('on') ? [i] : [])));
/** The pretend agent asks three questions: one choice, several (multi-select), one choice. */
async function ask(p, text = 'ask') {
  await openChat(p);
  await composer(p).fill(text); await composer(p).press('Enter');
  await tray(p).waitFor();
  await settle(p, 200);
}
/** The transcript's record of the last answers. The tray closes at once and the record comes with the agent's event,
 *  so wait for the one after your last message (textContent: a new reply may not be painted yet, skein-ci-flakes). */
const answered = p => ({ innerText: async () => (await p.waitForFunction(() => {
  const col = document.querySelector('.pane.focus .keep.on .col[data-read]'), i = [...col.querySelectorAll('.i-ask')].at(-1), u = [...col.querySelectorAll('.m-user')].at(-1);
  if (!i || (u && !(u.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING))) return null;
  return (i.closest('.note-block') ?? i.closest('.note-row'))?.textContent;
})).jsonValue() });

await test('a question shows on the composer, not in the transcript, and takes the keys', async p => {
  await ask(p);
  assert.equal(await question(p), 'Where should restored sessions keep their state?');
  assert.equal(await pager(p), '1 of 3');
  assert.equal(await p.locator('.pane.focus .keep.on .appr').count(), 0, 'no inline approval card');
  assert.equal(await cur(p), 0, 'the first row has the cursor');
  assert.ok(await tray(p).evaluate(el => el.classList.contains('kb')));
  assert.equal(await tray(p).locator('.ask-o').count(), 4, 'three options and your own answer');
  assert.equal(await tray(p).getByRole('button', { name: 'Next', exact: true }).isDisabled(), true, 'Next waits for an answer');
});

await test('keys: j / k move, enter picks and goes on, h / l step back and forth keeping answers', async p => {
  await ask(p);
  await keys(p, 'j j');
  assert.equal(await cur(p), 2);
  await keys(p, 'k');
  assert.equal(await cur(p), 1);
  await keys(p, 'Enter'); await settle(p, 200);
  assert.equal(await pager(p), '2 of 3');
  assert.equal(await question(p), 'Which checks should run before this merges?');
  await keys(p, 'h'); await settle(p, 200);
  assert.equal(await pager(p), '1 of 3');
  assert.deepEqual(await chosen(p), [1], 'JSON files is still picked');
  await keys(p, 'l'); await settle(p, 200);
  assert.equal(await pager(p), '2 of 3');
});

await test('multi-select: numbers and space tick, enter goes on; your own answer adds to the ticks', async p => {
  await ask(p);
  await keys(p, '1'); await settle(p, 200);   // a number picks and goes on
  assert.equal(await pager(p), '2 of 3');
  assert.ok((await tray(p).locator('.ask-any').innerText()).includes('Pick any'));
  await keys(p, '1 3');
  assert.deepEqual(await chosen(p), [0, 2]);
  assert.equal(await cur(p), 2, 'a number puts the cursor on its row');
  await keys(p, 'k Space');
  assert.deepEqual(await chosen(p), [0, 1, 2]);
  await keys(p, 'Space');
  assert.deepEqual(await chosen(p), [0, 2]);
  await keys(p, 'i'); await p.keyboard.type('Lint');
  assert.equal(await mode(p), 'INSERT');
  assert.deepEqual(await chosen(p), [0, 2, 4]);
  await keys(p, 'Enter'); await settle(p, 200);
  assert.equal(await pager(p), '3 of 3');
});

await test('single choice: typing your own answer replaces the pick, and picking again drops it', async p => {
  await ask(p);
  await keys(p, 'Enter'); await settle(p, 200);   // SQLite
  await keys(p, 'h'); await settle(p, 200);
  assert.deepEqual(await chosen(p), [0]);
  await keys(p, 'G'); assert.equal(await cur(p), 3);
  await keys(p, 'Enter'); await p.keyboard.type('Postgres');
  assert.deepEqual(await chosen(p), [3]);
  await keys(p, 'Escape Escape');   // NORMAL in the field, then back to the rows
  assert.equal(await cur(p), 3);
  await keys(p, '2'); await settle(p, 200);
  await keys(p, 'h'); await settle(p, 200);
  assert.deepEqual(await chosen(p), [1]);
});

await test('submit: enter on the last question sends; the answers stay in the transcript', async p => {
  await ask(p);
  await keys(p, '2'); await settle(p, 200);
  await keys(p, '1 4'); await keys(p, 'Enter'); await settle(p, 200);
  assert.equal(await pager(p), '3 of 3');
  assert.equal(await tray(p).getByRole('button', { name: 'Submit' }).isVisible(), true);
  await keys(p, 'j Enter');
  await tray(p).waitFor({ state: 'detached' });
  const note = await answered(p).innerText();
  assert.ok(note.includes('Answered 3 questions'), note);
  assert.ok(note.includes('JSON files') && note.includes('Unit tests, Windows build') && note.includes('/resume'), note);
  // the keys go back to the composer
  await p.waitForFunction(() => document.activeElement?.closest('.compw .cm-editor'));
});

await test('skip: s passes over one (it reads skipped), S skips them all', async p => {
  await ask(p);
  await keys(p, 's'); await settle(p, 200);
  assert.equal(await pager(p), '2 of 3');
  await keys(p, '2 Enter'); await settle(p, 200);
  await keys(p, 's');
  await tray(p).waitFor({ state: 'detached' });
  const note = await answered(p).innerText();
  assert.ok(note.includes('Answered 1 of 3 questions') && note.includes('Skipped') && note.includes('Where should restored sessions keep their state?'), note);
  await composer(p).fill('ask again'); await composer(p).press('Enter');
  await tray(p).waitFor(); await settle(p, 200);
  await keys(p, 'S');
  await tray(p).waitFor({ state: 'detached' });
  assert.equal(await answered(p).innerText(), 'Skipped the questions');
});

await test('mouse: a click picks and goes on; Next, Skip, the pager and Skip all work', async p => {
  await ask(p);
  await tray(p).locator('.ask-o').nth(2).click(); await settle(p, 200);
  assert.equal(await pager(p), '2 of 3');
  await tray(p).getByRole('button', { name: 'Previous question' }).click(); await settle(p, 200);
  assert.deepEqual(await chosen(p), [2]);
  await tray(p).getByRole('button', { name: 'Next', exact: true }).click(); await settle(p, 200);
  await tray(p).locator('.ask-o').nth(1).click();
  assert.equal(await pager(p), '2 of 3', 'ticking does not go on');
  assert.deepEqual(await chosen(p), [1]);
  await tray(p).getByRole('button', { name: 'Skip', exact: true }).click(); await settle(p, 200);
  assert.equal(await pager(p), '3 of 3');
  // the last row is a field: a click types there
  await tray(p).locator('.ask-f').click(); await p.keyboard.type('/reopen');
  assert.equal(await mode(p), 'INSERT');
  await tray(p).getByRole('button', { name: 'Submit' }).click();
  await tray(p).waitFor({ state: 'detached' });
  const note = await answered(p).innerText();
  assert.ok(note.includes('Answered 2 of 3 questions') && note.includes('In memory') && note.includes('/reopen'), note);
});

await test('mouse: Skip all', async p => {
  await ask(p);
  await tray(p).getByRole('button', { name: 'Skip all' }).click();
  await tray(p).waitFor({ state: 'detached' });
  assert.equal(await answered(p).innerText(), 'Skipped the questions');
});

await test('focus: esc gives the keys to the composer, k from it comes back, y / n from NORMAL', async p => {
  await ask(p);
  await keys(p, 'Escape');
  await p.waitForFunction(() => document.activeElement?.closest('.compw .cm-editor'));
  assert.equal(await cur(p), -1, 'no row cursor while the composer has the keys');
  await keys(p, 'k');
  assert.equal(await cur(p), 0);
  await keys(p, 'j j j j');   // past the last row: the composer
  await p.waitForFunction(() => document.activeElement?.closest('.compw .cm-editor'));
  await keys(p, 'k k');   // the last row, then the one above
  assert.equal(await cur(p), 2);
  // typing in the composer leaves the question waiting; a new one doesn't take the keys from it
  await keys(p, 'Escape');
  await composer(p).click(); await p.keyboard.type('hold on');
  assert.equal(await cur(p), -1);
  await keys(p, 'Escape');
  await composer(p).fill(''); await composer(p).press('Escape');
  // n from NORMAL with nothing focused skips them all
  await p.evaluate(() => document.activeElement?.blur());
  await keys(p, 'n');
  await tray(p).waitFor({ state: 'detached' });
  assert.equal(await answered(p).innerText(), 'Skipped the questions');
});

await test('a question with no options takes only your answer', async p => {
  await ask(p, 'ask name');
  assert.equal(await question(p), 'What should the new branch be called?');
  assert.equal(await tray(p).locator('.ask-pg').count(), 0, 'no pager for one question');
  assert.equal(await tray(p).locator('.ask-o').count(), 1);
  assert.equal(await tray(p).locator('.ask-f').getAttribute('placeholder'), 'Type your answer');
  await keys(p, 'Enter'); await p.keyboard.type('fix/restore-race');
  await keys(p, 'Enter');
  await tray(p).waitFor({ state: 'detached' });
  const note = await answered(p).innerText();
  assert.ok(note.includes('Answered 1 question') && note.includes('What should the new branch be called?') && note.includes('fix/restore-race'), note);
});

await test('looks: the picked option and the keys\' row use the theme tokens in light and dark', async p => {
  await ask(p);
  await keys(p, '2'); await keys(p, 'h'); await settle(p, 250);
  for (const theme of ['dark', 'light']) {
    await p.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
    await settle(p, 200);
    const token = n => p.evaluate(n => { const d = document.createElement('div'); d.style.color = `var(${n})`; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, n);
    const badge = await tray(p).locator('.ask-o.on .ask-b').evaluate(el => getComputedStyle(el).backgroundColor);
    assert.equal(badge, await token('--fg'), `${theme}: the picked number is filled`);
    const row = await tray(p).locator('.ask-o.cur').evaluate(el => getComputedStyle(el).backgroundColor);
    const active = await p.evaluate(() => { const d = document.createElement('div'); d.style.background = 'var(--active)'; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; });
    assert.equal(row, active, `${theme}: the keys' row`);
  }
});

await test('focus: k past the first row reads the thread, and j off its last line comes back to the question', async p => {
  await ask(p);
  await keys(p, 'k');   // past the first row: the thread
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .asktray .ask-o.cur'));
  await keys(p, 'Shift+G j');
  assert.equal(await cur(p), 0, 'the question has the keys again, on its first row');
});
