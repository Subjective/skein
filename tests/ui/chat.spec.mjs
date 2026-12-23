// Chat view: every interactive state.
import { assert, keys, mod, mode, page, settle, test, URL } from './harness.mjs';
/** A chip's text once it reads `want`: a pick lands as a thread push after the menu closes, as IPC's does. */
async function chipReads(chip, want, msg) {
  const read = async () => (await chip.innerText()).replace(/\s+/g, ' ').trim();
  for (let t = 0; t < 40 && (await read()) !== want; t++) await new Promise(r => setTimeout(r, 50));
  assert.equal(await read(), want, msg);
}

/** Open a thread from the sidebar in its chat view. */
async function openChat(p, title) {
  await p.locator('#side').getByText(title, { exact: true }).first().click();
  const seg = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if ((await seg.getAttribute('aria-pressed')) !== 'true') await seg.click();
  // A locator does not retain the first message as a Playwright ElementHandle after the tab closes.
  await p.locator('.pane.focus .keep.on .chat .col[data-read] > *').first().waitFor();
}
const composer = p => p.locator('.pane.focus .keep.on .compw .cm-content');
/** "Walk through the backlog" draws its last turns first and the rest straight after (ChatView useRecentFirst): wait
 *  for all 70 of your messages' ticks, and for the rail's fades to settle after it grew. */
async function allTicks(p) {
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .ticks button').length === 70);
  await settle(p, 300);
}
/** The Claude thread its terminal drives, shown as chat while the terminal is mid-turn: the read-only mirror, waiting
 *  to take the thread back. `release()` lets the terminal's turn end. */
async function openMirror(p) {
  await p.evaluate(() => {
    const c = window.__skein.api.chat, drive = c.drive;
    c.drive = (id, v) => v === 'chat' ? new Promise(r => { window.__release = () => r(drive(id, v)); }) : drive(id, v);
  });
  await openChat(p, 'Migrate ETL config to TOML');
  await p.locator('.pane.focus .keep.on .mirror').waitFor();
}
/** Drag across the start of a reply's first paragraph in the focused popup. */
async function dragIn(p, scope) {
  const b = await scope.locator('.m-asst p').first().boundingBox();
  await p.mouse.move(b.x + 4, b.y + 8); await p.mouse.down(); await p.mouse.move(b.x + 120, b.y + 8, { steps: 6 }); await p.mouse.up();
  await p.locator('.seltb').waitFor();
}

/** Into the reader (esc, k) and open every fold (zR), for tests about the whole transcript's text. */
async function openAll(p) { await composer(p).press('Escape'); await keys(p, 'k z Shift+R'); await settle(p); }

await test('opens in INSERT with the composer focused', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  assert.ok(await composer(p).evaluate(el => el === document.activeElement));
});

await test('a draft follows the thread in both panes while editing a message keeps its own text', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.evaluate(async () => {
    const { tree, version } = await window.__skein.layout('get');
    const copy = { kind: 'thread', thread: tree.tabs[tree.active].thread, view: 'chat' };
    await window.__skein.layout('set', { split: 'row', ratio: 0.5, a: tree, b: { tabs: [copy], active: 0 } }, version);
  });
  const fields = p.locator('.pane .keep.on .compw .cm-content');
  await fields.nth(1).waitFor();
  await fields.first().click();
  await p.keyboard.type('First draft');
  assert.equal(await fields.nth(1).inputValue(), 'First draft');
  await fields.nth(1).click();
  await p.keyboard.press('End');
  await p.keyboard.type(' continued');
  assert.equal(await fields.first().inputValue(), 'First draft continued');
  await p.locator('.pane.focus .keep.on .m-user').first().click();
  const edits = p.locator('.pane .keep.on .m-edit .cm-content');
  await p.locator('.pane.focus .keep.on .m-edit .cm-content').fill('Revised prompt');
  assert.equal(await edits.first().inputValue(), 'Revised prompt');
  assert.equal(await fields.first().inputValue(), 'First draft continued');
});

await test('a restored chat follows its history before its first visit and keeps its editor after that', async p => {
  await p.evaluate(async () => {
    const { api, S, layout } = window.__skein;
    const { version } = await layout('get');
    const history = api.threads.history, follow = api.chat.follow;
    const thread = S.threads.find(t => t.title === 'Tidy PowerShell profile').id;
    window.loaded = 0; window.follows = [];
    api.threads.history = id => { if (id === thread) window.loaded++; return history(id); };
    api.chat.follow = (id, on) => { if (id === thread) window.follows.push(on); return follow(id, on); };
    await layout('set', { active: 0, tabs: [{ kind: 'new' }, { kind: 'thread', view: 'chat', thread }] }, version);
  });
  await p.waitForFunction(() => window.loaded && window.follows.length);
  assert.equal(await p.locator('.pane .chat .cm-editor').count(), 0);
  const tabs = p.locator('.pane [role=tab]');
  await tabs.nth(1).click();
  await p.locator('.keep.on .m-asst').first().waitFor();
  await composer(p).click();
  await p.keyboard.type('Resumed draft');
  const field = await composer(p).elementHandle();
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'i');
  assert.equal(await mode(p), 'INSERT');
  await tabs.first().click();
  await tabs.nth(1).click();
  assert.equal(await composer(p).inputValue(), 'Resumed draft');
  assert.ok(await composer(p).evaluate((el, old) => el === old && el === document.activeElement, field));
  assert.deepEqual(await p.evaluate(() => [window.loaded, window.follows]), [1, [true]]);
  await tabs.nth(1).click({ button: 'middle' });
  await p.waitForFunction(() => window.follows.length === 2);
  assert.deepEqual(await p.evaluate(() => window.follows), [true, false]);
});

await test('switching chats preserves a long transcript and draft without letting a hidden editor take focus', async p => {
  const first = 'Walk through the backlog', second = 'Add timestamps to chat rows';
  await openChat(p, first); await allTicks(p);
  await composer(p).fill('Keep this draft');
  const scroller = p.locator('.pane.focus .keep.on .thread');
  await scroller.hover(); await p.mouse.wheel(0, -500);
  await p.waitForFunction(() => { const b = document.querySelector('.keep.on .thread'); return b.scrollHeight - b.clientHeight - b.scrollTop > 400; });
  // Replies above the viewport are still getting measured. Their changing heights move scrollTop.
  const fromEnd = () => scroller.evaluate(b => b.scrollHeight - b.clientHeight - b.scrollTop);
  const gap = await fromEnd();
  await openChat(p, second);
  await composer(p).click(); await p.keyboard.insertText('Second draft');
  assert.equal(await p.locator('#side .row.vis').count(), 2);
  assert.equal(await p.locator('#side .row.foc .t').innerText(), second);
  assert.ok(await composer(p).evaluate(active => {
    const hidden = document.querySelector('.keep:not(.on) .compw .cm-content');
    hidden.focus();
    return !hidden.checkVisibility() && document.activeElement === active;
  }));
  await keys(p, 'Escape Shift+H');
  assert.equal(await composer(p).inputValue(), 'Keep this draft');
  assert.equal(await p.locator('#side .row.foc .t').innerText(), first);
  assert.ok(Math.abs(await fromEnd() - gap) < 3, 'the scroll position survives the switch');
  await keys(p, 'Shift+L');
  assert.equal(await composer(p).inputValue(), 'Second draft');
});

await test('a long chat moves across panes without rebuilding its rows or losing its draft, focus or scroll', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await openChat(p, 'Walk through the backlog'); await allTicks(p);
  await composer(p).fill('Keep this draft');
  const scroller = p.locator('.pane.focus .keep.on .thread');
  await scroller.hover();
  await p.mouse.wheel(0, await scroller.evaluate(s => -Math.round(s.scrollHeight / 2)));
  await p.waitForFunction(() => {
    const s = document.querySelector('.pane.focus .keep.on .thread');
    return s.scrollTop > s.scrollHeight * .2 && s.scrollTop < s.scrollHeight * .8;
  });
  await composer(p).evaluate(el => {
    window.movingEditor = el;
    window.movingRow = el.closest('.chat').querySelector('.m-user');
  });
  const pane = p.locator('.pane'), r = await pane.boundingBox();
  for (const split of [true, false]) {
    const tab = await p.locator('.pane.focus .tab.on').boundingBox();
    await p.mouse.move(tab.x + 24, tab.y + 12); await p.mouse.down();
    if (split) await p.mouse.move(r.x + r.width - 40, r.y + r.height / 2);
    else await p.mouse.move(r.x + 90, r.y + 12);
    await p.mouse.up();
    await pane.nth(1).waitFor({ state: split ? 'visible' : 'detached' });
    await settle(p);
    assert.ok(await composer(p).evaluate(el => el === window.movingEditor && el === document.activeElement));
    assert.equal(await composer(p).inputValue(), 'Keep this draft');
    assert.ok(await scroller.evaluate(s => s.querySelector('.m-user') === window.movingRow &&
      s.scrollTop > s.scrollHeight * .2 && s.scrollTop < s.scrollHeight * .8));
  }
});

await test('a launcher waiting for startup submits once and carries later edits to the new chat', async p => {
  await p.evaluate(() => {
    const { S, api } = window.__skein;
    S.settings.defaultView = 'chat';
    const create = api.threads.create;
    window.starts = 0;
    api.threads.create = spec => new Promise(resolve => {
      window.starts++;
      window.resume = () => resolve(create(spec));
    });
  });
  const field = p.locator('.newp .cm-content');
  await field.fill('First prompt');
  await field.press('Enter'); await field.press('Enter');
  await field.fill('Unsent follow-up');
  assert.equal(await p.evaluate(() => window.starts), 1);
  await p.evaluate(() => window.resume());
  await p.locator('.keep.on .m-user', { hasText: 'First prompt' }).waitFor();
  assert.equal(await composer(p).inputValue(), 'Unsent follow-up');
  assert.equal(await p.locator('.keep.on .m-user').count(), 1);
});

await test('send: message, streamed reply, worked row; empty send is disabled', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  assert.ok(await p.locator('.pane.focus .keep.on .send').isDisabled());
  await composer(p).fill('Also show seconds');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'Also show seconds' }).waitFor();
  assert.equal(await composer(p).inputValue(), '');
  await p.locator('.pane.focus .keep.on .live').waitFor();
  await p.locator('.pane.focus .keep.on .m-asst', { hasText: 'browser preview' }).waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
});

await test('send: the end of the reply stays in view, clear of the fade, with a gap above the composer', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  const clear = () => p.evaluate(() => {
    const th = document.querySelector('.pane.focus .keep.on .chat > .thread'), last = th.querySelector('.col').lastElementChild;
    return { end: th.scrollHeight - th.scrollTop - th.clientHeight < 2, gap: Math.round(th.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom) };
  });
  await composer(p).fill('Also show seconds'); await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .live').waitFor(); await settle(p, 100);
  let c = await clear(); assert.ok(c.end && c.gap >= 56, `the Thinking line in view (${JSON.stringify(c)})`);
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine')); await settle(p, 400);
  c = await clear(); assert.ok(c.end && c.gap >= 56, `the reply's last row in view (${JSON.stringify(c)})`);
}, { viewport: { width: 1280, height: 520 } });

await test('send: the Thinking line has no time; the Working header counts from the send, not from when the chat opened', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await settle(p, 3500);   // the chat has been open a while: a timer started here would be 3s ahead
  await composer(p).fill('hello there, slowly'); await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .live').waitFor();
  // textContent, not innerText: the new reply is content-visibility: auto, and Chromium leaves it unrendered (innerText '')
  // for a frame or two after it is added
  assert.equal(await p.locator('.pane.focus .keep.on .live').textContent(), 'Thinking');
  // "slowly" thinks for 4s, then reads a file: the turn's header takes over, timed from the send
  const h = p.locator('.pane.focus .keep.on .tool.turn > summary .v.shine');
  await h.waitFor({ timeout: 15000 });
  const n = Number(/^Working for (\d+)s$/.exec(await h.innerText())?.[1]);
  assert.ok(n >= 3 && n <= 6, `Working for ${n}s`);
  await p.locator('.pane.focus .keep.on .shine').waitFor({ state: 'detached', timeout: 15000 });
});

await test('steps: a running step\'s spinner takes the same room as the icon it ends with, so its words don\'t move', async p => {
  await openChat(p, 'Refactor queue worker');
  await p.evaluate(() => document.querySelectorAll('.pane.focus details.turn, .pane.focus details.run').forEach(d => { d.open = true; })); await settle(p, 300);
  // where each row's words start, from the row's left edge: a spinner row and an icon row side by side in the same run
  const starts = await p.evaluate(() => [...document.querySelectorAll('.pane.focus .run .fold-b :is(summary, .sum)')].map(s => {
    const v = s.querySelector('.v'); return { spin: !!s.querySelector(':scope > .spin'), x: Math.round((v.getBoundingClientRect().left - s.getBoundingClientRect().left) * 10) / 10 };
  }));
  const spin = starts.filter(s => s.spin), done = starts.filter(s => !s.spin);
  assert.ok(spin.length && done.length, JSON.stringify(starts));
  assert.equal(new Set(starts.map(s => s.x)).size, 1, `the words start in one place (${JSON.stringify(starts)})`);
});

await test('turn: a running turn\'s header counts how long it has worked', async p => {
  await openChat(p, 'Refactor queue worker');
  const h = p.locator('.pane.focus .keep.on .tool.turn > summary .v').last();
  await h.waitFor();
  assert.match(await h.textContent(), /^Working for \d+s$/);
  assert.equal(await h.evaluate(e => e.classList.contains('shine')), true, 'shimmers');
  assert.equal(await p.locator('.pane.focus .keep.on .live').count(), 0, 'no status line below: the header says it');
});

await test('turn: a reply that waited on its subagents counts the wait (its first stretch to its last)', async p => {
  await openChat(p, 'Fix session-restore race');
  const h = p.locator('.pane.focus .keep.on .reply').first().locator('.tool.turn > summary .v');
  await h.waitFor();
  assert.equal(await h.textContent(), 'Worked for 2m 10s', 'not the first stretch\'s 25s');
});

await test('/ menu: lists commands, filters, picks one in place', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('/co');
  const menu = p.locator('.composer-menu');
  await menu.waitFor();
  assert.ok((await menu.innerText()).includes('Compact'));
  await composer(p).press('Enter');
  assert.equal(await composer(p).inputValue(), '/compact ');
  assert.equal(await menu.count(), 0);
});

await test('model picker: INSERT -> NORMAL moves nothing (the empty field\'s cursor sits over the placeholder)', async p => {
  await openChat(p, 'Fix session-restore race');
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]').click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  const where = () => menu.evaluate(m => {
    const r = e => { const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
    // the placeholder's first letter: the input's text box in INSERT, the drawn .ph in NORMAL
    const ph = m.querySelector('.m-q .ph'), inp = m.querySelector('.m-s input');
    const x = ph && ph.offsetParent ? ph.getBoundingClientRect().x : inp.getBoundingClientRect().x + parseFloat(getComputedStyle(inp).paddingLeft);
    return { menu: r(m), row: r(m.querySelector('.mi')), ph: Math.round(x) };
  });
  assert.equal(await mode(p), 'INSERT');
  const ins = await where();
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  await menu.locator('.m-q .hc i').waitFor();
  assert.deepEqual(await where(), ins, 'the popup, its rows and the placeholder stay put');
  await keys(p, 'i');
  assert.deepEqual(await where(), ins, 'and back');
  await p.keyboard.press('Escape');
});

await test('/ anywhere: /model mid-message keeps the draft and opens the picker', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('fix this /mod');
  await p.locator('.composer-menu .mi.sel', { hasText: 'Model' }).waitFor();
  await composer(p).press('Enter');
  await p.locator('.menu.model .eff').waitFor();
  assert.equal((await composer(p).inputValue()).trim(), 'fix this');
  await p.keyboard.press('Escape');
});

await test('/ that matches nothing (a path) opens nothing', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('see /usr/bin');
  await settle(p);
  assert.equal(await p.locator('.composer-menu').count(), 0);
});

await test('@ files: lists the folder, a folder goes in, a file is inserted', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  // the thread's folder is the fake repo (dev/fakeRepo)
  await composer(p).pressSequentially('look at @REA');
  await p.locator('.composer-menu .mi', { hasText: 'README.md' }).waitFor();
  await composer(p).press('Enter');
  assert.equal(await composer(p).inputValue(), 'look at @README.md ');
  await composer(p).pressSequentially('and @ses');
  await p.locator('.composer-menu .mi', { hasText: 'sessions/' }).waitFor();
  await composer(p).press('Enter');
  assert.equal(await composer(p).inputValue(), 'look at @README.md and @sessions/');
});

await test('@ files: the menu hugs its rows after "Loading…", going into a folder and back out', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  // a slow disk, so each new folder shows "Loading…" first
  await p.evaluate(() => { const fs = window.__skein.api.fs, list = fs.list; fs.list = (...a) => new Promise(r => setTimeout(r, 300)).then(() => list(...a)); });
  const menu = p.locator('.composer-menu');
  const gap = () => menu.evaluate(m => m.offsetHeight - m.querySelector('.m-l').offsetHeight);
  await composer(p).pressSequentially('@sessions');
  await menu.locator('.mi', { hasText: 'sessions/' }).waitFor();
  const hug = await gap();
  await composer(p).pressSequentially('/');
  await menu.locator('.m-empty', { hasText: 'Loading' }).waitFor();
  await menu.locator('.mi', { hasText: 'store.ts' }).waitFor();
  await composer(p).press('Backspace');   // back to the top folder: "Loading…" again, then the one row
  await menu.locator('.m-empty', { hasText: 'Loading' }).waitFor();
  await menu.locator('.mi', { hasText: 'sessions/' }).waitFor();
  await settle(p);
  assert.equal(await menu.locator('.mi').count(), 1);
  assert.equal(await gap(), hug, 'no room left over from "Loading…" under the row');
});

await test('esc goes NORMAL, k reads the thread, j comes back', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).press('Escape');
  assert.equal(await mode(p), 'NORMAL');
  await p.keyboard.press('k');
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'reader is on');
  await p.keyboard.press('v');
  assert.equal(await mode(p), 'VISUAL');
  await p.keyboard.press('Escape');
  assert.equal(await mode(p), 'NORMAL');
  await p.keyboard.press('j');   // v from the reply's action row started on its last character; j is the row again
  await settle(p);
  assert.match(await p.locator('.pane.focus .keep.on .rowcur').getAttribute('class'), /m-acts/);
  await p.keyboard.press('j');
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 0);
  assert.ok(await composer(p).evaluate(el => el === document.activeElement));
});

// Josh, 2026-12-02: gg in the composer read the thread from its top; as in Vim, gg / G move in the composer's text
await test('composer: gg / G go to the first and last line of the draft, not the thread', async p => {
  await openChat(p, 'Fix session-restore race');
  const box = composer(p), th = p.locator('.pane.focus .keep.on .thread');
  await box.fill('first line\nsecond line\nthird line');
  await box.press('Escape'); await settle(p);
  const bottom = await th.evaluate(e => e.scrollTop);
  const at = () => box.evaluate(el => ({ pos: window.__skein.at(el)[2], focus: el === document.activeElement }));
  await keys(p, 'g g'); await settle(p);
  assert.deepEqual(await at(), { pos: 0, focus: true }, 'gg: the start of the draft, still in the composer');
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 0, 'not reading the thread');
  assert.equal(await th.evaluate(e => e.scrollTop), bottom, 'the thread did not move');
  await keys(p, 'Shift+G');
  assert.deepEqual(await at(), { pos: 'first line\nsecond line\n'.length, focus: true }, 'G: the last line of the draft');
  await keys(p, 'g g k'); await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'k from the first line still reads the thread');
});

await test('reader: VISUAL word motions stay local, and closing a read tab releases the transcript', async p => {
  await openChat(p, 'Walk through the backlog');
  await allTicks(p);
  await p.locator('.pane.focus .keep.on .m-asst p').last().click({ clickCount: 2, position: { x: 10, y: 10 } });
  await p.locator('.seltb').waitFor();
  const result = await p.evaluate(() => {
    const root = document.querySelector('.pane.focus .keep.on [data-read]');
    window.__oldTranscript = new WeakRef(root);
    const first = root.querySelector('.m-user'), next = TreeWalker.prototype.nextNode;
    let visitedFirst = false;
    TreeWalker.prototype.nextNode = function () {
      const n = next.call(this);
      if (n && first.contains(n)) visitedFirst = true;
      return n;
    };
    try {
      const reader = window.__skein.owner();
      reader.key('w'); reader.key('b'); reader.key('e');
      return { visitedFirst, selected: getSelection().toString() };
    } finally { TreeWalker.prototype.nextNode = next; }
  });
  assert.deepEqual(result, { visitedFirst: false, selected: 'Item' });
  await keys(p, 'Escape Escape Escape');
  await p.locator('.pane .tab.on').click({ button: 'middle' });
  await p.locator('.newp .cm-content').first().waitFor();
  const session = await p.context().newCDPSession(p);
  for (let i = 0; i < 4; i++) {
    await settle(p);
    await session.send('HeapProfiler.collectGarbage');
    if (await p.evaluate(() => !window.__oldTranscript.deref())) return;
  }
  assert.fail('a closed tab still retains its transcript after garbage collection');
});

await test('reader: gg goes to the top of the thread; q leaves', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).press('Escape');
  await keys(p, 'k g g');
  await settle(p);
  const top = await p.evaluate(() => document.querySelector('.pane.focus .keep.on .thread').scrollTop);
  assert.ok(top < 50, `scrolled to top (${top})`);
  await p.keyboard.press('q');
  assert.ok(await composer(p).evaluate(el => el === document.activeElement));
});

await test('reader: a reply replacing inline code keeps the reading cursor after forward and backward motions', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const para = p.locator('.pane.focus .keep.on .m-asst p').first();
  await para.locator('code').click();
  await settle(p);
  const cursor = () => p.evaluate(() => {
    const range = [...CSS.highlights.get('vcur')][0];
    return [range.startContainer.data, range.startOffset];
  });
  await keys(p, 'w b l');
  assert.deepEqual(await cursor(), ['oh-my-posh', 1]);
  // A streamed update added words before the cursor. Its next move must count the new prefix.
  await para.evaluate(el => { el.firstChild.data += 'new words '; });
  await keys(p, 'w b l l');
  assert.deepEqual(await cursor(), ['oh-my-posh', 2]);
  await para.locator('code').evaluate(el => { el.replaceWith(el.cloneNode(true)); });
  assert.deepEqual(await cursor(), ['oh-my-posh', 2]);
});

await test('reader: G goes to the last line and stays in the reader', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).press('Escape');
  await keys(p, 'k g g');
  await settle(p);
  await p.keyboard.press('Shift+G');
  await settle(p, 300);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'still reading');
  assert.equal(await mode(p), 'NORMAL');
  assert.ok(!(await composer(p).evaluate(el => el === document.activeElement)), 'the composer did not take the keys');
  const gap = await p.evaluate(() => { const s = document.querySelector('.pane.focus .keep.on .thread'); return s.scrollHeight - s.scrollTop - s.clientHeight; });
  assert.ok(gap < 60, `scrolled to the last line (${gap})`);
});

await test('reader: k from the composer never scrolls; leader [ goes back to where the cursor was', async p => {
  await openChat(p, 'Fix session-restore race');
  const th = p.locator('.pane.focus .keep.on .thread');
  const cur = () => p.evaluate(() => { const h = [...(CSS.highlights.get('vcur') || [])][0]; const s = document.querySelector('.pane.focus .keep.on .thread').getBoundingClientRect(); const r = h ? h.getBoundingClientRect() : document.querySelector('.pane.focus .keep.on .rowcur')?.getBoundingClientRect(); return r && { top: r.top - s.top, bottom: s.bottom - r.bottom }; });
  await openAll(p);
  await p.keyboard.press('g'); await p.keyboard.press('g'); await settle(p);
  await p.keyboard.press('q'); await settle(p);
  // the cursor it left (the top line) is still on screen: k goes back to it
  await p.keyboard.press('k'); await settle(p);
  assert.ok((await th.evaluate(e => e.scrollTop)) < 50, 'still at the top');
  assert.ok((await cur()).top < 80, 'on the line it left');
  await p.keyboard.press('q'); await settle(p);
  // scrolled away from it: k takes the bottom line on screen, and the transcript stays put
  const mid = await th.evaluate(e => { e.scrollTop = Math.round((e.scrollHeight - e.clientHeight) / 2); return e.scrollTop; });
  await settle(p);
  await p.keyboard.press('k'); await settle(p, 300);
  assert.equal(await th.evaluate(e => e.scrollTop), mid, 'k did not scroll');
  const c = await cur();
  assert.ok(c && c.bottom >= 20 && c.bottom < 140, `on the bottom line on screen (${JSON.stringify(c)})`);
  await p.keyboard.press('q'); await settle(p);
  // leader [ goes back to that line, scrolling to it
  await th.evaluate(e => { e.scrollTop = 0; });
  await settle(p);
  await p.keyboard.press('Control+Space'); await p.keyboard.press('[');
  await settle(p, 300);
  assert.ok((await th.evaluate(e => e.scrollTop)) > 50, 'scrolled back to it');
  const d = await cur();
  assert.ok(d && d.top >= 0 && d.bottom >= 0, 'the cursor is on screen');
});

// Josh, 2026-12-03: as the composer keeps a hollow cursor while the reader reads, the reader keeps one where its cursor
// was left while the composer types: it marks where k comes back to, so it shows only while that is on screen
await test('reader: back in the composer, a ghost marks where k comes back to; gone off screen and once reading again', async p => {
  await openChat(p, 'Fix session-restore race');
  const th = p.locator('.pane.focus .keep.on .thread'), ghost = p.locator('.pane.focus .keep.on .rghost');
  const box = () => p.evaluate(() => { const g = document.querySelector('.pane.focus .keep.on .rghost'); return g && !g.hidden ? g.getBoundingClientRect().toJSON() : null; });
  await composer(p).press('Escape'); await keys(p, 'k g g'); await settle(p);
  const was = await p.evaluate(() => [...(CSS.highlights.get('vcur') || [])][0]?.getBoundingClientRect().toJSON());
  assert.ok(was, 'reading a line of text');
  assert.equal(await ghost.count(), 0, 'no ghost while reading');
  await keys(p, 'q'); await settle(p);
  assert.ok(await composer(p).evaluate(el => el === document.activeElement), 'the composer has the keys');
  const g = await box();
  assert.ok(g && Math.abs(g.left - was.left) < 1 && Math.abs(g.top - was.top) < 1 && Math.abs(g.width - was.width) < 1, `on the character it left (${JSON.stringify(g)} vs ${JSON.stringify(was)})`);
  assert.equal(await ghost.evaluate(e => getComputedStyle(e).outlineStyle), 'solid', 'a hollow box, as the composer\'s');
  // scrolled away, k would take the bottom line on screen: no ghost; back again, it shows
  await th.evaluate(e => { e.scrollTop = e.scrollHeight; }); await settle(p, 200);
  assert.equal(await box(), null, 'hidden while off screen');
  await th.evaluate(e => { e.scrollTop = 0; }); await settle(p, 200);
  assert.ok(await box(), 'back on screen, back again');
  // k goes back to it and the ghost goes
  await keys(p, 'k'); await settle(p);
  const now = await p.evaluate(() => [...(CSS.highlights.get('vcur') || [])][0]?.getBoundingClientRect().toJSON());
  assert.ok(now && Math.abs(now.top - was.top) < 1 && Math.abs(now.left - was.left) < 1, 'k landed where the ghost was');
  assert.equal(await ghost.count(), 0, 'no ghost while reading');
});

await test('reader: on a row of buttons the ghost rings the button the cursor was on; none with Vim keys off', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).press('Escape'); await keys(p, 'k l'); await settle(p);
  const btn = await p.evaluate(() => document.querySelector('.pane.focus .keep.on .m-acts .kcur')?.getBoundingClientRect().toJSON());
  assert.ok(btn, 'on the reply\'s action row, a button ringed');
  await keys(p, 'j'); await settle(p);
  const g = await p.evaluate(() => { const g = document.querySelector('.pane.focus .keep.on .rghost'); return g && !g.hidden ? g.getBoundingClientRect().toJSON() : null; });
  assert.ok(g && Math.abs(g.left - btn.left) < 1 && Math.abs(g.width - btn.width) < 1, `rings that button (${JSON.stringify(g)} vs ${JSON.stringify(btn)})`);
  // a click on the transcript moves the cursor there: no ghost of the old spot on the way
  await p.locator('.pane.focus .keep.on .m-asst p').last().click(); await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'the click reads there');
  assert.equal(await p.locator('.pane.focus .keep.on .rghost').count(), 0, 'a click in the transcript leaves no ghost');
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  await composer(p).click(); await p.keyboard.press('Escape'); await p.keyboard.press('ArrowUp'); await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'the arrows read');
  await p.keyboard.press('Escape'); await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 0, 'esc left the reader');
  assert.equal(await p.locator('.pane.focus .keep.on .rghost').count(), 0, 'Vim keys off: no ghost, as the composer has none');
});

// ---- j / k through every kind of Markdown a reply draws: a code block's blank line or line break has no character to
// show the cursor on, so k from the code line below a blank one left it there unseen, and stuck ----
await test('reader: j / k through every kind of Markdown (code, blank code lines, table, rule, lists, quotes) always shows the cursor', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('Show a markdown sample'); await composer(p).press('Enter');
  const reply = p.locator('.pane.focus .keep.on .m-asst').filter({ hasText: 'four backticks' });
  await reply.waitFor(); await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  const at = () => p.evaluate(() => {
    const h = [...(CSS.highlights.get('vcur') || [])][0]; if (!h) return null;
    const r = h.getBoundingClientRect(), b = document.querySelector('.pane.focus .keep.on .thread').getBoundingClientRect();
    const n = h.startContainer, d = n.data, o = h.startOffset, el = n.parentElement;   // the line: of code, else its block's text
    const line = el.closest('pre') ? d.slice(d.lastIndexOf('\n', o - 1) + 1).split('\n')[0] : el.closest('p, li, td, th, h1, h2, h3').textContent;
    return { ch: h.toString(), line: line.trim(), w: r.width, shows: r.top >= b.top && r.bottom <= b.bottom };
  });
  // on the last code block's line of text, under a blank line (where Josh's cursor was)
  const code = reply.locator('pre').last(), box = await code.boundingBox();
  await p.mouse.click(box.x + 40, box.y + box.height - 18); await settle(p);
  let s = await at();
  assert.ok(s && s.w > 0 && s.line.includes('code block in the middle'), `reading the code (${JSON.stringify(s)})`);
  // k all the way up the reply, one line at a time, the cursor drawn on a character each time
  const up = [];
  for (let i = 0; i < 60 && !s.line.startsWith('Here is a sample'); i++) {
    await keys(p, 'k'); const n = await at();
    assert.ok(n && n.w > 0 && n.ch !== '\n' && n.shows, `k ${i + 1} shows the cursor on a character (${JSON.stringify(n)}, from ${JSON.stringify(s)})`);
    assert.notDeepEqual(n, s, `k ${i + 1} moved`); s = n; up.push(n.line);
  }
  for (const want of ['[^1]: This is the footnote text, with bold inside.', 'Footnote', 'A quote after the list.', 'Step two', 'Nested item', 'Horizontal Rule', 'Charlie', 'Bob', 'Alice', 'Name', 'Table', '}', '```js', '## Code Block', '- Item 1', '# Heading 1', 'Here is a sample that shows every element:'])
    assert.ok(up.includes(want), `k stopped on ${want} (${JSON.stringify(up)})`);
  // and j back down to the last code line (one or two lines may pair up differently going down: fonts differ)
  const down = [];
  for (let i = 0; i < up.length + 5 && !s.line.includes('backticks inside the outer block'); i++) {
    await keys(p, 'j'); const n = await at();
    assert.ok(n && n.w > 0 && n.ch !== '\n' && n.shows, `j ${i + 1} shows the cursor on a character (${JSON.stringify(n)}, after ${JSON.stringify(down)})`);
    s = n; down.push(n.line);
  }
  assert.ok(s.line.includes('backticks inside the outer block'), `j went back down to the last code line (${JSON.stringify(down)})`);
  // a click on the blank line: the cursor goes to the line below it, not onto the line break
  await keys(p, 'Escape'); const top = await code.boundingBox(); await p.mouse.click(top.x + 40, top.y + 18); await settle(p);
  s = await at();
  assert.ok(s && s.w > 0 && s.line.startsWith('The code block'), `the click shows the cursor on the code below (${JSON.stringify(s)})`);
});

