// The window: sidebar, workspace, status bar, overlays. Loads state from the main process and keeps it fresh.
import { useEffect } from 'react';
import { api } from '../api';
import type { ThreadMeta } from '@shared/types';
import { currentTab, discover, markRead, turnEnded } from '../state/actions';
import { archiveIdle } from '../state/autoArchive';
import { allTabs, leaves, type Workspace as Ws } from '../state/layout';
import { listenDisk, vimrcDir } from '../views/tools/buffers';
import { machineUp } from '../views/chat/state';
import { machine, S, thread, toast, update, useApp } from '../state/store';
import { loadDirs, prewarmFiles } from './overlays';
import { cx } from '../ui/primitives';
import { retheme } from '../views/terminal/TerminalView';
import { Layers, Toasts } from './Layers';
import { watchAuth } from './AuthDialog';
import { Sidebar } from './Sidebar';
import { StatusBar } from './StatusBar';
import { Workspace } from './Workspace';
import { run } from './commands';
import { leave } from './unsaved';
import './conflict';
import { restoreEdge, TREE_EDGE } from '../ui/resize';

function applyTheme() {
  const t = S.settings.theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : S.settings.theme;
  if (document.documentElement.dataset.theme !== t) {
    document.documentElement.dataset.theme = t;
    api.setTheme?.(t === 'dark');
    requestAnimationFrame(retheme);
  }
}

/** G13: tell the OS when a thread waits on you (or replies, if asked), only while it is out of sight. */
function notifyStatus(t: ThreadMeta) {
  const pref = S.settings.notify;
  if (pref === 'off') return;
  const want = t.status === 'wait' || (pref === 'replies' && t.status === 'unread');
  if (!want) return;
  const visible = document.hasFocus() && currentTab().thread === t.id;
  if (!visible) void api.app.notify(t.title, t.status === 'wait' ? 'Waiting on you' : 'Replied', t.id);
}

let lastLocal = 0, lastRemote = 0;
function rediscover(remote = false) {
  const now = Date.now();
  if (now - lastLocal > 15_000) {
    lastLocal = now;
    void discover('local').catch(() => {});
  }
  if (remote && now - lastRemote > 300_000) {
    lastRemote = now;
    for (const m of S.machines) if (m.ssh && m.link === 'up') void discover(m.id).catch(() => {});
  }
}

const signing = new Set<string>();
/** The last status each thread was seen with, to tell a turn ending (running -> idle) from any other change. */
const seenStatus = new Map<string, ThreadMeta['status']>();

