// Thread groups and the Skein MCP's thread tools (2026-12-18): the Groups view (groups as rows with their colour, threads
// nested under the thread that started them, Ungrouped), a group's menu, adding a thread to a group,
// start_thread / message_thread as tool steps with the started threads' pills, a message from another thread, and
// get_layout / set_layout.
import { assert, keys, mod, settle, test, URL } from './harness.mjs';

const S = (p, f, a) => p.evaluate(f, a);
const groupsView = async p => { await p.goto(URL + '?groups'); await p.waitForSelector('#side .row'); await settle(p, 300); await p.locator('#side [aria-label="Organize"]').click(); await p.locator('.menu .mi', { hasText: 'By group' }).click(); await p.keyboard.press('Escape'); await settle(p, 200); };
const row = (p, id) => p.locator(`#side .row[data-thread="${id}"]`);

test('groups view: groups as coloured rows, threads under the thread that started them, then Ungrouped', async p => {
  await groupsView(p);
  assert.deepEqual(await p.locator('#side .g-d .gl').allInnerTexts(), ['Skein: thread groups', 'Trade ticker latency', 'ETL to TOML']);
  const d = async id => Number(await row(p, id).evaluate(el => getComputedStyle(el).getPropertyValue('--d')));
  assert.equal(await d('g0'), 1, 'the coordinator heads its group');
  assert.equal(await d('g1'), 2, 'a thread it started nests under it');
  assert.equal(await d('g4'), 3, 'and one that thread started, under that');
  assert.ok(await p.locator('#side .s-h', { hasText: 'Ungrouped' }).count());
  // the group's state: one of its threads waits on you
  assert.equal(await p.locator('#side .g-d[data-group="skein"] .gw').count(), 1);
});

test('groups view: the group menu renames, recolours and archives the group with Undo', async p => {
  await groupsView(p);
  await p.locator('#side .g-d[data-group="etl"]').click({ button: 'right' }); await settle(p, 200);
  const m = p.locator('.menu.side-menu');
  assert.deepEqual(await m.locator('.mi:not(.head) .ml').allInnerTexts(), ['New thread in group', 'Rename', 'Archive group']);
  await m.locator('.gsw[aria-label="cyan"]').click(); await settle(p, 200);
  assert.equal(await S(p, () => window.__skein.S.groups.find(g => g.id === 'etl').color), 'cyan');
  await p.locator('#side .g-d[data-group="etl"]').dblclick(); await settle(p, 100);
  await p.locator('#side .sidebar-name-input').fill('TOML migration'); await keys(p, 'Enter'); await settle(p, 200);
  assert.equal(await S(p, () => window.__skein.S.groups.find(g => g.id === 'etl').name), 'TOML migration');
  await p.locator('#side .g-d[data-group="etl"]').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'a'); await settle(p, 300);
  assert.equal(await S(p, () => window.__skein.S.groups.some(g => g.id === 'etl')), false, 'the group goes');
  assert.equal(await S(p, () => window.__skein.S.threads.find(t => t.id === 't7').archived), true, 'its threads are archived');
  await p.locator('.toast button', { hasText: 'Undo' }).click(); await settle(p, 400);
  assert.equal(await S(p, () => window.__skein.S.threads.find(t => t.id === 't7').archived), false);
  assert.equal(await S(p, () => window.__skein.S.groups.find(g => g.name === 'TOML migration')?.color), 'cyan', 'Undo brings the group back as it was');
});

test('groups: a thread goes into a new group from its menu, and its tab takes the colour', async p => {
  await groupsView(p);
  await row(p, 't4').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'g'); await settle(p, 200);
  await p.locator('.menu .mi', { hasText: 'New group' }).click(); await settle(p, 300);
  const g = await S(p, () => window.__skein.S.threads.find(t => t.id === 't4').group);
  assert.ok(g, 'in a group');
  await keys(p, 'Enter'); await settle(p, 200);
  await row(p, 't4').click(); await settle(p, 300);
  assert.ok(await p.locator('.tab.grp.on').count(), 'its tab carries the group colour');
});

