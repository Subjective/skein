// The Skein MCP: its HTTP transport, and its tools against a fake Skein.
import { afterEach, describe, expect, it } from 'vitest';
import type { Group, Machine, Queued, ThreadMeta } from '../../shared/types';
import { askLine, fromText, parseFrom, splitFrom } from '../../shared/skein';
import { deliver, splitQueued, type QueueChat } from '../../shared/deliver';
import { SkeinMcp } from './mcp';
import { installSkill } from './skill';
import { compact, skeinTools, type SkeinCtx } from './tools';

const meta = (id: string, x: Partial<ThreadMeta> = {}): ThreadMeta => ({ id, harness: 'claude', machine: 'local', dir: '/w', title: id, createdAt: 0, updatedAt: 0, status: 'idle', ...x });

function fake() {
  const threads = new Map<string, ThreadMeta>([['a', meta('a', { group: 'g1' })], ['b', meta('b', { group: 'g1', spawnedBy: 'a', status: 'running' })], ['c', meta('c')]]);
  let groups: Group[] = [{ id: 'g1', name: 'Skein', color: 'violet', createdAt: 0 }];
  const sent: [string, string][] = [];
  const saved: [string, string, string][] = [];
  const configured: [string, object][] = [];
  let n = 0, qn = 0;
  // a thread's queue as the drivers keep it: a message with queue waits while a turn runs, else it goes in now
  const steered: [string, string][] = [];
  const setQ = (id: string, q: Queued[]) => void threads.set(id, { ...threads.get(id)!, queue: q });
  const chat: QueueChat = {
    send: async (id, m) => {
      const t = threads.get(id)!;
      if (m.queue && (t.status === 'running' || t.status === 'wait')) setQ(id, [...(t.queue ?? []), { id: 'q' + ++qn, text: m.text }]);
      else (t.status === 'running' ? steered : sent).push([id, m.text]);
    },
    editQueued: async (id, q, text) => setQ(id, threads.get(id)!.queue!.map(x => (x.id === q ? { ...x, text } : x))),
    dropQueued: async (id, q) => setQ(id, threads.get(id)!.queue!.filter(x => x.id !== q)),
    orderQueue: async (id, ids) => { const q = threads.get(id)!.queue!; setQ(id, ids.map(i => q.find(x => x.id === i)!)); },
  };
  const ctx: SkeinCtx = {
    threads: () => [...threads.values()],
    thread: id => threads.get(id),
    update: (id, p) => { const t = { ...threads.get(id)!, ...p }; threads.set(id, t); return t; },
    configure: async (id, p) => { configured.push([id, p]); const t = { ...threads.get(id)!, ...p }; threads.set(id, t); return t; },
    machines: () => [{ id: 'local', name: 'This PC', link: 'up', has: ['claude', 'codex'] } as Machine],
    groups: {
      list: () => groups, get: id => groups.find(g => g.id === id), find: r => groups.find(g => g.id === r || g.name === r),
      create: (name, color) => { const g: Group = { id: 'g' + (groups.length + 1), name, color: color ?? 'blue', createdAt: 0 }; groups = [...groups, g]; return g; },
      update: (id, p) => { const g = { ...groups.find(x => x.id === id)!, ...p } as Group; groups = groups.map(x => (x.id === id ? g : x)); return g; },
    },
    create: async spec => { const t = meta('n' + ++n, { ...spec, dir: spec.dir }); threads.set(t.id, t); return t; },
    send: (id, text, o) => deliver(chat, id2 => threads.get(id2)!, id, text, o),
    history: async () => [{ t: 'user', id: 'u', text: 'hi' }, { t: 'tool', id: 'x', name: 'Bash', arg: 'ls', status: 'done' }, { t: 'text', id: 'r', text: 'done' }],
    layout: async op => ({ op }),
    save: async (m, path, text) => { saved.push([m, path, text]); return path.replace('~', '/home/me'); },
    options: async (_m, h) => ({ source: 'harness', perms: [], efforts: [{ id: 'medium', label: 'Medium' }], models: h === 'codex'
      ? [{ id: 'astra-6.3', label: 'Astra 6.3', efforts: ['low', 'medium', 'high'] }, { id: 'astra-6.3-mini', label: 'Astra 6.3 mini', efforts: [] }]
      : [{ id: 'opus', label: 'Opus 5.5', efforts: ['high'] }] }),
  };
  return { ctx, chat, threads, sent, steered, setQ, saved, configured, host: skeinTools(ctx) };
}
const call = async (f: ReturnType<typeof fake>, caller: string, name: string, args: Record<string, unknown> = {}) => {
  const t = f.host.tools.find(x => x.name === name)!;
  return t.run(caller, args);
};

