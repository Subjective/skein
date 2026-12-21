// The app shell: palette, file search, command line, tabs and panes, tab drag, workspaces, the sidebar.
import { assert, keys, mode, mod, page, settle, test } from './harness.mjs';

const panes = p => p.locator('.pane[data-pane]:visible').count();
const tabsIn = p => p.$$eval('.pane[data-pane]', ps => ps.map(e => e.querySelectorAll('.tab').length));
const layers = p => p.evaluate(() => window.__skein.S.layers.length);
const ldr = (p, k) => keys(p, `Control+Space ${k}`);

test('palette opens in INSERT, filters, and esc esc closes it', async p => {
  await keys(p, `${mod}+k`);
  assert.equal(await layers(p), 1);
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('split');
  const list = await p.locator('.menu').first().innerText();
  assert.match(list, /Split right/);
  assert.doesNotMatch(list, /Workspaces|Settings/);
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'Escape');
  assert.equal(await layers(p), 0);
});

test('palette runs an action: split right', async p => {
  await keys(p, `${mod}+k`);
  await p.keyboard.type('split right');
  await keys(p, 'Enter');
  assert.equal(await panes(p), 2);
});

test('file search ranks by file name and opens a file tab', async p => {
  await keys(p, `${mod}+p`);
  await settle(p, 300);
  assert.equal(await layers(p), 1);
  await p.keyboard.type('readme');
  const list = (await p.locator('.menu').first().innerText()).trim();
  assert.match(list.split('\n').find(l => l.trim() && !/Search files/.test(l)) || '', /README/i, list);
  await keys(p, 'Enter');
  await settle(p, 200);
  const kinds = await p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); const all = []; const walk = n => n.type === 'pane' ? all.push(...n.tabs.map(t => t.kind)) : (walk(n.a), walk(n.b)); walk(w.tree); return all; });
  assert.ok(kinds.includes('file'), kinds.join(','));
});

test('file search shows each result\'s file-type icon', async p => {
  await keys(p, `${mod}+p`);
  await p.keyboard.type('readme');
  const row = p.locator('.menu.files .mi', { hasText: /README\.md/i }).first();
  await row.waitFor();
  assert.equal(await row.locator('svg.fi').getAttribute('data-icon'), 'readme', 'README.md gets the readme icon, not a text badge');
  assert.ok(await row.locator('svg.fi path').count(), 'the icon is drawn inline');
});

test('file search opens at once while a slow folder is still being listed, then fills in', async p => {
  // a big repo, a slow disk or SSH: the walk takes seconds; the popup must not wait for it
  await p.evaluate(() => { const fs = window.__skein.api.fs, f = fs.find; fs.find = (m, d) => new Promise(r => setTimeout(() => r(f(m, d)), 1500)); });
  await p.locator('#side').getByText('Tidy PowerShell profile', { exact: true }).first().click();   // a folder not indexed yet
  await p.waitForTimeout(450);
  const t0 = Date.now();
  await keys(p, `${mod}+p`);
  await p.locator('.menu.files').waitFor({ timeout: 400 });
  assert.ok(Date.now() - t0 < 400, 'opened before the listing finished');
  await p.keyboard.type('readme');
  await p.locator('.menu.files .mi', { hasText: /README/i }).first().waitFor({ timeout: 4000 });
});

test('command line lists commands and runs one', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type(':');
  await settle(p);
  assert.equal(await layers(p), 1);
  await p.keyboard.type('vsplit');
  await keys(p, 'Enter');
  assert.equal(await panes(p), 2);
});

/** Two tabs in the pane: the launcher becomes a shell, then ldr n adds a launcher. */
async function twoTabs(p) {
  await p.locator('.pane .card', { hasText: 'Shell' }).click();
  await ldr(p, 'n');
}

test('leader keys: new tab, split, zoom, close', async p => {
  await ldr(p, 'n');
  assert.deepEqual(await tabsIn(p), [2], 'ldr n opens another launcher, even from a launcher');
  await ldr(p, 'v');
  assert.equal(await panes(p), 2);
  await ldr(p, 'z');
  assert.equal(await panes(p), 1, 'zoom shows one pane');
  await ldr(p, 'z');
  assert.equal(await panes(p), 2);
  await ldr(p, 'q');
  assert.equal(await panes(p), 1);
  await ldr(p, 'c');
  assert.deepEqual(await tabsIn(p), [1], 'ldr c closes the tab');
});

test('splitting, zooming and closing panes keep the other tabs mounted (a chat keeps its scroll, nothing loads again)', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  const chat = p.locator('.pane.focus .chat').first();
  await chat.waitFor(); await settle(p);
  await chat.evaluate(e => { e.__kept = true; });
  const kept = () => p.evaluate(() => [...document.querySelectorAll('.chat')].some(e => e.__kept));
  await ldr(p, 'v'); assert.equal(await panes(p), 2); assert.ok(await kept(), 'split right');
  await ldr(p, 's'); assert.equal(await panes(p), 3); assert.ok(await kept(), 'split below');
  await ldr(p, 'z'); assert.equal(await panes(p), 1); assert.ok(await kept(), 'zoom');
  await ldr(p, 'z'); assert.equal(await panes(p), 3);
  await ldr(p, 'q'); await ldr(p, 'q'); assert.equal(await panes(p), 1); assert.ok(await kept(), 'closing the others');
});

test('a hidden tab holds still while other tabs work, and catches up when it shows again', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  const first = p.locator('.pane.focus .keep.on .chat');
  await first.waitFor(); await settle(p);
  const tab = await p.locator('.pane.focus .tab.on').getAttribute('data-id');
  await p.locator('#side').getByText('Profile slow orders query', { exact: true }).first().click();
  await p.locator('.pane.focus .keep.on .chat').waitFor();
  const hidden = p.locator(`.pane.focus .body .keep:not(.on) .chat`);
  const words = 'In the app the reply streams in here';
  await p.evaluate(() => window.__skein.api.chat.send('t1', { text: 'while hidden' }));
  await p.waitForFunction(() => window.__skein.S.threads.find(t => t.id === 't1')?.status === 'unread', null, { timeout: 8000 });
  await settle(p, 300);
  assert.ok(!(await hidden.innerText().catch(() => '')).includes(words), 'the hidden chat was not drawn again');
  await p.locator(`.pane.focus .tab[data-id="${tab}"]`).click();
  await settle(p);
  assert.ok((await p.locator('.pane.focus .keep.on .chat').innerText()).includes(words), 'shown again, it has the reply');
});

test('Windows caption buttons: only the pane in the top right corner leaves room for them', async p => {
  await p.evaluate(() => { document.documentElement.dataset.os = 'win'; });
  await ldr(p, 'v'); await ldr(p, 's'); await settle(p);
  const pads = await p.$$eval('.pane[data-pane] > .tb', bs => bs.map(b => { const r = b.getBoundingClientRect(); return { right: Math.round(innerWidth - r.right), top: Math.round(r.top), pad: getComputedStyle(b).paddingRight }; }));
  const corner = pads.filter(x => x.pad === '144px');
  assert.equal(corner.length, 1, JSON.stringify(pads));
  assert.ok(pads.every(x => x.pad === '144px' ? x.right === Math.min(...pads.map(y => y.right)) && x.top === Math.min(...pads.map(y => y.top)) : true), JSON.stringify(pads));
});

test('keyboard sheet opens with ? and closes with esc', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type('?');
  await settle(p);
  assert.equal(await layers(p), 1);
  assert.ok(await p.locator('text=Split right').first().isVisible());
  await keys(p, 'Escape');
  assert.equal(await layers(p), 0);
});

async function drag(p, from, to) {
  const a = await from.boundingBox();
  await p.mouse.move(a.x + 20, a.y + 10); await p.mouse.down();
  await p.mouse.move(a.x + 60, a.y + 60, { steps: 5 });
  await p.mouse.move(to.x, to.y, { steps: 10 });
  await p.mouse.up(); await settle(p, 250);
}

test('tab drag: edge splits, tab bar moves back, outside pops out', async p => {
  await twoTabs(p);
  const pane = await p.locator('.pane').first().boundingBox();
  await drag(p, p.locator('.pane .tab').first(), { x: pane.x + pane.width - 30, y: pane.y + pane.height / 2 });
  assert.deepEqual(await tabsIn(p), [1, 1]);
  const bar = await p.locator('.pane .tabs').first().boundingBox();
  await drag(p, p.locator('.pane').nth(1).locator('.tab').first(), { x: bar.x + bar.width - 10, y: bar.y + bar.height / 2 });
  assert.deepEqual(await tabsIn(p), [2]);
  await drag(p, p.locator('.pane .tab').first(), { x: 60, y: 400 });
  assert.equal(await p.locator('.peek').count(), 1);
});

test('tab drag: over its own pane where nothing changes, no preview and the tab snaps back', async p => {
  // hold a drag at a point and report what is drawn, then let go
  const hold = async (from, to) => {
    const a = await from.boundingBox();
    await p.mouse.move(a.x + 20, a.y + 10); await p.mouse.down();
    await p.mouse.move(a.x + 60, a.y + 60, { steps: 5 });
    await p.mouse.move(to.x, to.y, { steps: 10 });
    const drawn = await p.locator('body > .drop').count();
    await p.mouse.up(); await settle(p, 250);
    return drawn;
  };
  await twoTabs(p);
  let pane = await p.locator('.pane').first().boundingBox();
  const mid = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 };
  // the middle of its own pane: it would join the pane it is already in
  assert.equal(await hold(p.locator('.pane .tab').first(), mid), 0, 'no whole-pane preview');
  assert.deepEqual(await tabsIn(p), [2]);
  // an edge of its own pane still splits while the pane has other tabs
  assert.equal(await hold(p.locator('.pane .tab').first(), { x: pane.x + pane.width - 30, y: mid.y }), 1);
  assert.deepEqual(await tabsIn(p), [1, 1]);
  // a pane's only tab over its own pane, edge or middle: nothing drawn, and it neither splits nor pops out
  pane = await p.locator('.pane').first().boundingBox();
  for (const at of [{ x: pane.x + 30, y: pane.y + pane.height / 2 }, { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 }]) {
    assert.equal(await hold(p.locator('.pane').first().locator('.tab').first(), at), 0);
    assert.deepEqual(await tabsIn(p), [1, 1]);
    assert.equal(await p.locator('.peek').count(), 0);
  }
  assert.equal(await p.locator('.tab.ghost, .tab.lift').count(), 0, 'nothing left behind');
});

