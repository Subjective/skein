// What a harness offers in the composer's / menu: its commands and its skills, asked from the harness in the
// thread's folder (core/harness/commands.ts: Claude Code's initialize `commands`; Codex's `skills/list`).
// The lists here are the fallback when the harness can't be asked. No Node or DOM imports.
import type { Harness } from './types';

export interface HarnessCommand {
  /** What is typed and sent: '/compact' (a command, a Claude skill) or '$name' (a Codex skill). */
  cmd: string;
  /** The name without its sigil. */
  name: string;
  hint?: string;
  /** What it takes after the name ('<file>'), when the harness says. */
  args?: string;
  /** Where it comes from, when the harness says: 'built-in', 'custom' (Claude: user, project, plugin or MCP),
   *  or a Codex skill's scope ('user', 'repo', 'system', 'admin'). */
  source?: string;
}

export interface HarnessCommands {
  /** Listed first: the harness's own commands. */
  commands: HarnessCommand[];
  /** Under the Skills heading. */
  skills: HarnessCommand[];
  source: 'harness' | 'bundled';
  error?: string;
}

const c = (cmd: string, hint: string, source = 'built-in'): HarnessCommand => ({ cmd, name: cmd.slice(1), hint, source });

/** Codex's built-in slash commands (its TUI's list). The app-server does not list commands, so Codex always
 *  shows these, with its skills from `skills/list`. */
export const CODEX_COMMANDS: HarnessCommand[] = [
  c('/new', 'Start a new thread'), c('/compact', 'Summarise to free up context'), c('/model', 'Switch model and effort'),
  c('/approvals', 'Choose what needs approval'), c('/review', 'Review the current diff'), c('/diff', 'Open Changes'),
  c('/mention', 'Attach a file'), c('/init', 'Create AGENTS.md'), c('/mcp', 'Manage MCP servers'), c('/status', 'Thread and account status'),
];

/** The commands Skein runs for Pi itself: Pi's RPC lists extensions' commands, prompt templates and skills, and leaves
 *  out its TUI's own. */
export const PI_COMMANDS: HarnessCommand[] = [
  c('/clear', 'Start a new conversation'), c('/compact', 'Summarise to free up context'), c('/model', 'Switch model and effort'),
  c('/context', 'Show context usage'), c('/status', 'Thread status'),
];

/** The commands the / menu lists first, in this order, with short hints of ours (as Codex's list above): the ones the
 *  harness lists, wherever it puts them (Claude Code counts /init and /code-review as skills). The harness's other
 *  built-ins follow under More. */
export const CORE: Record<Harness, { name: string; hint: string }[]> = {
  claude: [
    { name: 'clear', hint: 'Start a new conversation' }, { name: 'compact', hint: 'Summarise to free up context' },
    { name: 'model', hint: 'Switch model and effort' }, { name: 'effort', hint: 'Set the effort level' }, { name: 'plan', hint: 'Plan before editing' },
    { name: 'resume', hint: 'Resume a past thread' }, { name: 'code-review', hint: 'Review the current diff' },
    { name: 'context', hint: 'Show context usage' }, { name: 'usage', hint: 'Cost and plan limits' }, { name: 'permissions', hint: 'Edit tool permissions' },
    { name: 'mcp', hint: 'Manage MCP servers' }, { name: 'init', hint: 'Create CLAUDE.md' }, { name: 'status', hint: 'Thread and account status' },
  ],
  codex: CODEX_COMMANDS.map(x => ({ name: x.name, hint: x.hint ?? '' })),
  agy: [
    { name: 'plan', hint: 'Plan before editing' }, { name: 'compact', hint: 'Summarise to free up context' },
    { name: 'goal', hint: 'Run until a goal is done' }, { name: 'browser', hint: 'Do a web task in a browser' },
  ],
  pi: PI_COMMANDS.map(x => ({ name: x.name, hint: x.hint ?? '' })),
};

