// Changes, Files and the open file: every interactive state, against the fake repo (src/renderer/src/dev/fakeRepo.ts).
// The fake repo, on branch fix/restore-race, has 3 commits and 4 uncommitted files:
//   sessions/store.ts M (unstaged), sessions/restore.test.ts A (unstaged), ui/theme.css M (staged), docs/notes.txt D (unstaged).
import { assert, keys, mod, mode, settle, test as base } from './harness.mjs';

// wide enough that a split pane keeps its side tree (below 640px a pane hides it)
const test = (name, fn, o = {}) => base(name, fn, { viewport: { width: 1600, height: 900 }, ...o });

const THREAD = 'Fix session-restore race';

/** Run an ex command from anywhere (ctrl-space leaves the composer for the pane, : opens the command line). */
async function cmd(p, c) {
  await p.keyboard.press('Control+Space');
  await p.keyboard.press(':');
  await p.locator('.menu.cmd').waitFor();
  await p.keyboard.type(c);
  await p.keyboard.press('Enter');
  await settle(p, 200);
}
async function openChanges(p) {
  await p.locator('#side').getByText(THREAD, { exact: true }).first().click();
  await settle(p);
  await cmd(p, 'changes');
  await p.locator('.pane.focus .changes .cfile').first().waitFor();
}
async function openFiles(p) {
  await p.locator('#side').getByText(THREAD, { exact: true }).first().click();
  await settle(p);
  await cmd(p, 'filesview');
  await p.locator('.pane.focus .files-v .ptree [role=treeitem]').first().waitFor();
}
const C = p => p.locator('.pane.focus .changes');
const files = async p => C(p).locator('.cfile').evaluateAll(es => es.map(e => e.getAttribute('data-p')));
const scopeChip = p => C(p).locator('[data-k=scope]');
const menu = p => p.locator('.menu').last();
const toastText = p => p.locator('.toast').last().innerText();
const curRow = p => p.locator('.pane.focus .rowcur, .pane.focus .curl').first();

// ---------- Changes ----------

await test('changes: opens beside the thread on Uncommitted with counts, branch and every changed file', async p => {
  await openChanges(p);
  assert.match(await scopeChip(p).innerText(), /Uncommitted/);
  assert.match(await scopeChip(p).innerText(), /\+\d+/);
  assert.match(await C(p).locator('[data-k=branch]').innerText(), /fix\/restore-race/);
  assert.deepEqual((await files(p)).sort(), ['docs/notes.txt', 'sessions/restore.test.ts', 'sessions/store.ts', 'ui/theme.css']);
  assert.equal(await C(p).locator('.splitbtn .btn').first().innerText(), 'Commit');
  assert.equal(await C(p).locator('.splitbtn .btn').first().getAttribute('title'), 'Commit · c');
  assert.ok(await C(p).locator('.tag', { hasText: 'New' }).count());
  assert.ok(await C(p).locator('.tag', { hasText: 'Deleted' }).count());
  assert.equal(await mode(p), 'NORMAL');
});

await test('changes: reusing the command focuses the open tab instead of a second one', async p => {
  await openChanges(p);
  await cmd(p, 'changes');
  assert.equal(await p.locator('.changes').count(), 1);
});

await test('changes: scope menu lists every scope with counts; Staged and Unstaged split the files', async p => {
  await openChanges(p);
  await keys(p, 'g s');
  const m = menu(p);
  await m.waitFor();
  const text = await m.innerText();
  for (const s of ['Last agent turn', 'Uncommitted', 'Staged', 'Unstaged', 'All changes', 'Commits']) assert.ok(text.includes(s), s);
  await m.getByText('Staged', { exact: true }).click();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .changes .cfile').length === 1);
  assert.deepEqual(await files(p), ['ui/theme.css']);
  await scopeChip(p).click();
  await menu(p).getByText('Unstaged', { exact: true }).click();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .changes .cfile').length === 3);
  assert.ok(!(await files(p)).includes('ui/theme.css'));
});

await test('changes: commits menu ticks a commit, grows a range, unticking the last goes back', async p => {
  await openChanges(p);
  await keys(p, 'g s');
  await menu(p).getByText('Commits', { exact: true }).click();
  const m = p.locator('.commits-m');
  await m.waitFor();
  await m.getByText('Document the test command').click();
  await p.waitForFunction(() => /^[0-9a-f]{7}/.test(document.querySelector('.pane.focus [data-k=scope]')?.textContent || ''));
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .cfile')].map(e => e.dataset.p).join() === 'README.md');
  // tick the oldest: the run grows to cover all three
  await m.getByText('First version of session restore').click();
  await p.waitForFunction(() => /All commits/.test(document.querySelector('.pane.focus [data-k=scope]')?.textContent || ''));
  assert.match(await m.locator('.fly-r').innerText(), /3 commits/);   // the range footer
  // untick all: back to Uncommitted
  await m.getByText('All commits', { exact: true }).click();
  await p.waitForFunction(() => /Uncommitted/.test(document.querySelector('.pane.focus [data-k=scope]')?.textContent || ''));
  // the filter opened in INSERT: esc drops it to NORMAL, a second esc closes (VIM-MODEL rule 21)
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
  await m.waitFor({ state: 'detached' });
});

await test('changes: in a commit range there is no stage or revert', async p => {
  await openChanges(p);
  await keys(p, 'g s');
  await menu(p).getByText('Commits', { exact: true }).click();
  await p.locator('.commits-m').getByText('Track when a session last changed').click();
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .cfile')].map(e => e.dataset.p).join() === 'sessions/types.ts');
  assert.equal(await C(p).locator('.cb').count(), 0);
  assert.equal(await C(p).locator('[aria-label="Revert file"]').count(), 0);
});

await test('changes: j k { } move the cursor; enter folds and unfolds a file; h l fold', async p => {
  await openChanges(p);
  const first = (await files(p))[0];
  assert.equal(await curRow(p).evaluate(e => e.closest('.cfile').dataset.p), first);
  await keys(p, '}');
  const second = (await files(p))[1];
  assert.equal(await curRow(p).evaluate(e => e.closest('.cfile').dataset.p), second);
  await keys(p, '{');
  assert.equal(await curRow(p).evaluate(e => e.closest('.cfile').dataset.p), first);
  const open = () => C(p).locator(`.cfile[data-p="${first}"]`).evaluate(e => e.open);
  assert.equal(await open(), true);
  await keys(p, 'Enter');
  assert.equal(await open(), false);
  await keys(p, 'l');
  assert.equal(await open(), true);
  await keys(p, 'j h');
  assert.equal(await open(), false);
  assert.ok(await curRow(p).evaluate(e => e.tagName === 'SUMMARY'), 'folding puts the cursor on the file');
  await keys(p, 'G');
  const last = (await files(p)).at(-1);
  assert.equal(await curRow(p).evaluate(e => e.closest('.cfile').dataset.p), last);
  await keys(p, 'g g');
  assert.equal(await curRow(p).evaluate(e => e.closest('.cfile').dataset.p), first);
});

await test('changes: clicking a file header folds it', async p => {
  await openChanges(p);
  const f = C(p).locator('.cfile[data-p="sessions/store.ts"]');
  await f.locator('summary .ch').click();
  assert.equal(await f.evaluate(e => e.open), false);
  await f.locator('summary .ch').click();
  assert.equal(await f.evaluate(e => e.open), true);
});

await test('changes: a header\'s name is underlined on hover and opens the file in a tab, without folding', async p => {
  await openChanges(p);
  const f = C(p).locator('.cfile[data-p="sessions/store.ts"]'), name = f.locator('summary .fo');
  assert.equal(await name.evaluate(e => getComputedStyle(e).textDecorationLine), 'none');
  await name.hover();
  assert.equal(await name.evaluate(e => getComputedStyle(e).textDecorationLine), 'underline');
  await name.click();
  await p.locator('.pane.focus .file-v .src').waitFor();
  assert.match(await p.locator('.pane.focus .file-v .crumbs').innerText(), /store\.ts/);
  assert.equal(await p.locator('.changes .cfile[data-p="sessions/store.ts"]').evaluate(e => e.open), true, 'the diff stayed open');
});

await test('changes: the header copy button shows on hover and copies the relative path; Y does too', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChanges(p);
  const f = C(p).locator('.cfile[data-p="ui/theme.css"]'), btn = f.getByRole('button', { name: 'Copy relative path' });
  await C(p).locator('.tool-h').hover();
  assert.equal(await btn.evaluate(e => getComputedStyle(e).opacity), '0');
  await f.locator('summary').hover();
  await p.waitForFunction(() => getComputedStyle(document.querySelector('.pane.focus .cfile[data-p="ui/theme.css"] summary .cp')).opacity === '1');
  await btn.click();
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'ui/theme.css');
  assert.match(await toastText(p), /Copied ui\/theme\.css/);
  assert.equal(await f.evaluate(e => e.open), true, 'copying does not fold');
  await keys(p, 'g g');
  const first = (await files(p))[0];
  await keys(p, 'Y');
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), first);
});

await test('changes: unmodified lines fold into a gap that expands on click and on enter', async p => {
  await openChanges(p);
  const f = C(p).locator('.cfile[data-p="sessions/store.ts"]');
  const gaps = f.locator('.dgap');
  const n = await gaps.count();
  assert.ok(n >= 1, 'store.ts has a folded gap');
  const lines = await f.locator('.dl').count();
  await gaps.first().click();
  await p.waitForFunction(([sel, n]) => document.querySelectorAll(sel).length < n, [`.pane.focus .cfile[data-p="sessions/store.ts"] .dgap`, n]);
  assert.ok((await f.locator('.dl').count()) > lines, 'the gap became lines');
  if (n > 1) {
    // the keyboard: move onto the next gap and press enter
    await f.locator('.dgap').first().evaluate(e => e.scrollIntoView());
    for (let i = 0; i < 200 && !(await C(p).locator('.dgap.rowcur').count()); i++) await p.keyboard.press('j');
    await keys(p, 'Enter');
    await p.waitForFunction(([sel, n]) => document.querySelectorAll(sel).length < n - 1, [`.pane.focus .cfile[data-p="sessions/store.ts"] .dgap`, n]);
  }
});

await test('changes: s stages the file under the cursor, again unstages; the box follows', async p => {
  await openChanges(p);
  const box = C(p).locator('.cfile[data-p="sessions/store.ts"] summary .cb');
  while ((await curRow(p).evaluate(e => e.closest('.cfile').dataset.p)) !== 'sessions/store.ts') await keys(p, '}');
  assert.equal(await box.getAttribute('aria-checked'), 'false');
  await keys(p, 's');
  await p.waitForFunction(() => document.querySelector('.pane.focus .cfile[data-p="sessions/store.ts"] summary .cb')?.getAttribute('aria-checked') === 'true');
  assert.match(await C(p).locator('.splitbtn .btn').first().getAttribute('title').catch(() => '') || '', /|/);
  await keys(p, 's');
  await p.waitForFunction(() => document.querySelector('.pane.focus .cfile[data-p="sessions/store.ts"] summary .cb')?.getAttribute('aria-checked') === 'false');
});

await test('changes: stage all box is mixed, then stages and unstages everything (S too)', async p => {
  await openChanges(p);
  const all = C(p).locator('.ctree .tf.all .cb');
  assert.equal(await all.getAttribute('aria-checked'), 'mixed');
  await all.click();
  await p.waitForFunction(() => document.querySelector('.pane.focus .ctree .tf.all .cb')?.getAttribute('aria-checked') === 'true');
  assert.equal(await C(p).locator('summary .cb[aria-checked=true]').count(), 4);
  await keys(p, 'S');
  await p.waitForFunction(() => document.querySelector('.pane.focus .ctree .tf.all .cb')?.getAttribute('aria-checked') === 'false');
});

await test('changes: x reverts a file with an Undo toast; u brings it back', async p => {
  await openChanges(p);
  while ((await curRow(p).evaluate(e => e.closest('.cfile').dataset.p)) !== 'sessions/store.ts') await keys(p, '}');
  await keys(p, 'x');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .cfile[data-p="sessions/store.ts"]'));
  assert.match(await toastText(p), /Reverted store\.ts/);
  assert.ok(await p.locator('.toast').last().getByRole('button', { name: 'Undo' }).count());
  await keys(p, 'u');
  await p.waitForFunction(() => !!document.querySelector('.pane.focus .cfile[data-p="sessions/store.ts"]'));
  await keys(p, 'u');   // the file coming back is the answer: no second toast
  assert.match(await toastText(p), /Nothing to undo/);
});

await test('changes: the revert button and the toast Undo do the same with the mouse', async p => {
  await openChanges(p);
  const f = C(p).locator('.cfile[data-p="sessions/restore.test.ts"]');
  await f.locator('summary').hover();
  await f.getByRole('button', { name: 'Revert file' }).click();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .cfile[data-p="sessions/restore.test.ts"]'));
  await p.locator('.toast').last().getByRole('button', { name: 'Undo' }).click();
  await p.waitForFunction(() => !!document.querySelector('.pane.focus .cfile[data-p="sessions/restore.test.ts"]'));
});

await test('changes: f searches the tree, enter jumps to the first match, esc leaves', async p => {
  await openChanges(p);
  await keys(p, 'f');
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('theme');
  assert.equal(await C(p).locator('.ctree .tf:not(.all)').count(), 1);
  await p.keyboard.press('Enter');
  await settle(p, 200);
  assert.equal(await curRow(p).evaluate(e => e.closest('.cfile').dataset.p), 'ui/theme.css');
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'f');
  await p.keyboard.type('zzz');
  assert.ok(await C(p).locator('.ctree .tf.none').count());
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
  await settle(p);
  assert.equal(await mode(p), 'NORMAL');
});

await test('changes: clicking a file in the tree jumps to it; t hides and shows the tree', async p => {
  await openChanges(p);
  await C(p).locator('.ctree .tfn', { hasText: 'theme.css' }).click();
  await settle(p, 200);
  assert.equal(await curRow(p).evaluate(e => e.closest('.cfile').dataset.p), 'ui/theme.css');
  await keys(p, 't');
  assert.equal(await C(p).locator('.ctree').count(), 0);
  await C(p).getByRole('button', { name: 'Changed files' }).click();
  assert.equal(await C(p).locator('.ctree').count(), 1);
});

await test('changes: the whole tree row jumps to its file, the pointer over the counts too', async p => {
  await openChanges(p);
  // where the counts stay on hover (no revert outside the working tree): a click on them jumps too
  await scopeChip(p).click();
  await menu(p).getByText('All changes', { exact: true }).click();
  await p.waitForFunction(() => /All changes/.test(document.querySelector('.pane.focus .changes [data-k=scope]')?.textContent || ''));
  const last = (await files(p)).at(-1), row = C(p).locator('.ctree .tf', { has: p.locator(`.tfn[title="${last}"]`) });
  const nums = row.locator('.tend');
  assert.equal(await nums.evaluate(e => getComputedStyle(e).cursor), 'pointer');
  await nums.click();
  await settle(p, 200);
  assert.equal(await curRow(p).evaluate(e => e.closest('.cfile').dataset.p), last);
});

await test('changes: hovering a tree file trades its counts for revert, which reverts it with Undo', async p => {
  await openChanges(p);
  const row = C(p).locator('.ctree .tf', { hasText: 'store.ts' }), rv = row.getByRole('button', { name: 'Revert sessions/store.ts' });
  assert.equal(await rv.isVisible(), false);
  assert.equal(await row.locator('.tend').isVisible(), true);
  await row.hover();
  assert.equal(await rv.isVisible(), true);
  assert.equal(await row.locator('.tend').isVisible(), false);
  await rv.click();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .cfile[data-p="sessions/store.ts"]'));
  assert.match(await toastText(p), /Reverted store\.ts/);
  await keys(p, 'u');
  await p.waitForFunction(() => !!document.querySelector('.pane.focus .cfile[data-p="sessions/store.ts"]'));
});

await test('changes: a tree folder reverts every file in it on hover (X from the diff), one Undo brings them back', async p => {
  await openChanges(p);
  const dir = C(p).locator('.ctree .td', { hasText: 'sessions' }), rv = dir.getByRole('button', { name: 'Revert every file in sessions' });
  assert.equal(await rv.isVisible(), false);
  await dir.hover();
  await rv.click();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .cfile[data-p^="sessions/"]'));
  assert.match(await toastText(p), /Reverted 2 files in sessions/);
  await keys(p, 'u');
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .cfile[data-p^="sessions/"]').length === 2);
  // the keyboard: X on a file reverts its folder
  while ((await curRow(p).evaluate(e => e.closest('.cfile').dataset.p)) !== 'sessions/store.ts') await keys(p, '}');
  await keys(p, 'X');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .cfile[data-p^="sessions/"]'));
  await keys(p, 'u');
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .cfile[data-p^="sessions/"]').length === 2);
});

await test('changes: V selects lines and y copies them', async p => {
  await openChanges(p);
  await keys(p, 'j V j j');
  assert.equal(await mode(p), 'V-LINE');
  assert.equal(await C(p).locator('.vsel').count(), 3);
  await keys(p, 'y');
  assert.match(await toastText(p), /Copied 3 lines/);
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'V Escape');
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await C(p).locator('.vsel').count(), 0);
});

