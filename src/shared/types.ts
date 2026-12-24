// Types shared by the main process (src/main, src/core) and the renderer.
// Keep this file free of imports from Node or the DOM.

export type Harness = 'claude' | 'codex' | 'agy' | 'pi';

/** Harnesses with no server of their own for a session: the chat's process and the terminal's TUI each keep the
 *  conversation in memory, so only one of them may write it at a time (core/handoff, ThreadMeta.drive). */
export const oneWriter = (h: Harness) => h === 'claude' || h === 'pi';
export type Platform = 'mac' | 'win' | 'linux';

/** Link state of a machine. Local machines are always 'up'. See docs/DECISIONS.md "SSH" (G5). */
export type LinkState = 'up' | 'connecting' | 'reconnecting' | 'auth' | 'down';

export interface SshTarget {
  /** Host alias from ~/.ssh/config, or a hostname. Passed to the system `ssh` as is. */
  host: string;
  user?: string;
  port?: number;
}

export interface Machine {
  id: string;            // 'local' for this computer
  name: string;          // shown in the sidebar
  ssh?: SshTarget;       // absent for the local machine
  os?: string;           // 'macOS' | 'Windows' | 'Linux' once known
  home?: string;         // home directory once known
  link: LinkState;
  /** Harness CLIs found on the machine's PATH. */
  has: Harness[];
  /** Why the link is down or waiting, in plain words. */
  note?: string;
  /** What keeps harness processes alive on the remote across a dropped link (G5). Absent: nothing found. */
  persist?: 'tmux' | 'screen';
}

/** A pending SSH prompt (passphrase, password, verification code, new host key). One small dialog. */
export interface AuthPrompt {
  machine: string;
  id: string;
  kind: 'passphrase' | 'password' | 'code' | 'hostkey' | 'other';
  text: string;          // the prompt as ssh printed it
  secret: boolean;
  /** hostkey only: the host as ssh named it, and the key's fingerprint ("ED25519 SHA256:...") */
  host?: string;
  fingerprint?: string;
}

export type ThreadStatus = 'idle' | 'running' | 'wait' | 'unread' | 'error';
export type ViewKind = 'chat' | 'term';

/** Skein's own record of a thread. The conversation itself lives in the harness's own files. */
export interface ThreadMeta {
  id: string;                 // Skein id
  harness: Harness;
  sessionId?: string;         // the harness's session / thread id, once known
  machine: string;
  dir: string;
  title: string;
  /** You named the thread in Skein: the harness's own title (core/discover) no longer replaces it. */
  named?: boolean;
  branch?: string;
  model?: string;
  effort?: string;
  perm?: string;
  pinned?: boolean;
  archived?: boolean;
  /** When it last came back from Archived: auto-archive counts its idle days from here. */
  restoredAt?: number;
  createdAt: number;
  updatedAt: number;
  status: ThreadStatus;
  /** Claude Code and Pi (oneWriter): which view drives the thread (G4). */
  drive?: ViewKind;
  /** Forks and side chats: the thread they branched from and the event they branched at. `carried`: how many of
   *  your messages the fork took along; a side chat's history leaves those turns out (src/core/side.ts), a fork marks
   *  where its own begin. */
  parent?: { id: string; at?: string; carried?: number };
  side?: boolean;
  /** true when found in the harness's history rather than started from Skein. */
  discovered?: boolean;
  /** The group it is in (Group.id): Skein's own, kept apart from its folder. */
  group?: string;
  /** The thread that started it with the Skein MCP's start_thread. */
  spawnedBy?: string;
  /** Context window used, 0-100, when the harness reports it. */
  ctx?: number;
  /** The same in tokens: used of the window, and where the harness compacts on its own (when it says). */
  /** What fills the context window. `parts`: the harness's breakdown, where it gives one (Claude Code: getContextUsage
   *  categories in the window; `id` is its category id, `name` its own words). */
  ctxTokens?: { used: number; max: number; compactAt?: number; parts?: { id: string; name: string; tokens: number }[] };
  /** When a process outside Skein (the harness in another terminal) last took this thread: Skein follows its
   *  transcript and doesn't send to it until you take over (one writer per session). 0 or absent: Skein may drive. */
  external?: number;
  /** Messages sent while a turn ran, waiting for it to end; each starts a turn of its own, in order. Codex keeps
   *  them itself (thread/queue/*); the other harnesses' are Skein's. */
  queue?: Queued[];
  /** Messages sent into the running turn that the agent hasn't read yet, oldest first. Each joins the transcript where
   *  it is read: at the turn's next step, or as the next turn when this one was already on its last reply. Live only. */
  steers?: Queued[];
  /** Its pull requests' links (core/prs): ones it linked or whose branch it pushed. Kept once found. */
  prs?: string[];
  /** While it waits on you (status 'wait'): what it asks, in a line (the approval's title and the start of its body). */
  ask?: string;
  /** The queue waits: the turn was stopped, so nothing more starts until you resume (Codex's own behaviour). */
  queuePaused?: boolean;
  /** Background processes: work that runs on after the call that started it. Claude Code's background shells,
   *  subagents and monitors (its task_* messages); Codex's background terminals. An ended one stays, saying how it
   *  ended, until it's dismissed or your next message. Live only: nothing of it survives a restart. */
  tasks?: BgTask[];
}

