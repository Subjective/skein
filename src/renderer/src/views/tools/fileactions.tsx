// The open file's ⋯ menu: Cursor's, trimmed to what Skein does (Josh, 2026-11-21). The same actions are ex commands
// (:reveal, :copyfile, :copyimage, :copypdf, :copypath, :copyurl, :diffview, :numbers, :wrap, :discard, :compare) and a File group in
// ctrl-k, so every one is reachable without the mouse. A file shows one copy row, for what is on screen: an SVG's
// Preview copies the image, its Source the contents (Josh, 2026-12-01). Copying works the same on a remote file: the
// view already holds the text or the image's bytes, and Copy PDF fetches a remote PDF to a temp file to put it there. Line numbers and word wrap are settings (every file); the diff view is per tab.
import { useMemo } from 'react';
import { api } from '../../api';
import { yank } from '../../input/register';
import * as A from '../../state/actions';
import type { Tab } from '../../state/layout';
import { machine, openLayer, S, toast, update, useApp } from '../../state/store';
import { Menu, menuSep, type MenuItem } from '../../ui/Menu';
import { cx } from '../../ui/primitives';
import { baseName } from './highlight';
import { tabHook } from './hooks';
import { kb } from '../../input/platform';
import { copyImage, type MediaKind } from './MediaView';
import { ctxOf, join, type Ctx } from './repo';
import { readText } from './open';
import type { RepoState } from '@shared/api';
import { Icon } from '../../ui/primitives';
import type { Act } from '../../ui/contextmenu';

export type FileAction = 'save' | 'discard' | 'compare' | 'reveal' | 'copyfile' | 'copyimage' | 'copypdf' | 'copypath' | 'copyurl' | 'diffview' | 'numbers' | 'wrap';
export const FILE_ACTIONS: FileAction[] = ['discard', 'compare', 'reveal', 'copyfile', 'copyimage', 'copypdf', 'copypath', 'copyurl', 'diffview', 'numbers', 'wrap'];

/** What an open file view tells the menu (FileView registers it while mounted). */
export interface FileLive {
  dirty(): boolean;
  discard(): void;
  /** The file changed on disk under unsaved text (buffers.ts Doc.newer); compare() shows the two. */
  ondisk(): boolean;
  compare(): void;
  /** The file differs from its last commit, so a diff view has something to show. */
  canDiff(): boolean;
  diff(): boolean;
  setDiff(on: boolean): void;
  /** The repository root and the file's path in it, when the file is in one. */
  repo(): { root: string; rel: string } | null;
  /** What the file is (null while it opens): text, binary, or an image / SVG / PDF the view draws. */
  kind(): 'text' | 'binary' | MediaKind | null;
  /** The text as shown, unsaved edits included (an SVG's source). */
  text(): string;
  /** The image is on screen (not an SVG's source), so y and mod-c copy it. */
  drawn(): boolean;
}
const live = new Map<string, FileLive>();
export const registerFile = (tabId: string, f: FileLive) => { live.set(tabId, f); return () => { if (live.get(tabId) === f) live.delete(tabId); }; };

export const numbersOn = () => S.settings.fileNumbers !== false;
export const wrapOn = () => !!S.settings.fileWrap;
const setSetting = async (patch: Partial<typeof S.settings>) => { const v = await api.app.setSettings(patch); update(s => { s.settings = v; }); };

export const revealLabel = () => (S.info.platform === 'mac' ? 'Reveal in Finder' : S.info.platform === 'win' ? 'Reveal in File Explorer' : 'Show in folder');
const sw = (on: boolean) => <span className={cx('sw', on && 'on')} aria-hidden="true" />;
const sep = () => menuSep<FileAction>();
const isToggle = (a?: FileAction) => a === 'diffview' || a === 'numbers' || a === 'wrap';
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The copy row, for what is on screen: an image (an SVG's Preview), the PDF as a file, or the contents (an SVG's Source). */
function copyItems(f: FileLive | undefined): MenuItem<FileAction>[] {
  const k = f?.kind();
  if (k === 'pdf') return [{ label: 'Copy PDF', data: 'copypdf' }];
  if (k === 'image' || (k === 'svg' && f!.drawn())) return [{ label: 'Copy image', kbd: 'y', data: 'copyimage' }];
  return [{ label: 'Copy contents', dis: k !== 'text' && k !== 'svg', hint: k === 'binary' ? 'Binary file' : k ? undefined : 'Opening', data: 'copyfile' }];
}