describe('Skein MCP tools', () => {
  it('starts a thread in the caller\'s group, as its child, and sends the prompt', async () => {
    const f = fake();
    const out = await call(f, 'a', 'start_thread', { prompt: 'Build the store\nwith tests', title: 'Store' });
    expect(out).toMatch(/^Started \[Store\]\(skein:\/\/thread\/n1\) \(thread n1, local:\/w, group "Skein"\)/);
    expect(f.threads.get('n1')).toMatchObject({ group: 'g1', spawnedBy: 'a', named: true, harness: 'claude', dir: '/w' });
    expect(f.sent).toEqual([['n1', 'Build the store\nwith tests']]);
  });

  it('messages a thread as from the caller: steered into a working turn, a new turn when idle', async () => {
    const f = fake();
    expect(await call(f, 'a', 'message_thread', { thread: 'b', message: 'rebase' })).toBe('Steered into [b](skein://thread/b) (working): it reads your message in its current turn.');
    expect(parseFrom(f.steered[0][1])).toEqual({ thread: 'a', title: 'a', text: 'rebase' });
    expect(await call(f, 'a', 'message_thread', { thread: 'c', message: 'go' })).toBe('Sent to [c](skein://thread/c): it was idle, so it started a turn with your message.');
    await expect(call(f, 'a', 'message_thread', { thread: 'a', message: 'x' })).rejects.toThrow('That is you');
    await expect(call(f, 'a', 'message_thread', { thread: 'zz', message: 'x' })).rejects.toThrow('No thread');
  });

  it('lists the group by default, the children, or all, and marks the caller', async () => {
    const f = fake();
    expect(JSON.parse(await call(f, 'a', 'list_threads')).map((t: { id: string }) => t.id).sort()).toEqual(['a', 'b']);
    expect(JSON.parse(await call(f, 'a', 'list_threads', { scope: 'children' })).map((t: { id: string }) => t.id)).toEqual(['b']);
    expect(JSON.parse(await call(f, 'a', 'list_threads', { scope: 'all' }))).toHaveLength(3);
    expect(JSON.parse(await call(f, 'a', 'list_threads')).find((t: { id: string }) => t.id === 'a').you).toBe(true);
  });

  it('start_thread takes a mode no looser than the caller\'s, and carries the caller\'s level across harnesses', async () => {
    const f = fake();
    let made: { harness?: string; perm?: string } = {};
    const create = f.ctx.create; f.ctx.create = async spec => { made = spec; return create(spec); };
    f.threads.set('a', { ...f.threads.get('a')!, perm: 'acceptEdits' });
    await call(f, 'a', 'start_thread', { prompt: 'go', mode: 'Plan mode' });
    expect(made.perm).toBe('plan');
    await call(f, 'a', 'start_thread', { prompt: 'go' });
    expect(made.perm).toBe('acceptEdits');
    await call(f, 'a', 'start_thread', { prompt: 'go', harness: 'codex' });
    expect(made.perm).toBe('auto');   // Codex has no accept-edits level: the next one down, ask for approval
    await expect(call(f, 'a', 'start_thread', { prompt: 'go', mode: 'bypassPermissions' })).rejects.toThrow(/do more than you may \(Accept edits\)/);
    await expect(call(f, 'a', 'start_thread', { prompt: 'go', harness: 'codex', mode: 'yolo' })).rejects.toThrow(/Modes: Read only \(read-only\)/);
    f.threads.set('a', { ...f.threads.get('a')!, perm: 'auto' });
    await call(f, 'a', 'start_thread', { prompt: 'go', harness: 'codex' });
    expect(made.perm).toBe('auto-review');
    // Pi runs everything without asking: only for a caller that may do the same
    f.ctx.machines = () => [{ id: 'local', name: 'This PC', link: 'up', has: ['claude', 'pi'] }];
    await expect(call(f, 'a', 'start_thread', { prompt: 'go', harness: 'pi' })).rejects.toThrow(/Pi runs everything without asking/);
    f.threads.set('a', { ...f.threads.get('a')!, perm: 'bypassPermissions' });
    await call(f, 'a', 'start_thread', { prompt: 'go', harness: 'pi' });
    expect(made).toMatchObject({ harness: 'pi', perm: undefined });
  });

  it('queues behind the turn, batching thread messages that wait next to each other but never the user\'s', async () => {
    const f = fake();
    f.threads.set('c', meta('c', { status: 'running' }));
    expect(await call(f, 'a', 'message_thread', { thread: 'c', message: 'one', deliver: 'queue' })).toBe('Queued for [c](skein://thread/c) (working): next in its queue.');
    expect(await call(f, 'b', 'message_thread', { thread: 'c', message: 'two', deliver: 'queue' })).toBe('Queued for [c](skein://thread/c) (working): in one batch with 1 other thread message, next in its queue.');
    expect(f.threads.get('c')!.queue!.length).toBe(1);
    expect(splitFrom(f.threads.get('c')!.queue![0].text)!.map(p => [p.thread, p.text])).toEqual([['a', 'one'], ['b', 'two']]);
    // the user's own message breaks the batch: the next thread message is an item of its own
    f.setQ('c', [...f.threads.get('c')!.queue!, { id: 'mine', text: 'from the user' }]);
    expect(await call(f, 'a', 'message_thread', { thread: 'c', message: 'three', deliver: 'queue' })).toBe('Queued for [c](skein://thread/c) (working): 2 queued messages ahead.');
    expect(f.threads.get('c')!.queue!.map(q => q.text)).toEqual([expect.any(String), 'from the user', fromText('a', 'a', 'three')]);
    // waiting on the user: a steer waits in the queue too
    f.threads.set('d', meta('d', { status: 'wait' }));
    expect(await call(f, 'a', 'message_thread', { thread: 'd', message: 'x' })).toBe('Queued for [d](skein://thread/d) (waiting on the user): next in its queue.');
    expect(f.steered).toEqual([]);
  });

  it('a steer takes the sender\'s own queued messages along, and leaves other threads\' where they are', async () => {
    const f = fake();
    f.threads.set('c', meta('c', { status: 'running' }));
    await call(f, 'a', 'message_thread', { thread: 'c', message: 'first', deliver: 'queue' });
    await call(f, 'b', 'message_thread', { thread: 'c', message: 'theirs', deliver: 'queue' });
    expect(await call(f, 'a', 'message_thread', { thread: 'c', message: 'now' })).toBe('Steered into [c](skein://thread/c) (working): it reads your message in its current turn, with 1 message of yours that were queued there.');
    expect(splitFrom(f.steered[0][1])!.map(p => p.text)).toEqual(['first', 'now']);
    expect(f.threads.get('c')!.queue!.map(q => splitFrom(q.text)!.map(p => p.text))).toEqual([['theirs']]);
  });

  it('splits a batch into one queued message each, in its place', async () => {
    const f = fake();
    f.threads.set('c', meta('c', { status: 'running' }));
    await call(f, 'a', 'message_thread', { thread: 'c', message: 'one', deliver: 'queue' });
    await call(f, 'b', 'message_thread', { thread: 'c', message: 'two', deliver: 'queue' });
    f.setQ('c', [...f.threads.get('c')!.queue!, { id: 'mine', text: 'user' }]);
    await splitQueued(f.chat, id => f.threads.get(id)!, 'c', f.threads.get('c')!.queue![0].id);
    expect(f.threads.get('c')!.queue!.map(q => parseFrom(q.text)?.text ?? q.text)).toEqual(['one', 'two', 'user']);
  });

  it('list_threads shows how many messages wait in each queue', async () => {
    const f = fake();
    f.setQ('b', [{ id: 'q', text: 'x' }]);
    const rows = JSON.parse(await call(f, 'a', 'list_threads'));
    expect(rows.find((r: { id: string }) => r.id === 'b').queued).toBe(1);
  });

  it('message_thread switches the thread\'s model and effort first, and sends nothing when the switch is impossible', async () => {
    const f = fake();
    f.threads.set('c', { ...f.threads.get('c')!, harness: 'codex', model: 'astra-6.3-mini' });
    const out = await call(f, 'a', 'message_thread', { thread: 'c', message: 'think harder', model: 'Astra 6.3', effort: 'High' });
    expect(f.configured).toEqual([['c', { model: 'astra-6.3', effort: 'high' }]]);
    expect(out).toMatch(/Switched it to model Astra 6\.3, effort high\./);
    expect(f.sent.length).toBe(1);
    await expect(call(f, 'a', 'message_thread', { thread: 'c', message: 'x', model: 'Opus 5.5' })).rejects.toThrow(/No model "Opus 5\.5" for Codex on This PC\. Models there: Astra 6\.3 \(astra-6\.3\)/);
    await expect(call(f, 'a', 'message_thread', { thread: 'c', message: 'x', effort: 'max' })).rejects.toThrow(/No effort "max" for Astra 6\.3\. Efforts: low, medium, high/);
    expect(f.sent.length).toBe(1);   // neither was sent
    await call(f, 'a', 'message_thread', { thread: 'c', message: 'plain' });
    expect(f.configured.length).toBe(1);
  });

  it('makes a group for a caller in none, and moves threads between groups', async () => {
    const f = fake();
    const g = JSON.parse(await call(f, 'c', 'update_group', { name: 'Ticker', color: 'green' }));
    expect(f.threads.get('c')!.group).toBe(g.id);
    expect(await call(f, 'c', 'move_thread', { thread: 'a', group: 'Ticker' })).toMatch(/with the 1 thread under it/);
    expect(f.threads.get('a')!.group).toBe(g.id);
    expect(f.threads.get('b')!.group).toBe(g.id);   // the thread it started goes with it
    await call(f, 'c', 'move_thread', { thread: 'a', group: null });
    expect(f.threads.get('a')!.group).toBeUndefined();
    expect(f.threads.get('b')!.group).toBeUndefined();
    await expect(call(f, 'c', 'update_group', { color: 'mauve' })).rejects.toThrow();
  });

  it('archives only itself and its children, and not while they work', async () => {
    const f = fake();
    await expect(call(f, 'c', 'archive_thread', { thread: 'a' })).rejects.toThrow('only yourself');
    await expect(call(f, 'a', 'archive_thread', { thread: 'b' })).rejects.toThrow('still working');
  });

  it('tells a session who it is, its group, parent and children', () => {
    const f = fake();
    expect(f.host.instructions('b')).toMatch(/\[a\]\(skein:\/\/thread\/a\).*started you/);
    expect(f.host.instructions('a')).toMatch(/You started: \[b\]/);
    expect(f.host.instructions('a')).toMatch(/group is "Skein"/);
    expect(f.host.instructions('b')).toMatch(/link what you made: PRs by their URL, files as \[name\]\(skein:\/\/file\/local\/<absolute path>\)/);
    expect(f.host.instructions('a')).toMatch(/you alone keep its data file/);
  });

  it('puts a pending approval in one line for pages', () => {
    expect(askLine({ requestId: 'r', kind: 'command', title: 'Run this command?', body: '\n  ssh -R 0:127.0.0.1:4977 linux\nmore', options: [] })).toBe('Run this command: ssh -R 0:127.0.0.1:4977 linux');
    expect(askLine({ requestId: 'r', kind: 'question', title: 'Questions', body: '', options: [], questions: [{ id: 'q', text: 'Which format?', options: [] }] })).toBe('Questions: Which format?');
    expect(askLine({ requestId: 'r', kind: 'other', title: 'Allow?', body: 'x'.repeat(300), options: [] })).toHaveLength(140);
  });

  it('reads a thread compactly', () => {
    expect(compact([{ t: 'user', id: 'u', text: 'one' }, { t: 'text', id: 'r', text: 'two' }, { t: 'user', id: 'u2', text: 'three' }], 2)).toBe('(1 earlier lines left out)\nAssistant: two\nUser: three');
    expect(compact([{ t: 'edit', id: 'e', path: 'a.ts', add: 1, del: 2, status: 'done' }, { t: 'edit', id: 'f', path: 'b.ts', add: 1, del: 0, status: 'failed', out: 'no match' }], 5)).toBe('  [edited a.ts +1 -2]\n  [edited b.ts (failed)]');
    expect(fromText('t1', 'A [b]', 'hi')).toBe('Message from another thread, [A b](skein://thread/t1), not from the user:\n\nhi');
    // a thread's messages read as that thread's, not the user's; a batch as each sender's
    expect(compact([{ t: 'user', id: 'u', text: fromText('t1', 'A', 'hi') + '\n\n' + fromText('t2', 'B', 'yo') }], 5)).toBe('From thread [A](skein://thread/t1): hi\nFrom thread [B](skein://thread/t2): yo');
    // what older Skeins wrote still reads as from a thread
    expect(parseFrom('Message from thread [A](skein://thread/t1):\n\nhi')).toEqual({ thread: 't1', title: 'A', text: 'hi' });
  });
});