test('workspaces: create, ctrl-` back and forth', async p => {
  await ldr(p, 'v');
  await ldr(p, 'w');
  await p.keyboard.type('review');
  await keys(p, 'Enter');
  assert.equal(await panes(p), 1);
  await keys(p, 'Control+Backquote');
  assert.equal(await panes(p), 2);
  await keys(p, 'Control+Backquote');
  assert.equal(await panes(p), 1);
  assert.match(await p.locator('#status').innerText(), /review/);
});

// Josh, 2026-12-18: ctrl-tab steps tabs most recently used first, as VS Code does; workspaces moved to ctrl-`.
test('tabs: ctrl-tab goes to the last tab used, across panes; held, it walks further back', async p => {
  const cur = () => p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); const walk = n => n.type === 'pane' ? [n] : [...walk(n.a), ...walk(n.b)]; return walk(w.tree).find(x => x.id === w.focus).active; });
  const t0 = await cur();
  await ldr(p, 'n'); await keys(p, 'Escape'); const t1 = await cur();
  await ldr(p, 'n'); await keys(p, 'Escape'); const t2 = await cur();
  await keys(p, 'Shift+H Shift+H'); await settle(p, 200);
  assert.equal(await cur(), t0);                      // used: t0, t1, t2
  await keys(p, 'Control+Tab');
  assert.equal(await cur(), t1, 'a tap flips to the last tab');
  await keys(p, 'Control+Tab');
  assert.equal(await cur(), t0, 'and back');
  // held: the popup lists the tabs most recent first; tab again walks back, letting go of ctrl picks
  await p.keyboard.down('Control'); await p.keyboard.press('Tab'); await settle(p, 150);
  const rows = p.locator('.menu.tabsw .mi');
  assert.equal(await rows.count(), 3);
  assert.match(await rows.nth(1).getAttribute('class'), /\bsel\b/, 'the first press is on the last tab used');
  await p.keyboard.press('Tab'); await settle(p, 100);
  await p.keyboard.up('Control'); await settle(p, 200);
  assert.equal(await layers(p), 0);
  assert.equal(await cur(), t2, 'two steps back');   // used: t2, t0, t1
  // shift walks forward from the end
  await keys(p, 'Control+Shift+Tab');
  assert.equal(await cur(), t1, 'ctrl-shift-tab: the least recent');
  // across panes: a split takes focus, ctrl-tab goes back to the other pane's tab
  await ldr(p, 'v'); await keys(p, 'Escape'); await settle(p, 200);
  const pane = () => p.evaluate(() => { const S = window.__skein.S; return S.workspaces.find(x => x.id === S.wid).focus; });
  const split = await pane();
  await keys(p, 'Control+Tab'); await settle(p, 150);
  assert.notEqual(await pane(), split);
  assert.equal(await cur(), t1);
});

test('sidebar: leader h focuses it, j moves, esc returns to the panes', async p => {
  await ldr(p, 'h');
  assert.equal(await p.evaluate(() => window.__skein.S.sideFocus), true);
  await keys(p, 'j j');
  assert.ok(await p.evaluate(() => window.__skein.S.sideCursor));
  await keys(p, 'Escape');
  assert.equal(await p.evaluate(() => window.__skein.S.sideFocus), false);
});

// Josh, 2026-12-02: in a long sidebar G and gg moved the cursor but not the list. G lands on the Archived heading
// and gg on New thread (above the scrolling list); neither scrolled, and one g already jumped to the top.
test('sidebar: G and gg go to the last and first row and scroll the list to them', async p => {
  await p.setViewportSize({ width: 1100, height: 420 });
  await p.evaluate(() => window.__skein.api.threads.update('t4', { archived: true }));
  await p.waitForFunction(() => window.__skein.S.threads.find(t => t.id === 't4').archived); await settle(p, 200);
  const st = () => p.evaluate(() => {
    const l = document.querySelector('#side .s-list'), c = l.querySelector('.cur')?.getBoundingClientRect(), r = l.getBoundingClientRect();
    return { cur: window.__skein.S.sideCursor, top: l.scrollTop, max: l.scrollHeight - l.clientHeight, seen: !!c && c.top >= r.top - 1 && c.bottom <= r.bottom + 1 };
  });
  assert.ok((await st()).max > 40, 'the sample list overflows a short window');
  await ldr(p, 'h');
  await keys(p, 'G'); await settle(p, 150);
  let s = await st();
  assert.equal(s.cur, 'fold:h:archived', 'G: the last row');
  assert.ok(s.seen && s.top >= s.max - 1, `G scrolls to the end (${s.top} of ${s.max})`);
  await keys(p, 'k k'); await settle(p, 100);
  const before = (await st()).cur;
  await keys(p, 'g'); await settle(p, 100);
  assert.equal((await st()).cur, before, 'one g waits for the second');
  await keys(p, 'g'); await settle(p, 150);
  s = await st();
  assert.equal(s.cur, 'new', 'gg: New thread');
  assert.equal(s.top, 0, 'gg scrolls the list back to the top');
  await keys(p, 'G'); await settle(p, 100);
  await keys(p, 'g j'); await settle(p, 100);
  assert.equal((await st()).cur, 'fold:h:archived', 'g then another key forgets the g (j stops at the end)');
  await keys(p, 'l'); await settle(p, 400); await keys(p, 'G'); await settle(p, 150);   // Archived opened: G goes to its last thread
  s = await st();
  assert.ok(s.cur === 't4' && s.seen && s.top >= s.max - 1, `G reaches the archived thread at the end (${s.cur})`);
});

test('sidebar: enter on a thread opens it', async p => {
  await ldr(p, 'h');
  for (let i = 0; i < 12; i++) {
    const cur = await p.evaluate(() => window.__skein.S.sideCursor);
    if (cur && cur !== 'new' && !cur.startsWith('fold:')) break;
    await keys(p, 'j');
  }
  const id = await p.evaluate(() => window.__skein.S.sideCursor);
  await keys(p, 'Enter');
  await settle(p, 300);
  const open = await p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); const all = []; const walk = n => n.type === 'pane' ? all.push(...n.tabs.map(t => t.thread)) : (walk(n.a), walk(n.b)); walk(w.tree); return all; });
  assert.ok(open.includes(id), `${id} not in ${open}`);
});

// Josh, 2026-12-02: a sidebar thread loaded into the focused thread's tab. It now goes to its open tab (any pane),
// else opens as a new tab in the focused pane; a blank new-tab page still becomes the thread.
test('sidebar: a thread opens as its own tab, an open one comes to the front, by click and by enter', async p => {
  const S = () => p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); const ps = []; const walk = n => n.type === 'pane' ? ps.push(n) : (walk(n.a), walk(n.b)); walk(w.tree);
    return { focus: ps.findIndex(x => x.id === w.focus), panes: ps.map(x => ({ tabs: x.tabs.map(t => t.thread || t.kind), active: x.tabs.find(t => t.id === x.active)?.thread })) }; });
  const id = title => p.evaluate(t => window.__skein.S.threads.find(x => x.title === t).id, title);
  const row = title => p.locator('#side').getByText(title, { exact: true }).first();
  const a = await id('Fix session-restore race'), b = await id('Add timestamps to chat rows');
  await row('Fix session-restore race').click(); await settle(p, 450);
  let s = await S();
  assert.deepEqual(s.panes[0].tabs, [a], 'the blank new-tab page becomes the first thread');
  await row('Add timestamps to chat rows').click(); await settle(p, 450);
  s = await S();
  assert.deepEqual(s.panes[0].tabs, [a, b], 'a second thread opens beside it, the first keeps its tab');
  assert.equal(s.panes[0].active, b);
  await row('Fix session-restore race').click(); await settle(p, 450);
  s = await S();
  assert.deepEqual(s.panes[0].tabs, [a, b], 'an open thread is not opened twice');
  assert.equal(s.panes[0].active, a, 'its tab comes to the front');
  // in another pane: a split focused on a third thread; enter on the first thread's row goes back to the left pane
  await row('Tidy PowerShell profile').click({ modifiers: ['Shift'] }); await settle(p, 300);
  s = await S();
  assert.equal(s.panes.length, 2, 'a modifier click still splits'); assert.equal(s.focus, 1);
  await ldr(p, 'h'); await settle(p, 100);
  for (let i = 0; i < 30 && (await p.evaluate(() => window.__skein.S.sideCursor)) !== a; i++) await keys(p, 'j');
  await keys(p, 'Enter'); await settle(p, 300);
  s = await S();
  assert.equal(s.focus, 0, 'enter goes to the pane holding the thread');
  assert.equal(s.panes[0].active, a);
  assert.deepEqual(s.panes.map(x => x.tabs.length), [2, 1], 'enter opened no new tab');
});

// ---------- mockup parity: the keyboard sheet, workspaces, : line, palette, pane search, machines ----------
const vimrc = p => p.evaluate(() => window.__skein.S.settings.vimrc);
const field = p => p.locator('.menu .m-s input').inputValue();

