// Against the real Pi with a made-up model: opt in with SKEIN_REAL_PI=1 (pi on PATH; no account, nothing leaves this
// computer). The model is a small server here that does what the last message says.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ThreadEvent, ThreadMeta } from '../../../shared/types';
import { createHarnesses } from '..';
import { fakeHost, tick, until } from '../test/fakes';
import { jsonLines } from '../common';
import { foldEntries } from './fold';
import { branch, piFile } from './history';
import type { PiEntry } from './rpc';

interface Msg { role: string; content: string | { text?: string }[] }
const said = (m: Msg) => (typeof m.content === 'string' ? m.content : m.content.map(c => c.text ?? '').join(''));
/** What you said, as each request to the model had it. */
const heard: string[][] = [];
/** The model answers 'bad' again. */
let fixed = false;

function model(): Server {
  let n = 0;
  return createServer((q, s) => {
    let b = '';
    q.on('data', d => { b += d; });
    q.on('end', async () => {
      const ms = JSON.parse(b).messages as Msg[], users = ms.filter(m => m.role === 'user').map(said), last = ms[ms.length - 1], text = users[users.length - 1];
      heard.push(users);
      if (text === 'bad' && !fixed) { s.writeHead(400, { 'content-type': 'application/json' }); s.end('{"error":{"message":"no such luck"}}'); return; }
      s.writeHead(200, { 'content-type': 'text/event-stream' });
      const w = (delta: object, finish: string | null = null) => s.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm1', choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 900, completion_tokens: 100, total_tokens: 1000 } } : {}) })}\n\n`);
      const call = (name: string, args: object) => { w({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${++n}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }); w({}, 'tool_calls'); };
      const did = last.role !== 'user';
      if (!did && text.startsWith('run ')) call('bash', { command: text.slice(4) });
      else if (!did && text.startsWith('write ')) call('write', { path: text.slice(6), content: 'hi\n' });
      else if (text === 'talk') { for (let i = 0; i < 200 && !s.destroyed; i++) { w({ content: `word${i} ` }); await tick(50); } w({}, 'stop'); }
      else { w({ role: 'assistant', content: 'reply to: ' }); w({ content: text }); w({}, 'stop'); }
      s.end('data: [DONE]\n\n');
    });
  });
}

const text = (e: ThreadEvent) => ('text' in e ? e.text : '');
const bare = (es: ThreadEvent[]) => es.filter(e => e.t !== 'worked' && e.t !== 'notice').map(e => ({ t: e.t, id: e.id, text: text(e), ...('status' in e ? { status: e.status } : {}) }));