test('thread tools: start_thread and message_thread are steps with the thread chip; a reply\'s thread links are live pills', async p => {
  await groupsView(p);
  await row(p, 'g0').click(); await settle(p, 600);
  const pane = p.locator('.pane.focus');
  assert.deepEqual(await pane.locator('.prose .tchip:not(.plain) .tt').allInnerTexts().then(x => x.slice(0, 4)), ['Thread store and groups', 'Groups view in the sidebar', 'Skein MCP server', 'Thread chips in replies']);
  await pane.getByText('Worked for 48s').click(); await settle(p, 300);
  assert.ok(await pane.getByText(/^Started 4 threads, read 1 file, used a tool, thought/).count(), 'the run sums them up');
  assert.equal(await pane.locator('.m-from .tchip .tt').first().innerText(), 'Thread store and groups', 'a message from another thread names it');
  assert.equal(await pane.locator('.prose .tchip:not(.plain)', { hasText: 'Skein MCP server' }).first().locator('.thread-state').count(), 1, 'a pill shows the thread\'s state (needs you)');
  assert.ok(await pane.locator('.qrow .qfrom .tchip', { hasText: 'Group menus' }).count(), 'a queued message names its sender');
  await pane.locator('.prose .tchip', { hasText: 'Skein MCP server' }).first().click(); await settle(p, 500);
  assert.equal(await S(p, () => { const w = window.__skein.S.workspaces.find(x => x.id === window.__skein.S.wid); return JSON.stringify(w.tree).includes('"thread":"g3"'); }), true, 'a row opens its thread');
  assert.ok(await p.locator('.pane.focus .origin-line .tchip', { hasText: 'Coordinate thread groups' }).count(), 'the child says who started it');
});

test('layout tools: get_layout reads the tree, set_layout splits it and refuses a stale version', async p => {
  await groupsView(p);
  const got = await S(p, () => window.__skein.layout('get'));
  assert.ok(got.version && got.tree.pane);
  const tree = { split: 'row', ratio: 0.5, a: got.tree, b: { pane: 'new', active: 0, tabs: [{ kind: 'thread', thread: 't3', view: 'chat' }] } };
  const after = await S(p, a => window.__skein.layout('set', a.tree, a.v), { tree, v: got.version });
  assert.equal(after.tree.split, 'row');
  assert.equal(after.tree.b.tabs[0].thread, 't3');
  const stale = await S(p, a => window.__skein.layout('set', a.tree, a.v).then(() => 'applied', e => e.message), { tree: got.tree, v: got.version });
  assert.match(stale, /changed since you read it/);
});

test('layout tools: a workspace by name: get lists the others by name, set with a new name makes one, switch brings it up', async p => {
  await groupsView(p);
  const got = await S(p, () => window.__skein.layout('get'));
  assert.equal(got.onScreen, true);
  assert.ok(Array.isArray(got.others), 'the other workspaces, by name only');
  const tree = { split: 'row', ratio: 0.5, a: { pane: 'x', active: 0, tabs: [{ page: '~/projects/skein/dash.html' }] }, b: { pane: 'y', active: 0, tabs: [{ kind: 'thread', thread: 'g1' }, { kind: 'thread', thread: 'g2' }] } };
  const made = await S(p, t => window.__skein.layout('set', t, undefined, { workspace: 'Skein: thread groups' }), tree);
  assert.equal(made.workspace, 'Skein: thread groups');
  assert.equal(made.onScreen, false, 'made in the background');
  assert.equal((await S(p, () => window.__skein.layout('get'))).others.includes('Skein: thread groups'), true);
  const read = await S(p, () => window.__skein.layout('get', undefined, undefined, { workspace: 'skein: THREAD groups' }));
  assert.equal(read.tree.b.tabs.length, 2, 'read by name, any case');
  assert.match(await S(p, () => window.__skein.layout('get', undefined, undefined, { workspace: 'Nope' }).then(() => '', e => e.message)), /No workspace "Nope"\. Workspaces: /);
  const one = { pane: 'z', active: 0, tabs: [{ kind: 'thread', thread: 'g1' }] };
  const moved = await S(p, a => window.__skein.layout('set', a.t, a.v, { workspace: 'Skein: thread groups', switch: true }), { t: one, v: read.version });
  assert.equal(moved.onScreen, true, 'switch brings it to the front');
  assert.equal(await S(p, () => window.__skein.S.workspaces.find(w => w.id === window.__skein.S.wid).name), 'Skein: thread groups');
});

