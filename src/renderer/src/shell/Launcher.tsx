// What a new tab shows: one composer (the model picks the harness), where it runs, and the other tab kinds.
// enter starts the thread with the prompt; an empty enter just opens the harness.
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Harness, ThreadMeta } from '@shared/types';
import { splitPick } from '@shared/models';
import { api } from '../api';
import { loadTerminal } from '../views/terminal/TerminalView';
import * as A from '../state/actions';
import { goTo, toolTab } from '../views/tools/open';
import { allTabs, mkTab, type Tab } from '../state/layout';
import { machine, S, toast, update, useApp, ws } from '../state/store';
import { addHostMenu, knownDirs, linkDot, openFolderPicker, openMenu, sshAddr } from './overlays';
import { showAuth } from './AuthDialog';
import { HARNESSES, harnessName, tildify } from './meta';
import { Chip, Dot, Icon } from '../ui/primitives';
import { kb } from '../input/platform';
import { branchOf, useRepoLook } from '../views/tools/repo';
import { openBranches } from './branches';
import { Composer, type ComposerHandle } from '../views/chat/Composer';
import { forgetField } from '../ui/VimField';
import { forgetCodeField } from '../ui/editor/CodeField';
import { blank, outgoing, rememberQuotes, saveDraft, sessionFor, setSpeed, setUltra, speedOf, tabChat, ultraOf, type Draft } from '../views/chat/state';
import { draftStore } from '../views/chat/draft';
import { defaultModel, newPerm } from '../views/chat/options';

/** The tab's 'harness:model': what was picked in it, else what was last picked in any composer (settings.lastModel). */
const pickOf = (t: Tab) => t.model || S.settings.lastModel || '';
export const harnessOf = (t: Tab): Harness => { const h = splitPick(pickOf(t))[0]; return HARNESSES.find(x => x === h) ?? 'claude'; };
/** The tab's model id: the pick (any model the harness lists; live lists are longer than the bundled one), else the
 *  harness's default. */
const modelOf = (t: Tab) => splitPick(pickOf(t))[1] || defaultModel(harnessOf(t), t.machine).id;
const effortOf = (t: Tab) => t.effort ?? (t.model ? undefined : S.settings.lastEffort);

/** Where a new tab would start its thread: the tab's machine, else the first; the tab's folder, else the workspace's
 *  project when it is on that machine (as the mockup's new tab). The status bar shows the same. */
export function newPlace(t: Tab) {
  const m = machine(t.machine) || S.machines[0];
  const w = ws(), dir = t.dir || (w.machine === (t.machine || m?.id) ? w.dir : '') || '~';
  return { m, dir };
}

/** A new tab goes to a machine (the machine chip, the status bar's place menu): the folder given, else the current
 *  one when that machine knows it, else its most recent; a machine without the tab's harness switches harness (G6). */
export function placeNew(t: Tab, mid: string, to?: string) {
  const nm = machine(mid); if (!nm) return;
  const known = knownDirs(nm.id), { dir } = newPlace(t);
  update(x => { t.machine = nm.id; t.dir = to || (known.includes(dir) ? dir : known[0] || '~'); x.tick++; });
  if (nm.has.length && !nm.has.includes(harnessOf(t))) {
    const other = nm.has[0], md = defaultModel(other, nm.id);
    update(() => { t.model = `${other}:${md.id}`; t.perm = undefined; });
    toast(<span>{nm.name} has only {harnessName(other)}. Switched to <b>{md.label}</b></span>, { icon: other });
  }
  A.save();
  if (nm.ssh && nm.link === 'auth' && showAuth(nm.id)) return;
  if (nm.ssh && nm.link !== 'up') void api.machines.connect(nm.id);
}

