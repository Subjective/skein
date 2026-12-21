// Where a link in a reply goes. Agents write web links and links to files: a path relative to the thread's
// folder, an absolute path (often inside it), a file:// URL, with a line as `#L12`, `#L12C3` or `:12[:3]`.
// A web or mail link opens outside Skein; a file opens in Skein's file view (or, for what it cannot show as
// text, the system's default app). Other schemes go nowhere.
import { absPath, FILE_URL } from '@shared/skein';
import { normalize } from '../tools/mdlinks';

export type ChatLink =
  | { kind: 'external'; url: string }
  /** `path` is relative to `dir` (forward slashes); `dir` is the thread's folder unless the file is outside it. */
  | { kind: 'file'; dir: string; path: string; line?: number; col?: number; /** a skein://file link's machine (id or name) */ machine?: string }
  | { kind: 'none' };

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Files Skein's file view does not show as text: on this computer they open in the system's default app. */
export const OS_OPENS = /\.(html?|pdf|png|jpe?g|gif|webp|bmp|ico|heic|mp4|mov|webm|mp3|wav|zip|docx?|xlsx?|pptx?)$/i;

export function chatLink(href: string, dir: string): ChatLink {
  let h = href.trim().replace(/^<(.*)>$/, '$1');
  if (!h) return { kind: 'none' };
  if (/^(https?:|mailto:)/i.test(h)) return { kind: 'external', url: h };
  // a file on a machine (another thread's, say): its absolute path, there
  const sf = FILE_URL.exec(h);
  if (sf) { const r = chatLink(absPath(decode(sf[2])), dir); return r.kind === 'file' ? { ...r, machine: decode(sf[1]) } : r; }
  if (/^file:/i.test(h)) {
    try { const u = new URL(h); h = decode(u.pathname).replace(/^\/([a-z]:)/i, '$1') + u.hash; } catch { return { kind: 'none' }; }
  } else if (/^[a-z][a-z0-9+.-]+:/i.test(h) || h.startsWith('//')) return { kind: 'none' };   // a scheme (not a drive letter)
  let line: number | undefined, col: number | undefined;
  const hash = h.indexOf('#');
  if (hash >= 0) {
    const m = /^L(\d+)(?:C(\d+))?(?:-L?\d+)?$/i.exec(h.slice(hash + 1));
    if (m) { line = +m[1]; col = m[2] ? +m[2] : undefined; }
    h = h.slice(0, hash);
  }
  h = decode(h.replace(/\?.*$/, '')).replace(/\\/g, '/');
  const lc = /^(.*?):(\d+)(?::(\d+))?$/.exec(h);
  if (lc && lc[1] && !/^[a-z]$/i.test(lc[1])) { h = lc[1]; line ??= +lc[2]; col ??= lc[3] ? +lc[3] : undefined; }
  if (!h) return { kind: 'none' };
  const at = { ...(line ? { line } : {}), ...(col ? { col } : {}) };
  const root = dir.replace(/\\/g, '/').replace(/\/+$/, '');
  if (h.startsWith('/') || h.startsWith('~') || /^[a-z]:\//i.test(h)) {
    const win = /^[a-z]:\//i.test(h), inRoot = root && (win ? h.toLowerCase().startsWith(root.toLowerCase() + '/') : h.startsWith(root + '/'));
    const rel = inRoot ? normalize(h.slice(root.length + 1)) : '';
    if (rel) return { kind: 'file', dir, path: rel, ...at };
    const cut = h.replace(/\/+$/, '').lastIndexOf('/');
    if (cut < 0) return { kind: 'none' };
    return { kind: 'file', dir: h.slice(0, cut) || '/', path: h.slice(cut + 1).replace(/\/+$/, ''), ...at };
  }
  const path = normalize(h);
  return path ? { kind: 'file', dir, path, ...at } : { kind: 'none' };
}

/** A bare file name worth asking about: one with a common extension (`foo.bar` is not). */
const NAMED = /\.(md|mdx|txt|json|jsonl|ya?ml|toml|ini|cfg|conf|env|lock|log|csv|xml|html?|css|scss|tsx?|jsx?|mjs|cjs|py|rs|go|rb|php|java|kt|swift|c|h|cc|cpp|hpp|cs|lua|sql|sh|ps1|bat|png|jpe?g|gif|webp|svg|pdf)$/i;

/** Inline code that may name a file: the whole span is a path (absolute, `~/…`, or relative with a folder, `/` or
 *  `\` between) or a file name with a common extension, with a line after it as links take one (`:12`, `#L12`).
 *  Null for anything else. Whether the file is there is asked after (markdown's FileCode): a span that names
 *  nothing, or a folder, stays code. */
export function codePath(c: string): string | null {
  if (!c || c.length > 512 || /^[\s-]|\s$|[\n\t"<>|*?`$%{};=]/.test(c) || /^([a-z][a-z0-9+.-]+:\/\/|www\.)/i.test(c)) return null;
  const p = c.replace(/(?::\d+){1,2}$|#L\d+(?:C\d+)?(?:-L?\d+)?$/i, ''), name = p.split(/[\\/]/).pop()!;
  const abs = /^([a-z]:)?[\\/]|^~[\\/]/i.test(p);
  if (!name || name === '.' || name === '..' || (/\s/.test(p) && !abs)) return null;   // a space: only in a whole path
  return abs || /[\\/]/.test(p) || NAMED.test(name) ? c : null;
}