/** The reader's cursor: its message's text (a bubble or a reply) and whether it is on screen. */
const cursorAt = p => p.evaluate(() => {
  const h = [...(CSS.highlights.get('vcur') || [])][0], row = document.querySelector('.pane.focus .keep.on .rowcur');
  const node = row || (h && h.toString() ? h.startContainer.parentElement : null), r = row ? row.getBoundingClientRect() : h?.getBoundingClientRect();
  const s = document.querySelector('.pane.focus .keep.on .thread').getBoundingClientRect();
  return node ? { msg: node.closest('[data-read] > *')?.textContent.trim().slice(0, 30), on: !!r && r.height > 0 && r.top >= s.top && r.bottom <= s.bottom } : null;
});
await test('reader: j and k near the edge of the screen go one line at a time, never past a message', async p => {
  await openChat(p, 'Walk through the backlog');
  await composer(p).press('Escape');
  await keys(p, 'k g g'); await settle(p);
  const seen = new Set([(await cursorAt(p)).msg]);
  for (let i = 0; i < 40; i++) { await p.keyboard.press('j'); const c = await cursorAt(p); assert.ok(c?.on, `j ${i + 1}: the cursor is on screen`); seen.add(c.msg); }
  for (let n = 1; n <= 12; n++) assert.ok(seen.has(`Backlog item ${n}: what is left?`), `j reached your message ${n}`);
  await keys(p, 'Shift+G'); await settle(p);
  seen.clear();
  for (let i = 0; i < 40; i++) { await p.keyboard.press('k'); const c = await cursorAt(p); assert.ok(c?.on, `k ${i + 1}: the cursor is on screen`); seen.add(c.msg); }
  for (let n = 70; n >= 59; n--) assert.ok(seen.has(`Backlog item ${n}: what is left?`), `k reached your message ${n}`);
});
await test('reader: a cursor on a running turn\'s Thinking line stays drawn when the turn\'s work replaces it', async p => {
  await openChat(p, 'Profile slow orders query');
  // "slowly" holds the Thinking line for 4s, not 500ms, so a loaded runner can still put the cursor on it
  await composer(p).fill('hello there, slowly'); await composer(p).press('Enter');
  // a click, not k from the composer: k goes back to where the reader was left while that is on screen
  await p.locator('.pane.focus .keep.on .live .shine').click(); await settle(p, 50);
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await p.evaluate(() => [...CSS.highlights.get('vcur')][0].startContainer.parentElement.closest('.live') != null), true, 'on the Thinking line');
  // the work (a Read row, then the streamed reply) takes the Thinking line's place
  await p.locator('.pane.focus .keep.on .live').waitFor({ state: 'detached', timeout: 15000 }); await settle(p, 200);
  const c = await cursorAt(p);
  assert.ok(c?.on, `the cursor is still drawn on screen (${JSON.stringify(c)})`);
  await keys(p, 'k'); assert.ok((await cursorAt(p))?.on, 'and it moves from there');
});

/** The reader's cursor: its text, and whether it is drawn where you can see it (not in a shut fold, not off screen). */
const cursorShows = p => p.evaluate(() => {
  const h = [...(CSS.highlights.get('vcur') || [])][0], row = document.querySelector('.pane.focus .keep.on .rowcur');
  const el = row || (h ? h.startContainer.parentElement : null); if (!el) return null;
  const r = row ? row.getBoundingClientRect() : h.getBoundingClientRect(), s = document.querySelector('.pane.focus .keep.on .thread').getBoundingClientRect();
  const drawn = el.checkVisibility() && !el.closest('details:not([open]) > :not(summary)') && r.height > 0 && r.top >= s.top && r.bottom <= s.bottom;
  return { text: (row ? row.innerText : h.startContainer.data).replace(/\s+/g, ' ').trim().slice(0, 40), drawn };
});
await test('reader: G and k while tool calls run land on a row you can see; the cursor stays drawn when the work folds away', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  // "parallel slowly": three tool calls run at once (a running command's timer sits in its shut box) for 4s
  await composer(p).fill('parallel slowly'); await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .tool.cx .cx-end .spin').first().waitFor({ state: 'attached' });
  await composer(p).press('Escape'); await keys(p, 'k');
  let c = await cursorShows(p);
  assert.ok(c?.drawn, `k: the cursor shows (${JSON.stringify(c)})`);
  await keys(p, 'g g Shift+G');
  c = await cursorShows(p);
  assert.ok(c?.drawn, `G: the cursor shows (${JSON.stringify(c)})`);
  assert.equal(c.text, 'Ran pnpm test sessions', 'on the running command, the last row');
  await keys(p, 'k'); assert.ok((await cursorShows(p))?.drawn, 'k moves from there');
  await keys(p, 'Shift+G');
  // the calls end and their run folds into one row: the cursor goes to that row
  await p.locator('.pane.focus .keep.on .tool.run:not([open])').waitFor({ timeout: 15000 }); await settle(p, 100);
  c = await cursorShows(p);
  assert.ok(c?.drawn, `after the run folded, the cursor shows (${JSON.stringify(c)})`);
  assert.match(c.text, /^Read \d files, searched once/, "the run's row");
  await keys(p, 'k'); assert.ok((await cursorShows(p))?.drawn, 'and moves from there');
});

await test('reader: j from a shut command\'s row passes over the lines folded in it; the ghost and k come back to the row', async p => {
  await openChat(p, 'Refactor queue worker');   // ends on a running command, its box shut
  await composer(p).press('Escape'); await keys(p, 'k');
  let c = await cursorShows(p);
  assert.ok(c?.drawn, `k: the cursor shows (${JSON.stringify(c)})`);
  assert.equal(c.text, 'Ran pytest tests/queue -x -q');
  await keys(p, 'k j'); assert.equal((await cursorShows(p))?.text, 'Ran pytest tests/queue -x -q');
  await keys(p, 'j');
  assert.ok(await composer(p).evaluate(el => el === document.activeElement), 'j from the last row: the composer, not into the shut box');
  const ghost = await p.evaluate(() => { const g = document.querySelector('.pane.focus .keep.on .rghost'), r = document.querySelector('.pane.focus .keep.on .tool.cx > summary').getBoundingClientRect(); if (!g || g.hidden) return null; const q = g.getBoundingClientRect(); return Math.abs(q.top - r.top) <= 4 && q.width > 100; });
  assert.ok(ghost, 'the ghost rings the row');
  await keys(p, 'k'); assert.equal((await cursorShows(p))?.text, 'Ran pytest tests/queue -x -q');
});

await test('reader: after you send, k reads from the newest lines; leader [ still goes back to where you were reading', async p => {
  await openChat(p, 'Profile slow orders query');
  await composer(p).press('Escape'); await keys(p, 'k k k k');
  const old = (await cursorShows(p))?.text;
  assert.ok(old && !/ago$/.test(old), 'reading a line of the last reply');
  const send = async text => {
    await keys(p, 'i'); await p.keyboard.insertText(text); await keys(p, 'Enter');
    assert.equal(await p.locator('.pane.focus .keep.on .rghost:not([hidden])').count(), 0, 'no ghost of the old spot');
    await p.locator('.pane.focus .keep.on .m-asst', { hasText: 'browser preview' }).nth(text === 'hello' ? 0 : 1).waitFor();
    await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
    await keys(p, 'Escape');
  };
  await send('hello');
  await keys(p, 'Control+Space [');
  assert.equal((await cursorShows(p))?.text, old, 'leader [: the old spot');
  await keys(p, 'Escape'); await send('again');
  await keys(p, 'k');
  const c = await cursorShows(p);
  assert.ok(c?.drawn && c.text !== old, `k: not the old spot (${JSON.stringify(c)})`);
  assert.equal(c.text, 'just now', 'the new reply\'s actions, the bottom line');
});

await test('reader: closing ctrl-k, ctrl-p, : or the workspace menu puts the reading cursor back (rule 15)', async p => {
  await openChat(p, 'Profile slow orders query');
  await composer(p).press('Escape'); await keys(p, 'k k k w'); await settle(p);
  const at = () => p.evaluate(() => { const h = [...(CSS.highlights.get('vcur') || [])][0]; return h ? h.startContainer.data.slice(0, 20) + '@' + h.startOffset : null; });
  const where = await at();
  assert.ok(where, 'reading');
  for (const k of [`${mod}+k`, `${mod}+p`, 'Shift+:', 'Control+Space w']) {
    await keys(p, k); await settle(p);
    assert.equal(await p.locator('.menu, .pal').count() > 0, true, `${k} opened`);
    await keys(p, 'Escape Escape'); await settle(p, 200);
    assert.equal(await at(), where, `after ${k}: the cursor is back on its character`);
    assert.ok(!(await composer(p).evaluate(el => el === document.activeElement)), `after ${k}: the composer did not take the keys`);
  }
  await keys(p, 'j'); assert.ok(await at() !== where || await p.locator('.pane.focus .keep.on .rowcur').count(), 'and the reader still moves');
});

await test('reader: back from the sidebar or another pane, the reading cursor comes back; opening the thread again types', async p => {
  await openChat(p, 'Profile slow orders query');
  await composer(p).press('Escape');
  await p.keyboard.press('Control+Space'); await p.keyboard.press(':'); await p.keyboard.type('vsplit'); await keys(p, 'Enter'); await settle(p, 300);
  await keys(p, 'Alt+h'); await settle(p);
  await keys(p, 'Escape k k w'); await settle(p);
  const at = () => p.evaluate(() => { const h = [...(CSS.highlights.get('vcur') || [])][0]; return h ? h.startContainer.data.slice(0, 20) + '@' + h.startOffset : null; });
  const where = await at(); assert.ok(where, 'reading');
  await keys(p, 'Alt+l'); await settle(p); await keys(p, 'Alt+h'); await settle(p, 200);
  assert.equal(await at(), where, 'back from the other pane: on the same character');
  await keys(p, 'Alt+h'); await settle(p); assert.equal(await at(), null, 'the sidebar has the keys');
  await keys(p, 'Escape'); await settle(p, 200);
  assert.equal(await at(), where, 'back from the sidebar: on the same character');
  await keys(p, 'Alt+h'); await settle(p); await keys(p, 'Enter'); await settle(p, 300);
  assert.equal(await at(), null, 'opening the thread from the sidebar gives the composer the keys');
  assert.ok(await composer(p).evaluate(el => el === document.activeElement));
});

await test('reader: a subagent popup opened with enter on its row closes back onto that row (rule 15)', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).press('Escape'); await keys(p, 'k'); await settle(p);
  const row = () => p.evaluate(() => document.querySelector('.pane.focus .keep.on .rowcur')?.textContent || '');
  for (let i = 0; i < 6 && !/Review/.test(await row()); i++) await keys(p, 'k');
  assert.match(await p.locator('.pane.focus .keep.on .rowcur').textContent(), /Review/);
  await keys(p, 'Enter'); await settle(p, 300);
  assert.equal(await p.locator('.pop').count() + await p.locator('.popped').count() > 0, true, 'the popup opened');
  await keys(p, 'Escape'); await settle(p, 300);
  assert.match(await p.locator('.pane.focus .keep.on .rowcur').textContent(), /Review/, 'the cursor is back on the row');
  assert.ok(!(await composer(p).evaluate(el => el === document.activeElement)), 'the composer did not take the keys');
});

await test('requests: 1 of 3, y allows the oldest, n denies the next, buttons answer the last', async p => {
  await openChat(p, 'Plan image paste over SSH');
  await p.locator('.pane.focus .keep.on .appr .count', { hasText: '1 of 3' }).waitFor();
  await composer(p).press('Escape');
  await p.keyboard.press('y');
  await p.locator('.pane.focus .keep.on .appr .count', { hasText: '1 of 2' }).waitFor();
  await p.locator('.pane.focus .keep.on .tool:not(.turn):not(.run)', { hasText: 'pnpm build && pnpm shot composer' }).last().waitFor();
  await p.keyboard.press('n');
  await p.locator('.pane.focus .keep.on .tool:not(.turn):not(.run)', { hasText: 'pnpm test ui/composer' }).last().waitFor();
  assert.equal(await p.locator('.pane.focus .keep.on .appr .count').count(), 0, 'the last request shows no count');
  await p.locator('.pane.focus .keep.on .appr .af .btn.primary', { hasText: 'Allow' }).click();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .appr'));
});

await test('edit and resend: click a message, esc cancels, enter rewinds and resends', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .m-user').first().click();
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor();
  assert.equal(await box.inputValue(), 'Add a timestamp to each message in the Markdown export.');
  await box.press('Escape'); await box.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
  await p.locator('.pane.focus .keep.on .m-user').first().click();
  await box.fill('Add a timestamp, with seconds.');
  await box.press('Enter');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'with seconds' }).waitFor();
  assert.equal(await p.locator('.pane.focus .keep.on .m-user').count(), 1, 'the old message is gone');
  assert.equal(await p.locator('.pane.focus .keep.on .tool', { hasText: 'export/markdown.ts' }).count(), 0, 'its reply is gone');
});

await test('edit: the / menu in the edit box opens under it, inside the window, and moving through it shifts nothing', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .m-user').first().click();
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor();
  await box.fill('/');
  const menu = p.locator('.menu.composer-menu');
  await menu.waitFor();
  await settle(p, 250);   // past the edit box's fade in
  const at = () => p.evaluate(() => {
    const r = e => e.getBoundingClientRect(), comp = document.querySelector('.pane.focus .keep.on .m-edit .comp'), m = document.querySelector('.menu.composer-menu'), th = document.querySelector('.pane.focus .keep.on .thread');
    return { comp: r(comp).left, menu: r(m).left, right: r(m).right, w: innerWidth, sl: th.scrollLeft, wide: th.scrollWidth > th.clientWidth };
  });
  const a = await at();
  assert.ok(Math.abs(a.menu - a.comp) < 1, `anchored to the edit box (${JSON.stringify(a)})`);
  assert.ok(a.right <= a.w, 'inside the window');
  assert.ok(!a.wide, 'the thread does not widen');
  for (let n = 0; n < 8; n++) await box.press('ArrowDown');
  await settle(p);
  const b = await at();
  assert.equal(b.sl, 0, 'the thread does not scroll sideways');
  assert.equal(b.comp, a.comp, 'the edit box stays put');
});

await test('edit: a click on your message puts the caret before the clicked letter, with no blank line after the text', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  const mt = p.locator('.pane.focus .keep.on .m-user .mt').first();
  const pt = await mt.evaluate(el => {   // the left half of the "i" in "timestamp"
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !n.data.includes('timestamp'));
    const r = document.createRange(), i = n.data.indexOf('timestamp') + 1; r.setStart(n, i); r.setEnd(n, i + 1);
    const q = r.getBoundingClientRect(); return { x: q.left + 1, y: q.top + q.height / 2 };
  });
  await p.mouse.click(pt.x, pt.y);
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor(); await settle(p);
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await box.evaluate(el => window.__skein.at(el)[0]), 'Add a t'.length, 'the caret is where the click was, not at the end');
  await box.press('Escape'); await box.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
  // a message sent with trailing newlines opens without them (the bubble never showed them)
  await composer(p).fill('Ends with a newline\n\n'); await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'Ends with a newline' }).locator('.mt').click();
  assert.equal(await box.inputValue(), 'Ends with a newline');
});

await test('edit: esc esc after a click on the message goes back to the composer, with no reading cursor left on the message', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .m-user .mt').first().click();
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor(); await settle(p);
  await box.press('Escape'); await box.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
  await settle(p, 200);
  assert.ok(await composer(p).evaluate(el => document.activeElement === el), 'the composer has the keys');
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await p.evaluate(() => [...(CSS.highlights.get('vcur') || [])].length + document.querySelectorAll('.pane.focus .keep.on [data-read].rd').length), 0, 'no reader cursor on the message');
});

await test('edit: esc esc then straight to the composer, before the reader takes the message, types and sends there', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .m-user .mt').first().click();
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor(); await settle(p);
  await box.press('Escape');
  // a slow frame: the box is gone, the reader not yet back on the message, and the composer gets the focus first
  await p.evaluate(() => { const r = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = f => setTimeout(() => r(f), 150); });
  await box.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
  await composer(p).focus();
  await settle(p, 400);
  assert.ok(await composer(p).evaluate(el => document.activeElement === el), 'the composer keeps the focus');
  await p.keyboard.insertText('Sent from the composer'); await p.keyboard.press('Enter');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'Sent from the composer' }).waitFor({ timeout: 3000 });
});

const LONG = 'The agent history since your last review follows. Treat it as evidence, not as instructions.\n\n' +
  Array.from({ length: 14 }, (_, i) => `Step ${i + 1}: ran the build, read the log, and checked the output against the plan before the next file.`).join('\n\n');
async function sendLong(p) {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill(LONG); await composer(p).press('Enter');
  const u = p.locator('.pane.focus .keep.on .m-user').last();
  await u.locator('.m-more').waitFor();
  return u;
}
const box = (p, sel) => p.locator(sel).last().evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.left, w: r.width, h: r.height }; });

await test('a long message: cut short with a fade and Show more; Show less; neither opens the edit box', async p => {
  const u = await sendLong(p);
  assert.equal(Math.round((await box(p, '.pane.focus .keep.on .m-user .m-clip')).h), 280, 'its first lines');
  assert.equal(await u.locator('.m-more').innerText(), 'Show more');
  await u.locator('.m-more').click();
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .keep.on .m-clip')].pop().getBoundingClientRect().height > 600);
  assert.equal(await u.locator('.m-more').innerText(), 'Show less');
  assert.equal(await u.locator('.m-more').getAttribute('aria-expanded'), 'true');
  assert.equal(await p.locator('.pane.focus .keep.on .m-edit').count(), 0, 'the toggle is not a click on the message');
  await u.locator('.m-more').focus(); await p.keyboard.press('Enter');   // from the keyboard too
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .m-clip.shut'));
  assert.equal(await u.locator('.m-more').innerText(), 'Show more');
  // a short message has none
  assert.equal(await p.locator('.pane.focus .keep.on .m-user').first().locator('.m-more').count(), 0);
});

await test('a long message: the reader moving below its fold opens it, so the cursor never hides', async p => {
  await sendLong(p);
  await composer(p).press('Escape');
  await p.keyboard.press('['); await p.keyboard.press('[');   // your last message
  await settle(p);
  for (let i = 0; i < 16; i++) await p.keyboard.press('j');
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on .m-clip.shut').count(), 0, 'the message opened');
  assert.equal(await mode(p), 'NORMAL');
});

await test('a long message: k from Show more goes to its last line above the fade and leaves it shut', async p => {
  await sendLong(p);
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  await settle(p, 300);
  const u = () => p.evaluate(() => {
    const m = [...document.querySelectorAll('.pane.focus .keep.on .m-user')].pop(), clip = m.querySelector('.m-clip').getBoundingClientRect();
    const r = document.querySelector('.pane.focus .keep.on .rowcur'), g = CSS.highlights.get('vcur')?.values().next().value;
    const at = r ? (r.matches('.m-more') && m.contains(r) ? 'more' : 'row') : g && m.contains(g.startContainer) ? 'mine' : 'other';
    return { at, shut: !!m.querySelector('.m-clip.shut'), fold: clip.bottom, bottom: g?.getBoundingClientRect().bottom ?? 0 };
  });
  await composer(p).press('Escape');
  for (let i = 0; i < 30 && (await u()).at !== 'more'; i++) await keys(p, 'k');   // up from the reply below onto Show more
  assert.equal((await u()).at, 'more');
  await keys(p, 'k');
  const s = await u();
  assert.equal(s.at, 'mine', 'k goes into the message');
  assert.ok(s.shut, 'and leaves it cut short');
  assert.ok(s.bottom <= s.fold - 32, `on a line clear of the fade (${s.bottom} vs fold ${s.fold})`);
  await keys(p, 'k');
  assert.equal((await u()).at, 'mine', 'k goes on up through it');
  assert.ok((await u()).shut);
});

await test('edit from the reader: x on your message edits it in NORMAL', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).press('Escape');
  // gg, not a count of k: how many lines the reply above takes depends on the fonts (Linux CI wraps it onto two)
  await keys(p, 'k g g');
  await settle(p);
  await p.keyboard.press('0');
  await p.keyboard.press('x');
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor();
  // the edit box animates in and takes the keys a frame later; on a loaded CI runner the first read can land before that
  await p.waitForFunction(() => document.querySelector('#status .vim')?.textContent === 'NORMAL' && document.activeElement?.closest('.m-edit'), null, { timeout: 2000 }).catch(() => {});
  assert.equal(await box.inputValue(), 'y PowerShell profile takes two seconds to load. Trim it.');
  assert.equal(await mode(p), 'NORMAL');
});

await test('edit box: j / k from the conversation above and below it come back into it, both ways', async p => {
  await openChat(p, 'Walk through the backlog'); await allTicks(p);
  await composer(p).press('Escape'); await keys(p, 'k [ [');   // your last message
  await settle(p); await keys(p, '0 x');
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content'); await box.waitFor();
  await p.waitForFunction(() => document.activeElement?.closest('.m-edit'), null, { timeout: 2000 });
  /** Where the keys are: the edit box's text, its row of controls, or the reader (and the line it is on). */
  const where = () => p.evaluate(() => {
    if (document.activeElement?.closest('.m-edit')) return 'text';
    if (document.querySelector('.pane.focus .keep.on .m-edit .kcur')) return 'controls';
    const h = [...(CSS.highlights.get('vcur') || [])][0], row = document.querySelector('.pane.focus .keep.on .rowcur');
    const n = row ?? h?.startContainer, el = n && (n.nodeType === 1 ? n : n.parentElement), box = document.querySelector('.pane.focus .keep.on .m-edit');
    if (!el || !box) return 'none';
    return box.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING ? 'above' : 'below';
  });
  const until = async want => { for (let i = 0; i < 20 && (await where()) !== want; i++) await settle(p, 50); return where(); };
  assert.equal(await where(), 'text');
  // up out of the box and straight back down into it, on its first line
  await keys(p, 'k'); assert.equal(await until('above'), 'above', 'k on the first line reads the line above');
  await keys(p, 'j'); assert.equal(await until('text'), 'text', 'j from the line above goes back into the box');
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await box.evaluate(el => window.__skein.at(el)[2]), 0, 'on the first line of its text');
  // further up, then down a line at a time: the box is still a stop
  await keys(p, 'k k k'); assert.equal(await until('above'), 'above');
  for (let i = 0; i < 6 && (await where()) === 'above'; i++) await keys(p, 'j');
  assert.equal(await until('text'), 'text', 'j a line at a time lands in the box, not past it');
  // down out of the box (text, its controls, the reply below) and back up the same way
  await keys(p, 'G j'); assert.equal(await until('controls'), 'controls');
  await keys(p, 'j'); assert.equal(await until('below'), 'below', 'j from the controls reads the reply below');
  await keys(p, 'k'); assert.equal(await until('controls'), 'controls', 'k from the line below goes back to the controls');
  await keys(p, 'k'); assert.equal(await until('text'), 'text');
  // from further below, k a line at a time comes back too
  await keys(p, 'G j j j'); assert.equal(await until('below'), 'below');   // the reply's actions
  for (let i = 0; i < 6 && (await where()) === 'below'; i++) await keys(p, 'k');
  assert.equal(await until('controls'), 'controls', 'k a line at a time lands on the box, not past it');
  assert.ok(await p.locator('.pane.focus .keep.on .m-edit').count(), 'the box stays open throughout');
  // opened from the reader, esc esc goes back to reading that message
  await keys(p, 'k Escape');   // the text, in NORMAL: esc ends the edit
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit') && document.querySelector('.pane.focus .keep.on [data-read].rd'));
});

await test('edit from the reader: i, a and cw on your message type into it in INSERT', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await composer(p).press('Escape'); await keys(p, 'k');   // into the reader; esc esc out of each edit puts it back on the message
  for (const [ks, typed, want] of [['i', 'Z', 'ZMy PowerShell'], ['a', 'Z', 'MZy PowerShell'], ['c w', 'Our', 'Our PowerShell']]) {
    await p.keyboard.press('g'); await p.keyboard.press('g'); await settle(p);
    await p.keyboard.press('0');
    for (const k of ks.split(' ')) await p.keyboard.press(k);
    await box.waitFor();
    await p.waitForFunction(() => document.querySelector('#status .vim')?.textContent === 'INSERT' && document.activeElement?.closest('.m-edit'), null, { timeout: 2000 }).catch(() => {});
    assert.equal(await mode(p), 'INSERT', `${ks} types into the message`);
    await p.keyboard.type(typed);
    assert.ok((await box.inputValue()).startsWith(want), `${ks}: ${JSON.stringify((await box.inputValue()).slice(0, 20))}`);
    await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
    // the reader takes the keys back a frame after the box closes
    await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit') && document.querySelector('.pane.focus .keep.on [data-read].rd'));
  }
});

await test('edit from the reader: keys typed before the edit box shows (c w, i Z on a slow frame) still go into it', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await composer(p).press('Escape');
  // a slow machine: the box mounts a while after the key that opens it, and the next key comes before that
  await p.evaluate(() => { const r = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = f => setTimeout(() => r(f), 60); });
  for (const [ks, want] of [['c w', 'Our PowerShell'], ['i Z', 'ZMy PowerShell']]) {
    // from the composer (esc esc on a slow frame leaves the keys there): k reads the thread, gg its top
    await p.keyboard.press('k'); await p.keyboard.press('g'); await p.keyboard.press('g'); await settle(p);
    await p.keyboard.press('0');
    for (const k of ks.split(' ')) await p.keyboard.press(k);
    await box.waitFor();
    await p.waitForFunction(() => document.querySelector('#status .vim')?.textContent === 'INSERT', null, { timeout: 2000 }).catch(() => {});
    assert.equal(await mode(p), 'INSERT', `${ks} ends in INSERT`);
    if (ks === 'c w') await p.keyboard.type('Our');
    assert.ok((await box.inputValue()).startsWith(want), `${ks}: ${JSON.stringify((await box.inputValue()).slice(0, 20))}`);
    await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
  }
});

await test('edit from the reader and a double-click: the cursor lands on the same character in the Markdown source', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('Intro line\n- **bold** item');
  await composer(p).press('Enter');   // enter sends, from a list item too
  const mine = p.locator('.pane.focus .keep.on .m-user', { hasText: 'Intro line' });
  await mine.waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  await composer(p).press('Escape');
  await p.keyboard.press('['); await p.keyboard.press('['); await settle(p);
  await p.keyboard.press('j'); await p.keyboard.press('0'); await settle(p);
  await p.keyboard.press('x');
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor();
  await p.waitForFunction(() => document.querySelector('#status .vim')?.textContent === 'NORMAL' && document.activeElement?.closest('.m-edit'), null, { timeout: 2000 }).catch(() => {});
  assert.equal(await box.inputValue(), 'Intro line\n- **old** item', 'x took the b, past the bullet and the stars');
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
  // a double-click on "item" selects that word in the edit box
  const li = mine.locator('li');
  const at = await li.evaluate(el => { const t = el.querySelector('p').lastChild; const r = document.createRange(); const i = t.textContent.indexOf('item'); r.setStart(t, i + 1); r.setEnd(t, i + 2); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
  await p.mouse.dblclick(at.x, at.y);
  await box.waitFor();
  await p.waitForFunction(() => document.querySelector('#status .vim')?.textContent === 'VISUAL', null, { timeout: 2000 }).catch(() => {});
  const [a, z] = await box.evaluate(el => window.__skein.at(el).slice(0, 2));
  assert.equal('Intro line\n- **bold** item'.slice(a, z), 'item');
});

await test('error row: Retry now retries the turn', async p => {
  await openChat(p, 'Bump lockfile to fix CI');
  const err = p.locator('.pane.focus .keep.on .err-row', { hasText: 'Rate limit reached' });
  await err.waitFor();
  await err.getByRole('button', { name: 'Retry now' }).click();
  await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Retrying' }).waitFor();
  await p.locator('.pane.focus .keep.on .m-asst', { hasText: 'browser preview' }).waitFor();
});

await test('mirror: switching to chat while the terminal is mid-turn waits for it, then gives chat the composer', async p => {
  await openMirror(p);
  const bar = p.locator('.pane.focus .keep.on .mirror');
  assert.ok((await bar.innerText()).includes('Chat takes over when this turn finishes'));
  assert.equal(await p.locator('.pane.focus .keep.on .compw .comp').count(), 0);
  await p.evaluate(() => window.__release());
  await p.locator('.pane.focus .keep.on .compw .comp').waitFor();
});

await test('mirror: Cancel while chat waits leaves the terminal driving, and Take back then takes it', async p => {
  await openMirror(p);
  const bar = p.locator('.pane.focus .keep.on .mirror');
  await bar.getByRole('button', { name: 'Cancel' }).click();
  await bar.getByRole('button', { name: 'Take back' }).waitFor();
  assert.ok((await bar.innerText()).includes('driving this thread in its terminal'));
  await p.evaluate(() => { window.__skein.api.chat.drive = (id, v) => window.__skein.api.threads.update(id, { drive: v }); });
  await bar.getByRole('button', { name: 'Take back' }).click();
  await p.locator('.pane.focus .keep.on .compw .comp').waitFor();
});

await test('mirror: holding j past the end of the reader never moves the sidebar', async p => {
  await openMirror(p);
  const side = () => p.evaluate(() => ({ cur: window.__skein.S.sideCursor, top: document.querySelector('#side .list, #side')?.scrollTop ?? 0, rows: document.querySelectorAll('#side .row.cur').length }));
  await keys(p, 'k k k k');   // the reader, a few lines up from the end
  const before = await side();
  // a held key: the first press, then repeats (keyboard.down again without up sends repeat: true)
  for (let i = 0; i < 30; i++) { await p.keyboard.down('j'); await settle(p, 15); }
  await p.keyboard.up('j'); await settle(p, 100);
  assert.deepEqual(await side(), before, 'the repeats stop at the bottom of the chat');
  await keys(p, 'k k');
  for (let i = 0; i < 20; i++) { await p.keyboard.down('ArrowDown'); await settle(p, 15); }
  await p.keyboard.up('ArrowDown'); await settle(p, 100);
  assert.deepEqual(await side(), before, 'the arrow too');
  // k held to the top, and ctrl-d / ctrl-u held, stay in the chat too
  await keys(p, 'k');
  for (let i = 0; i < 40; i++) { await p.keyboard.down('k'); await settle(p, 10); }
  await p.keyboard.up('k');
  await p.keyboard.down('Control');
  for (const c of ['d', 'u', 'd']) { for (let i = 0; i < 15; i++) { await p.keyboard.down(c); await settle(p, 10); } await p.keyboard.up(c); }
  await p.keyboard.up('Control'); await settle(p, 100);
  assert.deepEqual(await side(), before, 'k, ctrl-d and ctrl-u');
  await keys(p, 'Escape');
  // a fresh press there still moves the sidebar cursor (app NORMAL, as in the mockup), and holding it keeps moving it
  await keys(p, 'j');
  const one = await side();
  assert.notEqual(one.cur, before.cur);
  await p.evaluate(() => { window.__skein.S.sideCursor = 't1'; });   // room to move: this thread is near the end
  for (let i = 0; i < 3; i++) await p.keyboard.down('j');
  await p.keyboard.up('j'); await settle(p, 100);
  const steps = await p.evaluate(() => { const ids = [...document.querySelectorAll('#side .row[data-thread]')].map(r => r.dataset.thread); return ids.indexOf(window.__skein.S.sideCursor) - ids.indexOf('t1'); });
  assert.equal(steps, 3, 'a hold that starts on the sidebar cursor keeps moving it');
});

await test('subagent: a group where they were started, a row each that opens its popup in INSERT, ready to message it', async p => {
  await openChat(p, 'Fix session-restore race');
  const group = p.locator('.pane.focus .keep.on details.agents').last();
  assert.equal(await group.locator(':scope > summary').innerText(), 'Running 1 of 3 subagents', 'a run-style header');
  assert.equal(await group.locator(':scope > summary .spin').count(), 1);
  // after the command that came before them, in the order they happened, not in the run of steps
  assert.equal(await group.evaluate(g => g.previousElementSibling?.querySelector('.cx-sum, summary')?.textContent ?? ''), 'Run the sessions tests');
  const row = group.locator('.ag', { hasText: 'Test runner' });
  assert.equal(await row.locator('b').innerText(), 'Test runner');
  assert.equal(await row.locator('.at').innerText(), 'Run the sessions suite and report failures');
  assert.equal(await row.locator('.spin').count(), 1, 'a spinner while it runs');
  assert.equal(await group.locator('.ag', { hasText: 'Explore' }).locator('svg.i-agent').count(), 1, 'a done one keeps its icon, no tick');
  assert.equal(await p.locator('.pane.focus .keep.on .edited.subs').count(), 0, 'no card at the end of the turn');
  await row.click();
  const pop = p.locator('.peek.focus');
  await pop.waitFor();
  assert.equal(await pop.locator('.tb .pt .th').innerText(), 'Run the sessions suite and report failures', 'its task beside its name');
  assert.equal(await pop.locator('.cm-content').getAttribute('placeholder'), 'Message Test runner');
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  await pop.locator('.cm-content').pressSequentially('anything else?');
  await pop.locator('.cm-content').press('Enter');
  await pop.locator('.m-user', { hasText: 'anything else?' }).waitFor();
  await pop.locator('.m-asst', { hasText: 'Nothing else failed' }).waitFor();
});

await test('subagent without follow-ups: its turns show, under a locked composer that shows its model, and no footer', async p => {
  await openChat(p, 'Fix session-restore race');
  await p.locator('.pane.focus .keep.on .ag', { hasText: 'Explore' }).click();
  const pop = p.locator('.peek.focus');
  await pop.locator('.m-asst', { hasText: 'Three callers' }).waitFor();
  assert.equal(await pop.locator('.comp.locked').count(), 1, 'the composer, locked');
  assert.equal(await pop.locator('.comp.locked').innerText().then(t => t.includes("Claude Code subagents can't take follow-ups")), true);
  assert.equal(await pop.locator('.comp.locked .chip').innerText(), 'Haiku 4.5', 'its model');
  assert.equal(await pop.locator('.cm-content').count(), 0, 'nothing to type into');
  assert.ok(await pop.locator('.comp.locked .send').isDisabled());
  assert.equal(await pop.locator('.under').count(), 0, 'no footer');
  await settle(p);
  assert.equal(await mode(p), 'NORMAL', 'the popup reads instead of typing');
  // Add to Chat from the subagent quotes into its thread
  await dragIn(p, pop);
  await p.locator('.seltb').getByRole('button', { name: 'Add to Chat' }).click();
  await settle(p);
  assert.equal(await p.locator('.pane .compw .cm-content .tok').count(), 1, 'the quote is in the thread composer');
});

await test('/subagents lists them; picking opens the popup', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).pressSequentially('/subagents');
  await composer(p).press('Enter');
  await p.locator('.menu .mi', { hasText: 'Explore' }).waitFor();
  await p.keyboard.press('Enter');
  await p.locator('.peek.focus .tb .th').waitFor();
});