test('groups: typing a name no group has offers to create it, with the thread in it', async p => {
  await groupsView(p);
  await row(p, 't4').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'g'); await settle(p, 200);
  await p.keyboard.type('Release prep'); await settle(p, 200);
  assert.deepEqual(await p.locator('.menu .mi').allInnerTexts(), ['Create group “Release prep”']);
  await keys(p, 'Enter'); await settle(p, 300);
  assert.equal(await S(p, () => { const S = window.__skein.S; return S.groups.find(g => g.id === S.threads.find(t => t.id === 't4').group)?.name; }), 'Release prep');
  await row(p, 't5').click({ button: 'right' }); await settle(p, 200);
  await keys(p, 'g'); await settle(p, 200);
  await p.keyboard.type('release'); await settle(p, 200);
  assert.deepEqual(await p.locator('.menu .mi').allInnerTexts(), ['Release prep', 'Create group “release”'], 'a part match lists the group and still offers a new one');
});

test('thread pills in a reply: the reader\'s cursor takes the whole pill, steps over it, and enter opens its thread', async p => {
  await groupsView(p);
  await row(p, 'g0').click(); await settle(p, 400);
  await p.locator('.m-asst p', { hasText: 'Four threads are running' }).last().click(); await settle(p, 200);
  const on = () => p.evaluate(() => document.querySelector('.tchip.rowcur')?.dataset.thread ?? null);
  const char = () => p.evaluate(() => { const r = [...(CSS.highlights.get('vcur') || [])][0]; return r ? r.toString() : null; });
  await keys(p, 'j'); await settle(p, 150);
  assert.equal(await on(), 'g1', 'j lands on the first pill, the whole of it');
  assert.equal(await char(), null, 'no character cursor inside it');
  await keys(p, 'l'); await settle(p, 100);
  assert.equal(await on(), null);
  assert.equal(await char(), 'g', 'l steps over the pill to the text after it ("goes first")');
  await keys(p, 'b'); await settle(p, 100);
  assert.equal(await on(), 'g1', 'b comes back onto the pill');
  await keys(p, 'Enter'); await settle(p, 400);
  assert.match(await p.locator('.tab.on').first().innerText(), /Thread store and groups/, 'enter opens the thread');
});

test('a From line is its pill: k from the message lands on the whole pill, and enter opens the sender', async p => {
  await groupsView(p);
  await row(p, 'g0').click(); await settle(p, 400);
  await p.locator('.m-user', { hasText: 'Thread store is in' }).first().getByText(/keeps machine/).click(); await settle(p, 200);
  const on = () => p.evaluate(() => document.querySelector('.m-from .tchip.rowcur')?.dataset.thread ?? null);
  for (let i = 0; i < 6 && !(await on()); i++) { await keys(p, 'k'); await settle(p, 80); }
  assert.equal(await on(), 'g1', 'k reaches the From pill, the whole of it');
  assert.equal(await p.locator('.m-from .tchip.plain').count(), 0, 'drawn as a pill, as in replies');
  await keys(p, 'Enter'); await settle(p, 400);
  assert.match(await p.locator('.tab.on').first().innerText(), /Thread store and groups/, 'enter opens the sender');
});