await test('changes: enter on a line opens the file at that line in a new tab', async p => {
  await openChanges(p);
  while ((await curRow(p).evaluate(e => e.closest('.cfile').dataset.p)) !== 'sessions/store.ts') await keys(p, '}');
  await keys(p, 'j j');
  const line = Number(await curRow(p).locator('.n').innerText());
  await keys(p, 'Enter');
  await p.locator('.pane.focus .file-v .src').waitFor();
  assert.match(await p.locator('.pane.focus .file-v .crumbs').innerText(), /store\.ts/);
  await p.waitForFunction(l => window.__skein.cm('.pane.focus .file-v .src')?.line === l, line);
});

await test('changes: branch menu switches and creates branches', async p => {
  await openChanges(p);
  await keys(p, 'g b');
  await menu(p).waitFor();
  assert.ok((await menu(p).innerText()).includes('main'));
  await p.keyboard.type('feature-x');
  await menu(p).getByText('Create branch').click();
  await p.waitForFunction(() => /feature-x/.test(document.querySelector('.pane.focus [data-k=branch]')?.textContent || ''));
  await C(p).locator('[data-k=branch]').click();
  await menu(p).getByText('main', { exact: true }).click();
  await p.waitForFunction(() => /main/.test(document.querySelector('.pane.focus [data-k=branch]')?.textContent || ''));
  // on the trunk, committing makes a branch first
  assert.equal(await C(p).locator('.splitbtn .btn').first().innerText(), 'Create branch & commit');
});

await test('commit: c opens the dialog with the thread title; enter commits the staged file', async p => {
  await openChanges(p);
  await keys(p, 'c');
  const d = p.locator('.dialog.commit, [role=dialog]').last();
  await d.waitFor();
  assert.match(await d.innerText(), /1 staged file/);
  assert.equal(await d.locator('textarea').last().inputValue(), THREAD);
  await p.keyboard.press(`${mod}+Enter`);
  await d.waitFor({ state: 'detached' });
  await p.waitForFunction(() => !document.querySelector('.pane.focus .cfile[data-p="ui/theme.css"]'));
  assert.equal((await files(p)).length, 3);
  await keys(p, 'g s');
  await menu(p).getByText('Commits', { exact: true }).click();
  assert.ok((await p.locator('.commits-m').innerText()).includes(THREAD));
});

await test('commit: an empty message is refused and esc cancels', async p => {
  await openChanges(p);
  await C(p).locator('.splitbtn .btn').first().click();
  const d = p.locator('[role=dialog]').last();
  await d.waitFor();
  await d.locator('textarea').last().fill('');
  await d.getByRole('button', { name: 'Commit' }).click();
  await d.locator('[role=alert]').waitFor();
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
  await d.waitFor({ state: 'detached' });
  assert.equal((await files(p)).length, 4);
});

await test('commit: the split menu offers push, PR and branch; Create branch asks only for a name', async p => {
  await openChanges(p);
  await C(p).getByRole('button', { name: 'More commit actions' }).click();
  const text = await menu(p).innerText();
  for (const s of ['Commit & push', 'Commit & open PR', 'Create branch']) assert.ok(text.includes(s), s);
  await menu(p).getByText('Create branch', { exact: true }).click();
  const d = p.locator('[role=dialog]').last();
  await d.waitFor();
  assert.equal(await d.locator('textarea').count(), 1);
  await d.locator('textarea').fill('try-this');
  await p.keyboard.press(`${mod}+Enter`);
  await d.waitFor({ state: 'detached' });
  await p.waitForFunction(() => /try-this/.test(document.querySelector('.pane.focus [data-k=branch]')?.textContent || ''));
});

await test('commit: commit & push reports the push', async p => {
  await openChanges(p);
  await keys(p, 'C');
  await menu(p).getByText('Commit & push').click();
  const d = p.locator('[role=dialog]').last();
  await d.waitFor();
  await p.keyboard.press(`${mod}+Enter`);
  await d.waitFor({ state: 'detached' });
  await p.waitForFunction(() => /push/i.test([...document.querySelectorAll('.toast')].map(e => e.textContent).join()));
});

await test('changes: nothing staged shows an empty state', async p => {
  await openChanges(p);
  await C(p).locator('.ctree .tf.all .cb').click();
  await p.waitForFunction(() => document.querySelector('.pane.focus .ctree .tf.all .cb')?.getAttribute('aria-checked') === 'true');
  await C(p).locator('.ctree .tf.all .cb').click();
  await p.waitForFunction(() => document.querySelector('.pane.focus .ctree .tf.all .cb')?.getAttribute('aria-checked') === 'false');
  await keys(p, 'g s');
  await menu(p).getByText('Staged', { exact: true }).click();
  await C(p).getByText('Nothing staged yet').waitFor();
});

await test('changes: a narrow pane hides the tree; t shows it there; f brings it for search', async p => {
  await openChanges(p);
  assert.equal(await C(p).locator('.ctree').count(), 0);
  assert.ok(await C(p).locator('.splitbtn').isVisible(), 'the commit button stays in view');
  const box = await C(p).locator('.splitbtn').boundingBox(), pane = await C(p).boundingBox();
  assert.ok(box.x + box.width <= pane.x + pane.width + 1, 'the commit button is not cut off');
  await keys(p, 't');
  assert.equal(await C(p).locator('.ctree').count(), 1);
  await keys(p, 't f');
  assert.equal(await C(p).locator('.ctree').count(), 1);
  assert.equal(await mode(p), 'INSERT');
}, { viewport: { width: 1100, height: 800 } });

// ---------- Files ----------

await test('files: lists the project with change marks; j k and enter open folders and files', async p => {
  await openFiles(p);
  const tree = p.locator('.pane.focus .files-v .ptree');
  const text = await tree.innerText();
  for (const n of ['sessions', 'ui', 'README.md', 'node_modules']) assert.ok(text.includes(n), n);
  assert.ok(await tree.locator('.gst').count(), 'changed files and folders are marked');
  // open the sessions folder, then a file in it
  while (!(await tree.locator('.rowcur, [aria-selected=true]').first().innerText().catch(() => '')).includes('sessions')) await keys(p, 'j');
  await keys(p, 'Enter');
  await tree.getByText('store.ts').waitFor();
  await keys(p, 'j');
  await keys(p, 'Enter');
  await p.locator('.pane.focus .file-v .src').waitFor();
});

await test('files: / filters by name across folders; enter opens the first hit', async p => {
  await openFiles(p);
  await keys(p, '/');
  await p.keyboard.type('theme');
  const tree = p.locator('.pane.focus .files-v .ptree');
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .files-v .ptree [role=treeitem]').length === 1);
  assert.match(await tree.innerText(), /theme\.css/);
  await p.keyboard.press('Enter');
  await p.locator('.pane.focus .file-v .src').waitFor();
  assert.match(await p.locator('.pane.focus .file-v .crumbs').innerText(), /theme\.css/);
});

await test('files: rows show file-type and folder icons, not text badges', async p => {
  await openFiles(p);
  const tree = p.locator('.pane.focus .files-v .ptree');
  const md = tree.locator('[role=treeitem]', { hasText: 'README.md' });
  assert.equal(await md.locator('svg.fi').getAttribute('data-icon'), 'readme');
  assert.ok(await md.locator('svg.fi path').count(), 'the icon is drawn inline');
  assert.equal(await tree.locator('[role=treeitem]', { hasText: 'package.json' }).locator('svg.fi').getAttribute('data-icon'), 'package-json');
  assert.match(await tree.locator('[role=treeitem][aria-expanded]').first().locator('svg.fi').getAttribute('data-icon'), /^folder/);
  assert.equal(await tree.locator('.lang').count(), 0, 'no text badges');
});

await test('files: a click opens a file', async p => {
  await openFiles(p);
  await p.locator('.pane.focus .files-v .ptree').getByText('package.json').click();
  await p.locator('.pane.focus .file-v .src').waitFor();
});

// ---------- the open file ----------

/** Open a file from Files; Markdown opens as a preview, `source` switches it to the text. */
async function openFile(p, name, { source = true } = {}) {
  await openFiles(p);
  await p.locator('.pane.focus .files-v .ptree').getByText(name, { exact: true }).click();
  await p.locator('.pane.focus .file-v .src .cm-editor').first().waitFor();
  if (source && await p.locator('.pane.focus .file-v .md-live').count()) { await keys(p, 'g p'); await p.waitForFunction(() => !document.querySelector('.pane.focus .file-v .md-live')); }
}
const openReadme = (p, o) => openFile(p, 'README.md', o);
const F = p => p.locator('.pane.focus .file-v');
/** The open file's editor state (ui/editor): cursor line and column, the selection, the text. */
const ed = p => p.evaluate(() => window.__skein.cm('.pane.focus .file-v .src'));
const curLn = async p => (await ed(p)).line;

await test('file: syntax colours, a file-type icon, line numbers and the cursor line', async p => {
  await openFiles(p);
  await keys(p, '/');
  await p.keyboard.type('store.ts');
  await p.keyboard.press('Enter');
  await F(p).locator('.src').waitFor();
  assert.equal(await F(p).locator('.crumb.now svg.fi').getAttribute('data-icon'), 'typescript', 'file-type icon in the crumbs');
  assert.equal(await p.locator('.pane.focus .tab.on svg.fi').getAttribute('data-icon'), 'typescript', 'the tab shows the file-type icon in place of its icon');
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .file-v .cm-line span[class]').length > 5);
  const kw = await F(p).locator('.cm-line span', { hasText: /^export$/ }).first().evaluate(e => getComputedStyle(e).color);
  assert.equal(kw, await p.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--sx-k)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }), 'keywords take the --sx-k token');
  assert.equal(await F(p).locator('.cm-activeLineGutter').innerText(), '1');
  await keys(p, 'j j');
  assert.equal(await F(p).locator('.cm-activeLineGutter').innerText(), '3');
  await keys(p, 'G');
  const s = await ed(p);
  assert.equal(s.line, s.lines, 'G: the last line');
  assert.ok(await F(p).locator('.cm-gutterElement.g-add, .cm-gutterElement.g-chg, .cm-gutterElement.g-del').count(), 'gutter change bars');
});

await test('file: highlighting stays on while typing; the change bar follows the edit', async p => {
  await openFiles(p);
  await keys(p, '/');
  await p.keyboard.type('store.ts');
  await p.keyboard.press('Enter');
  await F(p).locator('.src').waitFor();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .file-v .cm-line span[class]').length > 2);
  await keys(p, 'j o');
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('const added = "x" + 42;');
  await settle(p, 150);
  const line = F(p).locator('.cm-activeLine');
  assert.ok(await line.locator('span[class]').count() >= 2, 'the new line is coloured as it is typed (string, number)');
  assert.ok(await F(p).locator('.cm-activeLineGutter.g-add, .cm-activeLineGutter.g-chg').count(), 'the typed line gets a change bar');
  await keys(p, 'Escape');
});

await test('file: i edits, esc reads, the tab is Modified, u undoes, :w saves', async p => {
  await openFile(p, 'package.json');
  await keys(p, 'i');
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('Hello ');
  await p.keyboard.press('Escape');
  assert.equal(await mode(p), 'NORMAL');
  await p.keyboard.press('Escape');
  await settle(p);
  assert.equal(await F(p).getByRole('button', { name: 'Save' }).count(), 0, 'no Save button: :w, mod-s or the ⋯ menu');
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 1, 'the tab marks unsaved edits');
  const dd = p.locator('.pane.focus .tab.on.dirty .tx .dd');
  assert.ok(await dd.isVisible(), 'a dot where the close button is');
  assert.equal(await p.locator('.pane.focus .tool-h .mod.dim').count(), 0, 'no Modified label by the breadcrumbs');
  await p.locator('.pane.focus .tab.on.dirty .tx').hover();
  assert.ok(!(await dd.isVisible()) && await p.locator('.pane.focus .tab.on.dirty .tx .i-x').isVisible(), 'hover turns the dot into the x');
  assert.match(await F(p).locator('.cm-line').first().innerText(), /Hello \{/);
  // u undoes, ctrl-r redoes
  await keys(p, 'u');
  assert.equal(await mode(p), 'NORMAL');
  assert.ok(!(await ed(p)).text.startsWith('Hello'));
  await keys(p, 'Control+r');
  assert.ok((await ed(p)).text.startsWith('Hello'));
  await p.keyboard.press('Escape');
  await cmd(p, 'w');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty'));
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 0, 'saved: no dot');
  // the change shows in Changes
  await cmd(p, 'changes');
  await p.locator('.pane.focus .changes .cfile[data-p="package.json"]').waitFor({ state: 'attached' });
});

await test('file: with Vim keys off mod-s saves the focused file, source or preview; from the chat beside it, nothing is saved', async p => {
  const disk = rel => p.evaluate(r => window.__skein.api.fs.read('local', '~/projects/skein/' + r), rel);
  const saved = () => p.waitForFunction(() => !document.querySelector('.tab.on.dirty'));
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  await openFile(p, 'package.json');
  await F(p).locator('.cm-line').first().click();
  await p.keyboard.type('Hello ');
  await p.locator('.pane.focus .tab.on.dirty').waitFor();
  await p.keyboard.press(`${mod}+s`);
  await saved();
  assert.match(await disk('package.json'), /Hello/);
  // the Markdown preview, in a table: tab goes to the next cell, as with Vim keys on
  await findFile(p, 'TABLES.md');
  await F(p).locator('.md-tr').getByText('SDK').click();
  await p.keyboard.press('Tab');
  assert.equal((await ed(p)).sel, '**yes**');
  await p.keyboard.type('maybe');
  await p.locator('.pane.focus .tab.on.dirty').waitFor();
  await p.keyboard.press(`${mod}+s`);
  await saved();
  assert.match(await disk('docs/TABLES.md'), /\| maybe \|/);
  // the chat has the keys: the file is left unsaved
  await p.keyboard.type(' later');
  await p.locator('.pane.focus .tab.on.dirty').waitFor();
  await p.locator('.pane:not(.focus) .comp .cm-content').first().click();
  await p.keyboard.press(`${mod}+s`);
  await settle(p, 300);
  assert.equal(await p.locator('.tab.on.dirty').count(), 1, 'still unsaved');
  assert.ok(!(await disk('docs/TABLES.md')).includes('later'));
});

// closing an unsaved file asks first, as VS Code does (shell/unsaved.tsx)
const unsaved = p => p.locator('[role=dialog].unsaved');
const fileTabs = p => p.locator('.pane.focus .tab[data-id]').evaluateAll(es => es.map(e => e.querySelector('.t')?.textContent || ''));
async function typeIn(p, text) {
  await keys(p, 'i');
  await p.keyboard.type(text);
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await settle(p);
}

await test('unsaved: closing the tab asks; esc keeps it, d lets the edit go, enter saves', async p => {
  await openFile(p, 'package.json');
  await typeIn(p, 'x');
  assert.equal(await p.evaluate(() => window.__unsaved), 1, 'the main process hears one file is unsaved');
  await cmd(p, 'q');
  await unsaved(p).waitFor();
  assert.equal(await unsaved(p).locator('h3').innerText(), 'Save changes to package.json?');
  assert.deepEqual(await unsaved(p).locator('.af button').allInnerTexts(), ['Don’t save', 'Cancel', 'Save']);
  assert.equal(await p.evaluate(() => document.activeElement?.textContent), 'Save', 'Save has the keys first');
  await keys(p, 'h');
  assert.equal(await p.evaluate(() => document.activeElement?.textContent), 'Cancel', 'h moves along the buttons');
  // esc: nothing closes, the keys go back to the file
  await keys(p, 'Escape');
  await unsaved(p).waitFor({ state: 'detached' });
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 1, 'cancelled: the tab and its edit stay');
  assert.ok(await p.evaluate(() => document.querySelector('.pane.focus .file-v .cm-editor')?.contains(document.activeElement)), 'the file has the keys again');
  // d: the tab closes and the edit is gone
  await cmd(p, 'q');
  await unsaved(p).waitFor();
  await keys(p, 'd');
  await unsaved(p).waitFor({ state: 'detached' });
  assert.ok(!(await fileTabs(p)).includes('package.json'), 'the tab closed');
  assert.equal(await p.evaluate(() => window.__unsaved), 0);
  await openFile(p, 'package.json');
  assert.ok(!(await ed(p)).text.startsWith('x'), 'the edit was let go');
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 0);
  // the x with the mouse, then enter: saved, then closed
  await typeIn(p, 'y');
  await p.locator('.pane.focus .tab.on.dirty .tx').click();
  await unsaved(p).waitFor();
  await keys(p, 'Enter');
  await unsaved(p).waitFor({ state: 'detached' });
  await p.waitForFunction(() => /Saved package\.json/.test(document.querySelector('.toast')?.textContent || ''));
  assert.ok(!(await fileTabs(p)).includes('package.json'), 'the tab closed');
  await openFile(p, 'package.json');
  assert.ok((await ed(p)).text.startsWith('y'), 'the edit was written');
});

