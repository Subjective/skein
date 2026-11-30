import { describe, expect, it } from 'vitest';
import { bundledOptions, effortId, findModel, modelId, modelLabel, PERMS, permId, SettingsNotices, settingsNotice, snapEffort } from './models';
import type { ThreadEvent, ThreadMeta } from './types';

describe('model catalog', () => {
  it('accepts labels or ids', () => {
    expect(modelId('claude', 'Opus 5.5')).toBe('opus');
    expect(modelId('claude', 'opus')).toBe('opus');
    expect(modelId('claude', 'claude-opus-4-8')).toBe('claude-opus-4-8');
    expect(modelId('codex', 'GPT-6.2 Sol')).toBe('gpt-6.2-sol');
    expect(effortId('Ultra')).toBe('ultra');   // Codex's effort above max, not xhigh
    expect(effortId('X-High')).toBe('xhigh');
    expect(effortId('Extra high')).toBe('xhigh');
    expect(effortId('High')).toBe('high');
    expect(effortId('minimal')).toBe('minimal');
    expect(permId('claude', 'Accept edits')).toBe('acceptEdits');
    expect(permId('claude', 'plan')).toBe('plan');
    expect(permId('codex', 'nonsense')).toBeUndefined();
    expect(modelLabel('codex', 'gpt-6.2-astra')).toBe('GPT-6.2 Astra');
  });

  it('keeps older names working', () => {
    // labels and ids stored before the lists followed the harnesses
    expect(permId('claude', 'Ask before edits')).toBe('default');
    expect(permId('claude', 'Full access')).toBe('bypassPermissions');
    expect(permId('codex', 'full')).toBe('full-access');
    expect(permId('codex', 'Full access')).toBe('full-access');
    expect(permId('codex', 'Auto')).toBe('auto');
    expect(permId('codex', 'Default')).toBe('auto');
  });

  it('looks a model up in a live list first, then the bundled one', () => {
    const live = [{ id: 'claude-opus-4-8', label: 'Opus 4.8', efforts: ['low'] }];
    expect(modelId('claude', 'Opus 4.8', live)).toBe('claude-opus-4-8');
    expect(modelLabel('claude', 'claude-opus-4-8', live)).toBe('Opus 4.8');
    expect(modelId('claude', 'Sonnet 5.5', live)).toBe('sonnet');
    // a pinned full id shows as the alias that resolves to it (not as the Default row)
    expect(findModel('claude', 'claude-opus-5-5')?.id).toBe('opus');
    expect(modelLabel('claude', 'claude-opus-5-5')).toBe('Opus 5.5');
  });

  it('lists the permission modes in each harness\'s own words and order', () => {
    expect(PERMS.claude.map(p => p.id)).toEqual(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
    expect(PERMS.claude.filter(p => !p.hide).map(p => p.label)).toEqual(['Manual mode', 'Accept edits', 'Plan mode', 'Auto mode', 'Bypass permissions']);
    expect(PERMS.codex.map(p => p.label)).toEqual(['Read only', 'Ask for approval', 'Approve for me', 'Full access']);
    // one mode per harness runs without limits, in the warning tone; every mode has an icon
    expect([...PERMS.claude, ...PERMS.codex].filter(p => p.warn).map(p => p.id)).toEqual(['bypassPermissions', 'full-access']);
    expect([...PERMS.claude, ...PERMS.codex].every(p => p.icon)).toBe(true);
    expect(permId('claude', 'Default')).toBe('default');
    expect(permId('codex', 'Approve for me')).toBe('auto-review');
    // the fallback claims no ultra effort it doesn't know a model has
    expect(bundledOptions('codex').models.some(m => m.efforts.includes('ultra'))).toBe(false);
    const b = bundledOptions('codex', 'no codex');
    expect(b).toMatchObject({ source: 'bundled', error: 'no codex' });
  });
});

describe('snapEffort', () => {
  const codex = { efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], effort: 'medium' };
  const claude = { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] };
  it('keeps a level the model has', () => { expect(snapEffort('high', claude)).toBe('high'); });
  it('goes to the nearest level the model has', () => {
    expect(snapEffort('ultra', claude)).toBe('max');
    expect(snapEffort('max', { efforts: ['low', 'medium', 'high'] })).toBe('high');
    expect(snapEffort('minimal', codex)).toBe('low');
  });
  it('takes the lower level on a tie', () => { expect(snapEffort('medium', { efforts: ['low', 'high'] })).toBe('low'); });
  it('takes the default for an unknown level, and nothing for a model without efforts', () => {
    expect(snapEffort('turbo', codex)).toBe('medium');
    expect(snapEffort('high', { efforts: [] })).toBe('');
  });
});

describe('settings notices', () => {
  const t = (x: Partial<ThreadMeta>): ThreadMeta => ({ id: 't1', harness: 'claude', machine: 'local', dir: '~', title: 'T', createdAt: 0, updatedAt: 0, status: 'idle', sessionId: 's', ...x });

  it('says what changed, by its label; an unset setting counts as its default', () => {
    expect(settingsNotice('claude', {}, { model: 'sonnet', effort: 'medium', perm: 'default' })).toBe('Model: Sonnet 5.5');
    expect(settingsNotice('claude', { model: 'opus', effort: 'medium' }, { model: 'opus', effort: 'high', perm: 'plan' })).toBe('Effort: High · Permissions: Plan mode');
    expect(settingsNotice('codex', {}, { model: 'gpt-6.2-sol', perm: 'auto' })).toBeUndefined();
    expect(settingsNotice('claude', {}, { model: 'default' })).toBeUndefined();
  });

  it('rewrites its line while nothing else happens in the thread, then starts a new one', () => {
    const got: [ThreadEvent, boolean][] = [];
    let n = 0;
    const s = new SettingsNotices((_th, e, rep) => got.push([e, rep]), () => String(++n));
    s.changed(t({}), t({ model: 'sonnet' }));
    s.changed(t({ model: 'sonnet' }), t({ model: 'sonnet', perm: 'plan' }));
    expect(got.map(([e, rep]) => [e.id, 'text' in e ? e.text : '', rep])).toEqual([
      ['set-1', 'Model: Sonnet 5.5', false], ['set-1', 'Model: Sonnet 5.5 · Permissions: Plan mode', true],
    ]);
    s.seen('t1', 'reply');
    s.changed(t({ model: 'sonnet', perm: 'plan' }), t({ model: 'haiku', perm: 'plan' }));
    expect(got.at(-1)).toEqual([{ t: 'notice', id: 'set-2', text: 'Model: Haiku 5.5', icon: 'sliders' }, false]);
    // a thread with no conversation yet has nowhere to say it
    s.changed(t({ sessionId: undefined }), t({ sessionId: undefined, model: 'opus' }));
    expect(got.length).toBe(3);
  });
});
