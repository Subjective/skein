// Annotating a web page: pick an element of a page Skein shows (a Page tab, an .html file's Preview, a Browser tab)
// and quote it into a chat, as text is quoted. This is the page's half. It runs in the page: a preview's page has it
// in the bridge script (shared/pageBridge), and the app puts it into any other page (a Browser tab's webview) when
// annotating starts. The host (renderer views/tools/annotate.tsx) drives it with commands, since Skein keeps the
// keyboard: start, move (j / k through the page's elements, h / l out and in), hints (f), pick, stop; and marks: the
// elements whose quotes wait in a composer, kept lit. The page answers with what was picked, through the bridge's
// way out (a console line with the marker in a webview, postMessage in the iframe stand-in).

export type AnnMove = 'next' | 'prev' | 'parent' | 'child' | 'first' | 'last';
export type AnnCommand =
  | { start: true } | { stop: true } | { move: AnnMove } | { hints: boolean } | { hint: string } | { pick: true }
  | { marks: { sel: string; hot?: boolean }[] } | { reveal: string };
/** What the page tells the host: an element picked (its selector, a short name such as button.prrow, its words, and
 *  where it is in the page's viewport), hints ended without a pick, or annotating ended from the page. */
export type AnnEvent =
  | { picked: { sel: string; name: string; text: string; rect: { x: number; y: number; w: number; h: number } } }
  | { hints: false } | { stopped: true };

