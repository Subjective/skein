// The skills Skein installs: skein-pages (how to build a page Skein shows live in a tab with the skein bridge,
// shared/pageBridge, and a group dashboard to start from) and skein-coordinator (leading a group of threads). Skein
// copies them into each harness's own user skills folder on every machine it reaches (Claude Code: ~/.claude/skills;
// Codex and Antigravity: ~/.agents/skills, the shared Agent Skills folder), and rewrites them there whenever they
// change, so a thread on any harness finds them the way it finds its other skills.
import type { Harness, Machine } from '../../shared/types';

const BRIDGE_DOC = `A page Skein shows (a Page tab, or an .html file's Preview) has a read-only \`skein\` object, ready before your scripts run:

  await skein.threads({ group })  // threads, most recently active first: [{ id, title, state, harness, machine, machineId, cwd, group, parent, branch, updated, archived }]
                                  //   state: running | needs-you | unread | idle | failed. group: a group id or name. { archived: true } adds archived ones.
  await skein.thread(id)          // one thread, or null
  await skein.groups()            // [{ id, name, color, colorValue, workspace }]
  skein.onChange(fn)              // fn() after any thread, group or theme change; returns a function that stops it
  skein.open(id)                  // opens that thread in Skein
  <skein-thread id="t7"></skein-thread>  // the thread's live pill, as in chat: harness mark, title, state; a click opens it

Skein's theme is on the page as CSS variables: --skein-bg, --skein-bg-2, --skein-fg, --skein-fg-2, --skein-fg-3, --skein-fg-4, --skein-line, --skein-line-2, --skein-hover, --skein-blue, --skein-amber, --skein-red, --skein-green, --skein-sans, --skein-mono, and the group colours --skein-grp-<color>. <html data-skein-theme> is dark or light. Use them so the page matches Skein in both themes.

Links work as in a reply: a click opens the default browser, a modifier or middle click a Skein Browser tab beside, right-click the link menu, and an <a href="skein://thread/<id>"> opens that thread. Links to other pages beside this one open in the same tab.

The page runs sandboxed: it cannot read files with fetch or XHR (scripts, stylesheets and images beside it load), and it cannot change threads. To show something only you know (a PR, test results), write it into the page or into a .js file beside it that the page loads with <script src>, and rewrite that file when it changes; the preview reloads when the file changes on disk.

To show the page beside the user: save it (in your folder, or the group's workspace), then with the Skein MCP's get_layout, add a Page tab { "page": "<absolute path to the .html>" } next to your chat (a split), and set_layout. A Page tab shows the page alone, named by its <title>, and redraws when you rewrite the file.

To give a group its own workspace: set_layout with \`workspace\` set to the group's name (a new name makes the workspace, no version needed) and a tree with the dashboard's Page tab on one side and the group's threads as tabs on the other ({ "kind": "thread", "thread": "<id>" }); add \`switch: true\` only when the user asked to see it now.`;