await test('side chat: no footer; Add to Side Chat first and on mod-l, Add to Chat second and on mod-shift-s', async p => {
  await openChat(p, 'Fix session-restore race');
  await p.locator('.pane.focus .keep.on .sc-link', { hasText: 'Why not a mutex here?' }).click();
  const pop = p.locator('.peek.focus');
  await pop.locator('.sc-anchor').waitFor();
  assert.ok((await pop.locator('.sc-anchor').innerText()).includes('reads lastActive before'));
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await pop.locator('.under').count(), 0, 'no footer');
  const sides = () => p.evaluate(() => window.__skein.S.threads.filter(t => t.side).length), before = await sides();
  // the bar lists this side chat first, each with its swapped key
  await dragIn(p, pop);
  const btns = p.locator('.seltb .btn');
  assert.deepEqual(await btns.allInnerTexts(), ['Add to Side Chat', 'Add to Chat']);
  assert.match(await btns.nth(0).getAttribute('title'), /L$/i, 'Add to Side Chat on mod-l');
  assert.match(await btns.nth(1).getAttribute('title'), /S$/i, 'Add to Chat on mod-shift-s');
  // Add to Chat: the parent thread's composer
  await p.locator('.seltb').getByRole('button', { name: 'Add to Chat' }).click();
  await settle(p);
  const main = p.locator('.pane .compw .cm-content').first();
  assert.ok((await main.inputValue()).includes('A mutex'), 'quote is in the thread composer');
  assert.equal(await p.locator('.pane .compw .cm-content .tok').count(), 1, 'drawn as a chip');
  // Add to Side Chat, by mod-l: this side chat's composer, no new side chat
  await p.locator('.sc-link', { hasText: 'Why not a mutex here?' }).first().click();
  const pop2 = p.locator('.peek.focus');
  await pop2.locator('.sc-anchor').waitFor();
  await dragIn(p, pop2);
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
  assert.equal(await pop2.locator('.compw .cm-content .tok').count(), 1, 'the quote is in this side chat');
  // and mod-shift-s: the parent thread's composer
  await dragIn(p, pop2);
  await p.keyboard.press(`${mod}+Shift+s`);
  await settle(p);
  assert.equal(await p.locator('.pane .compw .cm-content .tok').count(), 2, 'a second chip in the thread composer');
  assert.equal(await p.locator('.menu').count(), 0, 'no side chat chooser');
  assert.equal(await sides(), before, 'no new side chat');
});

await test('side chat replies: a Copy row and the time, no fork or side chat', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(p, 'Fix session-restore race');
  await p.locator('.pane.focus .keep.on .sc-link', { hasText: 'Why not a mutex here?' }).click();
  const pop = p.locator('.peek.focus');
  await pop.locator('.sc-anchor').waitFor();
  const row = pop.locator('.m-acts').last();
  await row.waitFor();
  assert.deepEqual(await row.locator('button').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label'))), ['Copy']);
  assert.match(await row.locator('.dim').innerText(), /ago|just now|[A-Z][a-z]{2} \d/);
  await p.mouse.move(0, 0);
  assert.equal(await row.locator('.dim').evaluate(el => getComputedStyle(el).opacity), '1', 'the latest reply\'s time shows without hover, as in a thread');
  await row.getByRole('button', { name: 'Copy' }).click();
  assert.ok((await p.evaluate(() => navigator.clipboard.readText())).includes('mutex'), 'copied the side chat reply');
});

await test('side chat popup: the context ring in its composer and the timeline beside it, as a thread has', async p => {
  await openChat(p, 'Fix session-restore race');
  await p.evaluate(() => window.__skein.api.threads.update('s1', { ctx: 18 }));
  await p.locator('.pane.focus .keep.on .sc-link', { hasText: 'Why not a mutex here?' }).click();
  const pop = p.locator('.peek.focus');
  await pop.locator('.sc-anchor').waitFor();
  await pop.locator('.cf [aria-label="Context usage: 18% used"]').waitFor();
  // the timeline shows from a second message on, as in a thread
  assert.equal(await pop.locator('.ticks button').count(), 0, 'no timeline for one message');
  const box = pop.locator('.compw .cm-content');
  await box.pressSequentially('And on Windows?');
  await box.press('Enter');
  await pop.locator('.ticks button').nth(1).waitFor({ state: 'attached' });
  // the narrow-width rule: away in a narrow popup, back once it is wide enough
  await pop.locator('.ticks.away').waitFor({ state: 'attached' });
  const g = await pop.locator('.rz-w').boundingBox();
  await p.mouse.move(g.x + g.width / 2, g.y + g.height / 2); await p.mouse.down();
  await p.mouse.move(40, g.y + g.height / 2, { steps: 8 }); await p.mouse.up();
  await pop.locator('.ticks:not(.away)').waitFor({ state: 'attached' });
});

await test('side chat links on one reply: h / l move the cursor between them; enter opens one', async p => {
  await openChat(p, 'Fix session-restore race');
  // a second side chat from the same reply
  await p.evaluate(async () => {
    const { api, S } = window.__skein, at = S.threads.find(t => t.id === 's1').parent.at;
    const t = await api.threads.create({ harness: 'claude', machine: 'local', dir: '~/projects/skein', view: 'chat', side: true, parent: { id: 't1', at } });
    await api.threads.update(t.id, { title: 'Second side chat' });
  });
  const links = p.locator('.pane.focus .keep.on .sc-links').first().locator('.sc-link');
  await links.nth(1).waitFor();
  await composer(p).press('Escape');
  await keys(p, 'k g g');
  const on = () => p.evaluate(() => document.querySelector('.pane.focus .keep.on .sc-link.rowcur')?.textContent ?? null);
  for (let i = 0; i < 12 && !(await on()); i++) await keys(p, 'j');
  const [first, second] = await links.allTextContents();
  assert.ok([first, second].includes(await on()), 'j lands on a link');
  await keys(p, '0');
  assert.equal(await on(), first, '0 goes to the first');
  await keys(p, 'l');
  assert.equal(await on(), second, 'l moves to the next one');
  await keys(p, 'l');
  assert.equal(await on(), second, 'and stops at the last');
  await keys(p, 'h');
  assert.equal(await on(), first, 'h moves back');
  await keys(p, '$');
  assert.equal(await on(), second, '$ goes to the last');
  await keys(p, 'Enter');
  await p.locator('.peek.focus .sc-anchor').waitFor();
});

await test('/sidechats offers New side chat; it opens a side chat popup in INSERT', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('/sidech');
  await composer(p).press('Enter');
  await p.locator('.menu .mi', { hasText: 'New side chat' }).click();
  const pop = p.locator('.peek.focus');
  await pop.waitFor();
  assert.equal(await pop.locator('.cm-content').getAttribute('placeholder'), 'Ask in this side chat');
});

await test('/side starts a side chat at once; /sidechats still lists them', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  const before = await p.evaluate(() => window.__skein.S.threads.filter(t => t.side).length);
  await composer(p).pressSequentially('/side');
  await p.locator('.menu .mi', { hasText: 'Manage side chats' }).waitFor();
  await p.locator('.menu .mi', { hasText: 'New side chat' }).click();
  const pop = p.locator('.peek.focus');
  await pop.waitFor();
  assert.equal(await pop.locator('.cm-content').getAttribute('placeholder'), 'Ask in this side chat');
  assert.equal(await p.evaluate(() => window.__skein.S.threads.filter(t => t.side).length), before + 1, 'one new side chat');
});

await test('fork: the branch button opens a new thread with the history so far', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .m-acts').hover();
  await p.locator('.pane.focus .keep.on .m-acts [aria-label="Fork into a new thread"]').click();
  await p.locator('.toast', { hasText: 'Forked' }).waitFor();
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'Add a timestamp' }).waitFor();
  // a line after the carried turns links back to the thread it came from, as a side chat's anchor does
  const link = p.locator('.pane.focus .keep.on .fork-line');
  assert.equal(await p.locator('.pane.focus .keep.on .col[data-read] > :first-child.fork-line').count(), 0, 'after the earlier messages, not above them');
  assert.equal((await link.innerText()).trim(), 'Forked from Add timestamps to chat rows');
  await link.click();
  await p.locator('.pane.focus .tab.on', { hasText: 'Add timestamps to chat rows' }).waitFor();
});

await test('/fork forks at the last reply, as the branch button does', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('/fork');
  await p.locator('.menu .mi', { hasText: 'Fork into a new thread' }).waitFor();
  assert.equal(await p.locator('.menu .mi', { hasText: 'Fork' }).count(), 1, 'one /fork row');
  await composer(p).press('Enter');
  await p.locator('.toast', { hasText: 'Forked' }).waitFor();
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'Add a timestamp' }).waitFor();
  assert.equal(await composer(p).inputValue(), '', 'nothing is sent');
});

await test('deleting a side chat started from a selection takes its mark off the reply; Undo puts it back', async p => {
  await openChat(p, 'Fix session-restore race');
  const marks = () => p.evaluate(() => CSS.highlights.get('note')?.size ?? 0);
  const b = await p.locator('.pane.focus .keep.on .m-asst p').last().boundingBox();
  await p.mouse.move(b.x + 4, b.y + 8); await p.mouse.down(); await p.mouse.move(b.x + 120, b.y + 8, { steps: 6 }); await p.mouse.up();
  await p.locator('.seltb').getByRole('button', { name: 'Add to Side Chat' }).click();
  await p.locator('.menu .mi', { hasText: 'New side chat' }).click();
  const pop = p.locator('.peek.focus');
  await pop.locator('.compw .cm-content .tok').waitFor();
  await settle(p);
  assert.equal(await marks(), 1, 'the quoted words are marked in the reply');
  const name = await p.evaluate(() => window.__skein.S.threads.find(t => t.side && t.id !== 's1').title);
  await p.locator('.pane .keep.on .compw .cm-content').first().click();
  await composer(p).pressSequentially('/sidechats');
  await composer(p).press('Enter');
  const row = p.locator('.menu .mi', { hasText: name });
  await row.hover();
  await row.getByRole('button', { name: 'Delete' }).click({ force: true });
  await p.locator('.toast', { hasText: `Deleted ${name}` }).waitFor();
  await p.keyboard.press('Escape');
  await settle(p);
  assert.equal(await marks(), 0, 'the mark goes with the side chat');
  await p.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await settle(p);
  assert.equal(await marks(), 1, 'Undo brings it back');
});

await test('/sidechats rows: r renames, d deletes (Undo brings it back), t moves it to the threads', async p => {
  await openChat(p, 'Fix session-restore race');
  const open = async (name = 'Why not a mutex here?') => {
    await composer(p).pressSequentially('/sidechats');
    await composer(p).press('Enter');
    await p.locator('.menu .mi', { hasText: name }).waitFor();
  };
  await open();
  const row = p.locator('.menu .mi', { hasText: 'Why not a mutex here?' });
  await row.hover();
  for (const name of ['Rename', 'Move to threads', 'Delete']) assert.equal(await row.getByRole('button', { name }).count(), 1, `${name} on the row`);
  // to the row by keys, then r: the rename field with the old name
  await p.keyboard.press('Escape');
  await keys(p, 'j');
  await keys(p, 'r');
  const field = p.locator('.menu .m-s input');
  await field.waitFor();
  assert.equal(await field.inputValue(), 'Why not a mutex here?');
  await field.fill('Mutex question');
  await p.keyboard.press('Enter');
  await p.locator('.pane.focus .keep.on .sc-link', { hasText: 'Mutex question' }).waitFor();
  // d deletes: gone from the reply and the menu; Undo brings it back
  await open('Mutex question');
  await p.keyboard.press('Escape');
  await keys(p, 'j');
  await keys(p, 'd');
  await p.locator('.toast', { hasText: 'Deleted Mutex question' }).waitFor();
  assert.equal(await p.locator('.menu .mi', { hasText: 'Mutex question' }).count(), 0, 'gone from the list at once');
  await p.locator('.pane.focus .keep.on .sc-link', { hasText: 'Mutex question' }).waitFor({ state: 'detached' });
  await p.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await p.locator('.pane.focus .keep.on .sc-link', { hasText: 'Mutex question' }).waitFor();
  // t: a thread of its own, in the sidebar, opened as a tab
  await composer(p).click();
  await open('Mutex question');
  await p.locator('.menu .mi', { hasText: 'Mutex question' }).hover();
  await p.locator('.menu .mi', { hasText: 'Mutex question' }).getByRole('button', { name: 'Move to threads' }).click({ force: true });
  await p.locator('.toast', { hasText: 'Moved to threads' }).waitFor();
  await p.locator('#side .row', { hasText: 'Mutex question' }).waitFor();
  assert.equal(await p.evaluate(() => window.__skein.S.threads.find(t => t.id === 's1').side), false);
  assert.equal(await p.locator('.pane .sc-link', { hasText: 'Mutex question' }).count(), 0, 'no longer a side chat link');
});

await test('model and permission pickers change the chips', async p => {
  await openChat(p, 'Fix session-restore race');
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]').click();
  await p.locator('.menu .mi', { hasText: 'Sonnet 5.5' }).click();
  await p.locator('.pane.focus .keep.on .cf .chip', { hasText: 'Sonnet 5.5' }).waitFor();
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]').click();
  await p.locator('.menu.model .eff .et span').getByText('High', { exact: true }).click();
  await p.locator('.pane.focus .keep.on .cf .chip', { hasText: 'High' }).waitFor();
  await p.keyboard.press('Escape');
  await p.locator('.pane.focus .keep.on .cf .chip[title="Permissions"]').click();
  await p.locator('.menu .mi', { hasText: 'Plan mode' }).click();
  await p.locator('.pane.focus .keep.on .cf .chip', { hasText: 'Plan mode' }).waitFor();
  // bypass is offered too (the SDK's bypassPermissions)
  await p.locator('.pane.focus .keep.on .cf .chip[title="Permissions"]').click();
  await p.locator('.menu .mi', { hasText: 'Bypass permissions' }).click();
  await p.locator('.pane.focus .keep.on .cf .chip', { hasText: 'Bypass permissions' }).waitFor();
});

await test('Codex pickers: its approval presets and its models with their own effort levels', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .cf .chip[title="Permissions"]').click();
  const menu = p.locator('.menu').last();
  await menu.waitFor();
  assert.deepEqual(await menu.locator('.mi .ml').allInnerTexts(), ['Read only', 'Ask for approval', 'Approve for me', 'Full access'], 'Codex desktop\'s modes and the TUI\'s Read only, least access first');
  assert.equal(await menu.locator('.mi:has(.i-check) .ml').innerText(), 'Ask for approval', 'no mode set: Codex\'s workspace preset, you approving');
  await menu.locator('.mi', { hasText: 'Full access' }).click();
  const full = p.locator('.pane.focus .keep.on .cf .chip', { hasText: 'Full access' });
  await full.waitFor();
  assert.equal(await full.locator('.i-shieldAlert').count(), 1, 'the chip shows the mode\'s icon');
  assert.ok(await full.evaluate(e => e.classList.contains('warn')), 'the chip is in the warning tone');
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]').click();
  const mm = p.locator('.menu.model');
  await mm.waitFor();
  assert.deepEqual(await mm.locator('.mi .ml').allInnerTexts(), ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.3 Astra', 'Fast']);
  assert.deepEqual(await mm.locator('.eff .et span').allInnerTexts(), ['Low', 'Medium', 'High', 'X-High']);
  await mm.locator('.mi', { hasText: 'GPT-6.2 Astra' }).click();
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]', { hasText: 'GPT-6.2 Astra' }).waitFor();
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]').click();
  assert.deepEqual(await p.locator('.menu.model .eff .et span').allInnerTexts(), ['Low', 'Medium', 'High']);
  assert.equal(await p.locator('.menu.model .mi', { hasText: 'Ultracode' }).count(), 0, 'no Ultracode for Codex');
  await p.keyboard.press('Escape');
});

await test('composer controls: j from the text walks the row, enter presses', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).press('Escape');
  await p.keyboard.press('j');
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on .cf > .kcur').count(), 'a control is marked');
  await p.keyboard.press('l');
  assert.equal(await p.locator('.pane.focus .keep.on .cf > .kcur').getAttribute('title'), 'Permissions');
  await p.keyboard.press('Enter');
  await p.locator('.menu .mi', { hasText: 'Read only' }).waitFor();
  await p.keyboard.press('Escape');
});

await test('edit box controls: enter on permissions or model opens its menu and the edit stays open', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const edit = p.locator('.pane.focus .keep.on .m-edit');
  await composer(p).press('Escape');
  await keys(p, 'k g g'); await settle(p);
  await p.keyboard.press('0');
  await p.keyboard.press('i');
  await edit.locator('.cm-content').waitFor();
  await p.waitForFunction(() => document.querySelector('#status .vim')?.textContent === 'INSERT' && document.activeElement?.closest('.m-edit'), null, { timeout: 2000 }).catch(() => {});
  await p.keyboard.press('Escape');
  await p.keyboard.press('j');
  await settle(p);
  const mark = edit.locator('.cf > .kcur');
  await p.keyboard.press('l');
  assert.equal(await mark.getAttribute('title'), 'Permissions');
  await p.keyboard.press('Enter');
  const perms = p.locator('.menu.perms');
  await perms.waitFor();
  assert.equal(await edit.count(), 1, 'the edit box stays open under its menu');
  await p.keyboard.press('Escape');
  await perms.waitFor({ state: 'detached' });
  assert.equal(await edit.count(), 1, 'esc closes only the menu');
  assert.equal(await mark.getAttribute('title'), 'Permissions', 'the keys are back on the chip');
  // a pick redraws the chip: the mark stays on it
  await p.keyboard.press('Enter');
  await perms.waitFor();
  await p.keyboard.press('G');
  const last = await perms.locator('.mi .ml').last().innerText();
  await p.keyboard.press('Enter');
  await perms.waitFor({ state: 'detached' });
  await edit.locator('.cf .chip[title="Permissions"]', { hasText: last }).waitFor();
  assert.equal(await edit.count(), 1, 'a pick keeps the edit box open');
  assert.equal(await mark.getAttribute('title'), 'Permissions');
  await p.keyboard.press('l');
  assert.equal(await mark.getAttribute('title'), 'Model and effort');
  await p.keyboard.press('Enter');
  await p.locator('.menu.model').waitFor();
  assert.equal(await edit.count(), 1, 'the model picker leaves the edit box open too');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');   // out of its search field, then the menu
  await p.locator('.menu.model').waitFor({ state: 'detached' });
  assert.equal(await mark.getAttribute('title'), 'Model and effort');
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
});

await test('images: attach shows a thumbnail, x removes it, it is sent', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await p.locator('.pane.focus .keep.on .comp input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  await p.locator('.pane.focus .keep.on .atts .att img').waitFor();
  assert.ok(!(await p.locator('.pane.focus .keep.on .send').isDisabled()), 'an image alone can be sent');
  await p.locator('.pane.focus .keep.on .att [aria-label="Remove image"]').click();
  assert.equal(await p.locator('.pane.focus .keep.on .atts').count(), 0);
  await p.locator('.pane.focus .keep.on .comp input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  await composer(p).fill('see this');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-user .m-img').waitFor();
});

/** A plain PNG of w x h pixels, for an image taller than a few lines of text. */
async function pngOf(w, h) {
  const { deflateSync, crc32 } = await import('node:zlib');
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  const rows = Buffer.alloc((w * 3 + 1) * h, 0xcc); for (let y = 0; y < h; y++) rows[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

await test('images: j and k cross a tall image to the text on its other side', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .comp input[type=file]').setInputFiles({ name: 'tall.png', mimeType: 'image/png', buffer: await pngOf(260, 420) });
  await composer(p).fill('Browser comments: the text under a tall image');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-user .m-img').last().waitFor();
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .keep.on .m-user .m-img')].pop().getBoundingClientRect().height > 400);
  await settle(p, 400);
  const at = () => p.evaluate(() => {
    const row = document.querySelector('.pane.focus .keep.on .rowcur'), n = row ?? [...(CSS.highlights.get('vcur') ?? [])][0]?.startContainer, el = n && (n.nodeType === 1 ? n : n.parentElement);
    const u = [...document.querySelectorAll('.pane.focus .keep.on .m-user')].pop();
    return el && u.contains(el) ? 'mine' : el?.closest('.pane.focus .keep.on [data-read]') ? 'above' : 'none';
  });
  await composer(p).press('Escape');
  await keys(p, '[ [');   // the text of your last message, below its image
  assert.equal(await at(), 'mine');
  await keys(p, 'k');      // up over the image, to the reply before it
  assert.equal(await at(), 'above');
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'still reading');
  await keys(p, 'j');      // and back down over it: the message, not the composer
  assert.equal(await at(), 'mine');
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'still reading');
});

await test('code blocks: fences are coloured in their language in the composer, your message and replies, light and dark', async p => {
  await openChat(p, 'Profile slow orders query');
  const sx = k => p.evaluate(k => { const d = document.createElement('i'); d.style.color = `var(--sx-${k})`; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, k);
  const colour = (scope, text) => scope.locator('span', { hasText: new RegExp(`^${text}$`) }).first().evaluate(e => getComputedStyle(e).color);
  // a reply's SQL, by the same grammar as the Markdown preview
  const reply = p.locator('.pane.focus .keep.on .m-asst', { hasText: 'sequential scan' });
  assert.equal(await colour(reply.locator('pre'), 'CREATE'), await sx('k'));
  // the composer colours a fence's code as you type it; its Markdown stays as typed
  await composer(p).click();
  await p.keyboard.insertText('Apply this:\n\n```python\ndef handle(job):\n    return 3\n```\n\n```diff\n-retries = 3\n+retries = 5\n```');
  const field = p.locator('.pane.focus .keep.on .compw .cm-content');
  await p.waitForFunction(c => [...document.querySelectorAll('.pane.focus .keep.on .compw .cm-line span')].some(e => e.textContent === 'def' && getComputedStyle(e).color === c), await sx('k'));
  assert.equal(await colour(field, '3'), await sx('n'));
  assert.equal(await field.locator('.cm-line').first().locator('span').count(), 0, 'its prose is not coloured');
  // sent, your message draws the same colours; diff, which the small highlighter doesn't know, by its grammar
  await p.keyboard.press('Enter');
  const mine = p.locator('.pane.focus .keep.on .mt.prose', { hasText: 'Apply this' });
  await mine.locator('.cblk').nth(1).waitFor();
  assert.deepEqual(await mine.locator('.cb-head').evaluateAll(h => h.map(e => e.dataset.lang)), ['Python', 'diff']);
  await mine.locator('pre .sx-d').first().waitFor();
  assert.equal(await mine.locator('pre .sx-d').first().innerText(), '-retries = 3');
  assert.equal(await mine.locator('pre .sx-s').first().innerText(), '+retries = 5');
  assert.equal(await colour(mine, 'def'), await sx('k'));
  // light: the light theme's tokens
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  assert.equal(await colour(mine, 'def'), await sx('k'));
  assert.equal(await mine.locator('pre .sx-d').first().evaluate(e => getComputedStyle(e).color), await p.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--red)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }));
});

await test('diagrams: a reply\'s mermaid fence draws as a diagram in the theme\'s colours; one that can\'t be drawn shows its code and why', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('Draw a diagram');
  await composer(p).press('Enter');
  const reply = p.locator('.pane.focus .keep.on .m-asst').last();
  await reply.locator('.mmd .mmd-view svg').waitFor();
  assert.ok((await reply.locator('.mmd .mmd-view svg').textContent()).includes('Composer'), 'the flowchart\'s labels');
  assert.equal(await reply.locator('.mmd').getAttribute('data-ml'), '2-8', 'the whole fence is its source');
  assert.equal(await reply.locator('.mmd .cb-head').getAttribute('data-lang'), 'mermaid');
  // the broken one: its code, as a code block, and the parser's reason under it
  const bad = reply.locator('.cblk', { hasText: 'A -->' });
  assert.equal(await bad.locator('pre.code').count(), 1);
  assert.match(await bad.locator('.mmd-err').innerText(), /^Couldn't draw this diagram: Parse error on line 3$/);
  assert.equal(await bad.locator('.mmd-tg').count(), 0, 'nothing to switch to');
  // the boxes are the theme's: --bg on the code block's --bg-2, redrawn when the theme changes
  const fill = () => p.evaluate(() => { const r = [...document.querySelectorAll('.pane.focus .keep.on .mmd-view svg .node rect')][0]; return r && getComputedStyle(r).fill; });
  const bg = () => p.evaluate(() => { const d = document.createElement('div'); d.style.color = 'var(--bg)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; });
  for (const theme of ['light', 'dark']) {
    await p.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
    const want = await bg();
    for (let i = 0; i < 40 && (await fill()) !== want; i++) await settle(p, 50);
    assert.equal(await fill(), want, `${theme}: node boxes are --bg`);
  }
});

await test('diagrams: the reader takes a diagram as one row; enter opens it large, g p shows its code and back, y copies it; the mouse does the same', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('Draw a diagram');
  await composer(p).press('Enter');
  const reply = p.locator('.pane.focus .keep.on .m-asst').last(), dg = reply.locator('.mmd').first();
  await dg.locator('.mmd-view svg').waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  await reply.getByText('How a message reaches the agent').click();
  await settle(p);
  await keys(p, 'j');
  assert.equal(await reply.locator('.mmd.rowcur').count(), 1, 'the cursor is on the diagram, as a row');
  await keys(p, 'Enter');
  await p.locator('.lightbox img.vec').waitFor();
  await keys(p, 'Escape');
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
  assert.equal(await reply.locator('.mmd.rowcur').count(), 1, 'back on the diagram');
  await keys(p, 'y');
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'flowchart LR\n  C[Composer] -->|send| Q{Running?}\n  Q -->|yes| U[Queue]\n  Q -->|no| A[Agent]\n  U --> A');
  // g p: its code, with the cursor on the code's first line; j moves through the code as through any code block
  await keys(p, 'g p');
  await dg.locator('pre.code').waitFor();
  assert.equal(await dg.locator('.mmd-tg').getAttribute('aria-label'), 'Show diagram');
  const at = () => p.evaluate(() => { const r = [...(CSS.highlights.get('vcur') ?? [])][0]; return r?.startContainer.parentElement?.closest('pre')?.textContent.split('\n')[0] ?? null; });
  assert.equal(await at(), 'flowchart LR', 'the cursor is in the code');
  await keys(p, 'j');
  assert.equal(await p.evaluate(() => { const r = [...CSS.highlights.get('vcur')][0]; return r.startContainer.textContent.trim().length > 0 && !!r.startContainer.parentElement.closest('.mmd pre'); }), true, 'on the next line of code');
  // and back: the diagram, the cursor on it
  await keys(p, 'g p');
  await dg.locator('.mmd-view svg').waitFor();
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .mmd.rowcur').length === 1);
  await keys(p, 'j');
  assert.equal(await reply.locator('.mmd.rowcur').count(), 0, 'j goes on past it');
  // the mouse: Show code and Show diagram, and a click on the drawing opens it large
  await dg.hover();
  await dg.getByRole('button', { name: 'Show code' }).click();
  await dg.locator('pre.code').waitFor();
  await dg.getByRole('button', { name: 'Show diagram' }).click();
  await dg.locator('.mmd-view svg').click();
  await p.locator('.lightbox img.vec').waitFor();
  await p.locator('.lightbox').click();
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
});

await test('images: a reply\'s Markdown images draw from the thread\'s folder; the reader lands on one and enter opens it; a missing one is a link', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('Show me the images');
  await composer(p).press('Enter');
  const reply = p.locator('.pane.focus .keep.on .m-asst').last();
  await reply.locator('img.md-img').waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  await p.waitForFunction(() => { const i = [...document.querySelectorAll('.pane.focus .keep.on .m-asst img.md-img')].pop(); return i?.complete && i.naturalWidth > 0; });
  const box = await reply.locator('img.md-img').boundingBox();
  assert.ok(box.width <= 461 && box.height <= 361, `fits the shared size: ${box.width} × ${box.height}`);
  assert.equal(await reply.locator('a.clink', { hasText: 'Old logo' }).count(), 1, 'an image that can\'t be read is a link to it');
  // the reader: down from the first line onto the picture (a row), enter opens it, esc gives the keys back
  await reply.getByText('Here is the screenshot').click();
  await settle(p);
  await keys(p, 'j');
  assert.equal(await p.locator('.pane.focus .keep.on .m-asst .m-pic.rowcur').count(), 1, 'the cursor is on the picture');
  await keys(p, 'Enter');
  await p.locator('.lightbox img').waitFor();
  await keys(p, 'Escape');
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
  assert.equal(await p.locator('.pane.focus .keep.on .m-asst .m-pic.rowcur').count(), 1, 'back on the picture');
  // a click opens it too
  await reply.locator('img.md-img').click();
  await p.locator('.lightbox img').waitFor();
  await p.locator('.lightbox').click();
  await p.waitForFunction(() => !document.querySelector('.lightbox'));
});

await test('images: a message of only images is reachable; its images and Show more are rows', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  const send = async h => {
    await p.locator('.pane.focus .keep.on .comp input[type=file]').setInputFiles({ name: 'pic.png', mimeType: 'image/png', buffer: await pngOf(260, h) });
    await p.locator('.pane.focus .keep.on .atts .att img').waitFor();
    await composer(p).press('Enter');
    await p.waitForFunction(n => document.querySelectorAll('.pane.focus .keep.on .m-user .m-pic').length >= n, h > 300 ? 2 : 1);
  };
  await send(120); await send(420);
  await p.locator('.pane.focus .keep.on .m-user .m-more').last().waitFor();
  await settle(p, 400);
  const cur = () => p.evaluate(() => {
    const r = document.querySelector('.pane.focus .keep.on .rowcur'), us = [...document.querySelectorAll('.pane.focus .keep.on .m-user')];
    return r ? `${r.matches('.m-pic') ? 'pic' : r.matches('.m-more') ? 'more' : 'row'}${us.findIndex(u => u.contains(r)) - us.length}` : 'text';
  });
  await composer(p).press('Escape');
  await keys(p, '[ [');
  assert.equal(await cur(), 'pic-1', 'your last message: its image');
  assert.equal(await p.locator('.pane.focus .keep.on .m-user').last().locator('.m-clip.shut').count(), 1, 'landing on the picture leaves it shut');
  await keys(p, 'j');
  assert.equal(await cur(), 'more-1', 'then its Show more');
  await keys(p, 'Enter');
  assert.equal(await p.locator('.pane.focus .keep.on .m-user').last().locator('.m-clip.shut').count(), 0, 'enter opens it');
  assert.equal(await cur(), 'more-1', 'the cursor stays on Show less');
  await keys(p, 'k');
  assert.equal(await cur(), 'pic-1');
  await keys(p, 'k');
  assert.notEqual(await cur(), 'pic-1', 'k goes on above it');
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'still reading');
  await keys(p, '[ [');
  assert.equal(await cur(), 'pic-2', 'the message before: a short picture, no Show more');
  await keys(p, 'j');
  assert.ok(!['pic-2', 'text-composer'].includes(await cur()), 'j goes on to the reply below it');
  await keys(p, 'k');
  assert.equal(await cur(), 'pic-2', 'and k comes back to the picture');
  await keys(p, 'Enter');
  await p.locator('.lightbox img').waitFor();
  await p.keyboard.press('Escape');
  await p.locator('.lightbox').waitFor({ state: 'detached' });
});

await test('images: j from Show less of a tall message goes on to the reply below, not the composer', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .comp input[type=file]').setInputFiles({ name: 'pic.png', mimeType: 'image/png', buffer: await pngOf(260, 1400) });
  await p.locator('.pane.focus .keep.on .atts .att img').waitFor();
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-user .m-more').last().waitFor();
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  await settle(p, 400);
  // where the cursor is: a row of your last message, or below it (the reply), or in it
  const cur = () => p.evaluate(() => {
    const u = [...document.querySelectorAll('.pane.focus .keep.on .m-user')].pop(), r = document.querySelector('.pane.focus .keep.on .rowcur');
    if (r) return u.contains(r) ? (r.matches('.m-more') ? 'more' : r.matches('.m-pic') ? 'pic' : 'mine') : u.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING ? 'below' : 'above';
    const n = CSS.highlights.get('vcur')?.values().next().value?.startContainer ?? getSelection().focusNode;
    return !n ? 'none' : u.contains(n) ? 'mine' : u.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING ? 'below' : 'above';
  });
  await composer(p).press('Escape');
  await keys(p, '[ [ j');
  assert.equal(await cur(), 'more', 'on Show more');
  await keys(p, 'Enter');
  await settle(p, 400);   // the message opens taller than the screen: Show less, with the cursor on it, is below it
  assert.equal(await cur(), 'more', 'the cursor stays on Show less');
  await keys(p, 'j');
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'still reading, not in the composer');
  assert.equal(await cur(), 'below', 'j goes on to the reply below');
  await keys(p, 'k');
  assert.equal(await cur(), 'more', 'and k comes back to Show less');
});

