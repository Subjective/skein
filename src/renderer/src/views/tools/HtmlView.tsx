// An HTML file's Preview: the page as a browser draws it, scripts and all, in the page host the Browser tab uses
// (pageframe.ts). In the app that is a sandboxed <webview> in a session of its own, loading skein-page://, which main
// serves from the file's machine (core/pages.ts): the page's relative stylesheets, scripts and images load from
// beside it, locally and over SSH, and nothing in the page can reach Skein. The document is the file view's text,
// unsaved edits included. In a plain browser (dev:web) a sandboxed iframe stands in.
//
// Keys, as in a Browser tab (VIM-MODEL rule 11): in NORMAL j k ctrl-d ctrl-u gg G scroll, r reloads, g p shows the
// source, and i (or enter, or a click) gives the page the keyboard (TERMINAL); esc takes it back.
import { useEffect, useRef } from 'react';
import { api } from '../../api';
import type { KeyLike } from '../../input/keys';
import { keyOf } from '../../input/keys';
import * as A from '../../state/actions';
import { allTabs } from '../../state/layout';
import { S, topLayer, update, ws } from '../../state/store';
import { dispatchKey, syncKeptKeys } from '../../shell/keyboard';
import { openCmdline } from '../../shell/overlays';
import { Button, Icon } from '../../ui/primitives';
import { makeFrame, routeKeys, type Frame } from './pageframe';
import { serveBridge } from './pagebridge';
import { viewState, type Ctx } from './repo';
import { halfPage, useSurface } from './surface';
import { useAnnotate } from './annotate';
import type { Tab } from '../../state/layout';

/** What the page may do in the stand-in iframe: run its scripts, submit its forms, open links (to the system
 *  browser in the app). Never allow-same-origin, which would hand it the app's own origin. */
export const PAGE_SANDBOX = 'allow-scripts allow-forms allow-popups';

interface HState { page: boolean; err?: string; g: number }
const stateOf = (tabId: string) => viewState<HState>(tabId + ':html', () => ({ page: false, g: 0 }));
const frames = new Map<string, Frame>();

function leavePage(tabId: string) {
  const st = stateOf(tabId);
  st.page = false;
  frames.get(tabId)?.el.blur();
  document.querySelector<HTMLElement>(`[data-html="${CSS.escape(tabId)}"]`)?.focus({ preventScroll: true });
  update(s => { s.tick++; });
}

/** A key main kept from the page: esc takes the keyboard back; anything else runs as if the app had it. */
function pageKey(tabId: string, e: KeyLike) {
  if (keyOf(e) === 'esc') { leavePage(tabId); return; }
  frames.get(tabId)?.el.blur();
  dispatchKey(e);
  update(s => { s.tick++; });
}