export async function boot() {
  void loadDirs();
  const [info, settings, machines, threads, ui, groups] = await Promise.all([api.app.info(), api.app.settings(), api.machines.list(), api.threads.list(), api.app.load('ui'), api.groups.list()]);
  update(s => {
    s.info = info; s.settings = settings; s.machines = machines; s.threads = threads; s.groups = groups;
    const u = ui as { workspaces?: Ws[]; wid?: string; sideOpen?: boolean; collapsed?: Record<string, boolean>; projects?: Record<string, string[]>; names?: Record<string, string>; dirOrder?: Record<string, string[]>; pinnedDirs?: Record<string, string[]>; pinOrder?: string[] } | undefined;
    s.projects = u?.projects || {}; s.names = u?.names || {}; s.dirOrder = u?.dirOrder || {}; s.pinnedDirs = u?.pinnedDirs || {}; s.pinOrder = u?.pinOrder || [];
    // Settings > General > On launch: Start empty keeps one blank workspace (projects and names still come back)
    if (u?.workspaces?.length && settings.launch !== 'empty') {
      // drop tabs whose thread is gone; a thread tab comes back as it was (G12)
      for (const w of u.workspaces) { w.pops = w.pops || []; w.pf = null; for (const p of leaves(w.tree)) if (!p.tabs.length) p.tabs = []; }
      // a vimrc tab from before the vimrc was a file opens it in the file view
      for (const w of u.workspaces) for (const { tab: t } of allTabs(w)) if ((t.kind as string) === 'vimrc') Object.assign(t, { kind: 'file', machine: 'local', dir: vimrcDir(info.home), path: 'vimrc' });
      s.workspaces = u.workspaces; s.wid = u.wid && u.workspaces.some(w => w.id === u.wid) ? u.wid : u.workspaces[0].id;
      s.sideOpen = u.sideOpen ?? true; s.collapsed = u.collapsed || {};
    } else if (u) { s.sideOpen = u.sideOpen ?? true; s.collapsed = u.collapsed || {}; }
  });
  document.documentElement.dataset.os = info.platform;
  applyTheme();
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);
  api.on(e => {
    if (e.type === 'machine') {
      // after a sign-in (the link went through auth), say when it is up: "Connected to <b>X</b>"
      const m = e.machine;
      if (m.link === 'auth') signing.add(m.id);
      else if (m.link === 'up' && signing.delete(m.id)) toast(<span>Connected to <b>{m.name}</b></span>, { icon: 'host' });
      else if (m.link === 'down') signing.delete(m.id);
      update(s => { const i = s.machines.findIndex(x => x.id === m.id); if (i >= 0) s.machines[i] = m; else s.machines = [...s.machines, m]; });
      if (m.link === 'up') machineUp(m.id);
    }
    if (e.type === 'thread') {
      if (!machine(e.thread.machine)) return;   // still closing on a machine that was removed
      const before = S.threads.find(t => t.id === e.thread.id);
      update(s => { const i = s.threads.findIndex(t => t.id === e.thread.id); if (i >= 0) s.threads[i] = e.thread; else s.threads = [e.thread, ...s.threads]; });
      const was = seenStatus.get(e.thread.id) ?? before?.status; seenStatus.set(e.thread.id, e.thread.status);
      if (was === 'running' && e.thread.status === 'idle') turnEnded(e.thread.id);
      if (before && was !== e.thread.status) { notifyStatus(thread(e.thread.id) ?? e.thread); }
    }
    if (e.type === 'groups') update(s => { s.groups = e.groups; });
    if (e.type === 'layout') void import('../state/skeinLayout').then(L => L.answer(e));
    if (e.type === 'thread.status') { const t = S.threads.find(x => x.id === e.id); if (t && t.status !== e.status) { const was = t.status; update(() => { t.status = e.status; }); if (was === 'running' && e.status === 'idle') turnEnded(t.id); notifyStatus(t); } }
    if (e.type === 'menu') { if (e.command === 'leave') leave(); else if (e.command.startsWith('open:')) import('../state/actions').then(A => A.openThread(e.command.slice(5))); else run(e.command); }
  });
  watchAuth();
  listenDisk();   // open files that change on disk (views/tools/buffers.ts)
  // back to the window: the thread in front of you is read
  addEventListener('focus', () => { const id = currentTab().thread; if (id) markRead(id); });
  // existing sessions on this computer, then remote machines in the background
  rediscover();
  // sessions started outside Skein keep turning up: this computer every minute and when you come back to the window,
  // remote machines when you come back (at most every 5 minutes: each look is an ssh round trip)
  setInterval(() => rediscover(), 60_000);
  addEventListener('focus', () => rediscover(true));
  void archiveIdle(); setInterval(() => void archiveIdle(), 60_000);
  // ctrl-p opens at once: keep the focused folder's file index warm (a missing one is made, an old one renewed)
  setTimeout(prewarmFiles, 1500); setInterval(prewarmFiles, 5000);
  for (const m of machines) if (m.ssh) void api.machines.connect(m.id);
}

let sideAuto = false;
/** G10: below 900px the sidebar hides itself; opened there, it floats over the panes. */
function narrow() {
  const n = innerWidth < 900;
  if (n && S.sideOpen && !sideAuto) { sideAuto = true; update(s => { s.sideOpen = false; }); }
  else if (!n && sideAuto) { sideAuto = false; update(s => { s.sideOpen = true; }); }
}

export function App() {
  const s = useApp();
  useEffect(() => { applyTheme(); }, [s.settings.theme]);
  useEffect(() => restoreEdge(TREE_EDGE), []);
  useEffect(() => { narrow(); addEventListener('resize', narrow); return () => removeEventListener('resize', narrow); }, []);
  return (
    <>
      <div id="app" className={cx(!s.sideOpen && 'noside', innerWidth < 900 && s.sideOpen && 'float-side')}>
        {s.info.platform === 'mac' && <span className="lights-space" aria-hidden="true" />}
        <Sidebar />
        <main id="main"><Workspace /><StatusBar /></main>
      </div>
      <Layers />
      <Toasts />
    </>
  );
}