test('a batch of thread messages in the queue: one row with the senders, o opens it, x drops one, m merges, M splits', async p => {
  await groupsView(p);
  await row(p, 'g0').click(); await settle(p, 500);
  const pane = p.locator('.pane.focus'), rows = pane.locator('.qrow');
  const txt = () => rows.evaluateAll(rs => rs.map(r => r.querySelector('.qtext, .qcount').innerText));
  assert.deepEqual(await txt(), ['Group menus are in: rename, colour and archive with Undo. Ready for a look.', 'Then check the sidebar on Windows', '2 messages']);
  assert.deepEqual(await rows.nth(2).locator('.qfrom .tt').allInnerTexts(), ['Thread store and groups', 'Skein MCP server'], 'the batch shows who sent it');
  await pane.locator('.compw .cm-content').last().click(); await keys(p, 'Escape'); await settle(p, 100);
  await keys(p, 'k'); await settle(p, 100);
  await keys(p, 'o'); await settle(p, 200);
  assert.equal(await pane.locator('.qpart').count(), 2, 'o opens it into its messages');
  await keys(p, 'j'); await keys(p, 'j'); await settle(p, 100);
  assert.equal(await pane.locator('.qpart.cur .tt').innerText(), 'Skein MCP server', 'j steps through them');
  await keys(p, 'x'); await settle(p, 300);
  assert.equal(await rows.nth(2).locator('.qtext').innerText(), 'Store migration is merged; archived threads kept their groups.', 'x drops that one; one left is a plain thread message');
  // m: only thread messages merge, never into the user's own
  await keys(p, 'm'); await settle(p, 200);
  assert.equal(await rows.count(), 3, 'not into your message');
  await keys(p, 'K'); await settle(p, 200);
  await keys(p, 'm'); await settle(p, 300);
  assert.deepEqual(await txt(), ['2 messages', 'Then check the sidebar on Windows']);
  await keys(p, 'M'); await settle(p, 400);
  assert.deepEqual(await txt(), ['Group menus are in: rename, colour and archive with Undo. Ready for a look.', 'Store migration is merged; archived threads kept their groups.', 'Then check the sidebar on Windows'], 'M splits it back, in its place');
});