describe('Skein MCP over HTTP', () => {
  let mcp: SkeinMcp | null = null;
  afterEach(() => mcp?.dispose());
  it('answers initialize, tools/list and tools/call for the token\'s thread, and refuses other paths', async () => {
    const f = fake();
    mcp = new SkeinMcp(f.host);
    const port = await mcp.start(), url = `http://127.0.0.1:${port}${mcp.path('a')}`;
    const post = (body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
    const init: any = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })).json();
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'skein' } });
    expect(init.result.instructions).toMatch(/You are \[a\]/);
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list: any = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    expect(list.result.tools.map((t: { name: string }) => t.name)).toContain('start_thread');
    const r: any = await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'message_thread', arguments: { thread: 'zz', message: 'x' } } })).json();
    expect(r.result).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringMatching(/No thread/) }] });
    expect((await fetch(`http://127.0.0.1:${port}/mcp/nope`, { method: 'POST', body: '{}' })).status).toBe(404);
  });
});

describe('skein tools across harnesses', () => {
  it('list_machines shows each machine with its harnesses and their models', async () => {
    const f = fake();
    const r = JSON.parse(await call(f, 'a', 'list_machines'));
    expect(r[0]).toMatchObject({ id: 'local', connected: true });
    expect(r[0].harnesses.map((h: any) => h.harness)).toEqual(['claude', 'codex']);
    expect(r[0].harnesses[1].models[0]).toEqual({ id: 'astra-6.3', name: 'Astra 6.3', efforts: ['low', 'medium', 'high'] });
  });
  it('start_thread takes a harness and a model by display name, and names the options when they are wrong', async () => {
    const f = fake();
    await call(f, 'a', 'start_thread', { prompt: 'go', harness: 'Codex', model: 'Astra 6.3', effort: 'High' });
    const t = [...f.threads.values()].find(x => x.id.startsWith('n'))!;
    expect(t).toMatchObject({ harness: 'codex', model: 'astra-6.3', effort: 'high' });
    await expect(call(f, 'a', 'start_thread', { prompt: 'go', harness: 'codex', model: 'Astra 9' })).rejects.toThrow(/Astra 6\.3 \(astra-6\.3\)/);
    await expect(call(f, 'a', 'start_thread', { prompt: 'go', harness: 'agy' })).rejects.toThrow(/not installed/);
    await expect(call(f, 'a', 'start_thread', { prompt: 'go', harness: 'gemini' })).rejects.toThrow(/Not a harness/);
  });
});