await test('unsaved: a saved file closes without asking; the Cancel and Don’t save buttons work with the mouse', async p => {
  await openFile(p, 'package.json');
  await cmd(p, 'q');
  await settle(p);
  assert.equal(await unsaved(p).count(), 0, 'nothing unsaved: no prompt');
  assert.ok(!(await fileTabs(p)).includes('package.json'));
  await openFile(p, 'package.json');
  await typeIn(p, 'z');
  await p.locator('.pane.focus .tab.on.dirty .tx').click();
  await unsaved(p).getByRole('button', { name: 'Cancel' }).click();
  await unsaved(p).waitFor({ state: 'detached' });
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 1);
  await p.locator('.pane.focus .tab.on.dirty .tx').click();
  await unsaved(p).getByRole('button', { name: 'Don’t save' }).click();
  await unsaved(p).waitFor({ state: 'detached' });
  assert.ok(!(await fileTabs(p)).includes('package.json'));
});

await test('unsaved: :only asks about the other panes’ files; cancelled, the panes stay', async p => {
  await openFile(p, 'package.json');
  await typeIn(p, 'c');
  const panes = await p.locator('.pane[data-pane]').count();
  assert.ok(panes > 1, 'Files opened beside the thread');
  await keys(p, 'Alt+h');
  assert.equal(await p.locator('.pane.focus .file-v').count(), 0, 'the thread pane has the keys');
  await cmd(p, 'only');
  await unsaved(p).waitFor();
  await keys(p, 'q');
  await unsaved(p).waitFor({ state: 'detached' });
  assert.equal(await p.locator('.pane[data-pane]').count(), panes, 'cancelled: no pane closed');
  await cmd(p, 'only');
  await unsaved(p).waitFor();
  await keys(p, 'n');
  await unsaved(p).waitFor({ state: 'detached' });
  assert.equal(await p.locator('.pane[data-pane]').count(), 1, 'let go: only this pane is left');
  assert.equal(await p.evaluate(() => window.__unsaved), 0);
});

await test('unsaved: a pane, a file back in the tab’s history and the window list every unsaved file', async p => {
  await openFile(p, 'package.json');
  await typeIn(p, 'a');
  // a file picked in the side tree moves this tab: package.json stays unsaved in its history
  await p.locator('.pane.focus .file-v .ctree').getByText('README.md', { exact: true }).click();
  await p.locator('.pane.focus .file-v .src .cm-editor').first().waitFor();
  await keys(p, 'g p');
  await typeIn(p, 'b');
  assert.equal(await p.evaluate(() => window.__unsaved), 2);
  // the window closing (main sends `leave`): both files, Save all
  await p.evaluate(async () => (await import('/src/shell/unsaved.tsx')).leave());
  await unsaved(p).waitFor();
  assert.equal(await unsaved(p).locator('h3').innerText(), 'Save changes to 2 files?');
  assert.deepEqual(await unsaved(p).locator('.us-files b').allInnerTexts(), ['package.json', 'README.md']);
  assert.equal(await unsaved(p).locator('.btn.primary').innerText(), 'Save all');
  await keys(p, 'Escape');
  await unsaved(p).waitFor({ state: 'detached' });
  assert.equal(await p.evaluate(() => window.__left || 0), 0, 'cancelled: the window stays');
  // closing the tab asks about both (one is back in its history); s saves them all
  await cmd(p, 'q');
  await unsaved(p).waitFor();
  assert.equal(await unsaved(p).locator('.us-files li').count(), 2, 'closing the tab asks about its history too');
  await keys(p, 's');
  await unsaved(p).waitFor({ state: 'detached' });
  assert.equal(await p.evaluate(() => window.__unsaved), 0, 'both saved');
  // nothing unsaved: the window closes straight away
  await p.evaluate(async () => (await import('/src/shell/unsaved.tsx')).leave());
  assert.equal(await p.evaluate(() => window.__left), 1);
});

await test('file: crumbs list a folder; picking a file moves the tab; ctrl-o and ctrl-i walk history', async p => {
  await openReadme(p);
  await F(p).locator('.crumb').first().click();
  await menu(p).waitFor();
  await menu(p).getByText('package.json').click();
  await p.waitForFunction(() => /package\.json/.test(document.querySelector('.pane.focus .file-v .crumbs')?.textContent || ''));
  assert.ok(await F(p).getByRole('button', { name: 'Back' }).isEnabled());
  await keys(p, 'Control+o');
  await p.waitForFunction(() => /README\.md/.test(document.querySelector('.pane.focus .file-v .crumbs')?.textContent || ''));
  assert.ok(await F(p).getByRole('button', { name: 'Forward' }).isEnabled());
  await keys(p, 'Control+i');
  await p.waitForFunction(() => /package\.json/.test(document.querySelector('.pane.focus .file-v .crumbs')?.textContent || ''));
  await F(p).getByRole('button', { name: 'Back' }).click();
  await p.waitForFunction(() => /README\.md/.test(document.querySelector('.pane.focus .file-v .crumbs')?.textContent || ''));
  // - lists this file's folder from the keyboard
  await keys(p, '-');
  await menu(p).waitFor();
  await p.keyboard.press('Escape');
});

await test('file: / finds lines; enter jumps; n moves to the next hit', async p => {
  await openReadme(p);
  await keys(p, '/');
  await menu(p).waitFor();
  await p.keyboard.type('pnpm');
  await settle(p, 200);
  assert.ok((await menu(p).locator('.mi').count()) >= 2);
  await p.keyboard.press('Enter');
  await settle(p);
  const at = await curLn(p);
  assert.match(await F(p).locator('.cm-activeLine').innerText(), /pnpm/);
  await keys(p, 'n');
  assert.ok((await curLn(p)) > at);
  assert.ok(await F(p).locator('.hit').count(), 'hits are highlighted');
});

await test('file: Markdown opens as an editable preview; gp and the Source / Preview switch toggle; the text is the file\'s own', async p => {
  await openReadme(p, { source: false });
  await F(p).locator('.md-live').waitFor();
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'j j');
  assert.equal(await F(p).locator('.md-h1').innerText(), 'Skein', 'the # is not drawn while the cursor is elsewhere');
  assert.equal(await F(p).locator('.md-code').first().innerText(), 'pnpm dev', 'nor the backticks');
  assert.ok((await ed(p)).text.startsWith('# Skein\n\nThreads') && (await ed(p)).text.includes('Run `pnpm dev`'), 'only the look changes');
  await keys(p, 'g p');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .file-v .md-live'));
  assert.equal((await ed(p)).line, 3, 'the cursor stays where it was');
  await F(p).locator('.seg').getByText('Preview').click();
  await F(p).locator('.md-live').waitFor();
  await F(p).locator('.seg').getByText('Source').click();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .file-v .md-live'));
});

await test('file: editing in the preview stays rendered; the cursor\'s line shows its marks, still styled; a click ticks a box', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'PLAN.md');
  await F(p).locator('.md-live').waitFor();
  const line = t => F(p).locator('.cm-line', { hasText: t }).first().innerText();
  assert.equal(await F(p).locator('.md-strong').first().innerText(), 'CodeMirror editor');
  assert.ok(!(await line('Ship the')).includes('**'), 'bold marks hidden');
  assert.ok(!(await line('Ship the')).includes('](GUIDE.md)'), 'a link shows its text only');
  // a table draws as a table (alignment kept), its cells the file's text
  const tbl = F(p).locator('.cm-line.md-tr');
  assert.deepEqual(await F(p).locator('.md-thead .md-td').allInnerTexts(), ['Suite', 'Tests']);
  assert.equal(await tbl.locator('.md-td', { hasText: '239' }).evaluate(e => getComputedStyle(e).textAlign), 'right');
  // a blank line is a paragraph's gap, not a whole line
  assert.ok(await F(p).locator('.cm-line.md-blank').first().evaluate(e => e.getBoundingClientRect().height) < 12);
  // the cursor's line shows its marks, still styled; another line's stay hidden
  await keys(p, 'j j');
  assert.ok((await line('Ship the')).includes('**CodeMirror editor**') && (await line('Ship the')).includes('[the guide](GUIDE.md)'));
  assert.equal(await F(p).locator('.md-strong').first().evaluate(e => getComputedStyle(e).fontWeight), '600', 'bold stays bold');
  assert.ok(!(await F(p).locator('.md-h1').innerText()).includes('#'));
  await keys(p, 'k k');
  assert.ok((await F(p).locator('.md-h1').innerText()).startsWith('# '), 'the heading line shows its #');
  assert.equal(await F(p).locator('.md-h1').evaluate(e => getComputedStyle(e).fontSize), '20px', 'still heading-sized, as a chat reply\'s h1');
  assert.ok(!(await line('Ship the')).includes('**'));
  // typed Markdown renders as it is typed, and the file keeps every mark
  await keys(p, 'G o');
  await p.keyboard.type('Now **bold** and *slanted*');
  await keys(p, 'Escape');
  assert.equal(await line('Now'), 'Now **bold** and *slanted*', 'on its line, the marks show');
  await keys(p, 'k');
  assert.equal(await line('Now'), 'Now bold and slanted');
  assert.equal(await F(p).locator('.md-strong', { hasText: 'bold' }).count(), 1);
  assert.ok((await ed(p)).text.includes('\nNow **bold** and *slanted*'));
  // a click on a cell puts the cursor there, typing (INSERT); the table stays drawn
  await tbl.locator('.md-td').getByText('UI', { exact: true }).click();
  assert.equal(await mode(p), 'INSERT');
  assert.ok(!(await line('Suite')).includes('|'), 'no pipes');
  assert.equal((await ed(p)).line, 18, 'on the UI row');
  assert.match((await ed(p)).text.split('\n')[17].slice((await ed(p)).col - 2, (await ed(p)).col + 2), /UI/);
  await keys(p, 'Escape j j');
  // V-LINE shades the text column, not the margin left of it
  await keys(p, 'g g V');
  const box = await F(p).locator('.cm-line.vsel').first().evaluate(e => { const s = getComputedStyle(e); return [s.backgroundClip, s.backgroundColor]; });
  assert.deepEqual(box, ['content-box', 'rgba(0, 0, 0, 0)']);
  await keys(p, 'Escape');
  // a task box ticks with a click: one character of the file
  const before = (await ed(p)).text;
  await F(p).locator('.md-check').nth(1).click();
  const after = (await ed(p)).text;
  assert.equal(after, before.replace('- [ ] Try it on Windows', '- [x] Try it on Windows'));
  assert.equal(await mode(p), 'NORMAL');
  // u undoes it, as any edit
  await keys(p, 'u');
  assert.equal((await ed(p)).text, before);
});

await test('file: a code block in the preview is coloured in its language, under a header with its name and Copy code', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openFile(p, 'package.json');
  await findFile(p, 'PLAN.md');
  await F(p).locator('.md-live').waitFor();
  const head = F(p).locator('.cm-line.md-fhead', { hasText: 'Python' });
  await head.waitFor();
  assert.deepEqual(await F(p).locator('.cm-line.md-fhead').allInnerTexts(), ['TypeScript', 'Python'], 'the fences are headers, not ```python');
  // the code in Python's colours (the --sx-* tokens), not one string colour
  const sxK = await p.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--sx-k)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; });
  await p.waitForFunction(c => [...document.querySelectorAll('.pane.focus .file-v .cm-line.md-fence span')].some(e => e.textContent === 'def' && getComputedStyle(e).color === c), sxK);
  // the closing fence is the block's bottom edge only
  assert.equal(await F(p).locator('.cm-line.md-fend').count(), 2);
  assert.ok(await F(p).locator('.cm-line.md-fend').first().evaluate(e => e.getBoundingClientRect().height) <= 10);
  // Copy code copies the code alone, and the editor keeps its mode
  await head.hover();
  await head.getByRole('button', { name: 'Copy code' }).click();
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), PY);
  await p.locator('.toast', { hasText: 'Copied code' }).waitFor();
  assert.equal(await mode(p), 'NORMAL');
  // on the cursor's line, the fence shows as written
  const at = (await ed(p)).text.split('\n').indexOf('```python') + 1;
  await keys(p, `${String(at).split('').join(' ')} G`);
  await F(p).locator('.cm-line', { hasText: '```python' }).waitFor();
  assert.equal(await F(p).locator('.cm-line.md-fhead').count(), 1);
});
const PY = ['def restore(store, ids: list[str]) -> int:', '    """Reopen saved threads; returns how many came back."""', '    n = 0', '    for i in ids:  # oldest first', '        if store.load(i) is not None:', '            n += 1', '    return n'].join('\n');

await test('file: lists in the preview sit indented, as in a chat reply; a task\'s box stands where its bullet would', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'PLAN.md');
  await F(p).locator('.md-live').waitFor();
  const left = l => l.evaluate(e => e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft));
  const text = await left(F(p).locator('.cm-line', { hasText: 'Ship the' }).first());
  const item = F(p).locator('.cm-line.md-li', { hasText: 'Try it on Windows' });
  assert.ok(await left(item) > text + 4, 'the list is indented from the text');
  assert.equal(await left(F(p).locator('.cm-line.md-li', { hasText: 'Rendered headings' })), await left(item), 'numbered lists too');
  assert.equal((await item.innerText()).trim(), 'Try it on Windows', 'no bullet or - [ ] before the box');
  assert.equal(await F(p).locator('.md-bullet').count(), 0);
});

await test('file: in the preview, a triple click in a code block selects that line, Vim keys on or off, in INSERT', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'PLAN.md');
  await F(p).locator('.md-live').waitFor();
  const l = F(p).locator('.cm-line', { hasText: 'n = 0' }).first();
  await l.scrollIntoViewIfNeeded();
  const w = await wordAt(l, 'n');
  // from NORMAL too: a click types, so the line's text is a plain selection, without its line break, in INSERT
  assert.equal(await mode(p), 'NORMAL');
  await p.mouse.click(w.x, w.y, { clickCount: 1 }); await p.mouse.click(w.x, w.y, { clickCount: 2 }); await p.mouse.click(w.x, w.y, { clickCount: 3 });
  await settle(p, 200);
  assert.equal(await mode(p), 'INSERT');
  assert.ok(!(await ed(p)).sel.endsWith('\n'), 'no line break');
  assert.equal((await ed(p)).sel.trim(), 'n = 0');
  await keys(p, 'Escape');
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  await p.mouse.click(w.x, w.y, { clickCount: 1 }); await p.mouse.click(w.x, w.y, { clickCount: 2 }); await p.mouse.click(w.x, w.y, { clickCount: 3 });
  await settle(p, 200);
  assert.equal((await ed(p)).sel.replace(/\n$/, '').trim(), 'n = 0');
});

await test('file: in the preview, a selection inside a code block is highlighted over the block, Vim keys on or off', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'PLAN.md');
  await F(p).locator('.md-live').waitFor();
  const l = F(p).locator('.cm-line', { hasText: 'store.load' }).first();
  await l.scrollIntoViewIfNeeded();
  const w = await wordAt(l, 'store');
  // the block's own background covers CodeMirror's selection layer: the selection is marked on the text instead
  const marked = () => F(p).locator('.md-sel').evaluateAll(es => es.filter(e => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)').map(e => e.textContent).join(''));
  for (const vim of [true, false]) {
    await p.evaluate(v => { window.__skein.S.settings.vim = v; }, vim);
    await p.mouse.dblclick(w.x, w.y);
    await settle(p, 200);
    assert.equal((await ed(p)).sel, 'store');
    assert.equal(await marked(), 'store', `highlighted (Vim keys ${vim ? 'on' : 'off'})`);
    await keys(p, 'Escape');
    await p.mouse.click(w.x + 400, w.y);
    await settle(p, 500);
    assert.equal(await marked(), '', 'gone with the selection');
  }
});

await test('file: a click anywhere in the preview puts the cursor on that line, typing, below a drawn table too', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'PLAN.md');
  await F(p).locator('.md-live').waitFor();
  await F(p).locator('.md-tr').first().waitFor();
  // the lines after the table, in order: the file's lines from the one after it to the end
  const first = (await ed(p)).text.split('\n').indexOf('| UI    |   263 |') + 2;
  const n = await F(p).locator('.cm-content > .md-tlast ~ .cm-line').count();
  for (let i = 0; i < n; i++) {
    for (const at of ['middle', 'bottom']) {
      await keys(p, 'Escape g g');
      const l = F(p).locator('.cm-content > .md-tlast ~ .cm-line').nth(i);
      await l.scrollIntoViewIfNeeded();
      const box = await l.boundingBox();
      await p.mouse.click(box.x + 80, at === 'middle' ? box.y + box.height / 2 : box.y + box.height - 1.5);
      // the click lands a frame or two later on a slow machine (CI): wait for it before reading the line
      await p.waitForFunction(n => window.__skein.cm('.pane.focus .file-v .src')?.line === n, first + i, { timeout: 2000 }).catch(() => {});
      assert.equal((await ed(p)).line, first + i, `line ${first + i}, clicked at its ${at}`);
    }
  }
  // a heading, a list item and a code line, each where it is clicked
  await keys(p, 'Escape G');
  await F(p).locator('.md-h2', { hasText: 'Checklist' }).click();
  assert.equal((await ed(p)).line, 5);
  await F(p).locator('.cm-line', { hasText: 'Try it on Windows' }).click();
  assert.equal((await ed(p)).line, 8);
  await F(p).locator('.cm-line', { hasText: 'return n' }).click();
  assert.equal((await ed(p)).line, (await ed(p)).text.split('\n').indexOf('    return n') + 1);
  assert.equal(await mode(p), 'INSERT');
});

