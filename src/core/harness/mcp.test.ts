// /mcp: how each harness's server status becomes the popup's rows (shared/commands McpServer).
import { describe, expect, it } from 'vitest';
import { mcpServer } from './claude/driver';
import { codexMcpServer } from './codex/driver';
import type { McpServerStatus } from './codex/protocol/v2/McpServerStatus';

const codex = (x: Partial<McpServerStatus>): McpServerStatus => ({
  name: 'echo', runtimeStatus: 'connected', pluginId: null, httpOrigin: null, serverInfo: null, serverCapabilities: null, toolListMeta: null,
  tools: {}, toolsError: null, resources: [], resourceTemplates: [], authStatus: 'unsupported', ...x,
});
const user = { file: '/home/me/.codex/config.toml', source: 'User', target: 'node srv.mjs' };

describe('Claude Code servers', () => {
  it('reads a pending server as connecting, and offers what the SDK can do', () => {
    expect(mcpServer({ name: 'gh', status: 'pending', scope: 'project', config: { type: 'stdio', command: 'npx', args: ['-y', 'gh-mcp'] } }))
      .toEqual({ name: 'gh', state: 'connecting', source: 'Project (.mcp.json)', target: 'npx -y gh-mcp', tools: [], can: ['reconnect', 'toggle'] });
    expect(mcpServer({ name: 'linear', status: 'connected', scope: 'user', config: { type: 'http', url: 'https://mcp.linear.app/mcp' }, tools: [{ name: 'list', description: 'List issues' }, { name: 'get' }] }))
      .toMatchObject({ state: 'connected', source: 'User', target: 'https://mcp.linear.app/mcp', tools: [{ name: 'list', description: 'List issues' }, { name: 'get' }] });
    // signing in has no SDK call, and a reconnect only fails until then
    expect(mcpServer({ name: 'figma', status: 'needs-auth', source: 'plugin', scope: 'dynamic' }).can).toEqual(['toggle']);
    expect(mcpServer({ name: 'figma', status: 'needs-auth', source: 'plugin', scope: 'dynamic' }).source).toBe('Plugin');
    expect(mcpServer({ name: 'x', status: 'disabled' }).can).toEqual(['toggle']);
  });
});

describe('Codex servers', () => {
  it('maps the runtime state, with its tools, config file and sign-in', () => {
    expect(codexMcpServer(codex({ tools: { echo: { name: 'echo', description: 'Echo', inputSchema: {} } } }), user, true))
      .toEqual({ name: 'echo', state: 'connected', source: 'User', target: 'node srv.mjs', tools: [{ name: 'echo', description: 'Echo' }], can: ['reconnect', 'toggle'] });
    expect(codexMcpServer(codex({ runtimeStatus: 'starting' }), user, true).state).toBe('connecting');
    // reloaded: it starts with the thread's next message
    expect(codexMcpServer(codex({ runtimeStatus: 'notStarted' }), user, true).state).toBe('idle');
    expect(codexMcpServer(codex({ runtimeStatus: 'disabled' }), user, true)).toMatchObject({ state: 'disabled', can: ['toggle'] });
    const auth = codex({ runtimeStatus: 'authenticationRequired', authStatus: 'notLoggedIn', httpOrigin: 'https://mcp.notion.com' });
    expect(codexMcpServer(auth, undefined, true)).toMatchObject({ state: 'needs-auth', target: 'https://mcp.notion.com', can: ['reconnect', 'login'] });
    // over SSH the sign-in page's callback is on the other machine
    expect(codexMcpServer(auth, undefined, false).can).toEqual(['reconnect']);
    expect(codexMcpServer(auth, undefined, true, "Couldn't sign in: denied").error).toBe("Couldn't sign in: denied");
    // a plugin's server isn't in a config file of yours
    expect(codexMcpServer(codex({ pluginId: 'p1' }), undefined, true)).toMatchObject({ source: 'Plugin', can: ['reconnect'] });
  });

  it('keeps the reason of a failure, not the transport type names Codex quotes after it', () => {
    const x = codexMcpServer(codex({ runtimeStatus: 'failed', toolsError: 'MCP startup failed: handshaking with MCP server failed: Send message error Transport [codex_rmcp_client::Foo<Bar>] error: Auth required' }), user, true);
    expect(x.error).toBe('MCP startup failed: handshaking with MCP server failed');
  });
});
