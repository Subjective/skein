// What each harness can run: models, effort levels and permission modes, with the labels the UI shows.
// The live lists come from the harness itself (core/harness/options.ts: Claude's initialize response,
// Codex's model/list, Antigravity's session answers, Pi's get_available_models); the lists here are the fallback when that query fails, and the
// source of the permission modes (Claude: the Agent SDK's PermissionMode; Codex: its built-in approval presets;
// Antigravity: its modes).
// The chat backend accepts either a label ('Opus 5.5', 'Accept edits') or an id ('opus', 'acceptEdits'),
// so pickers can pass whatever they show. No Node or DOM imports.
import type { Harness, ThreadEvent, ThreadMeta } from './types';

export interface ModelDef {
  /** Passed to the harness (`--model`, thread/start `model`). */
  id: string;
  label: string;
  /** The harness's own description of the model. */
  hint?: string;
  /** Effort ids this model accepts, lowest first. Empty: the model takes no effort setting. */
  efforts: string[];
  /** The effort the harness uses when none is set (Codex says; Claude: the model's own default). */
  effort?: string;
  /** Offers the Ultracode switch in the model picker. */
  ultra?: boolean;
  /** The faster speed tiers the model offers (Claude Code's fast mode; Codex's service tiers), each a switch in the
   *  model picker. The id is what the harness takes. */
  speeds?: Choice[];
  /** The tier the harness runs when none is set (Codex's catalog default); absent: standard speed. */
  speed?: string;
  /** The harness's default model. */
  isDefault?: boolean;
  /** The full model id an alias resolves to (Claude 'opus' -> 'claude-opus-5-5'), so a thread pinned to that
   *  id shows the alias's name and check. */
  resolved?: string;
}

export interface Choice {
  id: string; label: string; hint?: string; /** Other names that mean this choice (older labels and ids). */ aka?: string[];
  /** Permission modes: the row's icon, and `warn` for the mode that runs without limits (drawn in the warning tone). */
  icon?: string; warn?: boolean;
  /** A mode the harness's own picker doesn't offer: left out of the menu unless the thread is already in it. */
  hide?: boolean;
}

/** What a harness offers on a machine. `source` says whether the harness answered or this file's fallback is shown. */
export interface HarnessOptions {
  models: ModelDef[];
  perms: Choice[];
  efforts: Choice[];
  source: 'harness' | 'bundled';
  /** Why the harness could not be asked (source 'bundled'). */
  error?: string;
}

const E = (...ids: string[]) => ids;
/** The speed a chat send asks for to run at standard speed (Codex's word for it; Claude Code turns fast mode off). */
export const STANDARD_SPEED = 'default';
/** Claude Code's one faster speed: fast mode (the SDK's `fastMode` setting). */
export const CLAUDE_FAST: Choice = { id: 'fast', label: 'Fast mode' };
const CLAUDE_EFFORTS = E('low', 'medium', 'high', 'xhigh', 'max');

/** The fallback model lists. Claude: what Claude Code 2.1.329 (Agent SDK 0.3.329) lists first for a
 *  first-party account. Codex: the mockup's models (not checked against a live Codex). */
export const MODELS: Record<Harness, ModelDef[]> = {
  claude: [
    { id: 'default', label: 'Default (recommended)', hint: 'Opus 5.5 · Best for everyday, complex tasks', efforts: CLAUDE_EFFORTS, ultra: true, isDefault: true },
    { id: 'opus', label: 'Opus 5.5', hint: 'For complex work and everyday tasks', efforts: CLAUDE_EFFORTS, ultra: true, resolved: 'claude-opus-5-5' },
    { id: 'fable', label: 'Fable 5.2', hint: 'For your toughest challenges', efforts: CLAUDE_EFFORTS, ultra: true, resolved: 'claude-fable-5-2' },
    { id: 'sonnet', label: 'Sonnet 5.5', hint: 'Most efficient for simpler tasks', efforts: CLAUDE_EFFORTS, ultra: true, resolved: 'claude-sonnet-5-5' },
    { id: 'haiku', label: 'Haiku 5.5', hint: 'Fastest for quick answers', efforts: CLAUDE_EFFORTS, ultra: true, resolved: 'claude-haiku-5-5' },
  ],
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: E('low', 'medium', 'high', 'xhigh'), effort: 'medium', isDefault: true },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', efforts: E('low', 'medium', 'high'), effort: 'medium' },
  ],
  // what agy 1.5.18 offered on a Google AI Pro plan (2026-11-26): model families, each with its thinking levels
  agy: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: E('low', 'medium', 'high', 'xhigh'), effort: 'high', isDefault: true },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: E('low', 'medium', 'high'), effort: 'high' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon', efforts: E('low', 'medium', 'high'), effort: 'high' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: E('low', 'medium', 'high', 'xhigh'), effort: 'high' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [] },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [] },
    { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)', efforts: [] },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', efforts: E('low', 'medium', 'high'), effort: 'high' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: E('low', 'medium', 'high'), effort: 'high' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: E('low', 'medium', 'high'), effort: 'high' },
    { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)', efforts: [] },
  ],
  // Pi's models are those of the providers you signed in to, so only Pi can say
  // Pi's models are those of the providers you signed in to; until it lists them, whatever it is set to
  pi: [{ id: '', label: 'Default model', efforts: [], isDefault: true }],
};