describe.skipIf(!process.env.SKEIN_REAL_PI)('real Pi', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skein pi-'))), dir = join(root, 'repo'), agent = join(root, 'agent');
  const was = process.env.PI_CODING_AGENT_DIR, server = model(), hs = createHarnesses();
  beforeAll(async () => {
    mkdirSync(dir); mkdirSync(agent);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const m = (id: string, name: string, reasoning = false) => ({ id, name, reasoning, contextWindow: 10_000 });
    writeFileSync(join(agent, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, apiKey: 'x', api: 'openai-completions', models: [m('m1', 'Fake'), m('m2:8b', 'Fake thinker', true)] } } }));
    writeFileSync(join(agent, 'settings.json'), JSON.stringify({ defaultProvider: 'fake', defaultModel: 'm1' }));
    process.env.PI_CODING_AGENT_DIR = agent;
  });
  afterAll(async () => { await hs.dispose?.(); server.close(); if (was == null) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = was; rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

  const open = (t: Partial<ThreadMeta>[]) => {
    const h = fakeHost(t.map(x => ({ harness: 'pi' as const, dir, ...x })), { has: ['pi'] });
    const idle = (id = 't') => until(() => ['idle', 'error'].includes(h.thread(id).status), 30_000);
    const hist = async (id = 't') => foldEntries(branch(jsonLines(readFileSync((await piFile(h.thread(id).sessionId!, dir))!, 'utf8')) as unknown as PiEntry[]), dir).events;
    return { ...h, m: h.host.machine('local'), idle, d: (id = 't') => hs.driver(h.thread(id), h.host), hist };
  };
  const sid = () => crypto.randomUUID();

  it('chats, steers, queues, stops, and reads the same back from its file', async () => {
    const h = open([{ id: 't', sessionId: sid() }]), d = h.d();
    await d.send({ text: 'hello' });
    await h.idle();
    expect(h.thread('t')).toMatchObject({ status: 'idle', title: 'hello', model: 'fake/m1', ctxTokens: { max: 10_000 } });
    expect(bare(h.view())).toMatchObject([{ t: 'user', text: 'hello' }, { t: 'text', text: 'reply to: hello' }]);

    // a steer joins the turn after the running command; a queued message waits for its end
    await d.send({ text: 'run sleep 1; echo out; exit 3' });
    await until(() => h.view().some(e => e.t === 'tool' && e.status === 'running'), 20_000);
    await d.send({ text: 'steered' });
    await d.send({ text: 'queued', queue: true });
    expect(h.thread('t').steers).toMatchObject([{ text: 'steered' }]);
    expect(h.thread('t').queue).toMatchObject([{ text: 'queued' }]);
    await until(() => h.view().some(e => text(e) === 'reply to: queued'), 20_000);
    await h.idle();
    expect(h.view().find(e => e.t === 'tool')).toMatchObject({ name: 'Bash', kind: 'command', out: 'out', exit: 3, status: 'failed' });
    expect(h.view().filter(e => e.t === 'user')).toMatchObject([{ text: 'hello' }, { text: 'run sleep 1; echo out; exit 3' }, { text: 'steered', steer: true }, { text: 'queued' }]);
    expect(h.thread('t').steers ?? []).toEqual([]);

    // stop mid-reply, with something queued: it waits, paused
    await d.send({ text: 'talk' });
    await until(() => h.view().some(e => e.t === 'text' && !!e.streaming), 20_000);
    await d.send({ text: 'after', queue: true });
    await d.interrupt();
    await h.idle();
    expect(h.view().at(-1)?.t === 'interrupted' || h.view().at(-2)?.t === 'interrupted').toBe(true);
    expect(h.thread('t')).toMatchObject({ queue: [{ text: 'after' }], queuePaused: true });
    await d.dropQueued!(h.thread('t').queue![0].id);

    // stopped during a command
    await d.send({ text: 'run sleep 20' });
    await until(() => h.view().filter(e => e.t === 'tool' && e.status === 'running').length > 0, 20_000);
    await d.interrupt();
    await h.idle();

    await d.send({ text: 'write new.txt' });
    await h.idle();
    expect(readFileSync(join(dir, 'new.txt'), 'utf8')).toBe('hi\n');
    expect(h.view().find(e => e.t === 'edit')).toMatchObject({ path: 'new.txt', add: 1, status: 'done' });
    expect(bare(await h.hist())).toEqual(bare(h.view()));

    // looking at a session writes nothing to it
    await d.release?.();
    const file = (await piFile(h.thread('t').sessionId!, dir))!, before = readFileSync(file, 'utf8');
    await d.open?.();
    await d.release?.();
    expect(readFileSync(file, 'utf8')).toBe(before);
    // and going on from it later keeps the conversation
    await d.send({ text: 'again' });
    await h.idle();
    expect(heard.at(-1)!.slice(0, 1).concat(heard.at(-1)!.slice(-1))).toEqual(['hello', 'again']);
    await d.release?.();
    expect(await hs.sessions!(h.m, 10)).toMatchObject([{ harness: 'pi', sessionId: h.thread('t').sessionId, dir, title: 'hello' }]);
  }, 120_000);

  it('edits a message in place, and forks at a reply', async () => {
    const h = open([{ id: 't', sessionId: sid() }, { id: 'f' }]), d = h.d();
    for (const text of ['one', 'two', 'three']) { await d.send({ text }); await h.idle(); }
    const [, a1, u2] = h.view().filter(e => e.t === 'user' || e.t === 'text');
    await d.release?.();
    h.host.update('f', { parent: { id: 't', at: a1.id } as ThreadMeta['parent'] });
    const made = await hs.start!(h.thread('f'), h.host);
    h.host.update('f', { sessionId: made.sessionId });
    expect(made.sessionId).not.toBe(h.thread('t').sessionId);
    expect((await h.hist('f')).filter(e => e.t === 'user').map(text)).toEqual(['one']);
    const f = h.d('f');
    await f.send({ text: 'fork' });
    await h.idle('f');
    expect(heard.at(-1)).toEqual(['one', 'fork']);

    await d.send({ text: 'two again', rewind: u2.id });
    await h.idle();
    expect(heard.at(-1)).toEqual(['one', 'two again']);
    expect(bare(await h.hist())).toEqual(bare(h.view({ id: u2.id, after: 0 })).filter(e => !/two$|three$|fork$/.test(e.text)));
    await d.send({ text: '', retry: true });
    await h.idle();
    expect(heard.at(-1)).toEqual(['one', 'two again']);

    // a turn the model failed, then tried again
    await d.send({ text: 'bad' });
    await h.idle();
    expect(h.thread('t').status).toBe('error');
    expect(h.view().find(e => e.t === 'error')).toMatchObject({ text: expect.stringContaining('no such luck') });
    fixed = true;
    await d.send({ text: '', retry: true });
    await h.idle();
    expect(h.thread('t').status).toBe('idle');
    expect(heard.at(-1)).toEqual(['one', 'two again', 'bad']);
    expect((await h.hist()).some(e => e.t === 'error')).toBe(false);
    await Promise.all([d.release?.(), f.release?.()]);
  }, 120_000);

  it('lists its models and commands, and switches model and thinking level', async () => {
    const h = open([{ id: 't', sessionId: sid(), model: 'fake/m2:8b', effort: 'high' }]);
    const o = await hs.options!(h.m, 'pi');
    // (the environment may hold keys of other providers)
    expect(o).toMatchObject({ source: 'harness', perms: [] });
    expect(o.models[0]).toMatchObject({ id: 'fake/m1', label: 'Fake', isDefault: true, efforts: [] });
    expect(o.models.find(x => x.id === 'fake/m2:8b')?.efforts).toContain('high');
    mkdirSync(join(agent, 'prompts'));
    writeFileSync(join(agent, 'prompts', 'tidy.md'), '---\ndescription: Tidy up\n---\nTidy $1');
    expect((await hs.commands!(h.m, 'pi', dir)).skills).toMatchObject([{ cmd: '/tidy', hint: 'Tidy up' }]);
    const d = h.d();
    await d.send({ text: 'hello' });
    await h.idle();
    const file = readFileSync((await piFile(h.thread('t').sessionId!, dir))!, 'utf8');
    expect(file).toContain('"modelId":"m2:8b"');
    expect(file).toContain('"thinkingLevel":"high"');
    expect(await d.info!('/status')).toMatchObject({ title: 'Status' });
    await d.release?.();
    expect(existsSync(join(agent, 'sessions'))).toBe(true);
    expect(readdirSync(join(agent, 'sessions'))).toHaveLength(1);
  }, 120_000);
});