export function HtmlView({ tabId, focused, ctx, path, text, onSource, onSave, onTitle }: {
  tabId: string; focused: boolean; ctx: Ctx; path: string; text: string; onSource: () => void; onSave: () => void;
  /** The page's <title>, as it changes (a Page tab is named by it). */ onTitle?: (t: string) => void;
}) {
  const st = stateOf(tabId);
  const host = useRef<HTMLDivElement>(null);
  syncKeptKeys();
  const tab = allTabs(ws()).find(x => x.tab.id === tabId)?.tab ?? ({ id: tabId } as Tab);
  const ann = useAnnotate(tab, () => frames.get(tabId), () => path.split('/').pop() || path);
  const annRef = useRef(ann); annRef.current = ann;

  // the page host lives as long as the preview; it is made with its first address (main refuses a webview without one)
  useEffect(() => () => { frames.get(tabId)?.dispose(); frames.delete(tabId); st.page = false; }, [tabId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    void api.fs.page(ctx.machine, ctx.dir, path, text).then(url => {
      if (!live || !host.current) return;
      st.err = undefined;
      const fr = frames.get(tabId);
      if (fr) { fr.load(url); return; }
      const f = makeFrame({
        nav: () => {}, title: () => {}, loading: on => { if (!on) annRef.current.loaded(); },
        ann: e => annRef.current.event(e),
        fail: x => { st.err = `Couldn't show this page: ${x}`; update(); },
        focus: () => {
          // a click into the page: it has the keyboard now, and its pane has the focus
          if (st.page) return;
          st.page = true;
          const hit = allTabs(ws()).find(x => x.tab.id === tabId);
          if (hit?.pane) A.activate(hit.pane.id, tabId);
          update(s => { s.sideFocus = false; s.tick++; });
        },
        key: () => false,
        bridge: r => bridge.request(r),
      }, { partition: 'skein-page', sandbox: PAGE_SANDBOX });
      // the page's skein bridge (shared/pageBridge): threads, groups and theme, live
      const bridge = serveBridge(() => frames.get(tabId), t => onTitle?.(t));
      f.el.setAttribute('title', 'Page preview');
      frames.set(tabId, f);
      const off = routeKeys(f, e => pageKey(tabId, e));
      const dispose = f.dispose;
      f.dispose = () => { off(); bridge.dispose(); dispose(); };
      f.load(url);
      host.current.appendChild(f.el);
    }, e => { if (live) { st.err = `Couldn't show this page: ${e instanceof Error ? e.message : e}`; update(); } });
    return () => { live = false; };
  }, [ctx.machine, ctx.dir, path, text]); // eslint-disable-line react-hooks/exhaustive-deps

  const fr = () => frames.get(tabId);
  const enterPage = () => { const f = fr(); if (!f) return true; st.page = true; update(s => { s.tick++; }); f.focus(); return true; };
  const { own } = useSurface(tabId, focused, {
    kind: 'terminal',
    // the file view's own surface (while the file loaded) hands over once this is on screen
    fieldOwns: () => false,
    mode: () => (st.page ? 'TERMINAL' : ann.on ? 'VISUAL' : 'NORMAL'),
    key: k => {
      const took = st.page ? undefined : ann.key(k);
      if (took !== undefined) return took;
      if (st.page) {
        // the page lost the keys to the app (a palette closed): esc leaves, anything else goes back in
        if (k === 'esc') { leavePage(tabId); return true; }
        fr()?.focus();
        return false;
      }
      const g = Date.now() - st.g < 1200; st.g = 0;
      const step = halfPage(host.current, 20) * 20, f = fr();
      switch (k) {
        case 'i': case 'a': case 'enter': return enterPage();
        case 'v': return ann.start();
        case 'r': case 'f5': f?.reload(); return true;
        case ':': openCmdline(); return true;
        case 'ctrl-s': case 'cmd-s': onSave(); return true;
        case 'p': if (g) { onSource(); return true; } return false;
        case 'j': case 'down': f?.scroll('scrollBy(0, 60)'); return true;
        case 'k': case 'up': f?.scroll('scrollBy(0, -60)'); return true;
        case 'ctrl-d': case 'pagedown': f?.scroll(`scrollBy(0, ${step})`); return true;
        case 'ctrl-u': case 'pageup': f?.scroll(`scrollBy(0, -${step})`); return true;
        case 'G': case 'end': f?.scroll('scrollTo(0, document.documentElement.scrollHeight)'); return true;
        case 'g': if (g) { f?.scroll('scrollTo(0, 0)'); return true; } st.g = Date.now(); return false;   // g t, g p stay sequences
      }
      return false;
    },
  });
  // coming back to a tab whose page had the keys gives them back to the page, as a Browser tab does
  useEffect(() => {
    const f = fr();
    if (focused && st.page && A.steppedInsert() === false) { st.page = false; update(s => { s.tick++; }); return; }
    if (focused && st.page && !topLayer() && !S.sideFocus && !S.leader && !S.seq && f && document.activeElement !== f.el) f.focus();
  });

  return (
    <div className={'br-page html-page' + (st.err ? ' failed' : '')} ref={host} tabIndex={-1} data-html={tabId} onMouseDown={() => own()}>
      {st.err && <div className="r-empty"><Icon name="alert" size="xl" /><span>{st.err}</span><Button small onClick={() => { st.err = undefined; fr()?.reload(); update(); }}>Retry</Button></div>}
      {ann.bar}
    </div>
  );
}