/** The menu's rows for a file tab, in Cursor's order. Save and Discard show only with unsaved edits. */
export function fileItems(t: Tab): MenuItem<FileAction>[] {
  const f = live.get(t.id), remote = !!machine(ctxOf(t).machine)?.ssh, inRepo = !!f?.repo(), canDiff = !!f?.canDiff();
  return [
    // unsaved edits: Save (also :w and mod-s) and Discard, as in Cursor; the header has no Save button
    ...(f?.dirty() ? [{ label: 'Save', kbd: kb('mod-s'), data: 'save' as const }, { label: 'Discard changes', data: 'discard' as const },
      ...(f.ondisk() ? [{ label: 'Compare with file on disk', data: 'compare' as const }] : []), sep()] : []),
    { label: revealLabel(), dis: remote, hint: remote ? 'Not on this computer' : undefined, data: 'reveal' },
    ...copyItems(f),
    { label: 'Copy relative path', data: 'copypath' },
    { label: 'Copy remote URL', dis: !inRepo, hint: inRepo ? undefined : 'Not in a repository', data: 'copyurl' },
    sep(),
    { label: 'Diff view', dis: !canDiff, hint: canDiff ? undefined : 'No changes', right: sw(canDiff && !!f?.diff()), data: 'diffview' },
    sep(),
    { label: 'Line numbers', right: sw(numbersOn()), data: 'numbers' },
    { label: 'Word wrap', right: sw(wrapOn()), data: 'wrap' },
  ];
}

/** Run an action on a file tab. false when the tab is not an open file (the command then says so). */
export function fileAction(a: FileAction, t: Tab = A.currentTab()): boolean {
  const f = live.get(t.id);
  if (t.kind !== 'file' || !f) return false;
  const ctx = ctxOf(t), path = t.path || '';
  switch (a) {
    case 'save': if (!tabHook(t.id, 'save')) toast('Nothing to save here'); break;
    case 'discard': {
      if (!f.dirty()) { toast('No unsaved changes'); break; }
      f.discard(); toast(<>Discarded changes to <b>{baseName(path)}</b></>, { icon: 'retry' });
      break;
    }
    case 'compare': if (!f.ondisk()) toast('The file on disk has not changed'); else f.compare(); break;
    case 'reveal': revealPath(ctx, path); break;
    case 'copyfile': {
      const k = f.kind();
      if (k !== 'text' && k !== 'svg') { toast(k === 'binary' ? 'A binary file has no text to copy' : k ? 'This file has no text contents' : 'The file is still opening'); break; }
      yank(f.text()); toast(<>Copied the contents of <b>{baseName(path)}</b></>, { icon: 'copy' });
      break;
    }
    case 'copypdf':
      if (f.kind() !== 'pdf') { toast('This file is not a PDF'); break; }
      // the file itself, so it pastes as an attachment (into Finder, File Explorer, Slack, mail)
      void api.fs.copyFile(ctx.machine, join(ctx.dir, path)).then(
        () => toast(<>Copied <b>{baseName(path)}</b></>, { icon: 'copy' }),
        e => toast(`Couldn't copy the PDF: ${err(e)}`, { icon: 'alert' }));
      break;
    case 'copyimage': {
      const k = f.kind();
      if (k !== 'image' && k !== 'svg') { toast('This file is not an image'); break; }
      void copyImage(t.id, k === 'svg' ? f.text() : undefined).then(
        () => toast(<>Copied <b>{baseName(path)}</b> as an image</>, { icon: 'copy' }),
        e => toast(`Couldn't copy the image: ${err(e)}`, { icon: 'alert' }));
      break;
    }
    case 'copypath': copyRelPath(path); break;
    case 'copyurl': copyUrl(ctx, f.repo()); break;
    case 'diffview': if (!f.canDiff()) toast('No changes since the last commit'); else f.setDiff(!f.diff()); break;
    case 'numbers': void setSetting({ fileNumbers: !numbersOn() }); break;
    case 'wrap': void setSetting({ fileWrap: !wrapOn() }); break;
  }
  return true;
}