/** The dashboard: the group's threads by state, each with its pill, where it runs and what started it. */
export const DASHBOARD = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Group</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 26px 30px 40px; background: var(--skein-bg, #fff); color: var(--skein-fg, #111); font: 14px/1.45 var(--skein-sans, system-ui, sans-serif); }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
  svg { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .dim { color: var(--skein-fg-3, #777); }
  header h1 { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin: 0; font-size: 21px; font-weight: 600; letter-spacing: -.01em; }
  .where { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0 0; }
  .chip { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px; border: 1px solid var(--skein-line-2, #8884); border-radius: 7px; color: var(--skein-fg-3, #777); font-size: 12.5px; }
  .chip svg { width: 12px; height: 12px; }
  .head { display: flex; align-items: center; gap: 4px; margin: 24px 0 8px; color: var(--skein-fg-3, #777); font-size: 13px; user-select: none; }
  .head button { display: inline-flex; align-items: center; gap: 4px; }
  .head .chev { width: 12px; height: 12px; transition: transform .16s; }
  .head.shut .chev { transform: rotate(-90deg); }
  .head .path { margin-left: auto; font: 12px var(--skein-mono, ui-monospace, monospace); color: var(--skein-fg-4, #999); }
  .files { display: flex; gap: 12px; overflow-x: auto; padding-bottom: 4px; }
  .card { flex: none; width: 160px; border: 1px solid var(--skein-line-2, #8884); border-radius: 11px; padding: 7px; background: var(--skein-bg, #fff); text-align: left; }
  .card:hover { background: var(--skein-hover, #8881); }
  .card .pv { height: 92px; overflow: hidden; padding: 8px 9px; border-radius: 7px; background: var(--skein-bg-2, #f4f4f4); color: var(--skein-fg-3, #777); font-size: 10px; line-height: 1.35; white-space: pre-wrap; }
  .card .pv b { display: block; margin-bottom: 4px; color: var(--skein-fg, #111); font-size: 11px; }
  .card .nm { display: flex; gap: 8px; margin: 7px 2px 1px; font-size: 13px; }
  .card .nm span:first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .list[hidden] { display: none; }
  .row { display: grid; grid-template-columns: 22px 1fr auto auto; column-gap: 10px; align-items: start; width: 100%; padding: 7px 10px; margin: 0 -10px; border-radius: 9px; text-align: left; }
  .row:hover, .row:focus-visible { background: var(--skein-hover, #8881); outline: none; }
  .st { display: grid; place-items: center; height: 22px; }
  .st svg { width: 14px; height: 14px; }
  .st.needs-you { color: var(--skein-amber, #d97706); } .st.failed { color: var(--skein-red, #dc2626); }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--skein-blue, #3b82f6); }
  .spin { width: 12px; height: 12px; border-radius: 50%; border: 1.6px solid var(--skein-fg-4, #8886); border-top-color: var(--skein-fg-2, #888); animation: r .8s linear infinite; }
  .idle { width: 12px; height: 12px; border-radius: 50%; border: 1.6px dashed var(--skein-fg-4, #8886); }
  @keyframes r { to { transform: rotate(1turn); } }
  .ti { display: flex; align-items: center; gap: 7px; min-width: 0; height: 22px; }
  .ti .mk svg { fill: currentColor; stroke: none; }
  .ti .t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
  .ti .m, .ti .from { display: inline-flex; align-items: center; gap: 3px; color: var(--skein-fg-3, #777); font-size: 12.5px; white-space: nowrap; }
  .ti .m svg { width: 11px; height: 11px; }
  .sum { grid-column: 2 / 4; color: var(--skein-fg-3, #777); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pr { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 7px; border: 1px solid var(--skein-line-2, #8884); border-radius: 6px; font-size: 12.5px; color: var(--skein-fg-2, #555); white-space: nowrap; }
  .pr i { width: 6px; height: 6px; border-radius: 50%; background: var(--skein-fg-4, #999); }
  .pr.open i { background: var(--skein-green, #16a34a); } .pr.checks i { background: var(--skein-amber, #d97706); } .pr.failing i { background: var(--skein-red, #dc2626); } .pr.merged i { background: var(--skein-violet, #8b5cf6); }
  .age { height: 22px; line-height: 22px; color: var(--skein-fg-3, #777); font-size: 12.5px; text-align: right; min-width: 26px; }
  .empty { color: var(--skein-fg-3, #777); }
</style>
</head>
<body>
<header><h1><span id="name">Group</span><span id="lead"></span></h1><div class="where" id="where"></div></header>
<div id="files"></div>
<main id="main"></main>
<script>
  // The group this page shows: its name or id.
  const GROUP = "__GROUP__";
  // Optional data you keep beside this page, in dashboard-data.js (re-read every few seconds):
  //   window.DASHBOARD = { dir: "~/projects/x/notes",
  //     files: [{ name: "spec.md", title: "Thread groups", preview: "first lines...", updated: 1734500000000 }],
  //     threads: { "<thread id>": { summary: "one line on where it stands", pr: { n: 226, state: "open" | "checks" | "failing" | "merged" } } } }
  const ORDER = [['needs-you', 'Needs you'], ['running', 'Running'], ['unread', 'Finished'], ['failed', 'Failed'], ['idle', 'Idle']];
  const shut = new Set(['archived']);
  let data = window.DASHBOARD || {}, icons = {};
  const ago = ms => { const s = (Date.now() - ms) / 1000; return s < 60 ? 'now' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const icon = (n, cls) => { const s = el('span', cls); s.innerHTML = icons[n] || ''; return s; };
  const CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="M7 10l5 5 5-5"/></svg>';

  function head(key, label, n, right) {
    const h = el('div', 'head' + (shut.has(key) ? ' shut' : '')), b = el('button');
    b.append(label + ' · ' + n); b.insertAdjacentHTML('beforeend', CHEV);
    b.addEventListener('click', () => { shut.has(key) ? shut.delete(key) : shut.add(key); draw(); });
    h.append(b); if (right) h.append(right);
    return h;
  }
  function row(t, all) {
    const r = el('button', 'row'), d = (data.threads || {})[t.id] || {};
    r.addEventListener('click', () => skein.open(t.id));
    const st = el('span', 'st ' + t.state);
    st.append(t.state === 'running' ? el('span', 'spin') : t.state === 'unread' ? el('span', 'dot') : t.state === 'idle' ? el('span', 'idle') : icon(t.state === 'needs-you' ? 'shield' : 'alert'));
    const ti = el('span', 'ti');
    ti.append(icon(t.harness, 'mk'), el('span', 't', t.title));
    if (t.machineId !== 'local') { const m = icon('host', 'm'); m.append(t.machine); ti.append(m); }
    const p = t.parent && all.find(x => x.id === t.parent);
    if (p && all.some(x => x.parent === p.id) && p.parent) ti.append(el('span', 'from', 'from ' + p.title));
    const pr = el('span');
    if (d.pr) { pr.className = 'pr ' + (d.pr.state || ''); pr.append(el('i'), '#' + d.pr.n); }
    r.append(st, ti, pr, el('span', 'age', ago(t.updated)));
    if (d.summary) r.append(el('span'), el('span', 'sum', d.summary));
    return r;
  }

  async function draw() {
    const [groups, threads, archived] = await Promise.all([skein.groups(), skein.threads({ group: GROUP }), skein.threads({ group: GROUP, archived: true })]);
    icons = (await skein.theme()).icons;
    const g = groups.find(x => x.id === GROUP || x.name.toLowerCase() === GROUP.toLowerCase());
    const name = g ? g.name : GROUP;
    document.title = name;
    document.getElementById('name').textContent = g ? name : name + ' (no such group)';
    // the thread that started the others: the group's lead
    const lead = threads.filter(t => !threads.some(x => x.id === t.parent)).sort((a, b) => threads.filter(x => x.parent === b.id).length - threads.filter(x => x.parent === a.id).length)[0];
    const lp = document.getElementById('lead'); lp.replaceChildren();
    if (lead && threads.some(x => x.parent === lead.id)) { const pill = document.createElement('skein-thread'); pill.id = lead.id; lp.append(pill); }
    // where the group's threads run
    const where = document.getElementById('where'); where.replaceChildren();
    const places = [...new Map(threads.map(t => [t.machineId + '\0' + t.cwd, t])).values()].slice(0, 4);
    for (const t of places) { const c = icon(t.machineId === 'local' ? 'laptop' : 'host', 'chip'); c.append(t.machine + ' · ' + t.cwd); where.append(c); }
    // files the threads keep (dashboard-data.js)
    const fs = document.getElementById('files'); fs.replaceChildren();
    if (data.files && data.files.length) {
      fs.append(head('files', 'Files', data.files.length, data.dir ? el('span', 'path', data.dir) : null));
      if (!shut.has('files')) {
        const strip = el('div', 'files');
        for (const f of data.files) {
          const c = el('div', 'card'), pv = el('div', 'pv');
          if (f.title) pv.append(el('b', null, f.title));
          pv.append(f.preview || '');
          const nm = el('div', 'nm'); nm.append(el('span', null, f.name), el('span', 'dim', f.updated ? ago(f.updated) : ''));
          c.append(pv, nm); strip.append(c);
        }
        fs.append(strip);
      }
    }
    const main = document.getElementById('main'); main.replaceChildren();
    if (!threads.length) main.append(el('p', 'empty', 'No threads in this group yet.'));
    for (const [state, label] of ORDER) {
      const list = threads.filter(t => t.state === state);
      if (!list.length) continue;
      main.append(head(state, label, list.length));
      const l = el('div', 'list'); l.hidden = shut.has(state);
      for (const t of list) l.append(row(t, threads));
      main.append(l);
    }
    const old = archived.filter(t => t.archived);
    if (old.length) {
      main.append(head('archived', 'Archived', old.length));
      const l = el('div', 'list'); l.hidden = shut.has('archived');
      for (const t of old) l.append(row({ ...t, state: 'idle' }, threads));
      main.append(l);
    }
  }
  // dashboard-data.js, read again every few seconds (a script beside the page is all a page may load)
  function reload() {
    const s = document.createElement('script');
    s.src = 'dashboard-data.js?' + Date.now();
    s.onload = () => { s.remove(); if (window.DASHBOARD && JSON.stringify(window.DASHBOARD) !== JSON.stringify(data)) { data = window.DASHBOARD; draw(); } };
    s.onerror = () => s.remove();
    document.head.append(s);
  }
  skein.onChange(draw);
  draw(); reload();
  setInterval(reload, 5000);
  setInterval(draw, 60000);   // keeps the ages current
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

[dashboard.html](dashboard.html), beside this file, is a group's page: its name and lead thread, where its threads run, a strip of the files the threads keep, then the threads by state (needs you, running, finished, failed, idle, archived folded), each row with its state, title, a one-line summary, its PR and how long ago it moved. A row opens its thread. To use it:

1. Copy it to where the page should live (the lead thread's folder, or the group's workspace), named for the group.
2. Set \`const GROUP = "..."\` to the group's name or id (list_groups, or get_group for your own).
3. Write \`dashboard-data.js\` beside it with what only you know: the files (name, title, a few lines of preview, updated), and per thread id a one-line summary and its PR (\`{ n, state: "open" | "checks" | "failing" | "merged" }\`). The page reads it again every few seconds, so rewrite it as things change. The format is in the comment at the top of the page's script.
4. Change what the user asked for, and open it beside the user with get_layout and set_layout, as above.
`;

/** The skill's files, by name. */
export const SKILL_FILES: Record<string, string> = { 'SKILL.md': SKILL_MD, 'dashboard.html': DASHBOARD };

/** The skein-coordinator skill: a thread that leads a group, delegating to threads and keeping the user posted. */
export const COORDINATOR_MD = `---
name: skein-coordinator
description: Coordinate a group of Skein threads for the user, delegating work to threads with the Skein MCP and keeping the user briefly updated. Use when the user asks you to coordinate, lead or run a group of threads.
---

# Coordinating threads

You coordinate a group of threads for the user. You are their main point of contact, though they may also talk to threads directly. Your context has to last across many tasks, so you keep it small: threads do the work and you keep track of it.

**Answer or delegate.** If the answer is already in your context, reply directly. If it needs reading files, running commands, or more than a minute of work, delegate it, even when the goal is only to learn something for yourself.

**One request, one thread.** Before starting a thread, check \`list_threads\` for one that already covers the topic and has room, and send it a follow-up with \`message_thread\`. Otherwise \`start_thread\`, passing the user's request whole and in their words. Don't split it into parts; the thread can use its own subagents. Put the thread's link in your reply.

**Keep the user updated briefly.** A status update is one or two sentences with the thread's link. When several threads are working in parallel, wait for all of them before giving a full answer, unless the user is waiting on one of them. Give detail only when the user asks for it.

**Talking to threads.** Messages to a working thread steer by default; do that only when the news changes its current work. Otherwise use \`deliver: "queue"\`. Check progress with \`read_thread\` instead of asking. Wait for threads to report back instead of polling. When a thread is blocked on the user, tell the user right away.

**Reply once per question.** If you've already answered the user and a thread later reports the same thing, note it without replying again.
`;

/** Every skill Skein installs: its name, then its files by name. */
export const SKILLS: Record<string, Record<string, string>> = { [SKILL_NAME]: SKILL_FILES, 'skein-coordinator': { 'SKILL.md': COORDINATOR_MD } };

/** Where each harness reads a user's skills. */
const HOMES: [Harness[], string][] = [[['claude'], '~/.claude/skills'], [['codex', 'agy'], '~/.agents/skills']];

/** Copy the skills to the machine's harnesses that are installed there, rewriting a file only when it differs. Answers
 *  the files written. */
export async function installSkill(m: Machine, fs: { read(m: Machine, p: string): Promise<string>; write(m: Machine, p: string, t: string): Promise<void> }): Promise<string[]> {
  const wrote: string[] = [];
  for (const [hs, home] of HOMES) {
    if (!hs.some(h => m.has.includes(h))) continue;
    for (const [skill, fl] of Object.entries(SKILLS)) for (const [name, text] of Object.entries(fl)) {
      const p = `${home}/${skill}/${name}`;
      const now = await fs.read(m, p).catch(() => null);
      if (now === text) continue;
      await fs.write(m, p, text);
      wrote.push(p);
    }
  }
  return wrote;
}