test('annotate a page: v picks with j / k or f hints, Add to Chat quotes the element as a chip, and the element stays lit while the chip waits', async p => {
  await groupsView(p);
  await row(p, 'g0').click(); await settle(p, 400);
  const html = '<!doctype html><html><head><title>Ann</title></head><body><h1 id="t">Release notes</h1><p class="lead">One paragraph of words.</p><button class="go">Ship it</button></body></html>';
  await S(p, h => window.__skein.api.fs.write('local', '~/projects/skein/ann.html', h), html);
  const got = await S(p, () => window.__skein.layout('get'));
  await S(p, a => window.__skein.layout('set', a.tree, a.v), { tree: { split: 'row', ratio: 0.5, a: got.tree, b: { pane: 'pg', active: 0, tabs: [{ page: '~/projects/skein/ann.html' }] } }, v: got.version });
  let fr;
  for (let i = 0; i < 50 && !fr; i++) { fr = p.frames().find(f => f.url().includes('/ann.html')); if (!fr) await p.waitForTimeout(100); }
  await fr.waitForSelector('button.go');
  await p.locator('.tab', { hasText: 'Ann' }).click(); await settle(p, 200);
  const mode = () => p.locator('.sb-mode, [data-mode]').first().innerText().catch(() => '');
  await keys(p, 'v'); await settle(p, 200);
  const cur = () => fr.evaluate(() => { const b = document.querySelector('skein-annotate')?.shadowRoot?.querySelector('.cur'); const t = document.querySelector('skein-annotate')?.shadowRoot?.querySelector('.tag'); return b ? t.textContent + (b.classList.contains('on') ? ' picked' : '') : null; });
  await fr.waitForFunction(() => document.querySelector('skein-annotate')?.shadowRoot?.querySelector('.cur'));
  assert.equal(await cur(), 'h1', 'v outlines the first element in view');
  await keys(p, 'j'); await keys(p, 'j'); await settle(p, 150);
  assert.equal(await cur(), 'button.go', 'j steps through the page\'s elements');
  await keys(p, 'k'); await settle(p, 150);
  assert.equal(await cur(), 'p.lead');
  // f: hints, a letter picks
  await keys(p, 'f'); await settle(p, 150);
  assert.deepEqual(await fr.evaluate(() => [...document.querySelector('skein-annotate').shadowRoot.querySelectorAll('.h')].map(h => h.textContent)), ['a', 's', 'd']);
  await keys(p, 'd'); await settle(p, 250);
  assert.equal(await cur(), 'button.go picked', 'a hint\'s letter picks it');
  const bar = p.locator('.seltb');
  await bar.waitFor();
  assert.equal(await bar.locator('.cam').getAttribute('aria-pressed'), 'true', 'the camera is on by default');
  await bar.getByText('Add to Chat').click(); await settle(p, 400);
  const chip = await S(p, () => [...document.querySelectorAll('.pane .compw .cm-content')].map(e => e.textContent).join('|'));
  assert.match(chip, /“Ship it \(button\.go/, 'the element is a chip in the thread\'s composer');
  await fr.waitForFunction(() => document.querySelector('skein-annotate')?.shadowRoot?.querySelectorAll('.mk').length === 1, null, { timeout: 3000 });
  assert.equal(await fr.evaluate(() => document.querySelector('skein-annotate').shadowRoot.querySelectorAll('.cur').length), 0, 'annotating ended');
  // the chip gone (its ×), the element is no longer lit
  const comp = p.locator('.pane.focus .compw .cm-content').last();
  const cb = await comp.boundingBox();
  await p.mouse.move(cb.x + 40, cb.y + cb.height / 2); await settle(p, 150);
  await p.locator('.tokx').click(); await settle(p, 300);
  assert.equal((await comp.textContent()).trim(), '');
  await fr.waitForFunction(() => !document.querySelector('skein-annotate')?.shadowRoot?.querySelectorAll('.mk').length, null, { timeout: 3000 });
});

test('page bridge: the group dashboard from the skein-pages skill opens as a Page tab named by its title, lists its files, PRs and threads by state, follows renames, and a row opens its thread', async p => {
  const src = (await import('node:fs')).readFileSync('src/core/skein/skill.ts', 'utf8');
  const html = /export const DASHBOARD = String\.raw`([\s\S]*?)`;\n/.exec(src)[1].replace('__GROUP__', 'Skein: thread groups');
  await groupsView(p);
  await S(p, h => window.__skein.api.fs.write('local', '~/projects/skein/dash.html', h), html);
  await S(p, () => window.__skein.api.fs.write('local', '~/projects/skein/dashboard-data.js', 'window.DASHBOARD = { files: [{ machine: "local", path: "~/projects/skein/notes/spec.md" }, { machine: "linux", path: "/home/me/report.md" }] };'));
  const got = await S(p, () => window.__skein.layout('get'));
  const tree = { split: 'row', ratio: 0.5, a: got.tree, b: { pane: 'new', active: 0, tabs: [{ page: '~/projects/skein/dash.html' }] } };
  await S(p, a => window.__skein.layout('set', a.tree, a.v), { tree, v: got.version });
  assert.ok(await p.locator('.page-v').count(), 'a Page tab: the page alone, no file bar');
  assert.equal(await p.locator('.file-v').count(), 0);
  let fr;
  for (let i = 0; i < 50 && !fr; i++) { fr = p.frames().find(f => f.url().includes('/dash.html')); if (!fr) await p.waitForTimeout(100); }
  assert.ok(fr, 'the preview loads');
  await fr.waitForFunction(() => document.querySelectorAll('.row').length >= 4 && document.querySelector('skein-thread')?.shadowRoot?.querySelector('.t'), null, { timeout: 5000 });
  assert.equal(await fr.locator('#name').innerText(), 'Skein: thread groups');
  const heads = await fr.locator('.head').allInnerTexts();
  assert.ok(heads.some(h => /^Needs you · 1/.test(h)) && heads.some(h => /^Running/.test(h)), 'threads by state: ' + heads.join(' | '));
  await p.waitForFunction(() => [...document.querySelectorAll('.tab')].some(t => t.textContent.includes('Skein: thread groups')), null, { timeout: 3000 });
  // the files its data file lists, as links; the group's open PRs from Skein (not the merged one), each once
  await fr.waitForFunction(() => document.querySelectorAll('.flink').length === 2 && document.querySelectorAll('.prrow').length, null, { timeout: 4000 });
  assert.deepEqual(await fr.locator('.flink').allTextContents(), ['spec.md', 'report.mdlinux'], 'file links, a remote one with its machine');
  assert.deepEqual(await fr.locator('.prrow .n').allInnerTexts(), ['#226', '#224'], 'open and draft PRs, newest first');
  assert.ok(await fr.locator('.prrow.open .ck .ring').count() && await fr.locator('.prrow.draft .ck.bad').count(), 'checks: running, failed');
  assert.equal(await fr.locator('.prrow skein-thread').count(), 0, 'no thread on a PR row');
  // a thread's row: its title, its PRs as pills (one PR on two threads), and what it asks when it needs you
  assert.deepEqual(await fr.locator('.row', { hasText: 'Thread store and groups' }).locator('.pr').allInnerTexts(), ['226']);
  assert.deepEqual(await fr.locator('.row', { hasText: 'Groups view in the sidebar' }).locator('.pr').allInnerTexts(), ['226']);
  assert.deepEqual(await fr.locator('.row', { hasText: 'Group colour tokens' }).locator('.pr.merged').allInnerTexts(), ['221'], 'a merged PR stays as its thread\'s pill');
  assert.equal(await fr.locator('.row', { hasText: 'Skein MCP server' }).locator('.ask').innerText(), 'Run this command: ssh -R 0:127.0.0.1:4977 linux');
  assert.equal(await fr.locator('.sum').count(), 0, 'no summaries');
  assert.equal(await fr.locator('#lead skein-thread').getAttribute('id'), 'g0', 'the lead thread\'s pill heads the page');
  const g1 = fr.locator('.row', { hasText: 'Thread store and groups' });
  assert.ok(await g1.count());
  assert.ok(await fr.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--skein-bg').trim()), 'the theme is on the page');
  // live: a renamed thread's pill follows
  await S(p, () => window.__skein.api.threads.update('g1', { title: 'Store, renamed' }));
  await fr.waitForFunction(() => [...document.querySelectorAll('.row .t')].some(e => e.textContent === 'Store, renamed'), null, { timeout: 3000 });
  await fr.locator('.row', { hasText: 'Store, renamed' }).click(); await settle(p, 400);
  assert.ok(await p.locator('.tab.on', { hasText: 'Store, renamed' }).count(), 'a row opens its thread');
  // links go as in a reply: click = default browser, a modifier click = a Browser tab beside, right-click = the link menu
  await fr.evaluate(() => { const d = document.createElement('p'); d.innerHTML = '<a id="w" href="https://example.com/">PR</a> <a id="th" href="skein://thread/g2">groups view</a>'; document.body.prepend(d); });
  const fire = (id, type, x = {}) => fr.evaluate(a => document.getElementById(a.id).dispatchEvent(new MouseEvent(a.type, { bubbles: true, cancelable: true, composed: true, clientX: 5, clientY: 5, ...a.x })), { id, type, x });   // the page sits under another tab now
  await fire('w', 'click'); await settle(p, 200);
  assert.deepEqual(await S(p, () => window.__external), ['https://example.com/'], 'a click opens the default browser');
  assert.ok(await fr.evaluate(() => !!document.getElementById('w')), 'and the page stays');
  await fire('w', 'contextmenu', { button: 2 }); await settle(p, 200);
  assert.deepEqual(await p.locator('.link-menu .mi .ml').allInnerTexts(), ['New tab', 'Default browser'], 'right-click: the link menu');
  await keys(p, 'Escape'); await settle(p, 100);
  await fire('w', 'click', { ctrlKey: true }); await settle(p, 400);
  assert.ok(await S(p, () => window.__skein.S.workspaces.some(w => JSON.stringify(w.tree).includes('"url":"https://example.com/"'))), 'a modifier click opens a Browser tab');
  await fire('th', 'click'); await settle(p, 400);
  assert.ok(await S(p, () => window.__skein.S.workspaces.some(w => JSON.stringify(w.tree).includes('"thread":"g2"'))), 'a skein://thread link opens the thread');
  // a file link opens a File tab, on its machine
  await fr.evaluate(() => document.querySelectorAll('.flink')[1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true })));
  await settle(p, 400);
  const tab = await S(p, () => (/\{[^{}]*"path":"report\.md"[^{}]*\}/.exec(JSON.stringify(window.__skein.S.workspaces)) || [''])[0]);
  assert.ok(/"kind":"file"/.test(tab) && /"machine":"linux"/.test(tab) && /"dir":"\/home\/me"/.test(tab), 'a skein://file link opens a File tab on its machine: ' + tab);
});