test('keyboard sheet: j moves, enter then leader and a key writes an nnoremap line, x resets it', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type('?');
  await p.locator('.keys2').waitFor();
  assert.match(await p.locator('.keys2 header').innerText(), /Keyboard/);
  await keys(p, 'j j j j j');   // past the five Find rows
  assert.match(await p.locator('.k-row.cur').innerText(), /Split right/);
  await keys(p, 'Enter');
  assert.match(await p.locator('.k-row.cur .kk.cap').innerText(), /press a key/);
  await keys(p, 'Control+Space');
  assert.match(await p.locator('.k-row.cur .kk.cap').innerText(), /ldr/);
  await keys(p, 'y');
  await p.waitForFunction(() => /nnoremap <leader>y :vsplit<CR>/.test(window.__skein.S.settings.vimrc));
  assert.match(await p.locator('.k-row.cur .kk.set').innerText(), /ldr\s*y/);
  assert.equal(await panes(p), 1, 'the captured keys did not run anything');
  await keys(p, 'x');
  await p.waitForFunction(() => !/:vsplit<CR>/.test(window.__skein.S.settings.vimrc));
  await keys(p, 'Escape');
  assert.equal(await layers(p), 0);
  assert.doesNotMatch(await vimrc(p), /vsplit/);
});

test('keyboard sheet: the vimrc button opens the vimrc in the file view', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type('?');
  await p.locator('.keys2 .btn', { hasText: 'vimrc' }).click();
  await p.locator('.pane.focus .file-v .cm-editor').waitFor();
  assert.equal(await p.evaluate(() => window.__skein.S.workspaces.find(w => w.id === window.__skein.S.wid).tree.tabs?.find(t => t.path === 'vimrc')?.kind), 'file');
  assert.match(await p.locator('.pane.focus .file-v .crumbs').innerText(), /skein\s*vimrc/);
  assert.equal(await p.locator('.pane.focus .file-v .crumb[data-d=""]').getAttribute('title').then(t => t.split(' · ')[0]), '~/.config/skein');
  assert.equal(await p.evaluate(() => window.__skein.cm('.pane.focus .file-v').text), await vimrc(p), 'it shows the vimrc');
});

test('vimrc: edits apply on save, not as you type; the tab shows them unsaved until then', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type('?');
  await p.locator('.keys2 .btn', { hasText: 'vimrc' }).click();
  await p.locator('.pane.focus .file-v .cm-editor').waitFor();
  await settle(p, 200);
  await keys(p, 'G o');
  await p.keyboard.type('nnoremap T :vsplit<CR>');
  await keys(p, 'Escape');
  await settle(p, 600);
  assert.doesNotMatch(await vimrc(p), /nnoremap T/, 'typing does not apply it');
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 1, 'the tab says it is unsaved');
  await keys(p, `${mod}+s`);
  await p.waitForFunction(() => /nnoremap T :vsplit<CR>/.test(window.__skein.S.settings.vimrc));
  assert.equal(await p.locator('.pane.focus .tab.on.dirty').count(), 0, 'saved');
  assert.match(await p.locator('.toast').last().innerText(), /Saved vimrc/);
  // a line Skein cannot read is named when it saves
  await keys(p, 'o');
  await p.keyboard.type('set nu');
  await keys(p, 'Escape');
  await keys(p, `${mod}+s`);
  await p.locator('.toast', { hasText: /Ignored/ }).waitFor();
  // the keyboard sheet's rebinding shows in the open vimrc
  await keys(p, 'u');
  await keys(p, `${mod}+s`);
  await p.waitForFunction(() => !/set nu/.test(window.__skein.S.settings.vimrc));
  await keys(p, ':');
  await p.locator('.menu.cmd').waitFor();
  await p.keyboard.type('keys');
  await keys(p, 'Enter');
  await p.locator('.keys2').waitFor();
  await keys(p, 'j j j j j Enter Control+Space y');
  await p.waitForFunction(() => /nnoremap <leader>y :vsplit<CR>/.test(window.__skein.S.settings.vimrc));
  await keys(p, 'Escape');
  await p.waitForFunction(() => /<leader>y/.test(window.__skein.cm('.file-v').text));
});

test('workspaces menu: anchored above the status bar, walks a path with tab and h', async p => {
  await ldr(p, 'w');
  await p.locator('.menu.ws.dirs').waitFor();
  assert.equal(await p.locator('.scrim').count(), 0, 'not modal');
  const list = await p.locator('.menu.ws').innerText();
  assert.match(list, /Workspaces/); assert.match(list, /Recent folders/); assert.match(list, /Browse/); assert.match(list, /Add a machine/);
  await p.keyboard.type('linux:~/re');
  await p.locator('.menu .mi', { hasText: 'repo' }).first().waitFor();
  await keys(p, 'Tab');
  await settle(p, 200);
  assert.equal(await field(p), 'linux:~/repo/');
  assert.match(await p.locator('.menu .mi.head').first().innerText(), /linux · ~\/repo\//);
  await keys(p, 'Escape h');
  assert.equal(await field(p), 'linux:~/');
});

test('workspaces menu: New workspace “name”, r renames, d closes', async p => {
  await ldr(p, 'w');
  await p.keyboard.type('review');
  assert.match(await p.locator('.menu .mi.sel').innerText(), /New workspace “review”/);
  await keys(p, 'Enter');
  assert.match(await p.locator('#status .wsb').innerText(), /review/);
  await ldr(p, 'w');
  await keys(p, 'Escape');
  assert.match(await p.locator('.menu .mi.sel').innerText(), /review/);
  await keys(p, 'r');
  await p.keyboard.type(' two');
  await keys(p, 'Enter');
  assert.match(await p.locator('#status .wsb').innerText(), /review two/);
  await p.locator('.menu.ws').waitFor();
  await keys(p, 'Escape');
  await keys(p, 'd');
  await settle(p, 150);
  assert.equal(await p.evaluate(() => window.__skein.S.workspaces.length), 1);
  assert.doesNotMatch(await p.locator('#status .wsb').innerText(), /review/);
});

test('workspaces menu: the only workspace can still be renamed from the status bar', async p => {
  assert.equal(await p.evaluate(() => window.__skein.S.workspaces.length), 1);
  await p.locator('#status .wsb').click();
  await p.locator('.menu.ws').waitFor();
  const row = p.locator('.menu.ws .mi', { has: p.locator('.wact') }).first();
  await row.hover();
  assert.equal(await row.locator('.wact button[aria-label="Rename"]').count(), 1, 'rename shown');
  assert.equal(await row.locator('.wact button[aria-label="Close workspace"]').count(), 0, 'the last workspace cannot close');
  await row.locator('.wact button[aria-label="Rename"]').dispatchEvent('mousedown');
  await p.keyboard.type(' one');
  await keys(p, 'Enter');
  assert.match(await p.locator('#status .wsb').innerText(), / one/);
  await p.locator('.menu.ws').waitFor();
  await keys(p, 'Escape r');
  await p.keyboard.press('Control+a');
  await p.keyboard.type('solo');
  await keys(p, 'Enter');
  assert.match(await p.locator('#status .wsb').innerText(), /^solo/);
  await p.locator('.menu.ws').waitFor();
  await keys(p, 'Escape d');
  await settle(p, 150);
  assert.equal(await p.evaluate(() => window.__skein.S.workspaces.length), 1, 'd keeps the last workspace');
});

test('command line: docked above the status bar, prefix match, arguments', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type(':');
  await p.locator('.menu.cmd').waitFor();
  assert.equal(await p.locator('.scrim').count(), 0, 'not modal');
  await p.keyboard.type('vs');
  assert.deepEqual(await p.locator('.menu.cmd .mi .ml').allInnerTexts(), ['vsplit', 'vshell']);
  await keys(p, 'Escape Escape');
  await p.keyboard.type(':');
  await p.keyboard.type('workspace notes');
  await keys(p, 'Enter');
  assert.match(await p.locator('#status .wsb').innerText(), /notes/);
  await keys(p, 'Escape');
  await p.keyboard.type(':');
  await p.keyboard.type('new linux ~/repo/x');
  await keys(p, 'Enter');
  assert.equal(await panes(p), 2);
  const t = await p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); const f = n => n.type === 'pane' ? (n.id === w.focus ? n : null) : f(n.a) || f(n.b); const g = f(w.tree); return g.tabs.find(x => x.id === g.active); });
  assert.equal(t.machine, 'linux'); assert.equal(t.dir, '~/repo/x');
});

test('palette: no key hints, thread status and project, the mockup actions', async p => {
  await keys(p, `${mod}+k`);
  assert.equal(await p.locator('.menu.pal kbd').count(), 0);
  const row = p.locator('.menu.pal .mi', { hasText: 'Fix session-restore race' });
  assert.match(await row.locator('.mh').innerText(), /^This PC · skein$/);
  assert.equal(await row.locator('.spin').count(), 1);
  const list = await p.locator('.menu.pal').innerText();
  for (const a of ['Show thread as chat / terminal', 'Open changes beside', 'Machines', 'Keyboard shortcuts']) assert.match(list, new RegExp(a.replace(/[/]/g, '\\/')));
});

test('on a Mac, cmd-shift-a opens the pane dropdown from the chat and the composer; cmd-b toggles the sidebar', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane.focus .chat').waitFor();
  await keys(p, 'Meta+Shift+a');
  await p.locator('.menu', { hasText: 'Explore' }).waitFor();
  assert.equal(await p.locator('.menu .m-s input').getAttribute('placeholder'), 'Search this thread');
  await keys(p, 'Escape');
  await p.locator('.pane.focus .comp').click(); await keys(p, 'Meta+Shift+a');
  await p.locator('.menu', { hasText: 'Explore' }).waitFor();
  await keys(p, 'Escape');
  const shown = () => p.locator('#side').evaluate(e => e.getBoundingClientRect().width > 40);
  assert.ok(await shown());
  await keys(p, 'Meta+b'); await settle(p, 400); assert.ok(!await shown(), 'cmd-b hides the sidebar');
  await keys(p, 'Meta+b'); await settle(p, 400); assert.ok(await shown(), 'and shows it again');
}, { os: 'mac' });

