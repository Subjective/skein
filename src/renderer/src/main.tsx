import { createRoot } from 'react-dom/client';
import './styles/skein.css';
import './styles/app.css';
// Keep the view overrides after the base styles, independent of how the modules are split.
import './views/chat/chat.css';
import './views/tools/tools.css';
import { spriteHtml } from './ui/icons';
import { App, boot } from './shell/App';
import { owner, startKeyboard } from './shell/keyboard';
import { api } from './api';
import { S } from './state/store';
import { termOf } from './views/terminal/TerminalView';
import { EditorView } from '@codemirror/view';
import { cmOf, modeOf } from './ui/editor/vim';
import { getReg } from './input/register';
import { addTurn } from './views/tools/repo';

document.body.insertAdjacentHTML('afterbegin', spriteHtml());
startKeyboard();
// for UI tests and debugging from devtools
(window as unknown as { __skein: unknown }).__skein = { S, owner, api, text: (tabId: string) => { const t = termOf(tabId); if (!t) return ''; const b = t.term.buffer.active; let o = ''; for (let i = 0; i < b.length; i++) o += (b.getLine(i)?.translateToString(true) ?? '') + '\n'; return o.trimEnd(); },
  /** A terminal's selection (the scrollback reader's cursor or match): its text and the buffer line it starts on. */
  sel: (tabId: string) => { const t = termOf(tabId); return t ? { text: t.term.getSelection(), line: t.term.getSelectionPosition()?.start.y ?? null } : null; },
  /** The Skein MCP's get_layout / set_layout (state/skeinLayout), as main asks them. */
  layout: async (op: 'get' | 'set', spec?: unknown, version?: string, at?: { workspace?: string; switch?: boolean }) => { const L = await import('./state/skeinLayout'); return op === 'get' ? L.current(L.named(at?.workspace)) : L.apply(spec as never, version, at?.workspace, at?.switch); },
  /** The app's one register (input/register). */
  reg: () => getReg(),
  /** Record an agent turn's snapshot (views/tools/repo), as a thread's start and end do. */
  addTurn,
  /** A code editor's state (ui/editor), from a selector inside it: the cursor, the selection and the text. */
  /** A code editor's or field's selection, from any element in it: [from, to, head]. */
  at: (el: Element) => { const v = EditorView.findFromDOM(el.closest('.cm-editor') as HTMLElement); const m = v?.state.selection.main; return m ? [m.from, m.to, m.head] : [0, 0, 0]; },
  /** A code editor's or field's text, from any element in it (the UI tests read a composer's value with it). */
  val: (el: Element) => { const v = EditorView.findFromDOM(el.closest('.cm-editor') as HTMLElement); return v ? v.state.doc.toString() : ''; },
  cm: (sel: string) => { const all = [...document.querySelectorAll<HTMLElement>(sel)], el = all.find(e => e.checkVisibility()) ?? all[0]; const v = el && EditorView.findFromDOM(el); if (!v) return null; const m = v.state.selection.main; return { head: m.head, anchor: m.anchor, line: v.state.doc.lineAt(m.head).number, col: m.head - v.state.doc.lineAt(m.head).from, lines: v.state.doc.lines, text: v.state.doc.toString(), sel: v.state.sliceDoc(m.from, m.to), mode: modeOf(cmOf(v)) }; } };
void boot();
createRoot(document.getElementById('root')!).render(<App />);