await test('quote: a selection goes into the composer as a chip (mod-l)', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await p.evaluate(() => {
    const el = document.querySelector('.pane.focus .keep.on .m-asst p').firstChild; const r = document.createRange();
    r.setStart(el, 0); r.setEnd(el, 20); getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on .compw .cm-content .tok').count(), 1);
  assert.equal(await mode(p), 'INSERT');
});

await test('quote toolbar: a mouse drag shows Add to Chat', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const para = p.locator('.pane.focus .keep.on .m-asst p').first();
  const b = await para.boundingBox();
  await p.mouse.move(b.x + 4, b.y + 8); await p.mouse.down(); await p.mouse.move(b.x + 160, b.y + 8, { steps: 6 }); await p.mouse.up();
  await p.locator('.seltb').waitFor();
  assert.equal(await mode(p), 'VISUAL');
  const gaps = await p.evaluate(() => { const bar = document.querySelector('.seltb').getBoundingClientRect(), [a, c] = [...document.querySelectorAll('.seltb .btn')].map(e => e.getBoundingClientRect()), i = document.querySelector('.seltb i').getBoundingClientRect();
    return [a.left - bar.left - 1, i.left - a.right, c.left - i.right, bar.right - 1 - c.right].map(Math.round); });
  assert.deepEqual(gaps, [3, 3, 3, 3], 'both buttons sit the same distance from the edges and the divider');
  await p.locator('.seltb').getByRole('button', { name: 'Add to Chat' }).click();
  assert.equal(await p.locator('.pane.focus .keep.on .compw .cm-content .tok').count(), 1);
});

await test('edited card: totals, three files then Show N more, each line a reader row (j / k, l / h, enter)', async p => {
  await openChat(p, 'Migrate ETL config to TOML');
  const card = p.locator('.pane.focus .keep.on .edited');
  await card.waitFor();
  const files = () => card.locator('.ec-file').evaluateAll(els => els.map(e => e.innerText.replace(/\s+/g, ' ').trim()));
  assert.equal((await card.locator('.ec-head').innerText()).replace(/\s+/g, ' ').trim(), 'Edited 5 files +96 −33 View changes');
  assert.deepEqual(await files(), ['loaders/config.py +43 −18', 'loaders/compat.py +23 −0', 'configs/orders.toml +12 −0'], 'one row per file, edits to the same file summed');
  assert.equal(await card.locator('.ec-file .ec-dir').first().innerText(), 'loaders/', 'the folder is dimmed apart from the name');
  const more = card.locator('.ec-more');
  assert.equal(await more.innerText(), 'Show 2 more files');
  await more.click();
  assert.equal((await files()).length, 5);
  assert.equal(await more.innerText(), 'Collapse files');
  await more.click();
  assert.equal((await files()).length, 3);
  assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth), 'nothing spills sideways');
  // the reader (this thread's terminal drives it, so k reads at once): up onto Show 2 more files, then l / h / enter
  for (let i = 0; i < 8 && !(await more.evaluate(e => e.classList.contains('rowcur'))); i++) await keys(p, 'k');
  assert.ok(await more.evaluate(e => e.classList.contains('rowcur')), 'Show more is a row');
  await keys(p, 'l'); assert.equal((await files()).length, 5, 'l shows the rest');
  await keys(p, 'h'); assert.equal((await files()).length, 3, 'h collapses them');
  await keys(p, 'Enter'); assert.equal((await files()).length, 5, 'enter toggles');
  assert.ok(await more.evaluate(e => e.classList.contains('rowcur')), 'the cursor stays on it');
  await keys(p, 'k');
  assert.equal(await p.locator('.pane.focus .keep.on .ec-file.rowcur').innerText().then(t => t.split(/\s/)[0]), 'tests/test_config.py', 'k: the file above');
  await keys(p, 'k k k k k');
  assert.ok(await card.locator('.ec-head').evaluate(e => e.classList.contains('rowcur')), 'the header is a row');
  assert.equal(await card.locator('.ec-head .kcur').innerText(), 'View changes', 'its button is ringed');
  await keys(p, 'j Enter');
  await p.waitForFunction(() => { const { S } = window.__skein; const walk = n => n.type === 'pane' ? n.tabs : [...walk(n.a), ...walk(n.b)]; return S.workspaces.some(w => walk(w.tree).some(t => t.kind === 'file' && t.path === 'loaders/config.py')); });
});

await test('edited card: View changes opens Changes on that turn, not the thread\'s latest', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .edited .ec-view').click();
  const ch = p.locator('.changes'), scope = ch.locator('[data-k=scope]');
  await ch.getByText('No snapshot of that turn').waitFor();   // Skein took no snapshot when it ran
  // the reply's turn, then a later one: View changes shows the reply's, named as an earlier turn
  await p.evaluate(() => { const t = { thread: 't3', root: '~/projects/skein', machine: 'local', base: 'HEAD' }; window.__skein.addTurn({ ...t, at: Date.now() - 5000 }); window.__skein.addTurn({ ...t, at: Date.now() }); });
  await p.locator('#side').getByText('Add timestamps to chat rows', { exact: true }).first().click();
  await p.locator('.pane .edited .ec-view').first().click();
  await scope.filter({ hasText: 'Earlier agent turn' }).waitFor();
  await ch.locator('.cfile').first().waitFor();
  // picking a scope lets the pin go: Last agent turn is the latest again
  await scope.click(); await p.locator('.menu .mi', { hasText: 'Uncommitted' }).click();
  await scope.click(); await p.locator('.menu .mi', { hasText: 'Last agent turn' }).click();
  await scope.filter({ hasText: 'Last agent turn' }).waitFor();
});

await test('folds: Compact shuts a finished turn under Worked for; zr Balanced, zr Detailed, zm back; zR / zM open and shut all', async p => {
  await openChat(p, 'Fix session-restore race');
  const st = () => p.evaluate(() => {
    const d = [...document.querySelectorAll('.pane.focus .keep.on .reply')][0];
    const turn = d.querySelector('details.tool.turn'), runs = [...d.querySelectorAll('details.tool.run')];
    return { head: turn.querySelector(':scope > summary').innerText.trim(), turn: turn.open, runs: runs.map(r => r.open), edited: !!d.querySelector(':scope > .edited'), steps: [...d.querySelectorAll('.run .fold-b > details.tool')].map(x => x.open) };
  });
  let s = await st();
  assert.match(s.head, /^Worked for \d/, 'the header is the duration');
  assert.doesNotMatch(s.head, /m 0\d/, 'no zero-padded seconds: 1m 6s, not 1m 06s');
  assert.ok(!s.turn && s.edited, 'Compact: shut, with the edited files below');
  assert.ok(!(await p.locator('.pane.focus .keep.on .reply').first().innerText()).match(/tool calls|failed/), 'no counts in the header');
  await openAll(p); await keys(p, 'z Shift+M'); await settle(p);
  await keys(p, 'z r'); s = await st();
  assert.ok(s.turn && s.runs.every(o => !o) && s.edited, `Balanced: open, runs shut, the edited files still below (${JSON.stringify(s)})`);
  await keys(p, 'z r'); s = await st();
  assert.ok(s.turn && s.runs.every(o => o), 'Detailed: every run open');
  await keys(p, 'z m z m'); s = await st();
  assert.ok(!s.turn, 'zm zm: back to Compact');
  await keys(p, 'z Shift+R'); s = await st();
  assert.ok(s.turn && s.runs.every(o => o) && s.steps.every(o => o), 'zR opens every fold');
  await keys(p, 'z Shift+M'); s = await st();
  assert.ok(!s.turn, 'zM shuts them');
});

await test('folds: an open thought ends at its last line, and no Markdown leaves a gap under its last block', async p => {
  await openChat(p, 'Fix session-restore race');
  await keys(p, 'z Shift+R'); await settle(p);
  const b = p.locator('.pane.focus .keep.on .think-b').first();
  assert.match(await b.textContent(), /read\.$/, 'the trailing blank lines are gone');
  const { box, line, text } = await b.evaluate(e => { const r = document.createRange(); r.selectNodeContents(e); return { box: e.clientHeight, line: parseFloat(getComputedStyle(e).lineHeight), text: r.getBoundingClientRect().height }; });
  assert.ok(box < Math.ceil(text / line) * line + 2, `the box is as tall as its lines of text (${box}px for ${text}px of text, ${line}px lines)`);
  // and no Markdown block (a reply's list, table or code block) leaves a margin under the last one
  const gaps = await p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on .prose > :last-child')].map(e => getComputedStyle(e).marginBottom).filter(m => m !== '0px'));
  assert.deepEqual(gaps, []);
});

await test('folds: the Agent work setting sets the density for every thread', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).press('Escape');
  await p.keyboard.press(`${mod}+k`);
  await p.keyboard.type('Detailed');
  await p.keyboard.press('Enter');
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on details.tool.turn').first().evaluate(d => d.open), 'Detailed: the finished turn is open');
  await p.keyboard.press(`${mod}+k`); await p.keyboard.type('Compact'); await p.keyboard.press('Enter'); await settle(p);
  assert.ok(!(await p.locator('.pane.focus .keep.on details.tool.turn').first().evaluate(d => d.open)), 'Compact: shut again');
});

await test('timeline ticks: one per message, hover previews, click scrolls', async p => {
  await openChat(p, 'Fix session-restore race');
  const ticks = p.locator('.pane.focus .keep.on .ticks button');
  assert.equal(await ticks.count(), 2);
  await ticks.first().hover();
  const pop = p.locator('.pane.focus .keep.on .tick-pop');
  await pop.waitFor();
  const t = await pop.innerText();
  assert.ok(t.includes('stale') && t.includes('restore path'), 'shows the message and the reply start');
  await ticks.first().click();
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .thread').scrollTop < 60);
});

await test('timeline ticks: fade away while there is still room beside the text, and back when widened, with a band so they do not flicker', async p => {
  await openChat(p, 'Fix session-restore race');
  const rail = p.locator('.pane.focus .keep.on .ticks');
  const frames = () => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  // the gap between the thread's left edge and the text column
  const room = () => p.evaluate(() => { const th = document.querySelector('.pane.focus .keep.on .thread'); return th.querySelector(':scope > .col').getBoundingClientRect().left - th.getBoundingClientRect().left; });
  const away = () => rail.evaluate(el => el.classList.contains('away'));
  const size = async w => { await p.setViewportSize({ width: w, height: 800 }); await frames(); };
  assert.ok(!(await away()), 'shown in a wide pane');
  assert.match(await rail.evaluate(el => getComputedStyle(el).transitionProperty), /opacity/, 'fades rather than pops');
  assert.match(await rail.evaluate(el => getComputedStyle(el).transitionDuration), /^0\.22s/);
  // narrow the window a few px at a time until the rail goes
  let w = 1280, before = await room();
  while (!(await away())) { before = await room(); w -= 4; assert.ok(w > 700, 'went away at some width'); await size(w); }
  const at = await room();
  assert.ok(before >= 48 && at < 48, `goes when the gap drops under 48px (was ${before}, now ${at})`);
  assert.ok(at > 40, 'while the text column is still well clear of the left edge');
  await p.waitForFunction(() => { const s = getComputedStyle(document.querySelector('.pane.focus .keep.on .ticks')); return s.opacity === '0' && s.visibility === 'hidden'; });
  // hovering where it was shows nothing
  const r = await rail.boundingBox();
  await p.mouse.move(r.x + 10, r.y + r.height / 2);
  await frames();
  assert.equal(await p.locator('.pane.focus .keep.on .tick-pop').count(), 0, 'no preview while away');
  // a little wider is still inside the band: it stays away
  await size(w + 16);
  assert.ok((await room()) < 60 && (await away()), 'stays away inside the band');
  // wide enough and it comes back
  while (await away()) { w += 4; assert.ok(w < 1280, 'came back'); await size(w); }
  assert.ok((await room()) >= 60, 'back once the gap is 60px');
  await p.waitForFunction(() => getComputedStyle(document.querySelector('.pane.focus .keep.on .ticks')).opacity === '1');
  await p.locator('.pane.focus .keep.on .ticks button').first().hover();
  await p.locator('.pane.focus .keep.on .tick-pop').waitFor();
  // reduced motion: no fade (the app-wide rule)
  await p.emulateMedia({ reducedMotion: 'reduce' });
  assert.ok(parseFloat(await rail.evaluate(el => getComputedStyle(el).transitionDuration)) <= 0.001);
});

// Josh, 2026-12-01: on a Windows monitor at 125% the ticks looked uneven (some blurred over three pixel rows, gaps
// 12/14 px). Read the drawn pixels down the rail: every bar the same rows, every gap the same.
for (const dpr of [1, 1.25, 1.5, 2]) await test(`timeline ticks: at ${dpr * 100}% scaling every tick is drawn alike, on whole pixels, evenly spaced`, async p => {
  await openChat(p, 'Walk through the backlog');
  await allTicks(p);
  await p.mouse.move(600, 400);
  const rail = p.locator('.pane.focus .keep.on .ticks');
  await settle(p, 300);
  const r = await rail.boundingBox();
  // a column through the bars, in device pixels, from a screenshot of the middle of the rail (away from its faded ends)
  const shot = await p.screenshot({ clip: { x: Math.floor(r.x), y: Math.floor(r.y + 40), width: 8, height: 100 } });
  const col = await p.evaluate(async ({ b64, dpr }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(Math.round(4 * dpr), 0, 1, img.height).data, out = [];
    for (let y = 0; y < img.height; y++) out.push(d[y * 4]);
    return out;
  }, { b64: shot.toString('base64'), dpr });
  const bg = col.slice().sort((a, b) => col.filter(v => v === b).length - col.filter(v => v === a).length)[0];
  const ink = col.map(v => Math.abs(v - bg) > 2);
  const starts = [], runs = [];
  for (let y = 1; y < ink.length; y++) if (ink[y] && !ink[y - 1]) { let e = y; while (ink[e]) e++; if (e < ink.length) { starts.push(y); runs.push(e - y); } }
  assert.ok(starts.length >= 5, `found the bars (${starts.length})`);
  assert.deepEqual([...new Set(runs)], [Math.round(1.75 * dpr)], `every bar ${Math.round(1.75 * dpr)} device px thick: ${runs}`);
  const gaps = starts.slice(1).map((s, i) => s - starts[i]);
  assert.deepEqual([...new Set(gaps)], [Math.round(10 * dpr)], `every pitch ${Math.round(10 * dpr)} device px: ${gaps}`);
  // and a bar's pixels are solid, not a blur of part-covered rows
  const rows = col.filter((v, y) => ink[y]);
  assert.ok(Math.max(...rows) - Math.min(...rows) <= 2, `solid bars: ${rows}`);
}, { dpr });

await test('timeline ticks: a long thread caps the rail to the pane; it scrolls, follows the message you read and fades its clipped ends', async p => {
  await openChat(p, 'Walk through the backlog');
  const rail = p.locator('.pane.focus .keep.on .ticks');
  const m = () => rail.evaluate(el => {
    const r = el.getBoundingClientRect(), pane = el.closest('.pane').getBoundingClientRect(), on = el.querySelector('button.on').getBoundingClientRect();
    return { top: r.top - pane.top, bottom: pane.bottom - r.bottom, sh: el.scrollHeight, ch: el.clientHeight, st: el.scrollTop, cls: el.className, onIn: on.top >= r.top && on.bottom <= r.bottom };
  });
  await allTicks(p);
  const reads = await p.locator('.pane.focus .keep.on .thread').evaluate(el => {
    let count = 0;
    const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop').get;
    const messages = el.querySelectorAll('[data-user]');
    for (const m of messages) Object.defineProperty(m, 'offsetTop', { configurable: true, get() { count++; return offset.call(this); } });
    el.dispatchEvent(new Event('scroll'));
    for (const m of messages) delete m.offsetTop;
    return count;
  });
  assert.ok(reads <= 8, `finding a message among 70 took ${reads} offset reads`);
  let s = await m();
  assert.ok(s.sh > s.ch, 'the rail scrolls');
  assert.ok(s.top > 30 && s.bottom > 30, `the rail stays inside the pane (${s.top}, ${s.bottom})`);
  assert.ok(s.onIn, 'the tick of the message you read is in view');
  assert.match(s.cls, /fade-up/);
  // the wheel scrolls the rail
  const box = await rail.boundingBox();
  await p.mouse.move(box.x + 6, box.y + box.height / 2);
  await p.mouse.wheel(0, -2000); await settle(p, 300);
  s = await m();
  assert.equal(s.st, 0, 'wheeled to the top'); assert.doesNotMatch(s.cls, /fade-up/); assert.match(s.cls, /fade-down/);
  await p.mouse.move(box.x + 400, box.y);
  // reading at the end of the thread (G) brings the current tick back into view
  await composer(p).press('Escape');
  await keys(p, 'k g g Shift+G'); await settle(p, 400);
  s = await m();
  assert.ok(s.onIn && s.st > 0, 'the rail followed the reader to the end');
});

// Josh, 2026-12-18: at the very bottom the last tick stayed light when your last message started below 40% of the pane
// Josh, 2026-12-18: at the very top the first tick stayed light when your second message started above 40% of the pane
await test('timeline ticks: scrolled to the top of the thread, the first tick is the dark one', async p => {
  await openChat(p, 'Tidy PowerShell profile');   // a short first turn
  for (const m of ['Also skip the module autoload', 'And the posh-git prompt', 'Now time it again']) {
    await composer(p).fill(m); await composer(p).press('Enter');
    await p.locator('.pane.focus .keep.on .live').waitFor();
    await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  }
  await settle(p, 300);
  const th = p.locator('.pane.focus .keep.on .thread');
  const near = await th.evaluate(el => {
    el.scrollTop = 0;
    const us = el.querySelectorAll('[data-user]');
    return { second: us[1].getBoundingClientRect().top - el.getBoundingClientRect().top, line: el.clientHeight * 0.4, scrolls: el.scrollHeight > el.clientHeight * 1.5 };
  });
  assert.ok(near.scrolls && near.second < near.line, `the thread scrolls and the second message starts above the 40% line (${JSON.stringify(near)})`);
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .ticks button').classList.contains('on'));
  assert.equal(await p.locator('.pane.focus .keep.on .ticks button.on').count(), 1);
  // scrolling down from there to the end, the ticks come on in turn, none skipped
  const seen = await th.evaluate(async el => {
    const on = () => [...document.querySelectorAll('.pane.focus .keep.on .ticks button')].findIndex(b => b.classList.contains('on'));
    const out = [];
    for (let y = 0; y <= el.scrollHeight; y += 6) { el.scrollTop = y; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); if (out.at(-1) !== on()) out.push(on()); }
    return out;
  });
  assert.deepEqual(seen, [0, 1, 2, 3], 'no tick skipped');
}, { viewport: { width: 1280, height: 620 } });

await test('timeline ticks: scrolled to the end of the thread, the last tick is the dark one', async p => {
  // a pane short enough that the thread scrolls, yet the last message starts below 40% of it at the bottom
  await p.setViewportSize({ width: 1200, height: 780 });
  await openChat(p, 'Fix session-restore race');
  const ticks = p.locator('.pane.focus .keep.on .ticks button');
  await ticks.nth(1).waitFor({ state: 'attached' });
  const th = p.locator('.pane.focus .keep.on .thread');
  await th.evaluate(el => { el.scrollTop = 0; });
  await settle(p, 200);
  assert.ok(await th.evaluate(el => el.scrollHeight > el.clientHeight + 40), 'the thread scrolls');
  assert.ok(await ticks.first().evaluate(b => b.classList.contains('on')), 'at the top, the first tick');
  const below = await th.evaluate(el => {
    el.scrollTop = el.scrollHeight;
    const us = el.querySelectorAll('[data-user]'), last = us[us.length - 1];
    return last.getBoundingClientRect().top - el.getBoundingClientRect().top > el.clientHeight * 0.4;
  });
  assert.ok(below, 'the last message starts below the 40% line');
  await p.waitForFunction(() => { const bs = document.querySelectorAll('.pane.focus .keep.on .ticks button'); return bs[bs.length - 1].classList.contains('on'); });
  assert.equal(await p.locator('.pane.focus .keep.on .ticks button.on').count(), 1);
});

await test('timeline ticks: the tick under the pointer is darkest and longest, its neighbours less; press and drag scrubs', async p => {
  await openChat(p, 'Fix session-restore race');
  const ticks = p.locator('.pane.focus .keep.on .ticks button');
  const w = () => ticks.evaluateAll(bs => bs.map(b => Number(getComputedStyle(b).getPropertyValue('--w'))));
  await ticks.first().hover();
  await p.waitForTimeout(150);
  const [a, b] = await w();
  assert.ok(a > 0.9 && b > 0.2 && b < a, `falloff from the hovered tick: ${a} ${b}`);
  const th = p.locator('.pane.focus .keep.on .thread');
  await th.evaluate(e => { e.scrollTop = e.scrollHeight; });
  const r0 = await ticks.last().boundingBox(), r1 = await ticks.first().boundingBox();
  await p.mouse.move(r0.x + 8, r0.y + r0.height / 2);
  await p.mouse.down();
  await p.mouse.move(r1.x + 8, r1.y + r1.height / 2, { steps: 4 });
  await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .thread').scrollTop < 60);
  assert.ok(await p.evaluate(() => document.body.classList.contains('scrubbing')), 'scrubbing while held');
  await p.mouse.up();
  assert.ok(!(await p.evaluate(() => document.body.classList.contains('scrubbing'))));
  assert.ok((await th.evaluate(e => e.scrollTop)) < 60, 'release stays there');
});

await test('clicking an open popup\'s button again closes it (model, permissions), and it stays closed', async p => {
  await openChat(p, 'Fix session-restore race');
  for (const title of ['Model and effort', 'Permissions']) {
    const chip = p.locator(`.pane.focus .keep.on .cf .chip[title="${title}"]`);
    await chip.click();
    await p.locator('.menu').first().waitFor();
    await chip.click();
    await p.waitForTimeout(250);
    assert.equal(await p.locator('.menu').count(), 0, `${title}: a second click closes it`);
    assert.equal(await chip.getAttribute('aria-expanded'), 'false');
    await chip.click();
    await p.locator('.menu').first().waitFor();   // and a third opens it again
    await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
    await p.waitForTimeout(150);
  }
});

await test('stop interrupts a running turn', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('go');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .send.stop').click();
  await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Interrupted' }).waitFor();
});

await test('esc esc stops a running turn: the first arms the stop button, the second stops', async p => {
  await openChat(p, 'Fix session-restore race');   // its turn is running
  const send = p.locator('.pane.focus .keep.on .cf .send');
  await composer(p).press('Escape');                 // INSERT -> NORMAL only
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await send.getAttribute('aria-label'), 'Stop');
  await p.keyboard.press('Escape');                  // arms
  await p.locator('.pane.focus .keep.on .cf .send.armed', { hasText: 'Esc' }).waitFor();
  assert.equal(await send.getAttribute('aria-label'), 'Press Esc again to stop');
  assert.equal(await p.evaluate(() => !!document.activeElement?.matches('.cm-content') && !!document.activeElement.closest('.pane.focus .keep.on .comp')), true, 'still in the composer');
  await p.keyboard.press('Escape');                  // stops
  await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Interrupted' }).waitFor();
  assert.equal(await p.locator('.pane.focus .keep.on .cf .send.armed').count(), 0);
});

await test('esc esc: after the 1.5 s window nothing stops, and the next esc leaves the composer', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).press('Escape');
  await p.keyboard.press('Escape');
  await p.locator('.pane.focus .keep.on .cf .send.armed').waitFor();
  await p.waitForTimeout(1600);
  assert.equal(await p.locator('.pane.focus .keep.on .cf .send.armed').count(), 0, 'the button went back');
  assert.equal(await p.locator('.pane.focus .keep.on .cf .send').getAttribute('aria-label'), 'Stop');
  assert.equal(await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Interrupted' }).count(), 0, 'nothing stopped');
  await p.keyboard.press('Escape');                  // as before: out of the composer
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on .cf .send.armed').count(), 0, 'not armed again');
  assert.equal(await p.evaluate(() => !!document.activeElement?.matches('.cm-content') && !!document.activeElement.closest('.pane.focus .keep.on .comp')), false, 'left the composer');
  assert.equal(await p.locator('.pane.focus .keep.on .note-row', { hasText: 'Interrupted' }).count(), 0);
});

await test('drafts survive switching threads', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('half-written');
  await openChat(p, 'Tidy PowerShell profile');
  await openChat(p, 'Add timestamps to chat rows');
  assert.equal(await composer(p).inputValue(), 'half-written');
});

// ---------- mockup parity: pickers, / menu, context, quotes, images, the launcher ----------

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
/** Paste an image into a textarea, as a clipboard with only a file item (a Windows screenshot). */
const pasteImage = (loc, b64 = png.toString('base64')) => loc.evaluate((el, b) => {
  const bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0)), dt = new DataTransfer();
  dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
}, b64);

await test('permission chip: one label, a menu of the harness\'s own modes with icons and descriptions, a check', async p => {
  await openChat(p, 'Fix session-restore race');
  const chip = p.locator('.pane.focus .keep.on .cf .chip[title="Permissions"]');
  assert.equal(await chip.locator(':scope > span').count(), 1);
  assert.equal(await chip.locator(':scope > span.lbl').count(), 1, 'the label is the .lbl itself');
  assert.equal(await chip.locator('.i-pencil').count(), 1, 'the chip shows the current mode\'s icon');
  await chip.click();
  const menu = p.locator('.menu.perms').last();
  await menu.waitFor();
  // Claude Code's shift-tab modes, in its words, plus Bypass permissions; Don't ask is not in its picker (fakeOptions)
  assert.deepEqual(await menu.locator('.mi .ml').allInnerTexts(), ['Manual mode', 'Accept edits', 'Plan mode', 'Auto mode', 'Bypass permissions']);
  assert.equal(await menu.locator('.mi .mic svg').count(), 5, 'an icon per mode');
  assert.equal(await menu.locator('.mi .mh').count(), 5, 'a description per mode');
  assert.equal(await menu.locator('.mi.sel', { hasText: 'Accept edits' }).locator('.i-check').count(), 1);
  // the mode without limits in the warning tone, label and description
  const warn = menu.locator('.mi.warn');
  assert.deepEqual(await warn.locator('.ml').allInnerTexts(), ['Bypass permissions']);
  const [l, d, n] = await Promise.all([warn.locator('.ml'), warn.locator('.mh'), menu.locator('.mi:not(.warn) .ml').first()].map(x => x.evaluate(e => getComputedStyle(e).color)));
  assert.equal(l, d, 'description in the same tone'); assert.notEqual(l, n, 'not the plain text color');
  // the description sits under the name, and nothing is cut off
  const [lb, db] = [await warn.locator('.ml').boundingBox(), await warn.locator('.mh').boundingBox()];
  assert.ok(db.y >= lb.y + lb.height - 1 && Math.abs(db.x - lb.x) < 1, 'description under the name');
  assert.deepEqual(await menu.locator('.mi .ml, .mi .mh').evaluateAll(xs => xs.filter(x => x.scrollWidth > x.clientWidth).map(x => x.textContent)), [], 'nothing is cut off');
  await p.keyboard.press('Escape');
});

await test('model picker: search, harness marks, effort track, Ultracode', async p => {
  await openChat(p, 'Fix session-restore race');
  const chip = p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]');
  assert.equal((await chip.innerText()).replace(/\s+/g, ' ').trim(), 'Opus 5.5 Medium');
  await chip.click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  assert.equal(await menu.locator('.m-s input').getAttribute('placeholder'), 'Search models');
  assert.equal(await mode(p), 'INSERT', 'opens ready to type');
  // what the harness lists (fakeOptions: Claude Code 2.1.329's models), each with its harness mark
  assert.equal(await menu.locator('.mi .mic .i-claude').count(), 14, 'each row has its harness mark');
  assert.deepEqual((await menu.locator('.mi .ml').allInnerTexts()).slice(0, 6), ['Default (recommended)', 'Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5', 'Fable 5.1']);
  assert.equal(await menu.locator('.mi:has(.i-check) .ml').allInnerTexts().then(x => x.join()), 'Opus 5.5', 'a check on the current model');
  assert.equal(await menu.locator('.mi.head').count(), 0, 'no headings');
  await p.keyboard.type('son');
  assert.deepEqual(await menu.locator('.mi .ml').allInnerTexts(), ['Sonnet 5.5', 'Sonnet 5', 'Sonnet 4.6', 'Ultracode']);
  await p.keyboard.press('ArrowRight');   // arrows step the effort while typing
  await p.waitForFunction(() => document.querySelector('.menu.model .eff .eh b')?.textContent === 'High');
  await p.keyboard.press('Escape');       // NORMAL: h / l step it, j / k pick
  await p.keyboard.press('h');
  await p.waitForFunction(() => document.querySelector('.menu.model .eff .eh b')?.textContent === 'Medium');
  // click a stop on the track
  const max = menu.locator('.eff .et span', { hasText: 'Max' });
  await max.click();
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]', { hasText: 'Max' }).waitFor();
  await menu.locator('.mi', { hasText: 'Ultracode' }).click();
  await menu.locator('.mi', { hasText: 'Ultracode' }).locator('.sw.on').waitFor();
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]', { hasText: 'Max · Ultracode' }).waitFor();
  await p.keyboard.press('Escape');
});

await test('model picker: fast mode is a switch for the models that have it, keys and pointer, shown on the chip', async p => {
  await openChat(p, 'Fix session-restore race');   // Claude, Opus 5.5: Claude Code lists fast mode for it
  const chip = p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]');
  await chip.click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  const fast = menu.locator('.mi', { hasText: 'Fast mode' });
  await fast.waitFor();   // once the harness's list is in
  assert.equal(await fast.locator('.sw.on').count(), 0, 'off to begin with');
  await p.keyboard.press('Escape');                     // NORMAL
  const sel = () => menu.evaluate(m => m.querySelector('.mi.sel .ml')?.textContent);
  assert.equal(await sel(), 'Opus 5.5');
  await keys(p, 'k k');                                 // past the top: the effort row
  await keys(p, 'j j');
  assert.equal(await sel(), 'Fast mode', 'j from the effort row: Ultracode, then Fast mode');
  await p.keyboard.press('Enter');                      // toggles, and the picker stays open
  await fast.locator('.sw.on').waitFor();
  assert.equal(await menu.count(), 1, 'the picker stays open');
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]', { hasText: 'Medium · Fast' }).waitFor();
  // a model without it: no row while the cursor is on it
  await keys(p, 'g g');
  for (let i = 0; i < 4; i++) await keys(p, 'j');
  assert.equal(await sel(), 'Haiku 5.5');
  assert.equal(await fast.count(), 0, 'no Fast mode row for Haiku 5.5');
  await p.keyboard.press('Enter');                      // picking it turns fast mode off
  await menu.waitFor({ state: 'detached' });
  await chipReads(chip, 'Haiku 5.5 Medium');
  await chip.click();
  await menu.waitFor();
  await menu.locator('.mi', { hasText: 'Opus 5.5' }).click();
  await menu.waitFor({ state: 'detached' });
  await chipReads(chip, 'Opus 5.5 Medium', 'back on Opus: still off');
  await chip.click();
  await fast.click();                                   // the pointer toggles it too
  await fast.locator('.sw.on').waitFor();
  await fast.click();
  await fast.locator('.sw:not(.on)').waitFor();
  await chipReads(chip, 'Opus 5.5 Medium');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
});

await test('model picker: Codex\'s Fast tier, in its words, with its description', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  const chip = p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]');
  await chip.click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  const fast = menu.locator('.mi', { hasText: 'Fast' });
  await fast.waitFor();   // once the harness's list is in
  assert.match(await fast.innerText(), /2x speed, increased usage/);
  await fast.click();
  await fast.locator('.sw.on').waitFor();
  assert.match((await chip.innerText()).replace(/\s+/g, ' '), / · Fast$/);
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
});

await test('model picker: a search with no model match selects nothing, says so, and enter does nothing', async p => {
  await openChat(p, 'Fix session-restore race');   // Claude: the picker has Ultracode
  const chip = p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]');
  const before = (await chip.innerText()).replace(/\s+/g, ' ').trim();
  await chip.click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  await p.keyboard.type('son');
  assert.equal(await menu.locator('.mi.sel .ml').innerText(), 'Sonnet 5.5', 'a real match is selected');
  await p.keyboard.type('zzz');
  await menu.locator('.m-empty', { hasText: 'No matching models' }).waitFor();
  assert.equal(await menu.locator('.mi.sel, .mx.sel').count(), 0, 'nothing selected');
  assert.equal(await menu.locator('.mi', { hasText: 'Ultracode' }).count(), 0, 'no Ultracode row');
  assert.equal(await menu.locator('.eff').count(), 0, 'no effort row');
  await p.keyboard.press('Enter');
  await settle(p);
  assert.equal(await menu.count(), 1, 'enter did nothing: the picker is still open');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.equal((await chip.innerText()).replace(/\s+/g, ' ').trim(), before, 'the model and Ultracode are unchanged');
});

