// The skein-pages skill: how to build a page Skein shows live in a tab with the skein bridge (shared/pageBridge),
// and a group dashboard to start from. Skein copies it into each harness's own user skills folder on every machine
// it reaches (Claude Code: ~/.claude/skills; Codex and Antigravity: ~/.agents/skills, the shared Agent Skills folder),
// and rewrites it there whenever it changes, so a thread on any harness finds it the way it finds its other skills.
import type { Harness, Machine } from '../../shared/types';

const BRIDGE_DOC = `A page Skein shows (an .html file opened in a tab: its Preview) has a read-only \`skein\` object, ready before your scripts run:

  await skein.threads({ group })  // threads, most recently active first: [{ id, title, state, harness, machine, machineId, cwd, group, parent, branch, updated, archived }]
                                  //   state: running | needs-you | unread | idle | failed. group: a group id or name. { archived: true } adds archived ones.
  await skein.thread(id)          // one thread, or null
  await skein.groups()            // [{ id, name, color, colorValue, workspace }]
  skein.onChange(fn)              // fn() after any thread, group or theme change; returns a function that stops it
  skein.open(id)                  // opens that thread in Skein
  <skein-thread id="t7"></skein-thread>  // the thread's live pill, as in chat: harness mark, title, state; a click opens it

Skein's theme is on the page as CSS variables: --skein-bg, --skein-bg-2, --skein-fg, --skein-fg-2, --skein-fg-3, --skein-fg-4, --skein-line, --skein-line-2, --skein-hover, --skein-blue, --skein-amber, --skein-red, --skein-green, --skein-sans, --skein-mono, and the group colours --skein-grp-<color>. <html data-skein-theme> is dark or light. Use them so the page matches Skein in both themes.

The page runs sandboxed: it cannot read files with fetch or XHR (scripts, stylesheets and images beside it load), and it cannot change threads. To show something only you know (a PR, test results), write it into the page or into a .js file beside it that the page loads with <script src>, and rewrite that file when it changes; the preview reloads when the file changes on disk.

To show the page beside the user: save it (in your folder, or the group's workspace), then with the Skein MCP's get_layout, add a tab { "kind": "file", "path": "<absolute path to the .html>" } next to your chat (a split), and set_layout.`;

