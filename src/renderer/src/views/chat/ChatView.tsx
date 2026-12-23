// The chat view of a thread, a side chat (a thread forked at a reply) or a subagent (a 'sub' tab).
// Keys: the composer is a Vim field (gg / G stay in its text); k from its first line, { or [[ read the thread
// with the reader; y / n answer the oldest request from NORMAL anywhere in the tab (G7). Claude Code driven from its
// terminal shows a read-only mirror with Show terminal and Take back instead of the composer (G4).
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { oneWriter, type Density, type QuestionAnswer, type ThreadEvent, type ThreadMeta } from '@shared/types';
import type { Surface } from '../../input/dispatcher';
import type { KeyLike } from '../../input/keys';
import { modeChanged, registerTab, tabSurface } from '../../input/surfaces';
import { api } from '../../api';
import { allTabs, type Tab } from '../../state/layout';
import { machine, S, Shown, thread, toast, until, useApp, ws } from '../../state/store';
import * as A from '../../state/actions';
import { LinkWait } from '../../ui/LinkNote';
import { Button, cx, Icon, Spinner } from '../../ui/primitives';
import { canBranch, harnessName, setSubNames, subName } from '../../shell/meta';
import { dispatchKey } from '../../shell/keyboard';
import { openPalette } from '../../shell/overlays';
import { clipImages, Composer, type ComposerHandle, LockedComposer } from './Composer';
import { boundDrag, onText, Reader, trimToText } from './reader';
import { Ticks } from './Ticks';
import { fixError, Transcript, transcriptDeps, type TranscriptCtx } from './Transcript';
import { DENSITY, DENSITY_NAME } from './options';
import { answer as answerReq, blank, bump, incoming, log, outgoing, pending, rememberQuotes, rewindTo, saveDraft, sessionFor, startChat, tabChat, tokenOf, useChat } from './state';
import { QueueTray } from './QueueTray';
import { QuestionTray } from './QuestionTray';
import { BgTray } from './BgTray';
import { ThreadChip } from './ThreadChip';
import { chooseSide, forkAt, newSide, openSide, openSub, quoteToTab, registerChatTab, subList } from './threads';
import { registerHooks } from '../tools/hooks';
import { ChatSelection } from './SelBar';
import { rawAt } from './markdown';
import { chatLink, OS_OPENS } from './links';
import { openInTab, openLinkMenu, webUrl } from '../tools/linkmenu';
import { openContextMenu, pointAt } from '../../ui/contextmenu';
import { yank } from '../../input/register';
import { openFile as openFileAt, openTool, splitClick } from '../tools/open';

/** With Vim keys off, what a tab with nothing focused still takes: enter types, up reads, the mirror bar's arrows. */
const NOVIM_IDLE = new Set(['enter', 'up', 'left', 'right', 'space', 'esc']);

// A click on the link back to a side chat's source opens it in NORMAL. Remember only the origin of the
// click, since holding its target would also keep every node of a just-closed pane alive.
let pressed = { at: 0, anchor: false };
if (typeof document !== 'undefined') document.addEventListener('mousedown', e => {
  pressed = { at: Date.now(), anchor: !!(e.target as Element | null)?.closest?.('.sc-anchor') };
}, true);

type Sub = Extract<ThreadEvent, { t: 'sub' }>;
setSubNames(t => { const e = t.thread ? log(t.thread).events.find(x => x.t === 'sub' && x.id === t.sub) : undefined; return e?.t === 'sub' ? { name: subName(e.name), task: e.task } : { name: 'Subagent' }; });

interface ChatProps { t: Tab; focused: boolean; pane?: string; host?: HTMLElement }
export function ChatView(p: ChatProps) {
  useApp(); useChat(); startChat();
  const th = thread(p.t.thread);
  if (!th) {
    const empty = <div className="empty">This thread is gone.</div>;
    return p.host ? createPortal(empty, p.host) : empty;
  }
  return <Chat key={th.id + (p.t.sub || '')} {...p} th={th} />;
}

/** How many of the last turns a long thread draws first. */
const RECENT = 12;
/** A long thread draws its last turns first, so it opens on its end at once, and every turn above them right after that
 *  frame, in one go: keys pressed meanwhile wait for it, so gg, search and the timeline always see the whole thread. The
 *  turns above are out of view: the thread opens at the bottom. */
function useRecentFirst(events: ThreadEvent[]): ThreadEvent[] {
  const [all, setAll] = useState(false), shown = useContext(Shown);
  let cut = 0;
  if (!all) for (let i = events.length - 1, n = 0; i > 0; i--) if (events[i].t === 'user' && ++n === RECENT) { cut = i; break; }
  useEffect(() => {
    if (!cut || !shown) return;
    let t = 0; const f = requestAnimationFrame(() => { t = window.setTimeout(() => flushSync(() => setAll(true))); });
    return () => { cancelAnimationFrame(f); clearTimeout(t); };
  }, [cut > 0, shown]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => (cut ? events.slice(cut) : events), [events, cut]);
}