// A launcher can change panes while its login shell, worktree or harness is still starting.
const launchers = new WeakMap<Tab, { draft: Draft; starting: boolean }>();
function launcherDraft(t: Tab) {
  let box = launchers.get(t);
  if (!box) { box = { draft: blank(), starting: false }; launchers.set(t, box); }
  return box;
}
export function Launcher({ t, focused }: { t: Tab; focused: boolean }) {
  const s = useApp();
  const box = launcherDraft(t);
  const comp = useRef<ComposerHandle>(null);
  useEffect(() => { launcherFocus.set(t.id, () => comp.current?.focus(true)); return () => { launcherFocus.delete(t.id); }; }, [t.id]);
  // back from a popup or dialog (the model picker, a menu, a confirm): the keys go back to the composer, in the mode
  // it had, as in a thread (rule 15)
  const was = useRef(focused);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const back = focused && !was.current, left = !focused && was.current; was.current = focused;
    // the keys went elsewhere (the sidebar, another pane): the composer lets go, so its cursor is not drawn beside theirs
    if (left && root.current?.contains(document.activeElement) && document.activeElement?.closest('.comp')) (document.activeElement as HTMLElement).blur();
    // take the keys unless something else in this tab has them (a card, a picker). Focus left in another tab counts as
    // nothing: a file's editor keeps it while its tab hides, and the keys would then reach no field (i did nothing).
    const el = document.activeElement;
    if (back && (!el || el.closest('.comp') || !root.current?.contains(el))) comp.current?.focus(A.steppedInsert());   // stepping tabs keeps the mode
  });
  const { m, dir } = newPlace(t);
  const h = harnessOf(t);
  const missing = m && !m.has.includes(h);
  // the folder's branch: picking one switches the folder's checkout; New worktree starts the thread in a new one
  const re = useRepoLook(m?.id, dir), branch = branchOf(re);
  const dirty = Object.keys(re?.repo?.changed || {}).length;
  // a worktree branches from a commit: a repository with none yet offers only its branches (core/git addWorktree)
  const canWorktree = !!re?.repo?.head, wt = !!t.worktree && canWorktree;

  const start = async () => {
    if (!m || box.starting) return;
    if (m.ssh && m.link !== 'up') { toast(`${m.name} is not connected`, { icon: 'host' }); void api.machines.connect(m.id); return; }
    if (missing) { toast(`${harnessName(h)} is not installed on ${m.name}`, { icon: 'alert' }); return; }
    const { draft } = box;
    const prompt = outgoing(draft), images = draft.images;
    rememberQuotes(draft);
    const view = s.settings.defaultView;
    const model = splitPick(pickOf(t))[1] || undefined, effort = effortOf(t);
    const ultra = ultraOf(t.id), speed = speedOf(t.id);
    if (!t.dir) t.dir = dir;
    if (!t.model && S.settings.lastModel) { t.model = S.settings.lastModel; t.effort ??= effort; }   // the thread keeps what it started on
    t.perm ??= newPerm(h, m.id);
    forgetField(t.id); forgetCodeField(t);   // a brand-new thread's composer opens in INSERT, whatever the launcher's mode was
    let th: ThreadMeta;
    box.starting = true;
    try { th = await A.startThread(t, h, view); }
    catch (e) { toast(`Couldn't start: ${String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, { icon: 'alert' }, 6000); return; }
    finally { box.starting = false; }
    // Keep edits made while create was in flight. Only the submitted snapshot goes to the harness.
    if (box.draft !== draft) {
      draftStore(tabChat(th.id)).set(box.draft);
      saveDraft(th.id, box.draft.text, box.draft.quotes);
    }
    launchers.delete(t);
    if (ultra) setUltra(th.id, true);
    if (speed) setSpeed(th.id, speed);
    if (prompt) void api.threads.update(th.id, { title: prompt.replace(/\s+/g, ' ').slice(0, 60) });
    if (view === 'chat') {
      if (prompt || images.length) void api.chat.send(th.id, { text: prompt, images, model, effort, perm: t.perm, ...sessionFor(th) }).catch(e => toast(`Couldn't start: ${(e as Error).message}`, { icon: 'alert' }, 6000));
    } else {
      // the first prompt rides on the command line, so the TUI starts working on it straight away; images go to the
      // machine's inbox first and their paths into the prompt (G14)
      const paths: string[] = [];
      for (const [i, src] of images.entries()) {
        try { const b = await (await fetch(src)).arrayBuffer(); paths.push(await api.images.toInbox(th.machine, new Uint8Array(b), `paste-${i + 1}-${Date.now().toString(36)}.png`)); }
        catch (e) { toast(`Couldn't copy an image to ${m.name}: ${(e as Error).message}`, { icon: 'alert' }, 6000); }
      }
      const text = [...paths.map(p => (/\s/.test(p) ? `"${p}"` : p)), prompt].filter(Boolean).join(' ');
      pendingArgs.set(th.id, [...(model ? ['--model', model] : []), ...(text ? [text] : [])]);
    }
    update(x => { x.tick++; });
  };

  // the composer's pickers report here until the thread starts; a new harness resets the permission (as the mockup)
  const onSettings = (p: { harness?: Harness; model?: string; effort?: string; perm?: string }) => {
    update(x => {
      const hh = p.harness || harnessOf(t);
      if (p.model !== undefined || p.harness) t.model = `${hh}:${p.model ?? modelOf(t)}`;
      if (p.effort) t.effort = p.effort;
      if (p.harness) t.perm = undefined;
      if (p.perm) t.perm = p.perm;
      x.tick++;
    });
    A.save();
  };
  const stand: ThreadMeta = { id: t.id, harness: h, machine: m?.id || 'local', dir, title: '', model: modelOf(t), effort: effortOf(t), perm: t.perm ?? newPerm(h, m?.id), createdAt: 0, updatedAt: 0, status: 'idle' };

  // the machine and folder menus open above their chips, as every composer menu does (mockup pickMachine, pickDir)
  const pickMachine = (el: HTMLElement) => openMenu<string>({
    anchor: el.getBoundingClientRect(), place: 'top-start', width: 280,
    items: [...s.machines.map(x => ({ label: x.name, icon: <Icon name={x.ssh ? 'host' : 'laptop'} />, hint: sshAddr(x), right: linkDot(x) ?? undefined, on: x.id === m?.id, data: x.id })),
      { label: 'Add SSH host', icon: <Icon name="plus" />, hint: '~/.ssh/config', data: '' }],
    onPick: it => { if (it.data) placeNew(t, it.data); else void addHostMenu(); },
  });
  const pickDir = (el: HTMLElement) => openFolderPicker(t.machine || m?.id || 'local', el.getBoundingClientRect(), d => { update(() => { t.dir = d; }); A.save(); },
    { place: 'top-start', width: 360, current: dir, recent: true });
  const open = (kind: 'shell' | 'changes' | 'files' | 'browser') => {
    // Changes and Files are one per folder: an open one is gone to, and this new tab closes unless its pane would go
    const hit = (kind === 'changes' || kind === 'files') && toolTab(kind, t.machine || m?.id || 'local', dir, t.id);
    if (hit) { if ((allTabs(ws()).find(x => x.tab.id === t.id)?.pane?.tabs.length ?? 1) > 1) A.closeTab(t.id); goTo(hit); return; }
    update(x => { Object.assign(t, mkTab(kind, { machine: t.machine, dir: t.dir }), { id: t.id }); x.tick++; });
  };

  return (
    <div className="newp" ref={root}><div className="col">
      <Composer ref={comp} tab={t} thread={stand} box={box} placeholder="Ask anything" autoFocus={focused}
        startMode={t.startNormal ? 'NORMAL' : 'INSERT'} onSend={() => void start()} fresh={{ onSettings }} />
      <div className="under pick">
        <Chip icon={m?.ssh ? 'host' : 'laptop'} label={<>{m?.name}{m?.ssh && m.link !== 'up' && <> <Dot color={m.link === 'down' ? 'red' : 'amber'} /></>}</>} caret onClick={e => pickMachine(e.currentTarget)} title="Machine" />
        <Chip className="path" icon="folder" label={tildify(t.machine, dir)} caret onClick={e => pickDir(e.currentTarget)} title="Directory" />
        <span className="sp" />
        {branch && <Chip className="bchip" icon="branch" lbl="lbl" on={wt} caret title={`Branch${canWorktree ? ', or a new worktree' : ''} · ${kb(s.settings.leader)} g`}
          label={<>{wt ? <>New worktree <span className="dim">from {branch}</span></> : branch}{dirty > 0 && !wt && <i className="bdot" title={`${dirty} uncommitted change${dirty === 1 ? '' : 's'}`} />}</>}
          onClick={e => void openBranches({ machine: m!.id, dir, anchor: e.currentTarget.getBoundingClientRect(), place: 'bottom-end', worktree: canWorktree ? { on: wt, set: on => { update(x => { t.worktree = on; x.tick++; }); A.save(); } } : undefined })} />}
      </div>
      {missing && <div className="link-note"><Icon name="alert" /><span>{harnessName(h)} is not installed on {m?.name}.</span></div>}
      <div className="cards">
        {([['shell', 'terminal', 'Shell'], ['changes', 'diff', 'Changes'], ['files', 'file', 'Files'], ['browser', 'globe', 'Browser']] as const).map(([k, i, n]) => <button key={k} className="card" onPointerDown={k === 'shell' ? loadTerminal : undefined} onClick={() => open(k)}><Icon name={i} /><span>{n}</span></button>)}
      </div>
    </div></div>
  );
}

/** Extra command-line arguments for a thread's first launch (model, first prompt). Read once. */
export const pendingArgs = new Map<string, string[]>();
/** Each new tab's way back into its composer in INSERT (`:tabnew` on a new tab, as the mockup's tabNew). */
export const launcherFocus = new Map<string, () => void>();
