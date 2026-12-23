// How a tab names itself: icon, title, status.
import type { Harness } from '@shared/types';
import { allTabs, type Tab } from '../state/layout';
import { machine, S, thread, ws } from '../state/store';
import { hostOf } from '../views/tools/address';

export const harnessName = (h: Harness) => ({ claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', pi: 'Pi' } as const)[h];
/** The harnesses, in the order pickers list them. */
export const HARNESSES: Harness[] = ['claude', 'codex', 'agy', 'pi'];
/** The harness can fork a thread at a reply (side chats, Fork) and rewind it (editing an earlier message). Antigravity
 *  has neither. */
export const canBranch = (h: Harness) => h !== 'agy';
/** A project's name in the sidebar: a name the user gave it, ~ for the home folder, else the folder's name. */
export const projectName = (m: string, d: string) => S.names[m + ':' + d] || (d === S.machines.find(x => x.id === m)?.home ? '~' : base(d)) || d;
/** A path as people read it: the machine's home folder shown as ~ (the stored path stays absolute). */
export function tildify(m: string | undefined, d: string): string {
  const home = S.machines.find(x => x.id === (m || 'local'))?.home?.replace(/[\\/]+$/, '');
  if (!home || !d.startsWith(home)) return d;
  const rest = d.slice(home.length);
  return rest === '' ? '~' : /^[\\/]/.test(rest) ? '~' + rest : d;
}
const base = (p = '') => p.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '') || p;

/** What a shell tab is running, from the title the shell gives its terminal; a prompt's "user@host: dir" says nothing. */
export const shellTitle = (raw?: string) => { const r = raw?.trim(); return r && !/^\S+@\S+:/.test(r) && !/^(bash|zsh|fish|sh|pwsh|powershell)$/i.test(r) ? r.slice(0, 40) : undefined; };
/** Tabs that would read the same are told apart: shells by a number (zsh, zsh 2), files by their folder. */
function twins(t: Tab, name: (x: Tab) => string) {
  const n = name(t), same = allTabs(ws()).map(x => x.tab).filter(x => x.kind === t.kind && name(x) === n);
  return same.length > 1 ? same : null;
}
export function tabMeta(t: Tab): { icon: string; title: string; hint?: string; ssh?: boolean } {
  const th = thread(t.thread);
  const m = machine(th?.machine || t.machine);
  const ssh = !!m?.ssh;
  switch (t.kind) {
    case 'thread': return { icon: th?.side ? 'chat' : th?.harness || 'chat', title: th?.title || 'Thread', ssh };
    case 'shell': {
      const name = (x: Tab) => shellTitle(x.title) || (machine(x.machine)?.ssh ? (machine(x.machine)?.name || 'shell') : S.info.platform === 'mac' ? 'zsh' : S.info.platform === 'win' ? 'PowerShell' : 'bash');
      const same = twins(t, name), i = same ? same.indexOf(t) : 0;
      return { icon: 'terminal', title: name(t) + (i > 0 ? ` ${i + 1}` : ''), ssh };
    }
    case 'changes': return { icon: 'diff', title: 'Changes' };
    case 'files': return { icon: 'folder', title: 'Files' };
    case 'file': {
      const same = twins(t, x => base(x.path));
      return { icon: 'file', title: base(t.path), hint: same && same.some(x => x.path !== t.path) ? base((t.path || '').replace(/[\\/][^\\/]*$/, '')) : undefined };
    }
    case 'sub': { const s = subNames(t); return { icon: 'agent', title: s.name, ...(s.task ? { hint: s.task } : {}) }; }
    case 'page': return { icon: 'code', title: t.title || base(t.path), ssh };
    case 'browser': return { icon: 'globe', title: t.title || hostOf(t.url || '') || 'Browser', ssh };
    default: return { icon: 'compose', title: 'New thread' };
  }
}
export { base };

/** A subagent's type as Skein names it: Claude Code's default one is "general-purpose", an id, not a name. */
export const subName = (name: string) => (name === 'general-purpose' ? 'Subagent' : name);

/** A subagent tab's name and task, from its thread's chat log. */
let subNames: (t: Tab) => { name: string; task?: string } = () => ({ name: 'Subagent' });
export const setSubNames = (f: (t: Tab) => { name: string; task?: string }) => { subNames = f; };