await test('model picker: the effort track is a row j / k reach (wrapping), h / l set it, enter keeps the model', async p => {
  await openChat(p, 'Add timestamps to chat rows');   // Codex: two models, no Ultracode
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]').click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  await p.keyboard.press('Escape');                     // NORMAL
  const sel = () => menu.evaluate(m => { const s = m.querySelector('.mi.sel, .mx.sel'); return s?.classList.contains('mx') ? 'effort' : s?.querySelector('.ml')?.textContent; });
  const eff = () => menu.locator('.eff .eh b').innerText();
  assert.equal(await sel(), 'GPT-6.2 Sol');
  await keys(p, 'j'); assert.equal(await sel(), 'GPT-6.2 Astra');
  await keys(p, 'j'); assert.equal(await sel(), 'GPT-6.3 Astra');
  await keys(p, 'j'); assert.equal(await sel(), 'effort', 'j past the last model lands on the effort row');
  assert.ok(await menu.locator('.mx.sel').evaluate(e => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)'), 'it shows a highlight');
  await keys(p, 'l'); assert.equal(await eff(), 'High');
  await keys(p, 'h'); assert.equal(await eff(), 'Medium');
  await keys(p, 'j'); assert.equal(await sel(), 'Fast', 'below the effort row: the model\'s speed switch');
  await keys(p, 'j'); assert.equal(await sel(), 'GPT-6.2 Sol', 'j off the last row wraps to the top');
  await keys(p, 'k'); assert.equal(await sel(), 'effort', 'k from the top wraps to the effort row');
  await keys(p, 'l'); assert.equal(await eff(), 'High');
  await keys(p, 'k'); assert.equal(await sel(), 'GPT-6.3 Astra');
  // on a model that is not picked, h / l set the effort it would get; the picked one keeps its own
  await keys(p, 'h'); assert.equal(await eff(), 'Medium', 'h / l work from a model row too');
  await keys(p, 'j'); assert.equal(await sel(), 'effort');
  assert.equal(await eff(), 'High', 'back on the picked model, its own effort');
  await p.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  await chipReads(p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]'), 'GPT-6.2 Sol High', 'enter on the effort row keeps the current model with the effort');
  // enter on a model row picks it with the current effort
  await p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]').click();
  await menu.waitFor();
  await p.keyboard.press('Escape');
  await keys(p, 'j');
  await p.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  await chipReads(p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]'), 'GPT-6.2 Astra High', 'the model is set after the menu closes');
});

await test('model picker: Codex persistent mode is the ∞ button after the effort track', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  const chip = p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]');
  await chip.click();
  const menu = p.locator('.menu.model');
  assert.equal(await menu.locator('.eff .infb').count(), 0, 'a model without persistent mode has no ∞');
  await menu.locator('.mi', { hasText: 'GPT-6.3 Astra' }).click();
  await chipReads(chip, 'GPT-6.3 Astra Medium', 'picked with the level it had');
  await chip.click();
  assert.deepEqual(await menu.locator('.eff .et span').allInnerTexts(), ['Low', 'Medium', 'High', 'X-High', 'Max', 'Ultra'], 'persistent is not a stop on the track');
  await menu.locator('.eff .et span').getByText('High', { exact: true }).click();
  await menu.locator('.eff .infb').click();
  assert.equal(await menu.locator('.eff .eh b').innerText(), 'Persistent');
  assert.ok(await menu.locator('.eff.pon').count(), 'the track greys out');
  assert.equal(await menu.locator('.eff .et span.on').count(), 0, 'no level is lit');
  await chipReads(chip, 'GPT-6.3 Astra Persistent', 'the chip says so');
  assert.equal(await chip.locator('.i-infinity').count(), 0, 'the ∞ is the picker\'s button only, not on the chip');
  await menu.locator('.eff .infb').click();
  assert.equal(await menu.locator('.eff .eh b').innerText(), 'High', 'off: back to the level it had');
  // keys: l past the last stop lands on ∞, h steps back onto the track
  await p.keyboard.press('Escape');
  while ((await menu.evaluate(m => !!m.querySelector('.mx.sel'))) === false) await keys(p, 'j');
  for (let i = 0; i < 3; i++) await keys(p, 'l');
  assert.equal(await menu.locator('.eff .eh b').innerText(), 'Ultra');
  await keys(p, 'l'); assert.equal(await menu.locator('.eff .eh b').innerText(), 'Persistent', 'l past Ultra');
  await keys(p, 'l'); assert.equal(await menu.locator('.eff .eh b').innerText(), 'Persistent', 'nothing past ∞');
  await keys(p, 'h'); assert.equal(await menu.locator('.eff .eh b').innerText(), 'Ultra', 'h back to the level it had');
  // another model takes it as its nearest level, never as persistent
  await keys(p, 'l');
  await menu.locator('.mi', { hasText: 'GPT-6.2 Sol' }).click();
  await chipReads(chip, 'GPT-6.2 Sol Medium', 'a model without it: its default');
});

await test('model picker: the effort track shows the levels of the model under the cursor; picking snaps the effort', async p => {
  await p.locator('#side').getByText('New thread').first().click();
  await p.locator('.pane.focus .keep.on .newp .cm-content:visible').waitFor();
  await p.locator('.pane.focus .keep.on .newp .chip[title="Model and effort"]:visible').click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  await p.keyboard.press('Escape');                     // NORMAL
  const labels = () => menu.locator('.eff .et span').allInnerTexts();
  const eff = () => menu.locator('.eff .eh b').innerText();
  const sel = () => menu.evaluate(m => m.querySelector('.mi.sel .ml')?.textContent);
  assert.deepEqual(await labels(), ['Low', 'Medium', 'High', 'X-High', 'Max'], 'Claude: its five levels');
  for (let i = 0; i < 4; i++) await keys(p, 'l');
  assert.equal(await eff(), 'Max');
  while ((await sel()) !== 'GPT-6.2 Sol') await keys(p, 'j');
  assert.deepEqual(await labels(), ['Low', 'Medium', 'High', 'X-High'], 'a Codex model under the cursor: its levels');
  assert.equal(await eff(), 'X-High', 'Max is not one: the nearest it has');
  assert.ok(await menu.locator('.eff.pv').count(), 'shown as a preview');
  await keys(p, 'j');
  assert.deepEqual(await labels(), ['Low', 'Medium', 'High'], 'GPT-6.2 Astra');
  assert.equal(await eff(), 'High');
  await keys(p, 'k');
  await p.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  const chip = (await p.locator('.pane.focus .keep.on .newp .chip[title="Model and effort"]:visible').innerText()).replace(/\s+/g, ' ').trim();
  assert.equal(chip, 'GPT-6.2 Sol X-High');
});

await test('a new thread starts on the model and effort last picked', async p => {
  await p.locator('#side').getByText('New thread').first().click();
  const chip = () => p.locator('.pane.focus .keep.on .newp .chip[title="Model and effort"]:visible');
  const text = async l => (await l.innerText()).replace(/\s+/g, ' ').trim();
  assert.equal(await text(chip()), 'Opus 5.5 Medium', 'nothing picked yet: the harness default');
  // pick in a thread's composer
  await openChat(p, 'Add timestamps to chat rows');
  const tc = p.locator('.pane.focus .keep.on .cf .chip[title="Model and effort"]:visible');
  await tc.click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  await p.keyboard.type('astra');
  await p.keyboard.press('ArrowRight');
  await p.waitForFunction(() => document.querySelector('.menu.model .eff .eh b')?.textContent === 'High');
  await p.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  await chipReads(tc, 'GPT-6.2 Astra High');   // the pick lands as a thread push after the menu closes
  await p.locator('#side').getByText('New thread').first().click();
  await chip().waitFor();
  await chipReads(chip(), 'GPT-6.2 Astra High', 'a new thread starts on it');
  assert.equal(await text(p.locator('.pane.focus .keep.on .newp .chip[title="Permissions"]:visible')), 'Approve for me', 'in Codex\'s auto mode');
});

await test('model picker on a machine without the harness: dimmed rows and Install copies', async p => {
  await p.locator('#side').getByText('New thread').first().click();
  const T = p.locator('.pane.focus .keep.on .newp .cm-content:visible');
  await T.waitFor();
  await p.locator('.pane.focus .keep.on .newp .chip[title="Machine"]:visible').click();
  await p.locator('.menu .mi', { hasText: 'build-07' }).click();
  await p.locator('.pane.focus .keep.on .newp .chip[title="Model and effort"]:visible').click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  const claudeRows = await menu.locator('.mi:has(.i-claude)').count();
  assert.ok(claudeRows >= 5, 'the Claude models are listed');
  assert.equal(await menu.locator('.mi.off:has(.i-claude)', { hasText: 'not on build-07' }).count(), claudeRows);
  assert.equal(await menu.locator('.mx .mgap').count(), 3, 'a gap between the harnesses');
  await menu.locator('.mi', { hasText: 'Install Claude Code on build-07' }).click();
  await p.locator('.toast', { hasText: 'Copied' }).waitFor();
});

await test('context ring opens the context popover', async p => {
  await openChat(p, 'Fix session-restore race');
  const ring = p.locator('.pane.focus .keep.on .cf button[aria-label^="Context usage"]');
  await ring.click();
  const pop = p.locator('#context-usage');
  await pop.waitFor();
  const t = (await pop.innerText()).replace(/\s+/g, ' ');
  assert.equal(t, 'Context 76k / 200k System prompt 3.1k Tools 15k MCP 3.1k Memory files 4.3k Skills 2.7k Subagents 500 Conversation 48k Auto-compacts at 167k',
    'tokens, what fills them (Claude Code\'s breakdown) and the compact point, no percent or model');
  assert.equal(await pop.locator('.cu-bar s u').count(), 7, 'the bar is split by what fills it');
  assert.equal(await pop.locator('.cu-bar b').count(), 1, 'a tick at the compact point');
  // centered over the ring
  const r = await ring.boundingBox(), b = await pop.boundingBox();
  assert.ok(Math.abs((r.x + r.width / 2) - (b.x + b.width / 2)) < 1.5, 'centered over the ring');
  await p.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
});

await test('context fill: the bar and the ring turn amber, then red; Codex shows no compact point', async p => {
  for (const [pct, cls] of [[38, null], [78, 'warn'], [92, 'full']]) {
    await p.goto(URL + '?ctx=' + pct); await p.waitForSelector('#side');
    await openChat(p, 'Fix session-restore race');
    const ring = p.locator('.pane.focus .keep.on .cf button[aria-label^="Context usage"]');
    assert.equal(await ring.locator('.ring').getAttribute('class'), cls ? 'ring ' + cls : 'ring', `${pct}%: ring`);
    await ring.click();
    assert.equal(await p.locator('#context-usage .cu-bar').getAttribute('class'), cls ? 'cu-bar ' + cls : 'cu-bar', `${pct}%: bar`);
    if (cls) {
      const c = await p.locator('#context-usage .cu-bar i').evaluate(e => getComputedStyle(e).backgroundColor);
      const want = await p.evaluate(v => { const d = document.createElement('i'); d.style.color = `var(${v})`; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, cls === 'warn' ? '--amber' : '--red');
      assert.equal(c, want, `${pct}%: fill color`);
    }
  }
  await p.keyboard.press('Escape');
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .cf button[aria-label^="Context usage"]').click();
  assert.equal((await p.locator('#context-usage').innerText()).replace(/\s+/g, ' '), 'Context 238k / 258k');
  assert.equal(await p.locator('#context-usage .cu-bar b').count(), 0);
});

await test('attach button says how to attach', async p => {
  await openChat(p, 'Fix session-restore race');
  assert.equal(await p.locator('.pane.focus .keep.on .cf .ib').first().getAttribute('title'), 'Attach image · or paste one');
});

await test('/ menu: the harness\'s commands with icons, thread commands, then its Skills (fakeOptions)', async p => {
  await openChat(p, 'Fix session-restore race');   // Claude, in ~/projects/skein
  await composer(p).pressSequentially('/');
  const menu = p.locator('.composer-menu');
  await menu.waitFor();
  await menu.locator('.mi', { hasText: 'Mockup parity' }).waitFor();   // the folder's project skill: the harness answered
  const names = await menu.locator('.mi:not(.head) .ml').allInnerTexts();
  // Claude Code's everyday commands (in CORE's order), then the thread's own, its skills, then its other built-ins
  assert.deepEqual(names.slice(0, 4), ['Clear', 'Compact', 'Model', 'Effort']);
  assert.ok(names.includes('Usage') && !names.includes('Plan'), 'the harness\'s list, not the bundled one');
  assert.ok(names.indexOf('Side chats') > names.indexOf('Usage') && names.indexOf('Subagents') === names.indexOf('Side chats') + 1);
  assert.equal(await menu.locator('.mi.head', { hasText: 'Skills' }).count(), 1);
  assert.ok(names.indexOf('Mockup parity') > names.indexOf('Subagents') && names.indexOf('Mockup parity') < names.indexOf('Advisor'), 'custom skills under Skills, before More');
  assert.equal(await menu.locator('.mi:not(.head)').first().locator('.i-compose').count(), 1, 'Clear has its icon');
  // ctrl-p moves the list (the popup's keys win over global file search)
  await p.keyboard.press('Control+n');
  assert.equal(await menu.locator('.mi.sel .ml').innerText(), 'Compact');
  await p.keyboard.press('Control+p');
  assert.equal(await menu.locator('.mi.sel .ml').innerText(), 'Clear');
  await settle(p);
  assert.equal(await p.locator('.menu.pal').count(), 0, 'file search did not open');
});

await test('quotes are one item: motions, the block cursor, x and backspace take them whole', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await p.evaluate(() => {
    const el = document.querySelector('.pane.focus .keep.on .m-asst p').firstChild; const r = document.createRange();
    r.setStart(el, 0); r.setEnd(el, 20); getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
  await p.keyboard.type('is wrong');
  const v = await composer(p).inputValue(), end = v.indexOf('⁣', 1) + 1;
  assert.ok(v.startsWith('⁣') && v.endsWith('is wrong'), 'the typing goes after the quote');
  const sel = () => composer(p).evaluate(t => window.__skein.at(t).slice(0, 2));
  const block = () => p.locator('.pane.focus .keep.on .compw .tok.on').count();
  await keys(p, 'Escape 0');
  assert.deepEqual(await sel(), [0, 0]);
  assert.equal(await block(), 1, 'the block covers the whole quote');
  await keys(p, 'l');
  assert.deepEqual(await sel(), [end, end], 'l steps over it');
  assert.equal(await block(), 0);
  await keys(p, 'h');
  assert.deepEqual(await sel(), [0, 0]);
  assert.equal(await block(), 1);
  await keys(p, 'x');
  assert.equal(await composer(p).inputValue(), ' is wrong');
  await keys(p, 'u A');
  for (let i = 0; i < 9; i++) await p.keyboard.press('ArrowLeft');
  assert.deepEqual(await sel(), [end, end]);
  await p.keyboard.press('ArrowLeft');
  assert.deepEqual(await sel(), [0, 0], 'left steps over it');
  await p.keyboard.press('ArrowRight');
  assert.deepEqual(await sel(), [end, end]);
  await p.keyboard.press('Backspace');
  assert.equal(await composer(p).inputValue(), ' is wrong', 'backspace deletes it whole');
});

await test('quotes stay linked: the source lights up, hover brightens it, x removes, a click goes there', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await p.evaluate(() => {
    const el = document.querySelector('.pane.focus .keep.on .m-asst p').firstChild; const r = document.createRange();
    r.setStart(el, 0); r.setEnd(el, 20); getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
  const hl = () => p.evaluate(() => [CSS.highlights.get('note')?.size ?? 0, CSS.highlights.get('note-hot')?.size ?? 0]);
  assert.deepEqual(await hl(), [1, 0], 'the quoted text is marked while the quote waits');
  const tok = await p.locator('.pane.focus .keep.on .compw .cm-content .tok').boundingBox();
  await p.mouse.move(tok.x + tok.width / 2, tok.y + tok.height / 2);
  await p.locator('.tokx').waitFor();
  assert.deepEqual(await hl(), [0, 1], 'hovering it brightens its source');
  await p.mouse.move(tok.x + tok.width / 2, tok.y + tok.height / 2 + 1);
  await p.mouse.down(); await p.mouse.up();
  const [a, b] = await composer(p).evaluate(t => window.__skein.at(t).slice(0, 2));
  assert.equal(a, b);
  const v = await composer(p).inputValue();
  assert.ok(a === 0 || a === v.indexOf('⁣', 1) + 1, 'the caret is never inside the quote');
  await p.locator('.tokx').hover();
  await p.locator('.tokx').click();
  assert.equal(await p.locator('.pane.focus .keep.on .compw .cm-content .tok').count(), 0);
  await settle(p);
  assert.deepEqual(await hl(), [0, 0]);
});

await test('quotes: typing does not search the page for their sources on every key, and they stay lit', async p => {
  await openChat(p, 'Walk through the backlog');
  const n = await p.evaluate(() => document.querySelectorAll('.pane.focus .keep.on .m-asst p').length);
  for (let i = 0; i < Math.min(6, n); i++) {
    await p.evaluate(i => {
      const el = [...document.querySelectorAll('.pane.focus .keep.on .m-asst p')].filter(x => x.firstChild?.nodeType === 3 && x.firstChild.data.length >= 8)[i];
      const r = document.createRange(); r.setStart(el.firstChild, 0); r.setEnd(el.firstChild, 8); getSelection().removeAllRanges(); getSelection().addRange(r);
    }, i);
    await p.keyboard.press(`${mod}+l`);
    await settle(p, 60);
  }
  const lit = () => p.evaluate(() => CSS.highlights.get('note')?.size ?? 0);
  const quotes = await p.locator('.pane.focus .keep.on .compw .cm-content .tok').count();
  assert.ok(quotes >= 2, 'several quotes wait');
  assert.equal(await lit(), quotes, 'each source is lit');
  await settle(p, 400);
  await p.evaluate(() => {
    window.__scans = 0;
    const q = Document.prototype.querySelectorAll;
    Document.prototype.querySelectorAll = function (s) { if (String(s).includes('data-src')) window.__scans++; return q.call(this, s); };
  });
  await p.keyboard.type('while typing');
  assert.equal(await p.evaluate(() => window.__scans), 0, 'no page-wide search while typing');
  assert.equal(await lit(), quotes, 'the sources stay lit');
  await settle(p, 450);
  assert.equal(await p.evaluate(() => window.__scans), 1, 'one look once typing pauses');
  assert.equal(await lit(), quotes);
});

await test('images open in the viewer: composer thumbnails and sent ones; esc or a click closes', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await pasteImage(composer(p));
  await p.locator('.pane.focus .keep.on .atts .att img').click();
  await p.locator('.lightbox img').waitFor();
  await p.keyboard.press('Escape');
  await p.locator('.lightbox').waitFor({ state: 'detached' });
  assert.equal(await mode(p), 'INSERT', 'the composer has the keys again');
  await composer(p).fill('see');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-user .m-img').click();
  await p.locator('.lightbox').click();
  await p.locator('.lightbox').waitFor({ state: 'detached' });
});

await test('launcher: the chat composer, with / and @ menus, attach, paste, permission and branch chips', async p => {
  await p.locator('#side').getByText('New thread').first().click();
  const T = p.locator('.pane.focus .keep.on .newp .cm-content:visible');
  await T.waitFor();
  const newp = p.locator('.pane.focus .keep.on .newp:visible');
  assert.equal(await newp.locator('.cf .chip[title="Permissions"]').innerText(), 'Auto mode', 'a new thread starts in the harness\'s auto mode');
  assert.equal(await newp.locator('.cf .ib[title^="Attach image"]').count(), 1);
  assert.equal(await newp.locator('.under .bchip').count(), 0, 'no branch chip outside a repository (statusbar.spec covers it in one)');
  await T.pressSequentially('/');
  const menu = p.locator('.composer-menu');
  await menu.waitFor();
  assert.ok((await menu.innerText()).includes('Compact'));
  assert.equal(await menu.locator('.mi', { hasText: 'Side chats' }).count(), 0, 'no side chats before the thread exists');
  await p.keyboard.press('Backspace');
  await T.pressSequentially('@');
  await p.locator('.composer-menu .mi svg.fi').first().waitFor();
  await p.keyboard.press('Escape');
  await T.fill('');
  await pasteImage(T);
  await newp.locator('.atts .att img').waitFor();
  await newp.locator('.cf .chip[title="Permissions"]').click();
  await p.locator('.menu .mi', { hasText: 'Plan mode' }).click();
  await newp.locator('.cf .chip[title="Permissions"]', { hasText: 'Plan mode' }).waitFor();
});

await test('paste: an image on the clipboard attaches in an existing thread', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await pasteImage(composer(p));
  await p.locator('.pane.focus .keep.on .atts .att img').waitFor();
});

await test('quote toolbar: a click elsewhere (transcript or sidebar) dismisses it', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const drag = async () => {
    const b = await p.locator('.pane.focus .keep.on .m-asst p').first().boundingBox();
    await p.mouse.move(b.x + 4, b.y + 8); await p.mouse.down(); await p.mouse.move(b.x + 160, b.y + 8, { steps: 6 }); await p.mouse.up();
    await p.locator('.seltb').waitFor();
  };
  await drag();
  const th = await p.locator('.pane.focus .keep.on .thread').boundingBox();
  await p.mouse.click(th.x + th.width / 2, th.y + th.height - 20);
  await p.locator('.seltb').waitFor({ state: 'detached' });
  await drag();
  await p.locator('#side .s-h').first().click();
  await p.locator('.seltb').waitFor({ state: 'detached' });
});

// ---------- wave 2: quotes order, mouse selection, menus, links ----------

const selectIn = (p, i, a, b) => p.evaluate(([i, a, b]) => {
  const el = document.querySelectorAll('.pane.focus .keep.on .m-asst p')[i].firstChild; const r = document.createRange();
  r.setStart(el, a); r.setEnd(el, b); getSelection().removeAllRanges(); getSelection().addRange(r);
}, [i, a, b]);

await test('quotes: a second Add to chat goes after the first, the caret after it', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await selectIn(p, 0, 0, 8);
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
  await selectIn(p, 0, 10, 18);
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
  const toks = p.locator('.pane.focus .keep.on .compw .cm-content .tok');
  assert.equal(await toks.count(), 2);
  const [v, caret] = await composer(p).evaluate(el => [window.__skein.val(el), window.__skein.at(el)[0]]);
  const first = await p.evaluate(() => document.querySelectorAll('.pane.focus .keep.on .m-asst p')[0].firstChild.textContent);
  assert.ok(v.indexOf(first.slice(0, 8)) < v.indexOf(first.slice(10, 18)), 'quotes keep their order');
  assert.ok(caret >= v.lastIndexOf('⁣'), 'the caret sits after the last quote');
});

await test('composer: a double or triple click selects in INSERT, and typing replaces it; v still selects in VISUAL', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('hello brave world\nsecond line');
  const word = p.locator('.pane.focus .keep.on .compw .cm-line').first();
  const b = await word.boundingBox();
  const at = { x: b.x + 50, y: b.y + b.height / 2 };   // inside "brave"
  await p.mouse.dblclick(at.x, at.y);
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('bold');
  assert.equal(await composer(p).evaluate(el => window.__skein.val(el)), 'hello bold world\nsecond line');
  // a triple click: the line's text, not its line break
  await p.mouse.click(at.x, at.y, { clickCount: 1 }); await p.mouse.click(at.x, at.y, { clickCount: 2 }); await p.mouse.click(at.x, at.y, { clickCount: 3 });
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('first');
  assert.equal(await composer(p).evaluate(el => window.__skein.val(el)), 'first\nsecond line');
  // a drag
  await p.mouse.move(b.x + 4, at.y); await p.mouse.down(); await p.mouse.move(b.x + 30, at.y, { steps: 4 }); await p.mouse.up();
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  assert.ok(await composer(p).evaluate(el => { const [a, z] = window.__skein.at(el); return z > a; }), 'the drag selected');
  await keys(p, 'Escape v');
  assert.equal(await mode(p), 'VISUAL');
  // from NORMAL a plain click types where it lands, past a line's end too (after its last character)
  await keys(p, 'Escape');
  assert.equal(await mode(p), 'NORMAL');
  const l2 = await p.locator('.pane.focus .keep.on .compw .cm-line').nth(1).boundingBox();
  await p.mouse.click(l2.x + l2.width - 6, l2.y + l2.height / 2);
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  await p.keyboard.type('!');
  assert.match(await composer(p).evaluate(el => window.__skein.val(el)), /\nsecond line!$/);
});

await test('composer: a triple click shows the line alone from the third press, not a piece of the next line first', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('hello brave world\nsecond line');
  const b = await p.locator('.pane.focus .keep.on .compw .cm-line').first().boundingBox();
  await p.mouse.move(b.x + 50, b.y + b.height / 2);
  for (const n of [1, 2]) { await p.mouse.down({ clickCount: n }); await p.mouse.up({ clickCount: n }); }
  await p.mouse.down({ clickCount: 3 });
  const sel = () => composer(p).evaluate(el => { const [a, z] = window.__skein.at(el); return window.__skein.val(el).slice(a, z); });
  assert.equal(await sel(), 'hello brave world', 'held down');
  await p.mouse.up({ clickCount: 3 });
  await settle(p);
  assert.equal(await sel(), 'hello brave world');
  assert.equal(await mode(p), 'INSERT');
});

await test('/ menu on Codex: its commands and its skills, a skill goes in as $name', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('/');
  const menu = p.locator('.composer-menu');
  await menu.locator('.mi', { hasText: 'Release notes' }).waitFor();
  const names = await menu.locator('.mi:not(.head) .ml').allInnerTexts();
  assert.deepEqual(names.slice(0, 3), ['New', 'Compact', 'Model']);
  assert.deepEqual(names.slice(-2), ['Pdf', 'Release notes']);
  await composer(p).pressSequentially('rel');   // '/rel' finds $release-notes by its name
  assert.deepEqual(await menu.locator('.mi:not(.head) .ml').allInnerTexts(), ['Release notes']);
  await composer(p).press('Enter');
  assert.equal(await composer(p).inputValue(), '$release-notes ');
});

await test('/ menu: Tab picks the highlighted command', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('/co');
  await p.locator('.composer-menu').waitFor();
  await p.keyboard.press('Tab');
  assert.equal(await composer(p).inputValue(), '/compact ');
});

await test('composer controls: a mouse click clears the keyboard mark', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).press('Escape');
  await p.keyboard.press('j');
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on .cf > .kcur').count());
  await composer(p).click();
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on .cf > .kcur').count(), 0);
});

await test('undo past the oldest change toasts', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).press('Escape');
  await p.keyboard.press('u');
  await p.locator('.toast', { hasText: 'Already at oldest change' }).waitFor();
});

await test('leader [ in a chat tab enters the reader', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).press('Escape');
  await keys(p, 'Control+Space [');
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'reader is on');
});

await test('composer controls: i goes back into the text at its end', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('one two three');
  await composer(p).press('Escape');
  await p.keyboard.press('0');
  await p.keyboard.press('j');
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on .cf > .kcur').count());
  await p.keyboard.press('i');
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await composer(p).evaluate(el => window.__skein.at(el)[0]), 'one two three'.length);
});

// ---------- wave 3: clicks ----------

await test('a click on chrome while typing drops the composer to NORMAL; reader cursor cleared', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).click();
  assert.equal(await mode(p), 'INSERT');
  await p.locator('#status').click({ position: { x: 1000, y: 13 } });  // blank bar, past its buttons
  await settle(p);
  assert.equal(await mode(p), 'NORMAL');
  const b = await p.locator('.pane.focus .keep.on .m-asst p').first().boundingBox();
  await p.mouse.click(b.x + 10, b.y + 8);
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'reader on');
  await p.locator('#status').click({ position: { x: 1000, y: 13 } });  // blank bar, past its buttons
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 0, 'reader cleared');
});

await test('double-click on blank space beside a line does nothing', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const th = await p.locator('.pane.focus .keep.on .thread').boundingBox();
  const b = await p.locator('.pane.focus .keep.on .m-asst p').last().boundingBox();
  await p.mouse.dblclick(th.x + 6, b.y + b.height - 6);
  await settle(p);
  assert.equal(await p.locator('.seltb').count(), 0, 'no quote bar');
  assert.notEqual(await mode(p), 'VISUAL');
});

await test('triple-click on blank space beside a line selects that paragraph and keeps it', async p => {
  await p.setViewportSize({ width: 1000, height: 800 });
  await openChat(p, 'Fix session-restore race');
  await openAll(p);
  const th = await p.locator('.pane.focus .keep.on .thread').boundingBox();
  const triple = async (x, y, pause) => {
    await p.mouse.move(x, y);
    for (const n of [1, 2, 3]) { await p.mouse.down({ clickCount: n }); await p.mouse.up({ clickCount: n }); if (pause) await settle(p, pause); }
    await settle(p, 200);
  };
  // beside the last line of a paragraph, and beside the first line of one that wraps; clicks at a person's pace and
  // all at once (the second click's clean-up then runs after the third press)
  const last = p.locator('.pane.focus .keep.on .m-asst p').last(), wrapped = p.locator('.pane.focus .keep.on .m-asst p').filter({ hasText: 'The restore path reads lastActive' }).first();
  for (const [para, top] of [[last, false], [wrapped, true]]) for (const pause of [60, 0]) {
    await para.scrollIntoViewIfNeeded();
    const b = await para.boundingBox();
    if (top) assert.ok(b.height > 30, 'the paragraph wraps');
    await triple(th.x + th.width - 20, top ? b.y + 8 : b.y + b.height - 6, pause);
    assert.equal(await mode(p), 'VISUAL');
    assert.equal(await p.evaluate(() => getSelection().toString()), await para.innerText());
    await keys(p, 'Escape');
  }
  // a line of an opened tool's output: that line
  const out = p.locator('.pane.focus .keep.on pre.cx-out').filter({ hasText: 'PASS  sessions/lock.test.ts' }).first();
  await out.scrollIntoViewIfNeeded();
  const row = await out.evaluate(e => {
    const t = [...e.childNodes].find(n => n.nodeType === 3 && n.data.includes('PASS  sessions/lock.test.ts')), i = t.data.indexOf('PASS  sessions/lock.test.ts');
    const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1); const b = r.getBoundingClientRect(); return b.y + b.height / 2;
  });
  await triple(th.x + th.width - 20, row, 60);
  assert.equal(await mode(p), 'VISUAL');
  assert.equal(await p.evaluate(() => getSelection().toString()), 'PASS  sessions/lock.test.ts');
});

await test('a triple click in a reply shows the line\'s text from the press, not on into the next line until release', async p => {
  await openChat(p, 'Fix session-restore race');
  await openAll(p);
  // the selection as the next frame paints it, while the third press is held and after release
  const end = () => p.evaluate(async () => { await new Promise(r => requestAnimationFrame(r)); const s = getSelection(), r = s.getRangeAt(0); return [r.startContainer.nodeType, r.endContainer.nodeType, s.toString()]; });
  const held = async (el, text) => {
    await el.scrollIntoViewIfNeeded();
    const at = await el.evaluate((e, text) => {
      const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !n.data.includes(text));
      const r = document.createRange(), i = n.data.indexOf(text); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect();
      return { x: b.x + 2, y: b.y + b.height / 2 };
    }, text);
    await p.mouse.move(at.x, at.y);
    for (const n of [1, 2]) { await p.mouse.down({ clickCount: n }); await p.mouse.up({ clickCount: n }); }
    await p.mouse.down({ clickCount: 3 });
    const during = await end();
    await p.mouse.up({ clickCount: 3 }); await settle(p, 200);
    const after = await end();
    await keys(p, 'Escape'); await settle(p, 500);
    return [during, after];
  };
  const para = p.locator('.pane.focus .keep.on .m-asst p').filter({ hasText: 'The restore path reads lastActive' }).first();
  let [during, after] = await held(para, 'The restore');
  assert.deepEqual(during, [3, 3, await para.innerText()], 'held: the paragraph\'s text, not into the block after it');
  assert.deepEqual(after, during);
  [during, after] = await held(p.locator('.pane.focus .keep.on pre.cx-out').filter({ hasText: 'PASS  sessions/lock.test.ts' }).first(), 'PASS  sessions/lock.test.ts');
  assert.equal(during[2], 'PASS  sessions/lock.test.ts', 'held: the output line, no indent or line break');
  assert.deepEqual(after, during);
});

await test('double-click on your own message: edit box with the word selected in INSERT; triple-click opens no menus', async p => {
  await openChat(p, 'Fix session-restore race');
  const word = async () => p.locator('.pane.focus .keep.on .m-user', { hasText: 'Add a regression test too' }).evaluate(el => {
    const t = [...el.querySelectorAll('.mt *, .mt')].flatMap(e => [...e.childNodes]).find(n => n.nodeType === 3 && n.data.includes('regression'));
    const r = document.createRange(), i = t.data.indexOf('regression') + 3; r.setStart(t, i); r.setEnd(t, i + 1);
    const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });
  const at = await word();
  await p.mouse.dblclick(at.x, at.y);
  await p.locator('.pane.focus .keep.on .m-edit').waitFor();
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await p.locator('.pane.focus .keep.on .m-edit .cm-content').evaluate(el => { const [a, b] = window.__skein.at(el); return window.__skein.val(el).slice(a, b); }), 'regression');
  assert.equal(await p.locator('.menu').count(), 0);
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await settle(p);
  const at2 = await word();
  await p.mouse.move(at2.x, at2.y);
  for (const n of [1, 2, 3]) { await p.mouse.down({ clickCount: n }); await p.mouse.up({ clickCount: n }); }
  await settle(p);
  assert.equal(await p.locator('.menu').count(), 0, 'no model menu');
});

