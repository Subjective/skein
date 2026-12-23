// Settings > Machines: removing an SSH machine, and the key that opens Settings.
import { test, assert, keys, settle, page } from './harness.mjs';

const names = p => p.evaluate(() => window.__skein.S.machines.map(m => m.id));
const side = p => p.locator('#side').innerText();
const threadsOn = (p, m) => p.evaluate(id => window.__skein.S.threads.filter(t => t.machine === id).map(t => t.id), m);
async function openMachines(p) {
  await keys(p, 'Escape Control+,');
  await p.locator('.settings').waitFor();
  await p.locator('.settings-nav button', { hasText: 'Machines' }).click();
}
const row = (p, name) => p.locator('.s-row', { has: p.locator('b', { hasText: new RegExp(`^${name}$`) }) });

for (const os of ['win', 'mac']) test(`settings: ${os === 'mac' ? 'cmd' : 'ctrl'}-, opens it on ${os}, while typing too, once`, async p0 => {
  const p = await page(p0.context().browser(), { os });
  const key = os === 'mac' ? 'Meta+,' : 'Control+,';
  await p.locator('.newp .cm-content').first().click();
  await p.keyboard.type('hello');
  await keys(p, key);
  await p.locator('.settings').waitFor();
  await keys(p, key);
  assert.equal(await p.locator('.settings').count(), 1);
  await keys(p, 'Escape');
  assert.equal(await p.locator('.settings').count(), 0);
  assert.match(await p.locator('.newp .cm-content').first().innerText(), /^hello$/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('machines: only SSH machines have Remove; it asks first, and cancel keeps everything', async p => {
  await openMachines(p);
  assert.equal(await row(p, 'This PC').getByRole('button', { name: 'Remove' }).count(), 0);
  assert.equal(await row(p, 'linux').getByRole('button', { name: 'Remove linux' }).count(), 1);
  await row(p, 'build-07').getByRole('button', { name: 'Remove build-07' }).click();
  await p.getByRole('dialog', { name: 'Remove build-07?' }).waitFor();
  await keys(p, 'Escape');
  assert.equal(await p.getByRole('dialog', { name: 'Remove build-07?' }).count(), 0);
  assert.ok((await names(p)).includes('build'));
  assert.equal(await p.locator('.settings').count(), 1, 'back in Settings');
});

test('machines: remove closes its tabs, takes its threads out, and adding it again brings them back', async p => {
  await p.locator('#side').getByText('Bump lockfile to fix CI').click();
  await p.locator('.tab', { hasText: 'Bump lockfile' }).waitFor();
  const had = await threadsOn(p, 'build');
  assert.ok(had.length);
  await openMachines(p);
  await row(p, 'build-07').getByRole('button', { name: 'Remove build-07' }).click();
  await p.getByRole('dialog', { name: 'Remove build-07?' }).getByRole('button', { name: 'Remove' }).click();
  await p.waitForFunction(() => !window.__skein.S.machines.some(m => m.id === 'build'));
  await settle(p);
  assert.equal(await row(p, 'build-07').count(), 0);
  assert.deepEqual(await threadsOn(p, 'build'), []);
  await p.evaluate(id => window.__skein.api.threads.update(id, { status: 'idle' }), had[0]);   // its chat ending late
  await settle(p);
  assert.doesNotMatch(await side(p), /build-07|Bump lockfile/);
  assert.equal(await p.locator('.tab', { hasText: 'Bump lockfile' }).count(), 0);
  assert.ok(await p.locator('.pane .tab').count(), 'the pane keeps a tab');
  await p.evaluate(() => window.__skein.api.machines.add('build', { host: 'build' }));
  await p.waitForFunction(() => window.__skein.S.threads.some(t => t.machine === 'build'));
  assert.deepEqual(await threadsOn(p, 'build'), had);
});

test('machines: the last pane on a removed machine gets a new-thread tab on this computer', async p => {
  await p.evaluate(() => { const S = window.__skein.S, w = S.workspaces.find(x => x.id === S.wid); w.machine = 'build'; w.dir = '~/ci'; for (const t of w.tree.tabs) { t.machine = 'build'; t.dir = '~/ci'; } });
  await openMachines(p);
  await row(p, 'build-07').getByRole('button', { name: 'Remove build-07' }).click();
  await p.getByRole('dialog', { name: 'Remove build-07?' }).waitFor();
  await keys(p, 'd');
  await p.waitForFunction(() => !window.__skein.S.machines.some(m => m.id === 'build'));
  const w = await p.evaluate(() => { const S = window.__skein.S, x = S.workspaces.find(y => y.id === S.wid); return { m: x.machine, tabs: x.tree.tabs.map(t => [t.kind, t.machine]) }; });
  assert.deepEqual(w, { m: 'local', tabs: [['new', 'local']] });
  await settle(p, 500);   // the pane was connecting to it: that ends without bringing the machine back
  assert.ok(!(await names(p)).includes('build'));
});

test('machines: from the keyboard, d asks and enter removes; h then enter cancels', async p => {
  await keys(p, 'Escape Control+, G l G k');
  assert.match(await p.locator('.s-row.cur').innerText(), /build-07/);
  const asked = p.getByRole('dialog', { name: 'Remove build-07?' });
  await keys(p, 'd'); await asked.waitFor();
  await keys(p, 'h Enter');
  assert.ok((await names(p)).includes('build'));
  await keys(p, 'd'); await asked.waitFor();
  await keys(p, 'Enter');
  await p.waitForFunction(() => !window.__skein.S.machines.some(m => m.id === 'build'));
  assert.equal(await p.locator('.s-row.cur').count(), 1, 'the cursor stays on a row');
  await keys(p, 'g d');
  assert.equal(await p.getByRole('dialog').count(), 1, 'd does nothing on this computer');
});

test('machines: a machine with a thread at work is not removed', async p => {
  await openMachines(p);
  await row(p, 'linux').getByRole('button', { name: 'Remove linux' }).click();
  assert.match(await p.locator('.toast').innerText(), /Refactor queue worker is still working on linux/);
  assert.equal(await p.getByRole('dialog').count(), 1);
  assert.ok((await names(p)).includes('linux'));
});