/** Every effort level either harness names, lowest first (Codex ReasoningEffort, Claude EffortLevel). A track
 *  lists a model's efforts in this order. */
export const EFFORTS: Choice[] = [
  { id: 'none', label: 'None' }, { id: 'minimal', label: 'Minimal' },
  { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'X-High', aka: ['Extra high'] }, { id: 'max', label: 'Max' },
  // Codex: a reasoning effort above max (ReasoningEffort is a free string; a model lists it when it has it)
  { id: 'ultra', label: 'Ultra' },
];

/** The effort a model gets when you switch to it: the same level when it has it, else its nearest level
 *  (in EFFORTS order; a tie goes to the lower one), else its default; '' when it takes no effort setting. */
export function snapEffort(effort: string, def: Pick<ModelDef, 'efforts' | 'effort'>): string {
  const es = def.efforts;
  if (!es.length) return '';
  if (es.includes(effort)) return effort;
  const rank = (id: string) => EFFORTS.findIndex(e => e.id === id), at = rank(effort);
  if (at < 0) return def.effort && es.includes(def.effort) ? def.effort : es[es.length - 1];
  let best = es[0];
  for (const e of es) { const d = Math.abs(rank(e) - at), b = Math.abs(rank(best) - at); if (d < b) best = e; }
  return best;
}

/** Permission modes, in the words, order and casing of each harness's own picker. Claude: every value of the Agent
 *  SDK's PermissionMode (core/harness/options.ts checks the list against the type), in Claude Code's shift-tab order
 *  and with its names (Manual, Accept edits, Plan, Auto; Bypass permissions joins only when allowed; Don't ask is never
 *  in the cycle). Codex: the approval presets Codex desktop offers, with its descriptions (they set the approval policy
 *  and sandbox: core/harness/codex/driver.ts codexPerm), plus the TUI's Read only. Antigravity: its session modes. */
export const PERMS: Record<Harness, Choice[]> = {
  claude: [
    { id: 'default', label: 'Manual mode', hint: 'Ask before edits and commands', icon: 'hand', aka: ['Manual', 'Default', 'Ask before edits', 'Ask permissions'] },
    { id: 'acceptEdits', label: 'Accept edits', hint: 'Edit files without asking; ask before commands', icon: 'pencil' },
    { id: 'plan', label: 'Plan mode', hint: 'Explore and plan; change nothing until you approve', icon: 'plan' },
    { id: 'auto', label: 'Auto mode', hint: 'A safety check approves or blocks each action', icon: 'shieldRun' },
    { id: 'dontAsk', label: "Don't ask", hint: 'Never ask; deny anything not allowed beforehand', icon: 'shield', hide: true },
    { id: 'bypassPermissions', label: 'Bypass permissions', hint: 'Run every action without asking', icon: 'shieldAlert', warn: true, aka: ['Full access', 'bypass'] },
  ],
  codex: [
    // Read only is in the TUI's /permissions menu (not desktop's); first here, as the most limited
    { id: 'read-only', label: 'Read only', hint: 'Read files; ask before edits or internet access', icon: 'lock' },
    { id: 'auto', label: 'Ask for approval', hint: 'Always ask to edit external files and use the internet', icon: 'hand', aka: ['Default', 'Auto', 'Agent'] },
    { id: 'auto-review', label: 'Approve for me', hint: 'Only ask for actions detected as potentially unsafe', icon: 'shieldRun', aka: ['auto_review', 'guardian'] },
    { id: 'full-access', label: 'Full access', hint: 'Unrestricted access to the internet and any file on your computer', icon: 'shieldAlert', warn: true, aka: ['full'] },
  ],
  // Antigravity's modes (ACP session modes), in its order and words
  agy: [
    { id: 'default', label: 'Default', hint: 'Ask before edits and commands, per your permission settings.', icon: 'hand' },
    { id: 'accept-edits', label: 'Accept edits', hint: 'Approve file edits in the workspace without asking.', icon: 'pencil' },
    { id: 'auto', label: 'Auto', hint: 'Approve edits and safe commands; ask before irreversible actions.', icon: 'shieldRun' },
    { id: 'plan', label: 'Plan', hint: 'Plan carefully before executing a task.', icon: 'plan' },
  ],
  // Pi has no permission modes: its tools run without asking
  pi: [],
};

/** Each harness's auto mode, where a safety check approves or blocks each action instead of asking you: what a new
 *  thread starts in when the harness offers it on the machine (renderer views/chat/options.ts newPerm). */
export const AUTO_PERM: Record<Harness, string> = { claude: 'auto', codex: 'auto-review', agy: 'auto', pi: '' };

/** How much a mode lets a thread do without asking, to compare modes across harnesses: 0 read only or plan, 1 asks
 *  first, 2 edits without asking, 3 a safety check approves (auto), 4 anything. start_thread never gives a child more. */
