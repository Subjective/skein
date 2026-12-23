// The skills Skein installs: skein-pages (how to build a page Skein shows live in a tab with the skein bridge,
// shared/pageBridge, and a group dashboard to start from) and skein-coordinator (leading a group of threads). Skein
// copies them into each harness's own user skills folder on every machine it reaches (Claude Code: ~/.claude/skills;
// Codex, Antigravity and Pi: ~/.agents/skills, the shared Agent Skills folder), and rewrites them there whenever they
// change, so a thread on any harness finds them the way it finds its other skills.
import type { Harness, Machine } from '../../shared/types';

const BRIDGE_DOC = `A page Skein shows (a Page tab, or an .html file's Preview) has a read-only \`skein\` object, ready before your scripts run:

  await skein.threads({ group })  // threads, most recently active first: [{ id, title, state, harness, machine, machineId, cwd, group, parent, branch, updated, archived, ask }]
                                  //   state: running | needs-you | unread | idle | failed. ask: what a thread that needs you asks, in a line.
                                  //   group: a group id or name. { archived: true } adds archived ones.
  await skein.thread(id)          // one thread, or null
  await skein.groups()            // [{ id, name, color, colorValue, workspace }]
  await skein.prs({ group })      // the PRs the group's threads opened or pushed to, newest first: [{ url, repo, n, title, state, checks: { pass, fail, pending }, updated, threads }]
                                  //   state: open | draft | merged | closed. Skein looks them up with gh, about once a minute while the page is open.
  skein.onChange(fn)              // fn() after any thread, group or theme change; returns a function that stops it
  skein.open(id)                  // opens that thread in Skein
  skein.openFile(machine, path)   // opens a file in a File tab; machine: "local" or a machine's name
  <skein-thread id="t7"></skein-thread>  // the thread's live pill, as in chat: harness mark, title, state; a click opens it

Skein's theme is on the page as CSS variables: --skein-bg, --skein-bg-2, --skein-fg, --skein-fg-2, --skein-fg-3, --skein-fg-4, --skein-line, --skein-line-2, --skein-hover, --skein-blue, --skein-amber, --skein-red, --skein-green, --skein-sans, --skein-mono, and the group colours --skein-grp-<color>. <html data-skein-theme> is dark or light. Use them so the page matches Skein in both themes.

Links work as in a reply: a click opens the default browser, a modifier or middle click a Skein Browser tab beside, right-click the link menu, an <a href="skein://thread/<id>"> opens that thread, and <a href="skein://file/<machine>/<path>"> opens the file in a File tab (machine: local or its name; path absolute, or ~/...). Links to other pages beside this one open in the same tab.

The page runs sandboxed: it cannot read files with fetch or XHR (scripts, stylesheets and images beside it load), and it cannot change threads. To show something only you know (the files threads made, test results), write it into the page or into a .js file beside it that the page loads with <script src>, and rewrite that file when it changes; the preview reloads when the file changes on disk.

To show the page beside the user: save it (in your folder, or the group's workspace), then with the Skein MCP's get_layout, add a Page tab { "page": "<absolute path to the .html>" } next to your chat (a split), and set_layout. A Page tab shows the page alone, named by its <title>, and redraws when you rewrite the file.

To give a group its own workspace: set_layout with \`workspace\` set to the group's name (a new name makes the workspace, no version needed) and a tree with the dashboard's Page tab on one side and the group's threads as tabs on the other ({ "kind": "thread", "thread": "<id>" }); add \`switch: true\` only when the user asked to see it now.`;