export const ANNOTATE_JS = String.raw`(() => {
  if (window.__skeinAnn) return;
  const MARK = '\u2063skein:';
  const send = m => { const x = { ann: m }; if (window.parent !== window) window.parent.postMessage({ skein: x }, '*'); else console.debug(MARK + JSON.stringify(x)); };
  const BLUE = '#3b82f6';
  const ATOM = 'a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],img,svg,video,canvas,picture,iframe';
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'BR', 'WBR']);
  let on = false, cur = null, picked = null, hints = null, typed = '', marks = [], flash = null;

  // the overlay: a shadow root over the page that takes no pointer
  const host = document.createElement('skein-annotate');
  host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>' +
    '.b{position:fixed;box-sizing:border-box;border-radius:6px;pointer-events:none}' +
    '.cur{border:1.5px dashed ' + BLUE + ';background:rgba(59,130,246,.06)}.cur.on{border-style:solid;border-width:2px;background:rgba(59,130,246,.1)}' +
    '.mk{border:2px solid ' + BLUE + ';background:rgba(59,130,246,.07)}.mk.hot{background:rgba(59,130,246,.16)}' +
    '.fl{border:2px solid ' + BLUE + ';background:rgba(59,130,246,.22);transition:opacity .9s}' +
    '.tag{position:fixed;padding:2px 7px;border-radius:5px;background:' + BLUE + ';color:#fff;font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis}' +
    '.h{position:fixed;padding:0 4px;border-radius:4px;background:#fde047;color:#111;border:1px solid #a16207;font:700 11px/16px ui-monospace,SFMono-Regular,Menlo,monospace;text-transform:uppercase}.h i{font-style:normal;opacity:.45}' +
    '</style><div id="l"></div>';
  const layer = root.getElementById('l');
  const mount = () => { if (!host.isConnected) document.documentElement.appendChild(host); };

  const big = el => { const r = el.getBoundingClientRect(); return r.width >= 4 && r.height >= 4; };
  const shown = el => { const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  const ownText = el => { for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) return true; return false; };
  const atom = el => el.matches(ATOM) || el.tagName.includes('-');
  // the page's elements one by one, in order: a link, button or field, an image, a custom element, or the outermost
  // element with words of its own (a paragraph, a heading, a cell)
  const items = () => {
    const out = [];
    const walk = el => {
      for (const c of el.children) {
        if (SKIP.has(c.tagName) || c === host) continue;
        if (!shown(c)) continue;
        if (big(c) && (atom(c) || ownText(c))) { out.push(c); continue; }
        walk(c);
      }
    };
    if (document.body) walk(document.body);
    return out;
  };
  // the item an element is in (what the pointer over it would pick)
  const itemOf = el => {
    const chain = [];
    for (let e = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) chain.unshift(e);
    return chain.find(e => atom(e) || ownText(e)) || el;
  };
  const sel = el => {
    const uniq = e => e.id && document.querySelectorAll('#' + CSS.escape(e.id)).length === 1;
    const parts = [];
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      if (uniq(e)) { parts.unshift('#' + CSS.escape(e.id)); break; }
      let s = e.tagName.toLowerCase();
      const p = e.parentElement;
      if (p) { const same = [...p.children].filter(x => x.tagName === e.tagName); if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(e) + 1) + ')'; }
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const nameOf = el => { const c = [...el.classList].find(x => !/^(on|cur|is-|has-)/.test(x)); return el.tagName.toLowerCase() + (c ? '.' + c : ''); };
  const textOf = el => (el.getAttribute('aria-label') || el.innerText || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('href') || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const find = s => { try { return document.querySelector(s); } catch (e) { return null; } };

  const box = (el, cls) => { const r = el.getBoundingClientRect(), d = document.createElement('div'); d.className = 'b ' + cls; Object.assign(d.style, { left: r.left - 3 + 'px', top: r.top - 3 + 'px', width: r.width + 6 + 'px', height: r.height + 6 + 'px' }); return d; };
  let queued = false;
  const draw = () => {
    if (queued) return; queued = true;
    requestAnimationFrame(() => {
      queued = false;
      layer.replaceChildren();
      for (const m of marks) { const el = find(m.sel); if (el) layer.append(box(el, 'mk' + (m.hot ? ' hot' : ''))); }
      if (flash) { const el = find(flash); if (el) layer.append(box(el, 'fl')); }
      const el = picked || cur;
      if (on && el && el.isConnected) {
        layer.append(box(el, 'cur' + (picked ? ' on' : '')));
        const r = el.getBoundingClientRect(), t = document.createElement('div');
        t.className = 'tag'; t.textContent = nameOf(el);
        Object.assign(t.style, { left: Math.max(4, r.left - 3) + 'px', top: (r.top > 26 ? r.top - 25 : r.bottom + 6) + 'px' });
        layer.append(t);
      }
      if (hints) for (const h of hints) {
        if (!h.code.startsWith(typed)) continue;
        const r = h.el.getBoundingClientRect(), d = document.createElement('div');
        d.className = 'h'; d.innerHTML = '<i></i><span></span>';
        d.firstChild.textContent = typed; d.lastChild.textContent = h.code.slice(typed.length);
        Object.assign(d.style, { left: Math.max(2, r.left - 2) + 'px', top: Math.max(2, r.top - 2) + 'px' });
        layer.append(d);
      }
      if (!on && !marks.length && !flash) host.remove(); else mount();
    });
  };
  addEventListener('scroll', draw, true);
  addEventListener('resize', draw);

  const go = el => { if (!el) return; cur = el; picked = null; el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); draw(); };
  const after = (list, el, back) => {
    if (!el) return list[back ? list.length - 1 : 0];
    const i = list.indexOf(el);
    if (i >= 0) return list[back ? Math.max(0, i - 1) : Math.min(list.length - 1, i + 1)];
    // a container (after h): the next item after it, or before it
    const pos = x => el.compareDocumentPosition(x);
    return back ? [...list].reverse().find(x => pos(x) & Node.DOCUMENT_POSITION_PRECEDING) || list[0]
      : list.find(x => (pos(x) & Node.DOCUMENT_POSITION_FOLLOWING) && !(pos(x) & Node.DOCUMENT_POSITION_CONTAINED_BY)) || list[list.length - 1];
  };
  const inView = el => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
  const pick = () => {
    const el = cur; if (!el) return;
    picked = el; hints = null; typed = ''; draw();
    const r = el.getBoundingClientRect();
    send({ picked: { sel: sel(el), name: nameOf(el), text: textOf(el), rect: { x: r.left, y: r.top, w: r.width, h: r.height } } });
  };
  // codes for n hints from the home row: one letter while they fit, else two
  const codes = n => { const k = 'asdfghjkl'; if (n <= k.length) return [...k].slice(0, n); const o = []; for (const a of k) for (const b of k) o.push(a + b); return o.slice(0, n); };

  const stopIn = e => { if (!on) return; e.preventDefault(); e.stopImmediatePropagation(); };
  for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'dblclick', 'contextmenu']) addEventListener(t, stopIn, true);
  addEventListener('click', e => { if (!on) return; stopIn(e); cur = itemOf(e.target); pick(); }, true);
  addEventListener('mousemove', e => { if (!on || picked || hints) return; const el = itemOf(e.target); if (el !== cur) { cur = el; draw(); } }, true);

  const run = c => {
    if (c.start) { on = true; picked = null; hints = null; typed = ''; if (!cur || !cur.isConnected) cur = items().find(inView) || null; draw(); return; }
    if (c.stop) { on = false; cur = picked = hints = null; typed = ''; draw(); return; }
    if (c.marks) { marks = c.marks; draw(); return; }
    if (c.reveal) { const el = find(c.reveal); if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); flash = c.reveal; draw(); setTimeout(() => { if (flash === c.reveal) { flash = null; draw(); } }, 1400); } return; }
    if (!on) return;
    if (c.move) {
      const list = items();
      if (c.move === 'first') go(list[0]);
      else if (c.move === 'last') go(list[list.length - 1]);
      else if (c.move === 'parent') { if (cur && cur.parentElement && cur.parentElement !== document.body && cur.parentElement !== document.documentElement) go(cur.parentElement); }
      else if (c.move === 'child') { const inner = cur && list.find(x => cur !== x && cur.contains(x)); if (inner) go(inner); }
      else go(after(list, cur, c.move === 'prev'));
      return;
    }
    if ('hints' in c) {
      if (!c.hints) { hints = null; typed = ''; draw(); return; }
      const vis = items().filter(inView), cs = codes(vis.length);
      hints = vis.map((el, i) => ({ el, code: cs[i] })); typed = ''; picked = null; draw();
      return;
    }
    if (c.hint != null) {
      if (!hints) return;
      typed = c.hint === '\b' ? typed.slice(0, -1) : typed + c.hint.toLowerCase();
      const left = hints.filter(h => h.code.startsWith(typed));
      if (!left.length) { hints = null; typed = ''; draw(); send({ hints: false }); return; }
      const hit = left.find(h => h.code === typed);
      if (hit) { cur = hit.el; pick(); return; }
      draw();
      return;
    }
    if (c.pick) pick();
  };
  Object.defineProperty(window, '__skeinAnn', { value: run });
  addEventListener('message', e => { if (e.source === window.parent && e.data && e.data.skeinAnn) run(e.data.skeinAnn); });
})();
`;