test('groups: the Groups heading\'s + makes a group named in place; J / K and a drag reorder groups', async p => {
  await groupsView(p);
  const names = () => p.locator('#side .g-d .gl').allInnerTexts();
  assert.deepEqual(await names(), ['Skein: thread groups', 'Trade ticker latency', 'ETL to TOML']);
  // J on a group moves it down
  await p.locator('#side .g-d[data-group="ticker"]').click(); await settle(p, 150);
  await p.evaluate(() => { window.__skein.S.sideCursor = 'fold:g:ticker'; });
  await keys(p, 'J'); await settle(p, 200);
  assert.deepEqual(await names(), ['Skein: thread groups', 'ETL to TOML', 'Trade ticker latency']);
  await keys(p, 'K'); await keys(p, 'K'); await settle(p, 200);
  assert.deepEqual(await names(), ['Trade ticker latency', 'Skein: thread groups', 'ETL to TOML']);
  // drag ETL above everything
  const src = await p.locator('#side .g-d[data-group="etl"]').boundingBox(), top = await p.locator('#side .g-d[data-group="ticker"]').boundingBox();
  await p.mouse.move(src.x + 40, src.y + src.height / 2); await p.mouse.down();
  await p.mouse.move(src.x + 40, src.y - 10, { steps: 4 }); await p.mouse.move(top.x + 40, top.y + 2, { steps: 8 }); await settle(p, 100);
  await p.mouse.up(); await settle(p, 300);
  assert.deepEqual(await names(), ['ETL to TOML', 'Trade ticker latency', 'Skein: thread groups']);
  // the heading's +
  await p.locator('#side .s-h', { hasText: 'Groups' }).hover();
  await p.locator('#side .s-h [aria-label="New group"]').click(); await settle(p, 300);
  assert.ok(await p.locator('#side .g-d .gl.editing input').count(), 'the new group is named in place, inside its pill');
  const w = () => p.locator('#side .g-d .gl.editing').evaluate(e => e.getBoundingClientRect().width);
  const w0 = await w();
  await p.keyboard.type('Release'); await settle(p, 100);
  const w1 = await w();
  assert.ok(w1 < w0, `the pill shrinks to the name (${w0} -> ${w1})`);
  await p.keyboard.type(' candidates'); await settle(p, 100);
  assert.ok(await w() > w1, 'and grows as it gets longer');
  for (let i = 0; i < 11; i++) await p.keyboard.press('Backspace');
  await keys(p, 'Enter'); await settle(p, 300);
  assert.deepEqual((await names()).slice(-1), ['Release']);
  // an empty group is deleted, not archived
  await p.locator('#side .g-d', { hasText: 'Release' }).click({ button: 'right' }); await settle(p, 200);
  assert.deepEqual((await p.locator('.menu.side-menu .mi:not(.head) .ml').allInnerTexts()).slice(-1), ['Delete group']);
  await keys(p, 'd'); await settle(p, 300);
  assert.equal((await names()).includes('Release'), false);
  assert.match(await p.locator('.toast').last().innerText(), /Deleted Release/);
});