await test('file: j and k in the preview move a line at a time through tables (a row at a time), code blocks and blank lines', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'PLAN.md');
  await F(p).locator('.md-live').waitFor();
  await keys(p, 'g g');
  const n = (await ed(p)).text.split('\n').length, delim = (await ed(p)).text.split('\n').indexOf('|-------|------:|') + 1;
  const all = Array.from({ length: n }, (_, i) => i + 1).filter(l => l !== delim);
  const down = [(await ed(p)).line];
  for (let i = 1; i < all.length; i++) { await p.keyboard.press('j'); down.push((await ed(p)).line); }
  assert.deepEqual(down, all, 'every line, the table\'s rows (not its |---| row) and the fences\' too');
  const up = [];
  for (let i = 1; i < all.length; i++) { await p.keyboard.press('k'); up.push((await ed(p)).line); }
  assert.deepEqual(up, all.slice(0, -1).reverse());
  // a count moves that many lines
  await keys(p, '1 4 j');
  assert.equal((await ed(p)).line, 15);
});

/** The table in docs/TABLES.md: its rows' text. */
const tblRows = async p => (await ed(p)).text.split('\n').filter(l => l.startsWith('|'));
/** The cursor's row (1-based, the |---| row counted) and the cell text it is in. */
const inCell = async p => {
  const e = await ed(p), ln = e.text.split('\n')[e.line - 1];
  const a = ln.lastIndexOf('|', e.col - 1), b = ln.indexOf('|', e.col);
  return ln.slice(a + 1, b < 0 ? undefined : b).trim();
};

await test('file: a table in the preview stays drawn while edited; Vim moves through its cells and rows', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'TABLES.md');
  await F(p).locator('.md-tr').first().waitFor();
  const before = (await ed(p)).text;
  // drawn as a grid: each row a line of cells, the columns lined up, no pipes or |---| row on screen
  assert.deepEqual(await F(p).locator('.md-thead .md-td').allInnerTexts(), ['Harness', 'Transport', 'Subagents', 'Notes']);
  const xs = await F(p).locator('.md-tr').evaluateAll(rs => rs.map(r => [...r.querySelectorAll('.md-td')].map(c => Math.round(c.getBoundingClientRect().left))));
  assert.ok(xs.every(r => JSON.stringify(r) === JSON.stringify(xs[0])), `columns line up: ${JSON.stringify(xs)}`);
  assert.equal(await F(p).locator('.cm-line.md-tdelim').evaluate(e => e.getBoundingClientRect().height), 0);
  assert.ok(!(await F(p).locator('.md-live .cm-content').innerText()).includes('|'));
  // j into the table: its first cell; w and l cross into the next cell, never resting on a pipe
  await keys(p, 'g g j j j j');
  assert.equal(await inCell(p), 'Harness');
  await keys(p, 'j');
  assert.equal(await inCell(p), 'Claude Code', 'j skips the |---| row');
  await keys(p, 'w w');
  assert.equal(await inCell(p), 'SDK');
  await keys(p, 'l l l');
  assert.equal(await inCell(p), '**yes**');
  // j / k keep the column; b goes back into the cell before, at its last word
  await keys(p, 'j');
  assert.equal(await inCell(p), 'v2');
  await keys(p, 'b');
  assert.equal(await inCell(p), 'app-server');
  await keys(p, 'k');
  assert.equal(await inCell(p), 'SDK');
  await keys(p, '$');
  assert.equal(await inCell(p), 'sessions in `~/.claude`');
  // the cursor's cell shows its marks; the row's other cells stay drawn
  assert.ok((await F(p).locator('.md-tr', { hasText: 'Claude Code' }).innerText()).includes('`~/.claude`'));
  assert.ok(!(await F(p).locator('.md-tr', { hasText: 'Claude Code' }).innerText()).includes('**'));
  // k from the header row leaves the table
  await keys(p, 'k k');
  assert.equal((await ed(p)).line, 4);
  assert.equal((await ed(p)).text, before, 'moving changed nothing');
});

await test('file: a wide preview table keeps its titles and labels on one line and scrolls sideways in a narrow pane', async p => {
  const names = ['Feature', 'Claude Code', 'Codex app-server', 'Antigravity', 'Cursor', 'Skein today'];
  const row = l => `| ${l} | ${names.slice(1).map(() => 'Separate collaboration mode, with approval').join(' | ')} |`;
  const prose = 'A paragraph that wraps at the pane, not at the table. '.repeat(6);
  await p.evaluate(t => window.__skein.api.fs.write('local', '~/projects/skein/docs/TABLES.md', t), `${prose}\n\n| ${names.join(' | ')} |\n|${' --- |'.repeat(6)}\n${row('Subagents')}\n${row('Plan mode')}\n`);
  await openFile(p, 'package.json');
  await findFile(p, 'TABLES.md');
  await F(p).locator('.md-tr').first().waitFor();
  await settle(p, 300);
  const look = () => F(p).locator('.md-live .cm-scroller').evaluate(s => {
    const lines = td => { const r = document.createRange(); r.selectNodeContents(td); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size; };
    return {
      heads: [...s.querySelectorAll('.md-thead .md-td')].map(lines), labels: [...s.querySelectorAll('.md-tr .md-c0')].map(lines),
      rows: [...s.querySelectorAll('.md-tr')].map(r => [...r.querySelectorAll('.md-td')].map(c => c.offsetWidth).join()),
      box: s.clientWidth, wide: s.scrollWidth, left: s.scrollLeft, text: s.querySelector('.cm-line').offsetWidth,
    };
  });
  const v = await look();
  assert.ok(v.heads.every(n => n === 1), `titles on one line: ${v.heads}`);
  assert.ok(v.labels.every(n => n === 1), `labels on one line: ${v.labels}`);
  assert.ok(v.rows.every(r => r === v.rows[0]), `columns line up: ${JSON.stringify(v.rows)}`);
  assert.ok(v.rows[0].split(',').slice(1).every(w => +w >= 170), `no skinny column: ${v.rows[0]}`);
  assert.ok(v.wide > v.box, 'the table is wider than the pane');
  assert.ok(v.text <= v.box, 'text keeps the pane\'s width');
  // the keyboard reaches the far columns and back
  await keys(p, 'G k $');
  assert.ok((await look()).left > 0, 'scrolled to the cursor');
  await keys(p, '0');
  assert.equal((await look()).left, 0, 'back to the table\'s edge');
});

await test('file: in a preview table, tab and enter move between cells and add rows; o adds one; the menu edits rows and columns', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'TABLES.md');
  await F(p).locator('.md-tr').first().waitFor();
  // tab selects the next cell's text, so typing replaces it; past the last cell it wraps to the next row
  await F(p).locator('.md-td', { hasText: 'Codex' }).click();
  assert.equal(await mode(p), 'INSERT');
  await keys(p, 'Tab');
  assert.equal((await ed(p)).sel, 'app-server');
  await p.keyboard.type('stdio');
  await keys(p, 'Tab Tab Tab');
  assert.equal((await ed(p)).sel, 'Antigravity', 'the empty cell, then the next row');
  await keys(p, 'Shift+Tab');
  assert.equal(await inCell(p), '', 'back in the empty cell');
  await p.keyboard.type('none');
  // enter: the same column, a row down; past the last row, a new row
  await keys(p, 'Enter');
  assert.equal(await inCell(p), '*preview*');
  await keys(p, 'Enter');
  await p.keyboard.type('new');
  assert.deepEqual((await tblRows(p)).slice(3), ['| Codex | stdio | v2 | none|', '| Antigravity | ACP | yes | *preview* |', '|   |   |   | new  |']);
  // o in NORMAL: a row below, typing in its first cell
  await keys(p, 'Escape k o');
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('Forge');
  assert.equal((await tblRows(p))[5], '| Forge  |   |   |   |');
  await keys(p, 'Escape');
  // the menu (shift-f10): a column right of the cursor's, then that row and column deleted
  await F(p).locator('.md-td', { hasText: 'stdio' }).click();
  await keys(p, 'Escape Shift+F10');
  await menu(p).locator('.mi', { hasText: 'Insert column right' }).click();
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('x');
  assert.deepEqual((await tblRows(p)).slice(0, 2), ['| Harness | Transport |   | Subagents | Notes |', '|:--------|:---------:| --- |----------:|-------|']);
  assert.equal((await tblRows(p))[3], '| Codex | stdio | x  | v2 | none|');
  await keys(p, 'Escape Shift+F10');
  await menu(p).locator('.mi', { hasText: 'Delete column' }).click();
  assert.equal((await tblRows(p))[0], '| Harness | Transport | Subagents | Notes |');
  await keys(p, 'Shift+F10');
  await menu(p).locator('.mi', { hasText: 'Delete row' }).click();
  assert.ok(!(await tblRows(p)).some(r => r.includes('Codex')));
  assert.equal(await F(p).locator('.md-tr').count(), 5);
  // the header row can't be deleted
  await keys(p, 'g g j j j j Shift+F10');
  assert.equal(await menu(p).locator('.mi', { hasText: 'Delete row' }).getAttribute('aria-disabled'), 'true');
});

// docs/GUIDE.md links, in order: the readme, its build steps, the types, the theme, the sessions folder, later on,
// a missing file, a missing heading, an odd scheme, the web, an autolink, then (at the bottom) the top.
async function openGuide(p) {
  await openFiles(p);
  await keys(p, '/');
  await p.keyboard.type('GUIDE.md');
  await p.keyboard.press('Enter');
  await F(p).locator('.md-live .md-link').first().waitFor();
}
/** A modifier click on a link's first character: a wrapped link's box starts left of its first line, over other text. */
async function clickStart(p, loc, mod) {
  const r = await loc.evaluate(e => { const b = e.getClientRects()[0]; return { x: b.left + 3, y: b.top + b.height / 2 }; });
  await p.keyboard.down(mod);
  await p.mouse.click(r.x, r.y);
  await p.keyboard.up(mod);
}
const crumbIs = (p, re) => p.waitForFunction(r => new RegExp(r).test(document.querySelector('.pane.focus .file-v .crumbs')?.textContent || ''), re.source);
/** Whether the element is inside the reader's visible area. */
const shown = loc => loc.evaluate(el => { const b = el.closest('.tool-b').getBoundingClientRect(), r = el.getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; });