// ---- a path's actions, for an open file and for a row of the project tree ----

export function revealPath(ctx: Ctx, rel: string) {
  const m = machine(ctx.machine);
  if (m?.ssh) { toast(`${baseName(rel) || ctx.dir} is on ${m.name}, not this computer`, { icon: 'host' }); return; }
  void api.app.reveal(join(ctx.dir, rel)).catch(e => toast(`Couldn't reveal it: ${err(e)}`, { icon: 'alert' }));
}
export function copyRelPath(rel: string) { yank(rel); toast(<>Copied <b>{rel}</b></>, { icon: 'copy' }); }
function copyUrl(ctx: Ctx, r: { root: string; rel: string } | null) {
  if (!r) { toast('This file is not in a repository'); return; }
  void api.git.webUrl(ctx.machine, r.root, r.rel).then(
    u => { if (!u) { toast('No web address for this repository\'s remote'); return; } yank(u); toast('Copied the remote URL', { icon: 'copy' }); },
    e => toast(`Couldn't read the remote: ${err(e)}`, { icon: 'alert' }));
}
async function copyContents(ctx: Ctx, rel: string) {
  const r = await readText(ctx, rel);
  if ('error' in r) toast(`Couldn't read ${baseName(rel)}: ${r.error}`, { icon: 'alert' });
  else if ('binary' in r) toast('A binary file has no text to copy');
  else { yank(r.text); toast(<>Copied the contents of <b>{baseName(rel)}</b></>, { icon: 'copy' }); }
}

/** A project tree row's right-click menu: the ⋯ menu's path rows (Josh, 2026-12-03). A folder has no contents to copy. */
export function treeItems(ctx: Ctx, rel: string, dir: boolean, repo: RepoState | null | undefined): MenuItem<Act>[] {
  const remote = !!machine(ctx.machine)?.ssh, inRepo = repo ? { root: repo.root, rel: repo.prefix ? repo.prefix + '/' + rel : rel } : null;
  return [
    { label: revealLabel(), icon: <Icon name="folderOpen" />, kbd: 'O', dis: remote, hint: remote ? 'Not on this computer' : undefined, data: () => revealPath(ctx, rel) },
    ...(dir ? [] : [{ label: 'Copy contents', icon: <Icon name="copy" />, kbd: 'C', data: () => void copyContents(ctx, rel) }]),
    { label: 'Copy relative path', icon: <Icon name="file" />, kbd: 'Y', data: () => copyRelPath(rel) },
    { label: 'Copy remote URL', icon: <Icon name="globe" />, kbd: 'U', dis: !inRepo, hint: inRepo ? undefined : 'Not in a repository', data: () => copyUrl(ctx, inRepo) },
  ];
}

/** The menu a right-click on an image opens, at the pointer: its copy rows. */
export function openCopyMenu(t: Tab, at: DOMRect) {
  const items = copyItems(live.get(t.id));
  openLayer(close => <Menu<FileAction> anchor={at} place="bottom-start" width={200} className="file-menu" items={items} onClose={close}
    onPick={it => { if (it.data) fileAction(it.data, t); }} />);
}

/** The ⋯ menu, under its button. It redraws as its toggles change; they keep it open. */
export function openFileMenu(t: Tab, anchor: DOMRect | null) {
  const Live = ({ close }: { close: () => void }) => {
    useApp();
    // a new list only when a row changes: the menu re-registers its keys for every new list
    const f = live.get(t.id), sig = [f?.dirty(), f?.ondisk(), f?.canDiff(), f?.diff(), numbersOn(), wrapOn()].join();
    const items = useMemo(() => fileItems(t), [sig]); // eslint-disable-line react-hooks/exhaustive-deps
    return <Menu<FileAction> anchor={anchor} place="bottom-end" width={250} className="file-menu" items={items} onClose={close}
      keep={it => isToggle(it.data)} onPick={it => { if (it.data) fileAction(it.data, t); }} />;
  };
  openLayer(close => <Live close={close} />);
}
