// A machine that is slow or out of reach: reading its threads, and saving its files.
import { test, assert, keys, settle } from './harness.mjs';

const link = (p, id, to) => p.evaluate(([id, to]) => window.__fakeLink(id, to), [id, to]);
/** The sample app's history fails while the machine is not up, as the main process's does. */
const unreachable = p => p.evaluate(() => {
  const { api, S } = window.__skein, read = api.threads.history;
  api.threads.history = async id => { const m = S.machines.find(x => x.id === S.threads.find(t => t.id === id).machine); if (m.link !== 'up') throw new Error('unreachable'); return read(id); };
});

test('a thread opened while its machine is out of reach says so, and shows its turns once the machine is back', async p => {
  await unreachable(p);
  await link(p, 'linux', 'down');
  await p.locator('#side').getByText('Profile slow orders query').click();
  const chat = p.locator('.pane.focus .tb .seg button[aria-label^="Chat"]');
  if (await chat.getAttribute('aria-pressed') !== 'true') await chat.click();
  await p.locator('.link-wait', { hasText: 'linux is not connected' }).getByRole('button', { name: 'Connect' }).waitFor();
  assert.equal(await p.locator('.keep.on .m-user').count(), 0);
  await link(p, 'linux', 'connecting');
  await p.locator('.link-wait', { hasText: 'Connecting to linux' }).waitFor();
  await link(p, 'linux', 'up');
  await p.locator('.keep.on .m-user').first().waitFor();
  assert.equal(await p.locator('.link-wait').count(), 0);
});

const line1 = async ed => (await ed.innerText()).split('\n')[0];
async function slowFile(p, ms) {
  await p.evaluate(ms => {
    const fs = window.__skein.api.fs, { read, write } = fs, wait = () => new Promise(r => setTimeout(r, ms));
    window.__writes = [];
    fs.read = async (...a) => { await wait(); return read(...a); };
    fs.write = async (...a) => { await wait(); window.__writes.push(a[2].split('\n')[0]); return write(...a); };
  }, ms);
  await p.locator('#side').getByText('Fix session-restore race').click(); await keys(p, 'Escape');
  await p.keyboard.press('Control+p'); await p.keyboard.type('package.json'); await settle(p, 150); await keys(p, 'Enter');
  const ed = p.locator('.pane.focus .keep.on .cm-content').last();
  await p.waitForFunction(() => /name/.test([...document.querySelectorAll('.pane.focus .keep.on .cm-content')].pop()?.innerText || ''));
  await ed.click(); await p.keyboard.press('Control+Home');
  return ed;
}

test('text typed while a save is on its way stays, unsaved, and the next save writes it', async p => {
  const ed = await slowFile(p, 250);
  await p.keyboard.type('AAA');
  await p.keyboard.press('Control+s');
  await p.keyboard.type('12345', { delay: 30 });
  await p.waitForFunction(() => window.__writes.length === 1);
  await settle(p, 100);
  assert.equal(await line1(ed), 'AAA12345{');
  assert.equal(await p.evaluate(() => window.__unsaved), 1);
  await p.keyboard.press('Control+s');
  await p.waitForFunction(() => window.__unsaved === 0);
  assert.deepEqual(await p.evaluate(() => window.__writes), ['AAA{', 'AAA12345{']);
});

test('saving twice in a row does not ask about a change on disk', async p => {
  const ed = await slowFile(p, 250);
  await p.keyboard.type('A'); await p.keyboard.press('Control+s');
  await settle(p, 300);   // the first write is on its way
  await p.keyboard.type('B'); await p.keyboard.press('Control+s');
  await p.waitForFunction(() => window.__writes.length === 2);
  await settle(p, 300);
  assert.equal(await p.getByRole('dialog').count(), 0);
  assert.equal(await line1(ed), 'AB{');
  assert.equal(await p.evaluate(() => window.__unsaved), 0);
});