/** The colours a group can take, Chrome tab group style: each is a theme token (--grp-<colour>). */
export const GROUP_COLORS = ['grey', 'blue', 'violet', 'pink', 'red', 'orange', 'green', 'cyan'] as const;
export type GroupColor = typeof GROUP_COLORS[number];

/** A thread group: threads that work on one thing, whatever their machine or folder. `workspace`: where a thread
 *  started in the group runs when nothing else is said (start_thread's default). */
export interface Group {
  id: string;
  name: string;
  color: GroupColor;
  workspace?: { machine: string; dir: string };
  createdAt: number;
}

export interface BgTask {
  id: string;
  kind: 'shell' | 'agent' | 'monitor';
  /** The command, or the subagent's task. A shell's summary when its harness wrote one (then `cmd` is the command). */
  label: string;
  cmd?: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  started: number;
  ended?: number;
  exit?: number;
  /** The tool row that started it. */
  from?: string;
}

/** The end of what a background process printed (Claude Code keeps its last 8 KiB). */
export interface TaskOutput { text: string; truncated?: boolean }

/** A queued message: its own id, the text and images it will send. */
export interface Queued { id: string; text: string; images?: string[] }

/** What a tool step did, whatever the harness called it: the chat view's icons, verbs and run summaries go by this.
 *  Claude names each kind of step as its own tool; Codex runs most of them as shell commands and tags what each one does. */
export type StepKind = 'read' | 'search' | 'list' | 'command' | 'web' | 'mcp' | 'other';

// ---- normalized conversation events, rendered by the chat view and derived from either harness ----
export type ThreadEvent =
  /** `steer`: sent into a running turn, which carries on with it (not a turn of its own). */
  | { t: 'user'; id: string; text: string; images?: string[]; at?: number; steer?: true }
  | { t: 'text'; id: string; text: string; streaming?: boolean }
  | { t: 'thinking'; id: string; text: string }
  | { t: 'tool'; id: string; name: string; arg: string; out?: string; status: 'running' | 'done' | 'failed'; meta?: string; kind?: StepKind;
      /** a command's summary, as its harness wrote it (Claude Code's `description`, Antigravity's `toolSummary`) */ desc?: string;
      /** a command's start (epoch ms), how long it ran, and its exit code, where the harness says */ at?: number; ms?: number; exit?: number;
      /** started in the background: the row's task id (ThreadMeta.tasks) */ bg?: string;
      /** the call's input, one [name, value] per argument, for the tool box (not for commands: `arg` is the command) */ params?: [string, string][] }
  | { t: 'edit'; id: string; path: string; add: number; del: number; diff?: string; status: 'running' | 'done' | 'failed'; /** why it failed, in the harness's words */ out?: string }
  | { t: 'todo'; id: string; items: { text: string; done: boolean }[] }
  /** A subagent. `events`: its turns as they stream in (the full record comes from api.threads.sub). `agent`: the
   *  harness's own id for it (Claude Code's agentId, Codex's thread id). `followUps`: the harness takes messages to it.
   *  `model`: the model it runs on, where the harness says. */
  | { t: 'sub'; id: string; name: string; task: string; status: 'running' | 'done' | 'failed'; dur?: string; events?: ThreadEvent[]; agent?: string; followUps?: boolean; model?: string }
  | { t: 'image'; id: string; src: string; cap?: string }
  | { t: 'approval'; id: string; request: ApprovalRequest }
  | { t: 'error'; id: string; kind: 'crash' | 'rate' | 'auth' | 'missing' | 'other'; text: string }
  /** A muted line: compaction, a settings change ('sliders'), an approval answered, moved-from. `live`: what it says
   *  is still happening ("Compacting context"); the same event says how it ended ("Context compacted"). */
  /** `title`: a block, the whole text under a titled line (/recap), not one line */
  | { t: 'notice'; id: string; text: string; icon?: 'sliders' | 'clock' | 'ask'; live?: boolean; title?: string }
  | { t: 'interrupted'; id: string }
  /** How long a stretch of the agent's work took. `end`: when it ended (epoch ms). A reply can hold several: Claude
   *  Code (or Codex) starts a turn of its own when a background subagent or command ends, and the reply's time runs
   *  from the first one's start to the last one's end (see workedMs). */
  | { t: 'worked'; id: string; ms: number; end?: number };