test('pane search: mod-shift-a drops from the pane chevron with tabs, side chats, subagents and tools; the rest by typing', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane.focus .chat').waitFor();
  await keys(p, `${mod}+Shift+a`);
  await p.locator('.menu', { hasText: 'Explore' }).waitFor();
  assert.equal(await p.locator('.scrim').count(), 0, 'not modal');
  assert.equal(await p.locator('.menu .m-s input').getAttribute('placeholder'), 'Search this thread');
  assert.deepEqual(await p.locator('.menu .mi.head').allInnerTexts(), ['Tabs', 'Side chats', 'Subagents', 'Open'], 'no Pane group until you type');
  // the thread is listed once, as the current tab, with the check and no status beside it
  const curRow = p.locator('.menu .mi:not(.head)', { hasText: 'Fix session-restore race' });
  assert.equal(await curRow.count(), 1);
  assert.equal(await curRow.locator('.spin').count(), 0);
  // the section says side chat or subagent: no hint text; running subagents first
  const chat = p.locator('.menu .mi', { hasText: 'Why not a mutex here?' });
  assert.equal(await chat.locator('.mh').count() ? (await chat.locator('.mh').innerText()).trim() : '', '');
  const rows = await p.locator('.menu .mi').allInnerTexts();
  assert.deepEqual(rows.slice(rows.indexOf('Subagents') + 1, rows.indexOf('Open')), ['Test runner', 'Explore', 'Review']);
  for (const a of ['side chat', 'subagent', 'Split right', 'Close pane']) assert.doesNotMatch(await p.locator('.menu').innerText(), new RegExp(a));
  // Changes opens beside; from this pane it stays under Open, once, and picking it again goes to that tab
  await p.keyboard.type('changes'); await keys(p, 'Enter'); await settle(p, 300);
  const n = await panes(p);
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane.focus .chat').waitFor();
  await keys(p, `${mod}+Shift+a`);
  await p.locator('.menu', { hasText: 'Explore' }).waitFor();
  const r2 = await p.locator('.menu .mi').allInnerTexts();
  assert.equal(r2.filter(r => r === 'Changes').length, 1);
  assert.ok(r2.indexOf('Changes') > r2.indexOf('Open'));
  // typing finds the other panes' tabs and the pane actions
  await p.keyboard.type('c');
  assert.match(await p.locator('.menu').innerText(), /Other panes/);
  await keys(p, 'Backspace');
  await p.keyboard.type('split right');
  assert.match(await p.locator('.menu').innerText(), /Pane/);
  await keys(p, 'Enter');
  assert.equal(await panes(p), n + 1);
});

test('pane search: past four side chats the rest fold into "N more"; enter or l unfolds, typing searches them all', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane.focus .chat').waitFor();
  await p.evaluate(async () => {
    const { S, api } = window.__skein; const th = S.threads.find(t => t.title === 'Fix session-restore race');
    for (const title of ['Side one', 'Side two', 'Side three', 'Side four', 'Side five']) {
      const sc = await api.threads.create({ harness: th.harness, machine: th.machine, dir: th.dir, view: 'chat', side: true, parent: { id: th.id } });
      await api.threads.update(sc.id, { title, named: true }); await new Promise(r => setTimeout(r, 5));
    }
  });
  await settle(p, 300);
  const sides = async () => { const r = await p.locator('.menu .mi').allInnerTexts(); return r.slice(r.indexOf('Side chats') + 1, r.indexOf('Subagents')); };
  await keys(p, `${mod}+Shift+a`);
  await p.locator('.menu', { hasText: 'Explore' }).waitFor();
  let l = await sides();
  assert.equal(l.length, 5); assert.equal(l[4], '2 more');
  // NORMAL, onto "2 more", l unfolds in place
  await keys(p, 'Escape');
  for (let i = 0; i < 5; i++) await keys(p, 'j');
  assert.equal((await p.locator('.menu .mi.sel').innerText()).trim(), '2 more');
  await keys(p, 'l'); await settle(p, 200);
  l = await sides();
  assert.equal(l.length, 6); assert.ok(!l.includes('2 more'));
  await keys(p, 'Escape'); await keys(p, 'Escape');
  // typing searches the folded ones too
  await keys(p, `${mod}+Shift+a`);
  await p.locator('.menu', { hasText: 'Explore' }).waitFor();
  await p.keyboard.type('side');
  assert.equal((await p.locator('.menu .mi').allInnerTexts()).filter(x => /^Side (one|two|three|four|five)$/.test(x)).length, 5);
});

test('pane search: popped-up side chats and subagents keep their groups with the popup mark; docked ones are tabs', async p => {
  const home = async () => { await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click(); await p.locator('.pane.focus .chat').first().waitFor(); };
  const drop = async () => { await keys(p, `${mod}+Shift+a`); await p.locator('.menu', { hasText: 'Review' }).waitFor(); return p.locator('.menu .mi').allInnerTexts(); };
  await home();
  for (const name of ['Explore', 'Why not a mutex here?']) { await drop(); await p.locator('.menu .mi', { hasText: name }).click(); await settle(p, 400); }
  // from the side chat popup: it has the check, Explore the popup mark, Review (closed) nothing
  let rows = await drop();
  const at = n => rows.findIndex(r => r.startsWith(n));
  assert.ok(at('Why not a mutex here?') > rows.indexOf('Side chats') && at('Explore') > rows.indexOf('Subagents'), 'popups are not tabs');
  for (const n of ['Explore', 'Why not a mutex here?']) assert.equal(rows.filter(r => r.startsWith(n)).length, 1, n);
  assert.equal(await p.locator('.menu .mi', { hasText: 'Why not a mutex here?' }).locator('.i-check').count(), 1, 'current');
  assert.equal(await p.locator('.menu .mi', { hasText: 'Explore' }).locator('.mr .i-popout').count(), 1, 'popup mark');
  assert.equal(await p.locator('.menu .mi', { hasText: 'Review' }).locator('.mr svg').count(), 0, 'closed: no mark');
  await keys(p, 'Escape');
  // docked, the side chat is a tab of this pane: listed under Tabs and no longer under Side chats
  const pop = p.locator('section.peek', { has: p.locator('.tb .pt', { hasText: 'Why not a mutex here?' }) }).locator('.tb [aria-label="Close"]');
  await pop.click({ modifiers: ['Alt'] }); await settle(p, 400);
  await home();
  rows = await drop();
  const i = rows.findIndex(r => r.startsWith('Why not a mutex here?'));
  assert.ok(i > rows.indexOf('Tabs') && (rows.indexOf('Side chats') < 0 || i < rows.indexOf('Side chats')), JSON.stringify(rows));
  assert.equal(rows.filter(r => r.startsWith('Why not a mutex here?')).length, 1);
});

test('pane search: a shell opened from the thread keeps it; its dropdown shows the thread', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane.focus .chat').first().waitFor();
  await keys(p, `${mod}+Shift+a`); await p.locator('.menu', { hasText: 'Explore' }).waitFor();
  await p.locator('.menu .mi', { hasText: /^Shell$/ }).click(); await settle(p, 300);
  await p.locator('.pane.focus .term-host').waitFor();
  await keys(p, `${mod}+Shift+a`);
  await p.locator('.menu', { hasText: 'Explore' }).waitFor();
  assert.equal(await p.locator('.menu .m-s input').getAttribute('placeholder'), 'Search this thread');
  assert.equal(await p.locator('.menu .mi.sel', { hasText: /zsh|bash|PowerShell/ }).count(), 1, 'the shell is the current tab');
});

test('duplicate tabs: a second shell is numbered; the new-tab page goes to the folder\'s open Changes', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane.focus .chat').waitFor();
  for (let n = 0; n < 2; n++) { await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click(); await p.locator('.pane.focus .chat').waitFor(); await keys(p, `${mod}+Shift+a`); await p.locator('.menu', { hasText: 'Explore' }).waitFor(); await p.locator('.menu .mi', { hasText: /^Shell$/ }).click(); await settle(p, 300); }
  const names = (await p.locator('.pane.focus .tab .t').allInnerTexts()).filter(t => /^(zsh|bash|PowerShell)/.test(t));
  assert.equal(names.length, 2, JSON.stringify(await p.locator('.tab .t').allInnerTexts())); assert.equal(names[1], names[0] + ' 2');
  // Changes opens beside; a new tab in this pane asked for Changes goes there and closes
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click(); await p.locator('.pane.focus .chat').waitFor();
  await keys(p, `${mod}+Shift+a`); await p.locator('.menu', { hasText: 'Explore' }).waitFor(); await p.keyboard.type('changes'); await keys(p, 'Enter'); await settle(p, 300);
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane.focus .chat').waitFor();
  await p.locator('.pane.focus [aria-label="New tab"]').click();
  await p.locator('.pane.focus .newp').waitFor();
  await p.locator('.pane.focus .newp button.card', { hasText: 'Changes' }).click(); await settle(p, 300);
  assert.equal(await p.locator('.tab', { hasText: 'Changes' }).count(), 1, 'one Changes');
  assert.equal(await p.locator('.tab', { hasText: 'Changes' }).evaluate(e => e.closest('.pane').classList.contains('focus')), true, 'and it is in front');
  assert.equal(await p.locator('.newp').count(), 0, 'the new tab closed');
  // a browser is one more page, like a shell: Browser stays under Open and each pick adds one
  for (let n = 0; n < 2; n++) { await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click(); await p.locator('.pane.focus .chat').first().waitFor(); await keys(p, `${mod}+Shift+a`); await p.locator('.menu', { hasText: 'Explore' }).waitFor(); await p.locator('.menu .mi', { hasText: /^Browser$/ }).click(); await settle(p, 300); }
  assert.equal(await p.locator('.tab .i-globe').count(), 2, 'two browser tabs');
});

