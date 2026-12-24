// Sample transcripts and a pretend agent for the chat view in a plain browser (`pnpm dev:web`).
// Mirrors the mockup's data so every chat state can be looked at and tested:
// a running turn with subagents, approvals (1 of 3), a terminal-driven mirror, errors, side chats.
import type { ChatSend, NewThread, SkeinEvent } from '@shared/api';
import type { Harness, Question, QuestionAnswer, Queued, ThreadEvent, ThreadMeta } from '@shared/types';
import { answeredNote, answerWords } from '@shared/questions';
import { commandKind, type CommandInfo, type McpAction, type McpDone, type McpServer } from '@shared/commands';
import { SettingsNotices } from '@shared/models';
import { fromText } from '@shared/skein';

const shot = 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360" font-family="system-ui,sans-serif">
<rect width="640" height="360" fill="#1b1b1b"/><rect width="150" height="360" fill="#151515"/>
<rect x="190" y="44" width="300" height="10" rx="5" fill="#444"/><rect x="190" y="68" width="390" height="10" rx="5" fill="#333"/>
<rect x="182" y="238" width="426" height="84" rx="18" fill="#2c2c2c"/><rect x="202" y="287" width="62" height="24" rx="12" fill="#3d3d3d"/>
<text x="233" y="303" font-size="11" fill="#ddd" text-anchor="middle">Paste</text><circle cx="582" cy="296" r="14" fill="#ececec"/></svg>`);

const restoreDiff = `@@ -41,6 +41,7 @@
 export async function restore(id: string) {
-  const last = store.lastActive(id)
-  await lock.acquire(id)
+  await lock.acquire(id)
+  await store.flushed(id)
+  const last = store.lastActive(id)
   try {
     return await hydrate(id, last)`;

let n = 0;
const id = () => 'e' + ++n;
/** What the pretend agent asks when a message starts with "ask" (QuestionTray). */
const ASK: Question[] = [
  { id: '0', header: 'Storage', text: 'Where should restored sessions keep their state?', other: true, options: [
    { label: 'SQLite', description: 'One file per machine; survives crashes and concurrent writers' },
    { label: 'JSON files', description: 'What the app uses today; simplest to read and diff' },
    { label: 'In memory', description: 'Fastest, but lost when the app restarts' }] },
  { id: '1', header: 'Checks', text: 'Which checks should run before this merges?', multi: true, other: true, options: [
    { label: 'Unit tests' }, { label: 'UI tests', description: 'About 12 minutes on Linux' }, { label: 'Type check' }, { label: 'Windows build' }] },
  { id: '2', header: 'Naming', text: 'What should the new command be called?', other: true, options: [
    { label: '/restore', description: 'Matches the menu item' }, { label: '/resume', description: 'Matches Claude Code and Codex' }] },
];
const ASK_NAME: Question = { id: 'n', header: 'Branch', text: 'What should the new branch be called?', other: true, options: [] };
/** Every kind of Markdown a reply draws, as an agent wrote it: a sample file in a fence whose inner fence ends the
 *  outer one early, so the rest draws as Markdown and the last fence holds a wide line under a blank one
 *  (tests/ui chat "reader: j / k through every kind of Markdown"). */
const DIAGRAM_MD = [
  'How a message reaches the agent:', '',
  '```mermaid', 'flowchart LR', '  C[Composer] -->|send| Q{Running?}', '  Q -->|yes| U[Queue]', '  Q -->|no| A[Agent]', '  U --> A', '```', '',
  'And one with a typo:', '',
  '```mermaid', 'flowchart LR', '  A --> ', '```', '',
  'That is the whole path.',
].join('\n');
const SAMPLE_MD = [
  'Here is a sample that shows every element:', '', '```markdown', '# Heading 1', '', 'Some **bold**, *italic* and `code`.', '',
  ...Array.from({ length: 14 }, (_, i) => `- Item ${i + 1}`), '', '> This is a quote.', '> > Nested quotes work too.', '', '## Code Block', '',
  '```js', 'function greet(name) {', '  return `Hello, ${name}!`;', '}', '```', '', '## Table', '', '| Name | Role | Status |', '| --- | --- | --- |',
  '| Alice | Engineer | **Active** |', '| Bob | Designer | Away |', '| Charlie | **Team Lead** | Active |', '', '## Horizontal Rule', '', '---', '',
  '## List', '', '- First item', '  - Nested item', '- Second item', '', '1. Step one', '2. Step two', '', '> A quote after the list.', '',
  '## Footnote', '', 'Here\'s a sentence with a footnote.[^1]', '', '[^1]: This is the footnote text, with **bold** inside.', '```', '',
  'The code block in the middle uses triple backticks inside the outer block. If you paste this into a file, use four backticks for the outer fence so the inner one stays inside it.',
].join('\n');
const RECAP = 'You asked why session restores sometimes read a stale `lastActive`, and the cause was a read before the store flushed. The fix takes the restore lock and waits for the flush before reading, with a regression test added. Next: run the full suite and open the PR.';
const user = (text: string, images?: string[]): ThreadEvent => ({ t: 'user', id: id(), text, images });
/** A message you send has its time, as the drivers stamp it. */
/** Whether a forked skill (/code-review) shows its agent's row (off: the chat before it did). */
const FORKED_ROW = true;
const REVIEW = '**1 finding**\n\n1. `sessions/restore.ts:42`: `restore()` reads `lastActive` before the flush wait finishes, so a thread restored during a save can come back with the previous time.';
const sent = (m: { text: string; images?: string[] }): ThreadEvent => ({ ...user(m.text, m.images), at: Date.now() } as ThreadEvent);
const text = (s: string): ThreadEvent => ({ t: 'text', id: id(), text: s });
type ToolX = Partial<Pick<Extract<ThreadEvent, { t: 'tool' }>, 'out' | 'meta' | 'status' | 'desc' | 'at' | 'ms' | 'exit' | 'params'>>;
const tool = (name: string, arg: string, x: ToolX = {}): ThreadEvent => ({ t: 'tool', id: id(), name, arg, status: 'done', ...x });

export const histories: Record<string, ThreadEvent[]> = {
  t1: [
    user('Sessions sometimes restore with a stale `lastActive`. Find the race and fix it.'),
    { t: 'thinking', id: id(), text: 'The restore path and the store write can interleave. Check the order of the lock and the read.\n\n' },   // Claude's thinking ends in blank lines
    text('The restore path reads `lastActive` before the store has flushed, so a restore that lands mid-write sees the old value.'),
    tool('Read', 'sessions/restore.ts', { meta: '84 lines' }),
    tool('Grep', 'lastActive', { meta: '6 matches' }),
    tool('ToolSearch', 'select:TodoWrite', { params: [['query', 'select:TodoWrite'], ['max_results', '1']], out: 'TodoWrite', ms: 300 }),
    text('The fix is to take the restore lock and wait for the flush **before** reading, not after.'),
    { t: 'edit', id: id(), path: 'sessions/restore.ts', add: 3, del: 2, diff: restoreDiff, status: 'done' },
    { t: 'todo', id: id(), items: [{ text: 'Reproduce the race', done: true }, { text: 'Take the lock before the read', done: true }, { text: 'Add a regression test', done: false }, { text: 'Run the full suite', done: false }] },
    // 25s of work, then a turn Claude Code started by itself when a background subagent reported back: the reply
    // worked for 2m 10s (its first stretch's start to its last one's end), not 25s
    { t: 'worked', id: id(), ms: 25_000, end: 1_780_000_000_000 },
    { t: 'worked', id: id(), ms: 12_000, end: 1_780_000_105_000 },
    user('Add a regression test too.'),
    tool('Bash', 'pnpm test sessions', { desc: 'Run the sessions tests', ms: 4_200, out: ' PASS  sessions/store.test.ts\n PASS  sessions/lock.test.ts\n\nTests: 21 passed, 21 total' }),
    { t: 'sub', id: 'g1', name: 'Explore', task: 'Find every caller of lastActive', status: 'done', dur: '38s', model: 'claude-haiku-4-5', events: [
      tool('Grep', 'lastActive', { meta: '6 matches' }), tool('Read', 'sessions/store.ts', { meta: '140 lines' }),
      text('Three callers: `restore()`, `touch()` and the export job. Only `restore()` reads before the flush.')] },
    { t: 'sub', id: 'g3', name: 'Review', task: 'Check lock ordering in restore.ts', status: 'done', dur: '1m 4s', events: [
      tool('Read', 'sessions/restore.ts', { meta: '84 lines' }), text('The lock is taken before the flush wait and released in `finally`. No ordering problem.')] },
    // takes follow-ups, as a Codex sub-agent does (Claude Code's take none: their popups say so)
    { t: 'sub', id: 'g2', name: 'Test runner', task: 'Run the sessions suite and report failures', status: 'running', dur: '42s', followUps: true, events: [
      tool('Bash', 'pnpm test sessions', { out: ' PASS  sessions/store.test.ts\n PASS  sessions/lock.test.ts' })] },
  ],
  t2: [
    user('Why does the paste button look misaligned here?', [shot]),
    text('The button sits in a flex row with no `align-items`, so it stretches to the row height and its label drops 3px below the baseline of the text beside it.'),
    tool('Read', 'ui/composer.css', { meta: '212 lines' }),
    { t: 'edit', id: id(), path: 'ui/composer.css', add: 2, del: 1, status: 'done', diff: '@@ -88,5 +88,6 @@\n .composer-foot {\n   display: flex;\n-  gap: 4px;\n+  gap: 6px;\n+  align-items: center;\n }' },
    text('I would like to rebuild and take a new screenshot to confirm.'),
    { t: 'approval', id: 'a1', request: { requestId: 'r1', kind: 'command', title: 'Run this command?', body: 'pnpm build && pnpm shot composer', detail: 'Rebuild the UI and capture the composer', options: [{ id: 'allow', label: 'Allow', primary: true }, { id: 'always', label: 'Always allow' }, { id: 'deny', label: 'Deny' }] } },
    { t: 'approval', id: 'a2', request: { requestId: 'r2', kind: 'command', title: 'Run this command?', body: 'pnpm test ui/composer', detail: 'Check the composer tests still pass', from: 'Test runner', options: [{ id: 'allow', label: 'Allow', primary: true }, { id: 'always', label: 'Always allow' }, { id: 'deny', label: 'Deny' }] } },
    { t: 'approval', id: 'a3', request: { requestId: 'r3', kind: 'command', title: 'Run this command?', body: 'git stash list', detail: 'See if older composer work was stashed', from: 'Explore', options: [{ id: 'allow', label: 'Allow', primary: true }, { id: 'always', label: 'Always allow' }, { id: 'deny', label: 'Deny' }] } },
  ],
  t3: [
    { ...user('Add a timestamp to each message in the Markdown export.'), at: Date.now() - 1440 * 60_000 } as ThreadEvent,
    { t: 'edit', id: id(), path: 'export/markdown.ts', add: 9, del: 2, status: 'done' },
    text('Each exported message now starts with its local time in `HH:mm` and the date appears once per day.'),
  ],
  t4: [
    user('My PowerShell profile takes two seconds to load. Trim it.'),
    text('Most of the time is `oh-my-posh` initialising on every shell. Caching its init script brings startup to about 300 ms.'),
  ],
  t5: [
    user('Split `worker.py` into a consumer and a retry policy. Keep behaviour identical.'),
    tool('Read', 'queue/worker.py', { meta: '412 lines' }),
    text('The retry logic is tangled into `handle()`. I will lift it into `RetryPolicy` first, then move the consume loop.'),
    { t: 'edit', id: id(), path: 'queue/retry.py', add: 58, del: 0, status: 'done' },
    // still running: its box (open it) shows what it has printed so far and how long it has run
    tool('Shell', 'pytest tests/queue -x -q', { status: 'running', at: Date.now() - 23_000, out: 'tests/queue/test_retry.py ........\ntests/queue/test_worker.py ......' }),
  ],
  t6: [
    { ...user('The orders-by-account query got slow last week. Profile it.'), at: Date.now() - 3 * 3600_000 } as ThreadEvent,
    // Codex writes no summary: the row is the command itself
    tool('Shell', 'cd ~/repo/trade-ticker && PGOPTIONS="-c statement_timeout=0" psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f bench/explain_orders.sql', { ms: 1_900, out: 'Seq Scan on orders  (cost=0.00..48211.40 rows=1203 width=96)\n  Filter: (account_id = 4471)\nExecution Time: 1840.221 ms' }),
    text('It is a sequential scan. The index on `(account_id, created_at)` was dropped in migration `0042`. Put it back:\n\n```sql\nCREATE INDEX orders_account_created\n  ON orders (account_id, created_at);\n```\n\nThen run the plan again.'),
    { t: 'notice', id: id(), text: 'Context compacted to continue' },
    text('With the index back, p95 drops from 1.8 s to about 40 ms. The migration is ready to review.'),
    { ...user('Is it safe to build during business hours?'), at: Date.now() - 15 * 60_000 } as ThreadEvent,
    text('Yes, with `CONCURRENTLY` it does not lock writes ([docs](https://www.postgresql.org/docs/current/sql-createindex.html)):\n\n- build it on a **replica** first\n- then on the primary\n\n1. check the plan\n2. drop the old one'),
  ],
  t7: [
    { ...user('Convert the INI loader configs to TOML and keep the old keys working.'), at: Date.now() - 31 * 60_000 } as ThreadEvent,
    { t: 'edit', id: id(), path: 'loaders/config.py', add: 41, del: 17, status: 'done' },
    { t: 'edit', id: id(), path: 'loaders/compat.py', add: 23, del: 0, status: 'done' },
    { t: 'edit', id: id(), path: 'configs/orders.toml', add: 12, del: 0, status: 'done' },
    { t: 'edit', id: id(), path: 'configs/orders.ini', add: 0, del: 11, status: 'done' },
    { t: 'edit', id: id(), path: 'tests/test_config.py', add: 18, del: 4, status: 'done' },
    { t: 'edit', id: id(), path: 'loaders/config.py', add: 2, del: 1, status: 'done' },
    text('All 14 loader configs are converted. Old INI keys still load through a shim that logs a deprecation warning once per key.'),
    // a long command (a script written inline) shows its first lines, with Show all
    tool('Bash', `python - <<'EOF'\nimport tomllib, configparser, pathlib\nfor ini in pathlib.Path('configs').glob('*.ini'):\n    old = configparser.ConfigParser(); old.read(ini)\n    new = tomllib.loads(ini.with_suffix('.toml').read_text())\n    for s in old.sections():\n        for k, v in old[s].items():\n            assert str(new[s][k]) == v, (ini.name, s, k)\nprint('every key matches')\nEOF`,
      { desc: 'Check every INI key survived the TOML conversion', ms: 640, out: 'every key matches' }),
  ],
  t8: [
    user('CI fails on install. Regenerate the lockfile.'),
    tool('Shell', 'pnpm install --lockfile-only', { out: 'ERR_PNPM_FETCH_503  registry unavailable', status: 'failed', exit: 1, ms: 3_400 }),
    text('The registry is down, so I will point pnpm at the mirror.'),
    { t: 'edit', id: id(), path: '.npmrc', add: 1, del: 1, status: 'failed', diff: '@@ -1,1 +1,1 @@\n-registry=https://registry.npmjs.org\n+registry=https://npm.internal', out: 'String to replace not found in file.\nString: registry=https://registry.npmjs.org' },
    { t: 'error', id: id(), kind: 'rate', text: 'Rate limit reached. Resets at 3:40 PM' },
  ],
  // thread groups: g0 coordinates the threads it started (the Skein MCP's start_thread); they talk with message_thread
  g0: [
    { ...user('Build the thread groups spec as stacked PRs: store, sidebar view, the Skein MCP and thread chips. Start a thread for each and keep me posted.'), at: Date.now() - 200 * 60_000 } as ThreadEvent,
    { t: 'thinking', id: id(), text: 'Store first, everything reads it. The MCP needs linux for the SSH path, so start it there.' },
    tool('Read', 'docs/DECISIONS.md', { meta: '412 lines' }),
    tool('skein: list_threads', '', { params: [['scope', 'group']], out: '1 thread (you)', ms: 120 }),
    tool('skein: start_thread', '', { params: [['title', 'Thread store and groups'], ['harness', 'codex'], ['machine', 'This PC'], ['cwd', '~/projects/skein'], ['prompt', 'Add a Skein thread store and move archiving onto it. Open a PR when green.']], out: 'Started [Thread store and groups](skein://thread/g1) (thread g1, group "Skein: thread groups"). Mention it in your reply with that link.', ms: 900 }),
    tool('skein: start_thread', '', { params: [['title', 'Groups view in the sidebar'], ['harness', 'claude'], ['machine', 'This PC'], ['cwd', '~/projects/skein'], ['prompt', 'Add the Groups view to the sidebar.']], out: 'Started [Groups view in the sidebar](skein://thread/g2) (thread g2, group "Skein: thread groups"). Mention it in your reply with that link.', ms: 900 }),
    tool('skein: start_thread', '', { params: [['title', 'Skein MCP server'], ['harness', 'claude'], ['machine', 'linux'], ['cwd', '~/src/skein-mcp'], ['prompt', 'Build the Skein MCP server and test it over SSH.']], out: 'Started [Skein MCP server](skein://thread/g3) (thread g3, group "Skein: thread groups"). Mention it in your reply with that link.', ms: 900 }),
    tool('skein: start_thread', '', { params: [['title', 'Thread chips in replies'], ['harness', 'agy'], ['machine', 'This PC'], ['cwd', '~/projects/skein'], ['prompt', 'Render skein://thread links as chips.']], out: 'Started [Thread chips in replies](skein://thread/g5) (thread g5, group "Skein: thread groups"). Mention it in your reply with that link.', ms: 900 }),
    { t: 'worked', id: id(), ms: 48_000 },
    text('Four threads are running:\n\n- [Thread store and groups](skein://thread/g1) goes first, because the others read it.\n- [Groups view in the sidebar](skein://thread/g2) builds on the store.\n- [Skein MCP server](skein://thread/g3) runs on linux, so the SSH path gets tested from the start.\n- [Thread chips in replies](skein://thread/g5) draws these links.'),
    { ...user(fromText('g1', 'Thread store and groups', 'Thread store is in. `core/threads/store.ts` keeps machine, cwd, harness, group, parent and archived for every thread, and archiving moved onto it. [PR #226](https://github.com/Subjective/skein/pull/226) is green.')), at: Date.now() - 140 * 60_000 } as ThreadEvent,
    tool('skein: message_thread', '', { params: [['thread', 'g2'], ['message', 'The store merged in #226. Rebase onto main and read groups from it.']], out: 'Delivered to [Groups view in the sidebar](skein://thread/g2). It is busy, so the message is queued there.', ms: 40 }),
    { t: 'worked', id: id(), ms: 6_000 },
    text('Merged #226. I told [Groups view in the sidebar](skein://thread/g2) to rebase onto it.'),
    { ...user('Merge #227 once the Windows job is green.'), at: Date.now() - 50 * 60_000 } as ThreadEvent,
    tool('Bash', 'gh pr checks 227 --watch', { ms: 252_000, desc: 'Wait for the PR checks', out: 'build (ubuntu)   pass   2m10s\nbuild (windows)  pass   4m12s' }),
    tool('Bash', 'gh pr merge 227 --squash', { ms: 2_100, out: '✓ Squashed and merged pull request #227' }),
    { t: 'worked', id: id(), ms: 258_000 },
    text('Merged #227. Windows passed in 4m12s.'),
    { ...user('Ask the MCP thread to add a whoami tool so a thread can find its own id.'), at: Date.now() - 60_000 } as ThreadEvent,
    tool('skein: message_thread', '', { params: [['thread', 'g3'], ['message', 'Please add a whoami tool to the Skein MCP: it returns the calling thread id, its group and its parent. Read the id from SKEIN_THREAD_ID.']], out: 'Delivered to [Skein MCP server](skein://thread/g3). It is waiting on an approval, so the message is queued there.', ms: 38 }),
    { t: 'worked', id: id(), ms: 5_000 },
    text('Asked [Skein MCP server](skein://thread/g3) to add whoami. It is waiting on your approval for the inspector install, so the message sits in its queue until you answer.'),
  ],
  g1: [
    { ...user('Add a Skein thread store: machine, cwd, harness, group, parent (fork, side or spawned) and archived. Move archiving onto it. Open a PR when green.'), at: Date.now() - 190 * 60_000 } as ThreadEvent,
    tool('Shell', 'rg -n "archived" src/core', { ms: 300, out: 'src/core/threads.ts:41\nsrc/core/side.ts:88' }),
    { t: 'edit', id: id(), path: 'src/core/threads/store.ts', add: 142, del: 0, status: 'done' },
    { t: 'edit', id: id(), path: 'src/core/threads.ts', add: 18, del: 31, status: 'done' },
    tool('Shell', 'pnpm test core/threads', { ms: 5_800, out: 'Tests: 34 passed, 34 total' }),
    tool('skein: message_thread', '', { params: [['thread', 'g0'], ['message', 'Thread store is in. core/threads/store.ts keeps machine, cwd, harness, group, parent and archived for every thread, and archiving moved onto it. PR #226 is green.']], out: 'Delivered to [Coordinate thread groups](skein://thread/g0).', ms: 35 }),
    { t: 'worked', id: id(), ms: 412_000 },
    text('Done. [PR #226](https://github.com/Subjective/skein/pull/226) adds the store and moves archiving onto it; the old `archived.json` is read once and folded in.'),
  ],
  g3: [
    { ...user('Build the Skein MCP server: get_group, list_groups, update_group, list_threads, read_thread, start_thread, message_thread, archive_thread, move_thread, get_layout and set_layout. Test it over SSH from linux.'), at: Date.now() - 170 * 60_000 } as ThreadEvent,
    { t: 'edit', id: id(), path: 'src/core/mcp/server.ts', add: 288, del: 0, status: 'done' },
    tool('skein: start_thread', '', { params: [['title', 'Eval the MCP tool picks'], ['harness', 'codex'], ['machine', 'linux'], ['cwd', '~/src/skein-mcp'], ['prompt', 'Check models pick the right tool from 40 prompts.']], out: 'Started [Eval the MCP tool picks](skein://thread/g4) (thread g4, group "Skein: thread groups"). Mention it in your reply with that link.', ms: 900 }),
    text('The server builds and lists its 11 tools. I started [Eval the MCP tool picks](skein://thread/g4) to check models pick the right tool from 40 prompts.'),
    { ...user('Run the inspector against it too.'), at: Date.now() - 4 * 60_000 } as ThreadEvent,
    tool('Bash', 'npm i -g @modelcontextprotocol/inspector', { status: 'running', desc: 'Install the MCP inspector' }),
    { t: 'approval', id: 'ga1', request: { requestId: 'gr1', kind: 'command', title: 'Run this command?', body: 'npm i -g @modelcontextprotocol/inspector', detail: 'Install the MCP inspector to exercise the server', options: [{ id: 'allow', label: 'Allow', primary: true }, { id: 'always', label: 'Always allow' }, { id: 'deny', label: 'Deny' }] } },
  ],
  // a long thread: more messages of yours than the timeline rail has room for
  // every 7th item changes a file (the timeline's green dot)
  s2: Array.from({ length: 70 }, (_, i) => [user(`Backlog item ${i + 1}: what is left?`),
    ...(i % 7 === 3 ? [{ t: 'edit', id: id(), path: `backlog/item-${i + 1}.md`, add: 1, del: 1, status: 'done' } as ThreadEvent] : []),
    text(`Item ${i + 1} needs one more test, then it can close.`)]).flat(),
  // a side chat of t1, branched at its first reply
  s1: [user('Why not a mutex here instead of a lock file?'),
    text('A mutex only covers one process. Restore runs in both the server and the CLI, so the lock file is the cross-process option. `sessions/lock.ts` already takes it; a mutex would only add a second, weaker layer.')],
};

// ?turns=N makes "Walk through the backlog" a long, rich thread (for measuring speed)
const turnsScene = typeof location !== 'undefined' ? Number(new URLSearchParams(location.search).get('turns') || 0) : 0;
if (turnsScene > 0) histories.s2 = Array.from({ length: turnsScene }, (_, i) => [
  user(`Step ${i + 1}: find why \`restore()\` reads a stale value and fix it.`),
  { t: 'thinking', id: id(), text: 'Check the order of the lock and the read, then the flush.' } as ThreadEvent,
  tool('Read', `sessions/restore-${i}.ts`, { meta: '84 lines' }),
  tool('Grep', 'lastActive', { meta: '6 matches' }),
  tool('Bash', 'pnpm test sessions', { desc: 'Run the sessions tests', ms: 4_200, out: ' PASS  sessions/store.test.ts\n PASS  sessions/lock.test.ts\n\nTests: 21 passed, 21 total' }),
  { t: 'edit', id: id(), path: `sessions/restore-${i}.ts`, add: 3, del: 2, diff: restoreDiff, status: 'done' } as ThreadEvent,
  text(`The restore path reads \`lastActive\` **before** the store flushed. The fix:\n\n\`\`\`ts\nawait lock.acquire(id)\nawait store.flushed(id)\nconst last = store.lastActive(id)\n\`\`\`\n\n| File | Change |\n| --- | --- |\n| restore.ts | lock first |\n| store.ts | flush wait |\n\nSee [restore.ts](sessions/restore.ts) and https://example.com/issue/${i}.`),
  { t: 'worked', id: id(), ms: 30_000 + i * 1000 } as ThreadEvent,
]).flat();

/** Side chats and other extra threads the sample starts with. */
export const extraThreads = (T: (id: string, h: Harness, m: string, dir: string, title: string, age: number, x?: Partial<ThreadMeta>) => ThreadMeta) => [
  T('s1', 'claude', 'local', '~/projects/skein', 'Why not a mutex here?', 3, { side: true, parent: { id: 't1', at: histories.t1[2].id } }),
  T('s2', 'claude', 'local', '~/projects/dotfiles', 'Walk through the backlog', 8000),
];

/** The pretend agent: streams a short reply, asks nothing, and answers approvals. */
export function fakeChat(emit: (e: SkeinEvent) => void, threads: ThreadMeta[]) {
  const ev = (thread: string) => (histories[thread] ||= []);
  const status = (th: string, s: ThreadMeta['status']) => { const t = threads.find(x => x.id === th); if (t) { t.status = s; t.updatedAt = Date.now(); emit({ type: 'thread', thread: { ...t } }); } };
  const push = (thread: string, event: ThreadEvent, replace = false) => {
    const list = ev(thread), i = list.findIndex(x => x.id === event.id);
    if (i >= 0) list[i] = event; else list.push(event);
    settings.seen(thread, event.id);
    emit({ type: 'chat', thread, event, replace });
  };
  // a model, effort or permissions change leaves its notice, as in the app (main/services)
  const settings = new SettingsNotices(push, id);
  const timers = new Map<string, ReturnType<typeof setTimeout>[]>();
  const later = (thread: string, ms: number, f: () => void) => { const t = setTimeout(f, ms); timers.set(thread, [...(timers.get(thread) || []), t]); };
  const reply = (thread: string, words: string, x = 1) => {
    status(thread, 'running');
    const rid = id(), parts = words.split(' ');
    later(thread, 500 * x, () => push(thread, tool('Read', 'README.md', { meta: '120 lines' })));
    parts.forEach((_, i) => later(thread, (900 + i * 40) * x, () => push(thread, { t: 'text', id: rid, text: parts.slice(0, i + 1).join(' '), streaming: i < parts.length - 1 }, true)));
    later(thread, (950 + parts.length * 40) * x, () => { push(thread, { t: 'worked', id: id(), ms: 2_000 }); status(thread, 'idle'); next(thread); });
  };
  // the queue (ThreadMeta.queue): each waits for the turn before it to end, then starts a turn of its own
  const th = (thread: string) => threads.find(x => x.id === thread)!;
  const setQueue = (thread: string, q: Queued[], paused = th(thread).queuePaused) => {
    const t = th(thread); t.queue = q; t.queuePaused = q.length ? paused : false; emit({ type: 'thread', thread: { ...t } });
  };
  // background processes (ThreadMeta.tasks): a dev server, a test watcher and a subagent still running, a build that
  // ended; what each printed answers chat.taskOutput (fakeApi)
  const background = (thread: string) => {
    const t = th(thread), now = Date.now();
    push(thread, { t: 'tool', id: 'bgrow0', name: 'Bash', arg: 'pnpm build', status: 'done', bg: 'bg4', meta: '1m 12s' });
    push(thread, { t: 'tool', id: 'bgrow1', name: 'Bash', arg: 'pnpm dev', desc: 'Start the dev server', status: 'running', bg: 'bg1' });
    push(thread, { t: 'sub', id: 'bgsub', name: 'Test runner', task: 'Run the sessions suite and report failures', status: 'running', dur: '42s', events: [
      tool('Bash', 'pnpm test sessions', { out: ' PASS  sessions/store.test.ts\n PASS  sessions/lock.test.ts' })] });
    t.tasks = [
      { id: 'bg1', kind: 'shell', label: 'Start the dev server', cmd: 'pnpm dev', status: 'running', started: now - 252_000, from: 'bgrow1' },
      { id: 'bg2', kind: 'shell', label: 'pnpm vitest --watch sessions', status: 'running', started: now - 96_000 },
      { id: 'bg3', kind: 'agent', label: 'Test runner: Run the sessions suite and report failures', status: 'running', started: now - 42_000, from: 'bgsub' },
      { id: 'bg4', kind: 'shell', label: 'pnpm build', status: 'done', started: now - 410_000, ended: now - 338_000, from: 'bgrow0' },
    ];
    emit({ type: 'thread', thread: { ...t } });
  };
  const turn = (thread: string, m: { text: string; images?: string[] }) => {
    push(thread, sent(m));
    reply(thread, 'This is the browser preview, so no agent is attached. In the app the reply streams in here, and the same turn shows in the thread\'s terminal view.');
  };
  const held = new Map<string, string>();   // thread → the queued message being edited, which waits
  // each thread's MCP servers (/mcp): linear is still connecting the first time it's asked
  const mcps = new Map<string, McpServer[]>();
  const tools = (n: number, what: string) => Array.from({ length: n }, (_, i) => ({ name: `${what}_${i + 1}`, ...(i % 3 ? { description: `Does ${what} thing number ${i + 1} and returns what it found` } : {}) }));
  const mcpOf = (thread: string) => mcps.get(thread) ?? mcps.set(thread, [
    { name: 'linear', state: 'connecting', source: 'User', target: 'https://mcp.linear.app/mcp', tools: [], can: ['reconnect', 'toggle'] },
    { name: 'github', state: 'connected', source: 'Project (.mcp.json)', target: 'npx -y @modelcontextprotocol/server-github', tools: tools(41, 'github'), can: ['reconnect', 'toggle'] },
    { name: 'figma', state: 'needs-auth', source: 'claude.ai', tools: [], can: ['reconnect', 'toggle', ...(th(thread).harness === 'codex' ? ['login' as const] : [])] },
    { name: 'sentry', state: 'failed', source: 'User', target: 'npx @sentry/mcp-server', error: 'spawn npx ENOENT', tools: [], can: ['reconnect', 'toggle'] },
  ]).get(thread)!;
  const settle = (thread: string) => setTimeout(() => mcps.set(thread, mcpOf(thread).map(x => (x.state === 'connecting' ? { ...x, state: 'connected', tools: tools(12, x.name) } : x))), 600);
  const next = (thread: string) => {
    const t = th(thread), [head, ...rest] = t.queue ?? [];
    if (!head || t.queuePaused || t.status === 'running' || held.get(thread) === head.id) return;
    setQueue(thread, rest); turn(thread, head);
  };
  let qn = 0;
  // a steer waits above the composer until the agent reads it (ThreadMeta.steers): at its next step, or, when the
  // turn has ended by then, as the next turn
  const setSteers = (thread: string, steers: Queued[]) => { const t = th(thread); t.steers = steers; emit({ type: 'thread', thread: { ...t } }); };
  const steer = (thread: string, m: { text: string; images?: string[] }, then?: () => void) => {
    const s = { id: 's' + ++qn, text: m.text, ...(m.images?.length ? { images: m.images } : {}) };
    setSteers(thread, [...(th(thread).steers ?? []), s]);
    later(thread, 1200, () => {
      setSteers(thread, (th(thread).steers ?? []).filter(x => x !== s));
      push(thread, th(thread).status === 'running' ? { ...sent(m), steer: true } as ThreadEvent : sent(m));
      then?.();
    });
  };
  const queue = {
    steer: async (thread: string, qid: string) => {
      const t = th(thread), m = t.queue?.find(x => x.id === qid); if (!m) return;
      setQueue(thread, t.queue!.filter(x => x !== m));
      if (t.status === 'running') steer(thread, m); else turn(thread, m);
    },
    remove: async (thread: string, qid: string) => setQueue(thread, (th(thread).queue ?? []).filter(x => x.id !== qid)),
    edit: async (thread: string, qid: string, text: string, images?: string[]) => setQueue(thread, (th(thread).queue ?? []).map(x => x.id === qid ? { ...x, text, images: images ?? x.images } : x)),
    order: async (thread: string, ids: string[]) => { const q = th(thread).queue ?? []; setQueue(thread, ids.map(i => q.find(x => x.id === i)!).filter(Boolean)); },
    resume: async (thread: string) => { setQueue(thread, th(thread).queue ?? [], false); next(thread); },
    hold: async (thread: string, qid: string | null) => { if (qid) held.set(thread, qid); else { held.delete(thread); next(thread); } },
  };
  // the turn a message of yours starts, or goes on with
  const work = (thread: string, m: ChatSend) => {
    // say "background" and the agent starts background processes (tests/ui background)
    if (/\bbackground\b/i.test(m.text)) background(thread);
    // say "parallel" and three tool calls run at once (a folded run with a spinner) and end with the turn (tests/ui chat "G while tool calls run")
    if (/\bparallel\b/i.test(m.text)) {
      const x = /\bslowly\b/i.test(m.text) ? 8 : 1, ts = [tool('Read', 'sessions/restore.ts'), tool('Grep', 'lastActive'), tool('Shell', 'pnpm test sessions')];
      later(thread, 200 * x, () => ts.forEach(t => push(thread, { ...t, status: 'running' } as ThreadEvent)));
      later(thread, 700 * x, () => ts.forEach(t => push(thread, t, true)));
    }
    if (th(thread).queuePaused) setQueue(thread, th(thread).queue ?? [], false);   // a turn you start resumes the queue
    // ask for "links" and the reply holds every kind a reply links to (tests/ui chat "links in a reply");
    // ask for "images" and the reply shows the project's screenshot, and one image that isn't there (tests/ui chat)
    // ask for a "diagram" and the reply draws a Mermaid flowchart, then one that can't be drawn (tests/ui chat)
    // ask for a "markdown sample" and the reply draws every kind of Markdown (tests/ui chat "reader: j / k through every kind of Markdown")
    // ask for "paths" and the reply names files in inline code: some there, some not (tests/ui chat "paths in inline code")
    // say "slowly" and the turn takes 8 times as long (tests/ui chat "a running turn's Working line")
    reply(thread, /\bimages\b/i.test(m.text) ? 'Here is the screenshot:\n\n![The app](docs/screenshot.png)\n\nAnd one that is gone: ![Old logo](docs/old-logo.png)'
      : /\bdiagram\b/i.test(m.text) ? DIAGRAM_MD
      : /\bmarkdown sample\b/i.test(m.text) ? SAMPLE_MD
      : /\bpaths\b/i.test(m.text) ? 'Saved `C:\\Users\\you\\Pictures\\fun.png`. The types are in `sessions/types.ts:2`, the hosts in `/etc/hosts`; `sessions/missing.ts` is gone, `sessions` is a folder and `foo.bar` is code.'
      : /\blinks\b/i.test(m.text) ? `See [the README](README.md#L3), [the types](${th(thread).dir}/sessions/types.ts:2), [Open the mockup HTML](mockups/index.html), [the docs](https://example.com/skein) and [an odd one](ftp://example.com/x). The preview runs at http://localhost:3020/d/stuff?ho=da&ha=sa.`
      : 'This is the browser preview, so no agent is attached. In the app the reply streams in here, and the same turn shows in the thread\'s terminal view.', /\bslowly\b/i.test(m.text) ? 8 : 1);
  };
  return {
    settings,
    history: async (thread: string) => [...ev(thread)],
    // what the info commands answer in the app (core/harness: Claude's /status, /mcp, /context, /usage; Codex's /status)
    mcp: async (thread: string, server: string, action: McpAction): Promise<McpDone> => {
      await new Promise(r => setTimeout(r, 300));
      const list = mcpOf(thread), x = list.find(s => s.name === server);
      if (!x) throw new Error(`There's no MCP server called ${server}`);
      if (action === 'login') return {};
      mcps.set(thread, list.map(s => (s !== x ? s : action === 'toggle' && s.state !== 'disabled' ? { ...s, state: 'disabled', tools: [], can: ['toggle'] } : { ...s, state: 'connecting', can: ['reconnect', 'toggle'] })));
      return {};
    },
    info: async (thread: string, cmd: string): Promise<CommandInfo> => {
      const t = th(thread), name = cmd.trim().replace(/^\//, '');
      await new Promise(r => setTimeout(r, 250));
      if (commandKind(t.harness, cmd) !== 'info') throw new Error(`${cmd} isn't an info command`);
      // linear is still connecting the first time it's asked (Claude Code connects servers after it starts)
      if (name === 'mcp') {
        const servers = mcpOf(thread), settling = servers.some(x => x.state === 'connecting');
        if (settling) settle(thread);
        return { title: 'MCP servers', servers, ...(settling ? { settling: true } : {}) };
      }
      if (name === 'usage' || name === 'cost') return { title: 'Usage', rows: [['Cost', '$0.42'], ['API time', '2m 14s'], ['Wall time', '18m 3s'], ['Code changes', '+86 −12 lines'], ['Opus 5.5', '375.2k in · 6.8k out']],
        limits: [{ label: '5-hour limit', pct: 41, resets: Date.now() + 2.5 * 3600_000 }, { label: 'Weekly limit', pct: 73, resets: Date.now() + 3 * 86400_000 }] };
      if (name === 'context') return { title: 'Context' };
      const rows: [string, string][] = [['Model', t.model ?? 'Default'], ['Effort', t.effort ?? 'medium'], ['Permissions', t.perm ?? 'Default'], ['Folder', t.dir], [t.harness === 'codex' ? 'Thread' : 'Session', t.sessionId ?? '']];
      return { title: 'Status', rows: [...rows, ['Account', t.harness === 'codex' ? 'dev@example.com · pro' : 'dev@example.com · max'], ['Context', '64.2k / 200k tokens (32%)']],
        ...(t.harness === 'codex' ? { limits: [{ label: '5-hour limit', pct: 23, resets: Date.now() + 3 * 3600_000 }, { label: 'Weekly limit', pct: 92, resets: Date.now() + 4 * 86400_000 }] } : {}) };
    },
    send: async (thread: string, m: ChatSend) => {
      if (m.rewind) { const list = ev(thread), i = list.findIndex(x => x.id === m.rewind); if (i >= 0) list.splice(i); }
      if (m.sub) {
        const s = ev(thread).find(x => x.t === 'sub' && x.id === m.sub);
        if (s && s.t === 'sub') { s.events = [...(s.events || []), sent(m)]; s.status = 'running'; push(thread, { ...s }, true);
          later(thread, 900, () => { s.events = [...(s.events || []), text('Done. Nothing else failed.')]; s.status = 'done'; push(thread, { ...s }, true); }); }
        return;
      }
      // as the drivers do: an info command's answer is its popup; /compact leaves only its notice, which says
      // "Compacting context" while it runs and how it ended after (then the turn's time, as a turn over 1s has)
      const kind = !m.images?.length ? commandKind(th(thread).harness, m.text) : undefined;
      if (kind === 'info') return;
      if (kind === 'notice' && /^\/recap\b/.test(m.text.trim())) {
        status(thread, 'running');
        later(thread, 600, () => { push(thread, { t: 'notice', id: id(), title: 'Recap', icon: 'clock', text: RECAP }); status(thread, 'idle'); });
        return;
      }
      if (kind === 'notice') {
        const n = id();
        status(thread, 'running'); push(thread, { t: 'notice', id: n, text: 'Compacting context', live: true });
        later(thread, 1500, () => { push(thread, { t: 'notice', id: n, text: 'Context compacted' }, true); push(thread, { t: 'worked', id: id(), ms: 1500 }); status(thread, 'idle'); });
        return;
      }
      // "ask": the agent asks questions (Claude Code's AskUserQuestion; "ask name": one with no options, as Codex can)
      if (/^ask\b/i.test(m.text.trim())) {
        push(thread, sent(m)); status(thread, 'running');
        const questions = /\bname\b/i.test(m.text) ? [ASK_NAME] : ASK;
        later(thread, 400, () => {
          const rid = 'q' + id();
          push(thread, tool('AskUserQuestion', '', { status: 'running', meta: questions.length === 1 ? '1 question' : `${questions.length} questions`, out: '' }));
          push(thread, { t: 'approval', id: 'ap-' + rid, request: { requestId: rid, kind: 'question', title: questions.length === 1 ? questions[0].text : `${th(thread).harness === 'codex' ? 'Codex' : 'Claude'} has ${questions.length} questions`, body: '', questions, options: [{ id: 'answers', label: 'Submit', primary: true }, { id: 'deny', label: 'Skip' }] } });
          status(thread, 'wait');
        });
        return;
      }
      // /code-review: Claude Code runs it as an agent of its own (a forked skill), whose row shows until its findings come
      if (/^\/code-review\b/.test(m.text.trim())) {
        push(thread, sent(m)); status(thread, 'running');
        const g = id(), row = (status: 'running' | 'done', events: ThreadEvent[]) => ({ t: 'sub', id: g, name: 'general-purpose', task: '/code-review', status, events, ...(status === 'done' ? { dur: '2m 41s' } : {}) } as ThreadEvent);
        if (FORKED_ROW) push(thread, row('running', []));
        later(thread, 2500, () => {
          if (FORKED_ROW) push(thread, row('done', [tool('Bash', 'git diff origin/HEAD...HEAD', { meta: '84 lines' }), tool('Read', 'sessions/restore.ts', { meta: '140 lines' }),
            text('One finding: `restore()` reads `lastActive` before the flush wait.')]), true);
          push(thread, { t: 'text', id: id(), text: REVIEW });
          push(thread, { t: 'worked', id: id(), ms: 161_000 }); status(thread, 'idle');
        });
        return;
      }
      if (m.queue && th(thread)?.status === 'running') { setQueue(thread, [...(th(thread).queue ?? []), { id: 'q' + ++qn, text: m.text, ...(m.images?.length ? { images: m.images } : {}) }]); return; }
      if (m.retry) { const list = ev(thread); const e = list[list.length - 1]; if (e?.t === 'error') { list.pop(); emit({ type: 'chat', thread, event: { t: 'notice', id: e.id, text: 'Retrying' }, replace: true }); } }
      else if (m.resume) push(thread, { t: 'notice', id: id(), text: 'Continued' });
      else if (th(thread).status === 'running') { steer(thread, m, () => work(thread, m)); return; }
      else push(thread, sent(m));
      work(thread, m);
    },
    interrupt: async (thread: string) => {
      for (const t of timers.get(thread) || []) clearTimeout(t);
      timers.delete(thread);
      if (th(thread).steers?.length) { for (const s of th(thread).steers!) push(thread, { ...sent(s), steer: true } as ThreadEvent); setSteers(thread, []); }
      const list = ev(thread), last = list[list.length - 1];
      if (last?.t === 'text' && last.streaming) push(thread, { ...last, streaming: false }, true);
      push(thread, { t: 'interrupted', id: id() });
      status(thread, 'idle');
      if (th(thread).queue?.length) setQueue(thread, th(thread).queue!, true);
    },
    answer: async (thread: string, requestId: string, optionId: string, answers?: QuestionAnswer[]) => {
      const list = ev(thread), a = list.find(x => x.t === 'approval' && x.request.requestId === requestId);
      if (!a || a.t !== 'approval') return;
      if (a.request.kind === 'question') {
        const qs = a.request.questions ?? [];
        const row = [...list].reverse().find(x => x.t === 'tool' && x.name === 'AskUserQuestion' && x.status === 'running');
        // what Claude Code gives back (claudeAnswers)
        const got = optionId === 'answers' ? answers ?? [] : [];
        const out = got.some(Boolean) ? `User has answered your questions: ${qs.map((q, i) => `"${q.text}"="${answerWords(q, got[i])?.join(', ') ?? '(skipped)'}"`).join(', ')}. You can now continue with the user's answers in mind.` : 'The user skipped these questions without answering.';
        if (row?.t === 'tool') push(thread, { ...row, status: 'done', out }, true);
        push(thread, { t: 'notice', id: a.id, ...answeredNote(qs, optionId === 'answers' ? answers ?? [] : []) }, true);
        reply(thread, 'Thanks. I will go with that.');
        return;
      }
      const ok = optionId !== 'deny';
      push(thread, { t: 'tool', id: a.id, name: 'Bash', arg: a.request.body, status: ok ? 'done' : 'failed', meta: ok ? a.request.from : 'denied', out: ok && !a.request.from ? '✓ built in 3.4s\n✓ wrote shots/composer.png' : undefined }, true);
      if (!list.some(x => x.t === 'approval')) status(thread, 'idle');
    },
    queue,
    fork: (spec: NewThread, t: ThreadMeta) => {
      const src = spec.parent && ev(spec.parent.id);
      if (src && t.parent) t.parent.carried = src.slice(0, src.findIndex(x => x.id === spec.parent!.at) + 1).filter(x => x.t === 'user').length;
      if (src && !t.side) { const i = src.findIndex(x => x.id === spec.parent!.at); histories[t.id] = src.slice(0, i + 1).map(x => ({ ...x })); }
    },
  };
}
