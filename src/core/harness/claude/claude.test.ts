import { describe, expect, it } from 'vitest';
import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { fakeHost, tick, until } from '../test/fakes';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Machine, ThreadEvent } from '../../../shared/types';
import { approvalFor, claudeAnswers, ClaudeDriver, contextParts, usageInfo, type QueryFn } from './driver';
import { ClaudeFold, userText } from './fold';
import { createHarnesses } from '..';
import { claudeContextUsed, claudeSubHistory, currentChain, parseClaudeTranscript } from './history';
import { workedMs } from '../../../shared/duration';

const J = (o: object) => JSON.stringify(o);
const asst = (uuid: string, parent: string, msgId: string, block: object, ts = '2026-11-20T10:00:05Z') =>
  J({ type: 'assistant', uuid, parentUuid: parent, timestamp: ts, message: { id: msgId, role: 'assistant', content: [block] } });
const user = (uuid: string, parent: string | null, content: unknown, extra: object = {}, ts = '2026-11-20T10:00:00Z') =>
  J({ type: 'user', uuid, parentUuid: parent, timestamp: ts, message: { role: 'user', content }, ...extra });

const transcript = [
  J({ type: 'summary', summary: 'Fix tests' }),
  user('u1', null, 'Fix the failing test'),
  asst('a1', 'u1', 'm1', { type: 'thinking', thinking: 'Look at the test first.' }),
  asst('a2', 'a1', 'm1', { type: 'text', text: 'Running the tests.' }),
  asst('a3', 'a2', 'm1', { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'npm test' } }),
  user('r1', 'a3', [{ type: 'tool_result', tool_use_id: 'tu1', content: '1 failing', is_error: false }]),
  asst('a4', 'r1', 'm2', { type: 'tool_use', id: 'tu2', name: 'Edit', input: { file_path: '/p/a.ts', old_string: 'a\nb', new_string: 'a\nc\nd' } }),
  user('r2', 'a4', [{ type: 'tool_result', tool_use_id: 'tu2', content: 'ok' }]),
  asst('a5', 'r2', 'm3', { type: 'text', text: 'Fixed.' }, '2026-11-20T10:00:09Z'),
  // An abandoned branch: an older reply that was edited away.
  user('old', 'a5', 'first try', {}, '2026-11-20T10:01:00Z'),
  asst('oldr', 'old', 'm4', { type: 'text', text: 'old answer' }),
  // The current branch: the user edited "first try" into "second try".
  user('u2', 'a5', '<command-name>/compact</command-name><command-args>keep tests</command-args>', {}, '2026-11-20T10:02:00Z'),
  J({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: 'u2' }),
  user('meta', 'c1', 'injected', { isMeta: true }),
  user('u3', 'meta', [{ type: 'text', text: 'Now add a test' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }], {}, '2026-11-20T10:03:00Z'),
  user('int', 'u3', [{ type: 'text', text: '[Request interrupted by user]' }]),
  J({ type: 'last-prompt', leafUuid: 'int' }),
].join('\n');

describe('Claude history', () => {
  it('follows the current branch, not the file order', () => {
    const ids = currentChain(transcript.split('\n').map(l => JSON.parse(l))).map(e => e.uuid);
    expect(ids).toContain('u2');
    expect(ids).not.toContain('old');
    expect(ids).not.toContain('oldr');
  });

  it('a reply that waited on background subagents is timed from your message to its last word', () => {
    // Claude Code ends the turn while its subagents run, then starts one of its own when they report back: each
    // stretch gets a turn_duration. The reply took 4 minutes, not the first stretch's 30s.
    const T = (s: number) => new Date(Date.parse('2026-11-20T10:00:00Z') + s * 1000).toISOString();
    const tx = [
      user('u1', null, 'Research this with two subagents', {}, T(0)),
      asst('a1', 'u1', 'm1', { type: 'tool_use', id: 'tuA', name: 'Agent', input: { subagent_type: 'Explore', description: 'Look around', prompt: 'Look', run_in_background: true } }, T(5)),
      user('r1', 'a1', [{ type: 'tool_result', tool_use_id: 'tuA', content: 'launched' }], {}, T(6)),
      asst('a2', 'r1', 'm2', { type: 'text', text: 'Waiting on the agents.' }, T(30)),
      J({ type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a2', durationMs: 30_000, timestamp: T(30) }),
      user('n1', 'd1', '<task-notification>\n<tool-use-id>tuA</tool-use-id>\n<status>completed</status>\n</task-notification>', {}, T(220)),
      asst('a3', 'n1', 'm3', { type: 'text', text: 'Here is what they found.' }, T(240)),
      J({ type: 'system', subtype: 'turn_duration', uuid: 'd2', parentUuid: 'a3', durationMs: 20_000, timestamp: T(240) }),
    ].join('\n');
    const { events } = parseClaudeTranscript(tx);
    expect(events.filter(e => e.t === 'worked').map(e => e.id)).toEqual(['w-u1', 'w-u1:1']);
    expect(workedMs(events)).toBe(240_000);
    // a last stretch Claude Code didn't record (it was stopped): it runs to its last message
    const cut = parseClaudeTranscript(tx.split('\n').slice(0, -1).join('\n')).events;
    expect(workedMs(cut)).toBe(240_000);
  });

  it('folds messages into events with stable ids', () => {
    const { events, fold } = parseClaudeTranscript(transcript);
    // /compact shows as its notice only (shared/commands COMMAND_KIND)
    expect(events.map(e => e.t)).toEqual(['user', 'thinking', 'text', 'tool', 'edit', 'text', 'worked', 'notice', 'user', 'interrupted']);
    expect(events[0]).toMatchObject({ t: 'user', id: 'u1', text: 'Fix the failing test' });
    expect(events[1]).toMatchObject({ id: 'm1:0', text: 'Look at the test first.' });
    expect(events[2]).toMatchObject({ id: 'm1:1', text: 'Running the tests.' });
    expect(events[3]).toMatchObject({ t: 'tool', id: 'tu1', name: 'Bash', kind: 'command', arg: 'npm test', out: '1 failing', status: 'done' });
    expect(events[4]).toMatchObject({ t: 'edit', id: 'tu2', path: '/p/a.ts', add: 2, del: 1, status: 'done' });
    expect(events[6]).toMatchObject({ t: 'worked', ms: 9000 });
    expect(events[7]).toMatchObject({ t: 'notice', text: 'Context compacted' });
    expect(events[8]).toMatchObject({ t: 'user', id: 'u3', text: 'Now add a test', images: ['data:image/png;base64,AAA'] });
    // Fork points and rewind points.
    expect(fold.uuidOf.get('m1:1')).toBe('a2');
    expect(fold.uuidOf.get('tu1')).toBe('r1');
    expect(fold.before.get('u3')).toBe('meta');
    expect(fold.before.get('u1')).toBe(null);
  });

  it('gives a command its summary, how long it ran and its exit code', () => {
    const { events } = parseClaudeTranscript([
      user('u1', null, 'Run it'),
      asst('a1', 'u1', 'm1', { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'make test', description: 'Run the tests' } }, '2026-11-20T10:00:01Z'),
      user('r1', 'a1', [{ type: 'tool_result', tool_use_id: 'b1', content: 'Exit code 2\nmake: *** [test] Error 2', is_error: true }], {}, '2026-11-20T10:00:04.5Z'),
      asst('a2', 'r1', 'm2', { type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'ls' } }, '2026-11-20T10:00:05Z'),
      user('r2', 'a2', [{ type: 'tool_result', tool_use_id: 'b2', content: 'a.ts' }], {}, '2026-11-20T10:00:05.2Z'),
    ].join('\n'));
    const [b1, b2] = events.filter(e => e.t === 'tool');
    expect(b1).toMatchObject({ arg: 'make test', desc: 'Run the tests', status: 'failed', exit: 2, ms: 3500, out: 'make: *** [test] Error 2' });
    expect(b2).toMatchObject({ arg: 'ls', status: 'done', ms: 200, out: 'a.ts' });
    expect(b2).not.toHaveProperty('desc');
  });
  it('keeps why an edit failed, and nothing for one that worked', () => {
    const edit = (id: string) => ({ type: 'tool_use', id, name: 'Edit', input: { file_path: '/p/a.ts', old_string: 'x', new_string: 'y' } });
    const { events } = parseClaudeTranscript([
      user('u1', null, 'Edit it'),
      asst('a1', 'u1', 'm1', edit('e1'), '2026-11-20T10:00:01Z'),
      user('r1', 'a1', [{ type: 'tool_result', tool_use_id: 'e1', content: '<tool_use_error>String to replace not found in file.</tool_use_error>', is_error: true }], {}, '2026-11-20T10:00:02Z'),
      asst('a2', 'r1', 'm2', edit('e2'), '2026-11-20T10:00:03Z'),
      user('r2', 'a2', [{ type: 'tool_result', tool_use_id: 'e2', content: 'The file has been updated.' }], {}, '2026-11-20T10:00:04Z'),
    ].join('\n'));
    const [e1, e2] = events.filter(e => e.t === 'edit');
    expect(e1).toMatchObject({ status: 'failed', out: 'String to replace not found in file.' });
    expect(e2).toMatchObject({ status: 'done' });
    expect(e2).not.toHaveProperty('out');
  });
  it("gives any other tool its input for its box, how long it took, and what it found when that isn't text (ToolSearch)", () => {
    const { events } = parseClaudeTranscript([
      user('u1', null, 'Find it'),
      asst('a1', 'u1', 'm1', { type: 'tool_use', id: 't1', name: 'ToolSearch', input: { query: 'select:TodoWrite', max_results: 1 } }, '2026-11-20T10:00:01Z'),
      user('r1', 'a1', [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'tool_reference', tool_name: 'TodoWrite' }] }], {}, '2026-11-20T10:00:01.3Z'),
    ].join('\n'));
    expect(events.find(e => e.t === 'tool')).toMatchObject({ params: [['query', 'select:TodoWrite'], ['max_results', '1']], out: 'TodoWrite', ms: 300, status: 'done' });
  });
  it("reads a subagent's model from its transcript", () => {
    const h = parseClaudeTranscript([
      user('u1', null, 'Look around', { isSidechain: true }),
      J({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', isSidechain: true, timestamp: '2026-11-20T10:00:05Z', message: { id: 'm1', role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'Found it.' }] } }),
    ].join('\n'), 'tuA');
    expect(h.model).toBe('claude-haiku-4-5-20251001');
  });
  it('hides harness-injected user text', () => {
    expect(userText('<system-reminder>x</system-reminder>')).toBeNull();
    expect(userText('<local-command-stdout>hi</local-command-stdout>')).toBeNull();
    expect(userText('hello <system-reminder>x</system-reminder>')).toBe('hello');
  });
});