/** A subagent's turns as its harness keeps them, and the model it ran on where that record says. */
export interface SubHistory { events: ThreadEvent[]; model?: string }

export interface ApprovalRequest {
  requestId: string;
  /** 'question': the agent asks you (Claude Code's AskUserQuestion, Codex's requestUserInput): see `questions`. */
  kind: 'command' | 'edit' | 'plan' | 'question' | 'other';
  title: string;            // "Run this command?"
  body: string;             // the command, the plan, the file
  detail?: string;
  options: { id: string; label: string; primary?: boolean }[];
  /** The subagent that asked, when it was not the thread itself. */
  from?: string;
  /** A question request's questions, in order; it is answered with chat.answer's `answers`, one per question. */
  questions?: Question[];
}

/** One question the agent asks. `multi`: more than one option can be picked. `other`: an answer of your own can be
 *  typed (with no options, that is the only answer). `secret`: what is typed is hidden (Codex's isSecret). */
export interface Question {
  id: string;
  /** a short label for it ("Format"), where the harness gives one */
  header?: string;
  text: string;
  options: { label: string; description?: string }[];
  multi?: boolean;
  other?: boolean;
  secret?: boolean;
}

/** Your answer to one question: the options picked (their indexes) and what you typed. null: skipped. */
export type QuestionAnswer = { picks: number[]; text?: string } | null;

// ---- persisted UI state (layout, settings) ----
export interface Settings {
  theme: 'dark' | 'light' | 'system';
  vim: boolean;
  leader: 'ctrl-space' | 'ctrl-\\';
  sideView: 'grouped' | 'recent' | 'groups' | 'harness';
  /** Order of threads under each sidebar heading. */
  sideSort?: 'updated' | 'created' | 'name';
  /** Which threads the sidebar lists. */
  sideShow?: 'all' | 'needs' | 'running';
  defaultView: ViewKind;
  notify: 'waiting' | 'replies' | 'off';
  vimrc: string;
  /** What a new start shows: the last session's workspaces and layouts, or one empty workspace. */
  launch?: 'restore' | 'empty';
  /** Archive threads with no activity for `archiveDays` (absent: shared/autoArchive's ARCHIVE_DAYS). Off unless true. */
  autoArchive?: boolean;
  archiveDays?: number;
  termFont?: string;
  /** How much of an agent's steps a turn shows (absent: compact). */
  density?: Density;
  termFontSize?: number;
  /** What enter does while a turn runs: queue the message for after it (absent), or steer the turn now.
   *  mod-enter does the other. */
  followUp?: 'queue' | 'steer';
  /** The open file's ⋯ menu: line numbers (on unless false) and word wrap. */
  fileNumbers?: boolean;
  fileWrap?: boolean;
  /** The model and effort last picked in a composer ('claude:opus', 'high'): what a new thread starts on. */
  lastModel?: string;
  lastEffort?: string;
}

export type Density = 'compact' | 'balanced' | 'detailed';

export interface DirEntry { name: string; dir: boolean; hidden?: boolean }

/** A pull request a thread made or pushed to (core/prs.ts), for pages. */
export type PrState = 'open' | 'draft' | 'merged' | 'closed';
export interface PrInfo {
  url: string; repo: string; n: number; title: string; state: PrState;
  checks: { pass: number; fail: number; pending: number };
  updated: number;
  /** The threads it is one of (several threads can work on one PR). */
  threads: string[];
}