function Chat({ t, th, focused, pane, host }: ChatProps & { th: ThreadMeta }) {
  const shown = useContext(Shown);
  useEffect(() => { if (focused && !t.sub) A.markRead(th.id); else if (!focused) A.releaseUnread(th.id); }, [focused, th.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const lg = log(th.id);
  const sub = t.kind === 'sub' ? lg.events.find((e): e is Sub => e.t === 'sub' && e.id === t.sub) : undefined;
  const running = t.kind === 'sub' ? sub?.status === 'running' : th.status === 'running';
  // when the running turn started, for its Working line. Set in render, not an effect: an effect runs after the first
  // running render, which would hand that render the previous turn's start (or the time the chat opened)
  const [since, setSince] = useState(Date.now);
  const [wasRunning, setWasRunning] = useState(running);
  if (running !== wasRunning) { setWasRunning(running); if (running) setSince(Date.now()); }
  // the transcript is followed live while the chat shows it, whoever writes it (another terminal, Skein's own)
  useEffect(() => { api.chat.follow(th.id, true); return () => api.chat.follow(th.id, false); }, [th.id]);

  // Restoring a workspace still loads history and follows live events for every open chat. Wait
  // for its first visit to mount the transcript, editor and portal listeners. Keep them after that.
  const visited = useRef(shown);
  useLayoutEffect(() => { if (shown) visited.current = true; }, [shown]);
  if (!visited.current && !shown) return null;
  const content = <ChatBody t={t} th={th} focused={focused} pane={pane} lg={lg} sub={sub} running={running} since={since} />;
  return host ? createPortal(content, host) : content;
}

function ChatBody({ t, th, focused, pane, lg, sub, running, since }: ChatProps & {
  th: ThreadMeta; lg: ReturnType<typeof log>; sub?: Sub; running: boolean; since: number;
}) {
  const shown = useContext(Shown);
  const subTurns = useSubTurns(th, sub);
  const events = t.kind === 'sub' ? subTurns.events : lg.events;
  const drawn = useRecentFirst(events);
  // a subagent the harness takes no messages for gets a locked composer that says so (its model still shows)
  const locked = t.kind === 'sub' && !sub?.followUps;
  const key = t.kind === 'sub' ? `${th.id}:${t.sub}` : th.id;   // a thread's draft follows the thread, whichever tab shows it
  const tc = tabChat(key);
  const composer = useRef<ComposerHandle>(null);
  const editor = useRef<ComposerHandle>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const read = useRef<HTMLDivElement>(null);
  // read-only: Skein's own terminal drives it (G4), or the harness runs it in a terminal outside Skein (one writer per session)
  const outside = t.kind !== 'sub' && !!th.external && !(oneWriter(th.harness) && th.drive === 'term');
  const mirror = t.kind !== 'sub' && ((oneWriter(th.harness) && th.drive === 'term') || outside);
  const [taking, setTaking] = useState(false);
  // density: the setting, or this view's own after zr / zm (until the tab closes)
  const [dens, setDens] = useState<Density | null>(null);
  const density = dens ?? S.settings.density ?? 'compact';
  const densRef = useRef(density); densRef.current = density;
  // an image pasted anywhere in the focused tab (reader, nothing focused) lands in its composer (app.js paste → curTab)
  useEffect(() => {
    if (!focused || mirror) return;
    const paste = (e: ClipboardEvent) => {
      const el = e.target as Element | null;
      if (el?.closest?.('textarea, input, [contenteditable=true]')) return;   // a field takes its own paste
      const fs = clipImages(e.clipboardData); if (!fs.length) return;
      e.preventDefault();
      for (const f of fs) { const r = new FileReader(); r.onload = () => { const d = tc.edit ? tc.edit.draft : tc.draft; d.images = [...d.images, String(r.result)]; bump(); }; r.readAsDataURL(f); }
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [focused, mirror, tc]);
  // the terminal hands the thread back: say so (the mockup's hand → chat)
  const wasMirror = useRef(mirror);
  // (not after a switch from the terminal, which gives it back as you'd expect)
  const quietBack = useRef(false);
  useEffect(() => { if (wasMirror.current && !mirror && !quietBack.current) toast('Chat has the thread again', { icon: 'chat' }); if (!mirror) quietBack.current = false; wasMirror.current = mirror; }, [mirror]);
  const mirrorRef = useRef<(() => void) | null>(null), mirrorRow = useRef<HTMLDivElement>(null);
  const takeOver = () => void api.threads.update(th.id, { external: 0 });
  const takeBack = () => { setTaking(true); void api.chat.drive(th.id, 'chat').finally(() => setTaking(false)); };
  mirrorRef.current = outside ? takeOver : mirror && !taking ? takeBack : null;
  // switched here from this tab's terminal: chat takes the thread back at once, or when the terminal's turn ends
  useEffect(() => { if (t.view === 'chat' && A.backToChat.delete(t.id) && mirror && !outside && !taking) { quietBack.current = true; takeBack(); } }, [t.view]); // eslint-disable-line react-hooks/exhaustive-deps
  const selection = useRef<((text: string | null) => void) | null>(null);
  const qref = useRef<number | null>(null);
  const bref = useRef<number | null>(null);   // the same for the background processes' tray (BgTray)
  const aref = useRef(false);   // the question tray has the keys (QuestionTray)
  const below = useRef<() => boolean>(() => false);   // j off the transcript's last line: the tray, the queue or a question, if any
  useLayoutEffect(() => registerChatTab(t.id, { thread: th.id, draft: key, composer, editor, reader: () => reader, enter: () => !!read.current && reader.enter(read.current, 'back') }), [t.id, th.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // rule 15: a popup over this pane notes where the keyboard was (the reader's cursor, or the composer's mode and
  // position) and puts it back when it closes
  useEffect(() => registerHooks(t.id, {
    place: () => {
      if (qref.current != null) return { q: qref.current };
      if (bref.current != null) return { b: bref.current };
      if (aref.current) return { a: true };
      if (reader.on && reader.root && reader.f) return { root: reader.root, f: { ...reader.f } };
      const s = composer.current?.field()?.state();
      return s ? { ins: s.mode === 'INSERT', pos: s.pos } : null;
    },
    restore: (pl: unknown) => {
      const r = pl as { root?: HTMLElement; f?: { n: Text; o: number }; ins?: boolean; pos?: number; q?: number; b?: number; a?: boolean } | null;
      if (r?.a && toAskRef.current()) return;
      if (r?.q != null) { (document.activeElement as HTMLElement | null)?.blur(); setQcur(r.q); return; }
      if (r?.b != null) { (document.activeElement as HTMLElement | null)?.blur(); setBcur(r.b); return; }
      if (r?.root && r.f && r.root.isConnected && r.f.n.isConnected) { reader.begin(r.root, 'n', r.f); return; }
      const c = composer.current, f = c?.field(); if (!c || !f) { idle(); return; }
      const pos = Math.min(r?.pos ?? f.state().text.length, f.state().text.length);
      if (r?.ins === false) { c.focus(false); f.at(pos); }
      else { f.set(f.state().text, pos); c.focus(true); }
    },
  }), [t.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the reader over this tab's transcript ----
  const reader = useMemo(() => new Reader({
    tabId: t.id,
    exit: how => {
      // the column reads top to bottom as k climbs it: transcript, background processes, queue, composer
      if (how === 'down' && below.current()) return;
      if (!composer.current) { idle(); return; }
      composer.current.focus(how === 'insert');
      if (how === 'end') { const f = composer.current.field(); const s = f?.state(); if (f && s) f.set(s.text); }
    },
    edit: (id, offset, key) => startEdit(id, offset, key, false, true),
    toEdit: from => {
      const ed = editor.current, f = ed?.field(); if (!ed || !f) return;
      if (tc.edit) tc.edit.reader = true;
      if (from === 'below') { ed.controls(); return; }
      f.focus(false); f.at(0);
      read.current?.querySelector('.m-edit .cm-editor')?.scrollIntoView({ block: 'nearest' });
    },
    answer: yes => answerKey(yes),
    selection: s => selection.current?.(s),
    density: d => {
      const i = Math.max(0, Math.min(DENSITY.length - 1, DENSITY.indexOf(densRef.current) + d)), to = DENSITY[i];
      setDens(to); toast(`${DENSITY_NAME[to]} in this view`, { icon: 'layers' });
    },
  }), [t.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { reader.clear(); reader.unghost(); }, [reader]);

  // ---- answering requests (G7): y the main answer, n the last one ----
  const answerKey = (yes: boolean) => {
    if (t.kind === 'sub') return false;
    const p = pending(th.id)[0]; if (!p) return false;
    // questions: y goes to them (they need a choice), n skips them all
    if (p.request.kind === 'question') { if (yes) toAskRef.current(); else answerReq(th.id, p.request.requestId, p.request.options.at(-1)!.id); return true; }
    const o = p.request.options, pick = yes ? o.find(x => x.primary) || o[0] : o[o.length - 1];
    if (pick) answerReq(th.id, p.request.requestId, pick.id);
    return true;
  };

  // ---- with nothing focused in the tab: NORMAL, i / a type, k reads, y / n answer ----
  const idleKey = useRef({ k: '', at: 0 });
  const idleSurface: Surface = {
    kind: 'layout', mode: () => 'NORMAL',
    key: k => {
      if ((k === 'y' || k === 'n') && answerKey(k === 'y')) return true;
      if (!S.settings.vim && !NOVIM_IDLE.has(k)) return false;   // Vim keys off: the letters below are Vim's
      if ((k === 'i' || k === 'a' || k === 'enter') && composer.current) {   // back into the text at its END (mockup keys.js)
        const f = composer.current.field(); if (f) f.set(f.state().text); composer.current.focus(true); return true;
      }
      // the reader from here too (the mirror bar has no field): [ [ your last message, { the block above
      if (k === '[' && read.current) { const prev = idleKey.current; idleKey.current = { k, at: Date.now() }; if (prev.k === '[' && Date.now() - prev.at < 800) { idleKey.current = { k: '', at: 0 }; if (reader.enter(read.current)) { reader.key('['); reader.key('['); } } return true; }
      if (k === '{' && read.current) { reader.enter(read.current, 'block'); return true; }
      // folds from here too: zr / zm / zR / zM
      if (k === 'z' && read.current) { idleKey.current = { k, at: Date.now() }; return true; }
      if (idleKey.current.k === 'z' && read.current && Date.now() - idleKey.current.at < 800) { idleKey.current = { k: '', at: 0 }; reader.fold(k, read.current); return true; }
      if ((k === 'i' || k === 'a') && mirrorRef.current) { mirrorRef.current(); return true; }   // the mirror bar: i / a take the thread back
      // the mirror bar is a row of buttons (rule 16): h / l along it, enter / space press, esc presses Cancel
      const row = mirrorRow.current;
      if (row && ['h', 'l', 'left', 'right', 'enter', 'space', 'esc'].includes(k)) {
        const bs = [...row.querySelectorAll<HTMLButtonElement>('button:not([disabled])')]; if (!bs.length) return false;
        const cur = bs.indexOf(document.activeElement as HTMLButtonElement), i = cur < 0 ? Math.max(0, bs.findIndex(b => b.classList.contains('primary'))) : cur;
        if (k === 'h' || k === 'left') bs[Math.max(0, i - 1)].focus();
        else if (k === 'l' || k === 'right') bs[Math.min(bs.length - 1, i + 1)].focus();
        else if (k === 'esc') { const out = row.querySelector<HTMLButtonElement>('[data-esc]'); if (!out) return false; out.click(); }
        else bs[i].click();
        return true;
      }
      if ((k === 'k' || k === 'up') && read.current) { reader.enter(read.current, 'view'); return true; }
      if (k === 'G' && read.current) { reader.enter(read.current); return true; }
      return false;
    },
  };
  // The idle keyboard surface closes over the reader. Replace its previous registration and release it on close.
  const unidle = useRef<(() => void) | null>(null);
  const idle = () => { unidle.current?.(); unidle.current = registerTab(t.id, idleSurface); modeChanged(); };
  useEffect(() => {
    if (!scroller.current?.parentElement?.contains(document.activeElement)) idle();
    return () => unidle.current?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // focus follows the pane: a newly focused chat types into its composer (side chats and subagents open in INSERT)
  const wasFocused = useRef(false), previousPane = useRef(pane);
  /** The reader had the keys when something else took them: closing an overlay (a menu, the palette, file search, the
   *  keyboard sheet, rule 15), or coming back from the sidebar or another pane, puts the reading cursor back where it
   *  was rather than handing the keys to the composer. Not after H / L (stepping tabs carries the mode you came from),
   *  a click (it places the keys itself) or opening the thread again (it opens ready to type). */
  const readingUnder = useRef<false | 'layer' | 'away'>(false);
  useLayoutEffect(() => {
    // back to the thread from a side chat's anchor line comes up in NORMAL (the mockup's D3); a thread opened from
    // the sidebar still opens ready to type (VIM-MODEL: the composer is a Field, INSERT). Stepping tabs with H / L
    // never changes the mode: the composer takes the keys in NORMAL
    const by = Date.now() - pressed.at < 500, listed = by && pressed.anchor;
    const u = readingUnder.current, back = u === 'layer' || (u === 'away' && !by && A.steppedInsert() === undefined && !A.justOpened()); if (focused) readingUnder.current = false;
    const onRow = !!(composer.current?.onControls() || editor.current?.onControls());   // its menu closed: the row keeps the keys
    // Reparenting an existing editor releases DOM focus even if its tab stays active.
    const moved = previousPane.current !== pane; previousPane.current = pane;
    if (focused && (!wasFocused.current || moved) && !reader.on && qref.current == null && bref.current == null && !aref.current && !onRow && !(back && !S.layers.length && read.current && reader.enter(read.current, 'back'))) { if (composer.current) composer.current.focus(listed ? false : A.steppedInsert()); else idle(); }
    if (!focused && wasFocused.current) {
      readingUnder.current = reader.on && (S.layers.length ? 'layer' : 'away');
      const el = document.activeElement as HTMLElement | null;
      if (el && scroller.current?.parentElement?.contains(el)) el.blur();
      reader.clear();
    }
    wasFocused.current = focused;
  });

  // ---- scrolling: follow the bottom while you are there ----
  const stick = useRef(true);
  // only you leave the bottom: a scroll right after a key, click, wheel or touch. Layout moves the scroll position
  // too (a reply's estimated height under content-visibility gives way to its real one), and that must not let go
  const intent = useRef(0);
  useEffect(() => {
    if (!shown) return;
    const mark = (e: Event) => {
      // typing or sending in the composer isn't scrolling; its NORMAL-mode keys that read the thread (ctrl-u…) can be
      const k = e as KeyboardEvent, typing = e.type === 'keydown' && !reader.on && !k.ctrlKey && !k.metaKey && (k.key === 'Enter' || k.key === 'Backspace' || k.key.length === 1);
      if (!(typing && (e.target as Element | null)?.closest?.('.comp')) && !(e.type !== 'keydown' && (e.target as Element | null)?.closest?.('.comp'))) intent.current = performance.now();
    };
    const evs = ['keydown', 'pointerdown', 'wheel', 'touchmove'] as const;
    for (const e of evs) window.addEventListener(e, mark, { capture: true, passive: true });
    return () => { for (const e of evs) window.removeEventListener(e, mark, { capture: true }); };
  }, [shown, reader]);
  const lastTop = useRef(0);
  const onScroll = () => {
    const s = scroller.current; if (!s) return;
    const up = s.scrollTop < lastTop.current; lastTop.current = s.scrollTop;
    if (up && performance.now() - intent.current < 500) stick.current = false;   // you moved up, even a line
    else if (s.scrollHeight - s.scrollTop - s.clientHeight < 40) stick.current = true;
  };
  useLayoutEffect(() => { const s = scroller.current; if (s && stick.current) s.scrollTop = s.scrollHeight; }, [events, tc.edit, pane]);
  // Detaching the portal resets the browser's scroll offset. Keep the reader where it was.
  useLayoutEffect(() => { const s = scroller.current; if (s && !stick.current) s.scrollTop = lastTop.current; }, [pane]);
  // the reply also grows without a new event (the Thinking line, the action row under a finished reply, a fold
  // opening, a picture loading), and the thread's own height shrinks as a tray grows over the composer (a question):
  // keep following it
  useEffect(() => {
    const s = scroller.current, col = read.current; if (!s || !col) return;
    const ro = new ResizeObserver(() => { if (stick.current) s.scrollTop = s.scrollHeight; });
    ro.observe(col); ro.observe(s); return () => ro.disconnect();
  }, []);

  // ---- sending ----
  // while a turn runs, enter queues (or steers, by the setting) and mod-enter does the other; subagents only steer
  const send = (alt?: boolean) => {
    if (tc.queued) { saveQueued(); return; }
    const d = tc.draft, text = outgoing(d);
    if (!text && !d.images.length) { if (canContinue) { stick.current = true; reader.forget(); void api.chat.send(th.id, { text: '', resume: true, model: th.model, effort: th.effort, perm: th.perm, ...sessionFor(th) }); } return; }
    // a new turn: k from here reads from the newest lines, not from where you last read (Josh, 2026-12-08)
    stick.current = true;
    const queue = running && t.kind !== 'sub' && ((S.settings.followUp ?? 'queue') === 'queue') !== !!alt;
    if (!queue) reader.forget();
    const sent = t.kind === 'sub' ? api.chat.send(th.id, { text, images: d.images, sub: t.sub })
      : api.chat.send(th.id, { text, images: d.images, model: th.model, effort: th.effort, perm: th.perm, ...sessionFor(th), ...(queue ? { queue } : {}) });
    // refused (the terminal is mid-turn, another process has the thread): the message comes back to the composer
    void sent.catch(e => {
      if (!outgoing(tc.draft) && !tc.draft.images.length) { tc.draft = d; bump(); }
      toast(String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), { icon: 'terminal' });
    });
    rememberQuotes(d);
    tc.draft = blank(); bump();
    saveDraft(key, '');
  };
  const stop = () => void api.chat.interrupt(th.id);
  // Codex: the last turn was stopped, so with nothing typed send continues it (Codex's ▶; Claude Code has no such call)
  const canContinue = th.harness === 'codex' && t.kind !== 'sub' && !running && events.findLast(e => e.t !== 'worked')?.t === 'interrupted';

  // ---- the queue: messages waiting for the running turn (QueueTray) ----
  const queue = t.kind === 'sub' ? [] : th.queue ?? [];
  const [qcur, setQcur] = useState<number | null>(null);
  qref.current = qcur;
  useEffect(() => { if (qcur != null && qcur >= queue.length) setQcur(queue.length ? queue.length - 1 : null); }, [queue.length, qcur]);
  useEffect(() => { if (qcur != null && queue.length === 0) composer.current?.focus(false); }, [queue.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const toQueue = (at = queue.length - 1) => { if (!queue.length) return false; (document.activeElement as HTMLElement | null)?.blur(); setQcur(at); return true; };
  // Editing one: its text goes into the composer (what was there waits in tc.queued.saved) and it is held, so it is not
  // sent meanwhile and the queue waits at it. Send (a check mark) saves it; esc in NORMAL or the row's Cancel keeps it
  // as it was. Either way the composer gets back what it held before.
  const editQueued = (id: string) => {
    const m = queue.find(x => x.id === id); if (!m) return;
    if (tc.queued?.id === id) { composer.current?.focus(true); return; }
    tc.queued = { id, saved: tc.queued?.saved ?? tc.draft };
    void api.chat.holdQueued(th.id, id);
    const back = incoming(m.text);
    tc.draft = { ...blank(), text: back.text, quotes: back.quotes, images: m.images ?? [] }; bump();
    setQcur(null);
    requestAnimationFrame(() => { composer.current?.field()?.set(back.text); composer.current?.focus(true); });
  };
  const endQueued = () => {
    const q = tc.queued; if (!q) return null;
    tc.queued = undefined; tc.draft = q.saved; bump();
    requestAnimationFrame(() => composer.current?.field()?.set(q.saved.text));
    return q.id;
  };
  const cancelQueued = () => { const id = endQueued(); if (id) void api.chat.holdQueued(th.id, null); composer.current?.focus(false); };
  const saveQueued = () => {
    const d = tc.draft, text = outgoing(d);
    if (!text && !d.images.length) return;
    const id = endQueued(); if (!id) return;
    rememberQuotes(d);
    // the hold ends once the new text is in, so the old text never goes out
    void api.chat.editQueued(th.id, id, text, d.images).finally(() => api.chat.holdQueued(th.id, null));
  };
  // it left the queue some other way (sent from another window, the thread changed): the edit ends with it
  useEffect(() => { if (tc.queued && !queue.some(x => x.id === tc.queued!.id)) cancelQueued(); }, [queue]); // eslint-disable-line react-hooks/exhaustive-deps
  // and an edit left open as the view goes lets its hold go
  useEffect(() => () => { if (tc.queued) { const id = endQueued(); if (id) void api.chat.holdQueued(th.id, null); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // ---- background processes (BgTray), stacked above the queue ----
  const tasks = t.kind === 'sub' ? [] : th.tasks ?? [];
  const [bgOpen, setBgOpen] = useState(false);
  const [bcur, setBcur] = useState<number | null>(null);
  bref.current = bcur;
  useEffect(() => { if (bcur != null && !tasks.length) { setBcur(null); composer.current?.focus(false); } }, [tasks.length]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Onto the tray: from below its last row (its heading while shut), from above (j off the transcript) its heading. */
  const toTray = (top = false) => { if (!tasks.length) return false; (document.activeElement as HTMLElement | null)?.blur(); setQcur(null); setBcur(bgOpen && !top ? tasks.length : 0); return true; };
  below.current = () => toTray(true) || toQueue(0) || toAskRef.current();
  const dropQueued = (id: string) => {
    const i = queue.findIndex(x => x.id === id), m = queue[i]; if (!m) return;
    void api.chat.dropQueued(th.id, id);
    // Undo queues it again (at the end), then moves it back to where it was. The queue change reaches the store as a
    // push that can land after send resolves (Codex mirrors its queue on thread/queue/changed), so wait for the new id
    const undo = async () => {
      const had = new Set((thread(th.id)?.queue ?? []).map(x => x.id));
      await api.chat.send(th.id, { text: m.text, images: m.images, queue: true });
      const back = await until(() => thread(th.id)?.queue?.find(x => !had.has(x.id))?.id, 5000);
      if (!back) return;   // it never queued: the turn ended first and it started instead
      const ids = (thread(th.id)?.queue ?? []).map(x => x.id).filter(x => x !== back);
      ids.splice(Math.min(i, ids.length), 0, back); void api.chat.orderQueue(th.id, ids);
    };
    toast('Removed from the queue', { icon: 'trash', action: { label: 'Undo', run: () => void undo() } });
  };
  // ---- questions the agent asks (QuestionTray), on the composer's top edge ----
  const ask = t.kind === 'sub' ? undefined : pending(th.id).find(e => e.request.kind === 'question');
  const [acur, setAcur] = useState(false);
  aref.current = acur;
  const toAsk = () => { if (!ask) return false; (document.activeElement as HTMLElement | null)?.blur(); setQcur(null); setBcur(null); setAcur(true); return true; };
  const toAskRef = useRef(toAsk); toAskRef.current = toAsk;
  // a question that comes while nothing is being typed or read takes the keys; else k (or y) goes to it
  const askId = ask?.request.requestId;
  useEffect(() => {
    if (askId && focused && !reader.on && qref.current == null && bref.current == null && !tc.draft.text.trim()) toAsk();
    if (!askId && aref.current) { setAcur(false); composer.current?.focus(false); }
  }, [askId]); // eslint-disable-line react-hooks/exhaustive-deps
  const answerAsk = (answers: QuestionAnswer[] | null) => {
    if (!ask) return;
    const r = ask.request;
    answerReq(th.id, r.requestId, answers ? 'answers' : r.options.at(-1)!.id, answers ?? undefined);
  };
  // ---- edit and resend (G8) ----
  // `insert`: a click on the message, so INSERT with the caret before the clicked character; else the reader's
  // NORMAL cursor carried over. A message's trailing newlines stay out of the box (the bubble never shows them).
  const startEdit = (id: string, offset?: number, key?: string, insert?: boolean, fromReader?: boolean) => {
    if (t.kind === 'sub' || mirror) return;
    const e = lg.events.find(x => x.id === id); if (!e || e.t !== 'user') return;
    reader.clear();
    const back = incoming(e.text.replace(/\s+$/, ''));   // its block quotes are chips again
    if (offset !== undefined) offset = back.at(offset);
    tc.edit = { event: id, draft: { ...blank(), text: back.text, quotes: back.quotes, images: e.images || [] }, reader: fromReader }; bump();
    // the box takes the keys a frame from now: keys typed before then (the w of c w) wait for it, then go in
    const held: KeyLike[] = [];
    const unhold = registerTab(t.id, { kind: 'field', mode: () => offset === undefined || insert ? 'INSERT' : 'NORMAL', local: () => true, key: (_k, ev) => { held.push(keyCopy(ev)); return true; } });
    const replay = () => {
      for (const ev of held) {
        if (dispatchKey(ev) || ev.ctrlKey || ev.metaKey || ev.altKey) continue;
        if (ev.key.length === 1) document.execCommand('insertText', false, ev.key);   // INSERT: the field types it
        else if (ev.key === 'Backspace') document.execCommand('delete');
      }
    };
    requestAnimationFrame(() => {
      unhold();
      const f = editor.current?.field(); if (!f) return;
      if (offset === undefined) { f.focus(true); replay(); return; }
      const raw = f.state().text, at = offset;   // an offset in the raw text (rawAt)
      if (insert) { f.focus(true); f.set(raw, Math.min(at, raw.length)); replay(); return; }
      // NORMAL never rests past the end of a line (the mockup's Vim.block)
      let pos = Math.min(at, raw.length);
      if (pos > 0 && (pos === raw.length || raw[pos] === '\n') && raw[pos - 1] !== '\n') pos--;
      f.focus(false); f.set(raw, pos);
      if (key) tabSurface(t.id)?.key(key, { key, code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });
      replay();
    });
  };
  const keyCopy = (e: KeyLike): KeyLike => ({ key: e.key, code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey });
  // a double-click on your own message: the first click opened the edit box; the second (and a third) select the
  // word (the line) there in VISUAL instead of landing on whatever the box put under the pointer (the model chip)
  /** The raw-text offset of the character under a point in your message's text, if the point is on it. */
  const offsetAt = (own: Element, x: number, y: number) => {
    const c = document.caretRangeFromPoint?.(x, y);
    return c && own.contains(c.startContainer) ? rawAt(own, (own as HTMLElement).dataset.md ?? '', c.startContainer, c.startOffset) : undefined;
  };
  const bubble = useRef<{ x: number; y: number; off: number; t: number } | null>(null);
  const tcRef = useRef(tc); tcRef.current = tc;
  useEffect(() => {
    if (!shown) return;
    const onDown = (e: MouseEvent) => {
      const own = e.detail === 1 && read.current?.contains(e.target as Node) && (e.target as Element | null)?.closest?.('.m-user.can-edit .mt');
      if (own) {   // note where a click on your own message was: it opens the edit box under the pointer
        bubble.current = { x: e.clientX, y: e.clientY, off: offsetAt(own, e.clientX, e.clientY) ?? 0, t: Date.now() }; return;
      }
      const b = bubble.current;
      if (!b || !tcRef.current.edit || e.detail < 2 || Date.now() - b.t > 900 || Math.hypot(e.clientX - b.x, e.clientY - b.y) > 8) return;
      e.preventDefault(); e.stopPropagation();
      const eat = (x: Event) => { x.preventDefault(); x.stopPropagation(); };
      document.addEventListener('click', eat, { capture: true, once: true });
      b.t = Date.now();
      const detail = e.detail;
      requestAnimationFrame(() => requestAnimationFrame(() => pick(b, detail)));   // after startEdit's own focus
    };
    const pick = (b: { off: number }, detail: number) => {
      const f = editor.current?.field(); if (!f) return;
      const raw = f.state().text, at = Math.min(b.off, Math.max(0, raw.length - 1));
      let a = at, z = at;
      if (detail >= 3) { a = raw.lastIndexOf('\n', at - 1) + 1; z = raw.indexOf('\n', at); if (z < 0) z = raw.length; z = Math.max(a, z - 1); }
      else { const w = /[\p{L}\p{N}_]/u; if (w.test(raw[at] || '')) { while (a > 0 && w.test(raw[a - 1])) a--; while (z < raw.length - 1 && w.test(raw[z + 1])) z++; } }
      f.focus(false); f.at(z, { anchor: a, mode: 'INSERT' });   // a mouse selection: typing replaces it (VIM-MODEL rule 10)
      modeChanged();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  // k on the edit box's first line reads the conversation above it, j on its row of controls the conversation below,
  // with the box left open (the mockup's 'up'); j / k in the reader come back into it
  const readBesideEdit = (d: -1 | 1) => {
    const root = read.current, box = root?.querySelector('.m-edit');
    return !!root && !!box && reader.fromEdit(root, box, d);
  };
  // esc out of an edit box goes back to where it was opened from: the reader's cursor on that message when you were
  // reading (the mockup's editCancel), else the composer (a click on the message left no reading cursor to go back to)
  const cancelEdit = () => {
    const id = tc.edit?.event, reading = tc.edit?.reader; tc.edit = undefined; bump();
    requestAnimationFrame(() => {
      // you already went on to a field (the composer) in the frame the box took to close: it keeps the keys
      const on = document.activeElement;
      if (on?.matches('textarea, input, [contenteditable]') && !on.closest('.m-edit')) return;
      const root = read.current, el = id && root?.querySelector(`.m-user[data-ev="${CSS.escape(id)}"] .mt`);
      if (reading && root && el) { reader.root = root; reader.at(el); } else composer.current?.focus(false);
    });
  };
  const resend = () => {
    const ed = tc.edit; if (!ed) return;
    const text = outgoing(ed.draft); if (!text && !ed.draft.images.length) return;
    rewindTo(th.id, ed.event); rememberQuotes(ed.draft); reader.forget();
    void api.chat.send(th.id, { text, images: ed.draft.images, rewind: ed.event, model: th.model, effort: th.effort, perm: th.perm, ...sessionFor(th) });
    tc.edit = undefined; bump(); stick.current = true; composer.current?.focus(true);
  };

  // ---- our / commands ----
  const lastText = () => [...lg.events].reverse().find(e => e.t === 'text')?.id;
  // /side: a new side chat about the quote in the composer (its quotes move over with it), else the last reply
  const sideFromDraft = async () => {
    const qs = tc.draft.quotes;
    const at = qs.map(q => /^ev:[^:]+:(.+)$/.exec(q.src)?.[1]).find(Boolean) ?? lastText();
    const id = await newSide(th, at);
    if (qs.length) {
      let text = tc.draft.text;
      for (const q of qs) text = text.replace(tokenOf(q), '');
      text = text.replace(/ {2,}/g, ' ').trim();
      tc.draft = { ...tc.draft, text, quotes: [] };
      saveDraft(key, text, []); composer.current?.field()?.set(text); bump();
    }
    openSide(id);
    if (qs.length) requestAnimationFrame(() => { const x = allTabs(ws()).find(y => y.tab.thread === id); if (x) for (const q of qs) quoteToTab(x.tab.id, q); });
  };
  const onCommand = (cmd: string, anchor: DOMRect) => {
    if (cmd === '/subagents') return subList(th, lg.events, anchor);
    // /fork: the Fork button under the last reply. A running turn's reply isn't one to fork at yet
    if (cmd === '/fork') { const at = lastText(); return void (running ? toast('Fork once this turn finishes') : at ? forkAt(th, at) : toast('Nothing to fork yet')); }
    if (cmd === '/side') return void sideFromDraft();
    if (cmd === '/sidechats') return chooseSide(th, anchor, lastText(), openSide);
    if (cmd === '/clear' || cmd === '/new') return void A.freshThread(th);
    if (cmd === '/diff') return openTool('changes', t);
    if (cmd === '/resume') return openPalette();
  };

  // ---- reader entry from the composer: k on its first line, {, [[ (gg / G are the composer's own, as in Vim) ----
  const lastKey = useRef({ k: '', at: 0 });
  const onNormalKey = (k: string) => {
    if ((k === 'y' || k === 'n') && answerKey(k === 'y')) return true;
    const prev = lastKey.current; lastKey.current = { k, at: Date.now() };
    if (k === '{' && read.current) {   // the thread above, unless the draft has a blank line above the cursor
      const st = composer.current?.field()?.state();
      if (st && /\n[ \t]*\n/.test(st.text.slice(0, st.pos))) return false;
      reader.enter(read.current, 'block'); return true;
    }
    // [[ : your last message (rule 7)
    if (k === '[' && prev.k === '[' && Date.now() - prev.at < 800 && read.current) {
      lastKey.current = { k: '', at: 0 };
      if (reader.enter(read.current)) { reader.key('['); reader.key('['); }
      return true;
    }
    if (k === '[') return true;
    return false;
  };

  // one object, updated in place, so the transcript's handlers stay current when it is not drawn again (transcriptDeps)
  const ctx = Object.assign(useRef({} as TranscriptCtx).current, {
    thread: th, src: t.kind === 'sub' ? `sub:${t.sub}` : `ev:${th.id}`, main: t.kind !== 'sub' && !th.side, density,
    editing: tc.edit?.event,
    editBox: tc.edit && (
      <Composer ref={editor} tab={t} thread={th} box={tc.edit} placeholder="Edit message"
        onSend={resend} onLeave={cancelEdit} onCommand={onCommand}
        onLeaveUp={() => void readBesideEdit(-1)} onLeaveBelow={() => readBesideEdit(1)} />
    ),
    onEdit: t.kind === 'sub' || mirror || !canBranch(th.harness) ? undefined : (id, x, y) => {
      const own = x === undefined ? null : read.current?.querySelector(`.m-user[data-ev="${CSS.escape(id)}"] .mt`);
      startEdit(id, own ? offsetAt(own, x!, y!) : undefined, undefined, true);
    },
    onSide: t.kind === 'sub' || th.side || !canBranch(th.harness) ? undefined : at => void newSide(th, at).then(openSide),
    onFork: t.kind === 'sub' || th.side || !canBranch(th.harness) ? undefined : at => void forkAt(th, at),
    onOpenSub: id => openSub(th, id),
    onOpenSide: id => openSide(id),
    onFix: e => fixError(th, e, () => A.setView(t, 'term')),
  } satisfies TranscriptCtx);

  // the mouse (as the mockup): a click in the transcript moves the reader's cursor there (NORMAL), a drag selects
  // (VISUAL), a triple click selects lines. A click outside a message being edited cancels the edit first. A click
  // on nothing readable still leaves INSERT: the composer lets go and the tab is in NORMAL.
  /** Where the button went down: a double-click that started on text and was dragged off it is a word-wise selection. */
  /** Null when the press began outside the thread: a menu item picks on mousedown and closes, so its mouseup lands on
   *  whatever was under the menu, and that is not a click in the transcript (it would take the keys from an edit). */
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<AbortController | null>(null);
  useEffect(() => () => drag.current?.abort(), []);
  const onMouseDown = (e: React.MouseEvent) => {
    drag.current?.abort();
    downAt.current = { x: e.clientX, y: e.clientY };
    const root = read.current, target = e.target as Element;
    if (!root || e.button !== 0 || target.closest('input, textarea, [contenteditable=true]')) return;
    const inside = root.contains(target), triple = e.detail >= 3 && !target.closest('.m-edit');
    if (!inside && !triple) return;
    // Listen to page selections only during this drag. Typing in a field changes the page selection too.
    const ctrl = drag.current = new AbortController(), { signal } = ctrl;
    const up = () => { ctrl.abort(); drag.current = null; };
    addEventListener('mouseup', up, { capture: true, signal });
    addEventListener('blur', up, { signal });
    if (inside) document.addEventListener('selectionchange', () => boundDrag(root), { signal });
    if (!triple) return;
    // a triple click: the line's (or paragraph's) text from the press, not on into the next line until mouseup
    let frame = 0;
    const trim = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (root.isConnected) trimToText(root); }); };
    trim();
    addEventListener('mousemove', trim, { capture: true, signal });
  };
  const onMouseUp = (e: React.MouseEvent) => {
    const root = read.current, down = downAt.current; downAt.current = null;
    if (!root || !down || e.button !== 0) return;
    const ev = e.nativeEvent, target = ev.target as Element;
    // a press on a control is the control's; a drag that only ends on one (from text above it) is still a selection.
    // A link in the text is text too: a click puts the cursor on it (and onLinkClick then follows it)
    const ctl = target.closest('.m-edit, .menu, .seltb, button, input, textarea, a:not(.clink), [role=dialog], [data-zoom], summary .flink');
    if (ctl && (ctl.contains(document.elementFromPoint(down.x, down.y)) || !getSelection()?.toString())) return;
    if (target.closest('summary') && ev.detail < 2) return;   // a click folds; a double-click selects its words (VISUAL)
    if (target.closest('.m-user.can-edit') && !target.closest('.clink, .flink') && !getSelection()?.toString()) return;   // that click opens the edit box
    setTimeout(() => {
      if (read.current !== root) return;   // never re-enter a reader after its tab closed
      const s = getSelection();
      // a double-click on blank space (beside a line, the margin, next to a bubble) does nothing: no stray VISUAL
      // (a drag that started on text and ended past a line's or paragraph's end keeps its selection). A triple
      // click beside a line selects that line's paragraph, as the browser does; only one off every line does nothing
      const beside = ev.detail >= 3;
      if (ev.detail >= 2 && !target.closest('.diff .dl > .n') && !onText(ev.clientX, ev.clientY, beside) && !onText(down.x, down.y, beside)) { s?.removeAllRanges(); selection.current?.(null); if (reader.on && reader.mode !== 'n') reader.clear(); return; }
      if (s && !s.isCollapsed && root.contains(s.anchorNode)) selection.current?.(s.toString());
      // with Vim keys off the mouse clicks and selects as in any app: no reader cursor, no NORMAL / VISUAL
      if (S.settings.vim) reader.fromMouse(ev, root, down);   // first, while the text under the pointer is where it was clicked
      if (tc.edit && (!s || s.isCollapsed)) { tc.edit = undefined; bump(); }
      if (!reader.on) {
        const el = document.activeElement as HTMLElement | null;
        if (el && el.matches('textarea, input') && scroller.current?.parentElement?.contains(el)) el.blur();
        idle();
      }
    }, 0);
  };
  // a link in a reply (.clink) or a file named in a reply or a tool row (.flink): a click follows it (and does not
  // fold its row); with a modifier a file opens in a new split. The reader's keys (enter, g x, g f) click it too.
  // A mouse click follows it after onMouseUp has put the cursor there, so the file it opens keeps the focus.
  const onLinkClick = (e: React.MouseEvent) => {
    const t = e.target as Element, link = t.closest<HTMLElement>('.clink') || t.closest<HTMLElement>('.flink');
    if (!link || getSelection()?.toString()) return;
    e.preventDefault(); e.stopPropagation();
    const split = splitClick(e);
    if (e.detail > 0) setTimeout(() => follow(link, split), 0); else follow(link, split);
  };
  const follow = (link: HTMLElement, split: boolean) => {
    const to = link.matches('.clink') ? chatLink(link.dataset.href || '', th.dir) : chatLink(link.dataset.p || link.textContent || '', th.dir);
    if (to.kind === 'none') { toast(`Skein does not open ${(link.dataset.href || '').replace(/:.*/, ':')} links`); return; }
    if (to.kind === 'external') { if (split && webUrl(to.url)) openInTab(to.url, t); else void api.app.openExternal(to.url); return; }
    // a skein://file link names its machine (by id or name)
    const m = to.machine ? machine(to.machine) ?? S.machines.find(x => x.name.toLowerCase() === to.machine!.toLowerCase()) : machine(th.machine);
    if (!m) { toast(`No machine ${to.machine}`); return; }
    const full = to.dir.replace(/[\\/]+$/, '') + '/' + to.path;
    if (!m.ssh && !split && OS_OPENS.test(to.path)) { void api.app.openPath(full).catch(() => toast(`No file at ${to.path}`)); return; }
    reader.clear();
    openFileAt({ machine: m.id, dir: to.dir }, to.path, { line: to.line, col: to.col, split });
  };
  // a right-click (or shift-f10 / the menu key in the reader) on a web link: New tab or Default browser
  // a right-click on a web link: its menu; elsewhere on one of your messages: Edit and resend, Copy (Josh, 2026-12-03)
  const onLinkMenu = (e: React.MouseEvent) => {
    const link = (e.target as Element).closest<HTMLElement>('.clink'), to = link && chatLink(link.dataset.href || '', th.dir);
    if (to?.kind === 'external' && webUrl(to.url)) { e.preventDefault(); openLinkMenu(to.url, pointAt(e), t); return; }
    const mine = !link ? (e.target as Element).closest<HTMLElement>('.m-user[data-ev]') : null;
    if (!mine) return;
    e.preventDefault();
    const id = mine.dataset.ev!, text = mine.querySelector<HTMLElement>(':scope > .m-clip > .mt')?.dataset.md ?? '';
    openContextMenu(pointAt(e), [
      { label: 'Edit and resend', icon: <Icon name="pencil" />, kbd: 'E', dis: !ctx.onEdit, data: () => { reader.clear(); ctx.onEdit?.(id); } },
      { label: 'Copy', icon: <Icon name="copy" />, kbd: 'Y', dis: !text, data: () => { yank(text); toast('Copied', { icon: 'copy' }); } },
    ], 'msg-menu');
  };
  // a field in this tab taking the focus takes the cursor too: the reader's goes (never two cursors)
  const onFocusIn = (e: React.FocusEvent) => { if ((e.target as Element).matches('textarea, input') && reader.on) reader.clear(); };

  const parent = th.parent && t.kind !== 'sub' ? thread(th.parent.id) : undefined;
  // a fork: a line where its own messages begin, after the turns it carried over, linking back to the thread it came from
  const forkLine = !th.side && parent && th.parent?.carried != null ? {
    carried: th.parent.carried,
    line: <button type="button" className="sc-anchor fork-line" title="Open the original thread" onClick={() => A.openThread(parent.id)}>
      <Icon name="branch" /><span>Forked from {parent.title}</span>
    </button>,
  } : undefined;
  const anchorText = th.side && th.parent?.at ? (log(th.parent.id).events.find(e => e.id === th.parent!.at) as { text?: string } | undefined)?.text : undefined;
  return (
    <div className={cx('chat', (th.side || t.kind === 'sub') && 'side')} onFocus={onFocusIn}>
      <div className="thread" ref={scroller} onScroll={onScroll} onMouseDown={onMouseDown} onMouseUp={onMouseUp} onClick={onLinkClick} onContextMenu={onLinkMenu}>
        <div className="col" data-read ref={read}>
          {th.side && parent && (
            <button type="button" className="sc-anchor" title="Open the thread at this message" onClick={() => A.openThread(parent.id)}>
              <Icon name="branch" /><span>{anchorText ? anchorText.replace(/[`*]/g, '') : parent.title}</span>
            </button>
          )}
          {th.spawnedBy && t.kind !== 'sub' && (
            <div className="sc-anchor fork-line origin-line"><Icon name="compose" /><span>Started by</span><ThreadChip id={th.spawnedBy} /></div>
          )}
          {(t.kind === 'sub' ? !subTurns.loaded : !lg.loaded) && !events.length ? <div className="empty">{t.kind !== 'sub' && lg.unread && machine(th.machine)?.link !== 'up' ? <LinkWait machine={machine(th.machine)} /> : <Spinner />}</div>
            : !events.length && !th.side && t.kind !== 'sub' ? <div className="empty"><Icon name={th.harness} size="xl" /></div>
            : <Transcript events={drawn} c={ctx} running={!!running} since={since} deps={transcriptDeps(ctx)} fork={forkLine} />}
        </div>
      </div>
      {t.kind !== 'sub' && <Ticks scroller={scroller} version={tc.edit ? drawn.length + ':' + tc.edit.event : drawn.length} />}
      <div className="compw"><div className="col">
        {outside ? (
          <div className="mirror kbrow" role="status" ref={mirrorRow}><Icon name="terminal" />
            <span>{`${harnessName(th.harness)} is running this thread in another terminal`}</span><span className="sp" />
            <Button small variant="primary" title="Send from here. Close the other terminal first, so only one writes to this thread" onClick={takeOver}>Take over</Button>
          </div>
        ) : mirror ? (
          <div className="mirror kbrow" role="status" ref={mirrorRow}><Icon name="terminal" />
            <span>{taking ? 'Chat takes over when this turn finishes' : `${harnessName(th.harness)} is driving this thread in its terminal`}</span><span className="sp" />
            {taking
              ? <Button small data-esc onClick={() => { setTaking(false); void api.chat.drive(th.id, 'term'); }}>Cancel</Button>
              : <><Button small onClick={() => A.setView(t, 'term')}>Show terminal</Button>
                <Button small variant="primary" title="Continue here. The terminal picks up what you send when you open it again" onClick={takeBack}>Take back</Button></>}
          </div>
        ) : locked ? (
          <LockedComposer thread={th} model={subTurns.model} text={`${harnessName(th.harness)} subagents can't take follow-ups`} />
        ) : (
          <>
          {!!tasks.length && <BgTray tabId={t.id} thread={th.id} tasks={tasks} open={bgOpen} onOpen={setBgOpen} cursor={focused ? bcur : null} onCursor={setBcur}
            onLeaveDown={() => { setBcur(null); if (!toQueue(0) && !toAsk()) composer.current?.focus(false); }}
            onLeaveUp={() => { setBcur(null); if (!read.current || !reader.enter(read.current, 'view')) composer.current?.focus(false); }}
            onOpenSub={id => openSub(th, id)} />}
          <QueueTray key={th.id} tabId={t.id} items={queue} steers={t.kind === 'sub' ? undefined : th.steers} paused={th.queuePaused} running={!!running} cursor={focused ? qcur : null} onCursor={setQcur}
            onLeaveDown={() => { setQcur(null); if (!toAsk()) composer.current?.focus(false); }}
            onLeaveUp={() => { setQcur(null); if (toTray()) return; if (!read.current || !reader.enter(read.current, 'view')) composer.current?.focus(false); }}
            onSteer={id => void api.chat.steerQueued(th.id, id)} onDrop={dropQueued} editing={tc.queued?.id ?? null} onEdit={editQueued} onCancelEdit={cancelQueued}
            onOrder={ids => void api.chat.orderQueue(th.id, ids)} onResume={() => void api.chat.resumeQueue(th.id)}
            onRewrite={(id, text) => void api.chat.editQueued(th.id, id, text)}
            onSplit={id => void api.chat.splitQueued(th.id, id).catch(e => toast(String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), { icon: 'queue' }))} />
          {ask && <QuestionTray key={ask.request.requestId} tabId={t.id} req={ask.request} cursor={focused && acur} onCursor={on => { if (on) toAsk(); else setAcur(false); }}
            onLeaveDown={() => { setAcur(false); composer.current?.focus(false); }}
            onLeaveUp={() => { setAcur(false); if (toQueue() || toTray()) return; if (!read.current || !reader.enter(read.current, 'view')) composer.current?.focus(false); }}
            onAnswer={answerAsk} />}
          <Composer ref={composer} tab={t} persist={key} thread={th} box={tc} running={!!running && t.kind !== 'sub'} onSend={send} onStop={stop}
            placeholder={t.kind === 'sub' ? `Message ${sub ? subName(sub.name) : 'subagent'}` : th.side ? 'Ask in this side chat' : undefined}
            showContext={t.kind !== 'sub'} bare={t.kind === 'sub'} model={t.kind === 'sub' ? subTurns.model : undefined} onCommand={onCommand} editing={!!tc.queued} onLeave={() => { if (tc.queued) { cancelQueued(); return; } if (ws().pf === t.id) A.closeFocusedPopup(); else { (document.activeElement as HTMLElement | null)?.blur(); idle(); } }}
            onLeaveUp={() => { if (toAsk() || toQueue() || toTray()) return; if (read.current && !reader.enter(read.current, 'view')) composer.current?.focus(false); }} onNormalKey={onNormalKey}
            onFocus={() => { setQcur(null); setBcur(null); setAcur(false); }} canContinue={canContinue} />
          </>
        )}
      </div></div>
      <ChatSelection ref={selection} tab={t} read={read} reader={reader} />
    </div>
  );
}

/** A subagent's turns: what the harness keeps of it (read when its popup opens, and again every few seconds while
 *  it runs, since a session driven from a terminal streams nothing here), with what streamed in live on top. */
function useSubTurns(th: ThreadMeta, sub: Sub | undefined): { events: ThreadEvent[]; loaded: boolean; model?: string } {
  const [kept, setKept] = useState<ThreadEvent[] | null>(null), [model, setModel] = useState<string>();
  const shown = useContext(Shown), id = shown ? sub?.id : undefined, agent = sub?.agent, running = sub?.status === 'running';
  useEffect(() => {
    if (!id) return;
    let live = true;
    const read = () => api.threads.sub(th.id, { id, ...(agent ? { agent } : {}) }).then(h => { if (live) { setKept(h.events); if (h.model) setModel(h.model); } }, () => { if (live) setKept(k => k ?? []); });
    void read();
    const timer = running ? setInterval(read, 2500) : undefined;
    return () => { live = false; if (timer) clearInterval(timer); };
  }, [th.id, id, agent, running]);
  return useMemo(() => ({ events: mergeTurns(kept ?? [], sub?.events ?? []), loaded: kept !== null || !!sub?.events?.length, model: sub?.model ?? model }), [kept, sub?.events, sub?.model, model]);
}

/** The kept turns, with each live event in its place (or after them, when it is newer than the record). */
function mergeTurns(kept: ThreadEvent[], live: ThreadEvent[]): ThreadEvent[] {
  if (!kept.length) return live;
  if (!live.length) return kept;
  const at = new Map(kept.map((e, i) => [e.id, i]));
  const out = [...kept];
  for (const e of live) { const i = at.get(e.id); if (i == null) out.push(e); else out[i] = e; }
  return out;
}