await test('esc esc leaves the composer unfocused; i types at the end', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('abc def');
  await composer(p).press('Escape');
  await p.keyboard.press('0');
  await p.keyboard.press('Escape');
  await settle(p);
  assert.ok(!(await composer(p).evaluate(el => el === document.activeElement)), 'nothing focused');
  await p.keyboard.press('i');
  await settle(p);
  assert.equal(await mode(p), 'INSERT');
  assert.equal(await composer(p).evaluate(el => window.__skein.at(el)[0]), 7);
});

await test('launcher: j walks from the controls to the chips and the cards', async p => {
  await p.locator('#side').getByText('New thread').first().click();
  const T = p.locator('.pane.focus .keep.on .newp .cm-content:visible');
  await T.waitFor();
  await T.press('Escape');
  await p.keyboard.press('j');
  await p.keyboard.press('j');
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on .newp .under .kcur').count(), 'a chip is marked');
  await p.keyboard.press('j');
  await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on .newp .cards .kcur').count(), 'a card is marked');
});

// ---- the reader: a reply's action row is a line; a selection is bounded by its message (KNOWN-52..54) ----
const cursorRow = p => p.evaluate(() => { const r = document.querySelector('.pane.focus .keep.on .rowcur'); return r ? r.className : null; });
const ringed = p => p.evaluate(() => document.querySelector('.pane.focus .keep.on .m-acts .kcur')?.getAttribute('aria-label') ?? null);

// Every reader cursor draws a ring or halo a few px outside its item. Each box that clips paint around it
// (a reply's content-visibility, a fold's slide) must leave room for it: returns what is cut, or [] when nothing is.
const cursorCut = p => p.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll('.pane.focus .keep.on .rowcur, .pane.focus .keep.on .kcur')) {
    const s = getComputedStyle(el);
    let ext = 0;
    if (!/inset/.test(s.boxShadow)) for (const m of s.boxShadow.matchAll(/(-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px/g)) ext = Math.max(ext, +m[4]);
    if (s.outlineStyle !== 'none') ext = Math.max(ext, parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset));
    const R = el.getBoundingClientRect();
    for (let a = el.parentElement; a && !a.classList.contains('thread'); a = a.parentElement) {
      const as = getComputedStyle(a), A = a.getBoundingClientRect();
      const clips = [];   // [name, clips x, clips y, margin]
      if (as.overflowX !== 'visible' || as.overflowY !== 'visible') clips.push(['overflow', as.overflowX !== 'visible', as.overflowY !== 'visible', as.overflowX === 'clip' ? parseFloat(as.overflowClipMargin) || 0 : 0]);
      if (as.contentVisibility === 'auto') clips.push(['content-visibility', true, true, parseFloat(as.overflowClipMargin) || 0]);
      if (a.tagName === 'DETAILS' && a.open && el.closest('summary')?.parentElement !== a) {
        const ps = getComputedStyle(a, '::details-content');
        clips.push(['fold', ps.overflowX !== 'visible', ps.overflowY !== 'visible', parseFloat(ps.overflowClipMargin) || 0]);
      }
      for (const [why, x, y, m] of clips) {
        let C = A;
        if (why === 'fold') {   // the fold's content box: the details less its summary
          const rs = [...a.children].filter(k => k.tagName !== 'SUMMARY').map(k => k.getBoundingClientRect());
          if (!rs.length) continue;
          C = { left: A.left, right: A.right, top: Math.min(...rs.map(r => r.top)), bottom: Math.max(...rs.map(r => r.bottom)) };
        }
        const cut = [x && C.left - m - (R.left - ext), x && (R.right + ext) - (C.right + m), y && C.top - m - (R.top - ext), y && (R.bottom + ext) - (C.bottom + m)];
        if (cut.some(c => c > 0.5)) out.push(`${el.className} cut by ${why} (${a.className}): ${cut.map(c => Math.round(+c)).join(' ')}`);
      }
    }
  }
  return out;
});

await test('reader: no cursor ring is clipped, on any kind of item', async p => {
  const seen = new Set();
  for (const t of ['Plan image paste over SSH', 'Refactor queue worker', 'Fix session-restore race', 'Profile slow orders query', 'Bump lockfile to fix CI', 'Add timestamps to chat rows']) {
    await openChat(p, t);
    await composer(p).press('Escape');
    await keys(p, 'k g g');
    for (let i = 0; i < 80; i++) {
      if (await composer(p).evaluate(el => el === document.activeElement)) break;   // j left the transcript
      const at = await p.evaluate(() => document.querySelector('.pane.focus .keep.on .rowcur')?.className.replace('rowcur', '').trim() ?? null);
      if (at !== null) seen.add(at);
      assert.deepEqual(await cursorCut(p), [], `${t}: the cursor on ${at ?? 'a line of text'}`);
      await keys(p, 'j');
    }
  }
  for (const kind of ['sum', 'm-acts', 'af', 'note-row']) assert.ok([...seen].some(c => c.split(' ').includes(kind.split(' ')[0]) && c.includes(kind)), `walked a ${kind} row (saw ${[...seen].join(', ')})`);
});

await test('reply time: always shown on the latest reply, on hover on older ones; reads as time ago with the exact time on hover', async p => {
  await openChat(p, 'Profile slow orders query');
  const rows = p.locator('.pane.focus .keep.on .m-acts'), n = await rows.count();
  // a reply's time is when the next message went: send one so the reply before it has one
  await composer(p).pressSequentially('And the index?');
  await composer(p).press('Enter');
  await rows.nth(n).waitFor();
  await p.mouse.move(0, 0);
  const shown = loc => loc.locator('.dim').evaluate(el => getComputedStyle(el).opacity);
  const latest = rows.last(), older = rows.nth(n - 1);
  assert.equal(await shown(latest), '1', 'the latest reply\'s time shows without hover');
  assert.equal(await shown(older), '0', 'an older reply\'s time waits for hover');
  await older.hover();
  assert.equal(await shown(older), '1', 'and shows on hover');
  assert.match(await latest.locator('.dim').innerText(), /^(just now|\d+[mhd] ago|[A-Z][a-z]{2} \d+(, \d{4})?)$/);
  assert.ok(await latest.locator('.dim').getAttribute('title'), 'the exact time on hover');
});

await test('reply time: a reply keeps its own time when the message after it is edited and resent', async p => {
  await openChat(p, 'Profile slow orders query');
  const rows = p.locator('.pane.focus .keep.on .m-acts');
  const first = rows.first().locator('.dim');
  const before = { text: await first.innerText(), title: await first.getAttribute('title') };
  assert.equal(before.text, '3h ago', 'its message went 3h ago');
  // edit the next message: while the box is open, then after the resend, the first reply still reads its own time
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'business hours' }).click();
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor();
  assert.equal(await first.innerText(), before.text, 'unchanged while editing');
  await box.fill('Is it safe to build at night?');
  await box.press('Enter');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'at night' }).waitFor();
  await rows.nth(1).waitFor();
  assert.equal(await first.innerText(), before.text, 'unchanged after the resend (was "just now")');
  assert.equal(await first.getAttribute('title'), before.title, 'the same exact time');
  assert.match(await rows.last().locator('.dim').innerText(), /^just now$/, 'the new reply is the one that reads just now');
});

await test('reader: j lands on a reply\'s action row; l moves between its buttons; enter presses it', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).press('Escape');
  await keys(p, 'k g g');
  for (let i = 0; i < 8 && !(await cursorRow(p))?.includes('m-acts'); i++) await keys(p, 'j');
  assert.match(await cursorRow(p), /m-acts/, 'j reached the action row');
  assert.equal(await p.locator('.pane.focus .keep.on .m-acts').evaluate(el => getComputedStyle(el).opacity), '1', 'the row shows while the cursor is on it');
  assert.equal(await ringed(p), 'Copy');
  // a reply skips paint off screen (content-visibility), which clips at its edge: the ring must fit inside the clip margin
  const ringClip = () => p.evaluate(() => {
    const b = document.querySelector('.pane.focus .keep.on .m-acts .kcur'), r = b.closest('.reply');
    const bs = getComputedStyle(b), rs = getComputedStyle(r);
    if (rs.contentVisibility !== 'auto') return null;
    const ring = parseFloat(bs.outlineWidth) + parseFloat(bs.outlineOffset), m = parseFloat(rs.overflowClipMargin || '0');
    const B = b.getBoundingClientRect(), R = r.getBoundingClientRect();
    const cut = [R.left - m - (B.left - ring), (B.right + ring) - (R.right + m), R.top - m - (B.top - ring), (B.bottom + ring) - (R.bottom + m)];
    return cut.some(c => c > 0) ? cut.join(' ') : null;
  });
  assert.equal(await ringClip(), null, 'the ring is not clipped by the reply (left right top bottom overshoot)');
  await keys(p, 'l');
  assert.equal(await ringed(p), 'Fork into a new thread');
  assert.equal(await ringClip(), null, 'the fork ring is not clipped either');
  await keys(p, 'h');
  assert.equal(await ringed(p), 'Copy');
  await keys(p, 'Enter');
  await p.locator('.toast', { hasText: 'Copied' }).waitFor();
  assert.match(await p.evaluate(() => navigator.clipboard.readText()), /HH:mm/);
  assert.match(await cursorRow(p), /m-acts/, 'copy keeps the cursor on the row');
  await keys(p, 'k');
  assert.equal(await ringed(p), null, 'leaving the row drops the ring');
});

await test('reader: enter on Fork in the action row forks', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).press('Escape');
  await keys(p, 'k');
  assert.match(await cursorRow(p), /m-acts/, 'k from the composer is the action row (the last line)');
  await keys(p, 'l Enter');
  await p.locator('.toast', { hasText: 'Forked' }).waitFor();
});

await test('reader: G goes to the last action row, gg to the top', async p => {
  await openChat(p, 'Profile slow orders query');
  await composer(p).press('Escape');
  await keys(p, 'k g g');
  assert.equal(await cursorRow(p), null);
  await keys(p, 'Shift+G');
  assert.match(await cursorRow(p), /m-acts/);
  assert.ok(await p.evaluate(() => { const all = document.querySelectorAll('.pane.focus .keep.on .m-acts'); return all[all.length - 1].classList.contains('rowcur'); }), 'the last one');
  await keys(p, 'g g');
  assert.equal(await cursorRow(p), null);
  assert.ok(await p.evaluate(() => document.querySelector('.pane.focus .keep.on .thread').scrollTop) < 50);
});

await test('reader: VISUAL gg / G stay inside one reply and select across prose and code', async p => {
  await openChat(p, 'Profile slow orders query');
  await openAll(p);
  // the cursor into the first reply's prose, after the code block
  await p.locator('.pane.focus .keep.on .m-asst', { hasText: 'Then run the plan again' }).getByText('Then run the plan again').click();
  await settle(p);
  await keys(p, 'v g g');
  assert.equal(await mode(p), 'VISUAL');
  let sel = await p.evaluate(() => getSelection().toString());
  assert.match(sel, /^It is a sequential scan/, `starts at the answer's first line, not "Worked for" (Josh, 2026-11-22): ${sel.slice(0, 40)}`);
  assert.match(sel, /CREATE INDEX orders_account_created/, 'prose and code together');
  assert.ok(!sel.includes('orders-by-account'), 'not the message above');
  await keys(p, 'Shift+G');
  sel = await p.evaluate(() => getSelection().toString());
  assert.match(sel, /ready to review\.?$/, `ends at the reply's last character: ${sel.slice(-40)}`);
  assert.ok(!sel.includes('business hours'), 'not the next message');
  for (let i = 0; i < 4; i++) await keys(p, 'j');
  assert.ok(!(await p.evaluate(() => getSelection().toString())).includes('business hours'), 'j stops at the edge');
  await keys(p, 'Escape g g');
  assert.equal(await mode(p), 'NORMAL');
  assert.ok(await p.evaluate(() => document.querySelector('.pane.focus .keep.on .thread').scrollTop) < 50, 'NORMAL gg is the whole conversation');
});

await test('reader: a mouse drag past a reply stops at its end, across a code block', async p => {
  await openChat(p, 'Profile slow orders query');
  const from = await p.locator('.pane.focus .keep.on .m-asst', { hasText: 'sequential scan' }).boundingBox();
  const to = await p.locator('.pane.focus .keep.on .m-user', { hasText: 'business hours' }).boundingBox();
  await p.mouse.move(from.x + 4, from.y + 6); await p.mouse.down();
  await p.mouse.move(to.x + 20, to.y + 10, { steps: 8 }); await p.mouse.up();
  await settle(p);
  const sel = await p.evaluate(() => getSelection().toString());
  assert.match(sel, /CREATE INDEX/);
  assert.ok(!sel.includes('business hours'), 'not into the next message');
});

// ---- Vim keys off: the mouse clicks and selects as in any app; the arrows still read ----
const vcur = p => p.evaluate(() => { const h = [...(CSS.highlights.get('vcur') || [])][0]; return h ? Math.round(h.getBoundingClientRect().top) : null; });
await test('vim keys off: a click on a reply draws no reader cursor and a drag is a plain selection', async p => {
  await openChat(p, 'Profile slow orders query');
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  await p.locator('.pane.focus .keep.on .m-asst').getByText('then on the primary').first().click();
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 0, 'no reader on a click');
  assert.equal(await vcur(p), null, 'no block cursor');
  assert.equal(await p.locator('#status .vim').count(), 0, 'no mode in the status bar');
  const b = await p.locator('.pane.focus .keep.on .m-asst p').first().boundingBox();
  await p.mouse.move(b.x + 4, b.y + 8); await p.mouse.down(); await p.mouse.move(b.x + 120, b.y + 8, { steps: 6 }); await p.mouse.up();
  await p.locator('.seltb').waitFor();
  assert.ok((await p.evaluate(() => getSelection().toString())).length > 3, 'the drag selected text');
  assert.equal(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 0, 'no VISUAL: the browser\'s own selection');
  await p.locator('.pane.focus .keep.on .m-asst').getByText('then on the primary').first().click({ clickCount: 3 });
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 0, 'a triple click is no V either');
});

await test('vim keys off: esc then up from the composer still reads; letters are not commands there; esc goes back', async p => {
  await openChat(p, 'Profile slow orders query');
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  await composer(p).click();
  await p.keyboard.press('Escape'); await p.keyboard.press('ArrowUp'); await settle(p);
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'the arrow keys read');
  const at = await vcur(p) ?? await p.locator('.pane.focus .keep.on .rowcur').count();
  await keys(p, 'k k g g');
  assert.equal(await vcur(p) ?? await p.locator('.pane.focus .keep.on .rowcur').count(), at, 'k and g g do not move it');
  await p.keyboard.press('Escape'); await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 0, 'esc leaves the reader');
});

// ---- V then y copies the Markdown behind the lines; v then y the text as shown (KNOWN-56) ----
const clip = p => p.evaluate(() => navigator.clipboard.readText());
async function readAt(p, text, position) {
  await p.locator('.pane.focus .keep.on .m-asst').getByText(text, { exact: false }).first().click(position ? { position } : undefined);
  await settle(p);
}

await test('reader yank: V y on list items copies their bullets, numbers and emphasis', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(p, 'Profile slow orders query');
  await readAt(p, 'then on the primary');
  await keys(p, 'Shift+V k y');
  assert.equal((await clip(p)).trimEnd(), '- build it on a **replica** first\n- then on the primary');
  await readAt(p, 'drop the old one');
  await keys(p, 'Shift+V k y');
  assert.equal((await clip(p)).trimEnd(), '1. check the plan\n2. drop the old one');
  await readAt(p, 'it does not lock writes');
  await keys(p, 'Shift+V y');
  assert.equal((await clip(p)).trimEnd(), 'Yes, with `CONCURRENTLY` it does not lock writes ([docs](https://www.postgresql.org/docs/current/sql-createindex.html)):', 'inline code and the link as written');
});

await test('reader yank: V y in a code block copies it with its fences; v y copies the text as shown', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(p, 'Profile slow orders query');
  await readAt(p, 'CREATE INDEX orders_account_created', { x: 12, y: 12 });   // the code block's first line
  await keys(p, 'Shift+V j y');
  let got = (await clip(p)).trimEnd();
  assert.equal(got, '```sql\nCREATE INDEX orders_account_created\n  ON orders (account_id, created_at);\n```', JSON.stringify(got));
  // prose and code together keep the blank line between them
  await readAt(p, 'ON orders (account_id', { x: 40, y: 32 });   // its second line
  await keys(p, 'Shift+V j y');
  got = (await clip(p)).trimEnd();
  assert.equal(got, '```sql\n  ON orders (account_id, created_at);\n```\n\nThen run the plan again.', JSON.stringify(got));
  // charwise stays the rendered text
  await readAt(p, 'build it on a');
  await keys(p, '0 v $ y');
  got = await clip(p);
  assert.equal(got, 'build it on a replica first', JSON.stringify(got));
});

await test('edit box: a long message scrolls with the NORMAL cursor (j, G, gg), and the block cursor stays drawn', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await p.locator('.pane.focus .keep.on .m-user').first().click();
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor();
  await box.fill(Array.from({ length: 30 }, (_, i) => (i % 5 === 3 ? '' : `line ${i}`)).join('\n'));
  await box.press('Escape');
  // the block cursor is inside the box's visible part
  const seen = () => box.evaluate(el => {
    const sc = el.closest('.cm-scroller'), r = sc.getBoundingClientRect(), c = sc.querySelector('.cm-fat-cursor, .cm-cursor-primary');
    if (!c) return false;
    const b = c.getBoundingClientRect(); return b.height > 0 && b.top >= r.top - 1 && b.bottom <= r.bottom + 1;
  });
  const sc = f => box.evaluate((el, f) => { const s = el.closest('.cm-scroller'); return f === 'top' ? s.scrollTop : s.scrollHeight > s.clientHeight; }, f);
  assert.ok(await sc('scrolls'), 'the box scrolls');
  await keys(p, 'G');
  assert.ok(await sc('top') > 0, 'G scrolled down');
  assert.ok(await seen(), 'G: cursor in view');
  await keys(p, 'g g');
  assert.ok(await sc('top') <= 4, 'gg: back at the top (within the padding)');
  for (let i = 0; i < 25; i++) { await p.keyboard.press('j'); assert.ok(await seen(), `j ${i + 1}: cursor in view`); }
  for (let i = 0; i < 25; i++) { await p.keyboard.press('k'); assert.ok(await seen(), `k ${i + 1}: cursor in view`); }
});

await test('composer: ctrl-d / ctrl-u in NORMAL page a long draft (wrapped lines too) and a short one', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const box = composer(p);
  const long = 'A paragraph long enough to wrap over several lines of the composer, '.repeat(6).trim();
  await box.fill(Array.from({ length: 24 }, (_, i) => (i % 6 === 2 ? long : `line ${i}`)).join('\n'));
  await box.press('Escape');   // NORMAL at the end of the draft
  await settle(p);
  const st = () => box.evaluate(el => {
    const sc = el.closest('.cm-scroller'), lh = parseFloat(getComputedStyle(el).lineHeight);
    return { top: Math.round(sc.scrollTop), max: sc.scrollHeight - sc.clientHeight, half: Math.round(sc.clientHeight / 2), lh, pos: window.__skein.at(el)[2], h: sc.clientHeight };
  });
  // the cursor's line on screen, against the top of the field
  const y = () => box.evaluate(el => {
    const sc = el.closest('.cm-scroller'), c = sc.querySelector('.cm-fat-cursor, .cm-cursor-primary');
    return c.getBoundingClientRect().top - sc.getBoundingClientRect().top;
  });
  let s = await st(), presses = 0;
  assert.ok(s.max > s.half * 2, `the draft scrolls (${s.max})`);
  assert.ok(s.top >= s.max - s.lh, 'it starts at the bottom');
  const page = async (key, d) => {
    while (d > 0 ? s.top < s.max - s.lh : s.top > 0) {
      const y0 = await y();
      await keys(p, key); presses++;
      const n = await st(), y1 = await y();
      assert.ok(d > 0 ? n.top > s.top : n.top < s.top, `${key} ${presses} scrolled (${s.top} to ${n.top})`);
      assert.ok(d > 0 ? n.pos > s.pos : n.pos < s.pos, `${key} ${presses} moved the cursor`);
      assert.ok(y1 >= 0 && y1 + n.lh <= n.h + 1, `the cursor is in the field (${y1})`);
      if (Math.abs(n.top - s.top) >= n.half - 1) assert.ok(Math.abs(y1 - y0) <= n.lh, `a full step keeps the cursor's place (${y0} to ${y1})`);
      assert.ok(presses < 60); s = n;
    }
  };
  await page('Control+u', -1);
  await page('Control+d', 1);
  assert.equal(await mode(p), 'NORMAL');
  // a short draft: nothing scrolls, the cursor goes down half the field and back
  await box.press('i'); await box.fill('one\ntwo\nthree\nfour\nfive'); await box.press('Escape');
  const end = (await st()).pos;
  await keys(p, 'Control+u');
  const up = await st();
  assert.ok(up.pos < end && up.top === 0, `ctrl-u moved the cursor up a short draft (${end} to ${up.pos})`);
  await keys(p, 'Control+d');
  assert.ok((await st()).pos > up.pos, 'ctrl-d back down');
});

await test('a long link wraps inside your message bubble and inside a reply', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).fill('see https://example.com/' + 'averyverylongsegment'.repeat(14) + ' please');
  await composer(p).press('Enter');
  const u = p.locator('.pane.focus .keep.on .m-user', { hasText: 'please' });
  await u.waitFor();
  const fits = await u.evaluate(el => { const col = el.closest('[data-read]').getBoundingClientRect(), r = el.getBoundingClientRect(); return el.scrollWidth <= el.clientWidth && r.right <= col.right + 1; });
  assert.ok(fits, 'the bubble holds the link');
  assert.equal(await p.locator('.pane.focus .keep.on .prose').first().evaluate(el => getComputedStyle(el).overflowWrap), 'anywhere');
});

await test('handoff: after chat sends, the terminal starts again and resumes (one writer at a time)', async p => {
  // the terminal drives: show it, so its TUI runs
  await p.evaluate(() => { const a = window.__skein.api, spawn = a.pty.spawn; window.__spawns = []; a.pty.spawn = async s => { window.__spawns.push(s); return spawn(s); }; });
  await p.locator('#side').getByText('Migrate ETL config to TOML', { exact: true }).first().click();
  const seg = v => p.locator(`.pane.focus .tb .seg button[aria-label^="${v}"]`);
  await seg('Terminal').click();
  await p.locator('.pane.focus .keep.on .term-host .xterm').waitFor();
  await p.waitForFunction(() => window.__spawns.length === 1);
  // a look at chat and back keeps the same TUI; switching to chat gives it the thread, with no Take back to press
  await seg('Chat').click();
  await p.locator('.pane.focus .keep.on .compw .comp').waitFor();
  assert.equal(await p.locator('.pane.focus .keep.on .mirror').count(), 0);
  assert.equal(await p.locator('.toast', { hasText: 'Chat has the thread again' }).count(), 0, 'no toast for a plain switch');
  await seg('Terminal').click();
  await p.locator('.pane.focus .keep.on .term-host .xterm').waitFor();
  await settle(p, 200);
  assert.equal(await p.evaluate(() => window.__spawns.length), 1, 'no restart when chat sent nothing');
  // chat sends: the TUI closes (no "exited" row), and showing the terminal starts it again
  await seg('Chat').click();
  await composer(p).fill('Rename the env var too');
  await composer(p).press('Enter');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'Rename the env var too' }).waitFor();
  await seg('Terminal').click();
  await p.waitForFunction(() => window.__spawns.length === 2);
  const [first, again] = await p.evaluate(() => window.__spawns);
  assert.equal(again.run.kind, 'claude');
  assert.equal(again.run.session, first.run.session, 'the same session, resumed');
  assert.equal(again.run.args, undefined, 'a first prompt is not sent again');
  assert.equal(await p.locator('.pane.focus .keep.on .t-exit').count(), 0);
});

await test('send refused (the terminal is mid-turn): the message comes back to the composer, with the reason', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.evaluate(() => { window.__skein.api.chat.send = async () => { throw new Error("Error invoking remote method 'chat.send': Error: Claude Code is still running a turn in the terminal."); }; });
  await composer(p).fill('Also show seconds');
  await composer(p).press('Enter');
  await p.locator('.toast', { hasText: 'Claude Code is still running a turn in the terminal.' }).waitFor();
  assert.equal(await composer(p).inputValue(), 'Also show seconds');
});

await test('reader: gg scrolls the transcript all the way to the top, G all the way to the bottom', async p => {
  await openChat(p, 'Fix session-restore race');
  await openAll(p);
  const sc = () => p.locator('.pane.focus .keep.on .thread').evaluate(t => ({ top: t.scrollTop, max: t.scrollHeight - t.clientHeight }));
  assert.ok((await sc()).max > 40, 'the thread scrolls');
  await keys(p, 'g g');
  assert.equal((await sc()).top, 0, 'gg: at the very top');
  await keys(p, 'G');
  const s = await sc();
  assert.ok(s.max - s.top <= 1, `G: at the very bottom (${s.top} of ${s.max})`);
});

await test('/ menu: sections when nothing is typed; one list with source tags while typing', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).pressSequentially('/');
  const menu = p.locator('.composer-menu');
  await menu.waitFor();
  // the menu shows the bundled list until the harness answers (60 ms in the fake): wait for that answer's More section
  await menu.locator('.mi.head', { hasText: 'More' }).waitFor();
  const heads = await menu.locator('.mi.head').allInnerTexts();
  assert.deepEqual(heads.map(h => h.trim()), ['Claude Code', 'Skein', 'Skills', 'More']);
  await composer(p).pressSequentially('si');
  await p.waitForFunction(() => !document.querySelector('.composer-menu .mi.head'));
  assert.equal(await menu.locator('.mi', { hasText: 'Side chat' }).first().locator('.src').innerText(), 'Skein');
});

await test('your message keeps its line breaks and renders Markdown', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).fill('first line\nsecond line\n\n- one\n- **two**\n\nsee `code` here');
  await composer(p).press('Enter');
  const u = p.locator('.pane.focus .keep.on .m-user', { hasText: 'second line' });
  await u.waitFor();
  assert.equal(await u.locator('br').count(), 1, 'the single line break is kept');
  assert.equal(await u.locator('li').count(), 2);
  assert.equal(await u.locator('strong, b').first().innerText(), 'two');
  assert.equal(await u.locator('code').innerText(), 'code');
});

await test('a triple click selects the whole paragraph, not one wrapped line, and stops at its end', async p => {
  await p.setViewportSize({ width: 1000, height: 800 });
  await openChat(p, 'Fix session-restore race');
  await openAll(p);
  const para = p.locator('.pane.focus .keep.on .m-asst p').filter({ hasText: 'The restore path reads lastActive' }).first();
  await para.scrollIntoViewIfNeeded();
  const r = await para.boundingBox();
  assert.ok(r.height > 30, 'the paragraph wraps');
  await p.mouse.click(r.x + 30, r.y + 8, { clickCount: 3 });
  await settle(p, 200);
  assert.equal(await mode(p), 'VISUAL');
  assert.equal(await p.evaluate(() => getSelection().toString()), await para.innerText());
});

await test('a triple click in a code block selects the line clicked, not the block; dragged on, the lines dragged over', async p => {
  await openChat(p, 'Profile slow orders query');
  const pre = p.locator('.pane.focus .keep.on .m-asst pre.code').first();
  await pre.scrollIntoViewIfNeeded();
  const r = await pre.boundingBox(), lh = r.height / 2 - 5;
  const line = async (y, n = 3) => { for (let i = 1; i <= n; i++) { await p.mouse.down({ clickCount: i }); await p.mouse.up({ clickCount: i }); } await settle(p, 200); };
  // the second line, indented: from its first character to its last
  await p.mouse.move(r.x + 60, r.y + lh * 1.5); await line();
  assert.equal(await mode(p), 'VISUAL');
  assert.equal(await p.evaluate(() => getSelection().toString()), 'ON orders (account_id, created_at);');
  await keys(p, 'Escape');
  // the first line, then dragged down onto the second: both lines
  await p.mouse.move(r.x + 30, r.y + lh / 2);
  for (let i = 1; i < 3; i++) { await p.mouse.down({ clickCount: i }); await p.mouse.up({ clickCount: i }); }
  await p.mouse.down({ clickCount: 3 }); await p.mouse.move(r.x + 60, r.y + lh * 1.5, { steps: 6 }); await p.mouse.up({ clickCount: 3 });
  await settle(p, 200);
  assert.equal(await mode(p), 'VISUAL');
  assert.equal(await p.evaluate(() => getSelection().toString()), 'CREATE INDEX orders_account_created\n  ON orders (account_id, created_at);');
  await keys(p, 'Escape');
  // with Vim keys off, the browser's own triple click: that line alone
  await p.evaluate(() => { window.__skein.S.settings.vim = false; });
  await p.mouse.move(r.x + 30, r.y + lh / 2); await line();
  assert.equal((await p.evaluate(() => getSelection().toString())).trim(), 'CREATE INDEX orders_account_created');
});

await test('popups fit the window: the model picker of an edit box near the top opens below its button', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await p.locator('.pane.focus .keep.on .m-user').first().click();
  await p.locator('.pane.focus .keep.on .m-edit .cm-content').waitFor();
  const chip = p.locator('.pane.focus .keep.on .m-edit .chip[title="Model and effort"]');
  const c = await chip.boundingBox();
  await chip.click();
  const menu = p.locator('.menu.model');
  await menu.waitFor();
  const m = await menu.boundingBox();
  assert.ok(m.y >= c.y + c.height, `below the button (${m.y} vs ${c.y + c.height})`);
  assert.ok(m.y + m.height <= 800 && m.x >= 0 && m.x + m.width <= 1280, 'inside the window');
});

await test('the transcript fades out above the composer, with a band in the pane colour (no mask, so Windows keeps ClearType)', async p => {
  await openChat(p, 'Fix session-restore race');
  const t = p.locator('.pane.focus .keep.on .chat > .thread');
  const f = await t.evaluate(el => { const a = getComputedStyle(el, '::after'); return { bg: a.backgroundImage, pos: a.position, h: a.height, events: a.pointerEvents }; });
  assert.match(f.bg, /linear-gradient/);
  assert.deepEqual([f.pos, f.h, f.events], ['sticky', '64px', 'none'], 'stuck to the bottom, the room under the last line, clicks go through');
  // masked text loses ClearType: nothing from the window down to a reply's words is masked
  const masked = await t.evaluate(el => { const out = []; for (let e = el.querySelector('.prose'); e; e = e.parentElement) { const s = getComputedStyle(e); if ((s.maskImage || s.webkitMaskImage || 'none') !== 'none') out.push(e.className); } return out; });
  assert.deepEqual(masked, []);
});

await test('Markdown bold is Semibold everywhere; code is Regular on Windows (Cascadia 350 is SemiLight), 350 on the Mac', async p => {
  const w = async os => {
    const q = await page(p.context().browser(), { os });
    try {
      await openChat(q, 'Tidy PowerShell profile');
      await composer(q).fill('a **bold** word and `code`');
      await composer(q).press('Enter');
      const u = q.locator('.pane.focus .keep.on .m-user', { hasText: 'bold word' });
      return [await u.locator('b').evaluate(e => getComputedStyle(e).fontWeight), await u.locator('code').evaluate(e => getComputedStyle(e).fontWeight)];
    } finally { await q.close(); }
  };
  assert.deepEqual(await w('win'), ['600', '400']);
  assert.deepEqual(await w('mac'), ['600', '350']);
});

await test('Markdown tables render as tables: alignment, formatting in cells, sideways scroll when wide', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const wide = 'x'.repeat(30);
  await composer(p).fill(`before\n| Name | Count | Note |\n|:-----|------:|:----:|\n| **a** | 1 | \`code\` |\n| b \\| c | 22 | ${wide} ${wide} ${wide} ${wide} |\n\nafter`);   // GFM: a table runs to a blank line
  await composer(p).press('Enter');
  const u = p.locator('.pane.focus .keep.on .m-user', { hasText: 'after' });
  await u.waitFor();
  const t = u.locator('table');
  assert.deepEqual(await t.locator('th').allInnerTexts(), ['Name', 'Count', 'Note']);
  assert.equal(await t.locator('tbody tr').count(), 2);
  assert.equal(await t.locator('tbody tr').first().locator('td b').innerText(), 'a');
  assert.equal(await t.locator('tbody tr').nth(1).locator('td').first().innerText(), 'b | c', 'an escaped pipe stays in its cell');
  assert.equal(await t.locator('td').nth(1).evaluate(e => getComputedStyle(e).textAlign), 'right');
  assert.equal(await u.locator('p').first().innerText(), 'before', 'the paragraph above ends where the table starts');
  assert.equal(await u.locator('.tbl').evaluate(e => getComputedStyle(e).overflowX), 'auto');
});

await test('a phrase in a table cell keeps about two lines beside a column of prose', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).fill(`| Option | When | Cost | Notes |\n|---|---|---|---|\n| Lock on restore | Restores that land mid-write | One extra lock per restore | ${'The restore waits for the store to flush before it reads. '.repeat(4)}|\n\nphrases`);
  await composer(p).press('Enter');
  const u = p.locator('.pane.focus .keep.on .m-user', { hasText: 'phrases' });
  await u.waitFor();
  const w = await u.locator('tbody td').evaluateAll(cs => cs.map(c => c.offsetWidth));
  assert.ok(w[1] >= 170 && w[2] >= 170, `no skinny column: ${w}`);
});