/** The dashboard: the group's threads by state, each with its pill, where it runs and what started it. */
export const DASHBOARD = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Group dashboard</title>
<style>
  :root { --gc: var(--skein-grp-blue, #3b82f6); }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 32px 40px; background: var(--skein-bg, #fff); color: var(--skein-fg, #111); font: 14px/1.5 var(--skein-sans, system-ui, sans-serif); }
  header { display: flex; align-items: center; gap: 10px; margin-bottom: 22px; }
  .gname { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 7px; background: color-mix(in srgb, var(--gc) 22%, transparent); color: var(--skein-fg); font-weight: 600; font-size: 14px; }
  .count { color: var(--skein-fg-3, #777); font-size: 13px; }
  section { margin-bottom: 22px; }
  h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; color: var(--skein-fg-3, #777); font-size: 12px; font-weight: 500; letter-spacing: .02em; }
  h2 .n { color: var(--skein-fg-4, #999); }
  ul { list-style: none; margin: 0; padding: 0; border: 1px solid var(--skein-line, #8883); border-radius: 10px; overflow: hidden; }
  li { display: flex; align-items: center; gap: 12px; min-height: 42px; padding: 8px 12px; border-top: 1px solid var(--skein-line, #8883); }
  li:first-child { border-top: 0; }
  li skein-thread { flex: 0 1 auto; min-width: 0; }
  .meta { display: flex; gap: 10px; min-width: 0; margin-left: auto; color: var(--skein-fg-3, #777); font-size: 12.5px; white-space: nowrap; }
  .meta span { overflow: hidden; text-overflow: ellipsis; }
  .meta code { font: 12px var(--skein-mono, ui-monospace, monospace); }
  .empty { color: var(--skein-fg-3, #777); }
</style>
</head>
<body>
<header><span class="gname" id="gname">Group</span><span class="count" id="count"></span></header>
<main id="main"></main>
<script>
  // The group this page shows: its name or id.
  const GROUP = "__GROUP__";
  const ORDER = [['needs-you', 'Needs you'], ['running', 'Working'], ['unread', 'Finished'], ['failed', 'Failed'], ['idle', 'Idle']];
  const ago = ms => { const s = (Date.now() - ms) / 1000; return s < 60 ? 'now' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  async function draw() {
    const [groups, threads] = await Promise.all([skein.groups(), skein.threads({ group: GROUP })]);
    const g = groups.find(x => x.id === GROUP || x.name.toLowerCase() === GROUP.toLowerCase());
    document.getElementById('gname').textContent = g ? g.name : GROUP + ' (no such group)';
    if (g) document.documentElement.style.setProperty('--gc', g.colorValue);
    document.title = (g ? g.name : GROUP) + ' · dashboard';
    document.getElementById('count').textContent = threads.length + (threads.length === 1 ? ' thread' : ' threads');
    const main = document.getElementById('main');
    main.replaceChildren();
    if (!threads.length) { main.append(el('p', 'empty', 'No threads in this group yet.')); return; }
    for (const [state, label] of ORDER) {
      const list = threads.filter(t => t.state === state);
      if (!list.length) continue;
      const sec = el('section'), h = el('h2', null, label), ul = el('ul');
      h.append(el('span', 'n', String(list.length)));
      for (const t of list) {
        const li = el('li');
        const pill = document.createElement('skein-thread');
        pill.id = t.id;
        const meta = el('span', 'meta');
        if (t.branch) { const b = el('span'); b.append(el('code', null, t.branch)); meta.append(b); }
        meta.append(el('span', null, (t.machineId === 'local' ? '' : t.machine + ':') + t.cwd), el('span', null, ago(t.updated)));
        li.append(pill, meta);
        ul.append(li);
      }
      sec.append(h, ul);
      main.append(sec);
    }
  }
  skein.onChange(draw);
  draw();
  setInterval(draw, 60000);   // keeps "5m ago" current
</script>
</body>
</html>
`;

export const SKILL_NAME = 'skein-pages';
export const SKILL_MD = `---
name: ${SKILL_NAME}
description: Build an HTML page that Skein shows live in a tab, such as a dashboard of a group's threads, with the skein bridge (threads, live thread pills, Skein's theme). Use when asked for a dashboard, board or page about threads or groups in Skein.
---

# Pages in Skein

${BRIDGE_DOC}

## A group dashboard

[dashboard.html](dashboard.html), beside this file, shows a group's threads by state (needs you, working, finished, failed, idle), each with its live pill, where it runs and how long ago it moved. To use it:

1. Copy it to where the page should live (your folder, or the group's workspace), named for the group.
2. Set \`const GROUP = "..."\` to the group's name or id (list_groups, or get_group for your own).
3. Change what the user asked for: other sections, columns, a PR per thread written in as data.
4. Open it beside the user with get_layout and set_layout, as above.
`;

/** The skill's files, by name. */
export const SKILL_FILES: Record<string, string> = { 'SKILL.md': SKILL_MD, 'dashboard.html': DASHBOARD };

/** Where each harness reads a user's skills. */
const HOMES: [Harness[], string][] = [[['claude'], '~/.claude/skills'], [['codex', 'agy'], '~/.agents/skills']];

/** Copy the skill to the machine's harnesses that are installed there, rewriting a file only when it differs. Answers
 *  the files written. */
export async function installSkill(m: Machine, fs: { read(m: Machine, p: string): Promise<string>; write(m: Machine, p: string, t: string): Promise<void> }): Promise<string[]> {
  const wrote: string[] = [];
  for (const [hs, home] of HOMES) {
    if (!hs.some(h => m.has.includes(h))) continue;
    for (const [name, text] of Object.entries(SKILL_FILES)) {
      const p = `${home}/${SKILL_NAME}/${name}`;
      const now = await fs.read(m, p).catch(() => null);
      if (now === text) continue;
      await fs.write(m, p, text);
      wrote.push(p);
    }
  }
  return wrote;
}