test('machines popover: machines with marks, picking one opens a new thread there', async p => {
  await p.locator('#side .mbtn').click();
  await p.locator('.menu.mach').waitFor();
  assert.match(await p.locator('.menu.mach').innerText(), /Add SSH host/);
  // the link's dot sits beside the name; the harness marks line up in one column, local and remote alike
  assert.ok(await p.locator('.menu.mach .mi .ml .dot').count() > 0, 'dots beside the names');
  assert.equal(await p.locator('.menu.mach .mi .mr .dot').count(), 0, 'no dot among the marks');
  const cols = await p.locator('.menu.mach .mi .mr').evaluateAll(rs => rs.filter(r => r.querySelector('.has')).map(r => [...r.querySelectorAll('.has')].map(h => Math.round(h.getBoundingClientRect().left)).join(',')));
  assert.ok(cols.length > 1 && cols.every(c => c === cols[0]), `marks aligned: ${cols.join(' | ')}`);
  await p.locator('.menu.mach .mi', { hasText: 'linux' }).click();
  await settle(p, 150);
  const t = await p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); const g = w.tree; return g.tabs.find(x => x.id === g.active); });
  assert.equal(t.kind, 'new'); assert.equal(t.machine, 'linux');
});

test('sidebar: the edge drags to resize, open threads are tinted', async p => {
  const h = await p.locator('#side > .rsz').boundingBox();
  const w0 = (await p.locator('#side').boundingBox()).width;
  await p.mouse.move(h.x + 3, h.y + 200); await p.mouse.down();
  await p.mouse.move(h.x + 83, h.y + 200, { steps: 5 }); await p.mouse.up();
  const w1 = (await p.locator('#side').boundingBox()).width;
  assert.ok(Math.abs(w1 - w0 - 80) < 4, `${w0} -> ${w1}`);
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('#side .row.vis').first().waitFor();
});

// Josh, 2026-11-22: the sidebar's edge showed a thick grey bar, a split's divider a thin blue line. Every resize
// edge is one component now (ui/resize.tsx): same hairline, line, delay, cursor and hit area.
test('resize edges: the sidebar, the file tree and both split dividers look and behave the same', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await settle(p, 450);
  await keys(p, 'Escape'); await p.keyboard.type(':'); await p.keyboard.type('filesview'); await keys(p, 'Enter');
  await p.locator('.pane.focus .files-v .ptree').getByText('README.md', { exact: true }).click();
  await p.locator('.pane.focus .file-v').waitFor();
  if (!(await p.locator('.pane.focus .ctree').count())) await p.locator('.pane.focus .file-v').getByRole('button', { name: 'Project files' }).click();
  const edges = { sidebar: '#side > .rsz', tree: '.file-v .rsz', across: '.panes > .rsz.x', down: '.panes > .rsz.y' };
  const look = sel => p.locator(sel).first().evaluate(e => {
    const s = getComputedStyle(e), b = getComputedStyle(e, '::before'), a = getComputedStyle(e, '::after'), r = e.getBoundingClientRect();
    const across = r.width === 1;
    return { cursor: s.cursor, rest: s.backgroundColor, line: a.backgroundColor, lineW: across ? a.width : a.height, hit: across ? b.width : b.height, opacity: a.opacity, thick: across ? r.width : r.height, on: e.classList.contains('on') };
  });
  const seen = {};
  for (const [name, sel] of Object.entries(edges)) {
    if (name === 'across') {   // split after the tree is checked: a narrow pane hides its tree
      await keys(p, 'Escape'); await p.keyboard.type(':'); await p.keyboard.type('vsplit'); await keys(p, 'Enter');
      await keys(p, 'Escape'); await p.keyboard.type(':'); await p.keyboard.type('split'); await keys(p, 'Enter');
    }
    const h = p.locator(sel).first(), r = await h.boundingBox(), x = r.x + r.width / 2, y = r.y + Math.min(r.height / 2, 200);
    await p.mouse.move(640, 790); await settle(p, 250);
    const rest = await look(sel);
    assert.equal(rest.opacity, '0', `${name}: no line at rest`);
    assert.equal(rest.thick, 1, `${name}: a 1px hairline`);
    await p.mouse.move(r.width === 1 ? x + 4 : x, r.width === 1 ? y : y + 4);   // the edge of the hit area
    await settle(p, 40);
    assert.equal((await look(sel)).opacity, '0', `${name}: passing over it does not flash the line`);
    await settle(p, 400);
    const hover = await look(sel);
    assert.equal(hover.opacity, '1', `${name}: the line shows on hover`);
    await p.mouse.down(); await p.mouse.move(x, y, { steps: 2 });
    assert.ok((await look(sel)).on, `${name}: held while dragging`);
    await p.mouse.up(); await settle(p, 60);
    assert.ok(!(await look(sel)).on, `${name}: let go`);
    seen[name] = { ...hover, cursor: hover.cursor };
  }
  const { sidebar, tree, across, down } = seen, same = o => JSON.stringify({ rest: o.rest, line: o.line, lineW: o.lineW, hit: o.hit });
  for (const [name, o] of Object.entries({ tree, across, down })) assert.equal(same(o), same(sidebar), `${name} matches the sidebar's edge`);
  assert.equal(await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--blue').trim() !== ''), true);
  assert.deepEqual([sidebar.cursor, tree.cursor, across.cursor, down.cursor], ['col-resize', 'col-resize', 'col-resize', 'row-resize']);
});

test('resize edges: double-click puts the sidebar back to its default width', async p => {
  const side = () => p.locator('#side').boundingBox().then(b => Math.round(b.width));
  const w0 = await side(), h = await p.locator('#side > .rsz').boundingBox();
  await p.mouse.move(h.x, h.y + 200); await p.mouse.down(); await p.mouse.move(h.x + 60, h.y + 200, { steps: 3 }); await p.mouse.up();
  assert.equal(await side(), w0 + 60);
  await p.mouse.dblclick(h.x + 60, h.y + 200);
  assert.equal(await side(), w0, 'back to the default');
  assert.equal(await p.evaluate(() => localStorage.getItem('skein.sidebarWidth')), null, 'the kept width is forgotten');
});

test('toasts: one at a time, names in bold', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type(':');
  await p.keyboard.type('new nowhere');
  await keys(p, 'Enter');
  await p.locator('.toast b', { hasText: 'nowhere' }).waitFor();
  await keys(p, 'Escape');
  await p.keyboard.type(':');
  await p.keyboard.type('tabclose');
  await keys(p, 'Enter');
  await keys(p, 'Escape');
  await p.keyboard.type(':');
  await p.keyboard.type('5');
  await keys(p, 'Enter');
  await keys(p, 'Escape');
  await p.evaluate(() => window.__skein.api.app.setSettings({}));
  await p.keyboard.type(':');
  await p.keyboard.type('new elsewhere');
  await keys(p, 'Enter');
  await settle(p, 50);
  assert.equal(await p.locator('.toast').count(), 1);
  assert.match(await p.locator('.toast').innerText(), /elsewhere/);
});

test('settings: General has On launch, Appearance has the theme, the vimrc row shows its path', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type(':');
  await p.keyboard.type('settings');
  await keys(p, 'Enter');
  await p.locator('.settings').waitFor();
  assert.deepEqual(await p.locator('.settings-nav button').allInnerTexts(), ['General', 'Appearance', 'Vim', 'Notifications', 'Machines']);
  await p.locator('.s-row', { hasText: 'On launch' }).getByText('Start empty').click();
  await p.waitForFunction(() => window.__skein.S.settings.launch === 'empty');
  await p.locator('.settings-nav button', { hasText: 'Notifications' }).click();
  assert.match(await p.locator('.s-body').innerText(), /Notify me/);
  await p.locator('.settings-nav button', { hasText: 'Vim' }).click();
  assert.match(await p.locator('.s-row', { hasText: 'vimrc' }).innerText(), /~\/\.config\/skein\/vimrc/);
  await p.evaluate(() => window.__skein.api.app.setSettings({ launch: 'restore' }));
});

test('sidebar: a machine\'s + lists known folders and Browse, and browsing walks the machine', async p => {
  await p.locator('#side .s-h', { hasText: 'linux' }).hover();
  await p.locator('#side .s-h', { hasText: 'linux' }).getByRole('button', { name: 'Add a project on linux' }).click();
  await p.locator('.menu.dirs').waitFor();
  assert.match(await p.locator('.menu.dirs').innerText(), /Browse/);
  await p.locator('.menu.dirs .mi', { hasText: '~/' }).last().click();
  await settle(p, 200);
  assert.equal(await field(p), '~/');
  await p.locator('.menu.dirs .mi', { hasText: 'scratch' }).first().waitFor();
});

// ---------- wave 2: leader layer, app NORMAL keys, menus, sidebar ----------
const tree = p => p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); return JSON.parse(JSON.stringify(w.tree)); });

test('leader: ctrl-w arms it in NORMAL, r rotates, + and - resize stacked panes', async p => {
  await keys(p, 'Escape');
  await keys(p, 'Control+w v');
  assert.equal(await panes(p), 2);
  assert.equal((await tree(p)).dir, 'row');
  await ldr(p, 'r');
  assert.equal((await tree(p)).dir, 'col');
  const r0 = (await tree(p)).ratio;
  await ldr(p, '+');
  assert.notEqual((await tree(p)).ratio, r0);
});

test('leader: o focuses each popup then the panes, d docks it', async p => {
  await twoTabs(p);
  await ldr(p, 'f');
  const pf = () => p.evaluate(() => { const S = window.__skein.S; return S.workspaces.find(x => x.id === S.wid).pf; });
  assert.ok(await pf());
  await ldr(p, 'o');
  assert.equal(await pf(), null);
  await ldr(p, 'o');
  assert.ok(await pf());
  await ldr(p, 'd');
  assert.equal(await p.locator('.peek').count(), 0);
  assert.deepEqual(await tabsIn(p), [2]);
});

