// pnpm exec vite build --config vite.web.config.mts
// pnpm exec vite preview --config vite.web.config.mts
// node tests/ui/perf.mjs http://localhost:4173/
// Pass the preview URL as the first argument. Set CAPTURE to a directory for a separate visual run.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch();
try {
  const capture = process.env.CAPTURE;
  const url = new URL(process.argv[2] || 'http://localhost:4173/');
  // CDP durations below are aggregate main-thread CPU time, not end-to-end latency.
  // Compare matching browser versions and viewport sizes, with video off.
  console.log('Chromium', browser.version(), url.href, capture ? '(recording)' : '');
  const viewport = { width: 1440, height: 900 };
  const p = await browser.newPage({ viewport, ...(capture && { recordVideo: { dir: capture, size: viewport } }) });
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.setDefaultTimeout(10000);
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  const measure = async (name, fn) => {
    await longTasks.evaluate(read => read());
    const a = await metrics();
    await fn();
    const b = await metrics();
    const stalls = await longTasks.evaluate(read => read());
    const delta = (key, scale = 1) => +((b[key] - a[key]) * scale).toFixed(1);
    console.log(name, { taskMs: delta('TaskDuration', 1000), scriptMs: delta('ScriptDuration', 1000),
      layoutMs: delta('LayoutDuration', 1000), layouts: delta('LayoutCount'), styles: delta('RecalcStyleCount'), ...stalls });
  };
  const heap = async name => {
    await cdp.send('HeapProfiler.collectGarbage');
    const { JSHeapUsedSize, Nodes, JSEventListeners } = await metrics();
    console.log(name, { jsMiB: +(JSHeapUsedSize / 2 ** 20).toFixed(1), Nodes, JSEventListeners });
  };
  const frames = () => p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const tabs = p.locator('.pane [role=tab]');
  await p.goto(url.href);
  await p.locator('.newp .cm-content').first().waitFor();
  await frames();
  console.log('launcher ready (ms)', Math.round(await p.evaluate(() => performance.now())));
  await heap('launcher');
  // The browser reports long tasks in wall time (50 ms or more). Zero means no task met that threshold.
  const longTasks = await p.evaluateHandle(() => {
    const entries = [];
    const observer = new PerformanceObserver(list => entries.push(...list.getEntries()));
    observer.observe({ type: 'longtask' });
    return () => {
      const tasks = entries.splice(0).concat(observer.takeRecords());
      return { longTasks: tasks.length, longestLongTaskMs: Math.max(0, ...tasks.map(t => t.duration)) };
    };
  });
  await p.locator('#side').getByText('Walk through the backlog', { exact: true }).first().click();
  const chat = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if (await chat.getAttribute('aria-pressed') !== 'true') await chat.click();
  await p.waitForFunction(() => document.querySelectorAll('.keep.on .ticks button').length === 70);
  await p.waitForTimeout(400);
  await measure('8 new thread tabs', async () => {
    for (let i = 0; i < 8; i++) {
      await p.locator('.pane [aria-label="New tab"]').click();
      await frames();
    }
  });
  assert.equal(await tabs.count(), 9);
  await measure('10 tab switches', async () => {
    for (let i = 0; i < 10; i++) {
      await tabs.nth(i % 2).click({ position: { x: 22, y: 12 } });
      await frames();
    }
  });
  await tabs.first().click();
  const composer = p.locator('.keep.on .compw .cm-content');
  await composer.click();
  const draft = 'Please summarize the outstanding bugs, then prioritize the next five changes.';
  await measure('typing', async () => { await p.keyboard.type(draft); await frames(); });
  assert.equal(await composer.innerText(), draft);
  await p.waitForTimeout(400);
  await heap('before drag');
  const pane = p.locator('.pane');
  const r = await pane.boundingBox(), bar = await p.locator('.pane .tabs').boundingBox();
  const start = async tab => {
    const b = await tab.boundingBox();
    await p.mouse.move(b.x + 24, b.y + 12);
    await p.mouse.down();
  };
  const move = (x, y) => p.mouse.move(x, y, { steps: capture ? 15 : 1 });
  await start(tabs.first());
  await measure('20 full bar traversals', async () => {
    for (let i = 0; i < 20; i++) {
      await move(bar.x + (i % 2 ? 5 : bar.width - 5), bar.y + 12);
      await frames();
    }
  });
  // Return to the centre (a no-op even on older versions where Escape could be swallowed).
  await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await p.mouse.up();
  await p.waitForTimeout(250);
  await measure('10 split previews without dropping', async () => {
    for (let i = 0; i < 10; i++) {
      await start(tabs.nth(1));
      await move(r.x + 40, r.y + r.height / 2);
      await frames();
      await move(r.x + r.width - 40, r.y + r.height / 2);
      await frames();
      assert.equal(await p.locator('body > .drop .tb').count(), 1);
      await move(r.x + r.width / 2, r.y + r.height / 2);
      await p.mouse.up();
      await frames();
    }
  });
  await measure('10 splits and rejoins', async () => {
    for (let i = 0; i < 10; i++) {
      await start(tabs.nth(1));
      for (const [x, y] of [[.1,.5], [.5,.9], [.9,.5]]) {
        await move(r.x + x * r.width, r.y + y * r.height);
        await frames();
        assert.equal(await p.locator('body > .drop').count(), 1);
      }
      if (capture && !i) {
        await p.waitForTimeout(200);
        await p.screenshot({ path: capture + '/preview.png' });
      }
      await p.mouse.up();
      await pane.nth(1).waitFor();
      if (capture && !i) await p.screenshot({ path: capture + '/split.png' });
      await start(pane.nth(1).locator('[role=tab]'));
      await move(bar.x + 120, bar.y + 12);
      await p.mouse.up();
      await pane.nth(1).waitFor({ state: 'detached' });
      assert.equal(await tabs.count(), 9);
      await tabs.first().click();
      await frames();
    }
  });
  await p.waitForTimeout(500);
  assert.equal(await composer.innerText(), draft);
  assert.equal(await p.locator('.tab.lift, .tab.ghost, body > .drop').count(), 0);
  assert.deepEqual(errors, []);
  await heap('after drag');
  // Moving the chat itself used to unmount its editor and rebuild every message on each drop.
  // Wait for all the rows after both moves so older builds pay for that work in the same phase.
  const ready = () => p.waitForFunction(() => document.querySelectorAll('.pane.focus .keep.on .ticks button').length === 70);
  const active = p.locator('.pane.focus .tab.on');
  await measure('10 long chat splits and rejoins', async () => {
    for (let i = 0; i < 10; i++) {
      await start(active);
      await move(r.x + r.width - 40, r.y + r.height / 2);
      await frames();
      await p.mouse.up();
      await pane.nth(1).waitFor();
      await ready();
      await frames();
      await start(active);
      await move(bar.x + 5, bar.y + 12);
      await p.mouse.up();
      await pane.nth(1).waitFor({ state: 'detached' });
      await ready();
      await frames();
    }
  });
  assert.equal(await tabs.count(), 9);
  assert.equal(await composer.innerText(), draft);
  assert.deepEqual(errors, []);
  await p.close();

  // End each pass with the same empty launcher. A closed chat should release all its rows and reader listeners.
  const reader = await browser.newPage({ viewport });
  reader.on('pageerror', e => errors.push(e.message));
  const session = await reader.context().newCDPSession(reader);
  url.searchParams.set('turns', '100');
  await reader.goto(url.href);
  for (let i = 1; i <= 5; i++) {
    await reader.locator('#side').getByText('Walk through the backlog', { exact: true }).first().click();
    const seg = reader.locator('.pane .tb .seg button[aria-label^="Chat"]');
    if (await seg.getAttribute('aria-pressed') !== 'true') await seg.click();
    await reader.waitForFunction(() => document.querySelectorAll('.keep.on .m-user').length === 100);
    await reader.locator('.keep.on .m-asst').last().locator('p').first().click({ clickCount: 2, position: { x: 30, y: 10 } });
    await reader.locator('.seltb').waitFor();
    if (i === 1) {
      if (capture) await reader.screenshot({ path: capture + '/selection.png' });
      // Measure the synchronous part of word motions separately from browser input and frame scheduling.
      const elapsed = await reader.evaluate(() => {
        const owner = window.__skein.owner(), start = performance.now();
        for (let j = 0; j < 10; j++) { owner.key('w'); owner.key('b'); }
        return { ms: +(performance.now() - start).toFixed(1), mode: owner.mode() };
      });
      assert.equal(elapsed.mode, 'VISUAL');
      console.log('10 VISUAL w/b pairs', elapsed);
    }
    await reader.locator('.pane .tab.on').click({ button: 'middle' });
    await reader.locator('.newp .cm-content').first().waitFor();
    await reader.waitForTimeout(200);
    await session.send('HeapProfiler.collectGarbage');
    const { usedSize } = await session.send('Runtime.getHeapUsage');
    const { nodes, jsEventListeners } = await session.send('Memory.getDOMCounters');
    console.log('after closing chat ' + i, { jsMiB: +(usedSize / 2 ** 20).toFixed(1), nodes, jsEventListeners });
  }
  await reader.close();

  // Restore 25 separate conversations through the layout API. Use a copy of the same short
  // sample history for each so the cost of the editors doesn't depend on changing transcripts.
  const restored = await browser.newPage({ viewport });
  restored.on('pageerror', e => errors.push(e.message));
  await restored.goto(url.href);
  await restored.locator('.newp .cm-content').first().waitFor();
  const inspect = await restored.context().newCDPSession(restored);
  const liveBytes = async () => {
    await inspect.send('HeapProfiler.collectGarbage');
    return (await inspect.send('Runtime.getHeapUsage')).usedSize;
  };
  const initial = await liveBytes();
  await restored.evaluate(async () => {
    const { S, api, layout } = window.__skein;
    const source = S.threads.find(t => t.title === 'Tidy PowerShell profile');
    const sample = await api.threads.history(source.id);
    api.threads.history = async () => structuredClone(sample);
    const { version } = await layout('get');
    const tabs = Array.from({ length: 25 }, (_, i) => {
      const id = 'restored' + i;
      S.threads.push({ ...source, id, title: 'Chat ' + i });
      return { kind: 'thread', thread: id, view: 'chat' };
    });
    await layout('set', { tabs, active: 0 }, version);
  });
  await restored.locator('.keep.on .m-asst').first().waitFor();
  await restored.waitForTimeout(500);
  const extraMiB = +(((await liveBytes()) - initial) / 2 ** 20).toFixed(2);
  const { nodes, jsEventListeners } = await inspect.send('Memory.getDOMCounters');
  console.log('25 restored chats', { extraMiB, nodes, jsEventListeners });
  await restored.locator('.pane [role=tab]').nth(1).click();
  await restored.locator('.keep.on .m-asst').first().waitFor();
  assert.ok(await restored.locator('.keep.on .compw .cm-content').evaluate(el => el === document.activeElement));
  await restored.close();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
