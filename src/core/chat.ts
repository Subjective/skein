// Chat drivers: one per thread while its chat view drives it.
//   Claude Code: the Agent SDK (spawnClaudeCodeProcess runs the CLI over ssh for remote machines).
//   Codex: `codex app-server` over JSON-RPC (stdio, or over ssh), shared with the TUI through `codex --remote`.
// This file is the seam; the adapters live in ./harness/ (createHarnesses in ./harness/index.ts).
import type { ChatSend } from '../shared/api';
import type { CommandInfo, HarnessCommands, McpAction, McpDone } from '../shared/commands';
import type { HarnessOptions } from '../shared/models';
import type { Harness, Machine, QuestionAnswer, SubHistory, TaskOutput, ThreadEvent, ThreadMeta, ViewKind } from '../shared/types';
import type { Found } from './discover';

export interface ChatDriver {
  send(msg: ChatSend): Promise<void>;
  interrupt(): Promise<void>;
  /** `answers`: a question request's, one per question (shared/api chat.answer). */
  answer(requestId: string, optionId: string, answers?: QuestionAnswer[]): Promise<void>;
  /** Stop driving (handoff to the terminal). Resolves when the harness process has let go of the session. */
  release(): Promise<void>;
  /** The queue (ThreadMeta.queue, filled by send with `queue`): send one now (into the running turn, else as the
   *  next turn), drop or rewrite one, reorder them, or start the next after a stop paused it. */
  steerQueued(id: string): Promise<void>;
  dropQueued(id: string): Promise<void>;
  /** New text, and new images when given (else it keeps its own). */
  editQueued(id: string, text: string, images?: string[]): Promise<void>;
  orderQueue(ids: string[]): Promise<void>;
  resumeQueue(): Promise<void>;
  /** Hold one while it is being edited (null lets it go): it is never sent while held, and when it reaches the head
   *  the queue waits for it. */
  holdQueued(id: string | null): Promise<void>;
  /** An info command (shared/commands COMMAND_KIND): its answer, for the popup over the composer. Nothing goes in
   *  the transcript. */
  info?(cmd: string): Promise<CommandInfo>;
  /** /mcp's actions on one server (McpServer.can). */
  mcp?(server: string, action: McpAction): Promise<McpDone>;
  /** Background processes (ThreadMeta.tasks): stop one, clear an ended one, read the end of its output. A harness
   *  without them leaves these out. */
  stopTask?(id: string): Promise<void>;
  dismissTask?(id: string): Promise<void>;
  taskOutput?(id: string): Promise<TaskOutput>;
  /** The thread's permission mode changed (ThreadMeta.perm): switch the live session to it now, in a running turn
   *  too, where the harness can. */
  modeChanged?(): Promise<void>;
  /** The chat view opened a thread with no context count yet: load what the harness reports before a turn. Says
   *  nothing in the chat when the harness can't be reached. */
  open?(): Promise<void>;
}

export interface ChatHost {
  machine(id: string): Machine;
  thread(id: string): ThreadMeta;
  update(id: string, patch: Partial<ThreadMeta>): void;
  event(thread: string, e: ThreadEvent, replace?: boolean): void;
  /** The driver's process is closing (on) or has closed (off). Claude Code writes its last lines to the transcript
   *  as it exits: those are the driver's own, not another writer's. */
  closing?(id: string, on: boolean): void;
  /** The driver's process reported something while no turn of the chat's runs (a background process ended, and
   *  Claude Code starts a turn of its own to say so): what it writes next is the driver's, not another writer's. */
  own?(id: string): void;
  /** Take these events out of the chat: the thread was rewound before them (edit and resend, retry). */
  drop?(thread: string, ids: string[]): void;
  /** The Skein MCP's URL for the thread's session, as its machine reaches it (null: it can't be reached, the session
   *  starts without it). */
  skein?(thread: string): Promise<string | null>;
}

export interface Harnesses {
  history(t: ThreadMeta, m: Machine): Promise<ThreadEvent[]>;
  /** A subagent's turns: the `sub` event's id and, when known, the harness's id for it (ThreadEvent 'sub'.agent). */
  subHistory?(t: ThreadMeta, m: Machine, sub: { id: string; agent?: string }): Promise<SubHistory>;
  driver(t: ThreadMeta, host: ChatHost): ChatDriver;
  /** Call right after creating a thread, whichever view opens it. Codex: creates (or forks) the Codex thread
   *  so ThreadMeta.sessionId is known before the terminal or chat uses it. Returns the updated meta. */
  start?(t: ThreadMeta, host: ChatHost): Promise<ThreadMeta>;
  /** How the terminal view joins the session the chat view drives: Codex TUI args (`codex ...args`) and env
   *  for a local thread, attached to the same app-server. null: run the TUI on its own (`codex resume <id>`). */
  attach?(t: ThreadMeta): Promise<{ args: string[]; env: Record<string, string> } | null>;
  /** Drop whatever is kept for this thread (it moved): the next driver or attach starts from its record. */
  forget?(threadId: string): void;
  /** End the servers kept for a machine (it is being removed). */
  forgetMachine?(machineId: string): void;
  /** What the harness offers on the machine (models, effort levels, permission modes), asked from the harness
   *  and cached; the bundled lists (shared/models.ts) with the reason when it can't be asked. */
  options?(m: Machine, h: Harness): Promise<HarnessOptions>;
  /** What the harness offers in the / menu in that folder (commands, skills), asked and cached like options. */
  commands?(m: Machine, h: Harness, dir: string): Promise<HarnessCommands>;
  /** The sessions both harnesses have on the machine, newest first, at most `limit` each, as the harnesses list
   *  and title them (core/discover). A harness that can't be asked there adds none. */
  sessions?(m: Machine, limit: number): Promise<Found[]>;
  dispose?(): void;
}

/** Placeholder until the chat workstream lands: history is empty and sending explains why. */
export const unimplemented: Harnesses = {
  history: async () => [],
  driver: (t, host) => ({
    send: async () => host.event(t.id, { t: 'error', id: 'e-' + Date.now(), kind: 'other', text: 'The chat view is not wired to the harness yet. Use the terminal view (ldr t).' }),
    interrupt: async () => {},
    answer: async () => {},
    release: async () => {},
    steerQueued: async () => {}, dropQueued: async () => {}, editQueued: async () => {}, orderQueue: async () => {}, resumeQueue: async () => {}, holdQueued: async () => {},
  }),
};

export type { ViewKind };