describe('read_thread full', () => {
  it('writes the whole transcript as JSONL on the caller\'s machine and answers its path', async () => {
    const f = fake();
    const r = await call(f, 'a', 'read_thread', { thread: 'b', full: true });
    expect(r).toMatch(/to \/home\/me\/\.skein\/transcripts\/b\.jsonl on local: 3 lines/);
    const [m, , text] = f.saved[0];
    expect(m).toBe('local');
    expect(text.trim().split('\n').map(l => JSON.parse(l).t)).toEqual(['user', 'tool', 'text']);
  });
});

describe('rename_thread', () => {
  it('renames the caller by default and marks it named; refuses a stranger', async () => {
    const f = fake();
    expect(await call(f, 'a', 'rename_thread', { title: 'Coordinator' })).toMatch(/Renamed to \[Coordinator\]/);
    expect(f.threads.get('a')).toMatchObject({ title: 'Coordinator', named: true });
    await call(f, 'a', 'rename_thread', { thread: 'b', title: 'Child' });
    expect(f.threads.get('b')!.title).toBe('Child');
  });
});

describe('the skein-pages skill', () => {
  it('goes to the skills folder of each harness on the machine, and is rewritten only when it changed', async () => {
    const disk = new Map<string, string>();
    const fs = { read: async (_m: Machine, p: string) => { if (!disk.has(p)) throw new Error('ENOENT'); return disk.get(p)!; }, write: async (_m: Machine, p: string, t: string) => { disk.set(p, t); } };
    const m = { id: 'box', name: 'box', link: 'up', has: ['claude', 'agy'] } as Machine;
    expect((await installSkill(m, fs)).sort()).toEqual(['~/.agents/skills/skein-coordinator/SKILL.md', '~/.agents/skills/skein-pages/SKILL.md', '~/.agents/skills/skein-pages/dashboard.html', '~/.claude/skills/skein-coordinator/SKILL.md', '~/.claude/skills/skein-pages/SKILL.md', '~/.claude/skills/skein-pages/dashboard.html']);
    expect(disk.get('~/.agents/skills/skein-coordinator/SKILL.md')).toMatch(/^---\nname: skein-coordinator\n[\s\S]*`deliver: "queue"`/);
    expect(await installSkill(m, fs)).toEqual([]);
    expect(disk.get('~/.claude/skills/skein-pages/SKILL.md')).toMatch(/^---\nname: skein-pages\ndescription: /);
    disk.set('~/.agents/skills/skein-pages/dashboard.html', 'old');
    expect(await installSkill(m, fs)).toEqual(['~/.agents/skills/skein-pages/dashboard.html']);
    expect(await installSkill({ ...m, has: [] }, fs)).toEqual([]);
  });
});