test('app NORMAL: g v switches chat and terminal', async p => {
  // an idle thread: while a turn runs, the composer's second esc arms stop instead (esc esc)
  await p.locator('#side').getByText('Tidy PowerShell profile', { exact: true }).first().click();
  await p.locator('.pane .chat').first().waitFor();
  await keys(p, 'Escape Escape');   // composer NORMAL, then app NORMAL
  const view = () => p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); return w.tree.tabs.find(t => t.id === w.tree.active).view; });
  const v0 = await view();
  await keys(p, 'g v');
  assert.notEqual(await view(), v0);
});

test('/ is always a search where you are: the chat text from app NORMAL, the threads in the sidebar; never the palette', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane .chat').first().waitFor();
  await p.waitForTimeout(450);
  await keys(p, 'Escape Escape');   // composer NORMAL, then app NORMAL
  await p.keyboard.press('/');
  const q = p.locator('.menu .pfx', { hasText: '/' });
  await q.waitFor();
  assert.equal(await p.locator('.menu.pal').count(), 0, 'no palette');
  await keys(p, 'Escape Escape');
  await ldr(p, 'h');   // the leftmost pane's left is the sidebar
  assert.equal(await p.evaluate(() => window.__skein.S.sideFocus), true, 'sidebar has the keys');
  await p.keyboard.press('/');
  await p.locator('.menu.side-q').waitFor();
  await p.keyboard.type('queue');
  assert.match(await p.locator('.menu.side-q').innerText(), /Refactor queue worker/);
  await keys(p, 'Enter');
  assert.equal(await p.evaluate(() => window.__skein.S.threads.find(t => t.id === window.__skein.S.sideCursor)?.title), 'Refactor queue worker', 'cursor on the pick');
});

test('menus: tab picks like enter, space picks and stays open', async p => {
  await keys(p, 'Escape');
  await p.keyboard.type(':');
  await p.keyboard.type('vspl');
  await keys(p, 'Tab');
  assert.equal(await panes(p), 2);
  await p.locator('#side .mbtn').click();
  await p.locator('.menu.mach').waitFor();
  await keys(p, 'Space');
  assert.equal(await p.locator('.menu.mach').count(), 1, 'space keeps it open');
});

test('sidebar: a click gives it the keys, one Organize button, Archived is always there', async p => {
  await p.locator('#side .s-h', { hasText: 'Pinned' }).click();
  assert.equal(await p.evaluate(() => window.__skein.S.sideFocus), true);
  await keys(p, 'j');
  assert.ok(await p.evaluate(() => window.__skein.S.sideCursor));
  await p.locator('.pane').first().click({ position: { x: 300, y: 300 } });
  assert.equal(await p.evaluate(() => window.__skein.S.sideFocus), false);
  assert.equal(await p.locator('#side .s-top button[aria-label="Organize"]').count(), 1);
  assert.equal(await p.locator('#side .s-h', { hasText: 'Archived' }).count(), 1);
});

test('sidebar: Archived is a section heading like the rest: folded at first, reached and opened with the keys', async p => {
  await p.evaluate(() => window.__skein.api.threads.update('t4', { archived: true }));
  await p.waitForFunction(() => window.__skein.S.threads.find(t => t.id === 't4').archived); await settle(p);
  const head = p.locator('#side .s-h', { hasText: 'Archived' });
  assert.match(await head.getAttribute('class'), /\bshut\b/, 'folded at first');
  const look = e => { const c = getComputedStyle(e); return [c.paddingLeft, c.fontSize, c.color, c.height].join(); };
  assert.equal(await head.evaluate(look), await p.locator('#side .s-h').first().evaluate(look), 'styled like the other headings');
  assert.equal(await head.evaluate(e => e.firstElementChild.textContent), 'Archived', 'the label leads, the chevron trails');
  await head.click(); await settle(p);
  await keys(p, 'G');
  assert.equal(await p.evaluate(() => window.__skein.S.sideCursor), 't4', 'G reaches the archived thread once it is open');
  await keys(p, 'h');
  assert.equal(await p.evaluate(() => window.__skein.S.sideCursor), 'fold:h:archived', 'h goes up to its heading');
  await keys(p, 'h');
  assert.match(await head.getAttribute('class'), /\bshut\b/, 'h again folds it');
  await keys(p, 'l');
  assert.doesNotMatch(await head.getAttribute('class'), /\bshut\b/, 'l opens it');
});

test('new thread: machine and folder menus open above their chips; the folder is the shared folder field', async p => {
  const chipM = p.locator('.pane.focus .newp .chip[title="Machine"]'), chipD = p.locator('.pane.focus .newp .chip[title="Directory"]');
  await chipM.click();
  const mm = p.locator('.menu').last(); await mm.waitFor();
  const [cb, mb] = [await chipM.boundingBox(), await mm.boundingBox()];
  assert.ok(mb.y + mb.height <= cb.y + 1, 'machine menu above its chip');
  assert.equal(Math.round(mb.width), 280);
  assert.match(await mm.innerText(), /Add SSH host/);
  // a machine that knows the folder keeps it
  await keys(p, 'Escape');
  await chipD.click(); await p.locator('.menu.dirs .mi', { hasText: 'skein' }).first().click(); await settle(p);
  await p.evaluate(() => { const S = window.__skein.S; S.projects = { ...S.projects, linux: ['~/projects/skein'] }; });
  await chipM.click();
  await p.locator('.menu .mi', { hasText: 'linux' }).click(); await settle(p);
  assert.match(await chipD.innerText(), /skein/);
  await chipD.click();
  const dm = p.locator('.menu.dirs'); await dm.waitFor();
  const [db, fb] = [await chipD.boundingBox(), await dm.boundingBox()];
  assert.ok(fb.y + fb.height <= db.y + 1, 'folder menu above its chip');
  assert.equal(Math.round(fb.width), 360);
  assert.equal(await dm.locator('input').getAttribute('placeholder'), 'Folder or path on linux');
  assert.match(await dm.innerText(), /Recent folders[\s\S]*trade-ticker[\s\S]*Browse/);
  await dm.locator('.mi', { hasText: 'etl-config' }).click(); await settle(p);
  assert.match(await chipD.innerText(), /etl-config/);
});

test('new thread: a machine without the harness switches it and names the model', async p => {
  await p.locator('.pane.focus .newp .chip[title="Machine"]').click();
  await p.locator('.menu .mi', { hasText: 'build-07' }).click(); await settle(p);
  assert.match(await p.locator('.toast').last().innerText(), /build-07 has only Codex\. Switched to GPT-6\.2 Sol/);
  assert.match(await p.locator('.pane.focus .newp .chip[title="Directory"]').innerText(), /ci/);   // its known folder
});

test('sidebar: dragging a project shows its folder and name under the pointer', async p => {
  const row = p.locator('#side .s-d[data-machine=local]').first();
  const a = await row.boundingBox();
  await p.mouse.move(a.x + 30, a.y + a.height / 2); await p.mouse.down();
  await p.mouse.move(a.x + 40, a.y + 40, { steps: 5 });
  const pv = p.locator('body > .s-d.drag-preview');
  assert.equal(await pv.count(), 1);
  assert.equal(await pv.locator('.project-folder').count(), 1);
  assert.match(await pv.innerText(), /skein|dotfiles/);
  await p.mouse.up(); await settle(p);
  assert.equal(await pv.count(), 0);
});

test('tabs: alt-click x pops a tab out and the tab before it becomes active', async p => {
  await twoTabs(p);
  await p.locator('.pane.focus .card', { hasText: 'Shell' }).click();
  await ldr(p, 'n');
  const tabs = p.locator('.pane.focus .tab');
  assert.equal(await tabs.count(), 3);
  const ids = await p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); return w.tree.tabs.map(t => t.id); });
  await tabs.nth(1).click(); await settle(p);
  await tabs.nth(1).locator('.tx').click({ modifiers: ['Alt'] }); await settle(p);
  assert.equal(await p.locator('.peek').count(), 1);
  const active = await p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); return w.tree.active; });
  assert.equal(active, ids[0]);
});

test('app NORMAL: j moves the sidebar cursor without focusing the sidebar, o opens it', async p => {
  await p.locator('#side').getByText('Add timestamps to chat rows', { exact: true }).first().click();
  await p.locator('.pane .chat').first().waitFor();
  await keys(p, 'Escape Escape');
  const S = () => p.evaluate(() => { const S = window.__skein.S; return { cur: S.sideCursor, focus: S.sideFocus }; });
  await keys(p, 'j');
  const after = await S();
  assert.equal(after.focus, false);
  assert.notEqual(after.cur, 't3');
  assert.equal(await p.locator(`#side .row.cur[data-thread="${after.cur}"]`).count(), 1);
  await keys(p, 'o'); await settle(p, 300);
  const open = await p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); return w.tree.tabs.find(t => t.id === w.tree.active).thread; });
  assert.equal(open, after.cur);
});

test('palette: archived threads and side chats are listed too', async p => {
  await p.evaluate(() => { const S = window.__skein.S; S.threads.find(t => t.id === 't4').archived = true; });
  await keys(p, `${mod}+k`);
  const row = p.locator('.menu.pal .mi', { hasText: 'Tidy PowerShell profile' });
  assert.equal(await row.count(), 1);
  assert.match(await row.locator('.mh').innerText(), /archived/);
});

