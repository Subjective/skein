// The Pi chat driver: one `pi --mode rpc` per thread while the chat view drives it, on the session ThreadMeta.sessionId
// (Pi starts it under that id, or goes on with it). Pi has no approvals: its tools run without asking. A message sent
// into a running turn is Pi's own `steer`; the queue is Skein's, since Pi's can't be edited or reordered. Going back to
// an earlier message (edit, retry, fork) goes through Skein's extension (pi/rpc.ts EXTENSION).
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { ChatSend } from '../../../shared/api';
import { COMMAND_KIND, type CommandInfo } from '../../../shared/commands';
import { EFFORTS, effortId } from '../../../shared/models';
import { answeredNote, answerWords } from '../../../shared/questions';
import type { ApprovalRequest, Machine, Question, QuestionAnswer, Queued, ThreadEvent, ThreadMeta } from '../../../shared/types';
import type { ChatDriver, ChatHost } from '../../chat';
import { expandLocal } from '../../files';
import { log } from '../../log';
import { imageBlock } from '../agy/driver';
import { QUESTION_OPTIONS } from '../claude/driver';
import { contextLine, deferred, errorKind, Shown, statusRows, Steers, tidy, type ErrorKind } from '../common';
import { QueuedDriver } from '../queue';
import { compactionId, foldEntries, PiFold } from './fold';
import { branch } from './history';
import { piModelId, toEffort, toLevel } from './options';
import { extensionArgs, REWIND, type PiCommand, type PiEntry, type PiEvent, type PiLaunch, type PiModel, type PiRpc, type PiState } from './rpc';

type User = Extract<ThreadEvent, { t: 'user' }>;
interface Asked { req: ApprovalRequest; method: string; timer?: ReturnType<typeof setTimeout> }

export class PiDriver extends QueuedDriver implements ChatDriver {
  private pi: PiRpc | null = null;
  private fold!: PiFold;
  private turnDone = deferred();
  private interrupted = false;
  private live: { model?: string; level?: string } = {};
  private shown = new Shown();
  private steers = new Steers(steers => this.host.update(this.id, { steers }));
  private asked = new Map<string, Asked>();
  /** The last message Pi didn't take (no model, not signed in): it isn't in the session. */
  private refused: User | null = null;
  /** The line that says what Pi is busy with now. */
  private notice: string | null = null;

  constructor(id: string, host: ChatHost, private launch: PiLaunch) { super(id, host); this.turnDone.resolve(); }

  private get m(): Machine { return this.host.machine(this.t.machine); }
  private ev = (e: ThreadEvent, replace = false) => { this.shown.add(e.id); this.host.event(this.id, e, replace); };
  private status(s: ThreadMeta['status']) { if (this.t.status !== s) this.host.update(this.id, { status: s }); }
  private error(text: string, kind: ErrorKind = errorKind(text)) { this.ev({ t: 'error', id: 'e-' + randomUUID(), kind, text: tidy(text, 600) }); this.status('error'); }