describe('approval cards', () => {
  it('describes commands, edits, plans and questions', () => {
    expect(approvalFor('Bash', { command: 'rm -rf build' }, 'r1')).toMatchObject({ kind: 'command', body: 'rm -rf build', options: [{ id: 'allow', primary: true }, { id: 'deny' }] });
    expect(approvalFor('Bash', { command: 'x' }, 'r1', { suggestions: [{}] }).options.map(o => o.id)).toEqual(['allow', 'always', 'deny']);
    expect(approvalFor('Edit', { file_path: '/a/b.ts', old_string: 'x', new_string: 'y' }, 'r2')).toMatchObject({ kind: 'edit', title: 'Edit b.ts?' });
    expect(approvalFor('ExitPlanMode', { plan: '1. do it' }, 'r3')).toMatchObject({ kind: 'plan', body: '1. do it' });
    const q = approvalFor('AskUserQuestion', { questions: [{ question: 'Which DB?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] }, 'r4');
    expect(q).toMatchObject({ kind: 'question', title: 'Which DB?', options: [{ id: 'answers', primary: true }, { id: 'deny', label: 'Skip' }] });
  });

  it('carries every question of AskUserQuestion, with headers, descriptions and multi-select', () => {
    const q = approvalFor('AskUserQuestion', { questions: [
      { question: 'Which DB?', header: 'Storage', options: [{ label: 'Postgres', description: 'Server' }, { label: 'SQLite' }], multiSelect: false },
      { question: 'Which checks?', header: 'Checks', options: [{ label: 'Unit' }, { label: 'UI' }], multiSelect: true },
    ] }, 'r5');
    expect(q.title).toBe('Claude has 2 questions');
    expect(q.questions).toEqual([
      { id: '0', text: 'Which DB?', header: 'Storage', options: [{ label: 'Postgres', description: 'Server' }, { label: 'SQLite' }], other: true },
      { id: '1', text: 'Which checks?', header: 'Checks', options: [{ label: 'Unit' }, { label: 'UI' }], multi: true, other: true },
    ]);
  });

  it('answers by question text: picks and typed text joined, a skipped one said so', () => {
    const q = approvalFor('AskUserQuestion', { questions: [
      { question: 'Which DB?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] },
      { question: 'Which checks?', options: [{ label: 'Unit' }, { label: 'UI' }], multiSelect: true },
      { question: 'Name?', options: [{ label: 'a' }, { label: 'b' }] },
      { question: 'Anything else?', options: [{ label: 'No' }, { label: 'Yes' }] },
    ] }, 'r6');
    expect(claudeAnswers(q.questions!, [{ picks: [1] }, { picks: [0, 1], text: 'Lint' }, { picks: [], text: '  /resume ' }, null])).toEqual({
      'Which DB?': 'SQLite', 'Which checks?': 'Unit, UI, Lint', 'Name?': '/resume', 'Anything else?': '(skipped: the user chose not to answer)',
    });
  });
});

/** A scripted stand-in for the Agent SDK: each user message runs `turn`, which yields SDK messages. */
function fakeSdk(turn: (msg: SDKUserMessage, opts: Options, n: number) => AsyncGenerator<SDKMessage>) {
  const calls: Options[] = [], flags: Record<string, unknown>[] = [];
  let interrupted = false;
  const query: QueryFn = ({ prompt, options }) => {
    calls.push(options!);
    async function* run(): AsyncGenerator<SDKMessage> {
      yield { type: 'system', subtype: 'init', session_id: options!.sessionId ?? options!.resume ?? 'sess', uuid: 'init' } as never;
      let n = 0;
      for await (const m of prompt) { interrupted = false; yield* turn(m, options!, n++); }
    }
    const gen = run() as unknown as Query;
    Object.assign(gen, {
      interrupt: async () => { interrupted = true; },
      setModel: async () => {}, setPermissionMode: async () => {}, applyFlagSettings: async (f: Record<string, unknown>) => { flags.push(f); },
      getContextUsage: async () => ({ totalTokens: 24_000, maxTokens: 180_000, rawMaxTokens: 200_000, percentage: 12, isAutoCompactEnabled: true, autoCompactThreshold: 167_000 }),
      accountInfo: async () => ({ email: 'a@b.c', subscriptionType: 'max' }),
      mcpServerStatus: async () => [{ name: 'linear', status: 'connected', tools: [{ name: 'a' }, { name: 'b' }] }, { name: 'figma', status: 'needs-auth' }],
      close: () => {},
    });
    return gen;
  };
  return { query, calls, flags, get interrupted() { return interrupted; } };
}

const result = (ms = 1500): SDKMessage => ({ type: 'result', subtype: 'success', duration_ms: ms, is_error: false, result: 'ok' } as never);

describe('Claude driver', () => {
  it('answers /status and /mcp for their popup from what the SDK reports, sending nothing and showing nothing', async () => {
    let turns = 0;
    const sdk = fakeSdk(async function* () { turns++; yield result(); });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111', model: 'opus', perm: 'acceptEdits' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    const st = await d.info('/status'), mcp = await d.info(' /mcp ');
    await d.send({ text: '/status' });
    await tick(30);
    expect(turns).toBe(0);
    expect(h.view()).toEqual([]);
    expect(st).toMatchObject({ title: 'Status' });
    expect(st.rows).toContainEqual(['Model', 'Opus 5.5']);
    expect(st.rows).toContainEqual(['Account', 'a@b.c · max']);
    expect(mcp.servers?.map(x => [x.name, x.state, x.tools.length])).toEqual([['linear', 'connected', 2], ['figma', 'needs-auth', 0]]);
    await d.release();
  });

  it('/context: counts what fills the window into the thread (the context popup draws it), MCP as one part', async () => {
    expect(contextParts([
      { id: 'system_prompt', name: 'System prompt', tokens: 4222, kind: 'used' }, { id: 'mcp_tools', name: 'MCP tools', tokens: 900, kind: 'used' },
      { id: 'mcp_instructions', name: 'MCP instructions', tokens: 100, kind: 'used' }, { id: 'system_tools_deferred', name: 'Deferred', tokens: 22054, kind: 'deferred' },
      { id: 'messages', name: 'Messages', tokens: 12629, kind: 'used' }, { id: 'free_space', name: 'Free space', tokens: 426598, kind: 'free' }, { id: 'skills', name: 'Skills', tokens: 0, kind: 'used' },
    ])).toEqual([{ id: 'system_prompt', name: 'System prompt', tokens: 4222 }, { id: 'mcp', name: 'MCP', tokens: 1000 }, { id: 'messages', name: 'Messages', tokens: 12629 }]);
    const sdk = fakeSdk(async function* () { yield result(); });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    expect(await d.info('/context')).toEqual({ title: 'Context' });
    expect(h.thread('t1').ctxTokens).toMatchObject({ used: 24_000, max: 200_000, compactAt: 167_000 });
    expect(h.view()).toEqual([]);
    await d.release();
  });

  it('opening a chat resumes a session with a transcript for its context count, then lets it go; a new one starts nothing', async () => {
    const home = mkdtempSync(join(tmpdir(), 'skein-open-')), sid = '22222222-2222-2222-2222-222222222222';
    mkdirSync(join(home, '.claude', 'projects', '-p'), { recursive: true });
    writeFileSync(join(home, '.claude', 'projects', '-p', `${sid}.jsonl`), transcript);
    const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CFG: process.env.CLAUDE_CONFIG_DIR };
    process.env.HOME = process.env.USERPROFILE = home; delete process.env.CLAUDE_CONFIG_DIR;
    try {
      const sdk = fakeSdk(async function* () { yield result(); });
      const h = fakeHost([{ id: 't1', sessionId: sid }, { id: 't2', sessionId: '33333333-3333-3333-3333-333333333333' }]);
      const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
      await d.open();
      expect(sdk.calls.map(c => c.resume)).toEqual([sid]);
      expect(h.thread('t1')).toMatchObject({ ctx: 12, ctxTokens: { used: 24_000, max: 200_000, compactAt: 167_000 } });
      expect(h.view()).toEqual([]);
      await d.send({ text: 'hi' });   // the process open() started was let go: a send starts its own
      expect(sdk.calls).toHaveLength(2);
      await d.release();
      await new ClaudeDriver('t2', h.host, async () => sdk.query).open();
      expect(sdk.calls).toHaveLength(2);
      expect(h.thread('t2').ctxTokens).toBeUndefined();
    } finally {
      for (const [k, v] of [['HOME', was.HOME], ['USERPROFILE', was.USERPROFILE], ['CLAUDE_CONFIG_DIR', was.CFG]] as const) if (v == null) delete process.env[k]; else process.env[k] = v;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('/usage: the SDK\'s numbers as rows, plan limits as bars', () => {
    const u = usageInfo({
      session: { total_cost_usd: 0.4182, total_api_duration_ms: 134_000, total_duration_ms: 1_083_000, total_lines_added: 86, total_lines_removed: 12,
        model_usage: { 'claude-opus-5-5': { inputTokens: 2000, outputTokens: 6800, cacheReadInputTokens: 300_000, cacheCreationInputTokens: 20_000 } } },
      subscription_type: 'max', rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 41.4, resets_at: '2026-11-30T09:00:00Z' }, seven_day: { utilization: null, resets_at: null } },
    } as never);
    expect(u.rows).toEqual([['Cost', '$0.4182'], ['API time', '2m 14s'], ['Wall time', '18m 3s'], ['Code changes', '+86 −12 lines'], ['Opus 5.5', '322k in · 6.8k out']]);
    expect(u.limits).toEqual([{ label: '5-hour limit', pct: 41, resets: Date.parse('2026-11-30T09:00:00Z') }]);
  });

  const RECAP = 'You asked why session restores sometimes read a stale lastActive, and the cause was a read before the store flushed. ' +
    'The fix takes the restore lock and waits for the flush before reading, with a regression test added. Next: run the full suite and open the PR.';
  it('/recap: no message of yours, and the whole recap as a titled block, not cut to a line', async () => {
    const sdk = fakeSdk(async function* () {
      yield { type: 'assistant', uuid: 'r1', parent_tool_use_id: null, message: { id: 'syn', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: RECAP }] } } as never;
      yield result(0);
    });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: '/recap' });
    await tick(20);
    expect(h.view().filter(e => e.t !== 'worked')).toEqual([{ t: 'notice', id: 'n-r1', text: RECAP, title: 'Recap', icon: 'clock' }]);
    await d.release();
  });

  it("asks Claude Code /usage in a turn the transcript doesn't show, where the SDK has no structured answer", async () => {
    const synthetic = (text: string): SDKMessage => ({ type: 'assistant', uuid: 's-' + text.length, parent_tool_use_id: null, message: { id: 'syn', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } } as never);
    const sent: string[] = [];
    const sdk = fakeSdk(async function* (m) {
      const c = m.message.content, text = typeof c === 'string' ? c : (c as { text?: string }[]).map(b => b.text ?? '').join(''); sent.push(text);
      if (text === '/usage') { yield synthetic('Estimated cost:  $0.01\nTotal duration:  6s'); yield result(0); return; }
      yield { type: 'assistant', uuid: 'a', parent_tool_use_id: null, message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Hi' }] } } as never;
      yield result();
    });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: 'hello' });
    const usage = await d.info('/usage');
    expect(sent).toEqual(['hello', '/usage']);
    expect(usage).toEqual({ title: 'Usage', text: 'Estimated cost:  $0.01\nTotal duration:  6s' });
    await tick(20);
    expect(h.view().map(e => e.t)).toEqual(['user', 'text', 'worked']);
    expect(h.thread('t1').status).toBe('idle');
    await d.release();
  });

  it("shows /compact as its notice alone, and what Claude Code answers a command itself as a notice, not a reply", async () => {
    const synthetic = (text: string): SDKMessage => ({ type: 'assistant', uuid: 's1', parent_tool_use_id: null, message: { id: 'syn', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } } as never);
    const sdk = fakeSdk(async function* (m) {
      const c = m.message.content, text = typeof c === 'string' ? c : (c as { text?: string }[]).map(b => b.text ?? '').join('');
      if (text === '/compact') yield { type: 'system', subtype: 'compact_boundary', uuid: 'cb' } as never;
      else yield synthetic('Added /p/docs as a working directory');
      yield result(0);
    });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: '/compact' });
    await tick(20);
    await d.send({ text: '/add-dir /p/docs' });
    await tick(20);
    expect(h.view().map(e => [e.t, 'text' in e ? e.text : ''])).toEqual([
      ['notice', 'Context compacted'], ['user', '/add-dir /p/docs'], ['notice', 'Added /p/docs as a working directory'],
    ]);
    await d.release();
  });

  it('says "Compacting context" while a compaction runs, then the same line "Context compacted"; a failed one says so', async () => {
    let gate: () => void = () => {};
    const sdk = fakeSdk(async function* (m) {
      const c = m.message.content, text = typeof c === 'string' ? c : (c as { text?: string }[]).map(b => b.text ?? '').join('');
      yield { type: 'system', subtype: 'status', status: 'compacting', uuid: 's1' } as never;
      await new Promise<void>(r => { gate = r; });
      if (text === '/compact') {
        yield { type: 'system', subtype: 'compact_boundary', uuid: 'cb' } as never;
        yield { type: 'system', subtype: 'status', status: null, compact_result: 'success', uuid: 's2' } as never;
      } else yield { type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'Not enough messages to compact.', uuid: 's3' } as never;
      yield result(0);
    });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: '/compact' });
    await until(() => h.view().length > 0);
    expect(h.view()).toEqual([{ t: 'notice', id: expect.any(String), text: 'Compacting context', live: true }]);
    gate();
    await until(() => h.thread('t1').status === 'idle');
    // the running line gives way to the one the transcript keeps (c-<uuid>, as history reads it): one line
    expect(h.view()).toEqual([{ t: 'notice', id: 'c-cb', text: 'Context compacted' }]);
    await d.send({ text: 'go on' });
    await until(() => h.view().some(e => e.t === 'notice' && e.live));
    gate();
    await until(() => h.thread('t1').status === 'idle');
    expect(h.view().map(e => [e.t, 'text' in e ? e.text : '', 'live' in e ? e.live : undefined])).toEqual([
      ['notice', 'Context compacted', undefined], ['user', 'go on', undefined], ['notice', "Couldn't compact context: Not enough messages to compact.", undefined],
    ]);
    await d.release();
  });

  it('a compaction that never says how it ended (the turn stopped) leaves nothing behind', async () => {
    const sdk = fakeSdk(async function* () {
      yield { type: 'system', subtype: 'status', status: 'compacting', uuid: 's1' } as never;
      yield { type: 'result', subtype: 'error_during_execution', duration_ms: 0, is_error: true, errors: ['aborted'] } as never;
    });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: '/compact' });
    await until(() => h.thread('t1').status !== 'running');
    expect(h.events.some(x => x.e.t === 'notice' && x.e.live)).toBe(true);
    expect(h.view().filter(e => e.t === 'notice')).toEqual([]);
    await d.release();
  });

  it('sends Ultracode: at start as a session setting, then with the effort, since an effort alone turns it off', async () => {
    const sdk = fakeSdk(async function* () { yield result(); });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: 'one', effort: 'Ultra', ultra: true });   // Codex's ultra effort is not Claude's: left out
    await until(() => h.thread('t1').status === 'idle');
    expect(sdk.calls[0].settings).toEqual({ ultracode: true });
    expect(sdk.calls[0].effort).toBeUndefined();
    await d.send({ text: 'two', effort: 'high', ultra: true });
    await until(() => sdk.flags.length === 1);
    expect(sdk.flags[0]).toEqual({ effortLevel: 'high', ultracode: true, fastMode: false });
    await d.send({ text: 'three', ultra: false });
    await until(() => sdk.flags.length === 2);
    expect(sdk.flags[1]).toEqual({ ultracode: false, fastMode: false });
    await d.send({ text: 'four' });   // no ultra key: what the driver has stays, nothing to send
    await tick(30);
    expect(sdk.flags).toHaveLength(2);
    await d.release();
  });

  it('sends fast mode: at start as the SDK opt-in setting, then live, and says once why it did not run', async () => {
    let n = 0;
    const sdk = fakeSdk(async function* () { n++; yield n === 2 ? ({ ...result(), fast_mode_state: 'cooldown' } as never) : result(); });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: 'one', speed: 'fast' });
    await until(() => h.thread('t1').status === 'idle');
    expect(sdk.calls[0].settings).toEqual({ fastMode: true });
    await d.send({ text: 'two', speed: 'fast' });   // no change: nothing to apply
    await until(() => h.view().some(e => e.t === 'notice' && /paused after a rate limit/.test(e.text)));
    expect(sdk.flags).toHaveLength(0);
    await d.send({ text: 'three', speed: 'default' });
    await until(() => sdk.flags.length === 1);
    expect(sdk.flags[0]).toEqual({ ultracode: false, fastMode: false });
    await d.release();
  });

  it('runs a turn: user echo, streaming text, final text, worked, idle', async () => {
    const sdk = fakeSdk(async function* () {
      yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } }, parent_tool_use_id: null } as never;
      yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } }, parent_tool_use_id: null } as never;
      yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } }, parent_tool_use_id: null } as never;
      await tick(80);
      yield { type: 'assistant', uuid: 'a1', message: { id: 'm1', content: [{ type: 'text', text: 'Hello' }] }, parent_tool_use_id: null } as never;
      yield result();
    });
    const h = fakeHost([{ id: 't1', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: 'Say hello', model: 'Sonnet 5.5', perm: 'Accept edits' });
    await until(() => h.thread('t1').status === 'idle' && h.statuses.includes('running'));
    const v = h.view();
    expect(v[0]).toMatchObject({ t: 'user', text: 'Say hello' });
    expect(v[1]).toMatchObject({ t: 'text', id: 'm1:0', text: 'Hello' });
    expect(v.find(e => e.t === 'worked')).toMatchObject({ ms: 1500 });
    expect(h.events.some(x => x.e.t === 'text' && x.e.streaming && x.e.text === 'Hel')).toBe(true);
    expect(sdk.calls[0]).toMatchObject({ model: 'sonnet', permissionMode: 'acceptEdits', sessionId: '11111111-1111-1111-1111-111111111111', includePartialMessages: true });
    expect(h.thread('t1').title).toBe('Say hello');
    // after the turn, Claude Code's own context count: used of the full window, and where it auto-compacts
    await until(() => h.thread('t1').ctxTokens != null);
    expect(h.thread('t1')).toMatchObject({ ctx: 12, ctxTokens: { used: 24_000, max: 200_000, compactAt: 167_000 } });
    await d.release();
  });

  it('a steer shows where Claude Code reads it: at a step of the turn, or as the next turn when it came too late', async () => {
    const life = (command_uuid: unknown, state: string) => ({ type: 'command_lifecycle', command_uuid, state }) as never;
    const say = (id: string, text: string) => ({ type: 'assistant', uuid: id, message: { id, content: [{ type: 'text', text }] }, parent_tool_use_id: null }) as never;
    const h = fakeHost([{ id: 't1', sessionId: '44444444-4444-4444-4444-444444444444' }]);
    let step = () => {};
    const go = () => new Promise<void>(r => { step = r; });
    const sdk = fakeSdk(async function* (m) {
      const c = (m.message as { content: { type: string; text?: string }[] }).content[0].text;
      yield life(m.uuid, 'started');
      if (c !== 'one') { yield say('m3', 'answer to late'); yield result(10); return; }
      await go();
      yield say('m1', 'a note');
      yield life(h.thread('t1').steers![0].id, 'started');   // read at this step, the turn goes on
      yield say('m2', 'final reply');
      await go();
      yield result(10);
    });
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    const texts = () => h.view().flatMap(e => (e.t === 'user' ? [`${e.steer ? 'steer' : 'you'}: ${e.text}`] : e.t === 'text' ? [e.text] : []));
    await d.send({ text: 'one' });
    await tick(20);
    await d.send({ text: 'mid' });
    expect(h.thread('t1').steers).toMatchObject([{ text: 'mid' }]);
    expect(texts()).toEqual(['you: one']);   // not in the chat until it is read
    step();
    await until(() => texts().length === 4);
    expect(texts()).toEqual(['you: one', 'a note', 'steer: mid', 'final reply']);
    expect(h.thread('t1').steers).toEqual([]);
    // the last reply is out: this one gets a turn of its own, with no idle moment between the two
    await d.send({ text: 'late' });
    const n = h.statuses.length;
    step();
    await until(() => texts().includes('answer to late'));
    expect(texts().slice(-2)).toEqual(['you: late', 'answer to late']);
    expect(h.statuses.slice(n)).not.toContain('error');
    await until(() => h.thread('t1').status === 'idle');
    expect(h.statuses.slice(n).filter(s => s === 'idle')).toHaveLength(1);
    await d.release();
  });

  it('reads back a message Claude Code took in the middle of a turn (a queued_command attachment)', () => {
    const at = (uuid: string, parent: string, attachment: object) => J({ type: 'attachment', uuid, parentUuid: parent, timestamp: '2026-11-20T10:00:06Z', attachment });
    const { events, fold } = parseClaudeTranscript([
      user('u1', null, 'one'),
      asst('a1', 'u1', 'm1', { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }),
      user('r1', 'a1', [{ type: 'tool_result', tool_use_id: 'tu1', content: 'x' }]),
      at('q1', 'r1', { type: 'queued_command', prompt: [{ type: 'text', text: 'mid' }], source_uuid: 'sent-1', commandMode: 'prompt' }),
      at('q2', 'q1', { type: 'queued_command', prompt: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>', commandMode: 'task-notification' }),
      asst('a2', 'q2', 'm2', { type: 'text', text: 'final' }, '2026-11-20T10:00:09Z'),
    ].join('\n'));
    // under the id it was sent with, one turn's time at its end
    expect(events.map(e => e.t)).toEqual(['user', 'tool', 'user', 'text', 'worked']);
    expect(events[2]).toMatchObject({ id: 'sent-1', text: 'mid', steer: true });
    expect(fold.before.get('sent-1')).toBe('r1');
  });

  it('keeps a queue: each waits for the turn before it, can be edited, reordered, steered, and a stop pauses it', async () => {
    const got: string[] = [];
    let open: (() => void)[] = [];
    const sdk = fakeSdk(async function* (m) {
      const c = (m.message as { content: { type: string; text?: string }[] }).content;
      got.push(c.find(x => x.type === 'text')?.text ?? '');
      await new Promise<void>(r => open.push(r));   // the turn runs until the test lets it end
      yield sdk.interrupted ? ({ type: 'result', subtype: 'error_during_execution', duration_ms: 10, is_error: true, errors: ['interrupted'] } as never) : result(10);
    });
    const end = async () => { await until(() => open.length > 0); const f = open; open = []; f.forEach(r => r()); };
    const h = fakeHost([{ id: 't1', sessionId: '33333333-3333-3333-3333-333333333333' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    const texts = () => h.thread('t1').queue?.map(x => x.text);
    await d.send({ text: 'one' });
    await until(() => h.thread('t1').status === 'running');
    await d.send({ text: 'two', queue: true });
    await d.send({ text: 'three', queue: true });
    await d.send({ text: 'four', queue: true });
    expect(texts()).toEqual(['two', 'three', 'four']);
    expect(h.view().filter(e => e.t === 'user')).toHaveLength(1);   // queued ones show when they start
    const [two, three, four] = h.thread('t1').queue!.map(x => x.id);
    await d.editQueued(three, 'three, edited');
    await d.orderQueue([three, two, four]);
    expect(texts()).toEqual(['three, edited', 'two', 'four']);
    await d.dropQueued(four);
    // the turn ends: the head starts as a turn of its own
    await end();
    await until(() => got.length === 2);
    expect(got).toEqual(['one', 'three, edited']);
    expect(texts()).toEqual(['two']);
    // a stop pauses the queue; resume starts the next
    await d.interrupt();
    await end();
    await until(() => h.thread('t1').queuePaused === true);
    expect(got).toHaveLength(2);
    await d.resumeQueue();
    await until(() => got.length === 3);
    expect(got[2]).toBe('two');
    expect(h.thread('t1')).toMatchObject({ queue: [], queuePaused: false });
    // one being edited is held: when it is the head the queue waits for it, then goes on once the edit ends
    await d.send({ text: 'held', queue: true });
    const held = h.thread('t1').queue![0].id;
    await d.holdQueued(held);
    await end();
    await new Promise(r => setTimeout(r, 30));
    expect(got).toHaveLength(3);
    expect(texts()).toEqual(['held']);
    await d.editQueued(held, 'held, edited');
    await d.holdQueued(null);
    await until(() => got.length === 4);
    expect(got[3]).toBe('held, edited');
    // steer: sent now, not queued
    await d.send({ text: 'five', queue: true });
    await d.steerQueued(h.thread('t1').queue![0].id);
    expect(texts()).toEqual([]);
    expect(h.view().filter(e => e.t === 'user').at(-1)).toMatchObject({ text: 'five' });
    await end(); await end();
    await until(() => got.length === 5 && h.thread('t1').status === 'idle');
    await d.release();
  });

  it('turns a permission prompt into an approval card and answers it', async () => {
    let decision: unknown;
    const sdk = fakeSdk(async function* (_m, opts) {
      decision = await opts.canUseTool!('Bash', { command: 'npm test' }, { signal: new AbortController().signal, toolUseID: 'tu9', suggestions: [] } as never);
      yield result(200);
    });
    const h = fakeHost([{ id: 't1', sessionId: '22222222-2222-2222-2222-222222222222' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: 'test it' });
    await until(() => h.view().some(e => e.t === 'approval'));
    expect(h.thread('t1').status).toBe('wait');
    const card = h.view().find(e => e.t === 'approval')!;
    expect(card).toMatchObject({ id: 'ap-tu9', request: { kind: 'command', body: 'npm test' } });
    await d.answer('tu9', 'allow');
    await until(() => h.thread('t1').status === 'idle');
    expect(decision).toMatchObject({ behavior: 'allow' });
    expect(h.view().find(e => e.id === 'ap-tu9')).toMatchObject({ t: 'notice', text: 'Allowed: npm test' });
    await d.release();
  });

  it('shows AskUserQuestion as an Asked row with how many questions; skipping them is not a failure', () => {
    const ev: ThreadEvent[] = [];
    const g = new ClaudeFold((e, rep) => { const i = ev.findIndex(x => x.id === e.id); if (i >= 0) ev[i] = e; else ev.push(e); void rep; }, () => 0);
    g.assistant({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'A?' }, { question: 'B?' }] } }] } } as never);
    expect(ev[0]).toMatchObject({ t: 'tool', name: 'AskUserQuestion', arg: '', meta: '2 questions', status: 'running' });
    expect((ev[0] as { params?: unknown }).params).toBeUndefined();
    g.user({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', is_error: true, content: 'The user skipped these questions.' }] } } as never);
    expect(ev[0]).toMatchObject({ status: 'done', out: 'The user skipped these questions.' });
  });

  it('asks AskUserQuestion as a question card: answers go back in updatedInput; Skip lets Claude carry on', async () => {
    const decisions: unknown[] = [];
    const input = { questions: [
      { question: 'Which DB?', header: 'Storage', options: [{ label: 'Postgres' }, { label: 'SQLite' }], multiSelect: false },
      { question: 'Which checks?', header: 'Checks', options: [{ label: 'Unit' }, { label: 'UI' }], multiSelect: true },
    ] };
    const sdk = fakeSdk(async function* (_m, opts, n) {
      decisions.push(await opts.canUseTool!('AskUserQuestion', input, { signal: new AbortController().signal, toolUseID: `q${n}`, suggestions: [] } as never));
      yield result(200);
    });
    const h = fakeHost([{ id: 't1', sessionId: '22222222-2222-2222-2222-222222222222' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: 'ask me' });
    await until(() => h.view().some(e => e.t === 'approval'));
    const card = h.view().find(e => e.t === 'approval')!;
    expect(card).toMatchObject({ request: { kind: 'question', questions: [{ text: 'Which DB?' }, { text: 'Which checks?', multi: true }] } });
    const id = (card as Extract<typeof card, { t: 'approval' }>).request.requestId;
    await d.answer(id, 'answers', [{ picks: [1] }, { picks: [0], text: 'Lint' }]);
    await until(() => h.thread('t1').status === 'idle');
    expect(decisions[0]).toEqual({ behavior: 'allow', updatedInput: { ...input, answers: { 'Which DB?': 'SQLite', 'Which checks?': 'Unit, Lint' } } });
    expect(h.view().find(e => e.id === 'ap-' + id)).toMatchObject({ t: 'notice', icon: 'ask', title: 'Answered 2 questions', text: '- Which DB?  \n  **SQLite**\n- Which checks?  \n  **Unit, Lint**' });
    // skipped whole: denied without stopping the turn
    await d.send({ text: 'again' });
    await until(() => h.view().filter(e => e.t === 'approval').length === 1);
    const id2 = (h.view().filter(e => e.t === 'approval').at(-1) as Extract<ThreadEvent, { t: 'approval' }>).request.requestId;
    await d.answer(id2, 'deny');
    await until(() => decisions.length === 2);
    expect(decisions[1]).toMatchObject({ behavior: 'deny' });
    expect((decisions[1] as { interrupt?: boolean }).interrupt).toBeUndefined();
    expect(h.view().find(e => e.id === 'ap-' + id2)).toMatchObject({ t: 'notice', text: 'Skipped the questions' });
    await d.release();
  });

  it('reports a crash with the error kind and restarts on the next send', async () => {
    let starts = 0;
    const query: QueryFn = p => {
      starts++;
      const first = starts === 1;
      async function* run(): AsyncGenerator<SDKMessage> {
        for await (const _m of p.prompt) {
          if (first) throw new Error('Claude Code process exited with code 1: Invalid API key · Please run /login');
          yield result();
        }
      }
      return Object.assign(run(), { interrupt: async () => {}, close: () => {}, setModel: async () => {}, setPermissionMode: async () => {}, applyFlagSettings: async () => {}, getContextUsage: async () => ({ totalTokens: 0, rawMaxTokens: 200_000, isAutoCompactEnabled: false }) }) as unknown as Query;
    };
    const h = fakeHost([{ id: 't1', sessionId: '33333333-3333-3333-3333-333333333333' }]);
    const d = new ClaudeDriver('t1', h.host, async () => query);
    await d.send({ text: 'hi' });
    await until(() => h.view().some(e => e.t === 'error'));
    expect(h.view().find(e => e.t === 'error')).toMatchObject({ kind: 'auth' });
    expect(h.thread('t1').status).toBe('error');
    await d.send({ text: 'again' });
    await until(() => h.thread('t1').status === 'idle');
    expect(starts).toBe(2);
    await d.release();
  });

  it('edit and resend while a reply streams: the stopped reply goes with the message, and nothing of it comes back', async () => {
    const said = (m: SDKUserMessage) => (m.message.content as { type: string; text?: string }[]).at(-1)?.text;
    const sdk: ReturnType<typeof fakeSdk> = fakeSdk(async function* (m) {
      if (said(m) === 'first') {
        yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } }, parent_tool_use_id: null } as never;
        yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } }, parent_tool_use_id: null } as never;
        yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half a repl' } }, parent_tool_use_id: null } as never;
        await until(() => sdk.interrupted);
        // stopped: Claude Code still hands over the message it had, then ends the turn
        yield { type: 'assistant', uuid: 'a1', message: { id: 'm1', content: [{ type: 'text', text: 'Half a repl' }] }, parent_tool_use_id: null } as never;
        yield { type: 'result', subtype: 'error_during_execution', duration_ms: 3000, is_error: true, errors: ['Request was aborted.'] } as never;
        return;
      }
      yield { type: 'assistant', uuid: 'a2', message: { id: 'm2', content: [{ type: 'text', text: 'Whole reply' }] }, parent_tool_use_id: null } as never;
      yield result();
    });
    const h = fakeHost([{ id: 't1', sessionId: '77777777-7777-7777-7777-777777777777' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: 'first' });
    await until(() => h.view().some(e => e.id === 'm1:0'));
    const first = h.view()[0].id;
    // the chat cuts back to before the message at once (ChatView resend), then the driver stops the turn
    const cut = { id: first, after: h.events.length };
    await d.send({ text: 'second', rewind: first });
    await until(() => h.view().some(e => e.id === 'm2:0') && h.thread('t1').status === 'idle');
    expect(h.drops.at(-1)!.ids).toEqual(expect.arrayContaining([first, 'm1:0']));
    expect(h.view(cut).map(e => (e.t === 'user' || e.t === 'text' ? e.text : e.t))).toEqual(['second', 'Whole reply', 'worked']);
    await d.release();
  });

  it('retry after a crash mid-reply: the failed run and its error go, and the message runs again once', async () => {
    let starts = 0;
    const query: QueryFn = p => {
      const first = ++starts === 1;
      async function* run(): AsyncGenerator<SDKMessage> {
        for await (const _m of p.prompt) {
          if (first) {
            yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } }, parent_tool_use_id: null } as never;
            yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } }, parent_tool_use_id: null } as never;
            yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } }, parent_tool_use_id: null } as never;
            await tick(80);
            throw new Error('Claude Code process exited with code 1');
          }
          yield { type: 'assistant', uuid: 'a2', message: { id: 'm2', content: [{ type: 'text', text: 'Whole' }] }, parent_tool_use_id: null } as never;
          yield result();
        }
      }
      return Object.assign(run(), { interrupt: async () => {}, close: () => {}, setModel: async () => {}, setPermissionMode: async () => {}, applyFlagSettings: async () => {}, getContextUsage: async () => null }) as unknown as Query;
    };
    const h = fakeHost([{ id: 't1', sessionId: '88888888-8888-8888-8888-888888888888' }]);
    const d = new ClaudeDriver('t1', h.host, async () => query);
    await d.send({ text: 'hi' });
    await until(() => h.view().some(e => e.t === 'error'));
    expect(h.view().map(e => e.t)).toEqual(['user', 'text', 'error']);
    await d.send({ text: '', retry: true });
    await until(() => h.view().some(e => e.id === 'm2:0') && h.thread('t1').status === 'idle');
    expect(h.view().map(e => (e.t === 'user' || e.t === 'text' ? e.text : e.t))).toEqual(['hi', 'Whole', 'worked']);
    await d.release();
  });

  it('edit a message read from the transcript: it and all after it go, the turn shown live since too', async () => {
    const home = mkdtempSync(join(tmpdir(), 'skein-rewind-'));
    const sid = '99999999-9999-9999-9999-999999999999';
    mkdirSync(join(home, '.claude', 'projects', '-p'), { recursive: true });
    writeFileSync(join(home, '.claude', 'projects', '-p', sid + '.jsonl'), [
      user('h1', null, 'old question'), asst('ha1', 'h1', 'hm1', { type: 'text', text: 'old answer' }),
      user('h2', 'ha1', 'later question'), asst('ha2', 'h2', 'hm2', { type: 'text', text: 'later answer' }),
    ].join('\n'));
    const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CFG: process.env.CLAUDE_CONFIG_DIR };
    process.env.HOME = process.env.USERPROFILE = home; delete process.env.CLAUDE_CONFIG_DIR;
    try {
      const sdk = fakeSdk(async function* () {
        yield { type: 'assistant', uuid: 'n1', message: { id: 'nm1', content: [{ type: 'text', text: 'new answer' }] }, parent_tool_use_id: null } as never;
        yield result();
      });
      const h = fakeHost([{ id: 't1', sessionId: sid }]);
      const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
      await d.send({ text: 'new question' });
      await until(() => h.thread('t1').status === 'idle' && h.view().some(e => e.id === 'nm1:0'));
      const live = h.view().map(e => e.id);
      await d.send({ text: 'later, reworded', rewind: 'h2' });
      expect(h.drops.at(-1)!.ids).toEqual(expect.arrayContaining(['h2', 'hm2:0', ...live]));
      expect(h.drops.at(-1)!.ids).not.toContain('h1');
      // the session resumes from just before that message
      expect(sdk.calls.at(-1)).toMatchObject({ resumeSessionAt: 'ha1' });
      await d.release();
    } finally {
      for (const [k, v] of [['HOME', was.HOME], ['USERPROFILE', was.USERPROFILE], ['CLAUDE_CONFIG_DIR', was.CFG]] as const) if (v == null) delete process.env[k]; else process.env[k] = v;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('forks a side chat from the parent session at the chosen event', async () => {
    const sdk = fakeSdk(async function* () { yield result(); });
    const h = fakeHost([
      { id: 'p', sessionId: 'parent-session' },
      { id: 's', sessionId: '44444444-4444-4444-4444-444444444444', parent: { id: 'p', at: 'm1:1' }, side: true },
    ]);
    // No transcript exists for either id on this machine, so the fork falls back to a fresh session with its id.
    const d = new ClaudeDriver('s', h.host, async () => sdk.query);
    await d.send({ text: 'side question' });
    await until(() => h.thread('s').status === 'idle');
    expect(sdk.calls[0].sessionId).toBe('44444444-4444-4444-4444-444444444444');
    expect(sdk.calls[0].resume).toBeUndefined();
    await d.release();
  });

  it("a fork gets its own session at once, through the SDK's forkSession, holding the parent's turns up to the fork point", async () => {
    const home = mkdtempSync(join(tmpdir(), 'skein-fork-'));
    const sid = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    mkdirSync(join(home, '.claude', 'projects', '-p'), { recursive: true });
    writeFileSync(join(home, '.claude', 'projects', '-p', sid + '.jsonl'), [
      user('f1', null, 'first question'), asst('fa1', 'f1', 'fm1', { type: 'text', text: 'first answer' }),
      user('f2', 'fa1', 'second question'), asst('fa2', 'f2', 'fm2', { type: 'text', text: 'second answer' }),
    ].join('\n'));
    const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CFG: process.env.CLAUDE_CONFIG_DIR };
    process.env.HOME = process.env.USERPROFILE = home; delete process.env.CLAUDE_CONFIG_DIR;
    try {
      const h = fakeHost([
        { id: 'p', sessionId: sid },
        { id: 'f', sessionId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', parent: { id: 'p', at: 'fm1:0' } },
        { id: 's', sessionId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', parent: { id: 'p', at: 'fm1:0' }, side: true },
      ]);
      const hs = createHarnesses();
      const f = await hs.start!(h.thread('f'), h.host);
      expect(f.sessionId).not.toBe('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
      const texts = (await hs.history(f, h.host.machine('local'))).map(e => ('text' in e ? e.text : e.t));
      expect(texts).toEqual(['first question', 'first answer', 'worked']);
      // a side chat still forks at its first message (it shows only its own turns)
      expect((await hs.start!(h.thread('s'), h.host)).sessionId).toBe('cccccccc-cccc-cccc-cccc-cccccccccccc');
      // the driver resumes the fork's own session
      const sdk = fakeSdk(async function* () { yield result(); });
      const d = new ClaudeDriver('f', h.host, async () => sdk.query);
      await d.send({ text: 'third question' });
      await until(() => h.thread('f').status === 'idle');
      expect(sdk.calls[0]).toMatchObject({ resume: f.sessionId });
      expect(sdk.calls[0].forkSession).toBeUndefined();
      await d.release();
    } finally {
      for (const [k, v] of [['HOME', was.HOME], ['USERPROFILE', was.USERPROFILE], ['CLAUDE_CONFIG_DIR', was.CFG]] as const) if (v == null) delete process.env[k]; else process.env[k] = v;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('release waits for the running turn to end', async () => {
    let finish!: () => void;
    const gate = new Promise<void>(r => (finish = r));
    const sdk = fakeSdk(async function* () { await gate; yield result(); });
    const h = fakeHost([{ id: 't1', sessionId: '55555555-5555-5555-5555-555555555555' }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: 'long job' });
    let released = false;
    const r = d.release().then(() => { released = true; });
    await tick(30);
    expect(released).toBe(false);
    finish();
    await r;
    expect(released).toBe(true);
  });

  it("says when its process closes, so the lines Claude Code writes as it exits aren't taken for another terminal's", async () => {
    let exited = false;
    const sdk = fakeSdk(async function* () { yield result(); });
    const query: QueryFn = a => {
      const q = sdk.query(a);
      // the process's last lines land while it closes, before the stream ends
      const next = q.next.bind(q);
      return Object.assign(q, { next: async () => { const r = await next(); if (r.done) { expect(h.closings).toEqual([true]); exited = true; } return r; } });
    };
    const h = fakeHost([{ id: 't1', sessionId: '66666666-6666-6666-6666-666666666666' }]);
    const d = new ClaudeDriver('t1', h.host, async () => query);
    await d.send({ text: 'hi' });
    await until(() => h.statuses.at(-1) === 'idle');
    expect(h.closings).toEqual([]);
    await d.release();
    expect(exited).toBe(true);
    expect(h.closings).toEqual([true, false]);
  });
});

// Shapes from a real run (Claude Code 2026-11): the Agent tool launches the subagent in the background, its own
// transcript is <session>/subagents/agent-<agentId>.jsonl (a sidechain) beside a .meta.json naming the tool call,
// and a <task-notification> message in the session says when it ended.
describe('Claude subagents', () => {
  const agentCall = { type: 'tool_use', id: 'tuA', name: 'Agent', input: { description: 'Count files', subagent_type: 'general-purpose', prompt: 'Run ls /etc and report the names.' } };
  const launched = { isAsync: true, status: 'async_launched', agentId: 'a08', description: 'Count files' };
  const note = '<task-notification>\n<task-id>a08</task-id>\n<tool-use-id>tuA</tool-use-id>\n<status>completed</status>\n<summary>Agent "Count files" finished</summary>\n<usage><subagent_tokens>21890</subagent_tokens><tool_uses>1</tool_uses><duration_ms>1426</duration_ms></usage>\n</task-notification>';
  const session = [
    user('u1', null, 'Count the files with a subagent'),
    asst('a1', 'u1', 'm1', agentCall),
    user('r1', 'a1', [{ type: 'tool_result', tool_use_id: 'tuA', content: 'Async agent launched successfully.' }], { toolUseResult: launched }),
    asst('a2', 'r1', 'm2', { type: 'text', text: 'It is running.' }),
    user('n1', 'a2', note, { origin: { kind: 'task-notification' } }),
    asst('a3', 'n1', 'm3', { type: 'text', text: 'Done.' }),
  ].join('\n');
  const side = (o: string) => ({ ...JSON.parse(o), isSidechain: true, agentId: 'a08' });
  const subTranscript = [
    side(user('s1', null, 'Run ls /etc and report the names.')),
    side(asst('s2', 's1', 'sm1', { type: 'tool_use', id: 'tuB', name: 'Bash', input: { command: 'ls /etc | head -3' } })),
    side(user('s3', 's2', [{ type: 'tool_result', tool_use_id: 'tuB', content: 'X11', is_error: false }])),
    side(asst('s4', 's3', 'sm2', { type: 'text', text: 'It printed X11.' })),
  ];

  it('history: a background subagent runs until its task notification, which the transcript does not show', () => {
    const { events } = parseClaudeTranscript(session);
    const sub = events.find(e => e.t === 'sub');
    expect(sub).toMatchObject({ id: 'tuA', name: 'general-purpose', task: 'Count files', status: 'done', dur: '1s', agent: 'a08' });
    expect(events.filter(e => e.t === 'user').map(e => (e as { text: string }).text)).toEqual(['Count the files with a subagent']);
    const running = parseClaudeTranscript(session.split('\n').slice(0, 4).join('\n')).events.find(e => e.t === 'sub');
    expect(running).toMatchObject({ status: 'running', agent: 'a08' });
  });

  it("history: an info command (/context) leaves nothing; another local command's line reads back as a notice", () => {
    const cmd = (uuid: string, parentUuid: string | null, name: string) => ({ type: 'user', uuid, parentUuid, message: { role: 'user', content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args></command-args>` } });
    const out = (uuid: string, parentUuid: string, text: string) => ({ type: 'system', subtype: 'local_command', uuid, parentUuid, content: `<local-command-stdout>${text}</local-command-stdout>` });
    const rows = [
      cmd('c1', null, 'context'), out('c2', 'c1', '## Context Usage\n32k / 200k'),
      cmd('c3', 'c2', 'add-dir'), out('c4', 'c3', 'Added /p/docs'),
      cmd('c5', 'c4', 'help'), out('c6', 'c5', 'Commands:\n/clear'),
    ];
    expect(parseClaudeTranscript(rows).events).toEqual([
      { t: 'user', id: 'c3', text: '/add-dir' }, { t: 'notice', id: 'lc-c4', text: 'Added /p/docs' },
      { t: 'user', id: 'c5', text: '/help' }, { t: 'text', id: 'lc-c6', text: 'Commands:\n/clear' },
    ]);
  });

  // what Claude Code 2.1.334's own terminal writes (entrypoint 'cli'): some commands as user entries after a caveat,
  // others as system local_command entries, with the terminal's colours in what they print
  it('history: commands typed in the terminal stay there; a model or effort change leaves one settings line', () => {
    let n = 0;
    const at = (o: Record<string, unknown>) => ({ uuid: 'k' + ++n, parentUuid: n > 1 ? 'k' + (n - 1) : null, entrypoint: 'cli', ...o });
    const caveat = () => at({ type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request.</local-command-caveat>' } });
    const typed = (name: string, args = '') => `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args>${args}</command-args>`;
    const stdout = (text: string) => `<local-command-stdout>${text}</local-command-stdout>`;
    const userCmd = (name: string, args: string, out: string) => [caveat(), at({ type: 'user', message: { role: 'user', content: typed(name, args) } }), at({ type: 'user', message: { role: 'user', content: stdout(out) } })];
    const sysCmd = (name: string, out: string) => [at({ type: 'system', subtype: 'local_command', content: typed(name) }), at({ type: 'system', subtype: 'local_command', content: stdout(out) })];
    const rows = [
      at({ type: 'user', message: { role: 'user', content: 'Trim my profile.' } }),
      ...sysCmd('context', '\x1b[1mContext usage\x1b[22m\n\x1b[37m⛁ ⛁ ⛁ \x1b[39m  Opus 5.5'),
      at({ type: 'user', isMeta: true, message: { role: 'user', content: '## Context Usage\n\n**Tokens:** 45.8k / 500k' } }),
      ...userCmd('model', 'sonnet', 'Set model to `Sonnet 5.5` and saved as your default for new sessions'),
      ...userCmd('effort', 'high', 'Set effort level to high (saved as your default for new sessions): Comprehensive implementation'),
      ...sysCmd('memory', 'Closed memory'),
      ...sysCmd('model', 'Kept model as `Sonnet 5.5`'),
      ...userCmd('agents', '', 'The /agents wizard has been removed.\n\nAsk Claude to create or update subagents for you'),
      ...userCmd('effort', 'max', 'Set effort level to max'),
      at({ type: 'user', message: { role: 'user', content: '<bash-input>echo hi</bash-input>' } }),
      at({ type: 'user', message: { role: 'user', content: '<bash-stdout>hi</bash-stdout><bash-stderr></bash-stderr>' } }),
      at({ type: 'user', message: { role: 'user', content: '<command-message>hello</command-message>\n<command-name>/hello</command-name>' } }),
      at({ type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'Say just the word hi.' }] } }),
    ];
    expect(parseClaudeTranscript(rows).events.map(e => { const { at: _, ...r } = e as ThreadEvent & { at?: number }; return r; })).toEqual([
      { t: 'user', id: 'k1', text: 'Trim my profile.' },
      // one line, rewritten until something else shows (the commands in between show nothing)
      { t: 'notice', id: 'set-lc-k7', text: 'Model: Sonnet 5.5 · Effort: Max', icon: 'sliders' },
      { t: 'user', id: 'k21', text: '!echo hi' },
      { t: 'user', id: 'k23', text: '/hello' },
    ]);
  });

  it('context used from the transcript: the last reply that read anything, or what a compaction after it left', () => {
    const a = (uuid: string, parentUuid: string | null, usage: Record<string, number>, model = 'claude-opus-5-5') =>
      ({ type: 'assistant', uuid, parentUuid, message: { id: 'm' + uuid, model, role: 'assistant', content: [{ type: 'text', text: 'x' }], usage } });
    const u = (uuid: string, parentUuid: string | null) => ({ type: 'user', uuid, parentUuid, message: { role: 'user', content: 'hi' } });
    const turn = [u('u1', null), a('a1', 'u1', { input_tokens: 5, cache_read_input_tokens: 30000, cache_creation_input_tokens: 1200 })];
    const text = (rows: object[]) => rows.map(r => JSON.stringify(r)).join('\n') + '\n';
    expect(claudeContextUsed(text(turn))).toBe(31205);
    // Claude Code's own answer (/model in the terminal) reads nothing: the reply before it counts
    expect(claudeContextUsed(text([...turn, a('a2', 'a1', { input_tokens: 0, output_tokens: 0 }, '<synthetic>')]))).toBe(31205);
    const boundary = { type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 'a1', compactMetadata: { preTokens: 31205, postTokens: 9467 } };
    expect(claudeContextUsed(text([...turn, boundary]))).toBe(9467);
    expect(claudeContextUsed(text([u('u9', null)]))).toBeNull();
  });

  it('history: /recap reads back as its titled block, from the chat or the terminal', () => {
    const rows = [
      { type: 'user', uuid: 'r1', parentUuid: null, isMeta: true, entrypoint: 'sdk-ts', message: { role: 'user', content: '<local-command-caveat>Caveat</local-command-caveat>' } },
      { type: 'user', uuid: 'r2', parentUuid: 'r1', entrypoint: 'sdk-ts', message: { role: 'user', content: '<command-name>/recap</command-name>\n<command-message>recap</command-message>\n<command-args></command-args>' } },
      { type: 'system', subtype: 'local_command', uuid: 'r3', parentUuid: 'r2', entrypoint: 'sdk-ts', content: '<local-command-stdout>You asked for a three-sentence explanation of what a monad is, and I gave it.</local-command-stdout>' },
    ];
    const block = (id: string) => ({ t: 'notice', id, title: 'Recap', icon: 'clock', text: 'You asked for a three-sentence explanation of what a monad is, and I gave it.' });
    expect(parseClaudeTranscript(rows).events).toEqual([block('lc-r3')]);
    const term = rows.map(r => ({ ...r, entrypoint: 'cli' }));
    expect(parseClaudeTranscript(term).events).toEqual([block('lc-r3')]);
  });

  it("history: a local command sent from the chat (the SDK's entries) still reads back as before", () => {
    const rows = [
      { type: 'user', uuid: 'a1', parentUuid: null, isMeta: true, entrypoint: 'sdk-ts', message: { role: 'user', content: '<local-command-caveat>Caveat</local-command-caveat>' } },
      { type: 'user', uuid: 'a2', parentUuid: 'a1', entrypoint: 'sdk-ts', message: { role: 'user', content: '<command-name>/add-dir</command-name>\n<command-message>add-dir</command-message>\n<command-args>/p/docs</command-args>' } },
      { type: 'system', subtype: 'local_command', uuid: 'a3', parentUuid: 'a2', entrypoint: 'sdk-ts', content: '<local-command-stdout>Added \x1b[1m/p/docs\x1b[22m</local-command-stdout>' },
    ];
    expect(parseClaudeTranscript(rows).events).toEqual([{ t: 'user', id: 'a2', text: '/add-dir /p/docs' }, { t: 'notice', id: 'lc-a3', text: 'Added /p/docs' }]);
  });

  it("history: a subagent's own transcript folds into its turns, its prompt under the id the live stream gives it", () => {
    const { events } = parseClaudeTranscript(subTranscript, 'tuA');
    expect(events.map(e => [e.t, e.id])).toEqual([['user', 'p-tuA'], ['tool', 'tuB'], ['text', 'sm2:0']]);
    expect(events[1]).toMatchObject({ name: 'Bash', out: 'X11', status: 'done' });
  });

  it('reads the transcript by agentId, or finds it through the .meta.json that names the tool call', async () => {
    const home = mkdtempSync(join(tmpdir(), 'skein-sub-'));
    const dir = join(home, '.claude', 'projects', '-p', 'sess', 'subagents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'agent-a08.jsonl'), subTranscript.map(o => JSON.stringify(o)).join('\n'));
    writeFileSync(join(dir, 'agent-a08.meta.json'), JSON.stringify({ agentType: 'general-purpose', toolUseId: 'tuA' }));
    writeFileSync(join(dir, 'agent-zz.meta.json'), JSON.stringify({ agentType: 'Explore', toolUseId: 'tuOther' }));
    const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CFG: process.env.CLAUDE_CONFIG_DIR };
    process.env.HOME = process.env.USERPROFILE = home; delete process.env.CLAUDE_CONFIG_DIR;
    try {
      const local = { id: 'local', name: 'This computer' } as Machine;
      expect((await claudeSubHistory(local, 'sess', 'tuA', 'a08')).events.map(e => e.id)).toEqual(['p-tuA', 'tuB', 'sm2:0']);
      expect((await claudeSubHistory(local, 'sess', 'tuA')).events.map(e => e.id)).toEqual(['p-tuA', 'tuB', 'sm2:0']);
      expect(await claudeSubHistory(local, 'sess', 'tuNone')).toEqual({ events: [] });
    } finally {
      for (const [k, v] of [['HOME', was.HOME], ['USERPROFILE', was.USERPROFILE], ['CLAUDE_CONFIG_DIR', was.CFG]] as const) if (v == null) delete process.env[k]; else process.env[k] = v;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('live: subagent messages (parent_tool_use_id) stream into its event; the task notification ends it', async () => {
    const msgs = [
      { type: 'system', subtype: 'init', session_id: 's' },
      { type: 'assistant', uuid: 'a1', message: { id: 'm1', content: [agentCall] }, parent_tool_use_id: null },
      { type: 'user', uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tuA', content: 'launched' }] }, tool_use_result: launched, parent_tool_use_id: null },
      { type: 'assistant', uuid: 's2', message: { id: 'sm1', content: [{ type: 'tool_use', id: 'tuB', name: 'Bash', input: { command: 'ls' } }] }, parent_tool_use_id: 'tuA', agent_id: 'a08' },
      { type: 'user', uuid: 's3', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tuB', content: 'X11' }] }, parent_tool_use_id: 'tuA', agent_id: 'a08' },
      { type: 'assistant', uuid: 's4', message: { id: 'sm2', content: [{ type: 'text', text: 'It printed X11.' }] }, parent_tool_use_id: 'tuA', agent_id: 'a08' },
      { type: 'system', subtype: 'task_notification', task_id: 'a08', tool_use_id: 'tuA', status: 'completed', output_file: '', summary: '', usage: { total_tokens: 1, tool_uses: 1, duration_ms: 65_000 } },
      { type: 'result', subtype: 'success', duration_ms: 10, is_error: false },
    ];
    let opts: Options | undefined;
    const q: QueryFn = (({ options }: { options: Options }) => { opts = options; return (async function* () { for (const m of msgs) yield m as unknown as SDKMessage; })() as unknown as Query; }) as unknown as QueryFn;
    const h = fakeHost([{ id: 't1', harness: 'claude', sessionId: 's', dir: process.cwd() }]);
    const d = new ClaudeDriver('t1', h.host, async () => q);
    await d.send({ text: 'Count the files with a subagent' });
    await until(() => h.view().some(e => e.t === 'sub' && e.status === 'done'));
    expect(opts?.forwardSubagentText).toBe(true);
    const sub = h.view().find(e => e.t === 'sub') as Extract<ThreadEvent, { t: 'sub' }>;
    expect(sub).toMatchObject({ agent: 'a08', dur: '1m 5s' });
    // the same ids history gives, so the popup merges the two without doubles
    expect(sub.events?.map(e => [e.t, e.id])).toEqual([['user', 'p-tuA'], ['tool', 'tuB'], ['text', 'sm2:0']]);
    await expect(d.send({ text: 'hi', sub: 'tuA' })).rejects.toThrow(/Follow-ups aren't available/);
  });
});

// Shapes from Claude Code 2.1.329 (SDK 0.3.329): a "forked" skill (/code-review) runs as an agent of its own, with no
// tool call. From the chat, the transcript keeps a caveat, your plain '/code-review' and its findings as a
// local_command; its agent's transcript shares your message's promptId. From the terminal, it runs in the background:
// the local_command names the agent (<forked-skill-launch>) and a <task-notification> with that task-id ends it.
describe('Claude forked skills', () => {
  const caveat = (uuid: string, parentUuid: string | null, entrypoint: string) => ({ type: 'user', uuid, parentUuid, isMeta: true, entrypoint, promptId: 'pr1', timestamp: '2026-12-04T17:00:00Z', message: { role: 'user', content: '<local-command-caveat>Caveat</local-command-caveat>' } });
  const typed = (uuid: string, parentUuid: string, entrypoint: string) => ({ type: 'user', uuid, parentUuid, entrypoint, promptId: 'pr1', timestamp: '2026-12-04T17:00:00Z', message: { role: 'user', content: '/code-review' } });
  const lc = (uuid: string, parentUuid: string, content: string, timestamp = '2026-12-04T17:01:05Z') => ({ type: 'system', subtype: 'local_command', uuid, parentUuid, content, timestamp });
  const sideRows = [
    { type: 'user', uuid: 's1', parentUuid: null, isSidechain: true, isMeta: true, promptId: 'pr1', agentId: 'af1', message: { role: 'user', content: [{ type: 'text', text: 'Review the diff.' }] } },
    { type: 'assistant', uuid: 's2', parentUuid: 's1', isSidechain: true, agentId: 'af1', message: { id: 'sm1', role: 'assistant', content: [{ type: 'tool_use', id: 'tuG', name: 'Bash', input: { command: 'git diff' } }] } },
    { type: 'user', uuid: 's3', parentUuid: 's2', isSidechain: true, agentId: 'af1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tuG', content: '+b' }] } },
  ];

  it('history from the chat: your message, the review as a subagent row with how long it ran, then its findings', () => {
    const rows = [caveat('c1', null, 'sdk-ts'), typed('c2', 'c1', 'sdk-ts'), lc('c3', 'c2', '<local-command-stdout>No issues found.\n\nScope: f.txt</local-command-stdout>')];
    expect(parseClaudeTranscript(rows).events.map(e => { const { at: _, ...r } = e as ThreadEvent & { at?: number }; return r; })).toEqual([
      { t: 'user', id: 'c2', text: '/code-review' },
      { t: 'sub', id: 'skill-c2', name: 'general-purpose', task: '/code-review', status: 'done', dur: '1m 5s', events: [] },
      { t: 'text', id: 'lc-c3', text: 'No issues found.\n\nScope: f.txt' },
    ]);
  });

  it('history from the terminal: the row names its agent and runs until the task notification, with no "Running in the background" line', () => {
    const launch = '<local-command-stdout>Running in the background as @code-review</local-command-stdout>\n<forked-skill-launch>{"agentId":"af1","skillName":"code-review"}</forked-skill-launch>';
    const note = { type: 'user', uuid: 'c4', parentUuid: 'c3', entrypoint: 'cli', timestamp: '2026-12-04T17:00:40Z', message: { role: 'user', content: '<task-notification>\n<task-id>af1</task-id>\n<status>completed</status>\n<summary>Agent "/code-review" finished</summary>\n</task-notification>' } };
    const rows = [caveat('c1', null, 'cli'), typed('c2', 'c1', 'cli'), lc('c3', 'c2', launch, '2026-12-04T17:00:01Z')];
    const running = parseClaudeTranscript(rows).events;
    expect(running.map(e => e.t)).toEqual(['user', 'sub']);
    expect(running[1]).toMatchObject({ id: 'skill-c2', status: 'running', agent: 'af1' });
    const reply = { type: 'assistant', uuid: 'c5', parentUuid: 'c4', timestamp: '2026-12-04T17:00:45Z', message: { id: 'm5', role: 'assistant', content: [{ type: 'text', text: 'The review found nothing.' }] } };
    const done = parseClaudeTranscript([...rows, note, reply]).events;
    expect(done.map(e => e.t)).toEqual(['user', 'sub', 'text', 'worked']);
    expect(done[1]).toMatchObject({ status: 'done', dur: '40s', agent: 'af1' });
  });

  it("opens the agent's transcript by the promptId it shares with your message", async () => {
    const home = mkdtempSync(join(tmpdir(), 'skein-fork-'));
    const proj = join(home, '.claude', 'projects', '-p'), dir = join(proj, 'sess', 'subagents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(proj, 'sess.jsonl'), [caveat('c1', null, 'sdk-ts'), typed('c2', 'c1', 'sdk-ts')].map(o => JSON.stringify(o)).join('\n'));
    writeFileSync(join(dir, 'agent-af1.jsonl'), sideRows.map(o => JSON.stringify(o)).join('\n'));
    writeFileSync(join(dir, 'agent-af1.meta.json'), JSON.stringify({ agentType: 'general-purpose' }));
    const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CFG: process.env.CLAUDE_CONFIG_DIR };
    process.env.HOME = process.env.USERPROFILE = home; delete process.env.CLAUDE_CONFIG_DIR;
    try {
      const local = { id: 'local', name: 'This computer' } as Machine;
      expect((await claudeSubHistory(local, 'sess', 'skill-c2')).events.map(e => [e.t, e.id])).toEqual([['tool', 'tuG']]);
    } finally {
      for (const [k, v] of [['HOME', was.HOME], ['USERPROFILE', was.USERPROFILE], ['CLAUDE_CONFIG_DIR', was.CFG]] as const) if (v == null) delete process.env[k]; else process.env[k] = v;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('live: the row shows when the agent starts, its messages (which come once it ends) fill it, and the findings follow', async () => {
    const parent = 'forked-command-code-review';
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const sdk = fakeSdk(async function* () {
      yield { type: 'system', subtype: 'task_started', task_id: 'af1', description: '/code-review', subagent_type: 'general-purpose', task_type: 'local_agent', skip_transcript: true, ambient: true };
      await gate;
      yield { type: 'system', subtype: 'task_notification', task_id: 'af1', status: 'completed', summary: '/code-review', skip_transcript: true, ambient: true };
      yield { type: 'user', uuid: 's1', message: { role: 'user', content: [{ type: 'text', text: 'Review the diff.' }] }, parent_tool_use_id: parent, agent_id: 'af1' };
      yield { type: 'assistant', uuid: 's2', message: { id: 'sm1', content: [{ type: 'tool_use', id: 'tuG', name: 'Bash', input: { command: 'git diff' } }] }, parent_tool_use_id: parent, agent_id: 'af1' };
      yield { type: 'user', uuid: 's3', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tuG', content: '+b' }] }, parent_tool_use_id: parent, agent_id: 'af1' };
      yield { type: 'assistant', uuid: 'r1', parent_tool_use_id: null, message: { id: 'syn', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'No issues found.\n\nScope: f.txt' }] } };
      yield result(0);
    } as () => AsyncGenerator<SDKMessage>);
    const h = fakeHost([{ id: 't1', harness: 'claude', sessionId: 's', dir: process.cwd() }]);
    const d = new ClaudeDriver('t1', h.host, async () => sdk.query);
    await d.send({ text: '/code-review' });
    await until(() => h.view().some(e => e.t === 'sub'));
    const you = h.view().find(e => e.t === 'user')!;
    expect(h.view().find(e => e.t === 'sub')).toMatchObject({ id: 'skill-' + you.id, name: 'general-purpose', task: '/code-review', status: 'running', agent: 'af1' });
    release();
    await until(() => h.view().some(e => e.t === 'text'));
    const sub = h.view().find(e => e.t === 'sub') as Extract<ThreadEvent, { t: 'sub' }>;
    expect(sub.status).toBe('done');
    expect(sub.events?.map(e => [e.t, e.id])).toEqual([['user', 'p-skill-' + you.id], ['tool', 'tuG']]);
    expect(h.view().filter(e => e.t !== 'worked').map(e => e.t)).toEqual(['user', 'sub', 'text']);
    await d.release();
  });
});

// Shapes from Claude Code 2026-11 (SDK 0.3.329): a Bash call with run_in_background returns at once with
// toolUseResult.backgroundTaskId; task_started / task_notification bracket the process, and the transcript keeps a
// <task-notification> naming the tool call and how it ended.
describe('Claude background processes', () => {
  const bash = { type: 'tool_use', id: 'tuS', name: 'Bash', input: { command: 'pnpm dev', run_in_background: true } };
  const launched = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b12' };
  const note = (status: string, summary: string) => `<task-notification>\n<task-id>b12</task-id>\n<tool-use-id>tuS</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;

  it('history: the row runs until its notification, which says how it ended (and is not shown itself)', () => {
    const rows = [
      user('u1', null, 'Start the dev server'),
      asst('a1', 'u1', 'm1', bash),
      user('r1', 'a1', [{ type: 'tool_result', tool_use_id: 'tuS', content: 'Command running in background with ID: b12' }], { toolUseResult: launched }),
    ];
    expect(parseClaudeTranscript(rows.join('\n')).events.find(e => e.id === 'tuS')).toMatchObject({ t: 'tool', status: 'running', bg: 'b12' });
    const ended = [...rows, user('n1', 'r1', note('failed', 'Background command "pnpm dev" failed with exit code 1'))].join('\n');
    const { events } = parseClaudeTranscript(ended);
    expect(events.find(e => e.id === 'tuS')).toMatchObject({ status: 'failed', bg: 'b12', meta: 'exit 1' });
    expect(events.filter(e => e.t === 'user')).toHaveLength(1);
  });

  it('live: lists it, reads its output, stops it; Stop spares it; a turn Claude starts by itself shows as one', async () => {
    let wake!: () => void;
    const later = new Promise<void>(r => (wake = r));
    const sdk = fakeSdk(async function* (_m, _o, n) {
      if (n > 0) { yield result(); return; }
      yield { type: 'assistant', uuid: 'a1', message: { id: 'm1', content: [bash] }, parent_tool_use_id: null } as never;
      yield { type: 'system', subtype: 'task_started', task_id: 'b12', tool_use_id: 'tuS', description: 'pnpm dev', task_type: 'local_bash', is_backgrounded: true } as never;
      yield { type: 'user', uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tuS', content: 'Command running in background with ID: b12' }] }, tool_use_result: launched, parent_tool_use_id: null } as never;
      // a foreground test run that ctrl-b sends to the background
      yield { type: 'system', subtype: 'task_started', task_id: 'b13', tool_use_id: 'tuT', description: 'pnpm test', task_type: 'local_bash', is_backgrounded: false } as never;
      yield { type: 'system', subtype: 'task_updated', task_id: 'b13', patch: { is_backgrounded: true } } as never;
      // housekeeping isn't listed
      yield { type: 'system', subtype: 'task_started', task_id: 'w1', description: 'watch', task_type: 'monitor', is_backgrounded: true, ambient: true } as never;
      yield result();
      await later;
      // it ended after the turn: Claude Code tells the model in a turn of its own
      yield { type: 'system', subtype: 'task_notification', task_id: 'b12', tool_use_id: 'tuS', status: 'completed', output_file: '', summary: 'Background command "pnpm dev" completed (exit code 0)', usage: { total_tokens: 0, tool_uses: 0, duration_ms: 4000 } } as never;
      yield { type: 'assistant', uuid: 'a2', message: { id: 'm2', content: [{ type: 'text', text: 'The server stopped.' }] }, parent_tool_use_id: null } as never;
      yield result(2000);
    });
    const stopped: string[] = [];
    const query: QueryFn = p => Object.assign(sdk.query(p), {
      stopTask: async (id: string) => { stopped.push(id); },
      getTaskOutput: async () => ({ output: '\x1b[32mready\x1b[0m in 300ms\n', total_bytes: 20_000, truncated: true }),
    });
    const h = fakeHost([{ id: 't1', sessionId: 's', dir: process.cwd() }]);
    const d = new ClaudeDriver('t1', h.host, async () => query);
    await d.send({ text: 'Start the dev server' });
    await until(() => h.thread('t1').status === 'idle' && (h.thread('t1').tasks?.length ?? 0) === 2);
    expect(sdk.calls[0].perTaskStopAffordance).toBe(true);
    expect(h.thread('t1').tasks).toMatchObject([
      { id: 'b12', kind: 'shell', label: 'pnpm dev', status: 'running', from: 'tuS' },
      { id: 'b13', kind: 'shell', label: 'pnpm test', status: 'running', from: 'tuT' },
    ]);
    expect(h.view().find(e => e.id === 'tuS')).toMatchObject({ status: 'running', bg: 'b12' });
    expect(await d.taskOutput('b12')).toEqual({ text: 'ready in 300ms\n', truncated: true });
    await d.stopTask('b13');
    expect(stopped).toEqual(['b13']);

    const runs = h.statuses.filter(s => s === 'running').length;
    // between turns the process speaks first, then writes the transcript: what it writes now is the driver's, not
    // another terminal's
    const owns = h.owns();
    wake();
    await until(() => h.owns() > owns);
    await until(() => h.view().some(e => e.t === 'text' && e.text === 'The server stopped.') && h.thread('t1').status === 'idle');
    expect(h.statuses.filter(s => s === 'running').length).toBe(runs + 1);
    expect(h.thread('t1').tasks?.[0]).toMatchObject({ id: 'b12', status: 'done', exit: 0 });
    expect(h.view().find(e => e.id === 'tuS')).toMatchObject({ status: 'done', meta: '4s' });
    expect(h.view().filter(e => e.t === 'worked')).toHaveLength(2);
    // the turn it started by itself carries on the reply's time: from the send to its end, the wait included
    const [w1, w2] = h.view().filter((e): e is Extract<ThreadEvent, { t: 'worked' }> => e.t === 'worked');
    expect(w2.end! - w1.end!).toBeGreaterThanOrEqual(0);
    expect(workedMs(h.view())).toBe(w2.end! - (w1.end! - w1.ms));

    // an ended one can be dismissed; a running one can't; your next message clears the ended ones
    await d.dismissTask('b13'); await d.dismissTask('b12');
    expect(h.thread('t1').tasks?.map(t => t.id)).toEqual(['b13']);
    // the process going away takes its background processes with it
    await d.release();
    expect(h.thread('t1').tasks).toMatchObject([{ id: 'b13', status: 'stopped' }]);
  });
});