test('workspaces: switching clears the sidebar cursor', async p => {
  await ldr(p, 'h'); await keys(p, 'j j Escape');
  assert.ok(await p.evaluate(() => window.__skein.S.sideCursor));
  await ldr(p, 'w'); await p.keyboard.type('review'); await keys(p, 'Enter');
  assert.equal(await p.evaluate(() => window.__skein.S.sideCursor), null);
  await ldr(p, 'h'); await keys(p, 'j Escape');
  await keys(p, 'Control+Backquote');
  assert.equal(await p.evaluate(() => window.__skein.S.sideCursor), null);
});

test('sidebar: double-click renames a project and a thread in place; typed keys reach the field', async p => {
  await p.locator('#side').getByText('dotfiles', { exact: true }).dblclick();
  const inp = p.locator('#side .sidebar-name-input');
  await inp.waitFor();
  await p.keyboard.type('Xy');
  assert.equal(await inp.inputValue(), 'Xy', 'typing replaces the selected name');
  await p.keyboard.press('Enter');
  await p.locator('#side').getByText('Xy', { exact: true }).waitFor();
  assert.equal(await inp.count(), 0, 'enter closes the field');
  await p.locator('#side').getByText('Tidy PowerShell profile', { exact: true }).dblclick();
  await inp.waitFor();
  await p.keyboard.type('Nope');
  await p.keyboard.press('Escape');
  await settle(p);
  assert.equal(await p.locator('#side').getByText('Tidy PowerShell profile', { exact: true }).count(), 1, 'esc keeps the old name');
});

test('window drag: only top-edge tab bars move the window; a popup header and a lower pane never do', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await p.locator('.pane .chat').first().waitFor();
  await p.waitForTimeout(450);
  await p.locator('.pane.focus .sc-link').first().click();
  await p.locator('.peek').waitFor();
  const region = sel => p.evaluate(s => [...document.querySelectorAll(s)].map(e => getComputedStyle(e).getPropertyValue('-webkit-app-region')), sel);
  assert.deepEqual([...new Set(await region('.peek, .peek *'))], ['no-drag'], 'nothing in a popup drags the window');
  assert.ok((await region('.pane .tb .drag')).includes('drag'), 'a top tab bar still drags it');
  await ldr(p, 's');   // split below
  await settle(p);
  const lower = await region('.pane:not(.at-top) .tb, .pane:not(.at-top) .tb *');
  if (lower.length) assert.deepEqual([...new Set(lower)], ['no-drag'], 'a lower pane does not drag the window');
});

test('the tab bar + opens another new-thread tab every time', async p => {
  const n = () => p.locator('.pane.focus .tab').count();
  const before = await n();
  const plus = p.locator('.pane.focus .tb [aria-label="New tab"]');
  await plus.click(); await plus.click(); await plus.click();
  await settle(p);
  assert.equal(await n(), before + 3, 'three more tabs');
  assert.equal(await mode(p), 'INSERT', 'the newest launcher has the caret');
  await ldr(p, 'n');
  await settle(p);
  assert.equal(await n(), before + 4, 'ldr n does the same');
});

test('archiving a thread closes its tabs and its side chat; Undo brings them back', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await settle(p, 300);
  const open = () => p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); const tabs = []; const walk = n => n.type === 'pane' ? tabs.push(...n.tabs) : (walk(n.a), walk(n.b)); walk(w.tree); return [...tabs, ...w.pops.map(x => x.tab)].filter(t => t.thread === 't1' || t.thread === 's1').map(t => t.thread).sort(); });
  // its side chat as a popup too
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  await p.locator('.pane.focus .sc-link', { hasText: 'Why not a mutex here?' }).first().click();
  await settle(p, 300);
  const before = await open();
  assert.deepEqual(before, ['s1', 't1'], 'the thread and its side chat are open');
  const row = p.locator('#side .row[data-thread="t1"]');
  await row.hover();
  await row.getByRole('button', { name: 'Archive thread' }).click();
  await settle(p, 300);
  assert.deepEqual(await open(), [], 'no tab or popup shows the thread or its side chat');
  const undo = p.locator('.toast button', { hasText: 'Undo' });
  await undo.click(); await settle(p, 300);
  assert.deepEqual(await open(), before, 'Undo reopens them');
  assert.ok(!(await p.evaluate(() => window.__skein.S.threads.find(t => t.id === 't1').archived)), 'and unarchives the thread');
});

test('a focused popup shows it by the panes behind receding, not by an outline: keys and mouse', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await settle(p, 300);
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  const look = () => p.evaluate(() => {
    const pane = document.querySelector('.pane[data-pane] > .body'), pop = document.querySelector('.peek');
    return { pane: getComputedStyle(pane).opacity, popFocus: pop.classList.contains('focus'), border: getComputedStyle(pop).borderTopColor, popBody: getComputedStyle(pop.querySelector(':scope > .body')).opacity };
  });
  await p.locator('.pane.focus .sc-link', { hasText: 'Why not a mutex here?' }).first().click();
  await settle(p, 300);
  const on = await look();
  assert.ok(on.popFocus, 'the side chat opens focused');
  assert.equal(on.pane, '0.68', 'the thread behind it recedes');
  assert.equal(on.popBody, '1');
  // the mouse: a click in the thread takes the focus back, and the thread comes forward again
  await p.mouse.move(5, 5);
  await p.locator('.pane[data-pane] .compw').first().click();
  await settle(p, 300);
  const off = await look();
  assert.ok(!off.popFocus);
  assert.equal(off.pane, '1', 'the thread is back to full strength');
  assert.equal(off.popBody, '0.68', 'the popup recedes instead');
  assert.equal(off.border, on.border, 'the popup has no focus outline of its own');
  // a click on the popup focuses it again
  await p.locator('.peek .tb .pt').click();
  await p.mouse.move(5, 5); await settle(p, 300);
  assert.equal((await look()).pane, '0.68');
  // the keys: leader o goes back to the panes, and again to the popup
  await keys(p, 'Escape'); await ldr(p, 'o'); await settle(p, 300);
  assert.equal((await look()).pane, '1');
  await ldr(p, 'o'); await settle(p, 300);
  assert.equal((await look()).pane, '0.68');
  // closing the focused popup brings the panes back
  await ldr(p, 'o'); await ldr(p, 'o'); await settle(p, 300);
  await p.locator('.peek button[aria-label="Close"]').click(); await settle(p, 300);
  assert.equal(await p.locator('.peek').count(), 0);
  assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('.pane[data-pane] > .body')).opacity), '1');
});

test('sidebar NORMAL: k from the top heading reaches New thread, enter opens one; every row type draws the same cursor', async p => {
  await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click();
  await settle(p, 450);
  await keys(p, 'Escape'); await ldr(p, 'h'); await settle(p);
  const cur = () => p.evaluate(() => { const c = document.querySelector('#side .cur'); if (!c) return null; const r = c.getBoundingClientRect(), cs = getComputedStyle(c); return { cls: c.className, h: Math.round(r.height), shadow: cs.boxShadow, radius: cs.borderRadius }; });
  const seen = [];
  for (let i = 0; i < 6; i++) { await keys(p, 'k'); seen.push(await cur()); }
  const top = seen[seen.length - 1];
  assert.match(top.cls, /\bnav\b/, 'the cursor reached New thread');
  // the same cursor on New thread, a heading, a folder and a thread: the same outline, radius and height
  await keys(p, 'g g'); const kinds = [await cur()];
  for (let i = 0; i < 4; i++) { await keys(p, 'j'); kinds.push(await cur()); }
  const types = new Set(kinds.map(k => k.cls.split(' ')[0]));
  assert.ok(types.size >= 3, `several row types (${[...types]})`);
  assert.equal(new Set(kinds.map(k => k.shadow)).size, 1, 'one outline');
  assert.equal(new Set(kinds.map(k => k.radius)).size, 1, 'one radius');
  assert.ok(Math.max(...kinds.map(k => k.h)) - Math.min(...kinds.map(k => k.h)) <= 2, `one height (${kinds.map(k => k.h)})`);
  await keys(p, 'g g');
  const before = await tabsIn(p);
  await keys(p, 'Enter'); await settle(p, 300);
  assert.equal((await tabsIn(p)).reduce((a, b) => a + b, 0), before.reduce((a, b) => a + b, 0) + 1, 'enter on New thread opens a new-thread tab');
});

for (const os of ['mac', 'win']) test(`sidebar toggle (${os}): the sidebar and search buttons keep their place when the sidebar hides, with one pane or a split`, async p => {
  const at = () => p.evaluate(() => [...document.querySelectorAll('[aria-label="Hide sidebar"], [aria-label="Show sidebar"], [aria-label="Search"]')]
    .filter(e => e.offsetParent && e.closest('.s-top, .tb.corner')).map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.x * 2) / 2, Math.round(r.y * 2) / 2]; }));
  for (const split of [false, true]) {
    if (split) { await p.locator('#side').getByText('Fix session-restore race', { exact: true }).first().click(); await keys(p, 'Escape'); await p.evaluate(() => window.dispatchEvent(new Event('focus'))); await p.locator('.pane.focus [aria-label="Search this pane"]').click(); await p.keyboard.type('split right'); await keys(p, 'Enter'); assert.equal(await p.locator('.pane').count(), 2); }
    const shown = await at();
    await p.locator('[aria-label="Hide sidebar"]').click(); await settle(p, 500);
    { const hid = await at(); assert.deepEqual(hid, shown, `${split ? 'split' : 'one pane'}: same place hidden as shown ${JSON.stringify([shown, hid])}`); }
    await p.locator('[aria-label="Show sidebar"]').click(); await settle(p, 500);
  }
  // many tabs, past what the bar shows (Josh, 2026-11-23): still the same place, shown and hidden
  const before = await at();
  for (let i = 0; i < 14; i++) await p.locator('.pane.focus [aria-label="New tab"]').click();
  await settle(p, 400);
  assert.ok(await p.locator('.pane.focus .tb .tab').count() >= 15);
  assert.deepEqual(await at(), before, 'many tabs: same place');
  await p.locator('[aria-label="Hide sidebar"]').click(); await settle(p, 500);
  assert.deepEqual(await at(), before, 'many tabs, sidebar hidden: same place');
}, { os });

