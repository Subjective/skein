// What the Skein MCP writes into a thread, and how the chat reads it back: a message one thread sent another
// (message_thread) is an ordinary message of the receiving thread, its first line naming the sender, and thread
// links are skein://thread/<id>.

export const THREAD_URL = 'skein://thread/';
export const threadUrl = (id: string) => THREAD_URL + id;
/** A skein://thread link's thread id, or null. */
export const threadOfUrl = (href: string) => (href.startsWith(THREAD_URL) ? href.slice(THREAD_URL.length).replace(/[/?#].*$/, '') || null : null);

/** The text a thread receives from message_thread: who sent it, then the message. */
export const fromText = (id: string, title: string, message: string) => `Message from thread [${title.replace(/[[\]]/g, '')}](${threadUrl(id)}):\n\n${message}`;

/** A received message's sender and its own words, or null when the text is not one. */
export function parseFrom(text: string): { thread: string; title: string; text: string } | null {
  const m = /^Message from thread \[([^\]]*)\]\(skein:\/\/thread\/([\w-]+)\):\n\n/.exec(text);
  return m ? { thread: m[2], title: m[1], text: text.slice(m[0].length) } : null;
}

/** The Skein MCP's tools as each harness names them in a transcript (Claude Code mcp__skein__x and Codex's
 *  server: tool both read as "skein: x"). */
export const skeinTool = (name: string) => (/^skein: (\w+)$/.exec(name)?.[1] ?? null);

/** A thread and every thread under it (the ones it started, and theirs): what moves with it between groups. */
export function subtree(all: { id: string; spawnedBy?: string }[], id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const t of all) if (t.spawnedBy === out[i] && !out.includes(t.id)) out.push(t.id);
  return out;
}