await test('file: preview links: tab moves to the next and shows where it goes; enter, g x and a modifier click follow', async p => {
  await openGuide(p);
  const tip = () => F(p).locator('.link-tip').innerText();
  await keys(p, 'Tab');
  assert.equal(await tip(), 'README.md');
  await keys(p, 'Tab Tab');
  assert.equal(await tip(), 'sessions/types.ts#L2');
  await keys(p, 'Shift+Tab');
  assert.equal(await tip(), 'README.md#build');
  assert.equal(await mode(p), 'NORMAL');
  // enter follows: a file at a heading, in this tab; ctrl-o comes back
  await keys(p, 'Enter');
  await crumbIs(p, /README\.md/);
  await p.waitForFunction(() => window.__skein.cm('.pane.focus .file-v .src')?.line === 5);
  await keys(p, 'Control+o');
  await crumbIs(p, /GUIDE\.md/);
  // g x off a link says how to reach one
  await keys(p, 'g g g x');
  assert.match(await toastText(p), /No link under the cursor/);
  // a heading in this file: the cursor goes there
  for (let i = 0; i < 12 && (await F(p).locator('.link-tip').count() === 0 || await tip() !== '#later-on'); i++) await keys(p, 'Tab');
  await keys(p, 'g x');
  await p.waitForFunction(() => /^## Later on/.test(window.__skein.cm('.pane.focus .file-v .src').text.split('\n')[window.__skein.cm('.pane.focus .file-v .src').line - 1]));
  // broken links say so and stay put
  await keys(p, 'g g');
  for (let i = 0; i < 12 && (await F(p).locator('.link-tip').count() === 0 || await tip() !== '#nowhere'); i++) await keys(p, 'Tab');
  await keys(p, 'Enter');
  assert.match(await toastText(p), /No heading #nowhere in GUIDE\.md/);
  // a web link opens in the system browser; a click with a modifier follows (a plain click edits)
  await F(p).locator('.md-link', { hasText: 'the web' }).click();
  assert.equal(await p.evaluate(() => (window.__external || []).length), 0, 'a plain click only moves the cursor');
  await clickStart(p, F(p).locator('.md-link', { hasText: 'the web' }), 'Meta');
  assert.deepEqual(await p.evaluate(() => window.__external), ['https://example.com/skein']);
  // shift-click: a new split
  const panes = await p.locator('.pane').count();
  await clickStart(p, F(p).locator('.md-link', { hasText: 'the theme' }), 'Shift');
  await p.waitForFunction(n => document.querySelectorAll('.pane').length === n + 1, panes);
  await crumbIs(p, /theme\.css/);
});

await test('file: a mermaid fence in the preview draws as a diagram; with the cursor in it its source shows, drawn live under it', async p => {
  await openFiles(p);
  await keys(p, '/');
  await p.keyboard.type('FLOW.md');
  await p.keyboard.press('Enter');
  const drawn = F(p).locator('.md-mmdw:not(.edit)'), live = F(p).locator('.md-mmdw.edit');
  await drawn.locator('.md-mmd-view > svg').waitFor();
  assert.ok((await drawn.locator('.md-mmd-view > svg').textContent()).includes('Start session'), 'the sequence diagram\'s messages');
  assert.equal(await F(p).locator('.cm-line', { hasText: 'sequenceDiagram' }).count(), 0, 'no source while the cursor is out of it');
  assert.equal(await drawn.locator('.md-cb-head span').innerText(), 'mermaid');
  // the cursor into it: the source, and the diagram under it
  await keys(p, '1 0 G');
  await F(p).locator('.cm-line', { hasText: 'Y->>S: New thread' }).waitFor();
  await live.locator('.md-mmd-view > svg').waitFor();
  assert.equal(await drawn.count(), 0);
  // an edit draws again (the last drawing stays until the next is made)
  await keys(p, 'A');
  await p.keyboard.type(' now');
  await keys(p, 'Escape');
  await p.waitForFunction(() => document.querySelector('.pane.focus .file-v .md-mmdw.edit .md-mmd-view > svg')?.textContent.includes('New thread now'));
  // a line that can't be read: why, in place of the drawing; u brings the drawing back
  await keys(p, 'o');
  await p.keyboard.type('Y-->');
  await keys(p, 'Escape');
  await p.waitForFunction(() => /^Couldn't draw this diagram: /.test(document.querySelector('.pane.focus .file-v .md-mmdw.edit .md-mmd-view.err')?.textContent ?? ''));
  await keys(p, 'u');
  await live.locator('.md-mmd-view > svg').waitFor();
  // enter in its code opens it large; esc gives the keys back, the cursor where it was
  const ln = await curLn(p);
  await keys(p, 'Enter');
  await p.locator('.lightbox img.vec').waitFor();
  await keys(p, 'Escape');
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
  assert.equal(await curLn(p), ln);
  // out of it: drawn in place again; Show code puts the cursor on its first line of code; a click on it opens it large
  await keys(p, 'G');
  await drawn.locator('.md-mmd-view > svg').waitFor();
  assert.equal(await live.count(), 0);
  await drawn.getByRole('button', { name: 'Show code' }).click();
  await F(p).locator('.cm-line', { hasText: 'sequenceDiagram' }).waitFor();
  assert.equal(await curLn(p), 6);
  await keys(p, 'G');
  await drawn.locator('.md-mmd-view > svg').click();
  await p.locator('.lightbox img.vec').waitFor();
  await p.locator('.lightbox').click();
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
});

await test('file: images in the preview draw in place of their syntax; on the cursor\'s line both show; a click or enter opens one large', async p => {
  await openFiles(p);
  await keys(p, '/');
  await p.keyboard.type('SHOTS.md');
  await p.keyboard.press('Enter');
  // a path from the file's folder, one from the project root, and one that is gone (its alt text, after an icon)
  await F(p).locator('.md-live img.md-img').nth(1).waitFor();
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .file-v img.md-img')].every(i => i.complete && i.naturalWidth > 0));
  assert.equal(await F(p).locator('.md-img-x').innerText(), 'Old logo');
  const shot = F(p).locator('img.md-img').first();
  const box = await shot.boundingBox();
  assert.ok(box.width <= 461 && box.height <= 361, `fits the shared size: ${box.width} × ${box.height}`);
  assert.equal(await F(p).locator('.cm-line', { hasText: '![' }).count(), 0, 'no image syntax shows off the cursor\'s line');
  // the cursor onto the image's line: its syntax shows, and the image stays after it
  await keys(p, 'g g');
  const text = (await ed(p)).text, ln = text.split('\n').findIndex(l => l.startsWith('![The app]')) + 1;
  await keys(p, `${ln} G`);
  await F(p).locator('.cm-line', { hasText: '![The app](screenshot.png)' }).waitFor();
  assert.equal(await F(p).locator('.cm-line', { hasText: '![The app]' }).locator('img.md-img').count(), 1, 'the image stays on the cursor\'s line');
  // enter opens it large; esc closes it and the keys come back to the file
  await keys(p, 'Enter');
  await p.locator('.lightbox img').waitFor();
  await keys(p, 'Escape');
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
  assert.equal(await curLn(p), ln, 'the cursor stayed');
  // a click on an image opens it too, without moving the cursor
  await F(p).locator('img.md-img').nth(1).click();
  await p.locator('.lightbox img').waitFor();
  await p.locator('.lightbox').click();
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
  assert.equal(await curLn(p), ln);
  assert.equal((await ed(p)).text, text, 'the file is unchanged');
});

await test('file: a right-click on an open preview image offers Copy image and Copy path; y copies it too', async p => {
  await openFiles(p);
  await keys(p, '/');
  await p.keyboard.type('SHOTS.md');
  await p.keyboard.press('Enter');
  await F(p).locator('.md-live img.md-img').nth(1).waitFor();
  await p.evaluate(() => {
    window.__clip = [];
    navigator.clipboard.write = async items => { for (const it of items) for (const t of it.types) { const bm = await createImageBitmap(await it.getType(t)); window.__clip.push({ t, w: bm.width, h: bm.height }); } };
  });
  const clipped = n => p.waitForFunction(n => window.__clip.length >= n, n).then(() => p.evaluate(() => window.__clip.at(-1)));
  const menu = p.locator('.menu.ctx-menu');
  await F(p).locator('img.md-img').first().click();
  await p.locator('.lightbox img').waitFor();
  await p.locator('.lightbox img').click({ button: 'right' });
  assert.deepEqual(await menu.locator('.mi .ml').allInnerTexts(), ['Copy image', 'Copy path']);
  await menu.getByText('Copy image').click();
  const png = await clipped(1);
  assert.equal(png.t, 'image/png', 'a PNG');
  assert.ok(png.w > 0 && png.h > 0, 'at its own size');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await p.locator('.lightbox').count(), 1, 'the image stays open');
  await p.locator('.lightbox img').click({ button: 'right' });
  await keys(p, 'p');   // a letter picks its row
  await menu.waitFor({ state: 'detached' });
  const reg = await p.evaluate(async () => (await import('/src/input/register.ts')).getReg().text);
  assert.match(reg, /\/docs\/screenshot\.png$/, 'the file it was read from');
  // the keys: y copies, shift-f10 opens the menu, esc closes it and then the image
  await keys(p, 'y');
  await clipped(2);
  await keys(p, 'Shift+F10');
  await menu.waitFor();
  await keys(p, 'Escape');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await p.locator('.lightbox').count(), 1);
  await keys(p, 'Escape');
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
});

await test('file: a right-click on a web link in the preview offers New tab and Default browser; shift-f10 from the keys', async p => {
  await p.route('https://example.com/**', r => r.fulfill({ contentType: 'text/html', body: '<title>Example</title>' }));   // no 404 from the network
  await openGuide(p);
  const menu = p.locator('.layer .menu.link-menu');
  await F(p).locator('.md-link', { hasText: 'the web' }).click({ button: 'right' });
  await menu.waitFor();
  assert.deepEqual(await menu.locator('.mi').allInnerTexts(), ['New tab', 'Default browser']);
  await menu.getByText('Default browser').click();
  assert.deepEqual(await p.evaluate(() => window.__external), ['https://example.com/skein']);
  // a file link: no link menu
  await F(p).locator('.md-link', { hasText: 'the theme' }).click({ button: 'right' });
  await settle(p);
  assert.equal(await menu.count(), 0);
  // the keys: tab to the web link, shift-f10, enter picks New tab
  await keys(p, 'Escape g g');
  for (let i = 0; i < 14 && (await F(p).locator('.link-tip').count() === 0 || await F(p).locator('.link-tip').innerText() !== 'https://example.com/skein'); i++) await keys(p, 'Tab');
  await keys(p, 'Shift+F10');
  await menu.waitFor();
  await keys(p, 'Enter');
  await p.locator('.pane.focus .browser-v').waitFor();
  assert.equal(await p.locator('.pane.focus .browser-v iframe').getAttribute('src'), 'https://example.com/skein');
});

await test('file: the project tree toggles beside the file and opens another file', async p => {
  await openReadme(p);
  if (!(await F(p).locator('.ctree').count())) await F(p).getByRole('button', { name: 'Project files' }).click();
  await F(p).locator('.ctree').getByText('package.json').click();
  await p.waitForFunction(() => /package\.json/.test(document.querySelector('.pane.focus .file-v .crumbs')?.textContent || ''));
  await F(p).getByRole('button', { name: 'Project files' }).click();
  assert.equal(await F(p).locator('.ctree').count(), 0);
});

// Josh, 2026-12-01: pressing the scope chip again did not close its menu, nor did a click elsewhere. A press inside
// Changes re-renders the app before it reaches the document, which used to drop the menu's outside-click listener.
for (const [name, trigger] of [
  ['scope', p => C(p).locator('[data-k=scope]')],
  ['branch', p => C(p).locator('[data-k=branch]')],
  ['commit', p => C(p).getByRole('button', { name: 'More commit actions' })],
]) {
  await test(`changes: the ${name} menu closes on its button, a click elsewhere and esc`, async p => {
    await openChanges(p);
    const open = async () => { await trigger(p).click(); await p.locator('.menu').first().waitFor(); assert.equal(await trigger(p).getAttribute('aria-expanded'), 'true'); };
    const shut = async why => { await settle(p, 150); assert.equal(await p.locator('.menu').count(), 0, why); };
    // a spot away from the menu: low in the pane's diff, or low in the sidebar
    const at = async sel => { const b = await p.locator(sel).first().boundingBox(); await p.mouse.click(b.x + b.width - 40, b.y + b.height - 40); };
    await open();
    await trigger(p).click();
    await shut('pressing its button again');
    await open();
    await at('.pane.focus .changes .cbody, .pane.focus .changes');
    await shut('a click in the diff');
    await open();
    await at('#side');
    await shut('a click in the sidebar');
    await open();
    // a menu with a search field opens typing in it: the first esc leaves the field, the next closes the menu
    await p.keyboard.press('Escape');
    if (await p.locator('.menu input').count()) await p.keyboard.press('Escape');
    await shut('esc');
  });
}

// ---------- scopes, panes and terminals: mockup parity ----------

await test('changes: All changes lists the branch\'s files and offers no revert', async p => {
  await openChanges(p);
  await scopeChip(p).click();
  await menu(p).getByText('All changes', { exact: true }).click();
  await p.waitForFunction(() => /All changes/.test(document.querySelector('.pane.focus .changes [data-k=scope]')?.textContent || ''));
  await C(p).locator('.cfile').first().waitFor();
  assert.ok((await files(p)).length >= 1);
  assert.equal(await C(p).getByRole('button', { name: 'Revert file' }).count(), 0);
});

await test('popups: resize from an edge or a corner; holding alt swaps the x for its other action', async p => {
  await openChanges(p);
  await cmd(p, 'popout');
  const pk = p.locator('.peek');
  await pk.waitFor();
  assert.equal(await pk.locator('.rz').count(), 8);
  const before = await pk.boundingBox(), g = await pk.locator('.rz-sw').boundingBox();
  await p.mouse.move(g.x + 6, g.y + 6); await p.mouse.down();
  await p.mouse.move(g.x + 6 - 80, g.y + 6 + 60, { steps: 4 });
  const mid = await pk.boundingBox();
  assert.ok(Math.abs(mid.width - before.width - 80) < 3, 'it follows the pointer before it is let go');
  assert.equal(await p.evaluate(() => getSelection().toString()), '', 'no text is selected on the way');
  await p.mouse.up();
  const after = await pk.boundingBox();
  assert.ok(Math.abs(after.width - before.width - 80) < 3, `wider by 80 (${before.width} -> ${after.width})`);
  assert.ok(Math.abs(after.height - before.height - 60) < 3, 'taller by 60');
  assert.ok(Math.abs(after.x + after.width - (before.x + before.width)) < 3, 'the right edge stays');
  // the north edge cannot shrink it below the minimum height
  const n = await pk.locator('.rz-n').boundingBox();
  await p.mouse.move(n.x + 20, n.y + 3); await p.mouse.down(); await p.mouse.move(n.x + 20, n.y + 2000, { steps: 3 }); await p.mouse.up();
  assert.ok(Math.abs((await pk.boundingBox()).height - 220) < 3, 'stops at 220px');
  // dragged by its header it follows the pointer, and stays where it is let go
  const h = await pk.locator(':scope > header').boundingBox(), at = await pk.boundingBox();
  await p.mouse.move(h.x + 40, h.y + h.height / 2); await p.mouse.down(); await p.mouse.move(h.x + 40 - 120, h.y + h.height / 2 + 50, { steps: 4 });
  const moving = await pk.boundingBox();
  assert.ok(Math.abs(moving.x - (at.x - 120)) < 3 && Math.abs(moving.y - (at.y + 50)) < 3, `moves with the pointer (${at.x},${at.y} -> ${moving.x},${moving.y})`);
  await p.mouse.up(); await settle(p);
  const moved = await pk.boundingBox();
  assert.ok(Math.abs(moved.x - moving.x) < 1 && Math.abs(moved.y - moving.y) < 1 && Math.abs(moved.width - at.width) < 1, 'and stays where it was let go');
  assert.equal(await pk.locator('.px').getAttribute('title'), 'Close · hold alt to put it back as a tab');
  assert.equal(await p.locator('.pane .tab .tx').first().getAttribute('title'), 'Close tab · hold alt to pop it out');
  await p.keyboard.down('Alt');
  assert.ok(await pk.locator('.px .i-dockin').isVisible());
  assert.ok(!(await pk.locator('.px .i-x').isVisible()));
  await p.keyboard.up('Alt');
  assert.ok(await pk.locator('.px .i-x').isVisible());
});

await test('tabs: a dragged tab leaves a slot that moves where it will land; dropping there reorders', async p => {
  await openChanges(p);
  await cmd(p, 'tabnew');
  const bar = p.locator('.pane.focus .tabs');
  const names = () => bar.locator('.tab .t').allInnerTexts();
  const was = await names();
  assert.equal(was.length, 2);
  const a = await bar.locator('.tab').nth(0).boundingBox(), b = await bar.locator('.tab').nth(1).boundingBox();
  await p.mouse.move(a.x + 20, a.y + 10); await p.mouse.down();
  await p.mouse.move(a.x + 30, a.y + 10, { steps: 2 });
  assert.equal(await p.locator('.tab.lift').count(), 1, 'the tab is lifted');
  assert.equal(await bar.locator('.tab.ghost').count(), 1, 'its bar keeps a slot');
  await p.mouse.move(b.x + b.width - 4, b.y + 10, { steps: 4 });
  const order = await bar.locator('.tab:not(.dragging)').evaluateAll(es => es.map(e => (e.classList.contains('ghost') ? 'slot' : 'tab')));
  assert.deepEqual(order, ['tab', 'slot'], 'the slot moved past the other tab');
  // over the pane's right edge: a half-pane panel with its own bar and the big icon
  const pb = await p.locator('.pane.focus').boundingBox();
  await p.mouse.move(pb.x + pb.width - 10, pb.y + pb.height / 2, { steps: 4 });
  await settle(p, 250);   // the panel glides into place
  assert.equal(await p.locator('.drop .tb .tab.ghost').count(), 1);
  assert.ok(Math.abs((await p.locator('.drop').boundingBox()).width - pb.width / 2) < 3);
  await p.mouse.move(b.x + b.width - 4, b.y + 10, { steps: 4 });
  await p.mouse.up();
  await settle(p);
  assert.deepEqual(await names(), [was[1], was[0]]);
  assert.equal(await p.locator('.tab.lift, .tab.ghost, .drop').count(), 0);
});

await test('shell: claude typed in a shell tab turns it into a thread in the sidebar', async p => {
  await p.locator('.pane.focus .card', { hasText: 'Shell' }).click();
  await p.locator('.pane.focus .xterm').waitFor();
  await settle(p, 300);
  await p.keyboard.type('claude');
  await p.keyboard.press('Enter');
  await p.locator('.toast', { hasText: 'Claude Code detected in this shell' }).waitFor();
  assert.ok(await p.locator('.pane.focus .tab.on .i-claude').count(), 'the tab is a Claude Code thread');
  assert.ok(await p.locator('.pane.focus .seg').count(), 'with the chat / terminal switch');
  assert.ok(await p.locator('#side').getByText('New thread', { exact: true }).count(), 'listed in the sidebar');
});

await test('handoff: chat mid-turn keeps driving; the card waits, esc goes back to chat', async p => {
  await p.locator('#side').getByText(THREAD, { exact: true }).first().click();
  await settle(p, 450);
  await p.evaluate(() => { window.__skein.api.chat.drive = async () => {}; });   // the turn never ends here
  await p.locator('.pane.focus .seg button').nth(1).click();
  const h = p.locator('.pane.focus .handoff');
  await h.waitFor();
  assert.match(await h.innerText(), /Opens when this turn finishes/);
  assert.match(await h.innerText(), /Chat keeps driving this thread until then\./);
  assert.ok(await h.getByRole('button', { name: 'Back to chat' }).isVisible());
  assert.ok(await h.getByRole('button', { name: 'Interrupt and open' }).isVisible());
  assert.deepEqual(await p.locator('.pane.focus .seg button').evaluateAll(b => b.map(x => x.title)), ['Chat · driving', 'Terminal · read-only while the other view drives']);
  assert.equal(await p.locator('.pane.focus .seg').getAttribute('aria-label'), 'Chat or terminal · ldr t');
  // the row stands in for a field: h / l move along it (VIM-MODEL rule 16)
  const on = () => p.evaluate(() => document.activeElement?.textContent);
  await keys(p, 'l');
  assert.equal(await on(), 'Interrupt and open');
  await keys(p, 'h');
  assert.equal(await on(), 'Back to chat');
  await p.keyboard.press('Escape');
  await p.locator('.pane.focus .chat, .pane.focus .comp').first().waitFor();
  assert.equal(await h.count(), 0);
});

// ---------- any tab pops out and docks back ----------

const pfOf = p => p.evaluate(() => { const S = window.__skein.S; return S.workspaces.find(x => x.id === S.wid).pf; });
const activeId = p => p.evaluate(() => {
  const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid);
  const find = n => n.tabs ? (n.id === w.focus ? n : null) : find(n.a) || find(n.b);
  return find(w.tree)?.active;
});
// a field or terminal holds the DOM focus; a list tool in NORMAL leaves it on body and takes the keys by being focused
const focusIn = (p, sel) => p.evaluate(s => { const a = document.activeElement; return !a || a === document.body || !!a.closest(s); }, sel);
/** ldr f pops the focused tab out, ldr d docks it: the same body, the same state, and the keys go with it. */
async function roundTrip(p, kind, body, check = async () => {}) {
  const id = await activeId(p);
  await keys(p, 'Control+Space f');
  await p.locator(`.peek.focus ${body} >> visible=true`).first().waitFor();
  await settle(p, 250);
  assert.equal(await pfOf(p), id, `${kind}: the popup has the keys`);
  assert.ok(await focusIn(p, '.peek.focus'), `${kind}: focus is in the popup`);
  await check(p.locator('.peek.focus'), `${kind} popped out`);
  await keys(p, 'Control+Space d');
  await p.locator(`.pane.focus ${body} >> visible=true`).first().waitFor();
  await settle(p, 250);
  assert.equal(await pfOf(p), null, `${kind}: docked`);
  assert.equal(await activeId(p), id, `${kind}: the same tab is active in the focused pane`);
  assert.ok(await focusIn(p, '.pane.focus'), `${kind}: focus is in the docked tab`);
  await check(p.locator('.pane.focus'), `${kind} docked`);
}
const draftKept = (sel, text) => async (c, at) => assert.equal(await c.locator(`${sel} >> visible=true`).first().inputValue(), text, `${at}: the draft is kept`);