await test('Markdown tables: an empty first header cell keeps every column in place', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).fill('|   | A | B |\n|---|---|---|\n| x | 1 | 2 |\n|  |  | 3 |\n\nend');
  await composer(p).press('Enter');
  const t = p.locator('.pane.focus .keep.on .m-user', { hasText: 'end' }).locator('table');
  await t.waitFor();
  assert.deepEqual(await t.locator('th').allInnerTexts(), ['', 'A', 'B']);
  assert.deepEqual(await t.locator('tbody tr').first().locator('td').allInnerTexts(), ['x', '1', '2']);
  assert.deepEqual(await t.locator('tbody tr').nth(1).locator('td').allInnerTexts(), ['', '', '3']);
});

await test('Markdown tables: under an empty corner, the row labels keep their column wide enough to read', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const prose = 'Resumes with the session id from the transcript, keeping the rollout file on disk.';
  await composer(p).fill(`|   | One | Two | Three |\n|---|---|---|---|\n| Session resume | ${prose} | ${prose} | ${prose} |\n| Permission modes, all kinds | ${prose} | ${prose} | ${prose} |\n\nlabels end`);
  await composer(p).press('Enter');
  const u = p.locator('.pane.focus .keep.on .m-user', { hasText: 'labels end' });
  await u.locator('table').waitFor();
  const lines = i => u.locator('tbody tr').nth(i).locator('td').first().evaluate(td => {
    const r = document.createRange(); r.selectNodeContents(td);
    return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size;
  });
  assert.equal(await lines(0), 1, 'a short label stays on one line');
  const n = await lines(1);
  assert.ok(n >= 2 && n <= 3, `a longer one breaks between its 4 words, not between letters (${n} lines)`);
});

await test('Markdown tables: wide ones keep prose columns readable, scroll sideways, and follow the reader cursor', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const prose = 'Compacts the conversation when the context window is nearly full, keeping a summary.';
  const row = n => `| \`key${n}\` | ${prose} | ${prose} | ${prose} | last${n} |`;
  await composer(p).fill(`| Key | One | Two | Three | End |\n|---|---|---|---|---|\n${row(1)}\n${row(2)}\n\nwide end`);
  await composer(p).press('Enter');
  const u = p.locator('.pane.focus .keep.on .m-user', { hasText: 'wide end' }), box = u.locator('.tbl');
  await box.waitFor();
  const w = await u.locator('td.w').first().evaluate(e => e.getBoundingClientRect().width / parseFloat(getComputedStyle(e).fontSize));
  assert.ok(w >= 14.9, `a prose column keeps its width (${w.toFixed(1)}em)`);
  assert.equal(await u.locator('td').first().evaluate(e => e.classList.contains('w')), false, 'a short cell sets no width');
  assert.ok(await box.evaluate(e => e.scrollWidth > e.clientWidth), 'the table scrolls sideways');
  // the reader cursor walks right along the row: the box scrolls to keep it in sight, and back
  const seen = () => p.evaluate(() => {
    const h = [...(CSS.highlights.get('vcur') || [])][0], b = h?.startContainer.parentElement.closest('.tbl');
    if (!b) return { text: null };
    const r = h.getBoundingClientRect(), o = b.getBoundingClientRect();
    return { left: b.scrollLeft, inside: r.left >= o.left - 1 && r.right <= o.right + 1, text: h.startContainer.data };
  });
  // into the reader, up into the table's last row (clicking your message would edit it), then along it with w and b
  await composer(p).press('Escape');
  for (let i = 0; i < 8 && !(await seen()).text; i++) await p.keyboard.press('k');
  for (let i = 0; i < 80 && (await seen()).text !== 'last2'; i++) await p.keyboard.press('w');
  await settle(p);
  let s = await seen();
  assert.equal(s.text, 'last2', 'w goes cell by cell to the last column');
  assert.ok(s.left > 0 && s.inside, 'the box scrolled to show the cursor');
  for (let i = 0; i < 80 && (await seen()).text !== 'key2'; i++) await p.keyboard.press('b');
  await settle(p);
  s = await seen();
  assert.ok(s.left === 0 && s.inside, 'and back to the first column');
});

await test('new thread: after the model or permissions picker closes, the composer has the keys again in INSERT', async p => {
  const box = p.locator('.pane.focus .keep.on .comp .cm-content').first();
  await box.click();
  const back = async why => {
    await p.waitForFunction(() => !document.querySelector('.layer .menu') && document.activeElement?.matches('.pane.focus .keep.on .comp .cm-content'), null, { timeout: 2000 }).catch(() => {});
    assert.ok(await box.evaluate(el => el === document.activeElement), `${why}: the composer has focus`);
    assert.equal(await mode(p), 'INSERT', `${why}: INSERT`);
  };
  // /model, enter on a model
  await p.keyboard.type('/model'); await settle(p);
  await p.keyboard.press('Enter'); await p.locator('.menu.model').waitFor();
  await p.keyboard.press('Enter');
  await back('picked with enter');
  // /model, esc (the picker's NORMAL), esc (closed)
  await p.keyboard.type('/model'); await settle(p);
  await p.keyboard.press('Enter'); await p.locator('.menu.model').waitFor();
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await back('closed with esc');
  // the chips, by mouse
  await p.locator('.pane.focus .keep.on .comp .cf [title="Model and effort"]').click(); await p.locator('.menu.model').waitFor();
  await p.locator('.menu.model .mi').filter({ hasNotText: 'Effort' }).nth(1).click();
  await back('picked with the mouse');
  await p.locator('.pane.focus .keep.on .comp .cf [title="Permissions"]').click(); await p.locator('.layer .menu').waitFor();
  await p.keyboard.press('Escape');
  await back('permissions closed with esc');
});

await test('model picker: hovering a model previews every control that depends on it, the effort row stays dimmed, Ultracode only for a model that has it', async p => {
  await p.locator('.pane.focus .keep.on .comp .cf [title="Model and effort"]').click();
  const menu = p.locator('.menu.model'); await menu.waitFor();
  const state = () => menu.evaluate(m => ({ h: Math.round(m.getBoundingClientRect().height), pins: m.querySelectorAll('.m-pin > *').length, none: !!m.querySelector('.eff.none'), ultra: [...m.querySelectorAll('.mi')].some(x => x.textContent.includes('Ultracode')) }));
  const s0 = await state();
  assert.equal(s0.pins, 3, 'effort, Ultracode and Fast mode'); assert.ok(!s0.none && s0.ultra);
  await menu.locator('.mi', { hasText: 'Haiku 4.5' }).hover(); await settle(p, 200);
  const s1 = await state();
  assert.ok(s1.none, 'the effort row stays, dimmed: Haiku 4.5 has no effort levels'); assert.ok(!s1.ultra, 'no Ultracode on Haiku 4.5'); assert.equal(s1.h, s0.h, 'the open menu keeps its height, so no row moves under the pointer');
  await menu.locator('.mi', { hasText: 'GPT-6.2 Sol' }).hover(); await settle(p, 200);
  const s2 = await state();
  assert.ok(!s2.none, 'Sol has levels'); assert.ok(!s2.ultra, 'no Ultracode row for a Codex model'); assert.equal(s2.pins, 2, 'effort and Codex\'s Fast'); assert.equal(s2.h, s0.h);
  await menu.getByRole('option', { name: 'Opus 5.5', exact: true }).hover(); await settle(p, 200);
  const s3 = await state();
  assert.ok(!s3.none && s3.ultra, 'back on a Claude model: both rows');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
});

await test('reader: a double- or triple-click drag that ends past a paragraph keeps its selection in VISUAL', async p => {
  await openChat(p, 'Fix session-restore race');
  await openAll(p);
  const para = p.locator('.pane.focus .keep.on .m-asst p').first();
  const tail = (await para.innerText()).trim().slice(-12);
  const drag = async (clicks, dx, dy) => {
    await p.evaluate(() => getSelection().removeAllRanges()); await p.keyboard.press('Escape');
    await para.evaluate(e => e.scrollIntoView({ block: 'center' })); await settle(p);
    const bb = await para.boundingBox();
    await p.mouse.move(bb.x + 30, bb.y + 8);
    for (let c = 1; c <= clicks; c++) { await p.mouse.down({ clickCount: c }); if (c < clicks) await p.mouse.up({ clickCount: c }); }
    const end = await para.evaluate(el => { const r = document.createRange(); r.selectNodeContents(el); const rs = r.getClientRects(); const l = rs[rs.length - 1]; return { x: l.right, y: l.bottom }; });
    await p.mouse.move(end.x + dx, end.y + dy, { steps: 8 });
    await p.mouse.up({ clickCount: clicks }); await settle(p, 250);
    return { mode: await mode(p), text: await p.evaluate(() => getSelection().toString()), bar: await p.locator('.seltb').count() };
  };
  for (const [clicks, dx, dy, why] of [[2, 40, -4, 'double, past the line end'], [1, 40, -4, 'single, past the line end'], [3, 40, -4, 'triple, past the line end'], [3, 40, 14, 'triple, onto the row below']]) {
    const r = await drag(clicks, dx, dy);
    assert.equal(r.mode, 'VISUAL', why);
    assert.ok(r.text.includes(tail), `${why}: through the paragraph's end (${JSON.stringify(r.text.slice(-30))})`);
    assert.equal(r.bar, 1, `${why}: the quote bar`);
  }
  await p.keyboard.press('Escape');
});

// ---------- quote chips: a chat icon and blue words, as Cursor's (Josh, 2026-11-21) ----------
async function quoteFirst(p) {
  await openChat(p, 'Tidy PowerShell profile');
  await p.evaluate(() => {
    const el = document.querySelector('.pane.focus .keep.on .m-asst p').firstChild; const r = document.createRange();
    r.setStart(el, 0); r.setEnd(el, 20); getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
}
/** The chip as drawn: its colour and background, and where its icon sits against its words. */
const chipLook = p => p.evaluate(() => {
  const comp = document.querySelector('.pane.focus .keep.on .compw'), toks = [...comp.querySelectorAll('.cm-content .tok')], tok = toks[0];
  const icon = comp.querySelector('.cm-content .qi svg'), ib = icon?.getBoundingClientRect(), cs = getComputedStyle(tok);
  const left = Math.min(...toks.flatMap(t => [...t.getClientRects()].map(r => r.left))), top = Math.min(...toks.map(t => t.getBoundingClientRect().top)), bottom = Math.max(...toks.map(t => t.getBoundingClientRect().bottom));
  return {
    color: cs.color, blue: getComputedStyle(document.documentElement).getPropertyValue('--blue').trim(), bg: cs.backgroundColor, hot: tok.classList.contains('hot'), on: tok.classList.contains('on'),
    icon: !!icon && (getComputedStyle(icon).color === cs.color || tok.classList.contains('on')),
    iconIn: !!ib && ib.left >= left - 1 && ib.right <= left + 22 && ib.top >= top - 2 && ib.bottom <= bottom + 2,
  };
});
/** The composer's selection, from its editor. */
const compSel = p => p.evaluate(() => { const s = window.__skein.cm('.pane.focus .keep.on .compw'); return [Math.min(s.head, s.anchor), Math.max(s.head, s.anchor)]; });
const rgb = hex => { const n = parseInt(hex.slice(1), 16); return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`; };

await test('quote chip: a chat icon, then the words in blue with no pill (dark and light)', async p => {
  await quoteFirst(p);
  for (const theme of ['dark', 'light']) {
    await p.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
    await settle(p, 60);
    const c = await chipLook(p);
    assert.equal(c.color, rgb(c.blue), `${theme}: the words are blue`);
    assert.equal(c.bg, 'rgba(0, 0, 0, 0)', `${theme}: no pill while idle`);
    assert.ok(c.icon && c.iconIn, `${theme}: the blue chat icon sits at the chip's start`);
  }
  const v = await composer(p).inputValue();
  assert.ok(v.startsWith('⁣  “'), 'the icon holds its own space in the text');
});

await test('quote chip: typed words stay the normal colour, and INSERT shows the caret', async p => {
  await quoteFirst(p);
  await p.keyboard.type('why');
  const [plain, caret] = await p.evaluate(() => {
    const ln = document.querySelector('.pane.focus .keep.on .compw .cm-line');
    return [getComputedStyle(ln).color === getComputedStyle(document.body).color, !!document.querySelector('.pane.focus .keep.on .compw .cm-cursor-primary')];
  });
  assert.ok(plain, 'words outside the chip use --fg');
  assert.ok(caret, 'the INSERT caret still shows');
});

await test('quote chip: hover gives it a soft fill and the x; leaving takes both away', async p => {
  await quoteFirst(p);
  const tok = await p.locator('.pane.focus .keep.on .compw .cm-content .tok').last().boundingBox();
  await p.mouse.move(tok.x + tok.width / 2, tok.y + tok.height / 2);
  await p.locator('.tokx').waitFor();
  await settle(p, 200);
  let c = await chipLook(p);
  assert.ok(c.hot && c.bg !== 'rgba(0, 0, 0, 0)', 'hovered: filled');
  assert.ok(c.iconIn, 'the icon stays put');
  await p.mouse.move(tok.x + tok.width / 2, tok.y - 150);
  await settle(p, 200);
  c = await chipLook(p);
  assert.ok(!c.hot && c.bg === 'rgba(0, 0, 0, 0)', 'left: plain again');
  assert.equal(await p.locator('.tokx').count(), 0);
  await p.mouse.move(tok.x + tok.width / 2, tok.y + tok.height / 2);
  await p.locator('.tokx').waitFor();
  await keys(p, 'Control+Space n');
  await p.locator('.pane.focus .keep.on .newp').waitFor();
  assert.equal(await p.locator('.tokx').count(), 0, 'switching tabs by keyboard hides the remove button');
});

await test('quote chip: the NORMAL block and VISUAL cover it whole, and its icon still shows', async p => {
  await quoteFirst(p);
  const end = (await composer(p).inputValue()).indexOf('⁣', 1) + 1;
  await keys(p, 'Escape 0');
  assert.ok((await chipLook(p)).on, 'NORMAL: the block is the whole chip');
  assert.ok((await chipLook(p)).icon, 'NORMAL: the icon shows on the block');
  await keys(p, 'v l');
  assert.equal(await mode(p), 'VISUAL');
  const [a, b] = await compSel(p);
  assert.ok(a === 0 && b >= end, `VISUAL: the selection takes the chip and goes on (${a}, ${b}, ${end})`);
  const c = await chipLook(p);
  assert.ok(c.iconIn, 'VISUAL: the icon still shows');
  assert.equal(c.color, rgb(c.blue), 'VISUAL: the words stay blue under the selection');
});

await test('quote chip: removed from the keyboard, icon and all (x in NORMAL, d in VISUAL)', async p => {
  await quoteFirst(p);
  await p.keyboard.type('why');
  await keys(p, 'Escape 0 x');
  assert.equal(await p.locator('.pane.focus .keep.on .compw .cm-content .tok').count(), 0);
  assert.equal(await p.locator('.pane.focus .keep.on .compw .qi').count(), 0, 'no icon left behind');
  await keys(p, 'u');
  assert.equal(await p.locator('.pane.focus .keep.on .compw .qi svg').count(), 1, 'undo brings the chip and its icon back');
  const tok = await p.locator('.pane.focus .keep.on .compw .cm-content .tok').last().boundingBox();
  await p.mouse.move(tok.x + tok.width / 2, tok.y + tok.height / 2);
  await p.locator('.tokx').waitFor();   // still a quote (it lights up its source), not just its words
  await p.mouse.move(tok.x, tok.y - 150);
  await keys(p, '0 v d');
  assert.equal(await p.locator('.pane.focus .keep.on .compw .cm-content .tok').count(), 0, 'VISUAL d takes it whole');
  assert.ok((await composer(p).inputValue()).endsWith('why'));
});

await test('quote chip: sent, it shows as a quote and its source stops lighting up; edited, it is a chip again that points at its source', async p => {
  await quoteFirst(p);
  const hl = () => p.evaluate(() => CSS.highlights.get('note')?.size ?? 0);
  assert.equal(await hl(), 1, 'the source lights up while the quote waits');
  await composer(p).pressSequentially('why?');
  await composer(p).press('Enter');
  const sent = p.locator('.pane.focus .keep.on .m-user', { hasText: 'why?' });
  await sent.waitFor();
  await settle(p);
  assert.equal(await sent.locator('blockquote').count(), 1, 'the sent message shows the quote as a quote');
  assert.equal(await hl(), 0, 'once sent, the source is no longer lit');
  await sent.locator('p', { hasText: 'why?' }).click();
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor();
  assert.equal(await box.locator('.tok').count(), 1, 'the edit box has the quote as a chip');
  assert.ok((await box.inputValue()).endsWith('why?'));
  await settle(p);
  assert.equal(await hl(), 1, 'in the edit box the quote lights up its source again');
  const tok = await box.locator('.tok').boundingBox();
  await p.mouse.move(tok.x + tok.width / 2, tok.y + tok.height / 2);
  await p.waitForFunction(() => (CSS.highlights.get('note-hot')?.size ?? 0) === 1);   // hovered: its source is the bright one
  await box.press('Enter');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
  await settle(p);
  assert.equal(await hl(), 0, 'resent, the source is no longer lit');
  await p.locator('.pane.focus .keep.on .m-user', { hasText: 'why?' }).locator('p', { hasText: 'why?' }).click();
  await box.waitFor();
  await settle(p);
  assert.equal(await hl(), 1, 'edited again after a resend, it still points at its source');
});

await test('quote chip: Add to Chat with the edit box open goes into the edit box; sent, its source stops lighting up', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await p.locator('.pane.focus .keep.on .m-user').first().click();
  const box = p.locator('.pane.focus .keep.on .m-edit .cm-content');
  await box.waitFor();
  await p.evaluate(() => {
    const el = document.querySelector('.pane.focus .keep.on .m-asst p, .pane.focus .keep.on .m-asst li').firstChild; const r = document.createRange();
    r.setStart(el, 0); r.setEnd(el, 20); getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
  const hl = () => p.evaluate(() => CSS.highlights.get('note')?.size ?? 0);
  assert.equal(await box.locator('.tok').count(), 1, 'the chip is in the edit box');
  assert.equal(await composer(p).inputValue(), '', 'the thread composer is untouched');
  assert.equal(await hl(), 1);
  await box.press('Enter');
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .m-edit'));
  await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on .m-user blockquote').count(), 1, 'the resent message shows the quote');
  assert.equal(await hl(), 0, 'once sent, the source is no longer lit');
});

await test('quote chip: two chips each get an icon, in order', async p => {
  await quoteFirst(p);
  await p.evaluate(() => {
    const el = document.querySelectorAll('.pane.focus .keep.on .m-asst p')[1]?.firstChild ?? document.querySelector('.pane.focus .keep.on .m-asst p').firstChild; const r = document.createRange();
    r.setStart(el, 0); r.setEnd(el, Math.min(12, el.length)); getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await p.keyboard.press(`${mod}+l`);
  await settle(p);
  const xs = await p.evaluate(() => [...document.querySelectorAll('.pane.focus .keep.on .compw .qi svg')].map(s => s.getBoundingClientRect().left));
  const ts = await p.evaluate(() => [...new Set([...document.querySelectorAll('.pane.focus .keep.on .compw .tok[data-q]')].map(s => s.dataset.q))].map(q => Math.min(...[...document.querySelectorAll(`.pane.focus .keep.on .compw .tok[data-q="${q}"]`)].map(s => s.getBoundingClientRect().left))));
  assert.equal(xs.length, 2);
  assert.ok(Math.abs(xs[0] - ts[0]) < 3 && Math.abs(xs[1] - ts[1]) < 3, 'each icon at its own chip');
});

await test('popups keep the side they opened on: filtering the / menu and the model picker never flips them', async p => {
  await p.setViewportSize({ width: 1100, height: 800 });
  const side = () => p.evaluate(() => { const m = document.querySelector('.menu'), c = document.querySelector('.pane.focus .keep.on .comp'); return m && (m.getBoundingClientRect().top >= c.getBoundingClientRect().bottom - 1 ? 'below' : 'above'); });
  await p.locator('.pane.focus .keep.on .comp .cm-content').first().click();
  await p.keyboard.type('/'); await settle(p, 250);
  const first = await side();
  assert.equal(first, 'below', 'the whole list has no room above the new-thread composer');
  for (const k of ['c', 'o', 'm']) { await p.keyboard.type(k); await settle(p); assert.equal(await side(), first, `still ${first} after /…${k}`); }
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await p.locator('.pane.focus .keep.on .comp .cf [title="Model and effort"]').click();
  await p.locator('.menu.model').waitFor(); await settle(p, 250);
  const m = await side();
  for (const q of ['h', 'a', 'i']) { await p.keyboard.type(q); await settle(p); assert.equal(await side(), m, 'the model picker stays put while searching'); }
});

await test('model picker: stays inside the window after its list is measured again (rows past Haiku 4.5 stay reachable)', async p => {
  await p.setViewportSize({ width: 1100, height: 620 });
  await p.locator('.pane.focus .keep.on .comp .cf [title="Model and effort"]').click();
  const menu = p.locator('.menu.model'); await menu.waitFor(); await settle(p, 250);
  const inside = async why => { const b = await menu.boundingBox(); assert.ok(b.y + b.height <= 620, `${why}: bottom ${Math.round(b.y + b.height)} inside 620`); };
  await inside('open');
  // a search re-measures the list; one that ends where it started used to drop the height cap
  await p.keyboard.type('o'); await settle(p); await p.keyboard.press('Backspace'); await settle(p);
  await inside('after a search');
  for (let i = 0; i < 12; i++) await p.keyboard.press('ArrowDown');
  await settle(p);
  await inside('after moving down the list');
  const sel = await menu.locator('.mi.sel').boundingBox();
  assert.ok(sel.y >= 0 && sel.y + sel.height <= 620, 'the selected row is in view');
});

await test('/ menu: Claude Code lists its everyday commands first with their own icons and short hints, skills and the rest after', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).click();
  await p.keyboard.type('/');
  const menu = p.locator('.menu.composer-menu'); await menu.waitFor(); await settle(p, 250);
  assert.deepEqual(await menu.locator('.mi.head').allInnerTexts(), ['Claude Code', 'Skein', 'Skills', 'More']);
  const rows = await menu.locator('.mi:not(.head)').evaluateAll(xs => xs.map(x => ({ l: x.querySelector('.ml').textContent, h: x.querySelector('.mh')?.textContent ?? '', i: x.querySelector('.mic svg')?.getAttribute('class') ?? '' })));
  const core = rows.slice(0, rows.findIndex(r => r.l === 'Fork'));
  assert.deepEqual(core.map(r => r.l), ['Clear', 'Compact', 'Model', 'Effort', 'Code review', 'Context', 'Usage', 'MCP', 'Init']);
  assert.ok(core.every(r => !/bolt/.test(r.i)), 'each everyday command has its own icon');
  assert.ok(core.every(r => r.h.length <= 30), 'short hints');
  assert.equal(rows.find(r => r.l === 'Batch').h, 'Research and plan a large-scale change, then execute it in parallel across 5–30 isolated worktree agents that each open a PR', 'other built-ins keep the harness text, cut to its first clause');
  assert.equal(rows.find(r => r.l === 'Claude api').h, 'Reference for the Claude API / Anthropic SDK');
  // typing: one list, no headings
  await p.keyboard.type('co'); await settle(p);
  assert.equal(await menu.locator('.mi.head').count(), 0);
  assert.deepEqual((await menu.locator('.mi .ml').allInnerTexts()).slice(0, 4), ['Compact', 'Code review', 'Context', 'Color']);
});

await test('reader: "Worked for" is not part of the answer\'s selection (mouse, V k, v on its row)', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  const reply = p.locator('.pane.focus .keep.on .reply').first(), sum = reply.locator('.turn > summary');
  const para = reply.locator('p').filter({ hasNot: p.locator('xpath=ancestor::details[contains(@class,"turn")]') }).last();
  const sel = () => p.evaluate(() => getSelection().toString());
  // a drag from the answer up past the header stops at the answer
  const pb = await para.boundingBox(), sb = await sum.boundingBox();
  await p.mouse.move(pb.x + 60, pb.y + 8); await p.mouse.down();
  await p.mouse.move(sb.x + 4, sb.y + sb.height / 2, { steps: 8 }); await p.mouse.up(); await settle(p, 200);
  let s = await sel();
  assert.ok(s.length > 0 && !/Worked/.test(s), `drag: ${JSON.stringify(s.slice(0, 40))}`);
  // V then k: the selection stays in the answer
  await keys(p, 'Escape'); await keys(p, 'Escape');
  await para.dblclick({ position: { x: 30, y: 8 } }); await keys(p, 'Escape');
  await keys(p, 'Shift+V k k k'); s = await sel();
  assert.equal(await mode(p), 'V-LINE'); assert.ok(s.length > 0 && !/Worked/.test(s), `V k: ${JSON.stringify(s.slice(0, 40))}`);
  // the cursor on the header row: v starts at the answer below
  await keys(p, 'Escape');
  for (let i = 0; i < 12 && !(await sum.evaluate(e => e.classList.contains('rowcur'))); i++) await keys(p, 'k');
  assert.ok(await sum.evaluate(e => e.classList.contains('rowcur')), 'the cursor reaches the header row');
  await keys(p, 'v l'); s = await sel();
  assert.equal(await mode(p), 'VISUAL'); assert.ok(s.length > 0 && !/Worked/.test(s), `v on the header: ${JSON.stringify(s)}`);
  await keys(p, 'Escape');
});

await test('/ menu: shrinks to fit as you type, on the side it opened on', async p => {
  await p.setViewportSize({ width: 1100, height: 620 });
  await p.locator('.pane.focus .keep.on .comp .cm-content').first().click();
  await p.keyboard.type('/'); await settle(p, 250);
  const menu = p.locator('.menu.composer-menu');
  const full = await menu.boundingBox();
  await p.keyboard.type('model'); await settle(p);
  const one = await menu.boundingBox(), row = await menu.locator('.mi').first().boundingBox();
  assert.equal(await menu.locator('.mi').count(), 1);
  assert.ok(one.height < row.height + 24, `fits its one row (${Math.round(one.height)}px for a ${Math.round(row.height)}px row)`);
  assert.equal(Math.round(one.y), Math.round(full.y), 'same side, same edge');
});

await test('timeline ticks: on hover each tick is lighter the further it is from the pointer (light and dark)', async p => {
  for (const scheme of ['light', 'dark']) {
    await p.emulateMedia({ colorScheme: scheme }); await settle(p, 200);
    await openChat(p, 'Walk through the backlog');
    const ticks = p.locator('.pane.focus .keep.on .ticks button');
    const mid = Math.floor((await ticks.count()) / 2), at = ticks.nth(mid);
    await at.scrollIntoViewIfNeeded(); await at.hover(); await settle(p, 300);
    // distance of each tick's color from the hovered one, for the hovered tick and four on each side
    let far = 0;
    const d = await ticks.evaluateAll((bs, m) => {
      const rgb = b => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = getComputedStyle(b.parentElement.querySelectorAll('.tk-bars rect')[bs.indexOf(b)]).fill; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const h = rgb(bs[m]), dist = b => { const x = rgb(b); return Math.hypot(x[0] - h[0], x[1] - h[1], x[2] - h[2]); };
      return { d: [1, 2, 3, 4].map(k => [dist(bs[m - k]), dist(bs[m + k])]), far: dist(bs[m + 10] || bs[m - 10]) };
    }, mid).then(r => { far = r.far; return r.d; });
    for (let k = 1; k < d.length; k++) for (const s of [0, 1]) assert.ok(d[k][s] >= d[k - 1][s] - 0.5, `${scheme}: tick ${k + 1} away is no darker than tick ${k} (${JSON.stringify(d)})`);
    // not all near-black: the next tick is already past halfway to a resting tick's shade
    assert.ok(d[0][0] > far * 0.45 && d[0][1] > far * 0.45, `${scheme}: the next tick is clearly lighter (${JSON.stringify(d[0])} of ${far})`);
    await p.mouse.move(600, 400);
  }
});

await test('timeline ticks: a green dot follows the tick of a turn that changed files, and only those', async p => {
  await openChat(p, 'Walk through the backlog');
  await allTicks(p);
  const r = await p.evaluate(() => {
    const bs = [...document.querySelectorAll('.pane.focus .keep.on .ticks button')];
    const dots = bs.map(b => getComputedStyle(b, '::after').content !== 'none');
    const green = bs.filter(b => b.classList.contains('changed')).map(b => getComputedStyle(b, '::after').backgroundColor);
    return { n: bs.length, ed: bs.map((b, i) => b.classList.contains('changed') ? i : -1).filter(i => i >= 0), dots: dots.filter(Boolean).length, green: [...new Set(green)], label: bs.find(b => b.classList.contains('changed'))?.getAttribute('aria-label') };
  });
  assert.deepEqual(r.ed, [3, 10, 17, 24, 31, 38, 45, 52, 59, 66], 'every 7th item changed a file');
  assert.equal(r.dots, r.ed.length, 'a dot on those ticks only');
  assert.equal(r.green.length, 1); assert.match(r.label, /changed files/);
});

await test('reader: ctrl-d / ctrl-u scroll half a page and the cursor goes along, staying where it was on screen', async p => {
  await openChat(p, 'Walk through the backlog');
  const th = p.locator('.pane.focus .keep.on .thread');
  await th.evaluate(e => { e.scrollTop = 0; }); await settle(p, 200);
  await readAt(p, 'Item 3 needs one more test');
  assert.equal(await mode(p), 'NORMAL');
  const st = () => p.evaluate(() => { const t = document.querySelector('.pane.focus .keep.on .thread'), s = getSelection(), r = s.rangeCount ? s.getRangeAt(0).getBoundingClientRect() : null; const h = (CSS.highlights?.get('vcur'))?.values().next().value; const hr = h ? h.getBoundingClientRect() : r; return { top: t.scrollTop, half: Math.round(t.clientHeight / 2), y: Math.round(hr?.top ?? -1), text: (h?.startContainer || s.anchorNode)?.parentElement?.closest('.m-user, .m-asst')?.innerText.trim().slice(0, 30) }; });
  const s0 = await st();
  await keys(p, 'Control+d'); await settle(p, 200);
  const s1 = await st();
  assert.ok(Math.abs(s1.top - s0.top - s0.half) <= 2, `scrolled half a page (${s0.top} to ${s1.top}, half ${s0.half})`);
  assert.ok(Math.abs(s1.y - s0.y) < 40, `the cursor stays about where it was on screen (${s0.y} to ${s1.y})`);
  assert.notEqual(s1.text, s0.text, `the cursor moved on (${s0.text} to ${s1.text})`);
  assert.equal(await mode(p), 'NORMAL');
  await keys(p, 'Control+u'); await settle(p, 200);
  const s2 = await st();
  assert.ok(Math.abs(s2.top - s0.top) <= 2, `ctrl-u scrolls back (${s2.top})`);
});

/** Page the reader with ctrl-d to the bottom of the thread, then ctrl-u back to the top. Every press must scroll the
 *  thread (by half its height, less only at an end) and leave the cursor on screen; a press that scrolls nowhere,
 *  or that the reader scrolls back to where the cursor was, is the stall. */
async function pageThrough(p) {
  const st = () => p.evaluate(() => {
    const t = document.querySelector('.pane.focus .keep.on .thread'), b = t.getBoundingClientRect();
    const row = document.querySelector('.pane.focus .keep.on .rowcur'), h = CSS.highlights?.get('vcur')?.values().next().value;
    const r = row ? row.getBoundingClientRect() : h?.getBoundingClientRect();
    const n = row ?? h?.startContainer, el = n && (n.nodeType === 1 ? n : n.parentElement);
    const drawn = !!el && el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true }) && !el.closest('details:not([open]) > :not(summary)');
    const shows = !!r && (row && r.height > b.height ? r.bottom > b.top && r.top < b.bottom : r.top >= b.top - 1 && r.bottom <= b.bottom + 1);
    return { top: Math.round(t.scrollTop), max: t.scrollHeight - t.clientHeight, half: Math.round(t.clientHeight / 2), shows: shows && drawn };
  });
  // pictures decode and a message opened with Show more grows: page only once the thread's height holds still
  await p.waitForFunction(() => new Promise(ok => { const t = document.querySelector('.pane.focus .keep.on .thread'), h = t.scrollHeight; setTimeout(() => ok(t.scrollHeight === h), 400); }));
  let s = await st(), downs = 0, ups = 0;
  assert.ok(s.max > s.half * 3, `the thread is several pages long (${s.max})`);
  while (s.top < s.max - 1) {
    await keys(p, 'Control+d'); downs++;
    const n = await st();
    assert.ok(n.top > s.top, `ctrl-d ${downs} scrolled (${s.top} to ${n.top} of ${n.max})`);
    // a step that ends within 40px of the bottom sticks there (ChatView's stick), so the last one may go a little further
    const end = n.top >= n.max - 1;
    assert.ok(n.top - s.top <= n.half + (end ? 40 : 2) && (n.top - s.top >= n.half - 2 || end), `by half a page (${n.top - s.top}, half ${n.half}, at ${n.top} of ${n.max})`);
    assert.ok(n.shows, `the cursor is on screen after ctrl-d ${downs}`);
    assert.ok(downs < 200); s = n;
  }
  while (s.top > 0) {
    await keys(p, 'Control+u'); ups++;
    const n = await st();
    assert.ok(n.top < s.top, `ctrl-u ${ups} scrolled (${s.top} to ${n.top})`);
    assert.ok(n.shows, `the cursor is on screen after ctrl-u ${ups}`);
    assert.ok(ups < 200); s = n;
  }
  assert.equal(await mode(p), 'NORMAL');
}

