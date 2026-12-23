// An open file, in the code editor (ui/editor/CodeEditor: CodeMirror with its Vim mode, the same everywhere code is
// edited). It opens in NORMAL: motions, counts, v / V and y read it; i, a, o, x, d, p ... edit it in place, with
// u / ctrl-r. / ? n N search through the shared search popup (ui/search.tsx). :w, ctrl-s / cmd-s or Save in the ⋯
// menu writes it. Unsaved text (buffers.ts) is what Preview shows; closing its last tab asks to save it (shell/unsaved.tsx).
// Markdown opens as a live Preview: the same editor and the same Vim, with the Markdown drawn as it reads while you
// edit it (ui/editor/markdown.ts); gp or the switch shows the plain source. Either way the file is the file's text.
// The header has back / forward (ctrl-o / ctrl-i, through the jump list), the path (each folder opens a list of
// what is in it; - opens the file's own folder), the language, the ⋯ menu (fileactions.tsx) and the project tree. Lines changed since the last
// commit get a bar in the gutter: green added, amber changed, a red notch where lines were removed.
// Links in the preview follow (mdlinks.ts): a file opens in this tab (ctrl-o comes back), a heading puts the cursor
// there, a web link opens in the system browser. tab / shift-tab move to the next or previous link, enter or g x on
// one follows it (shift-enter in a new split), as does a click with a modifier.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { gutterMarks } from '@shared/gutter';
import { api } from '../../api';
import type { Mode } from '../../input/dispatcher';
import { kb } from '../../input/platform';
import { ReaderSearch, type Searchable } from '../../ui/search';
import type { Tab } from '../../state/layout';
import { toast, update, useApp } from '../../state/store';
import { openCmdline, openMenu } from '../../shell/overlays';
import { Button, cx, Icon, IconButton, Seg, Spinner } from '../../ui/primitives';
import { EditorView } from '@codemirror/view';
import { CodeEditor, type CodeEditorHandle } from '../../ui/editor/CodeEditor';
import { mdDiagramAt, mdHeadings, mdImages, mdLinks } from '../../ui/editor/markdown';
import { tableItems, tableKey } from '../../ui/editor/mdtable';
import { menuSep } from '../../ui/Menu';
import { drawMermaid, svgUrl } from '../../ui/mermaid';
import { imageSource, imageUrl } from '../../ui/images';
import { openLightbox } from '../../ui/Lightbox';
import { LangBadge } from './code';
import { useToolSel } from './mousesel';
import { baseName, langOf } from './highlight';
import { registerHooks } from './hooks';
import { fileAction, numbersOn, openCopyMenu, openFileMenu, registerFile, treeItems, wrapOn } from './fileactions';
import { bufText, docs, dropBuf, fileKey, fromDisk, isDirty, recheck, saveKey, setBuf, tell, watchKey, type Doc } from './buffers';
import { diffLines, toHunks } from './linediff';
import { linkTarget, slugger, type LinkTarget } from './mdlinks';
import { fileNav, openFile, readText, splitClick, splitKey } from './open';
import { ProjectTree, toggleDir, useLister, type TreeState } from './ProjectTree';
import { ctxOf, join, useRepo, viewState } from './repo';
import { nativeTarget, useSideTree, useSurface } from './surface';
import { MediaBody, MediaHead, mediaKind, mediaState } from './MediaView';
import { HtmlView } from './HtmlView';
import { DrawView, flushDrawing, isDrawing } from './DrawView';
import { SheetView, sheetGo, sheetPos } from './SheetView';
import { isSheet } from './csv';
import { dragEdge, ResizeHandle, resetEdge, TREE_EDGE } from '../../ui/resize';
import { openInTab, openLinkMenu, webUrl } from './linkmenu';
import { editItems, menuKey, openContextMenu, pointAt } from '../../ui/contextmenu';

const resizeTree = dragEdge(TREE_EDGE);

