// What the Skein MCP writes into a thread, and how the chat reads it back: a message one thread sent another
// (message_thread) is an ordinary message of the receiving thread, its first line naming the sender, and thread
// links are skein://thread/<id>.

export const THREAD_URL = 'skein://thread/';
export const threadUrl = (id: string) => THREAD_URL + id;
/** A skein://thread link's thread id, or null. */
/** skein://file/<machine>/<path>: a file on a machine (its id or name), for a page or a reply to open in a File tab. */
export const FILE_URL = /^skein:\/\/file\/([^/?#]+)\/(.+)/;
/** A link's path made whole: ~/... and C:/... stay, anything else is from the root. */
export const absPath = (p: string) => (p.startsWith('~') || p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) ? p : '/' + p);
export const threadOfUrl = (href: string) => (href.startsWith(THREAD_URL) ? href.slice(THREAD_URL.length).replace(/[/?#].*$/, '') || null : null);

/** The text a thread receives from message_thread: who sent it (another thread, not the user), then the message. */
export const fromText = (id: string, title: string, message: string) => `Message from another thread, [${title.replace(/[[\]]/g, '')}](${threadUrl(id)}), not from the user:\n\n${message}`;

// the sender line, as written now and as it was before (`Message from thread [title](url):`)
const FROM = /^Message from (?:another thread, |thread )\[([^\]]*)\]\(skein:\/\/thread\/([\w-]+)\)(?:, not from the user)?:\n\n/;
const FROM_AT = new RegExp('\\n\\n(?=' + FROM.source.slice(1) + ')', 'g');

export type FromPart = { thread: string; title: string; text: string };

/** A received message's sender and its own words, or null when the text is not one. A batch (several threads'
 *  messages joined, see joinFrom) answers its first sender, with the rest of the batch as its text. */
export function parseFrom(text: string): FromPart | null {
  const m = FROM.exec(text);
  return m ? { thread: m[2], title: m[1], text: text.slice(m[0].length) } : null;
}

/** A message from threads, split into each sender's part (one for a single message), or null when it isn't one. */
export function splitFrom(text: string): FromPart[] | null {
  if (!FROM.test(text)) return null;
  const at = [0, ...[...text.matchAll(FROM_AT)].map(m => m.index + 2)];
  return at.map((a, i) => text.slice(a, i + 1 < at.length ? at[i + 1] - 2 : undefined)).map(x => parseFrom(x)!);
}

/** Messages from threads that wait in a queue together, as the one message that starts a turn. */
export const joinFrom = (texts: string[]) => texts.join('\n\n');

/** The Skein MCP's tools as each harness names them in a transcript (Claude Code mcp__skein__x and Codex's
 *  server: tool both read as "skein: x"). */
export const skeinTool = (name: string) => (/^skein: (\w+)$/.exec(name)?.[1] ?? null);

/** A thread and every thread under it (the ones it started, and theirs): what moves with it between groups. */
export function subtree(all: { id: string; spawnedBy?: string }[], id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const t of all) if (t.spawnedBy === out[i] && !out.includes(t.id)) out.push(t.id);
  return out;
}

/** A pending approval in one line: its title and the first line of what it asks (a question's first question). */
export function askLine(r: import('./types').ApprovalRequest): string {
  const first = (r.kind === 'question' ? r.questions?.[0]?.text : r.body)?.split('\n').find(l => l.trim())?.trim() ?? '';
  const line = first ? `${r.title.replace(/[?:]\s*$/, '')}: ${first}` : r.title;
  return line.length > 140 ? line.slice(0, 139) + '…' : line;
}