export const PERM_RANK: Record<Harness, Record<string, number>> = {
  claude: { plan: 0, default: 1, dontAsk: 1, acceptEdits: 2, auto: 3, bypassPermissions: 4 },
  codex: { 'read-only': 0, auto: 1, 'auto-review': 3, 'full-access': 4 },
  agy: { plan: 0, default: 1, 'accept-edits': 2, auto: 3 },
  pi: { '': 4 },
};

/** The fallback options for a harness (also what the renderer shows until the harness answers). */
export const bundledOptions = (h: Harness, error?: string): HarnessOptions =>
  ({ models: MODELS[h], perms: PERMS[h], efforts: EFFORTS, source: 'bundled', ...(error ? { error } : {}) });

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]/g, '');
const pick = (list: { id: string; label: string; aka?: string[] }[], v?: string) => {
  if (!v) return undefined;
  const k = key(v);
  return list.find(x => key(x.id) === k || key(x.label) === k || x.aka?.some(a => key(a) === k))?.id;
};

/** A model id for the harness, from an id or a label in `list` (default: the fallback list). Unknown values
 *  pass through, so a model newer than any list still works. */
export const modelId = (h: Harness, v?: string, list: ModelDef[] = MODELS[h]) =>
  (v ? pick(list, v) ?? pick(MODELS[h], v) ?? v : undefined);
export const effortId = (v?: string) => (v ? pick(EFFORTS, v) ?? v.toLowerCase() : undefined);
export const permId = (h: Harness, v?: string) => pick(PERMS[h], v);
/** The row for a stored model value: by id or label, else a pinned full id by what an alias resolves to. */
export const findModel = (h: Harness, v?: string, list: ModelDef[] = MODELS[h]) => {
  if (!v) return undefined;
  const id = modelId(h, v, list);
  return list.find(m => m.id === id) ?? list.find(m => m.resolved === id && m.id !== 'default');
};
/** A picked model as tabs and settings keep it, 'harness:model'. A model's own id may hold colons too. */
export const splitPick = (v: string): [string, string] => { const i = v.indexOf(':'); return i < 0 ? [v, ''] : [v.slice(0, i), v.slice(i + 1)]; };
export const modelLabel = (h: Harness, id?: string, list: ModelDef[] = MODELS[h]) =>
  findModel(h, id, list)?.label ?? findModel(h, id)?.label ?? id;

type Settings = Pick<ThreadMeta, 'model' | 'effort' | 'perm'>;
/** The mode a thread with none set runs in. */
export const DEFAULT_PERM: Record<Harness, string> = { claude: 'default', codex: 'auto', agy: 'default', pi: '' };
/** The one line a settings change leaves in the thread (/model, /effort, /permissions, /plan, or their chips):
 *  "Model: Sonnet 5.5 · Effort: High". Undefined when nothing the harness runs changed. */
export function settingsNotice(h: Harness, was: Settings, now: Settings): string | undefined {
  const parts: string[] = [];
  const m = modelId(h, now.model);
  if (m && m !== (modelId(h, was.model) ?? MODELS[h].find(x => x.isDefault)?.id)) parts.push(`Model: ${modelLabel(h, m)?.replace(/ \(recommended\)$/, '')}`);
  // unset is the model's default effort and the harness's default mode (the pickers set both, as they show them)
  const e = effortId(now.effort), wasE = effortId(was.effort) ?? findModel(h, was.model)?.effort ?? 'medium';
  if (e && e !== wasE) parts.push(`Effort: ${EFFORTS.find(x => x.id === e)?.label ?? e}`);
  const p = permId(h, now.perm);
  if (p && p !== (permId(h, was.perm) ?? DEFAULT_PERM[h])) parts.push(`Permissions: ${PERMS[h].find(x => x.id === p)?.label ?? p}`);
  return parts.join(' · ') || undefined;
}

/** Where settings notices go (the main process, and the browser preview's fake API): a change of model, effort or
 *  permissions leaves one notice where it was made; more changes before anything else happens in the thread
 *  rewrite that line instead of adding another. `seen` takes every event the thread gets. */
export class SettingsNotices {
  private last = new Map<string, string>();
  private said = new Map<string, { id: string; was: Settings }>();
  constructor(private push: (thread: string, e: ThreadEvent, replace: boolean) => void, private newId: () => string) {}
  seen(thread: string, eventId: string) { this.last.set(thread, eventId); }
  changed(before: ThreadMeta, now: ThreadMeta) {
    if (!now.sessionId || before.harness !== now.harness) return;
    const prev = this.said.get(now.id), open = !!prev && this.last.get(now.id) === prev.id;
    const was = open ? prev.was : before, text = settingsNotice(now.harness, was, now);
    if (!text) return;
    const id = open ? prev.id : 'set-' + this.newId();
    this.said.set(now.id, { id, was });
    this.last.set(now.id, id);
    this.push(now.id, { t: 'notice', id, text, icon: 'sliders' }, open);
  }
}
