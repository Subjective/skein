// A triple click selects the line's text, from the first press: CodeMirror's own runs on to the next line's start
// (its line break), which showed a piece of the next line until mouseup trimmed it. Dragged on, every line it goes
// over, without the last line break, either way.
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

export const lineClicks = EditorView.mouseSelectionStyle.of((view, down) => {
  if (down.button !== 0 || down.detail < 3) return null;
  let start = view.posAtCoords({ x: down.clientX, y: down.clientY }, false);
  const startSel = view.state.selection;
  return {
    update(u) { if (u.docChanged) start = u.changes.mapPos(start); },
    get(e, extend) {
      const doc = view.state.doc, cur = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
      const a = doc.lineAt(start), b = doc.lineAt(cur), from = Math.min(a.from, b.from), to = Math.max(a.to, b.to);
      if (extend) return startSel.replaceRange(startSel.main.extend(b.from, b.to));
      return EditorSelection.create([cur < start ? EditorSelection.range(to, from) : EditorSelection.range(from, to)]);
    },
  };
});