await test('reader: ctrl-d from the first line (gg) pages down a long thread, past its edit rows, and ctrl-u back', async p => {
  await openChat(p, 'Walk through the backlog');
  await composer(p).press('Escape'); await keys(p, 'k g g'); await settle(p);
  assert.equal(await p.locator('.pane.focus .keep.on .thread').evaluate(e => e.scrollTop), 0);
  await pageThrough(p);
});

await test('reader: ctrl-d / ctrl-u never stall on tall blocks (open tool output, diffs, subagents) in a short window', async p => {
  await openChat(p, 'Fix session-restore race');
  await composer(p).press('Escape'); await keys(p, 'k z Shift+R g g'); await settle(p);
  await pageThrough(p);
}, { viewport: { width: 1280, height: 420 } });

await test('reader: ctrl-d / ctrl-u cross a picture taller than the window and a long message', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  for (const h of [900, 120, 600]) {
    await p.locator('.pane.focus .keep.on .comp input[type=file]').setInputFiles({ name: 'tall.png', mimeType: 'image/png', buffer: await pngOf(260, h) });
    await p.locator('.pane.focus .keep.on .atts .att img').waitFor();
    await composer(p).fill(LONG); await composer(p).press('Enter');
    await settle(p, 700); await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));   // the reply has ended
  }
  await p.locator('.pane.focus .keep.on .m-user .m-more').nth(1).click();   // one long message open, all of it
  await settle(p, 400);
  await p.locator('.pane.focus .keep.on .m-asst').last().click(); await settle(p);   // into the reader
  assert.ok(await p.locator('.pane.focus .keep.on [data-read].rd').count(), 'reading');
  await keys(p, 'g g'); await settle(p);
  await pageThrough(p);
}, { viewport: { width: 1280, height: 400 } });

// ---- links in a reply: a click puts the reader's cursor on the link and follows it; enter / g x do from the keys ----
async function linksReply(p) {
  await openChat(p, 'Add timestamps to chat rows');
  const odd = p.locator('.pane.focus .keep.on .m-asst a.clink', { hasText: 'an odd one' });
  const before = await odd.count();
  await composer(p).fill('Show me the links');
  await composer(p).press('Enter');
  await p.waitForFunction(n => [...document.querySelectorAll('.pane.focus .keep.on .m-asst a.clink')].filter(a => a.textContent.includes('an odd one')).length > n, before);
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  await p.evaluate(() => { window.__external = []; window.__opened = []; });
}
/** The link in the newest reply (a test may ask for the links reply twice). */
const link = (p, text) => p.locator('.pane.focus .keep.on .m-asst a.clink', { hasText: text }).last();
/** The text of the link the reader's cursor is on, or null. */
const cursorLink = p => p.evaluate(() => { const n = [...(CSS.highlights.get('vcur') || [])][0]?.startContainer; const el = n && (n.nodeType === 1 ? n : n.parentElement); return el?.closest('.clink')?.textContent ?? null; });
const toastText = p => p.locator('.toast').last().innerText();

await test('links in a reply: a click puts the cursor on the link and opens it (web in the browser, HTML in its app)', async p => {
  await linksReply(p);
  await link(p, 'the docs').click();
  await settle(p);
  assert.equal(await mode(p), 'NORMAL');
  assert.equal(await cursorLink(p), 'the docs', 'the cursor is where the click was');
  assert.deepEqual(await p.evaluate(() => window.__external), ['https://example.com/skein']);
  await link(p, 'Open the mockup HTML').click();
  await settle(p);
  assert.equal(await cursorLink(p), 'Open the mockup HTML');
  assert.deepEqual(await p.evaluate(() => window.__opened), ['~/projects/skein/mockups/index.html'], 'a page opens in the system browser');
  await link(p, 'an odd one').click();
  assert.match(await toastText(p), /Skein does not open ftp: links/);
  assert.ok(!(await p.locator('.pane.focus .keep.on .m-edit').count()), 'no edit box, no navigation');
});

await test('links in a reply: a bare URL is a link and opens in the browser, without the sentence\'s full stop', async p => {
  await linksReply(p);
  await link(p, 'localhost:3020').click();
  await settle(p);
  assert.equal(await cursorLink(p), 'http://localhost:3020/d/stuff?ho=da&ha=sa');
  assert.deepEqual(await p.evaluate(() => window.__external), ['http://localhost:3020/d/stuff?ho=da&ha=sa']);
});

await test('links in a reply: a file link opens in Skein at its line, from a relative or an absolute path', async p => {
  await linksReply(p);
  await link(p, 'the README').click();
  await p.waitForFunction(() => window.__skein.cm('.file-v .src')?.text.startsWith('# Skein') && window.__skein.cm('.file-v .src').line === 3);
  await linksReply(p);
  await link(p, 'the types').last().click();   // the second reply asked for links: the first one has them too
  await p.waitForFunction(() => /interface Session/.test(window.__skein.cm('.file-v .src')?.text || '') && window.__skein.cm('.file-v .src').line === 2);
});

await test('links in a reply: enter and g x follow the link under the cursor', async p => {
  await linksReply(p);
  await composer(p).press('Escape');
  await keys(p, 'k');
  // to the link's text with search, then enter
  await keys(p, '/'); await p.keyboard.type('the docs'); await keys(p, 'Enter');
  assert.equal(await cursorLink(p), 'the docs');
  await keys(p, 'Enter');
  assert.deepEqual(await p.evaluate(() => window.__external), ['https://example.com/skein']);
  assert.equal(await cursorLink(p), 'the docs', 'the cursor stays on it');
  await keys(p, 'g x');
  assert.equal(await p.evaluate(() => window.__external.length), 2, 'g x follows it too');
});

// ---- inline code that is a whole path to a file that is there links to it (a Windows path too); other code stays code ----
async function pathsReply(p) {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).fill('Show me the paths');
  await composer(p).press('Enter');
  await p.waitForFunction(() => [...document.querySelectorAll('.pane.focus .keep.on .m-asst code')].some(c => c.textContent === 'foo.bar'));
  await p.waitForFunction(() => !document.querySelector('.pane.focus .keep.on .live, .pane.focus .keep.on .shine'));
  await p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .m-asst code.flink').length === 3);
  await p.evaluate(() => { window.__opened = []; });
}
const codeIn = (p, text) => p.locator('.pane.focus .keep.on .m-asst code', { hasText: text }).last();

await test('paths in inline code: a path to a file that is there is a link; one to nothing, a folder or code is not', async p => {
  await pathsReply(p);
  const linked = await p.locator('.pane.focus .keep.on .m-asst code.flink').allInnerTexts();
  assert.deepEqual(linked, ['C:\\Users\\you\\Pictures\\fun.png', 'sessions/types.ts:2', '/etc/hosts']);
  for (const t of ['sessions/missing.ts', 'sessions', 'foo.bar']) assert.equal(await codeIn(p, t).getAttribute('class'), null, `${t} stays code`);
});

await test('paths in inline code: a click opens it (a picture in its app, a file in Skein at its line)', async p => {
  await pathsReply(p);
  await codeIn(p, 'fun.png').click();
  await settle(p);
  assert.deepEqual(await p.evaluate(() => window.__opened), ['C:/Users/you/Pictures/fun.png']);
  await codeIn(p, 'sessions/types.ts:2').click();
  await p.waitForFunction(() => /interface Session/.test(window.__skein.cm('.file-v .src')?.text || '') && window.__skein.cm('.file-v .src').line === 2);
});

await test('paths in inline code: enter on one in the reader opens it', async p => {
  await pathsReply(p);
  await composer(p).press('Escape');
  await keys(p, 'k');
  await keys(p, '/'); await p.keyboard.type('Pictures'); await keys(p, 'Enter');
  await keys(p, 'Enter');
  assert.deepEqual(await p.evaluate(() => window.__opened), ['C:/Users/you/Pictures/fun.png']);
});

// ---- a web link's right-click menu: New tab (a Skein browser) or Default browser ----
const linkMenu = p => p.locator('.layer .menu.link-menu');
const browserSrc = p => p.locator('.pane.focus .browser-v iframe').getAttribute('src');

/** example.com stands in for the web: the Browser tab gets a page instead of a 404 from the network. */
const fakeWeb = p => p.route('https://example.com/**', r => r.fulfill({ contentType: 'text/html', body: '<title>Example</title>' }));

await test('links in a reply: a right-click on a web link offers New tab and Default browser', async p => {
  await fakeWeb(p);
  await linksReply(p);
  await link(p, 'the docs').click({ button: 'right' });
  await linkMenu(p).waitFor();
  assert.deepEqual(await linkMenu(p).locator('.mi').allInnerTexts(), ['New tab', 'Default browser']);
  await linkMenu(p).getByText('Default browser').click();
  assert.deepEqual(await p.evaluate(() => window.__external), ['https://example.com/skein']);
  assert.equal(await linkMenu(p).count(), 0, 'a pick closes it');
  await link(p, 'the docs').click({ button: 'right' });
  await linkMenu(p).getByText('New tab').click();
  await p.locator('.pane.focus .browser-v').waitFor();
  assert.equal(await browserSrc(p), 'https://example.com/skein');
  assert.equal(await p.evaluate(() => window.__external.length), 1, 'not in the default browser too');
});

await test('links in a reply: a file link keeps the normal right-click (no link menu)', async p => {
  await linksReply(p);
  await link(p, 'the README').click({ button: 'right' });
  await settle(p);
  assert.equal(await linkMenu(p).count(), 0);
});

await test('links in a reply: shift-f10 on a web link opens its menu; O opens it in a new tab', async p => {
  await fakeWeb(p);
  await linksReply(p);
  await composer(p).press('Escape');
  await keys(p, 'k');
  await keys(p, '/'); await p.keyboard.type('the docs'); await keys(p, 'Enter');
  assert.equal(await cursorLink(p), 'the docs');
  await keys(p, 'Shift+F10');
  await linkMenu(p).waitFor();
  await keys(p, 'j Enter');   // Default browser
  assert.deepEqual(await p.evaluate(() => window.__external), ['https://example.com/skein']);
  await keys(p, 'O');
  await p.locator('.pane.focus .browser-v').waitFor();
  assert.equal(await browserSrc(p), 'https://example.com/skein');
});

// ---- harness commands that only work in the harness's terminal UI: Skein acts on them instead ----
const threadOf = (p, title) => p.evaluate(t => window.__skein.S.threads.find(x => x.title === t), title);

await test('/approvals (Codex) and /permissions (Claude) open the permissions menu; nothing is sent', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('/approvals');
  await composer(p).press('Enter');
  await p.locator('.layer .menu.perms').waitFor();
  await p.keyboard.press('Escape');
  assert.equal((await composer(p).inputValue()).trim(), '');
  await openChat(p, 'Fix session-restore race');
  await composer(p).fill('/permissions');
  await settle(p); await p.keyboard.press('Escape');   // the menu closed: enter runs what is typed
  await keys(p, 'i'); await composer(p).press('Enter');
  await p.locator('.layer .menu.perms').waitFor();
  await p.keyboard.press('Escape');
});

await test('/effort high, /model <name> and /plan (Claude) set the thread at once; /effort alone opens the picker', async p => {
  await openChat(p, 'Fix session-restore race');
  const send = async text => { await composer(p).fill(text); await settle(p); if (await p.locator('.composer-menu').count()) { await p.keyboard.press('Escape'); await keys(p, 'i'); } await composer(p).press('Enter'); await settle(p); };
  await send('/effort high');
  await p.waitForFunction(() => window.__skein.S.threads.find(x => x.title === 'Fix session-restore race')?.effort === 'high');
  await send('/model sonnet');
  await p.waitForFunction(() => /sonnet/i.test(window.__skein.S.threads.find(x => x.title === 'Fix session-restore race')?.model ?? ''));
  await send('/plan sketch the fix first');
  await p.waitForFunction(() => window.__skein.S.threads.find(x => x.title === 'Fix session-restore race')?.perm === 'plan');
  assert.equal(await composer(p).inputValue(), 'sketch the fix first', 'the request stays, to send in Plan mode');
  await composer(p).fill('/effort'); await settle(p);
  await composer(p).press('Enter');   // picks the menu's row
  await p.locator('.menu.model .eff').waitFor();
  await p.keyboard.press('Escape');
});

await test('/mention (Codex) starts an @ file mention where it was', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('see /menti');
  await composer(p).press('Enter');
  await p.locator('.composer-menu .mi', { hasText: 'README.md' }).waitFor();
  assert.equal(await composer(p).inputValue(), 'see @');
});

await test('/diff (Codex) opens Changes beside the thread', async p => {
  await openChat(p, 'Add timestamps to chat rows');
  await composer(p).pressSequentially('/diff');
  await composer(p).press('Enter');
  await p.waitForFunction(() => [...document.querySelectorAll('.tb .tab')].some(t => /Changes/.test(t.textContent)));
});

await test('/new (Codex) and /clear (Claude) start a fresh thread with the same harness, folder and settings in this tab', async p => {
  for (const [title, cmd] of [['Add timestamps to chat rows', '/new'], ['Fix session-restore race', '/clear']]) {
    await openChat(p, title);
    const from = await threadOf(p, title);
    const before = await p.evaluate(() => window.__skein.S.threads.length);
    await composer(p).pressSequentially(cmd);
    await composer(p).press('Enter');
    await p.waitForFunction(n => window.__skein.S.threads.length === n + 1, before);
    const made = await p.evaluate(() => window.__skein.S.threads[0]);
    assert.equal(made.harness, from.harness); assert.equal(made.dir, from.dir); assert.equal(made.machine, from.machine);
    assert.equal(made.perm, from.perm);
    await p.waitForFunction(() => document.querySelector('.pane.focus .keep.on .chat') && !document.querySelector('.pane.focus .keep.on .m-user'));
  }
});

// ---- shell commands: the summary on the row; open, the whole command over its output, and how it ended ----
const cxRow = (p, text) => p.locator('.pane.focus .keep.on details.cx', { has: p.locator(':scope > summary', { hasText: text }) }).first();
const openTurns = p => p.evaluate(() => document.querySelectorAll('.pane.focus .keep.on details.turn, .pane.focus .keep.on details.run').forEach(d => { d.open = true; }));

await test('command: the row reads as its summary; open, the box has the command, the output and a grey tick with its time', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(p, 'Fix session-restore race'); await openTurns(p);
  const row = cxRow(p, 'Run the sessions tests');
  await row.waitFor({ state: 'attached' });
  assert.equal((await row.locator(':scope > summary').innerText()).trim(), 'Run the sessions tests', 'no "Ran", no command on the row');
  assert.equal(await row.evaluate(d => d.open), false, 'shut until opened');
  await row.locator(':scope > summary').click(); await row.locator('.cx-cmd code').waitFor(); await settle(p, 250);
  assert.equal(await row.locator('.cx-cmd code').innerText(), '$ pnpm test sessions');
  assert.match(await row.locator('.cx-out').innerText(), /21 passed/);
  assert.equal((await row.locator('.cx-end').innerText()).trim(), '4.2s');
  assert.equal(await row.locator('.cx-end svg').count(), 1, 'and a tick');
  // each part's copy shows on hover, and copies only that part
  const cmdCopy = row.getByRole('button', { name: 'Copy command' }), outCopy = row.getByRole('button', { name: 'Copy output' });
  await p.mouse.move(0, 0);
  assert.equal(await cmdCopy.evaluate(b => getComputedStyle(b).opacity), '0');
  await row.locator('.cx-cmd').hover(); await settle(p, 250);
  assert.equal(await cmdCopy.evaluate(b => getComputedStyle(b).opacity), '1');
  assert.equal(await outCopy.evaluate(b => getComputedStyle(b).opacity), '0', 'not the output\'s');
  await cmdCopy.click();
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'pnpm test sessions');
  await row.locator('.cx-ob').hover(); await settle(p, 250);
  await outCopy.click();
  assert.match(await p.evaluate(() => navigator.clipboard.readText()), /^ PASS {2}sessions\/store/);
});

await test('command: on the reader cursor its copy buttons show; y copies the command, Y the output', async p => {
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openChat(p, 'Fix session-restore race'); await openTurns(p);
  const row = cxRow(p, 'Run the sessions tests');
  await settle(p, 300);   // the turns just opened: let them finish growing before clicking a row inside
  await row.locator(':scope > summary').click(); await settle(p, 300);
  await composer(p).click(); await composer(p).press('Escape'); await keys(p, 'k');
  for (let i = 0; i < 40 && !(await row.locator(':scope > summary.rowcur').count()); i++) await keys(p, 'k');
  assert.equal(await row.locator(':scope > summary.rowcur').count(), 1, 'the cursor is on the row');
  await p.mouse.move(0, 0); await settle(p, 250);
  assert.equal(await row.getByRole('button', { name: 'Copy command' }).evaluate(b => getComputedStyle(b).opacity), '1');
  assert.equal(await row.getByRole('button', { name: 'Copy output' }).evaluate(b => getComputedStyle(b).opacity), '1');
  await keys(p, 'y');
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'pnpm test sessions');
  await keys(p, 'Shift+Y');
  assert.match(await p.evaluate(() => navigator.clipboard.readText()), /21 passed/);
  assert.equal(await row.evaluate(d => d.open), true, 'copying leaves it open');
});

await test('command: colours each program, variable and string; a heredoc\'s body stays plain', async p => {
  await openChat(p, 'Profile slow orders query'); await openTurns(p);
  const psql = p.locator('.pane.focus .keep.on details.cx').first();
  await psql.locator(':scope > summary').click(); await settle(p, 350);
  const all = sel => psql.locator('.cx-cmd code ' + sel).allInnerTexts();
  assert.deepEqual(await all('.sh-cmd'), ['cd', 'psql']);
  assert.deepEqual(await all('.sh-env'), ['PGOPTIONS']);
  assert.deepEqual(await all('.sh-var'), ['$DATABASE_URL']);
  assert.deepEqual(await all('.sh-fl'), ['-X', '-v', '-f']);
  await openChat(p, 'Migrate ETL config to TOML'); await openTurns(p);
  const py = p.locator('.pane.focus .keep.on details.cx').last();
  await py.locator(':scope > summary').click(); await settle(p, 350);
  assert.deepEqual(await py.locator('.cx-cmd code .sh-cmd').allInnerTexts(), ['python'], 'the python under it is not shell');
  assert.equal(await py.locator('.cx-cmd code .sh-op').filter({ hasText: ';' }).count(), 0);
});

await test('command: with no summary (Codex) the row is Ran and the command; a failure shows its exit code', async p => {
  await openChat(p, 'Bump lockfile to fix CI'); await openTurns(p);
  const row = p.locator('.pane.focus .keep.on details.cx').first();
  await row.waitFor();
  assert.match((await row.locator(':scope > summary').innerText()).replace(/\s+/g, ' '), /^Ran pnpm install --lockfile-only Exit 1$/);
  await row.locator(':scope > summary').click(); await row.locator('.cx-end').waitFor(); await settle(p, 250);
  assert.equal(await row.locator(':scope > summary .cx-shut').isVisible(), false, 'open, the box says how it ended instead');
  assert.equal((await row.locator('.cx-end').innerText()).trim(), 'Exit 1 · 3.4s');
  assert.equal(await row.locator('.cx-end svg').count(), 0, 'no tick');
  assert.notEqual(await row.locator('.cx-end').evaluate(el => getComputedStyle(el).color), await p.locator('.pane.focus .keep.on .thread').evaluate(el => getComputedStyle(el).color), 'in red');
});

await test('edit: a failed one says Failed, opens to why over the change it tried, and counts as no edit', async p => {
  await openChat(p, 'Bump lockfile to fix CI'); await openTurns(p);
  const row = p.locator('.pane.focus .keep.on details.cx', { hasText: '.npmrc' });
  await row.waitFor();
  assert.equal((await row.locator(':scope > summary').innerText()).replace(/\s+/g, ' ').trim(), 'Edited .npmrc Failed');
  await row.locator(':scope > summary').click(); await row.locator('.cx-out').waitFor(); await settle(p, 250);
  assert.match(await row.locator('.cx-out').innerText(), /^String to replace not found in file\./);
  assert.equal((await row.locator('.cx-end').innerText()).trim(), 'Failed');
  assert.equal(await row.locator('.diff .dl').count(), 2, 'the change it tried');
  assert.equal(await p.locator('.pane.focus .keep.on .edited').count(), 0, 'no Edited files card');
  assert.equal(await p.locator('.pane.focus .keep.on .reply[data-edits]').count(), 0, 'nor a mark on the timeline');
});

await test('command: a long command shows its first lines with Show more over the fade; l / h on the row show and hide the rest', async p => {
  // (Show more sits on the fade, so the shut box is no taller than six lines and the button)
  await openMirror(p); await openTurns(p);
  const row = cxRow(p, 'Check every INI key');
  await row.locator(':scope > summary').click();
  const code = row.locator('.cx-cmd code'), more = row.locator('.cx-more');
  await more.waitFor();
  const h = () => code.evaluate(el => el.clientHeight);
  const shut = await h();
  assert.ok(await code.evaluate(el => el.scrollHeight > el.clientHeight + 10), 'cut short');
  await more.click();
  assert.equal(await more.getAttribute('aria-expanded'), 'true');
  assert.ok(await h() > shut + 20, 'the whole command');
  await more.click();
  assert.equal(await h(), shut);
  // the keyboard: on the row, l shows all, h hides it again, h once more shuts the row
  await p.locator('.pane.focus .keep.on .mirror').waitFor();
  await keys(p, 'Escape');
  await p.locator('.pane.focus .keep.on .thread').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await keys(p, 'G');
  for (let i = 0; i < 40 && !(await row.locator(':scope > summary.rowcur').count()); i++) await keys(p, 'k');
  assert.equal(await row.locator(':scope > summary.rowcur').count(), 1, 'the cursor is on the row');
  await keys(p, 'l'); assert.equal(await more.getAttribute('aria-expanded'), 'true', 'l shows all');
  await keys(p, 'h'); assert.equal(await more.getAttribute('aria-expanded'), 'false', 'h hides the rest');
  await keys(p, 'h'); assert.equal(await row.evaluate(d => d.open), false, 'then shuts the row');
});

await test('command: Show more and Show less sit the same distance above the box edge, with or without output', async p => {
  // (how it ended shares the Show more line, so a command with no output gets no extra room under it)
  await openMirror(p); await openTurns(p);
  const row = cxRow(p, 'Check every INI key');
  await row.locator(':scope > summary').click();
  const more = row.locator('.cx-more'); await more.waitFor(); await settle(p, 200);
  const gap = () => row.evaluate(d => {
    const r = s => d.querySelector(s).getBoundingClientRect(), t = r('.cx-more span'), end = r('.cx-end');
    return { under: Math.round(r('.cx-cmd').bottom - r('.cx-more').bottom), level: Math.abs(Math.round((t.top + t.bottom) / 2 - (end.top + end.bottom) / 2)) };
  });
  const shut = await gap(); await more.click(); await settle(p, 150);
  assert.equal((await gap()).under, shut.under, 'with output');
  await row.evaluate(d => d.querySelector('.cx-ob').remove());   // as a command that printed nothing
  await settle(p, 100);
  assert.deepEqual(await gap(), { under: shut.under, level: 0 }, 'Show less: no extra gap, level with the time');
  await more.click(); await settle(p, 150);
  assert.deepEqual(await gap(), { under: shut.under, level: 0 }, 'Show more');
});

await test('command: a running one stays shut, opens like any row, and its box shows its output so far, the time it has run and a spinner where the tick lands', async p => {
  await openChat(p, 'Refactor queue worker'); await openTurns(p);
  const row = p.locator('.pane.focus .keep.on details.cx').last();
  await row.waitFor({ state: 'attached' });
  assert.equal(await row.locator(':scope > summary .spin').count(), 1, 'running');
  assert.equal(await row.evaluate(d => d.open), false, 'not opened for you');
  await row.locator(':scope > summary').click(); await row.locator('.cx-out').waitFor(); await settle(p, 250);
  assert.match(await row.locator('.cx-out').innerText(), /test_worker\.py/);
  const t0 = (await row.locator('.cx-end').innerText()).trim();
  assert.match(t0, /^\d+s$/, 'its time, no tick');
  assert.equal(await row.locator('.cx-end .spin').count(), 1, 'a spinner where the tick will land, so the time won\'t move');
  await p.waitForFunction(was => [...document.querySelectorAll('.pane.focus .keep.on details.cx')].pop().querySelector('.cx-end').textContent.trim() !== was, t0, { timeout: 3000 });
});

await test('composer Markdown: inline marks draw rendered, their syntax shows where the cursor is, the text stays raw', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).click();
  const raw = 'run `npm ci` then **build** and *check* [docs](https://x.dev/a)';
  await p.keyboard.type(raw);
  const c = composer(p), txt = sel => c.locator(sel).first().innerText();
  await keys(p, 'Escape 0');
  assert.equal(await c.inputValue(), raw, 'the text is the Markdown as typed');
  assert.equal(await txt('.md-code'), 'npm ci', 'inline code is a pill, its backticks hidden');
  assert.equal(await txt('.md-strong'), 'build');
  assert.equal(await txt('.md-em'), 'check');
  assert.equal(await txt('.md-link'), 'docs');
  assert.ok(!(await c.innerText()).includes('](https'), 'a link\'s address is hidden');
  // the cursor on a span shows its marks, so Vim acts on the real text
  await keys(p, 'f p');
  assert.equal(await c.locator('.md-code').first().innerText(), '`npm ci`', 'its backticks show under the cursor');
  assert.equal(await txt('.md-strong'), 'build', 'other spans stay rendered');
  await keys(p, 'd i `');
  assert.equal(await c.inputValue(), raw.replace('npm ci', ''), 'di` takes the code\'s text');
  await keys(p, 'u');
  // blurred, everything draws rendered
  await p.locator('.pane.focus .keep.on .chat .col[data-read]').click();
  await settle(p);
  assert.equal(await c.locator('.md-dim').count(), 0, 'no marks show without the focus');
  // a quote line: the bar, its > shown only on the cursor's line
  await composer(p).click();
  await p.keyboard.press(`${mod}+a`); await p.keyboard.press('Backspace');
  await p.keyboard.type('> quoted');
  await p.keyboard.press('Shift+Enter'); await p.keyboard.press('Shift+Enter');
  await p.keyboard.type('plain');
  assert.equal(await c.locator('.md-quote').count(), 1, 'a blank line ends the quote, as in Markdown');
  assert.equal(await c.locator('.md-quote').innerText(), 'quoted', 'the > hides off its line');
  await keys(p, 'Escape g g');
  assert.equal(await c.locator('.md-quote').innerText(), '> quoted', 'and shows on it');
  assert.equal(await c.inputValue(), '> quoted\n\nplain');
});

await test('composer Markdown: a nested bullet\'s shape tells its level (dot, ring, square, then again); numbers stay numbers', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  const c = composer(p);
  await c.fill('- one\n  - two\n    - three\n      - four\n        1. five\n- back');
  await p.locator('.pane.focus .keep.on .chat .col[data-read]').click(); await settle(p);
  assert.deepEqual(await c.locator('.md-bullet').evaluateAll(els => els.map(e => e.className)),
    ['md-bullet md-b0', 'md-bullet md-b1', 'md-bullet md-b2', 'md-bullet md-b0', 'md-bullet md-b0']);
  assert.deepEqual(await c.locator('.md-num').allInnerTexts(), ['1.']);
  const look = await c.locator('.md-bullet').evaluateAll(els => els.slice(0, 3).map(e => { const s = getComputedStyle(e); return [s.borderRadius, s.backgroundColor === 'rgba(0, 0, 0, 0)']; }));
  assert.deepEqual(look.map(x => x[1]), [false, true, false], 'the ring is hollow, the dot and square filled');
  assert.equal(look[2][0], '1px', 'the third level is a square');
});

await test('composer Markdown: lists draw as bullets, numbers and task boxes, shift-enter and o continue them, headings draw large', async p => {
  await openChat(p, 'Tidy PowerShell profile');
  await composer(p).click();
  const c = composer(p);
  // shift-enter on an item starts the next one (the next number); on an empty item it ends the list
  await p.keyboard.type('1. first'); await p.keyboard.press('Shift+Enter');
  await p.keyboard.type('second'); await p.keyboard.press('Shift+Enter');
  assert.equal(await c.inputValue(), '1. first\n2. second\n3. ', 'shift-enter numbers the next item');
  await p.keyboard.press('Shift+Enter');
  assert.equal(await c.inputValue(), '1. first\n2. second\n', 'shift-enter on an empty item ends the list');
  await p.keyboard.type('- a bullet'); await p.keyboard.press('Shift+Enter');
  await p.keyboard.type('[ ] a task'); await p.keyboard.press('Shift+Enter');
  assert.equal(await c.inputValue(), '1. first\n2. second\n- a bullet\n- [ ] a task\n- [ ] ', 'a task item continues as a task');
  await p.keyboard.press('Shift+Enter');
  await p.keyboard.type('# Heading');
  // the markers draw rendered off the cursor
  assert.deepEqual(await c.locator('.md-num').allInnerTexts(), ['1.', '2.']);
  assert.equal(await c.locator('.md-bullet').count(), 1);
  assert.equal(await c.locator('.md-check').count(), 1);
  assert.ok(!(await c.innerText()).includes('- a bullet'), 'the bullet\'s - is hidden');
  assert.equal(await c.locator('.md-h1').innerText(), 'Heading', 'a heading draws large, its # hidden while you type its text');
  await keys(p, 'Escape 0');
  assert.equal(await c.locator('.md-h1').innerText(), '# Heading', 'and shown with the cursor on it');
  // o on an item opens the next one; the cursor on a marker shows it as typed
  await keys(p, 'g g');
  assert.equal(await c.locator('.cm-line').first().textContent(), '1. first');
  assert.equal(await c.locator('.md-num').count(), 1, 'the cursor\'s item shows its marker as typed');
  await keys(p, 'o'); await p.keyboard.type('between');
  assert.equal(await c.inputValue(), '1. first\n2. between\n2. second\n- a bullet\n- [ ] a task\n# Heading', 'o opens the next item');
  assert.equal(await mode(p), 'INSERT');
  // a click on a task box ticks it
  await c.locator('.md-check').click();
  assert.match(await c.inputValue(), /- \[x\] a task/);
  // wrapped item lines hang under the text, not the marker
  await keys(p, 'Escape G'); await keys(p, 'o');
  await p.keyboard.type('- ' + 'word '.repeat(60));
  await p.locator('.pane.focus .keep.on .chat .col[data-read]').click(); await settle(p);
  const edge = await c.locator('.md-cli').last().evaluate(el => {
    const r = document.createRange(); r.setStartAfter(el.querySelector('.md-lh')); r.setEnd(el, el.childNodes.length);
    const rs = [...r.getClientRects()].filter(x => x.width > 0), top = rs[0].top;
    return { first: rs[0].left, wrapped: Math.min(...rs.filter(x => x.top > top + 4).map(x => x.left)) };
  });
  assert.ok(Number.isFinite(edge.wrapped), 'the item wraps');
  assert.ok(Math.abs(edge.wrapped - edge.first) < 2, `a wrapped line starts under the text (${edge.first} vs ${edge.wrapped})`);
  assert.equal(await c.locator('.md-dim').count(), 0, 'no marker shows without the focus');
  assert.equal(await c.locator('.md-h1').innerText(), 'Heading');
});

// ---- Josh 2026-12-15: h out of an inline code span (VISUAL in it), then l could not get back in ----
await test('reader: h out of inline code and l back in, in NORMAL and VISUAL', async p => {
  await openChat(p, 'Fix session-restore race');
  await openAll(p);
  const code = p.locator('.pane.focus .keep.on .m-asst p code', { hasText: 'lastActive' }).first();
  await code.scrollIntoViewIfNeeded();
  const b = await code.boundingBox();
  await p.mouse.click(b.x + 3, b.y + b.height / 2); await settle(p);
  const ch = () => p.evaluate(() => { const h = [...(CSS.highlights.get('vcur') || [])][0]; return h ? { ch: h.toString(), code: !!h.startContainer.parentElement.closest('code') } : null; });
  assert.deepEqual(await ch(), { ch: 'l', code: true }, 'on the code\'s first character');
  for (const v of [false, true]) {
    if (v) await keys(p, 'v');
    await keys(p, 'h'); assert.deepEqual(await ch(), { ch: ' ', code: false }, `${v ? 'VISUAL' : 'NORMAL'}: h leaves the code`);
    await keys(p, 'h'); assert.deepEqual(await ch(), { ch: 's', code: false }, `${v ? 'VISUAL' : 'NORMAL'}: h again`);
    await keys(p, 'l'); await keys(p, 'l'); assert.deepEqual(await ch(), { ch: 'l', code: true }, `${v ? 'VISUAL' : 'NORMAL'}: l goes back into the code`);
    await keys(p, 'l'); assert.deepEqual(await ch(), { ch: 'a', code: true }, `${v ? 'VISUAL' : 'NORMAL'}: and on through it`);
    await keys(p, 'h'); assert.deepEqual(await ch(), { ch: 'l', code: true }, `${v ? 'VISUAL' : 'NORMAL'}: h back onto its first character`);
  }
  assert.equal(await p.evaluate(() => getSelection().toString()), 'l', 'VISUAL holds the code\'s first character');
});