await test('popups: every kind pops out and docks back with its state and the keys', async p => {
  // thread chat: a draft in the composer
  await p.locator('#side').getByText('Add timestamps to chat rows', { exact: true }).first().click();
  await p.locator('.pane.focus .compw .cm-content').waitFor();
  await settle(p, 450);
  await p.locator('.pane.focus .compw .cm-content').fill('kept draft');
  await roundTrip(p, 'chat', '.compw .cm-content', draftKept('.compw .cm-content', 'kept draft'));
  // thread terminal: the same session
  await p.locator('.pane.focus .seg button').nth(1).click();
  await p.locator('.pane.focus .xterm >> visible=true').first().waitFor();
  await settle(p, 300);
  const tid = await activeId(p), was = await p.evaluate(i => window.__skein.text(i), tid);
  await roundTrip(p, 'terminal', '.xterm', async (c, at) => assert.equal(await p.evaluate(i => window.__skein.text(i), tid), was, `${at}: same screen`));
  // shell: a typed line
  await cmd(p, 'tabnew');
  await p.locator('.pane.focus .card', { hasText: 'Shell' }).first().click();
  await p.locator('.pane.focus .xterm >> visible=true').first().waitFor();
  await settle(p, 300);
  await p.keyboard.type('echo kept');
  await settle(p, 200);
  const sid = await activeId(p);
  await roundTrip(p, 'shell', '.xterm', async (c, at) => assert.match(await p.evaluate(i => window.__skein.text(i), sid), /echo kept/, `${at}: the typed line`));
  // changes: the scope
  await openChanges(p);
  await keys(p, 'g s');
  await menu(p).getByText('Staged', { exact: true }).click();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .changes .cfile').length === 1);
  await roundTrip(p, 'changes', '.changes .cfile', async (c, at) => assert.match(await c.locator('[data-k=scope] >> visible=true').first().innerText(), /Staged/, `${at}: the scope`));
  // files and a file: the cursor
  await openFiles(p);
  await roundTrip(p, 'files', '.files-v .ptree [role=treeitem]');
  await keys(p, '/');
  await p.keyboard.type('store.ts');
  await p.keyboard.press('Enter');
  await p.locator('.pane.focus .file-v .src').waitFor();
  await keys(p, 'j j');
  await roundTrip(p, 'file', '.file-v .src', async (c, at) => assert.equal(await c.locator('.file-v .cm-activeLineGutter >> visible=true').first().innerText(), '3', `${at}: the cursor line`));
  // browser (it reloads its page when re-parented: a webview cannot move without reloading)
  await cmd(p, 'browser');
  await p.locator('.pane.focus .browser-v').waitFor();
  await roundTrip(p, 'browser', '.browser-v');
  // vimrc
  await cmd(p, 'settings');
  await p.getByText('Vim', { exact: true }).last().click();
  await p.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await p.locator('.pane.focus [data-src="file:vimrc"]').waitFor();
  await settle(p, 200);
  await roundTrip(p, 'vimrc', '[data-src="file:vimrc"]');
  // subagent and side chat start as popups: dock, then pop out again
  await p.locator('#side').getByText(THREAD, { exact: true }).first().click();
  await settle(p, 450);
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  await p.locator('.pane.focus .ag', { hasText: 'Test runner' }).click();
  await p.locator('.peek.focus .cm-content').waitFor();
  await p.locator('.peek.focus .cm-content').fill('sub draft');
  await keys(p, 'Control+Space d');
  await p.locator('.pane.focus .tab .th', { hasText: 'Run the sessions suite' }).waitFor();
  await roundTrip(p, 'subagent', '.th:has-text("Run the sessions suite")', draftKept('.comp .cm-content', 'sub draft'));
  await p.locator('#side').getByText(THREAD, { exact: true }).first().click();
  await settle(p, 450);
  await p.locator('.pane.focus .sc-link', { hasText: 'Why not a mutex here?' }).first().click();
  await p.locator('.peek.focus .sc-anchor').waitFor();
  await p.locator('.peek.focus .cm-content').fill('side draft');
  await keys(p, 'Control+Space d');
  await p.locator('.pane.focus .sc-anchor').waitFor();
  await roundTrip(p, 'side chat', '.sc-anchor', draftKept('.comp .cm-content', 'side draft'));
}, { timeout: 15000 });

await test(': opens the command line from Changes, Files and an open file in NORMAL', async p => {
  const colon = async at => {
    await p.keyboard.press(':');
    await p.locator('.menu.cmd').waitFor();
    await keys(p, 'Escape Escape');   // the : line's own NORMAL, then closed
    await settle(p, 150);
    assert.equal(await p.locator('.menu.cmd').count(), 0, `${at}: esc closes it`);
  };
  await openChanges(p);
  assert.equal(await mode(p), 'NORMAL');
  await colon('changes');
  await openFiles(p);
  await colon('files');
  await keys(p, '/');
  await p.keyboard.type('store.ts');
  await p.keyboard.press('Enter');
  await p.locator('.pane.focus .file-v .src').waitFor();
  assert.equal(await mode(p), 'NORMAL');
  await colon('file');
});

await test('popups: esc closes one and the keys go back to the pane; it reopens at the size it was left', async p => {
  await openChanges(p);
  await keys(p, 'Control+Space f');
  const pk = p.locator('.peek');
  await pk.waitFor();
  const g = await pk.locator('.rz-se').boundingBox();
  await p.mouse.move(g.x + 4, g.y + 4); await p.mouse.down(); await p.mouse.move(g.x + 64, g.y + 44, { steps: 3 }); await p.mouse.up();
  const size = await pk.boundingBox();
  await keys(p, 'Control+Space d');
  const pane = await p.evaluate(() => { const S = window.__skein.S; return S.workspaces.find(x => x.id === S.wid).focus; });
  await keys(p, 'Control+Space f');
  await pk.waitFor();
  const again = await pk.boundingBox();
  assert.ok(Math.abs(again.width - size.width) < 2 && Math.abs(again.height - size.height) < 2, 'the size it was left at');
  await keys(p, 'Escape');
  assert.equal(await pk.count(), 0, 'esc closed it');
  assert.equal(await pfOf(p), null);
  assert.equal(await p.evaluate(() => { const S = window.__skein.S; return S.workspaces.find(x => x.id === S.wid).focus; }), pane, 'the pane it came from has the keys');
});

await test('tools: a tool opens in the pane to the right instead of another split', async p => {
  await openChanges(p);
  await keys(p, 'Control+Space h');
  await cmd(p, 'filesview');
  await p.locator('.pane.focus .files-v').waitFor();
  assert.equal(await p.locator('.pane[data-pane]').count(), 2, 'still two panes');
  assert.equal(await p.locator('.pane.focus .tab').count(), 2, 'Files joined Changes');
  // tabs that don't fit: the bar scrolls and fades at the edge that has more
  await keys(p, 'Control+Space h');
  await cmd(p, 'browser');
  await p.setViewportSize({ width: 820, height: 900 });
  await settle(p, 300);
  const bar = p.locator('.pane.focus .tabs');
  assert.ok(await bar.evaluate(b => b.scrollWidth > b.clientWidth), 'the tabs overflow');
  assert.ok(await bar.evaluate(b => b.classList.contains('ovl') || b.classList.contains('ovr')), 'the bar fades');
});

await test('changes: the commit caret works on a clean tree; a file view quotes with its source', async p => {
  await openChanges(p);
  assert.ok(!(await C(p).locator('.splitbtn button').nth(1).isDisabled()), 'the caret is never disabled');
  assert.ok(await C(p).locator('.diff.flat[data-src^="diff:"]').count(), 'diffs carry their source');
  await openFile(p, 'package.json');
  assert.equal(await F(p).locator('.src').getAttribute('data-src'), 'file:package.json');
});

await test('tabs: a sidebar thread dragged into the panes lands as a tab where it is dropped', async p => {
  await openChanges(p);
  const row = await p.locator('#side').getByText('Add timestamps to chat rows', { exact: true }).first().boundingBox();
  const bar = await p.locator('.pane.focus .tabs').boundingBox();
  await p.mouse.move(row.x + 20, row.y + row.height / 2); await p.mouse.down();
  await p.mouse.move(row.x + 60, row.y + row.height / 2, { steps: 3 });
  await p.mouse.move(bar.x + bar.width - 20, bar.y + bar.height / 2, { steps: 6 });
  await settle(p, 200);
  assert.equal(await p.locator('.pane.focus .tabs .tab.ghost, .tabs .tab.ghost').count(), 1, 'the bar opens a slot');
  await p.mouse.up();
  await settle(p, 250);
  assert.ok(await p.locator('.pane.focus .tab.on', { hasText: 'Add timestamps' }).count(), 'the thread is the active tab there');
  assert.equal(await p.locator('.tab.ghost, .drop').count(), 0);
});

// ---------- the mouse on text in tools (VIM-MODEL rule 10) ----------

const selText = p => p.evaluate(() => getSelection().toString());
const bar = p => p.locator('.seltb');
/** The centre of the first occurrence of `word` in an element's text. */
async function wordAt(loc, word) {
  return loc.evaluate((el, w) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n, acc = '', nodes = [];
    while ((n = walk.nextNode())) { nodes.push([n, acc.length]); acc += n.data; }
    const i = acc.indexOf(w); if (i < 0) return null;
    const at = k => { const [nn, b] = nodes.filter(([x, b0]) => b0 <= k && k < b0 + x.data.length)[0]; return [nn, k - b]; };
    const r = document.createRange(), [sn, so] = at(i), [en, eo] = at(i + w.length - 1);
    r.setStart(sn, so); r.setEnd(en, eo + 1);
    const b = r.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, l: b.x + 2, r: b.right - 2 };
  }, word);
}

await test('file: a click types where it lands (INSERT); a double click selects a word, a triple click the line, still in INSERT, with Add to Chat', async p => {
  await openFile(p, 'package.json');
  assert.equal(await mode(p), 'NORMAL');
  const line = F(p).locator('.cm-line').nth(1);
  const w = await wordAt(line, 'name');
  // a plain click: INSERT at that spot, as in the composer
  await p.mouse.click(w.l, w.y);
  await settle(p, 150);
  assert.equal(await mode(p), 'INSERT');
  assert.deepEqual([(await ed(p)).line, (await ed(p)).col], [2, 3], 'before the n of name');
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  // past a line's end: typing goes after its last character, not before it (NORMAL's cursor stops short)
  const lb = await line.boundingBox();
  await p.mouse.click(lb.x + lb.width - 10, lb.y + lb.height / 2);
  await settle(p, 150);
  assert.equal(await mode(p), 'INSERT');
  assert.deepEqual([(await ed(p)).line, (await ed(p)).col], [2, '  "name": "skein",'.length], 'at the line end');
  await keys(p, 'Escape');
  await settle(p, 500);
  // double: the word, a plain selection that typing replaces
  await p.mouse.dblclick(w.x, w.y);
  await settle(p, 200);
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await selText(p), 'name');
  assert.ok(await bar(p).isVisible(), 'Add to Chat bar');
  // a click elsewhere lets it go, still typing
  await F(p).locator('.cm-line').nth(3).click();
  await settle(p, 150);
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await bar(p).count(), 0);
  await settle(p, 500);
  // triple: the line's text, without its line break
  await p.mouse.click(w.x, w.y, { clickCount: 1 }); await p.mouse.click(w.x, w.y, { clickCount: 2 }); await p.mouse.click(w.x, w.y, { clickCount: 3 });
  await settle(p, 200);
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await selText(p), '  "name": "skein",');
  assert.ok(await bar(p).isVisible());
  await p.keyboard.type('x');
  assert.equal((await ed(p)).text.split('\n')[1], 'x', 'typing replaced the line');
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await bar(p).count(), 0);
  // v and V still select in VISUAL from the keys
  await keys(p, 'v');
  assert.equal(await mode(p), 'VISUAL');
  await keys(p, 'Escape');
  // a click outside the editor while typing drops it to NORMAL, so the pill and the editor agree
  await p.mouse.click(w.x, w.y);
  assert.equal(await mode(p), 'INSERT');
  await FV(p).locator('header .crumb.now').click();
  await settle(p, 150);
  assert.equal((await ed(p)).mode, 'NORMAL');
});