/** The fallback lists, for when the harness can't be asked. */
export const COMMANDS: Record<Harness, { commands: HarnessCommand[]; skills: HarnessCommand[] }> = {
  claude: {
    commands: [
      c('/clear', 'Start a fresh conversation'), c('/compact', 'Summarise to free up context'), c('/model', 'Switch model'),
      c('/effort', 'Set the effort level'), c('/context', 'Show context usage'), c('/usage', 'Cost and plan limits'),
      c('/plan', 'Plan before editing'), c('/resume', 'Resume a past thread'),
      c('/init', 'Create CLAUDE.md'), c('/mcp', 'Manage MCP servers'), c('/permissions', 'Edit tool permissions'), c('/status', 'Thread and account status'),
    ],
    skills: [c('/code-review', 'Review the current diff for bugs'), c('/simplify', 'Clean up the changed code'), c('/security-review', 'Security review of pending changes')],
  },
  codex: { commands: CODEX_COMMANDS, skills: [] },
  // what agy 1.5.18 listed (core/harness/agy/options.ts sorts its live list the same way)
  agy: {
    commands: [
      c('/browser', 'Do a web task in a browser'), c('/compact', 'Summarise to free up context'), c('/goal', 'Run until a goal is done'),
      c('/plan', 'Plan before editing'), c('/schedule', 'Run on a schedule or a timer'), c('/swarm', 'Run agents in parallel on one task'),
    ],
    skills: [],
  },
  pi: { commands: PI_COMMANDS, skills: [] },
};

/** What a command's answer is, where Skein runs it in the chat (DECISIONS "Command answers"):
 *  - info: a look at how things are now. It opens in a popup over the composer and stays out of the transcript.
 *  - notice: it changes the thread. No message of yours; the thread gets one muted line saying what happened.
 *  Other commands and skills are prompts: your message, then the model's reply. */
export const COMMAND_KIND: Record<Harness, Record<string, 'info' | 'notice'>> = {
  claude: { status: 'info', mcp: 'info', context: 'info', usage: 'info', cost: 'info', compact: 'notice', recap: 'notice' },
  codex: { status: 'info', mcp: 'info', compact: 'notice' },
  agy: {},
  pi: { status: 'info', context: 'info', compact: 'notice' },
};
/** The kind of a typed command ('/status', '/compact now'), when it is one of those. */
export const commandKind = (h: Harness, text: string): 'info' | 'notice' | undefined => {
  const m = /^\/([\w-]+)(?:\s|$)/.exec(text.trim());
  return m && Object.hasOwn(COMMAND_KIND[h], m[1]) ? COMMAND_KIND[h][m[1]] : undefined;
};

/** What an info command answers: label / value rows, or the harness's own text (Markdown, or aligned plain text). */
export interface CommandInfo {
  title: string;
  /** Label / value; a third value colours a dot before the value (an MCP server's state). */
  rows?: [string, string, Tone?][];
  /** Plan limits, drawn as bars: how much of each window is used and when it resets (epoch ms). */
  limits?: { label: string; pct: number; resets?: number }[];
  text?: string;
  empty?: string;
  /** /mcp: each MCP server, listed with what can be done to it. */
  servers?: McpServer[];
  /** Still changing (an MCP server connecting): the popup asks again shortly. */
  settling?: boolean;
}
export type Tone = 'ok' | 'warn' | 'bad' | 'wait' | 'idle' | 'off';

/** An MCP server as /mcp shows it, from the harness's own status call. */
export interface McpServer {
  name: string;
  state: McpState;
  /** Where it is set up (User, Project, Plugin, claude.ai…). */
  source?: string;
  /** Its URL, or the command that runs it. */
  target?: string;
  error?: string;
  tools: { name: string; description?: string }[];
  /** What the harness can do to it: reconnect, enable / disable, sign in. */
  can: McpAction[];
}
export type McpState = 'connected' | 'connecting' | 'idle' | 'failed' | 'needs-auth' | 'disabled';
export type McpAction = 'reconnect' | 'toggle' | 'login';
export const MCP_STATE: Record<McpState, { label: string; tone: Tone }> = {
  connected: { label: 'Connected', tone: 'ok' }, connecting: { label: 'Connecting…', tone: 'wait' }, failed: { label: 'Failed', tone: 'bad' },
  // Codex starts a server it reloaded with the thread's next message
  idle: { label: 'Starts with the next message', tone: 'idle' },
  'needs-auth': { label: 'Needs sign-in', tone: 'warn' }, disabled: { label: 'Off', tone: 'off' },
};
/** What an MCP action leaves to the app: a sign-in page to open in the browser. */
export interface McpDone { open?: string }

export const bundledCommands = (h: Harness, error?: string): HarnessCommands =>
  ({ ...COMMANDS[h], source: 'bundled', ...(error ? { error } : {}) });