/** `then`: what to do once the source editor is on screen (a key from the preview, a jump from search). */
interface View { md: 'preview' | 'source'; tip?: string; diff?: boolean; cmp?: boolean; tree: boolean; treeN?: boolean; ts: TreeState; find: string; opened: string; search: ReaderSearch; reader?: Searchable; then?: (ed: CodeEditorHandle) => void }

const lineStarts = (t: string) => { const a = [0]; for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) === 10) a.push(i + 1); return a; };
const lineAt = (ls: number[], pos: number) => { let lo = 0, hi = ls.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ls[m] <= pos) lo = m; else hi = m - 1; } return lo; };

export function FileView({ t, focused }: { t: Tab; focused: boolean }) {
  useApp();
  const ctx = ctxOf(t);
  const path = t.path || '';
  const re = useRepo(ctx.machine, ctx.dir);
  const repo = re.repo;
  const lister = useLister(ctx, re);
  const nav = fileNav(t);
  const v = viewState<View>(t.id, () => {
    const x: View = { md: 'preview', tree: true, ts: { open: new Set(), cur: null, q: '' }, find: '', opened: '', search: null as unknown as ReaderSearch };
    x.search = new ReaderSearch(() => x.reader!);
    return x;
  });
  const side = useSideTree(v);
  const key = fileKey(ctx.machine, ctx.dir, path);
  const doc: Doc = docs.get(key) || { gen: -1 };
  const lang = langOf(path);
  const isMd = !!lang.md;
  const isHtml = /\.html?$/i.test(path), isDraw = isDrawing(path), isCsv = isSheet(path);
  /** Files with a Preview and a Source: Markdown (one editor, drawn as it reads), HTML (the page), Excalidraw (the drawing), CSV (a spreadsheet). */
  const rich = isMd || isHtml || isDraw || isCsv;
  const media = mediaKind(path);
  const ms = media ? mediaState(t.id, key) : null;
  const drawn = !!ms && (media !== 'svg' || ms.svg === 'preview');   // the image or PDF is on screen, not text
  const text = bufText(key) ?? doc.disk ?? '';
  const dirty = isDirty(key);
  const ed = useRef<CodeEditorHandle>(null);
  const body = useRef<HTMLDivElement>(null);

  // ---------- load the file (read again on each open, and when it changes on disk), and its last committed text ----------
  const isText = media !== 'image' && media !== 'pdf';
  useEffect(() => (isText ? watchKey(key) : undefined), [key, isText]);
  useEffect(() => {
    const d = docs.get(key);
    if (!isText || d?.loading) return;
    // open already: see what changed (buffers.ts keeps unsaved text and marks the file changed on disk)
    if (d?.disk != null) { d.gen = re.gen; void recheck(key); return; }
    const next: Doc = { ...(d || {}), gen: re.gen, loading: true };
    docs.set(key, next);
    void readText(ctx, path).then(r => {
      const t = 'text' in r ? fromDisk(r.text) : undefined;
      Object.assign(next, { loading: false, err: 'error' in r ? r.error : undefined, binary: 'binary' in r, disk: t?.text, eol: t?.eol });
      tell();
      update();
    });
  }, [key, re.gen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!repo || doc.baseGen === re.gen) return;
    doc.baseGen = re.gen;
    const rel = repo.prefix ? repo.prefix + '/' + path : path;
    const st = repo.changed[rel];
    if (!st) { doc.base = undefined; update(); return; }   // unchanged since the last commit: no marks
    if (st === 'A') { doc.base = ''; update(); return; }
    void api.git.show(ctx.machine, repo.root, rel, 'HEAD').then(b => { doc.base = b; update(); }, () => { doc.base = ''; update(); });
  }, [key, re.gen, !!repo, doc.disk != null]); // eslint-disable-line react-hooks/exhaustive-deps

  // a new file in this tab: open its folders in the tree, start at the top (or where asked)
  if (v.opened !== path) {
    v.opened = path; v.md = 'preview'; v.find = '';
    const parts = path.split('/'); for (let i = 1; i < parts.length; i++) v.ts.open.add(parts.slice(0, i).join('/'));
  }

  const lines = useMemo(() => text.split('\n'), [text]);
  const starts = useMemo(() => lineStarts(text), [text]);
  const marks = useMemo(() => {
    if (doc.base == null) return null;
    const base = doc.base === '' ? [] : doc.base.replace(/\n$/, '').split('\n');
    const m = gutterMarks(toHunks(diffLines(base, text.replace(/\n$/, '').split('\n')), 0));
    const out = new Map<number, string>();
    m.add.forEach(n => out.set(n, 'g-add')); m.chg.forEach(n => out.set(n, 'g-chg')); m.del.forEach(n => { if (!out.has(n)) out.set(n, 'g-del'); });
    return out;
  }, [doc.base, text]);

  // the diff view: the last commit's removed lines drawn above where they were, added lines marked. Compare (the file
  // changed on disk under unsaved text): the same, against the file on disk
  const ondisk = dirty && doc.newer != null;
  const cmp = !!v.cmp && ondisk;
  const against = cmp ? doc.newer : doc.base;
  const diffv = cmp || (!!v.diff && doc.base != null);
  const drows = useMemo(() => {
    if (!diffv) return null;
    const base = against ? against.replace(/\n$/, '').split('\n') : [];
    const gone = new Map<number, string[]>(), added = new Set<number>();
    let b = 0;
    for (const l of diffLines(base, text.replace(/\n$/, '').split('\n'))) {
      if (l.k === '-') gone.set(b, [...(gone.get(b) || []), l.text]);
      else { if (l.k === '+') added.add(b); b++; }
    }
    return { gone, added };
  }, [diffv, against, text]);

  const ready = doc.disk != null && !doc.binary && !doc.err;
  const preview = isMd && v.md === 'preview';
  /** An HTML page, a drawing or a spreadsheet on screen instead of the editor. */
  const page = (isHtml || isDraw || isCsv) && v.md === 'preview' && ready;
  const source = ready;
  // the preview's images: a path against the file's folder, a leading / against the project (as its links)
  const imgBase = useMemo(() => ({ machine: ctx.machine, dir: join(ctx.dir, path.includes('/') ? path.replace(/\/[^/]*$/, '') : ''), root: ctx.dir }), [ctx.machine, ctx.dir, path]);

  /** Once the editor is on screen, do `then` in it. */
  const inEditor = (then: (e: CodeEditorHandle) => void) => {
    if (ed.current) { then(ed.current); return; }
    v.then = then; update();
  };
  useLayoutEffect(() => {
    if (!source || !ed.current) return;
    if (focused && !body.current?.querySelector('.cm-editor')?.contains(document.activeElement) && !body.current?.closest('.file-v')?.querySelector('.ctree')?.contains(document.activeElement)) ed.current.focus();
    const then = v.then; v.then = undefined; then?.(ed.current);
  });

  // where to put the cursor when asked (opened at a line, back / forward)
  useEffect(() => {
    const g = nav.goto; if (!g || doc.disk == null) return;
    nav.goto = undefined;
    const ln = Math.max(0, Math.min(starts.length - 1, g.line - 1));
    const pos = Math.min(starts[ln] + (g.col || 0), text.length);
    if (page && isCsv) { sheetGo(t.id, path, text, pos); update(); return; }
    inEditor(e => e.at(pos));
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const curLine = () => (page && isCsv ? lineAt(starts, sheetPos(t.id, path, text)) : source && ed.current ? lineAt(starts, ed.current.pos()) : 0);
  /** Preview or Source. A spreadsheet's cell and the source's cursor are the same place in the file. */
  const show = (md: View['md']) => {
    if (md === v.md) return;
    if (isCsv && md === 'source') { const pos = sheetPos(t.id, path, text); v.then = e => e.at(pos); }
    if (isCsv && md === 'preview' && ed.current) sheetGo(t.id, path, text, ed.current.pos());
    v.md = md; update();
  };

  // ---------- actions ----------
  const compare = () => { v.cmp = true; if (rich) v.md = 'source'; update(); };
  const save = async (force = false) => {
    flushDrawing(t.id);   // a drawing's last edit, if it has not settled yet
    if (!isDirty(key)) { dropBuf(key); toast('No changes to save'); return; }
    if (await saveKey(key, { compare, force })) { v.cmp = false; update(); }
  };
  const revert = () => { dropBuf(key); v.cmp = false; update(); toast(<>Reverted <b>{baseName(path)}</b> to the file on disk</>, { icon: 'retry' }); };
  const histStep = (d: number) => {
    const i = nav.hi + d; if (i < 0 || i >= nav.hist.length) return false;
    nav.hist[nav.hi].line = curLine() + 1;
    nav.hi = i; nav.goto = { line: nav.hist[i].line };
    update(() => { t.path = nav.hist[i].path; });
    return true;
  };
  useEffect(() => registerHooks(t.id, { back: () => histStep(-1), forward: () => histStep(1), save: () => { void save(); return true; } }));
  // the ⋯ menu (fileactions.tsx) asks this tab what it can do
  useEffect(() => registerFile(t.id, {
    dirty: () => dirty, discard: () => { dropBuf(key); v.cmp = false; update(); }, ondisk: () => ondisk, compare, canDiff: () => doc.base != null, diff: () => !!v.diff,
    setDiff: on => { v.diff = on; if (on && rich) v.md = 'source'; update(); },
    repo: () => (repo ? { root: repo.root, rel: repo.prefix ? repo.prefix + '/' + path : path } : null),
    kind: () => media ?? (doc.binary ? 'binary' : doc.disk != null ? 'text' : null), text: () => text, drawn: () => drawn,
  }));
  // a mouse selection or a Vim VISUAL / V-LINE has the Add to Chat bar (VIM-MODEL rule 10); quoting ends VISUAL
  const tsel = useToolSel(t, () => {});
  const onEdit = (x: string) => { setBuf(key, x); update(); };

  // / ? n N: the shared reader search (ui/search.tsx) over the file's lines; matches are painted with `hit`
  if (!drawn && !page) v.reader = {
    items: () => lines,
    at: () => { const i = curLine(); return { i, o: (ed.current?.pos() ?? 0) - starts[i] }; },
    go: h => { const pos = Math.min(starts[h.i] + h.o, text.length); inEditor(e => e.at(pos)); },
    paint: q => { v.find = q; update(); },
    anchor: () => body.current?.getBoundingClientRect() ?? null,
    num: h => h.i + 1,
  };
  const find = () => v.search.prompt(1);
  // the folder list behind a crumb: subfolders, then files; a folder opens its own list
  const crumbMenu = (dir: string, anchor?: DOMRect | null) => {
    const a = anchor ?? body.current?.closest('.file-v')?.querySelector(`.crumb[data-d="${CSS.escape(dir)}"]`)?.getBoundingClientRect() ?? null;
    const kids = lister.kids(dir);
    const show = (es: { name: string; rel: string; dir: boolean; ign?: boolean }[]) => openMenu<{ rel: string; dir: boolean }>({
      anchor: a, place: 'bottom-start', width: 280, search: { placeholder: `Go to a file in ${dir || baseName(ctx.dir)}` }, empty: 'Empty folder',
      items: [...(dir ? [{ label: '..', icon: <Icon name="folder" />, data: { rel: dir.includes('/') ? dir.replace(/\/[^/]*$/, '') : '', dir: true } }] : []),
        ...es.map(e => ({ label: e.dir ? e.name + '/' : e.name, icon: e.dir ? <Icon name="folder" /> : <LangBadge path={e.rel} />, on: e.rel === path, dis: e.ign && e.name === '.git', data: { rel: e.rel, dir: e.dir } }))],
      onPick: it => { if (!it.data) return; if (it.data.dir) crumbMenu(it.data.rel, a); else openFile(ctx, it.data.rel, { from: t }); },
    });
    if (kids) show(kids);
    else void api.fs.list(ctx.machine, join(ctx.dir, dir)).then(es => show(es.map(e => ({ name: e.name, rel: dir ? dir + '/' + e.name : e.name, dir: e.dir })))).catch(e => toast(String(e)));
  };
  const folder = () => crumbMenu(path.includes('/') ? path.replace(/\/[^/]*$/, '') : '');

  // ---------- keys in the source: the file's own, before Vim (ui/editor/CodeEditor onKey) ----------
  const editorKey = (k: string, c: { mode: Mode; idle: boolean; held: string }) => {
    if (k === 'ctrl-s' || k === 'cmd-s') { void save(); return true; }
    if (c.held === 'g' && k === 'p' && rich) { show(v.md === 'preview' ? 'source' : 'preview'); return true; }
    if (preview && c.held === 'g' && (k === 'x' || k === 'f')) { const l = linkHere(); if (l) void follow(l.href); else toast(`No link under the cursor · ${kb('tab')} moves to one`); return true; }
    // a table's own keys: tab / enter between cells while typing, o / O add a row (ui/editor/mdtable.ts)
    if (preview && (c.mode === 'INSERT' || c.idle) && ed.current?.view() && tableKey(ed.current.view()!, k, c.mode)) return true;
    if (c.idle && menuKey(k)) return (preview && c.mode === 'NORMAL' && linkMenuHere()) || editMenuHere();
    if (preview && c.mode === 'NORMAL' && c.idle && (k === 'tab' || k === 'shift-tab')) { ringLink(k === 'tab' ? 1 : -1); return true; }
    if (preview && c.mode === 'NORMAL' && c.idle && (k === 'enter' || k === 'shift-enter')) {
      const im = imageHere(); if (im) { imageUrl(im.src, imgBase).then(u => openLightbox(u, imageSource(im.src, imgBase)), () => toast(`Couldn't load ${im.src}`)); return true; }
      const l = linkHere(); if (l) { void follow(l.href, splitKey(k)); return true; }
      // in a diagram's code: the diagram, large
      const s = st(), dg = s && mdDiagramAt(s, s.selection.main.head);
      if (dg != null) { void drawMermaid(dg).then(d => 'svg' in d ? openLightbox(svgUrl(d.svg)) : toast(`Couldn't draw this diagram: ${d.error}`)); return true; }
    }
    if (!c.idle) return false;
    if (k === '/' || k === '?' || ((k === 'n' || k === 'N') && v.search.active)) return v.search.key(k, 1);
    if (k === 'n' || k === 'N') { v.search.next(1); return true; }
    if (k === ':') { openCmdline(); return true; }
    if (k === '-') { folder(); return true; }
    if (k === 'esc') return v.search.clear();
    return false;
  };

  // ---------- links in the preview (the editor's syntax tree, ui/editor/markdown.ts) ----------
  const st = () => ed.current?.view()?.state;
  const imageHere = () => { const s = st(); if (!s) return null; const h = s.selection.main.head; return mdImages(s).find(l => h >= l.from && h < l.to) ?? null; };
  const linkHere = () => { const s = st(); if (!s) return null; const h = s.selection.main.head; return mdLinks(s).find(l => h >= l.from && h < l.to) ?? null; };
  const showHeading = (id: string) => {
    const s = st(); if (!s) return false;
    const next = slugger(), h = mdHeadings(s).find(x => next(x.text) === id); if (!h) return false;
    const vw = ed.current!.view()!;
    ed.current!.at(h.pos);
    vw.dispatch({ effects: EditorView.scrollIntoView(h.pos, { y: 'start', yMargin: 12 }) });
    return true;
  };
  const follow = async (href: string, split = false) => {
    const to = linkTarget(href, path);
    if (to.kind === 'none') { toast(`Skein does not open ${href.replace(/:.*/, ':')} links`); return; }
    if (to.kind === 'external') { if (split && webUrl(to.url)) openInTab(to.url, t); else void api.app.openExternal(to.url); return; }
    if (to.kind === 'anchor') { if (!showHeading(to.slug)) toast(`No heading #${to.slug} in ${baseName(path)}`); return; }
    // a file or a folder: look it up first, so a broken link says so instead of opening an error tab
    const dir = to.path.includes('/') ? to.path.replace(/\/[^/]*$/, '') : '', name = to.path.slice(dir ? dir.length + 1 : 0);
    const es = await api.fs.list(ctx.machine, join(ctx.dir, dir)).catch(() => []);
    const e = es.find(x => x.name === name) || es.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!e) { toast(`No file at ${to.path}`); return; }
    const rel = dir ? dir + '/' + e.name : e.name;
    if (e.dir) { crumbMenu(rel); return; }
    openFile(ctx, rel, { from: t, split, line: to.line, anchor: to.slug });
  };
  /** tab / shift-tab: the cursor to the next or previous link's text (wrapping). */
  const ringLink = (d: 1 | -1) => {
    const s = st(); if (!s) return;
    const ls = mdLinks(s), h = s.selection.main.head;
    if (!ls.length) { toast('No links in this file'); return; }
    const l = d > 0 ? ls.find(x => x.from > h) ?? ls[0] : [...ls].reverse().find(x => x.to <= h) ?? ls[ls.length - 1];
    ed.current!.at(l.from + 1);
    ed.current!.view()!.dispatch({ effects: EditorView.scrollIntoView(l.from, { y: 'nearest' }) });
  };
  const tipOf = (href: string) => {
    const to: LinkTarget = linkTarget(href, path);
    return to.kind === 'external' ? to.url : to.kind === 'anchor' ? '#' + to.slug : to.kind === 'file' ? to.path + (to.line ? `#L${to.line}` : to.slug ? '#' + to.slug : '') : href;
  };
  // an anchor asked for when the file opened (openFile's `anchor`): the cursor to that heading
  useLayoutEffect(() => {
    if (!nav.anchor || doc.disk == null || !ed.current) return;
    if (isMd && v.md !== 'preview') { v.md = 'preview'; update(); return; }
    const id = nav.anchor; nav.anchor = undefined;
    if (nav.goto?.line === 1 && !nav.goto.col) nav.goto = undefined;   // the heading, not the top
    if (isMd && !showHeading(id)) toast(`No heading #${id} in ${baseName(path)}`);
  });
  // a click with a modifier on a link follows it (a plain click puts the cursor there, to edit). Read before the
  // editor moves its cursor: that can show the line's marks and move the words under the pointer.
  const linkClick = (e: React.MouseEvent) => {
    if (!preview || !splitClick(e) || !(e.target as Element).closest('.md-link')) return;
    const vw = ed.current?.view(), pos = vw?.posAtCoords({ x: e.clientX, y: e.clientY });
    const l = vw && pos != null ? mdLinks(vw.state).find(x => pos >= x.from && pos <= x.to) : null;
    if (!l) return;
    e.preventDefault(); e.stopPropagation();
    void follow(l.href, e.shiftKey);
  };
  // a right-click on a web link (or shift-f10 / the menu key on the one under the cursor): New tab or Default browser
  const webLink = (l: { href: string } | null | undefined) => { const to = l && linkTarget(l.href, path); return to?.kind === 'external' && webUrl(to.url) ? to.url : null; };
  // a right-click in the text: a web link's menu in a Markdown preview, else Cut / Copy / Paste
  const linkMenu = (e: React.MouseEvent) => {
    const vw = ed.current?.view();
    if (!vw || !vw.dom.contains(e.target as Node)) return;
    const pos = preview ? vw.posAtCoords({ x: e.clientX, y: e.clientY }) : null;
    const url = webLink(pos != null ? mdLinks(vw.state).find(x => pos >= x.from && pos <= x.to) : null);
    e.preventDefault(); e.stopPropagation();
    if (url) openLinkMenu(url, pointAt(e), t); else openContextMenu(pointAt(e), withTable(vw, pos));
  };
  // in a table: its rows and columns after Cut / Copy / Paste
  const withTable = (vw: EditorView, pos: number | null) => {
    const tb = pos != null ? tableItems(vw, pos) : [];
    return tb.length ? [...editItems(vw), menuSep<() => void>(), ...tb.map(x => ({ label: x.label, dis: x.dis, data: () => { x.run(); vw.focus(); } }))] : editItems(vw);
  };
  const linkMenuHere = () => {
    const l = linkHere(), url = webLink(l), r = url && ed.current?.view()?.coordsAtPos(l!.from);
    if (url && r) openLinkMenu(url, new DOMRect(r.left, r.bottom, 0, 0), t);
    return !!url;
  };
  const editMenuHere = () => {
    const vw = ed.current?.view(), r = vw?.coordsAtPos(vw.state.selection.main.head);
    if (vw && r) openContextMenu(new DOMRect(r.left, r.bottom, 0, 0), withTable(vw, preview ? vw.state.selection.main.head : null));
    return !!vw;
  };
  // where the link under the cursor goes, as a browser shows a hovered one
  const onCursor = () => { const l = preview ? linkHere() : null, x = l ? tipOf(l.href) : undefined; if (x !== v.tip) { v.tip = x; update(); } };
  const tip = preview && focused ? v.tip : undefined;

  // ---------- keys while the file loads (or shows an error): a reader with nothing to read ----------
  const reader = useSurface(t.id, focused, {
    mode: (): Mode => 'NORMAL',
    key: k => {
      if (nativeTarget() && (k === 'enter' || k === 'space')) return false;
      if (k === '-') { folder(); return true; }
      return false;   // the app's NORMAL layer gets the rest (H L ...): a file that won't open is no dead end
    },
  });

  // ---------- render ----------
  const parts = path.split('/');
  return (
    <div className={cx('file-v', !numbersOn() && 'nonum', wrapOn() && 'wrap')} ref={side.ref}>
      <header className="tool-h">
        <IconButton icon="chev" className="flip" small label="Back" keys="ctrl-o" disabled={nav.hi === 0} onClick={() => histStep(-1)} />
        <IconButton icon="chev" small label="Forward" keys="ctrl-i" disabled={nav.hi >= nav.hist.length - 1} onClick={() => histStep(1)} />
        <nav className="crumbs" aria-label="Path">
          <button type="button" className="crumb" data-d="" title={`${ctx.dir} · ${kb('-')} lists this file's folder`} onClick={e => crumbMenu('', e.currentTarget.getBoundingClientRect())}>{baseName(ctx.dir) || ctx.dir}</button>
          {parts.slice(0, -1).map((d, i) => {
            const rel = parts.slice(0, i + 1).join('/');
            return <span key={rel} className="cr"><Icon name="chev" className="sep" /><button type="button" className="crumb" data-d={rel} onClick={e => crumbMenu(rel, e.currentTarget.getBoundingClientRect())}>{d}</button></span>;
          })}
          <Icon name="chev" className="sep" /><span className="crumb now"><LangBadge path={path} />&nbsp;{parts[parts.length - 1]}</span>
        </nav>
        <span className="sp" />
        {rich && <Seg text label="Preview or source" value={v.md} onChange={show}
          options={[{ v: 'preview', label: 'Preview' }, { v: 'source', label: 'Source' }]} />}
        {ms && <MediaHead m={ms} kind={media!} />}
        {((!drawn && (!page || isCsv)) || (media === 'pdf' && !!ms?.pdf)) && <IconButton data-k="find" icon="search" small label="Find in file" keys="/" onClick={() => find()} />}
        <IconButton data-k="more" icon="dots" small label="More actions" onClick={e => openFileMenu(t, e.currentTarget.getBoundingClientRect())} />
        <IconButton icon="panelR" small on={side.show} aria-pressed={side.show} label="Project files" onClick={side.toggle} />
      </header>
      {ondisk && <div className="disk-note kbrow" role="status"><Icon name="alert" />
        <span><b>{baseName(path)}</b> changed on disk</span><span className="sp" />
        <Button small aria-pressed={cmp} title={cmp ? 'Back to your text' : 'Show the file on disk against your text'} onClick={() => { v.cmp = !cmp; if (v.cmp && rich) v.md = 'source'; update(); }}>{cmp ? 'Hide comparison' : 'Compare'}</Button>
        <Button small title="Use the file on disk; your changes go" onClick={revert}>Revert</Button>
        <Button small variant="primary" title="Save your version over the file on disk" onClick={() => void save(true)}>Overwrite</Button>
      </div>}
      <div className={cx('cbody', side.show && 'tree')}>
        <div className={cx('tool-b', (source || drawn) && 'code')} data-read ref={body} onMouseDown={() => { if (!source && !drawn) reader.own(); }} onMouseDownCapture={linkClick} onContextMenu={linkMenu}>
          {drawn ? <MediaBody tabId={t.id} focused={focused} ctx={ctx} path={path} kind={media!} m={ms!} search={v.search} setReader={r => { v.reader = r; }} onSel={x => tsel.show(x)}
              onCopy={() => fileAction('copyimage', t)} onMenu={at => openCopyMenu(t, at)} />
            : doc.err ? <div className="r-empty"><Icon name="alert" size="xl" /><span>{doc.err}</span></div>
            : doc.binary ? <div className="r-empty bin"><Icon name="file" size="xl" /><span>Binary file, not shown</span></div>
            : doc.disk == null ? <div className="r-empty"><Spinner label="Opening" /></div>
            : page ? (isHtml
                ? <HtmlView tabId={t.id} focused={focused} ctx={ctx} path={path} text={text} onSource={() => show('source')} onSave={() => void save()} />
                : isCsv ? <SheetView key={key} tabId={t.id} focused={focused} path={path} text={text} onEdit={onEdit} onSource={() => show('source')} onSave={() => void save()} onFolder={folder} marks={marks}
                    search={v.search} find={v.find} setReader={r => { v.reader = { ...r, paint: q => { v.find = q; update(); } }; }} onSel={(x, r) => tsel.show(x, r)} />
                : <DrawView key={key} tabId={t.id} focused={focused} ctx={ctx} path={path} text={text} onEdit={onEdit} onSource={() => show('source')} onSave={() => void save()} />)
            : <CodeEditor key={key} ref={ed} tabId={t.id} id={key} value={text} onChange={onEdit} path={path} marks={drows ? null : marks} diff={drows}
                numbers={numbersOn()} wrap={wrapOn()} live={preview && !drows} images={imgBase} find={v.find || undefined} className="src" dataSrc={`file:${path}`} onKey={editorKey} onSel={(x, r) => tsel.show(x, r)} onCursor={onCursor} />}
        </div>
        {tip && <div className="link-tip" role="status">{tip}</div>}
        {side.show && (<>
          <ResizeHandle axis="x" label="Resize file tree" onPointerDown={resizeTree} onDoubleClick={() => resetEdge(TREE_EDGE)} />
          <aside className="ctree" aria-label="Project files">
            <ProjectTree l={lister} st={v.ts} active={path} label="Project files" onOpen={(n, split) => { if (n.dir) toggleDir(lister, v.ts, n.rel); else openFile(ctx, n.rel, { from: t, split }); }}
              onMenu={(n, at) => openContextMenu(at, treeItems(ctx, n.rel, n.dir, re.repo))} />
          </aside>
        </>)}
      </div>
      {tsel.bar}
    </div>
  );
}