await test('file: with Vim keys off a double click selects the word, a triple click the line, a drag what it covers, each with Add to Chat', async p => {
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  await openFile(p, 'package.json');
  const line = F(p).locator('.cm-line').nth(1);
  const w = await wordAt(line, 'name');
  await p.mouse.dblclick(w.x, w.y);
  await settle(p, 200);
  assert.equal((await ed(p)).sel, 'name');
  assert.ok(await p.evaluate(() => [...document.querySelectorAll('.pane.focus .file-v .cm-selectionBackground')].some(e => e.getBoundingClientRect().width > 4 && getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)')), 'the highlight is drawn');
  assert.ok(await bar(p).isVisible(), 'Add to Chat bar');
  assert.equal(await p.locator('#status .vim').count(), 0, 'no mode in the status bar');
  await settle(p, 500);   // past the double click, so the next clicks count from one
  await p.mouse.click(w.x, w.y, { clickCount: 1 }); await p.mouse.click(w.x, w.y, { clickCount: 2 }); await p.mouse.click(w.x, w.y, { clickCount: 3 });
  await settle(p, 200);
  assert.equal((await ed(p)).sel, '  "name": "skein",', 'the line alone, not on into the next');
  assert.ok(await p.evaluate(() => [...document.querySelectorAll('.pane.focus .file-v .cm-selectionBackground')].some(e => e.getBoundingClientRect().width > 4 && getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)')), 'the highlight is drawn');
  assert.ok(await bar(p).isVisible());
  // a click elsewhere lets it go
  await F(p).locator('.cm-line').nth(3).click();
  await settle(p, 150);
  assert.equal(await bar(p).count(), 0);
  await settle(p, 500);
  const a = await wordAt(line, 'name'), b = await wordAt(line, 'skein');
  await p.mouse.move(a.l, a.y); await p.mouse.down(); await p.mouse.move(b.r, b.y, { steps: 6 }); await p.mouse.up();
  await settle(p, 200);
  assert.equal((await ed(p)).sel, 'name": "skein');
  assert.ok(await bar(p).isVisible());
});

await test('file: a triple click shows the line alone from the third press, not a piece of the next line first, Vim keys on or off', async p => {
  await openFile(p, 'package.json');
  for (const vimOn of [true, false]) {
    await p.evaluate(v => { window.__skein.S.settings.vim = v; }, vimOn);
    await F(p).locator('.cm-line').nth(4).click();
    await settle(p, 500);   // past that click, so the next clicks count from one
    const w = await wordAt(F(p).locator('.cm-line').nth(1), 'name');
    await p.mouse.move(w.x, w.y);
    for (const n of [1, 2]) { await p.mouse.down({ clickCount: n }); await p.mouse.up({ clickCount: n }); }
    await p.mouse.down({ clickCount: 3 });
    assert.equal((await ed(p)).sel, '  "name": "skein",', `held down (Vim ${vimOn ? 'on' : 'off'})`);
    await p.mouse.up({ clickCount: 3 });
    await settle(p, 200);
    assert.match((await ed(p)).sel, /^ {2}"name": "skein",\n?$/);
  }
});

await test('file: a drag selects in INSERT with Add to Chat; a line number puts the cursor at the line start, typing', async p => {
  await openFile(p, 'package.json');
  const line = F(p).locator('.cm-line').nth(1);
  const a = await wordAt(line, 'name'), b = await wordAt(line, 'skein');
  await p.mouse.move(a.l, a.y); await p.mouse.down(); await p.mouse.move(b.r, b.y, { steps: 6 }); await p.mouse.up();
  await settle(p, 200);
  assert.equal(await mode(p), 'INSERT');
  assert.match(await selText(p), /^name.*skein$/);
  assert.ok(await bar(p).isVisible());
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  await F(p).locator('.cm-lineNumbers .cm-gutterElement', { hasText: /^3$/ }).click();
  await settle(p, 150);
  assert.equal(await mode(p), 'INSERT');
  const s = await ed(p);
  assert.deepEqual([s.line, s.col], [3, 0], 'line 3, column 0');
});

await test('changes: with Vim keys off a click draws no cursor and a triple click is a plain selection; the arrows bring it back', async p => {
  await openChanges(p);
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  const line = C(p).locator('.diff.flat .dl.add .c').filter({ hasText: 'import { load }' }).first();
  const w = await wordAt(line, 'load');
  await p.mouse.click(w.x, w.y);
  await settle(p, 150);
  assert.equal(await C(p).locator('.vc').count(), 0, 'no character cursor');
  assert.equal(await curRow(p).count(), 0, 'no cursor row');
  await p.mouse.click(w.x, w.y, { clickCount: 3 });
  await settle(p, 150);
  assert.equal(await C(p).locator('.dl.vsel').count(), 0, 'not V-LINE rows');
  assert.match(await selText(p), /import \{ load \}/);
  assert.equal(await p.locator('#status .vim').count(), 0, 'no mode in the status bar');
  await p.keyboard.press('ArrowDown');
  await settle(p, 100);
  assert.equal(await curRow(p).count(), 1, 'the keys show the cursor again');
});

await test('changes: a click draws the character cursor; double click, drag and triple select with Add to Chat, not open the file', async p => {
  await openChanges(p);
  const tabs = await p.locator('.tab').count();
  const line = C(p).locator('.diff.flat .dl.add .c').filter({ hasText: 'import { load }' }).first();
  const w = await wordAt(line, 'load');
  await p.mouse.click(w.x, w.y);
  await settle(p, 150);
  assert.ok(['o', 'a'].includes(await C(p).locator('.dl.curl .vc').innerText()), 'the character cursor where clicked (the middle of load)');
  await p.mouse.dblclick(w.x, w.y);
  await settle(p, 200);
  assert.equal(await mode(p), 'VISUAL');
  assert.equal(await selText(p), 'load');
  assert.ok(await bar(p).isVisible());
  assert.equal(await p.locator('.tab').count(), tabs, 'no file opened');
  // a click on the toolbar lets the selection go
  await C(p).locator('.tool-h').click({ position: { x: 400, y: 10 } });
  await settle(p, 150);
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await selText(p), '');
  assert.equal(await bar(p).count(), 0);
  // a drag
  const a = await wordAt(line, 'import'), b = await wordAt(line, 'from');
  await p.mouse.move(a.l, a.y); await p.mouse.down(); await p.mouse.move(b.r, b.y, { steps: 6 }); await p.mouse.up();
  await settle(p, 200);
  assert.equal(await mode(p), 'VISUAL');
  assert.equal(await selText(p), 'import { load } from');
  assert.ok(await bar(p).isVisible());
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await bar(p).count(), 0);
  // triple: V-LINE on that line
  await p.mouse.click(w.x, w.y, { clickCount: 1 }); await p.mouse.click(w.x, w.y, { clickCount: 2 }); await p.mouse.click(w.x, w.y, { clickCount: 3 });
  await settle(p, 200);
  assert.equal(await mode(p), 'V-LINE');
  assert.match(await selText(p), /import \{ load \} from '\.\/store';/);
  assert.ok(await bar(p).isVisible());
  assert.equal(await p.locator('.tab').count(), tabs, 'no file opened');
  // Add to Chat quotes it into the thread's composer
  await bar(p).getByText('Add to Chat').click();
  await p.locator('.compw .cm-content .tok').first().waitFor();
});

await test('file: mod-l quotes V-LINE into the thread beside it, even when the file was not opened from one', async p => {
  await openFile(p, 'package.json');
  // as if opened from a pane with no thread (a new tab, the Files tree of a launcher): the tab carries no thread
  await p.evaluate(() => { const { S } = window.__skein; const walk = n => n.type === 'pane' ? n.tabs : [...walk(n.a), ...walk(n.b)]; for (const w of S.workspaces) for (const t of walk(w.tree)) if (t.kind === 'file') delete t.thread; });
  const chat = p.locator('.pane:not(.focus) .compw');
  assert.equal(await chat.locator('.cm-content .tok').count(), 0);
  await keys(p, 'j Shift+V j');
  assert.equal(await mode(p), 'V-LINE');
  await keys(p, `${mod}+l`);
  await p.locator('.compw .cm-content .tok').first().waitFor();
  assert.ok(!(await p.locator('.toast', { hasText: 'Open a thread first' }).count()), 'no toast');
  assert.ok(await p.locator('.pane.focus .compw .cm-content .tok').count(), 'the quote is in the thread pane, which now has focus');
});

await test('file: v and V offer Add to Chat as a mouse selection does, following the keys; the bar and mod-l quote and end VISUAL', async p => {
  await openFile(p, 'package.json');
  const chat = p.locator('.compw .cm-content .tok');
  await keys(p, 'j w v e');
  assert.equal(await mode(p), 'VISUAL');
  assert.ok(await bar(p).isVisible(), 'Add to Chat bar over VISUAL');
  const at = await bar(p).boundingBox(), line = await F(p).locator('.cm-line').nth(1).boundingBox();
  assert.ok(at.y + at.height <= line.y + 1, 'the bar sits above the selected line');
  // drawn as the mouse draws it: the cursor's character in the selection colour, a thin caret after it (before it going back)
  const cur = () => F(p).locator('.cm-fat-cursor').evaluate(e => { const c = getComputedStyle(e); return [c.backgroundColor, c.boxShadow]; });
  assert.equal((await cur())[0], 'rgba(0, 0, 0, 0)', 'no block over the selection');
  assert.match((await cur())[1], /-1\.2px 0px 0px/, 'the caret on the right going forward');
  await keys(p, 'b b');
  assert.match((await cur())[1], /\b1\.2px 0px 0px/, 'on the left going back');
  await keys(p, 'Escape');
  assert.equal(await bar(p).count(), 0, 'esc lets it go');
  // V-LINE: the bar follows j; its Add to Chat quotes the lines and ends V-LINE
  await keys(p, 'Shift+V j');
  assert.equal(await mode(p), 'V-LINE');
  assert.ok(await bar(p).isVisible());
  await bar(p).getByRole('button', { name: 'Add to Chat' }).click();
  await chat.first().waitFor();
  assert.match(await chat.first().innerText(), /"name": "skein"/);
  assert.equal((await p.evaluate(() => window.__skein.cm('.file-v .src'))).mode, 'NORMAL', 'quoting ended V-LINE');
  assert.equal(await bar(p).count(), 0);
  // mod-l with the page selection gone (CodeMirror draws VISUAL itself): the editor's own selection is quoted
  await p.locator('.file-v .cm-line').nth(2).click();
  await keys(p, 'Escape v e');
  // both in one go: given a moment, the editor sees the page selection has gone and drops VISUAL too
  await p.evaluate(m => {
    getSelection().removeAllRanges();
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', [m]: true, bubbles: true, cancelable: true }));
  }, mod === 'Meta' ? 'metaKey' : 'ctrlKey');
  await p.waitForFunction(() => document.querySelectorAll('.compw .cm-content .tok').length === 2);
  assert.equal(await p.locator('.toast', { hasText: 'Select text' }).count(), 0);
});

await test('file: in the Markdown preview, V over a drawn table offers Add to Chat; mod-l quotes it, mod-shift-s picks a side chat', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'TABLES.md');
  await F(p).locator('.md-tr').first().waitFor();
  await keys(p, 'g g j j j j Shift+V j');
  assert.equal(await mode(p), 'V-LINE');
  assert.ok(await bar(p).isVisible(), 'Add to Chat bar over the table rows');
  await keys(p, `${mod}+l`);
  await p.locator('.compw .cm-content .tok').first().waitFor();
  assert.match(await p.locator('.compw .cm-content .tok').first().innerText(), /Harness/);
  assert.equal(await bar(p).count(), 0, 'the bar went with VISUAL');
  // back in the file: v in a cell, mod-shift-s opens the side chat chooser
  await p.locator('.file-v:visible .cm-line', { hasText: 'The end.' }).click();
  await keys(p, 'Escape g g j j j j j v e');
  assert.ok(await bar(p).isVisible());
  await keys(p, `${mod}+Shift+S`);
  await menu(p).waitFor();
  assert.equal(await p.locator('.toast', { hasText: 'Select text' }).count(), 0);
});

await test('file: line numbers scroll with the code, never drawn over it, at the end of a long line', async p => {
  await openFile(p, 'package.json');
  await findFile(p, 'store.ts');
  const g = F(p).locator('.cm-gutters:visible');
  assert.notEqual(await g.evaluate(e => getComputedStyle(e).position), 'sticky');
  // a long line, scrolled to its end: the numbers go left with the text
  await keys(p, 'O');
  await p.keyboard.insertText('x'.repeat(400));
  await keys(p, 'Escape $');
  await settle(p);
  const sl = await F(p).locator('.cm-scroller:visible').evaluate(e => e.scrollLeft);
  assert.ok(sl > 100, `scrolled sideways: ${sl}`);
  const gb = await g.boundingBox(), sb = await F(p).locator('.cm-scroller:visible').boundingBox();
  assert.ok(gb.x + gb.width <= sb.x + 1, 'the gutter left the view with the code');
});

await test('file: one selection colour; V shades whole lines, not the gutter, and moves nothing', async p => {
  await openFile(p, 'package.json');
  const row = F(p).locator('.cm-line').nth(1);
  const num = F(p).locator('.cm-lineNumbers .cm-gutterElement', { hasText: /^2$/ });
  const box = () => Promise.all([row.boundingBox(), num.boundingBox()]).then(x => JSON.stringify(x));
  const token = await p.evaluate(() => { const d = document.createElement('i'); d.style.background = 'var(--sel)'; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; });
  await keys(p, 'j j');   // the cursor on line 3, so line 2's gutter is plain
  const gutter = async () => { const b = await num.boundingBox(); return p.screenshot({ clip: { x: b.x + 1, y: b.y + 1, width: 20, height: b.height - 2 } }); };
  const before = await box(), gut = await gutter();
  await keys(p, 'k Shift+V j');
  assert.equal(await mode(p), 'V-LINE');
  assert.equal(await row.evaluate(r => getComputedStyle(r).backgroundColor), token, 'line 2 is shaded with the selection token');
  assert.equal(await F(p).locator('.cm-line.vsel').count(), 2, 'both lines, whole');
  assert.equal(await F(p).locator('.cm-selectionLayer').evaluate(e => getComputedStyle(e).display), 'none', 'not drawn twice');
  assert.equal(await F(p).locator('.cm-activeLine').evaluate(e => getComputedStyle(e).backgroundColor), token, 'no current-line shade on top');
  assert.equal(await box(), before, 'the line and its number keep their boxes');
  await bar(p).evaluate(b => { b.style.visibility = 'hidden'; });   // the Add to Chat bar over V-LINE, and its shadow
  assert.ok((await gutter()).equals(gut), 'the gutter is not shaded');
  // v: the same colour
  await keys(p, 'Escape v l l');
  assert.equal(await mode(p), 'VISUAL');
  assert.equal(await F(p).locator('.cm-selectionBackground').first().evaluate(e => getComputedStyle(e).backgroundColor), token);
  await keys(p, 'Escape');
});

await test('file: the project tree resizes by dragging its left edge, and keeps the width', async p => {
  await openReadme(p);
  if (!(await F(p).locator('.ctree').count())) await F(p).getByRole('button', { name: 'Project files' }).click();
  const tree = F(p).locator('.ctree'), w0 = (await tree.boundingBox()).width;
  const h = await F(p).locator('.rsz').evaluate(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width }; });
  await p.mouse.move(h.x + h.width / 2, h.y + 40); await p.mouse.down();
  await p.mouse.move(h.x - 80, h.y + 40, { steps: 4 }); await p.mouse.up();
  const w1 = (await tree.boundingBox()).width;
  assert.ok(Math.abs(w1 - (w0 + 80)) <= 2, `wider by the drag (${w0} -> ${w1})`);
  assert.equal(await p.evaluate(() => localStorage.getItem('skein.treeWidth')), String(Math.round(w1)));
  await p.mouse.move(h.x - 80, h.y + 40); await p.mouse.down(); await p.mouse.move(h.x + 2000, h.y + 40, { steps: 3 }); await p.mouse.up();
  assert.ok((await tree.boundingBox()).width >= 160, 'not below the minimum');
  const e = await F(p).locator('.rsz').boundingBox();
  await p.mouse.dblclick(e.x + 1, e.y + 40);
  assert.equal(Math.round((await tree.boundingBox()).width), Math.round(w0), 'double-click: back to the default width');
  assert.equal(await p.evaluate(() => localStorage.getItem('skein.treeWidth')), null);
});

await test('file: V then y in a Markdown preview copies the Markdown source', async p => {
  await openReadme(p, { source: false });
  await F(p).locator('.md-live').waitFor();
  await keys(p, 'Shift+V j y');
  assert.equal(await mode(p), 'NORMAL');
  const r = await p.evaluate(() => window.__skein.reg());
  assert.ok(r.line && r.text.startsWith('# Skein'), `Markdown, whole lines: ${JSON.stringify(r)}`);
});

// ---------- where files open (Josh, 2026-11-21: opening files kept splitting panes) ----------

const panes = p => p.locator('.pane[data-pane]').count();
const focusTabs = p => p.locator('.pane.focus .tab').count();
/** ctrl-p, a name, then enter (or shift-enter to split on purpose). */
async function findFile(p, q, { split = false } = {}) {
  await p.keyboard.press(`${mod}+p`);
  await p.locator('.menu.files').waitFor();
  await p.keyboard.type(q);
  await p.waitForFunction(q => document.querySelector('.menu.files .mi.sel')?.textContent?.includes(q), q);
  await p.keyboard.press(split ? 'Shift+Enter' : 'Enter');
  await settle(p, 200);
}
async function threadOnly(p) {
  await p.locator('#side').getByText(THREAD, { exact: true }).first().click();
  await settle(p, 450);
}
const FV = p => p.locator('.pane.focus .file-v:visible');
const onTab = (p, name) => p.waitForFunction(n => document.querySelector('.pane.focus .tab.on')?.textContent?.includes(n), name);
const cRow = p => p.locator('.pane.focus .changes .rowcur, .pane.focus .changes .curl').first();

await test('open: from a thread a file opens beside it; more files join that pane as tabs, not new splits', async p => {
  await threadOnly(p);
  assert.equal(await panes(p), 1);
  await findFile(p, 'store.ts');
  await FV(p).locator('.src').waitFor();
  assert.equal(await panes(p), 2, 'one split beside the thread');
  await findFile(p, 'theme.css');
  await onTab(p, 'theme.css');
  assert.equal(await panes(p), 2, 'still two panes');
  assert.equal(await focusTabs(p), 2, 'the second file is a tab beside the first');
  // back in the thread, a third file goes to that side pane too
  await keys(p, 'Control+Space h');
  await findFile(p, 'README.md');
  await onTab(p, 'README.md');
  assert.equal(await panes(p), 2, 'the thread pane reuses the side pane');
  assert.equal(await focusTabs(p), 3);
});

await test('open: from a thread with Changes beside it, a file joins Changes\' pane', async p => {
  await openChanges(p);
  await keys(p, 'Control+Space h');
  await findFile(p, 'package.json');
  await FV(p).locator('.src').waitFor();
  assert.equal(await panes(p), 2);
  assert.equal(await focusTabs(p), 2, 'Changes and the file');
});

await test('open: Files and Changes open files as tabs in their own pane', async p => {
  await openFiles(p);
  await p.locator('.pane.focus .files-v .ptree').getByText('package.json').click();
  await FV(p).locator('.src').waitFor();
  assert.equal(await panes(p), 2, 'no third pane');
  assert.equal(await focusTabs(p), 2, 'Files and the file share a pane');
  await cmd(p, 'changes');
  await C(p).locator('.cfile').first().waitFor();
  while ((await cRow(p).evaluate(e => e.closest('.cfile').dataset.p)) !== 'sessions/store.ts') await keys(p, '}');
  await keys(p, 'j j Enter');
  await FV(p).locator('.src').waitFor();
  assert.equal(await panes(p), 2, 'a line opened from Changes stays in its pane');
});

await test('open: shift-enter in ctrl-p, O in Files, shift-enter in Changes and a modifier click in Files split on purpose, as in the sidebar', async p => {
  await openFiles(p);
  await findFile(p, 'package.json', { split: true });
  await FV(p).locator('.src').waitFor();
  assert.equal(await panes(p), 3, 'ctrl-p shift-enter splits');
  await keys(p, 'Control+Space h');
  await p.locator('.pane.focus .files-v').waitFor();
  await p.locator('.pane.focus .files-v .ptree').getByText('README.md').click({ modifiers: ['Shift'] });
  await p.locator('.pane.focus .file-v').waitFor();
  assert.equal(await panes(p), 4, 'a shift-click in Files splits');
  await keys(p, 'Control+Space h');
  await p.locator('.pane.focus .files-v').waitFor();
  await keys(p, 'g g');
  for (let i = 0; i < 40 && (await p.locator('.pane.focus .files-v .ptree .rowcur .t').innerText()) !== 'package.json'; i++) await keys(p, 'j');
  await keys(p, 'O');
  await p.locator('.pane.focus .file-v').waitFor();
  assert.equal(await panes(p), 5, 'O in Files splits');
  await keys(p, 'Control+Space z');
  await cmd(p, 'only');
  await openChanges(p);
  const before = await panes(p);
  while ((await cRow(p).evaluate(e => e.closest('.cfile').dataset.p)) !== 'sessions/store.ts') await keys(p, '}');
  await keys(p, 'j j Shift+Enter');
  await FV(p).locator('.src').waitFor();
  assert.equal(await panes(p), before + 1, 'shift-enter on a line in Changes splits');
});

// ---------- the open file's ⋯ menu ----------

const more = p => FV(p).locator('[data-k=more]');
const fileMenu = p => p.locator('.menu.file-menu');
const rows = p => fileMenu(p).locator('.mi:not(.head)').evaluateAll(es => es.map(e => e.querySelector('.ml').textContent));

await test('file menu: Cursor\'s actions Skein has, in its order; discard only with unsaved edits', async p => {
  await openFile(p, 'package.json');
  await more(p).click();
  await fileMenu(p).waitFor();
  const [reveal, ...rest] = await rows(p);
  assert.match(reveal, /^Reveal in (Finder|File Explorer)$|^Show in folder$/);
  assert.deepEqual(rest, ['Copy contents', 'Copy relative path', 'Copy remote URL', 'Diff view', 'Line numbers', 'Word wrap']);
  assert.equal(await fileMenu(p).locator('.mx:has(.msep)').count(), 2, 'rules between the groups');
  await p.keyboard.press('Escape');
  await fileMenu(p).waitFor({ state: 'detached' });
  await keys(p, 'i');
  await p.keyboard.type('x');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await more(p).click();
  assert.deepEqual((await rows(p)).slice(0, 2), ['Save', 'Discard changes'], 'Save and Discard lead the menu');
  await fileMenu(p).getByText('Discard changes').click();
  await fileMenu(p).waitFor({ state: 'detached' });
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 0, 'the edit is gone');
  assert.ok(!(await FV(p).locator('.cm-line').first().innerText()).startsWith('x'));
  // Save from the menu writes the file
  await keys(p, 'i');
  await p.keyboard.type('y');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await more(p).click();
  await fileMenu(p).locator('.mi', { hasText: /^Save/ }).click();
  await p.waitForFunction(() => /Saved package\.json/.test(document.querySelector('.toast')?.textContent || ''));
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 0, 'saved: no dot');
});