test('stepping tabs keeps the mode: H / L land in NORMAL even on a composer left typing, ctrl-pagedown from INSERT lands typing', async p => {
  // a thread, a second thread, then a new tab (a launcher)
  const side = t => p.locator('#side').getByText(t, { exact: true }).first().click().then(() => settle(p, 600));
  const plus = () => p.locator('.pane [aria-label="New tab"]').first().click().then(() => settle(p, 400));
  await side('Fix session-restore race'); await plus(); await side('Tidy PowerShell profile'); await plus();
  assert.equal(await p.locator('.pane .tb .tab').count(), 3);
  // every composer left in INSERT: type in each, then leave it with ctrl-pagedown, which works while typing
  await p.locator('.pane .tb .tab', { hasText: 'Fix session-restore race' }).click(); await settle(p, 300);
  await p.locator('.pane.focus .comp .cm-content:visible').first().click();
  for (let i = 0; i < 3; i++) {
    await p.keyboard.type('draft ');
    assert.equal(await mode(p), 'INSERT');
    if (i < 2) { await keys(p, 'Control+PageDown'); await settle(p, 300); assert.equal(await mode(p), 'INSERT', 'ctrl-pagedown from a field that is typing lands typing'); }
  }
  await keys(p, 'Escape'); assert.equal(await mode(p), 'NORMAL');
  for (const k of ['H', 'H', 'L', 'L']) {
    await keys(p, `Shift+${k}`); await settle(p, 600);
    const on = await p.locator('.pane .tb .tab.on').innerText();
    assert.equal(await mode(p), 'NORMAL', `after ${k} to ${on}`);
  }
  await keys(p, 'i'); assert.equal(await mode(p), 'INSERT', 'i types into the composer');
});

for (const [os, prev, next] of [['mac', 'Meta+Shift+BracketLeft', 'Meta+Shift+BracketRight'], ['win', 'Control+PageUp', 'Control+PageDown']]) test(`tab keys (${os}): ${prev} / ${next} step tabs like H / L, from NORMAL and while typing`, async p => {
  const side = t => p.locator('#side').getByText(t, { exact: true }).first().click().then(() => settle(p, 600));
  const plus = () => p.locator('.pane [aria-label="New tab"]').first().click().then(() => settle(p, 400));
  await side('Fix session-restore race'); await plus(); await side('Tidy PowerShell profile');
  const on = () => p.locator('.pane .tb .tab.on').innerText();
  assert.equal(await on(), 'Tidy PowerShell profile');
  await keys(p, 'Escape'); assert.equal(await mode(p), 'NORMAL');
  await keys(p, prev); await settle(p, 500);
  assert.equal(await on(), 'Fix session-restore race', `${prev} from NORMAL`);
  await keys(p, next); await settle(p, 500);
  assert.equal(await on(), 'Tidy PowerShell profile', `${next} from NORMAL`);
  // while typing: the chord switches tabs and types nothing
  await p.locator('.pane.focus .comp .cm-content:visible').first().click();
  await p.keyboard.type('draft'); assert.equal(await mode(p), 'INSERT');
  await keys(p, prev); await settle(p, 500);
  assert.equal(await on(), 'Fix session-restore race', `${prev} from INSERT`);
  await keys(p, next); await settle(p, 500);
  assert.equal(await on(), 'Tidy PowerShell profile', `${next} from INSERT`);
  assert.equal(await p.locator('.pane.focus .comp .cm-content:visible').first().innerText(), 'draft', 'nothing typed into the draft');
}, { os });

test('i on a new-thread tab reached by L from a file left in its editor: the composer takes the keys and i types', async p => {
  // the file's editor keeps the focus while its tab hides; the new tab must take it, or i reaches no field (Josh, 2026-11-23)
  await keys(p, 'Escape'); await keys(p, 'Control+p'); await settle(p, 300);
  await p.keyboard.type('package.json'); await settle(p, 300); await keys(p, 'Enter'); await settle(p, 800);
  await p.locator('.pane [aria-label="New tab"]').first().click(); await settle(p, 400);
  await keys(p, 'Escape'); await keys(p, 'Shift+H'); await settle(p, 500);
  await keys(p, 'i'); await keys(p, 'Escape'); await settle(p, 200);   // into the file's editor, then NORMAL there
  assert.ok(await p.evaluate(() => !!document.activeElement?.closest('.file-v .cm-editor')), 'the file editor has the focus');
  await keys(p, 'Shift+L'); await settle(p, 500);
  assert.equal(await p.locator('.pane .tb .tab.on').innerText(), 'New thread');
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'i'); assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('hey');
  assert.equal(await p.locator('.pane.focus .comp .cm-content:visible').first().inputValue(), 'hey');
});

test('sidebar from a new-thread tab: alt-h shows a cursor at once and the composer lets go; esc gives it back in NORMAL', async p => {
  await keys(p, 'Escape'); await settle(p);
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'Alt+h'); await settle(p);
  assert.deepEqual(await p.$$eval('#side .cur', es => es.map(e => e.textContent.trim())), ['New thread'], 'one cursor in the sidebar, on its first row');
  assert.equal(await p.evaluate(() => document.activeElement?.closest('.comp') != null), false, 'the composer does not keep its cursor');
  await keys(p, 'j'); await settle(p);
  assert.match(await p.$eval('#side .cur', e => e.textContent), /Pinned/, 'j goes on from there');
  await keys(p, 'Escape'); await settle(p, 200);
  assert.equal(await p.evaluate(() => document.activeElement?.closest('.comp') != null), true, 'the composer has the keys again');
  assert.equal(await mode(p), 'NORMAL');
});

// A shell that ends closes its tab, and its pane with its last tab (as in tmux)
const shellOpen = p => p.waitForFunction(() => document.querySelector('.pane.focus .xterm') && !!document.activeElement?.closest('.pane.focus .xterm'));
const activeOf = p => p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); const f = n => n.type === 'pane' ? (n.id === w.focus ? n : null) : f(n.a) || f(n.b); const g = f(w.tree); return { pane: g.id, tab: g.active, kinds: g.tabs.map(t => t.kind) }; });

test('exit in a shell split closes the pane and the keys go back to its neighbour', async p => {
  const left = await activeOf(p);
  await ldr(p, '%');
  await shellOpen(p);
  assert.equal(await panes(p), 2);
  const sid = (await activeOf(p)).tab;
  await settle(p, 3100);   // past a failed start
  await p.keyboard.type('exit');
  await keys(p, 'Enter');
  await settle(p, 150);
  assert.equal(await panes(p), 1, 'the pane went with its only tab');
  assert.equal((await activeOf(p)).pane, left.pane, 'focus is back on the pane beside it');
  assert.equal(await p.evaluate(i => window.__skein.text(i), sid), '', 'its terminal is gone');
});

test('ctrl-d in a shell tab closes the tab, the pane stays on the tab before it', async p => {
  const before = await activeOf(p);
  await keys(p, `Control+Space n`);
  await p.locator('.pane.focus .card >> visible=true', { hasText: 'Shell' }).first().click();
  await shellOpen(p);
  assert.deepEqual((await activeOf(p)).kinds, ['new', 'shell']);
  await settle(p, 3100);
  await keys(p, 'Control+d');
  await settle(p, 150);
  const now = await activeOf(p);
  assert.equal(await panes(p), 1);
  assert.deepEqual(now.kinds, ['new'], 'the shell tab closed');
  assert.equal(now.pane, before.pane);
  assert.equal(await p.locator('.pane.focus .t-exit').count(), 0);
});

test('a shell that fails as it starts stays open with its exit code and Restart', async p => {
  await ldr(p, '%');
  await shellOpen(p);
  await p.keyboard.type('exit 2');
  await keys(p, 'Enter');
  await p.locator('.pane.focus .t-exit', { hasText: 'code 2' }).waitFor();
  assert.equal(await panes(p), 2, 'the tab is kept so the error can be read');
});

test('a shell moved while starting spawns once, and closing its popup stops the late process', async p => {
  await p.evaluate(() => {
    window.__started = 0; window.__killed = [];
    window.__skein.api.pty.spawn = () => new Promise(resolve => { window.__started++; window.__finish = () => resolve('late'); });
    window.__skein.api.pty.kill = id => window.__killed.push(id);
  });
  await ldr(p, '%');
  await shellOpen(p);
  await p.waitForFunction(() => window.__started);
  await ldr(p, 'f');
  await p.locator('.peek.focus .xterm').waitFor();
  await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  assert.equal(await p.evaluate(() => window.__started), 1, 'popping out reuses the pending shell');
  await p.locator('.peek button[aria-label="Close"]').click();
  await p.evaluate(() => window.__finish());
  assert.deepEqual(await p.evaluate(() => window.__killed), ['late']);
});

test('closing a pane releases its shell, even in scrollback', async p => {
  await p.evaluate(() => {
    window.__killed = [];
    window.__skein.api.pty.kill = id => window.__killed.push(id);
  });
  await ldr(p, '%');
  await shellOpen(p);
  const sid = (await activeOf(p)).tab;
  await p.waitForFunction(i => window.__skein.text(i).length > 0, sid);
  await ldr(p, 'BracketLeft');
  assert.equal(await mode(p), 'NORMAL');
  await p.locator('.pane.focus .tb .drag').click({ button: 'right' });
  await p.locator('.bar-menu .mi', { hasText: 'Close pane' }).click();
  assert.equal(await panes(p), 1);
  assert.equal(await p.evaluate(() => window.__killed.length), 1);
  assert.equal(await p.evaluate(i => window.__skein.text(i), sid), '');
});