// Josh, 2026-12-22: with Archived open, archiving a thread took the sidebar's cursor, and its scroll, down to it there;
// so did taking a thread out of its group, down to Ungrouped. The cursor stays where it was, on a neighbour.
const list = p => S(p, () => {
  const s = window.__skein.S, l = document.querySelector('#side .s-list'), c = l.querySelector('.row.cur')?.getBoundingClientRect(), r = l.getBoundingClientRect();
  return { cur: s.sideCursor, top: l.scrollTop, seen: !!c && c.top >= r.top - 1 && c.bottom <= r.bottom + 1 };
});
const stays = async (p, what, before, cur) => {
  await settle(p, 300);
  const s = await list(p);
  assert.ok(Math.abs(s.top - before) < 40, `${what}: the list stays put (${before} to ${s.top})`);
  assert.equal(s.cur, cur, `${what}: the cursor goes to the neighbour`);
  assert.ok(s.seen, `${what}: which is in view`);
};
const short = async (p, ids) => {
  await p.setViewportSize({ width: 1100, height: 420 });
  await S(p, async ids => {
    const { S, api } = window.__skein;
    S.collapsed = { ...S.collapsed, 'h:archived': false };
    for (const id of ids) await api.threads.update(id, { archived: true });
  }, ids);
  await settle(p, 300);
};
const archived = (p, id) => S(p, id => window.__skein.S.threads.find(t => t.id === id).archived, id);
const archiveButton = async (p, id) => { await row(p, id).hover(); await row(p, id).getByRole('button', { name: 'Archive thread' }).click(); };