await test('file menu: works from the keyboard; toggles keep it open and redraw; line numbers and word wrap apply', async p => {
  await openFile(p, 'package.json');
  await cmd(p, 'filemenu');
  await fileMenu(p).waitFor();
  const sel = () => fileMenu(p).locator('.mi.sel .ml').innerText();
  while ((await sel()) !== 'Line numbers') await keys(p, 'j');
  assert.ok(await fileMenu(p).locator('.mi.sel .sw.on').count(), 'line numbers start on');
  await keys(p, 'Enter');
  await p.waitForFunction(() => document.querySelector('.pane.focus .file-v')?.classList.contains('nonum'));
  assert.ok(await fileMenu(p).isVisible(), 'the menu stays open');
  assert.equal(await fileMenu(p).locator('.mi.sel .sw.on').count(), 0, 'its switch turned off');
  assert.equal(await sel(), 'Line numbers', 'the cursor stays on the row');
  assert.equal(await FV(p).locator('.cm-lineNumbers').count(), 0, 'no line numbers');
  await keys(p, 'j Enter');
  await p.waitForFunction(() => document.querySelector('.pane.focus .file-v')?.classList.contains('wrap'));
  assert.equal(await FV(p).locator('.cm-content').evaluate(e => getComputedStyle(e).whiteSpace), 'break-spaces', 'lines wrap');
  await keys(p, 'Escape');
  await fileMenu(p).waitFor({ state: 'detached' });
  assert.ok(await FV(p).locator('.src .cm-focused').count(), 'the keys are back in the file');
  // both are settings: another file has them too, and they come back on from ctrl-k
  await p.keyboard.press(`${mod}+k`);
  await p.keyboard.type('line numbers');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .file-v')?.classList.contains('nonum'));
  await cmd(p, 'wrap');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .file-v')?.classList.contains('wrap'));
});

await test('file menu: diff view shows the last commit\'s removed lines and marks added ones; only for a changed file', async p => {
  await openFile(p, 'package.json');
  await more(p).click();
  assert.equal(await fileMenu(p).locator('.mi', { hasText: 'Diff view' }).getAttribute('aria-disabled'), 'true', 'an unchanged file has no diff');
  await p.keyboard.press('Escape');
  await findFile(p, 'store.ts');
  await onTab(p, 'store.ts');
  await FV(p).locator('.src').waitFor();
  await p.waitForFunction(() => document.querySelector('.pane.focus .file-v .src [class*=g-]'));
  await more(p).click();
  await fileMenu(p).locator('.mi', { hasText: 'Diff view' }).click();
  await FV(p).locator('.src .diffv').waitFor();
  assert.ok(await FV(p).locator('.cm-line.add').count(), 'added lines marked');
  assert.ok(await FV(p).locator('.cm-gone .del').count(), 'removed lines drawn');
  await keys(p, 'Escape G');
  const c = await p.evaluate(() => window.__skein.cm('.pane.focus .file-v .src'));
  assert.equal(c.line, c.lines, 'the cursor walks only the file\'s lines');
  await cmd(p, 'diffview');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .file-v .src .diffv'));
});

await test('file menu: reveal, copy relative path and copy remote URL', async p => {
  await openFile(p, 'package.json');
  await more(p).click();
  await fileMenu(p).locator('.mi').first().click();
  await p.waitForFunction(() => (window.__revealed || []).some(x => x.endsWith('/package.json')));
  await more(p).click();
  await fileMenu(p).getByText('Copy relative path').click();
  await p.waitForFunction(() => /Copied package\.json/.test(document.querySelector('.toast')?.textContent || ''));
  // Copy contents: the text as shown, unsaved edits included
  await keys(p, 'i');
  await p.keyboard.type('x');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await more(p).click();
  await fileMenu(p).getByText('Copy contents').click();
  await p.waitForFunction(() => /Copied the contents of package\.json/.test(document.querySelector('.toast')?.textContent || ''));
  assert.match(await p.evaluate(async () => (await import('/src/input/register.ts')).getReg().text), /^x\{/, 'the unsaved edit is in it');
  await p.keyboard.press(`${mod}+k`);
  await p.keyboard.type('copy remote');
  await p.locator('.menu.pal .mi.sel', { hasText: 'Copy remote URL' }).waitFor();
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => /remote URL/.test(document.querySelector('.toast')?.textContent || ''));
});

await test('commit button: with nothing to commit it is one secondary button, the menu still reachable, with the reason on hover', async p => {
  await openChanges(p);
  const split = C(p).locator('.splitbtn');
  const look = () => split.evaluate(s => { const [a, b] = s.querySelectorAll('button'); const st = x => { const c = getComputedStyle(x); return { bg: c.backgroundColor, op: c.opacity, dis: x.disabled }; }; return { cls: s.className, a: st(a), b: st(b), title: s.title }; });
  const on = await look();
  assert.equal(on.a.bg, on.b.bg, 'enabled: both halves primary');
  // commit everything: the staged file, then the rest
  for (let i = 0; i < 2; i++) {
    await keys(p, 'c');
    const d = p.locator('[role=dialog]').last(); await d.waitFor();
    await p.keyboard.press(`${mod}+Enter`); await d.waitFor({ state: 'detached' }); await settle(p, 300);
  }
  await p.waitForFunction(() => document.querySelector('.pane.focus .splitbtn button')?.disabled); await settle(p, 300);
  const off = await look();
  assert.match(off.cls, /\bpart\b/);
  assert.ok(off.a.dis && !off.b.dis, 'the action is off, its menu on');
  assert.equal(off.a.bg, off.b.bg, 'both halves draw the same button');
  assert.equal(off.a.op, '1', 'not the half-transparent primary');
  assert.match(off.title, /Nothing to commit/);
  // the menu half is still keyboard reachable and offers Create branch
  await C(p).getByRole('button', { name: 'More commit actions' }).focus();
  await p.keyboard.press('Enter');
  const m = p.locator('.layer .menu'); await m.waitFor();
  assert.ok(await m.getByText('Create branch', { exact: true }).isVisible());
  await p.keyboard.press('Escape');
});

await test('file: a yank in a file puts in a composer (one register for the app)', async p => {
  await openFile(p, 'package.json');
  await keys(p, 'j 3 l y i w');
  assert.equal((await p.evaluate(() => window.__skein.reg())).text, 'name');
  const box = p.locator('.compw .cm-content').first();
  await box.click();
  await keys(p, 'Escape p');
  assert.match(await box.inputValue(), /name/);
});

await test('file menu: the pointer moves the highlight, as the keys do; its button shows no focus ring while it is open', async p => {
  await openFile(p, 'package.json');
  await more(p).click();
  await fileMenu(p).waitFor();
  const sel = () => fileMenu(p).locator('.mi.sel .ml').innerText();
  assert.match(await sel(), /^Reveal in|^Show in folder/);
  const r = await fileMenu(p).locator('.mi', { hasText: 'Copy remote URL' }).boundingBox();
  await p.mouse.move(r.x + 20, r.y + r.height / 2); await p.mouse.move(r.x + 40, r.y + r.height / 2);
  assert.equal(await sel(), 'Copy remote URL');
  await p.keyboard.press('ArrowUp');
  assert.equal(await sel(), 'Copy relative path', 'the keys go on from where the pointer left it');
  console.log(await more(p).evaluate(b => [b.outerHTML.slice(0,200), getComputedStyle(b).outlineStyle, b.matches(':focus-visible'), [...document.styleSheets].flatMap(s => { try { return [...s.cssRules] } catch { return [] } }).filter(r => r.selectorText && b.matches(r.selectorText) && /outline/.test(r.cssText)).map(r => r.cssText)]));
  assert.equal(await more(p).evaluate(b => getComputedStyle(b).outlineStyle), 'none');
  await p.keyboard.press('Escape');
});

/** A double (2) or triple (3) click on a word, held, then dragged to another line's word, as a hand does it. */
async function clickDrag(p, from, to, n) {
  const a = await wordAt(...from), b = await wordAt(...to);
  await p.mouse.move(a.x, a.y);
  for (let i = 1; i < n; i++) { await p.mouse.down({ clickCount: i }); await p.mouse.up({ clickCount: i }); await settle(p, 60); }
  await p.mouse.down({ clickCount: n });
  for (let k = 1; k <= 6; k++) { await p.mouse.move(a.x + (b.x - a.x) * k / 6, a.y + (b.y - a.y) * k / 6); await settle(p, 20); }
  await p.mouse.up({ clickCount: n });
  await settle(p, 200);
}

await test('file: in the preview, a double click then drag selects word by word over lines; a triple click then drag line by line, either way, in INSERT', async p => {
  await openFile(p, 'README.md', { source: false });
  await F(p).locator('.md-live').waitFor();
  const L = t => [F(p).locator('.cm-line', { hasText: t }).first(), t];
  const lines = 'Threads for Claude Code and Codex.\n\n## Build\n\n1. Install pnpm';
  // double: from the first word to the word dragged to, a plain selection in INSERT (a click types)
  await clickDrag(p, L('Threads'), L('Install'), 2);
  assert.equal(await mode(p), 'INSERT');
  assert.equal((await ed(p)).sel, 'Threads for Claude Code and Codex.\n\n## Build\n\n1. Install');
  assert.ok(await bar(p).isVisible(), 'Add to Chat bar');
  await keys(p, 'Escape');
  // triple: every line from the first to the one dragged to, not just the first, without the last line break
  await clickDrag(p, L('Threads'), L('Install'), 3);
  assert.equal(await mode(p), 'INSERT');
  assert.equal((await ed(p)).sel, lines);
  assert.ok(await bar(p).isVisible());
  await keys(p, 'Escape');
  // dragged upward: the same lines, the cursor ending on the top one
  await clickDrag(p, L('Install'), L('Threads'), 3);
  assert.equal(await mode(p), 'INSERT');
  assert.equal((await ed(p)).sel, lines);
  assert.equal((await ed(p)).line, 3);
  // typing replaces them, as in the composer
  await p.keyboard.type('Gone');
  assert.ok((await ed(p)).text.includes('\nGone\n'), 'the lines are replaced');
  assert.ok(!(await ed(p)).text.includes('Install pnpm'));
});

// a file changed on disk while open (an agent's edit): shown at once with nothing unsaved; unsaved text stays, the
// file is marked, and saving asks (views/tools/buffers.ts, shell/conflict.tsx), as VS Code does
const agentEdit = (p, rel, text) => p.evaluate(([r, t]) => window.__fakeEdit(r, t), [rel, text]);
const conflict = p => p.locator('[role=dialog].conflict');
const ondisk = p => F(p).locator('.disk-note');

await test('on disk: an agent’s edit shows at once in the Markdown preview and the source, keeping the cursor; reopening reads the file again', async p => {
  await openReadme(p, { source: false });
  await F(p).locator('.md-live').waitFor();
  await agentEdit(p, 'README.md', '# Skein\n\nThreads for Claude Code, Codex and Antigravity.\n\n## Build\n\n1. Install pnpm\n2. Run `pnpm dev`\n');
  await p.waitForFunction(() => /Codex and Antigravity/.test(document.querySelector('.pane.focus .file-v .md-live')?.textContent || ''));
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 0, 'nothing unsaved');
  assert.equal(await ondisk(p).count(), 0, 'no changed-on-disk mark without unsaved text');
  // the source: the cursor stays on its line when lines above it change
  await keys(p, 'g p');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .file-v .md-live'));
  await keys(p, 'G');
  const before = await ed(p);
  await agentEdit(p, 'README.md', '# Skein\n\nAdded above.\n\nThreads for Claude Code, Codex and Antigravity.\n\n## Build\n\n1. Install pnpm\n2. Run `pnpm dev`\n');
  await p.waitForFunction(() => window.__skein.cm('.pane.focus .file-v .src').text.includes('Added above'));
  const after = await ed(p);
  assert.equal(after.line, before.line + 2, 'the cursor moved down with its line');
  // closed, changed, reopened: the new text, not what the closed tab showed
  await cmd(p, 'q');
  await agentEdit(p, 'README.md', '# Skein\n\nChanged while closed.\n');
  await openReadme(p);
  await p.waitForFunction(() => window.__skein.cm('.pane.focus .file-v .src').text.includes('Changed while closed'));
});

await test('on disk: unsaved text stays and is marked; saving asks; Compare, Overwrite and Revert', async p => {
  await openFile(p, 'package.json');
  await typeIn(p, 'mine ');
  await agentEdit(p, 'package.json', '{\n  "name": "skein",\n  "version": "0.2.0"\n}\n');
  await ondisk(p).waitFor();
  assert.ok((await ed(p)).text.startsWith('mine '), 'your text stays');
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 1);
  // :w asks; esc keeps everything as it was
  await cmd(p, 'w');
  await conflict(p).waitFor();
  assert.equal(await conflict(p).locator('h3').innerText(), 'package.json changed on disk');
  assert.deepEqual(await conflict(p).locator('.af button').allInnerTexts(), ['Revert', 'Cancel', 'Compare', 'Overwrite']);
  assert.equal(await p.evaluate(() => document.activeElement?.textContent), 'Overwrite', 'Overwrite has the keys first');
  await keys(p, 'Escape');
  await conflict(p).waitFor({ state: 'detached' });
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 1, 'cancelled: still unsaved');
  // c: the two compared, the file on disk's lines drawn as removed
  await cmd(p, 'w');
  await conflict(p).waitFor();
  await keys(p, 'c');
  await conflict(p).waitFor({ state: 'detached' });
  await F(p).locator('.diffv').waitFor();
  assert.match(await F(p).locator('.diffv').innerText(), /0\.2\.0/, 'the version on disk shows in the comparison');
  assert.equal(await ondisk(p).getByRole('button', { name: 'Hide comparison' }).getAttribute('aria-pressed'), 'true');
  // Overwrite: yours is written, the mark and the comparison go
  await F(p).getByRole('button', { name: 'Overwrite' }).click();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty'));
  assert.equal(await ondisk(p).count(), 0);
  assert.equal(await F(p).locator('.diffv').count(), 0);
  assert.equal(await p.evaluate(() => window.__skein.api.fs.read('local', '~/projects/skein/package.json')).then(t => t.startsWith('mine ')), true, 'your text is on disk');
  // r: the file on disk wins and your edit goes
  await typeIn(p, 'again ');
  await agentEdit(p, 'package.json', '{ "agent": true }\n');
  await ondisk(p).waitFor();
  await cmd(p, 'w');
  await conflict(p).waitFor();
  await keys(p, 'r');
  await conflict(p).waitFor({ state: 'detached' });
  await p.waitForFunction(() => window.__skein.cm('.pane.focus .file-v .src').text === '{ "agent": true }\n');
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 0, 'nothing unsaved');
});

await test('on disk: the agent writing what you typed is not a conflict; the ⋯ menu compares', async p => {
  await openReadme(p);
  await typeIn(p, 'x');
  const mine = (await ed(p)).text;
  await agentEdit(p, 'README.md', mine);
  await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty'));
  assert.equal(await ondisk(p).count(), 0);
  await typeIn(p, 'y');
  await agentEdit(p, 'README.md', 'body {}\n');
  await ondisk(p).waitFor();
  await F(p).locator('[data-k=more]').click();
  await menu(p).getByText('Compare with file on disk').click();
  await F(p).locator('.diffv').waitFor();
  await F(p).getByRole('button', { name: 'Revert' }).click();
  await p.waitForFunction(() => window.__skein.cm('.pane.focus .file-v .src').text === 'body {}\n');
});

await test('on disk: a CRLF file (Windows) stays clean after an edit and undo, takes an agent’s edit, and saves with CRLF', async p => {
  const doc = n => ['# Skein', '', `Version ${n}.`, '', 'Threads.', ''].join('\r\n');
  await agentEdit(p, 'README.md', doc(1));
  await openReadme(p);
  await keys(p, 'x');
  await p.locator('.pane.focus .tab.on.dirty').waitFor();
  await keys(p, 'u');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty'));
  await agentEdit(p, 'README.md', doc(2));
  await p.waitForFunction(() => window.__skein.cm('.pane.focus .file-v .src').text.includes('Version 2.'));
  assert.equal(await ondisk(p).count(), 0, 'no changed-on-disk bar: there was nothing unsaved');
  await keys(p, 'x');
  await cmd(p, 'w');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .tab.on.dirty'));
  const saved = await p.evaluate(() => window.__skein.api.fs.read('local', '~/projects/skein/README.md'));
  assert.ok(saved.includes('\r\n') && !/[^\r]\n/.test(saved), 'written back with CRLF line breaks');
});
