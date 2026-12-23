import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { ThreadEvent, ThreadMeta } from '../../../shared/types';
import { fakeHost, tick, until } from '../test/fakes';
import { PiDriver } from './driver';
import { foldEntries, promptText } from './fold';
import { branch, piContextUsed, piFound, piSessionOf, piSlug, piTurnState } from './history';
import { levelsOf, piCommands, piOptions } from './options';
import { PiRpc, REWIND, type PiEntry, type PiMessage } from './rpc';

vi.mock('./rpc', async real => ({ ...await real<typeof import('./rpc')>(), extensionArgs: async () => ['-e', 'skein.ts'] }));

// Shapes copied from Pi 1.11 (`pi --mode rpc` and its session files, 2026-12-22), trimmed.
const user = (text: string, timestamp: number): PiMessage => ({ role: 'user', content: [{ type: 'text', text }], timestamp });
const reply = (text: string, timestamp: number, x: Partial<PiMessage> = {}): PiMessage => ({ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', timestamp, usage: { totalTokens: 1200 }, ...x });
const calls = (timestamp: number, ...c: [id: string, name: string, args: Record<string, unknown>][]): PiMessage => ({ role: 'assistant', stopReason: 'toolUse', timestamp, content: c.map(([id, name, args]) => ({ type: 'toolCall', id, name, arguments: args })) });
const result = (toolCallId: string, toolName: string, text: string, timestamp: number, x: Partial<PiMessage> = {}): PiMessage => ({ role: 'toolResult', toolCallId, toolName, content: [{ type: 'text', text }], isError: false, timestamp, ...x });
/** Messages as a session's entries, one after the other. */
const chain = (ms: PiMessage[], from: string | null = null, tag = 'e'): PiEntry[] => ms.map((message, i) => ({ type: 'message', id: `${tag}${i}`, parentId: i ? `${tag}${i - 1}` : from, timestamp: new Date(message.timestamp).toISOString(), message }));
const kinds = (es: ThreadEvent[]) => es.map(e => e.t);

describe('Pi messages as chat events', () => {
  it('shows commands, reads, edits and MCP calls as what they are', () => {
    const { events } = foldEntries(chain([
      user('go', 1000),
      calls(1100, ['1', 'bash', { command: 'npm test' }], ['2', 'read', { path: '/w/app/src/a.ts' }], ['3', 'edit', { path: 'b.ts', edits: [{ oldText: 'a', newText: 'b' }] }], ['4', 'write', { path: 'c.ts', content: 'x\ny\n' }], ['5', 'mcp__skein__list_threads', { scope: 'all' }], ['6', 'edit', { path: 'b.ts', edits: [{ oldText: 'q', newText: 'r' }] }]),
      result('1', 'bash', 'boom\n\nCommand exited with code 2', 1200, { isError: true, durationMs: 1821 }), result('2', 'read', 'text', 1300),
      result('3', 'edit', 'ok', 1400, { details: { patch: '--- b.ts\n+++ b.ts\n@@ -1,1 +1,1 @@\n-a\n+b' } }), result('4', 'write', 'ok', 1500), result('5', 'mcp__skein__list_threads', '[]', 1600),
      result('6', 'edit', 'Could not find the exact text in b.ts.', 1700, { isError: true, details: {} }),
      reply('done', 3000),
    ]), '/w/app');
    expect(events.slice(1)).toMatchObject([
      { t: 'tool', name: 'Bash', kind: 'command', arg: 'npm test', out: 'boom', exit: 2, ms: 1821, status: 'failed' },
      { t: 'tool', name: 'Read', kind: 'read', arg: 'src/a.ts', status: 'done' },
      { t: 'edit', path: 'b.ts', add: 1, del: 1, status: 'done' },
      { t: 'edit', path: 'c.ts', add: 2, del: 0, status: 'done' },
      { t: 'tool', kind: 'mcp', status: 'done' },
      { t: 'edit', path: 'b.ts', status: 'failed', out: 'Could not find the exact text in b.ts.' },
      { t: 'text', text: 'done' }, { t: 'worked', ms: 2000 },
    ]);
  });
  it('says how a turn ended, and forgets an error Pi got past', () => {
    expect(kinds(foldEntries(chain([user('a', 1), reply('', 2, { stopReason: 'aborted', content: [] })])).events)).toEqual(['user', 'interrupted']);
    expect(foldEntries(chain([user('a', 1), reply('', 2, { stopReason: 'error', errorMessage: '429 rate limit', content: [] })])).events.at(-1)).toMatchObject({ t: 'error', text: '429 rate limit' });
    expect(kinds(foldEntries(chain([user('a', 1), reply('', 2, { stopReason: 'error', errorMessage: '529', content: [] }), reply('ok', 3)])).events)).toEqual(['user', 'text']);
  });
  it('tells a message read during a turn from one that starts the next', () => {
    const { events } = foldEntries(chain([user('a', 1), calls(2, ['1', 'bash', { command: 'x' }]), result('1', 'bash', '', 3), user('steer', 4), reply('ok', 5), user('next', 6)]));
    expect(events.filter(e => e.t === 'user')).toMatchObject([{ text: 'a' }, { text: 'steer', steer: true }, { text: 'next' }]);
    expect(events.filter(e => e.t === 'user')[2]).not.toHaveProperty('steer');
  });
  it('shows a skill as you typed it', () => {
    expect(promptText(user('<skill name="tidy" location="/s/SKILL.md">\nLong text\n</skill>\n\nthe tests', 1))).toBe('/skill:tidy the tests');
    expect(promptText(user('plain', 1))).toBe('plain');
  });
});

describe('Pi session files', () => {
  const head = { type: 'session', version: 3, id: 'abc', timestamp: '2026-12-23T03:00:00.000Z', cwd: '/w/app' } as PiEntry;
  const old = chain([user('one', 1), reply('1', 2), user('two', 3), reply('2', 4)]), edited = chain([user('two again', 5), reply('2b', 6)], 'e1', 'f');
  it('follows the branch the session is on', () => {
    expect(foldEntries(branch([head, ...old, ...edited])).events.filter(e => e.t === 'user').map(e => (e as { text: string }).text)).toEqual(['one', 'two again']);
  });
  it('names a folder’s sessions and a file’s session as Pi does', () => {
    expect(piSlug('/home/me/my.app')).toBe('--home-me-my.app--');
    expect(piSlug('C:\\Users\\me\\app')).toBe('--C--Users-me-app--');
    expect(piSessionOf('2026-12-23T03-44-06-083Z_11111111-2222-4333-8444-555555555555.jsonl')).toBe('11111111-2222-4333-8444-555555555555');
    expect(piSessionOf('11111111-2222-4333-8444-555555555555.jsonl')).toBeUndefined();
  });
  it('finds a session’s folder and title: its name, else its first message', () => {
    const text = [head, ...old].map(e => JSON.stringify(e)).join('\n');
    expect(piFound(text, 7)).toEqual({ harness: 'pi', sessionId: 'abc', dir: '/w/app', title: 'one', updatedAt: 7, createdAt: Date.parse('2026-12-23T03:00:00.000Z') });
    expect(piFound(`${text}\n${JSON.stringify({ type: 'session_info', id: 'n', parentId: 'e3', name: 'Named' })}`, 7)?.title).toBe('Named');
    expect(piFound('{"type":"message"}', 7)).toBeNull();
  });
  it('knows a running turn, and how full the context is', () => {
    expect(piTurnState(old)).toBe('idle');
    expect(piTurnState(old.slice(0, 3))).toBe('running');
    expect(piTurnState(chain([user('a', 1), calls(2, ['1', 'bash', {}])]))).toBe('running');
    const text = old.map(e => JSON.stringify(e)).join('\n');
    expect(piContextUsed(text)).toBe(1200);
    expect(piContextUsed(`${text}\n${JSON.stringify({ type: 'compaction', id: 'c', parentId: 'e3', summary: 's' })}`)).toBeNull();
  });
});

describe('what Pi offers', () => {
  it('lists models with their thinking levels, the current one first', () => {
    const plain = { id: 'm1', name: 'Plain', provider: 'a' }, deep = { id: 'm2:8b', name: 'Deep', provider: 'b', reasoning: true, thinkingLevelMap: { minimal: null, xhigh: 'xhigh' } };
    expect(levelsOf(plain)).toEqual([]);
    expect(piOptions([plain, deep], { sessionId: 's', model: deep, thinkingLevel: 'off' })).toMatchObject({ source: 'harness', perms: [], models: [
      { id: 'b/m2:8b', label: 'Deep', hint: 'b', efforts: ['none', 'low', 'medium', 'high', 'xhigh'], effort: 'none', isDefault: true }, { id: 'a/m1', efforts: [] },
    ] });
  });
  it('lists extensions’ commands with Pi’s own, prompts and skills apart, and not Skein’s', () => {
    const c = piCommands([{ name: REWIND, source: 'extension' }, { name: 'mcp', source: 'extension' }, { name: 'skill:tidy', description: 'Tidy', source: 'skill' }]);
    expect(c.commands.map(x => x.name)).toContain('mcp');
    expect(c.commands.map(x => x.name)).toContain('compact');
    expect(c.commands.map(x => x.name)).not.toContain(REWIND);
    expect(c.skills).toMatchObject([{ cmd: '/skill:tidy', hint: 'Tidy' }]);
  });
});

/** A Pi that answers what the driver asks and otherwise does as the test says. */
class FakePi {
  proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  sent: Record<string, unknown>[] = [];
  entries: PiEntry[] = [];
  answers: Record<string, (o: Record<string, unknown>) => unknown> = {};
  constructor(readonly args: string[]) {
    let buf = '';
    this.proc.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { this.took(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    this.proc.stdin.on('end', () => this.proc.emit('close', 0));
  }
  private took(o: Record<string, unknown>) {
    this.sent.push(o);
    if (o.type === 'extension_ui_response') return;
    const model = { id: 'm1', provider: 'a' };
    const base: Record<string, unknown> = { get_state: { sessionId: 's', model, thinkingLevel: 'off' }, get_available_models: { models: [model, { id: 'm2', provider: 'a', reasoning: true }] }, get_commands: { commands: [{ name: REWIND, source: 'extension' }] }, get_entries: { entries: this.entries, leafId: this.entries.at(-1)?.id ?? null } };
    try { const f = this.answers[o.type as string]; this.say({ type: 'response', id: o.id, success: true, data: f ? f(o) : base[o.type as string] }); }
    catch (e) { this.say({ type: 'response', id: o.id, success: false, error: (e as Error).message }); }
  }
  say(...es: object[]) { for (const e of es) this.proc.stdout.write(JSON.stringify(e) + '\n'); }
  message(m: PiMessage) { this.say({ type: 'message_start', message: m }, { type: 'message_end', message: m }); }
  of(type: string) { return this.sent.filter(o => o.type === type); }
}

function setup(t: Partial<ThreadMeta> = {}, init?: (p: FakePi) => void) {
  const pis: FakePi[] = [];
  const h = fakeHost([{ id: 't', harness: 'pi', sessionId: 's', ...t }], { has: ['pi'] });
  const d = new PiDriver('t', h.host, (_m, _dir, args) => { const p = new FakePi(args); init?.(p); pis.push(p); return new PiRpc(p.proc as never); });
  return { ...h, d, pis, pi: () => pis.at(-1)!, t: () => h.thread('t') };
}

describe('PiDriver', () => {
  it('runs on the thread’s session and streams a turn; ids don’t change when a message is done', async () => {
    const s = setup();
    await s.d.send({ text: 'hello' });
    expect(s.pi().args).toEqual(['-e', 'skein.ts', '--session-id', 's']);
    expect(s.pi().of('prompt')).toMatchObject([{ message: 'hello' }]);
    expect(s.t()).toMatchObject({ status: 'running', model: 'a/m1' });
    s.pi().say({ type: 'agent_start' });
    s.pi().message(user('hello', 10));
    s.pi().say({ type: 'message_start', message: { role: 'assistant', content: [], timestamp: 20 } }, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hi' } });
    await until(() => s.view().some(e => e.t === 'text' && !!e.streaming));
    s.pi().say({ type: 'message_end', message: reply('Hi there', 20) }, { type: 'agent_settled' });
    await until(() => s.t().status === 'idle');
    expect(s.view().filter(e => e.t !== 'worked')).toMatchObject([{ t: 'user', id: 'u-10', text: 'hello' }, { t: 'text', id: 'a-20:0', text: 'Hi there' }]);
  });

  it('steers into a running turn, shown once Pi reads it, and queues the rest itself', async () => {
    const s = setup();
    await s.d.send({ text: 'go' });
    s.pi().message(user('go', 10));
    s.pi().say({ type: 'message_end', message: calls(20, ['1', 'bash', { command: 'x' }]) });
    await s.d.send({ text: 'also this' });
    await s.d.send({ text: 'later', queue: true });
    expect(s.pi().of('prompt')[1]).toMatchObject({ message: 'also this', streamingBehavior: 'steer' });
    expect(s.pi().of('prompt')).toHaveLength(2);
    expect(s.t()).toMatchObject({ steers: [{ text: 'also this' }], queue: [{ text: 'later' }] });
    s.pi().message(user('also this', 30));
    await until(() => !s.t().steers?.length);
    expect(s.view().at(-1)).toMatchObject({ t: 'user', text: 'also this', steer: true });
    s.pi().say({ type: 'message_end', message: reply('ok', 40) }, { type: 'agent_settled' });
    await until(() => s.pi().of('prompt').length === 3);
    expect(s.pi().of('prompt')[2]).toMatchObject({ message: 'later' });
    expect(s.t().queue ?? []).toEqual([]);
  });

  it('stops: Pi lets go of what it holds first, and unread messages go back to a paused queue', async () => {
    const s = setup();
    await s.d.send({ text: 'go' });
    s.pi().message(user('go', 10));
    await s.d.send({ text: 'unread' });
    await s.d.interrupt();
    expect(s.pi().sent.slice(-2).map(o => o.type)).toEqual(['clear_queue', 'abort']);
    s.pi().say({ type: 'message_end', message: reply('', 20, { stopReason: 'aborted', content: [] }) }, { type: 'agent_settled' });
    await until(() => s.t().status === 'idle');
    expect(s.view().some(e => e.t === 'interrupted')).toBe(true);
    expect(s.t()).toMatchObject({ queue: [{ text: 'unread' }], queuePaused: true });
    expect(s.pi().of('prompt')).toHaveLength(2);
  });

  it('sets the model and thinking level the thread asks for, once', async () => {
    const s = setup({ model: 'a/m2', effort: 'high' });
    await s.d.send({ text: 'one' });
    expect(s.pi().of('set_model')).toMatchObject([{ provider: 'a', modelId: 'm2' }]);
    expect(s.pi().of('set_thinking_level')).toMatchObject([{ level: 'high' }]);
    s.pi().say({ type: 'agent_settled' });
    await until(() => s.t().status === 'idle');
    await s.d.send({ text: 'two' });
    expect(s.pi().of('set_model')).toHaveLength(1);
  });

  it('keeps a message Pi refuses in the chat, with why, and sends it again on a retry', async () => {
    let ok = false;
    const s = setup({}, pi => { pi.answers.prompt = () => { if (!ok) throw new Error('No API key for provider a'); }; });
    await s.d.send({ text: 'hello' });
    expect(s.t().status).toBe('error');
    expect(s.view()).toMatchObject([{ t: 'user', text: 'hello' }, { t: 'error', text: expect.stringContaining('No API key') }]);
    ok = true;
    await s.d.send({ text: '', retry: true });
    expect(s.pi().of('prompt').at(-1)).toMatchObject({ message: 'hello' });
    expect(s.t().status).toBe('running');
  });

  it('edits an earlier message by going back to before it in the same session', async () => {
    const s = setup({}, pi => {
      pi.entries = chain([user('one', 1), reply('1', 2), user('two', 3), reply('2', 4)]);
      pi.answers.prompt = o => { if (String(o.message).startsWith('/' + REWIND)) pi.entries = [...pi.entries, { type: 'custom', id: 'c', parentId: 'e1' }]; };
    });
    await s.d.send({ text: 'two again', rewind: 'u-3' });
    expect(s.pi().of('prompt').map(o => o.message)).toEqual([`/${REWIND} e2`, 'two again']);
  });

  it('gives a fork a session of its own, cut at the reply it was made at', async () => {
    const h = fakeHost([{ id: 'p', harness: 'pi', sessionId: 'parent' }, { id: 't', harness: 'pi', parent: { id: 'p', at: 'a-2:0' } as ThreadMeta['parent'] }], { has: ['pi'] });
    let pi!: FakePi;
    const d = new PiDriver('t', h.host, (_m, _dir, args) => {
      pi = new FakePi(args); pi.entries = chain([user('one', 1), reply('1', 2), user('two', 3), reply('2', 4)]);
      pi.answers.prompt = () => { pi.entries = [...pi.entries, { type: 'custom', id: 'c', parentId: 'e1' }]; };
      return new PiRpc(pi.proc as never);
    });
    await d.prepare();
    expect(pi.args.slice(-2)).toEqual(['--fork', 'parent']);
    expect(pi.of('prompt')).toMatchObject([{ message: `/${REWIND} e2` }]);
    expect(h.thread('t').sessionId).toBe(pi.args[pi.args.indexOf('--session-id') + 1]);
  });

  it('asks what an extension asks, and gives Pi the answer', async () => {
    const s = setup();
    await s.d.send({ text: 'go' });
    s.pi().say({ type: 'extension_ui_request', id: 'q1', method: 'select', title: 'Deploy where?', options: ['staging', 'prod'] });
    await until(() => s.t().status === 'wait');
    const ap = s.view().find(e => e.t === 'approval') as Extract<ThreadEvent, { t: 'approval' }>;
    expect(ap.request).toMatchObject({ kind: 'question', questions: [{ text: 'Deploy where?', options: [{ label: 'staging' }, { label: 'prod' }] }] });
    await s.d.answer('q1', 'answers', [{ picks: [1] }]);
    await tick(5);
    expect(s.pi().of('extension_ui_response')).toEqual([{ type: 'extension_ui_response', id: 'q1', value: 'prod' }]);
    expect(s.t().status).toBe('running');
  });

  it('says so when Pi stops in the middle of a turn, and starts it again for the next message', async () => {
    const s = setup();
    await s.d.send({ text: 'go' });
    s.pi().proc.stderr.write('out of memory\n');
    await tick(5);
    s.pi().proc.emit('close', 1);
    expect(s.t().status).toBe('error');
    expect(s.view().at(-1)).toMatchObject({ t: 'error', kind: 'crash', text: expect.stringContaining('out of memory') });
    await s.d.send({ text: 'again' });
    expect(s.pis).toHaveLength(2);
  });

  it('compacts, and shows it', async () => {
    const s = setup({}, pi => { pi.answers.compact = () => pi.say({ type: 'compaction_start' }, { type: 'compaction_end', result: { firstKeptEntryId: 'e2' } }); });
    await s.d.send({ text: '/compact keep the plan' });
    expect(s.pi().of('compact')).toMatchObject([{ customInstructions: 'keep the plan' }]);
    expect(s.view()).toMatchObject([{ t: 'notice', id: 'c-e2', text: 'Context compacted' }]);
    expect(s.t().status).toBe('idle');
  });
});