/** The dashboard: the group's files and open PRs, then its threads by state, each with its PRs and what it asks you. */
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
  header h1 { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin: 0; font-size: 21px; font-weight: 600; letter-spacing: -.01em; }
  .where { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0 0; }
  .chip { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px; border: 1px solid var(--skein-line-2, #8884); border-radius: 7px; color: var(--skein-fg-3, #777); font-size: 12.5px; }
  .chip svg { width: 12px; height: 12px; }
  .head { display: flex; align-items: center; gap: 4px; margin: 24px 0 8px; color: var(--skein-fg-3, #777); font-size: 13px; user-select: none; }
  .head button { display: inline-flex; align-items: center; gap: 4px; }
  .head .chev { width: 12px; height: 12px; transition: transform .16s; }
  .head.shut .chev { transform: rotate(-90deg); }
  .flinks { display: flex; flex-wrap: wrap; gap: 6px; }
  .flink { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px 0 8px; border: 1px solid var(--skein-line-2, #8884); border-radius: 8px; color: var(--skein-fg, #111); font-size: 13px; text-decoration: none; }
  .flink:hover { background: var(--skein-hover, #8881); }
  .flink svg { width: 14px; height: 14px; color: var(--skein-fg-3, #777); }
  .flink .m { display: inline-flex; align-items: center; gap: 3px; color: var(--skein-fg-3, #777); font-size: 12px; }
  .flink .m svg { width: 11px; height: 11px; }
  .prbox { border: 1px solid var(--skein-line-2, #8884); border-radius: 12px; background: var(--skein-bg-2, #f6f6f6); padding: 4px; }
  .prrow { display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 10px; border-radius: 8px; color: inherit; text-decoration: none; }
  .prrow:hover, .prrow:focus-visible { background: var(--skein-hover, #8881); outline: none; }
  .prrow svg, .pr svg { width: 16px; height: 16px; }
  .prrow .n { font: 12.5px var(--skein-mono, ui-monospace, monospace); color: var(--skein-fg-3, #777); }
  .prrow .tt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .prrow .age { min-width: 30px; }
  .open > svg:first-child { color: var(--skein-green, #16a34a); } .merged > svg:first-child { color: var(--skein-violet, #8b5cf6); }
  .closed > svg:first-child { color: var(--skein-red, #dc2626); } .draft > svg:first-child { color: var(--skein-fg-3, #777); }
  .ck { display: inline-flex; align-items: center; gap: 4px; font: 12px var(--skein-mono, ui-monospace, monospace); color: var(--skein-fg-3, #777); }
  .ck svg { width: 14px; height: 14px; stroke-width: 2; }
  .ck.ok { color: var(--skein-green, #16a34a); } .ck.bad { color: var(--skein-red, #dc2626); }
  .ck .ring { width: 11px; height: 11px; border-radius: 50%; border: 1.8px solid var(--skein-amber, #d97706); border-right-color: transparent; animation: r 1s linear infinite; }
  .prs { display: flex; gap: 4px; }
  .pr { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 7px 0 5px; border: 1px solid var(--skein-line-2, #8884); border-radius: 6px; font: 12px var(--skein-mono, ui-monospace, monospace); color: var(--skein-fg-2, #555); white-space: nowrap; }
  .pr svg { width: 13px; height: 13px; }
  .ask { grid-column: 2 / 4; color: var(--skein-amber, #d97706); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
  // What the threads made, kept beside this page in dashboard-data.js (re-read every few seconds). A file opens in a
  // File tab on its machine ("local" is this computer, else the machine's name as threads show it):
  //   window.DASHBOARD = { files: [{ machine: "local", path: "/Users/me/projects/x/spec.md" }] }
  // Pull requests come from Skein (skein.prs): the ones the group's threads opened or pushed to.
  const ORDER = [['needs-you', 'Needs you'], ['running', 'Running'], ['unread', 'Finished'], ['failed', 'Failed'], ['idle', 'Idle']];
  const shut = new Set(['archived']);
  let data = window.DASHBOARD || {}, icons = {};
  const ago = ms => { const s = (Date.now() - ms) / 1000; return s < 60 ? 'now' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const icon = (n, cls) => { const s = el('span', cls); s.innerHTML = icons[n] || ''; return s; };
  const PR = '<svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 15.8V10a3 3 0 0 0-3-3h-4M13 4.5 10.5 7l2.5 2.5"/></svg>';
  const MERGED = '<svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M6 8.2v7.6M7.6 7.6A9 9 0 0 0 15.8 12"/></svg>';
  const OK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const BAD = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17"/></svg>';
  const FILE = '<svg viewBox="0 0 24 24"><path d="M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8z"/><path d="M14 3.5V8h4.5"/></svg>';
  const CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="M7 10l5 5 5-5"/></svg>';

  function head(key, label, n, right) {
    const h = el('div', 'head' + (shut.has(key) ? ' shut' : '')), b = el('button');
    b.append(label + ' · ' + n); b.insertAdjacentHTML('beforeend', CHEV);
    b.addEventListener('click', () => { shut.has(key) ? shut.delete(key) : shut.add(key); draw(); });
    h.append(b); if (right) h.append(right);
    return h;
  }
  // a PR's checks in one mark: failed, still running (passed of all), or passed
  function checks(c) {
    const s = el('span', 'ck'), all = c.pass + c.fail + c.pending;
    if (c.fail) { s.classList.add('bad'); s.innerHTML = BAD; s.title = c.fail + ' failed'; }
    else if (c.pending) { s.append(el('i', 'ring'), c.pass + '/' + all); s.title = c.pending + ' running'; }
    else if (c.pass) { s.classList.add('ok'); s.innerHTML = OK; s.title = 'Checks passed'; }
    return s;
  }
  function prRow(p) {
    const r = el('a', 'prrow ' + p.state); r.href = p.url; r.title = p.repo + '#' + p.n;
    r.innerHTML = p.state === 'merged' ? MERGED : PR;
    r.append(el('span', 'n', '#' + p.n), el('span', 'tt', p.title), checks(p.checks), el('span', 'age', ago(p.updated)));
    return r;
  }
  function row(t, all, prs) {
    const r = el('button', 'row');
    r.addEventListener('click', () => skein.open(t.id));
    const st = el('span', 'st ' + t.state);
    st.append(t.state === 'running' ? el('span', 'spin') : t.state === 'unread' ? el('span', 'dot') : t.state === 'idle' ? el('span', 'idle') : icon(t.state === 'needs-you' ? 'shield' : 'alert'));
    const ti = el('span', 'ti');
    ti.append(icon(t.harness, 'mk'), el('span', 't', t.title));
    if (t.machineId !== 'local') { const m = icon('host', 'm'); m.append(t.machine); ti.append(m); }
    const p = t.parent && all.find(x => x.id === t.parent);
    if (p && all.some(x => x.parent === p.id) && p.parent) ti.append(el('span', 'from', 'from ' + p.title));
    const pr = el('span', 'prs');
    for (const p of prs.filter(x => x.threads.includes(t.id))) { const b = el('span', 'pr ' + p.state); b.innerHTML = p.state === 'merged' ? MERGED : PR; b.append(String(p.n)); b.title = p.title; pr.append(b); }
    r.append(st, ti, pr, el('span', 'age', ago(t.updated)));
    // what it waits on you for, in the harness's own words
    if (t.state === 'needs-you' && t.ask) r.append(el('span'), el('span', 'ask', t.ask));
    return r;
  }

  async function draw() {
    const [groups, threads, archived, prs] = await Promise.all([skein.groups(), skein.threads({ group: GROUP }), skein.threads({ group: GROUP, archived: true }), skein.prs({ group: GROUP })]);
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
    // files the threads made (dashboard-data.js): links that open in a File tab on their machine
    const fs = document.getElementById('files'); fs.replaceChildren();
    if (data.files && data.files.length) {
      fs.append(head('files', 'Files', data.files.length));
      if (!shut.has('files')) {
        const strip = el('div', 'flinks');
        for (const f of data.files) {
          const m = f.machine || 'local', a = el('a', 'flink');
          a.href = 'skein://file/' + encodeURIComponent(m) + '/' + f.path.split('/').map(encodeURIComponent).join('/').replace(/^\//, '');
          a.title = f.path; a.innerHTML = FILE; a.append(f.path.split(/[\\/]/).pop());
          if (m !== 'local') { const s = icon('host', 'm'); s.append(m); a.append(s); }
          strip.append(a);
        }
        fs.append(strip);
      }
    }
    const main = document.getElementById('main'); main.replaceChildren();
    // the group's open pull requests, a block of their own (merged ones stay as their threads' pills)
    const live = prs.filter(p => p.state === 'open' || p.state === 'draft');
    if (live.length) {
      main.append(head('prs', 'Pull requests', live.length));
      const l = el('div', 'list prbox'); l.hidden = shut.has('prs');
      for (const p of live) l.append(prRow(p));
      main.append(l);
    }
    if (!threads.length) main.append(el('p', 'empty', 'No threads in this group yet.'));
    for (const [state, label] of ORDER) {
      const list = threads.filter(t => t.state === state);
      if (!list.length) continue;
      main.append(head(state, label, list.length));
      const l = el('div', 'list'); l.hidden = shut.has(state);
      for (const t of list) l.append(row(t, threads, prs));
      main.append(l);
    }
    const old = archived.filter(t => t.archived);
    if (old.length) {
      main.append(head('archived', 'Archived', old.length));
      const l = el('div', 'list'); l.hidden = shut.has('archived');
      for (const t of old) l.append(row({ ...t, state: 'idle' }, threads, prs));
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

[dashboard.html](dashboard.html), beside this file, is a group's page: its name and lead thread, where its threads run, the files its threads made (links that open them), its open pull requests, then the threads by state (needs you, running, finished, failed, idle, archived folded), each row with its title, its PRs, what it asks you when it needs you, and how long ago it moved. Everything but the files comes from Skein; don't add summaries or notes. To use it:

1. Copy it to where the page should live (the lead thread's folder, or the group's workspace), named for the group.
2. Set \`const GROUP = "..."\` to the group's name or id (list_groups, or get_group for your own).
3. Write \`dashboard-data.js\` beside it with the files the group's threads made, as their reports link them: \`window.DASHBOARD = { files: [{ machine: "local", path: "/abs/path/spec.md" }] }\`. Only the coordinator writes it. The page reads it again every few seconds, so rewrite it as threads report.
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
const HOMES: [Harness[], string][] = [[['claude'], '~/.claude/skills'], [['codex', 'agy', 'pi'], '~/.agents/skills']];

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
