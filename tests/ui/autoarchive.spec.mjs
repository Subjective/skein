// Auto-archive (Josh, 2026-12-22): Settings > General archives threads idle for a week, or the days you set.
import { assert, keys, settle, test } from './harness.mjs';

const S = (p, f) => p.evaluate(f);
const archived = p => S(p, () => window.__skein.S.threads.filter(t => t.archived).map(t => t.id).sort());
const row = (p, t) => p.locator('.s-row', { hasText: t });
const open = async p => { await keys(p, 'Escape'); await p.keyboard.type(':settings'); await keys(p, 'Enter'); await p.locator('.settings').waitFor(); };
/** Idle threads: `old` 10 days, `pin` 10 days and pinned, `side` 10 days with a side chat used today. */
const seed = p => S(p, () => {
  const { S } = window.__skein, base = S.threads.find(t => t.id === 't4'), at = Date.now() - 10 * 86400_000;
  S.threads = [...S.threads.filter(t => !t.archived), ...['old', 'pin', 'side'].map(id => ({ ...base, id, title: id, updatedAt: at, pinned: id === 'pin' })),
    { ...base, id: 'sc', title: 'sc', side: true, parent: { id: 'side' }, updatedAt: Date.now() }];
  // the stand-in doesn't know these: its record of them follows ours
  const was = window.__skein.api.threads.update;
  window.__skein.api.threads.update = async (id, patch) => (['old', 'pin', 'side'].includes(id) ? null : was(id, patch));
});

test('auto-archive: off until turned on; it archives when Settings closes, one toast, Undo brings them back', async p => {
  await seed(p); await open(p);
  assert.equal(await row(p, 'Auto-archive threads').getByRole('switch').getAttribute('aria-checked'), 'false');
  assert.equal(await row(p, 'Archive after').count(), 0, 'the days show once it is on');
  await row(p, 'Auto-archive threads').getByRole('switch').click();
  assert.equal(await row(p, 'Archive after').locator('input').inputValue(), '7');
  await settle(p, 200);
  assert.deepEqual(await archived(p), [], 'nothing goes while Settings is open');
  await p.locator('.settings [aria-label="Close"]').click();
  await p.locator('.toast', { hasText: 'Archived 1 thread idle for 7 days' }).waitFor();
  assert.deepEqual(await archived(p), ['old']);
  await p.locator('.toast').getByText('Undo').click();
  assert.deepEqual(await archived(p), []);
});

test('auto-archive: h / l change the days, enter types them, esc goes back to the rows', async p => {
  await open(p);
  await keys(p, 'l'); await keys(p, 'G'); await keys(p, 'l');
  await row(p, 'Archive after').waitFor();
  const days = () => S(p, () => window.__skein.S.settings.archiveDays), field = row(p, 'Archive after').locator('input');
  await keys(p, 'G'); await keys(p, 'l'); assert.equal(await days(), 8);
  await keys(p, 'h h'); assert.equal(await days(), 6);
  await keys(p, 'Enter'); await p.keyboard.type('1x4'); await settle(p);
  assert.equal(await days(), 14, 'digits only, replacing what was there');
  await keys(p, 'Escape');
  assert.equal(await p.locator('.settings').count(), 1, 'esc leaves the field, not Settings');
  assert.equal(await field.evaluate(e => e === document.activeElement), false);
  await keys(p, 'Enter'); await keys(p, 'Backspace'); await keys(p, 'Enter');
  assert.equal(await field.inputValue(), '14', 'left empty, it keeps the last number');
  await field.fill('0'); await settle(p); assert.equal(await days(), 14, 'never 0');
  await field.fill('1'); await settle(p);
  assert.match(await row(p, 'Archive after').locator('.s-num').innerText(), /^\s*day$/);
});

test('auto-archive: a thread open in a tab stays', async p => {
  await seed(p);
  await p.locator('#side .row[data-thread="old"]').click(); await settle(p);
  await S(p, () => { window.__skein.S.settings.autoArchive = true; window.__skein.S.threads.find(t => t.id === 'sc').updatedAt = 0; });
  await open(p); await keys(p, 'q');
  await p.locator('.toast', { hasText: 'Archived 1 thread' }).waitFor();
  assert.deepEqual(await archived(p), ['side'], 'the other idle one goes');
});
