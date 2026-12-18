// The Skein MCP: one HTTP server on this computer's 127.0.0.1 that every thread's harness connects to (MCP's
// Streamable HTTP transport, answered as plain JSON: none of the tools stream). Each session gets a URL with a token
// of its own (/mcp/<token>), and the token is how a call knows which thread is asking. A harness on an SSH machine
// reaches it through a reverse forward (core/forward Reverses).
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { log } from '../log';

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Reads only: harnesses that ask before a tool runs needn't for these. */
  readOnly?: boolean;
  /** What the call answers: text for the model. Throwing answers with an error result (isError), the message as its text. */
  run(caller: string, args: Record<string, unknown>): Promise<string>;
}

/** What the server asks of Skein: the tools, and the instructions for a session (who the thread is, its group, its
 *  parent and children), read when the harness connects. */
export interface McpHost {
  tools: McpTool[];
  instructions(caller: string): string;
}

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: Record<string, unknown> };

export class SkeinMcp {
  private server: Server | null = null;
  private port_ = 0;
  private tokens = new Map<string, string>();
  private byThread = new Map<string, string>();

  constructor(private host: McpHost) {}

  /** Listen on a free port of 127.0.0.1. */
  async start(): Promise<number> {
    if (this.server) return this.port_;
    const s = createServer((req, res) => void this.handle(req, res).catch(e => { log('mcp', (e as Error).message); if (!res.headersSent) res.writeHead(500).end(); }));
    await new Promise<void>((ok, fail) => { s.once('error', fail); s.listen(0, '127.0.0.1', () => ok()); });
    const a = s.address();
    this.port_ = a && typeof a === 'object' ? a.port : 0;
    this.server = s;
    return this.port_;
  }

  get port() { return this.port_; }

  /** The thread's path on the server (one token per thread, kept while the app runs). */
  path(thread: string): string {
    let t = this.byThread.get(thread);
    if (!t) { t = randomBytes(18).toString('base64url'); this.byThread.set(thread, t); this.tokens.set(t, thread); }
    return `/mcp/${t}`;
  }

  /** Answer one JSON-RPC message for a thread (exported for tests through `call`). null: a notification. */
  async rpc(caller: string, m: Rpc): Promise<object | null> {
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: m.id ?? null, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id ?? null, error: { code, message } });
    if (m.id === undefined || m.id === null) return null;
    switch (m.method) {
      case 'initialize': {
        const asked = String(m.params?.protocolVersion ?? '');
        return reply({
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'skein', title: 'Skein', version: '1' },
          instructions: this.host.instructions(caller),
        });
      }
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: this.host.tools.map(({ name, description, inputSchema, readOnly }) => ({ name, description, inputSchema, annotations: { readOnlyHint: !!readOnly, destructiveHint: false, openWorldHint: false } })) });
      case 'tools/call': {
        const name = String(m.params?.name ?? ''), tool = this.host.tools.find(t => t.name === name);
        if (!tool) return fail(-32602, `Unknown tool: ${name}`);
        try { return reply({ content: [{ type: 'text', text: await tool.run(caller, (m.params?.arguments ?? {}) as Record<string, unknown>) }] }); }
        catch (e) { return reply({ content: [{ type: 'text', text: (e as Error).message }], isError: true }); }
      }
      default: return fail(-32601, `Method not found: ${m.method}`);
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const tok = /^\/mcp\/([\w-]+)$/.exec(req.url ?? '')?.[1];
    const caller = tok ? this.tokens.get(tok) : undefined;
    if (!caller) { res.writeHead(404).end(); return; }
    // nothing to push to a session, so no event stream; ending a session needs nothing either
    if (req.method === 'GET') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
    if (req.method === 'DELETE') { res.writeHead(200).end(); return; }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 4 << 20) { res.writeHead(413).end(); return; } }
    let msg: Rpc | Rpc[];
    try { msg = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })); return; }
    const out = Array.isArray(msg) ? (await Promise.all(msg.map(x => this.rpc(caller, x)))).filter(Boolean) : await this.rpc(caller, msg);
    if (out === null || (Array.isArray(out) && !out.length)) { res.writeHead(202).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
  }

  dispose() { this.server?.close(); this.server = null; }
}