test('sidebar: archiving leaves the list where it is, by click, menu and x', async p => {
  await groupsView(p);
  await short(p, ['t3', 't4']);
  await S(p, () => { window.__skein.S.sideFocus = false; });
  await row(p, 'g5').scrollIntoViewIfNeeded();
  let top = (await list(p)).top;
  // the click also gives the sidebar the keys
  const order = await p.locator('#side .grp[data-grp="skein"] .row').evaluateAll(els => els.map(e => e.dataset.thread));
  const leaf = order.filter(id => ['g1', 'g2', 'g5', 'g6', 'g7'].includes(id)), after = id => order[order.indexOf(id) + 1] ?? order[order.indexOf(id) - 1];
  await archiveButton(p, leaf[0]);
  assert.equal(await archived(p, leaf[0]), true);
  await stays(p, 'click', top, after(leaf[0]));
  // the cursor out of view, down in Archived, the keys in the panes: a click on Archive does not go to it
  await S(p, () => { window.__skein.S.sideFocus = false; window.__skein.S.sideCursor = 't4'; });
  await row(p, leaf[1]).scrollIntoViewIfNeeded(); top = (await list(p)).top;
  await archiveButton(p, leaf[1]);
  await stays(p, 'click, cursor elsewhere', top, after(leaf[1]));
  await row(p, leaf[2]).click({ button: 'right' }); await settle(p, 200);
  top = (await list(p)).top;
  await keys(p, 'a');
  await stays(p, 'menu', top, after(leaf[2]));
  // x, on the group's last thread: up, not on to the next heading
  await row(p, leaf[4]).click({ button: 'right' }); await settle(p, 200); await keys(p, 'Escape'); await settle(p, 200);
  top = (await list(p)).top;
  await keys(p, 'x');
  assert.equal(await archived(p, leaf[4]), true);
  await stays(p, 'x', top, leaf[3]);
});

test('sidebar: taking a thread out of its group leaves the list where it is; in another view its row keeps the cursor', async p => {
  await groupsView(p);
  await short(p, []);
  const out = async id => {
    await row(p, id).scrollIntoViewIfNeeded();
    await row(p, id).click({ button: 'right' }); await settle(p, 200);
    const top = (await list(p)).top;
    await keys(p, 'g'); await settle(p, 200);
    await p.locator('.menu .mi', { hasText: 'Remove from group' }).click(); await settle(p, 300);
    assert.equal(await S(p, id => window.__skein.S.threads.find(t => t.id === id).group ?? null, id), null, 'out of the group');
    return top;
  };
  const order = await p.locator('#side .grp[data-grp="skein"] .row').evaluateAll(els => els.map(e => e.dataset.thread)), i = order.indexOf('g2');
  let top = await out('g2');
  await stays(p, 'remove', top, order[i + 1] ?? order[i - 1]);
  await S(p, () => { window.__skein.S.settings.sideView = 'recent'; });
  await row(p, 'g6').click({ button: 'right' }); await settle(p, 200); await keys(p, 'Escape');
  top = await out('g6');
  await stays(p, 'recent', top, 'g6');
});
