// What Pi offers, asked from a Pi that keeps no session: the models of the providers you signed in to (with their
// thinking levels), and the folder's commands (extensions' commands, prompt templates, skills).
import { PI_COMMANDS, type HarnessCommand, type HarnessCommands } from '../../../shared/commands';
import { EFFORTS, type HarnessOptions, type ModelDef } from '../../../shared/models';
import type { Machine } from '../../../shared/types';
import { withTimeout } from '../options';
import { REWIND, type PiCommand, type PiLaunch, type PiModel, type PiRpc, type PiState } from './rpc';

/** Pi's levels are Skein's, but for its word for none. */
export const toLevel = (effort: string) => (effort === 'none' ? 'off' : effort);
export const toEffort = (level: string) => (level === 'off' ? 'none' : level);
/** Pi names a model by its provider and the provider's own id, which may hold slashes too. */
export const piModelId = (m: Pick<PiModel, 'provider' | 'id'>) => `${m.provider}/${m.id}`;

const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** A model's thinking levels, by Pi's own rule: a level mapped to null isn't there, and the two highest only when mapped. */
export const levelsOf = (m: PiModel) => (m.reasoning ? LEVELS.filter(l => { const x = m.thinkingLevelMap?.[l]; return x !== null && (x !== undefined || (l !== 'xhigh' && l !== 'max')); }) : []);

export function piOptions(models: PiModel[], state: PiState): HarnessOptions {
  const now = state.model && piModelId(state.model), several = new Set(models.map(m => m.provider)).size > 1;
  const rows = models.map((m): ModelDef => {
    const efforts = levelsOf(m).map(toEffort), level = state.thinkingLevel && toEffort(state.thinkingLevel);
    return {
      id: piModelId(m), label: m.name || m.id, ...(several ? { hint: m.provider } : {}), efforts,
      ...(level && efforts.includes(level) ? { effort: level } : {}), ...(piModelId(m) === now ? { isDefault: true } : {}),
    };
  });
  return { models: rows.sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault)), perms: [], efforts: EFFORTS, source: 'harness' };
}

export function piCommands(list: PiCommand[]): HarnessCommands {
  const rows = (theirs: boolean) => list.filter(c => c.name !== REWIND && (c.source === 'extension') === theirs)
    .map((c): HarnessCommand => ({ cmd: '/' + c.name, name: c.name, ...(c.description ? { hint: c.description } : {}), source: 'custom' })).sort((a, b) => a.name.localeCompare(b.name));
  return { commands: [...PI_COMMANDS, ...rows(true)], skills: rows(false), source: 'harness' };
}

async function ask<T>(launch: PiLaunch, m: Machine, dir: string, f: (pi: PiRpc) => Promise<T>): Promise<T> {
  const pi = launch(m, dir, ['--no-session']);
  try { return await withTimeout(f(pi), 'Pi'); } finally { void pi.close(); }
}
export const askPi = (launch: PiLaunch, m: Machine): Promise<HarnessOptions> => ask(launch, m, '~', async pi => {
  const [{ models }, state] = await Promise.all([pi.request<{ models: PiModel[] }>('get_available_models'), pi.request<PiState>('get_state')]);
  if (!models.length) throw new Error('Pi has no models yet. Run pi in a terminal and sign in with /login.');
  return piOptions(models, state);
});
export const askPiCommands = (launch: PiLaunch, m: Machine, dir: string): Promise<HarnessCommands> =>
  ask(launch, m, dir, async pi => piCommands((await pi.request<{ commands: PiCommand[] }>('get_commands')).commands));