  async send(msg: ChatSend): Promise<void> {
    if (msg.sub) throw new Error('Pi has no subagents to send to');
    // (nothing can join a compaction)
    if (this.running && (msg.queue || this.compacting)) { this.setQueue([...this.queue, { id: randomUUID(), text: msg.text, ...(msg.images?.length ? { images: msg.images } : {}) }]); return; }
    const t = this.t, patch: Partial<ThreadMeta> = {};
    if (msg.model && msg.model !== t.model) patch.model = msg.model;
    if (msg.effort && msg.effort !== t.effort) patch.effort = msg.effort;
    if ((!t.title || t.title === 'New thread') && msg.text.trim()) patch.title = tidy(msg.text, 60);
    if (Object.keys(patch).length) this.host.update(this.id, patch);

    let { text, images } = msg;
    if (!(await this.ensure())) return;
    if (msg.rewind || msg.retry) {
      const back = await this.rewind(msg.rewind).catch(e => { this.error((e as Error).message, 'other'); return null; });
      if (!back) return;
      if (msg.retry) ({ text, images } = back);
    }
    await this.apply();
    const compact = /^\/compact(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (compact) return this.compact(compact[1]?.trim());

    let blocks: ReturnType<typeof imageBlock>[];
    try { blocks = (images ?? []).map(imageBlock); }
    catch (e) { this.error(`Could not attach the image: ${(e as Error).message}`, 'other'); return; }
    const body = { message: text, ...(blocks.length ? { images: blocks } : {}) };
    // a turn you start resumes a paused queue
    if (this.t.queuePaused) this.setQueue(this.queue, false);
    if (this.running) {
      // it waits above the composer until Pi reads it (onUser). One of Pi's own commands runs now
      const m: Queued = { id: randomUUID(), text, ...(images?.length ? { images } : {}) };
      this.steers.add(m);
      const r = await this.pi!.request<{ disposition?: string }>('prompt', { ...body, streamingBehavior: 'steer' }).catch(e => { this.error((e as Error).message); return { disposition: 'handled' }; });
      if (r?.disposition === 'handled') this.steers.take(m.id);
      return;
    }
    this.begin();
    try {
      const r = await this.pi!.request<{ disposition?: string }>('prompt', body);
      this.refused = null;
      // an extension's command: it ran, and no turn follows unless it starts one (agent_start)
      if (r?.disposition === 'handled') this.finish(false);
    } catch (e) {
      if (!this.running) return;   // Pi stopped: onExit said so
      this.refused = { t: 'user', id: 'u-' + randomUUID(), text, ...(images?.length ? { images } : {}), at: Date.now() };
      this.ev(this.refused);
      this.error((e as Error).message);
      this.finish(true);
    }
  }

  private begin() {
    if (this.running) return;
    this.running = true; this.interrupted = false; this.turnDone = deferred();
    this.status('running');
  }

  /** Pi has nothing more to do. */
  private finish(failed: boolean) {
    if (!this.running) return;
    const stopped = failed || this.interrupted;
    this.running = false;
    this.endNotice();
    for (const id of [...this.asked.keys()]) this.settle(id, null);
    // a steer Pi never read (the turn was stopped): what you wrote isn't lost
    const unread = this.steers.clear();
    if (unread.length) this.setQueue([...unread, ...this.queue], stopped);
    this.host.update(this.id, { status: failed && !this.interrupted ? 'error' : 'idle', updatedAt: Date.now() });
    void this.context();
    this.turnDone.resolve();
    if (this.queue.length && stopped) this.setQueue(this.queue, true); else this.nextQueued();
  }

  async interrupt(): Promise<void> {
    if (!this.running || !this.pi) return;
    this.interrupted = true;
    for (const id of [...this.asked.keys()]) this.settle(id, null);
    // Pi goes on with the messages it holds after an abort, so it lets go of them first
    await this.pi.request('clear_queue').catch(() => {});
    await this.pi.request('abort').catch(e => log('pi', 'abort', e));
  }

  async release(): Promise<void> {
    while (this.running) await this.turnDone.promise;
    await this.stop();
  }
  /** The chat opened a thread with no context count: ask Pi, and let it go again unless a message went out meanwhile. */
  async open(): Promise<void> {
    if (this.pi || this.starting) return;
    if (!(await this.ensure(true))) return;
    await this.context();
    if (!this.used) await this.stop();
  }
  /** A fork gets its session now, so both views and the history have the turns it carries over. */
  async prepare(): Promise<void> { if (await this.ensure()) await this.stop(); }

  // ---- the process ----

  private starting: Promise<boolean> | null = null;
  private closing = false;
  /** Something other than open() asked for the process. */
  private used = false;

  private async ensure(peek = false): Promise<boolean> {
    if (!peek) this.used = true;
    while (this.starting) await this.starting;
    if (this.pi) return true;
    const s = this.starting = this.start(peek).finally(() => { this.starting = null; });
    return s;
  }

  private async start(peek: boolean): Promise<boolean> {
    const t = this.t, m = this.m;
    const fail = (text: string, kind?: ErrorKind) => { if (!peek) this.error(text, kind); else log('pi', 'open', text); return false; };
    if (!m.ssh && !existsSync(expandLocal(t.dir))) return fail(`The folder ${t.dir} does not exist on this computer.`, 'other');
    const id = t.sessionId ?? randomUUID();
    const args = [...await extensionArgs(m, await this.host.skein?.(this.id)), '--session-id', id];
    // a fork has no session of its own until Pi has made it
    const parent = t.parent && !t.sessionId ? this.host.thread(t.parent.id).sessionId : undefined;
    let pi: PiRpc | undefined;
    try {
      pi = this.launch(m, t.dir, [...args, ...(parent ? ['--fork', parent] : [])]);
      this.fold = new PiFold(this.ev, t.dir);
      pi.onEvent = e => this.onEvent(e);
      const p = this.pi = pi;
      pi.onExit = why => { if (this.pi === p) this.onExit(why); };
      this.took(await pi.request<PiState>('get_state'));
      if (parent) await this.cutFork();
      if (!t.sessionId) this.host.update(this.id, { sessionId: id });
      return true;
    } catch (e) {
      this.pi = null;
      void pi?.close();
      const text = (e as Error).message, kind = errorKind(text, (e as { code?: string }).code);
      return fail(kind === 'missing' ? text : `Pi did not start: ${text}`, kind);
    }
  }

  private async stop() {
    while (this.starting) await this.starting;
    const pi = this.pi; if (!pi) return;
    this.closing = true;
    this.host.closing?.(this.id, true);
    await pi.close();
    this.closing = false; this.used = false;
    this.host.closing?.(this.id, false);
  }

  private onExit(why: string) {
    this.pi = null;
    if (this.closing) { this.finish(false); return; }
    for (const id of [...this.asked.keys()]) this.settle(id, null);
    if (!this.running) return;
    this.fold.settle();
    const kind = errorKind(why);
    this.error(`Pi stopped: ${why}`, kind === 'other' ? 'crash' : kind);
    this.finish(true);
  }

  /** What the session runs. A thread with no model of its own takes Pi's, so the picker shows what really runs. */
  private took(s: PiState) {
    this.live = { model: s.model && piModelId(s.model), level: s.thinkingLevel };
    const t = this.t, patch: Partial<ThreadMeta> = {};
    if (!t.model && this.live.model) patch.model = this.live.model;
    if (!t.effort && this.live.level && s.model?.reasoning) patch.effort = toEffort(this.live.level);
    if (Object.keys(patch).length) this.host.update(this.id, patch);
  }

  /** The thread's model and thinking level, where the session runs others. */
  private async apply() {
    const pi = this.pi!, { model, effort } = this.t;
    if (model && model !== this.live.model) {
      try {
        const def = (await pi.request<{ models: PiModel[] }>('get_available_models')).models.find(m => piModelId(m) === model || m.name === model);
        if (!def) throw new Error(`it has no model ${model}`);
        await pi.request('set_model', { provider: def.provider, modelId: def.id });
        this.live.model = model;
      }
      catch (e) { this.ev({ t: 'notice', id: 'n-' + randomUUID(), text: `Pi kept its model: ${tidy((e as Error).message, 160)}` }); }
      // Pi fits the level to the new model
      this.live.level = undefined;
    }
    const level = effort && toLevel(effortId(effort)!);
    if (level && level !== this.live.level) await pi.request('set_thinking_level', { level }).then(() => { this.live.level = level; }, e => log('pi', 'level', e));
  }

  private async context() {
    const s = await this.pi?.request<{ contextUsage?: { tokens: number | null; contextWindow: number } }>('get_session_stats').catch(() => null), c = s?.contextUsage;
    if (c?.tokens != null && c.contextWindow) this.host.update(this.id, { ctx: Math.min(100, Math.round((c.tokens / c.contextWindow) * 100)), ctxTokens: { used: c.tokens, max: c.contextWindow } });
  }

  async info(cmd: string): Promise<CommandInfo> {
    const name = /^\/([\w-]+)/.exec(cmd.trim())?.[1] ?? '';
    if (COMMAND_KIND.pi[name] !== 'info') throw new Error(`/${name} isn't an info command`);
    if (!(await this.ensure())) throw new Error('Pi did not start');
    await this.context();
    if (name === 'context') return { title: 'Context' };
    const t = this.t;
    return { title: 'Status', rows: statusRows([
      ['Model', t.model], ['Effort', EFFORTS.find(x => x.id === effortId(t.effort))?.label], ['Permissions', 'None: Pi runs its tools without asking'],
      ['Folder', t.dir], ['Session', t.sessionId], ['Context', contextLine(t.ctxTokens)],
    ]) };
  }

  private async compact(instructions?: string) {
    if (this.running) { this.setQueue([...this.queue, { id: randomUUID(), text: '/compact' + (instructions ? ' ' + instructions : '') }]); return; }
    this.begin();
    this.compacting = true;
    // how it went comes as events (compaction_start, compaction_end), but for a refusal before it started
    await this.pi!.request('compact', instructions ? { customInstructions: instructions } : {})
      .catch(e => { if (!this.compactionSaid) this.ev({ t: 'notice', id: 'n-' + randomUUID(), text: `Couldn't compact context: ${tidy((e as Error).message, 160)}` }); });
    this.compacting = this.compactionSaid = false;
    this.finish(false);
  }
  private compacting = false;
  private compactionSaid = false;

  // ---- going back ----

  /** The session's current branch as events, and where each of your messages is in it. */
  private async record() {
    const { entries, leafId } = await this.pi!.request<{ entries: PiEntry[]; leafId: string | null }>('get_entries');
    const leaf = entries.findIndex(e => e.id === leafId);
    return foldEntries(leafId ? branch(entries.slice(0, leaf + 1)) : [], this.t.dir);
  }
  private async goBack(entry: string) {
    const { commands } = await this.pi!.request<{ commands: PiCommand[] }>('get_commands');
    if (!commands.some(c => c.name === REWIND)) throw new Error("Pi didn't load Skein's extension, so it can't go back to an earlier message.");
    await this.pi!.request('prompt', { message: `/${REWIND} ${entry}` });
    if ([...(await this.record()).fold.entryOf.values()].includes(entry)) throw new Error("Pi couldn't go back to that message.");
  }
  /** Back to before one of your messages (the last, for a retry), which leaves the chat with all after it. */
  private async rewind(id?: string): Promise<User | null> {
    this.steers.clear();
    if (this.running) { await this.interrupt(); await this.turnDone.promise; }
    const { events, fold } = await this.record();
    const user = (id ? events.find(e => e.id === id) : this.refused ?? events.findLast(e => e.t === 'user')) ?? (id && id === this.refused?.id ? this.refused : null);
    if (user?.t !== 'user') { if (id) throw new Error('That message is not in the Pi session.'); return null; }
    const entry = fold.entryOf.get(user.id);
    if (entry) await this.goBack(entry);
    this.host.drop?.(this.id, this.shown.rewind(user.id, events, events.indexOf(user)));
    this.fold = new PiFold(this.ev, this.t.dir);
    this.refused = null;
    return user;
  }
  /** A new fork holds its parent's whole branch: back to the end of the turn it was made at. */
  private async cutFork() {
    const parent = this.t.parent!, { events, fold } = await this.record();
    const at = parent.at ? events.findIndex(e => e.id === parent.at) : -1;
    const next = at < 0 ? undefined : events.slice(at + 1).find(e => e.t === 'user');
    if (next) await this.goBack(fold.entryOf.get(next.id)!);
  }

  // ---- what Pi says ----

  private onEvent(e: PiEvent) {
    // between turns Pi still writes (an extension's): that is this driver's
    if (!this.running) this.host.own?.(this.id);
    switch (e.type) {
      case 'agent_start': this.begin(); return;   // an extension can start a turn too
      case 'message_start': if (e.message) this.fold.start(e.message); return;
      case 'message_update': if (e.assistantMessageEvent) this.fold.stream(e.assistantMessageEvent); return;
      case 'message_end':
        if (e.message?.role === 'user') this.steers.takeFirst();
        // a tool's result comes with tool_execution_end, which also says how long it took
        if (e.message && e.message.role !== 'toolResult') this.fold.message(e.message, Date.now());
        return;
      case 'turn_end': void this.context(); return;
      case 'tool_execution_start': this.fold.toolStart(e.toolCallId!); return;
      case 'tool_execution_update': this.fold.toolUpdate(e.toolCallId!, e.partialResult); return;
      case 'tool_execution_end': this.fold.toolEnd(e.toolCallId!, e.result, !!e.isError, e.durationMs, e.toolName); return;
      case 'agent_settled': {
        const failed = this.fold.failed;
        this.fold.settle(this.interrupted || !!e.aborted, Date.now());
        this.finish(failed);
        return;
      }
      case 'compaction_start': this.compactionSaid = true; this.startNotice('Compacting context'); return;
      case 'compaction_end':
        this.endNotice();
        if (e.result) this.fold.notice(compactionId(e.result.firstKeptEntryId), 'Context compacted');
        else if (!e.aborted) this.fold.notice('n-' + randomUUID(), `Couldn't compact context: ${tidy(e.errorMessage ?? 'Pi gave no reason', 160)}`);
        return;
      case 'auto_retry_start': this.startNotice(`${tidy(e.errorMessage ?? 'The model failed', 160)}. Trying again (${e.attempt} of ${e.maxAttempts})`); return;
      case 'auto_retry_end': this.endNotice(); return;
      case 'session_info_changed': if (e.name && !this.t.named) this.host.update(this.id, { title: tidy(e.name, 80) }); return;
      case 'extension_error': log('pi', 'extension', e.error); return;
      case 'extension_ui_request': this.onAsk(e); return;
      default: return;
    }
  }

  /** A line that says what is happening, gone when it has. */
  private startNotice(text: string) { this.endNotice(); this.notice = 'n-' + randomUUID(); this.ev({ t: 'notice', id: this.notice, text, live: true }); }
  private endNotice() { if (this.notice) this.host.drop?.(this.id, [this.notice]); this.notice = null; }

  /** A dialog one of your Pi extensions opens: it waits for an answer, so it is the thread's question. */
  private onAsk(e: PiEvent) {
    const id = e.id!, title = e.title ?? '';
    if (e.method === 'notify') { const text = (e as { message?: unknown }).message; if (typeof text === 'string') this.ev({ t: 'notice', id: 'n-' + id, text: tidy(text, 600) }); return; }
    if (!['select', 'confirm', 'input', 'editor'].includes(e.method ?? '')) return;   // Pi's status line and widgets
    const detail = (e as { message?: unknown }).message;
    const q: Question = {
      id, text: [title, typeof detail === 'string' ? detail : '', e.prefill].filter(Boolean).join('\n\n'),
      options: (e.method === 'confirm' ? ['Yes', 'No'] : e.options ?? []).map(label => ({ label })), ...(e.method === 'input' || e.method === 'editor' ? { other: true } : {}),
    };
    const req: ApprovalRequest = { requestId: id, kind: 'question', title, body: '', questions: [q], options: QUESTION_OPTIONS };
    // Pi answers for you once its time is up
    this.asked.set(id, { req, method: e.method!, ...(e.timeout ? { timer: setTimeout(() => this.settle(id, null), e.timeout) } : {}) });
    this.ev({ t: 'approval', id: 'ap-' + id, request: req });
    this.status('wait');
  }
  async answer(requestId: string, optionId: string, answers?: QuestionAnswer[]): Promise<void> { this.settle(requestId, optionId === 'answers' ? answers?.[0] ?? null : null); }
  private settle(id: string, a: QuestionAnswer) {
    const p = this.asked.get(id); if (!p) return;
    this.asked.delete(id);
    clearTimeout(p.timer);
    const q = p.req.questions![0], words = answerWords(q, a ?? undefined);
    this.pi?.reply(id, !words ? { cancelled: true } : p.method === 'confirm' ? { confirmed: words[0] === 'Yes' } : { value: words.join(', ') });
    this.ev({ t: 'notice', id: 'ap-' + id, ...answeredNote([q], [a]) }, true);
    if (!this.asked.size) this.status(this.running ? 'running' : 'idle');
  }
}
