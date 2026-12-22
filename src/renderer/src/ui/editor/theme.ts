// The code editor's look, from Skein's tokens only (skein.css :root), so light and dark follow the theme with no
// second palette: syntax colours are the --sx-* tokens the diff reader uses, the selection is --sel everywhere, the
// NORMAL cursor is the reader's block (fg on bg), search hits are --hit.
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tagHighlighter, tags as t, type Tag } from '@lezer/highlight';

export const skeinTheme = EditorView.theme({
  '&': { height: '100%', color: 'var(--fg)', backgroundColor: 'transparent', font: 'var(--mono-w) 12px/1.650 var(--mono)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'inherit', overflow: 'auto' },
  '.cm-content': { padding: '0 0 10px', caretColor: 'var(--fg)', tabSize: '4' },
  '.cm-line': { padding: '0 14px 0 4px' },
  // INSERT's thin caret, and Vim's block cursor in NORMAL and VISUAL: the reader's (.vc)
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--fg)' },
  '.cm-fat-cursor': { background: 'var(--fg) !important', color: 'var(--bg) !important', borderRadius: '1px', outline: 'none !important' },
  '&:not(.cm-focused) .cm-fat-cursor': { background: 'none !important', outline: '1px solid var(--fg-4) !important', color: 'inherit !important' },
  // over a selection (v, V) the block gives way to the mouse's look: its character in the selection colour, the thin
  // caret at the selection's moving end (after the character going forward, before it going back)
  '&.has-sel.cm-focused .cm-fat-cursor': { background: 'none !important', color: 'transparent !important', borderRadius: '0', boxShadow: 'inset -1.2px 0 0 var(--fg)' },
  '&.has-sel.sel-back.cm-focused .cm-fat-cursor': { boxShadow: 'inset 1.2px 0 0 var(--fg)' },
  // one selection colour in v, V and with the mouse
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { background: 'var(--sel) !important' },
  '.cm-content ::selection': { background: 'transparent !important' },
  // the cursor's line, as in a reader; not while there is a selection (it would read as a second one)
  '.cm-activeLine': { backgroundColor: 'var(--hover)' },
  '&.has-sel .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--fg-4)', border: 'none', userSelect: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '48px', padding: '0 10px 0 0', boxSizing: 'border-box' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--hover)', color: 'var(--fg-2)' },
  '&.has-sel .cm-activeLineGutter': { backgroundColor: 'transparent' },
  // V-LINE: whole lines, the text area only
  '.cm-line.vsel, &.has-sel .cm-line.vsel': { backgroundColor: 'var(--sel)' },
  '&.vline .cm-selectionLayer': { display: 'none' },
  // lines changed since the last commit: a bar at the gutter's edge (green added, amber changed, a red notch where lines went)
  '.cm-lineNumbers .cm-gutterElement.g-add': { boxShadow: 'inset 3px 0 0 var(--green)', color: 'var(--fg-2)' },
  '.cm-lineNumbers .cm-gutterElement.g-chg': { boxShadow: 'inset 3px 0 0 var(--amber)', color: 'var(--fg-2)' },
  '.cm-lineNumbers .cm-gutterElement.g-del': { boxShadow: 'inset 3px -2px 0 -1px var(--red)' },
  // the diff view (the file's ⋯ menu): added lines marked, the last commit's removed lines drawn above where they were
  '&.diffv .cm-line.add': { boxShadow: 'inset 3px 0 0 var(--green)', backgroundColor: 'var(--add-bg)' },
  '.cm-gone .del': { padding: '0 14px 0 4px', boxShadow: 'inset 3px 0 0 var(--red)', backgroundColor: 'var(--del-bg)', color: 'var(--fg-3)', whiteSpace: 'pre', userSelect: 'none' },
  '.cm-lineWrapping .cm-gone .del': { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  // no line numbers: the text keeps a margin from the edge
  '&.nonum .cm-line, &.nonum .cm-gone .del': { paddingLeft: '14px' },
  // the live Preview (editor/markdown.ts): the preview's type (.doc / .prose) on the file's own text
  '&.md-live': { font: '14px/1.650 var(--sans)' },
  '&.md-live .cm-content': { minWidth: '0', maxWidth: '760px', padding: '14px 0 32px' },
  '&.md-live .cm-line': { padding: '0 22px' },
  '&.md-live .cm-activeLine:not(.md-fence)': { backgroundColor: 'transparent' },
  '.md-h': { fontWeight: '600' },
  // spacing as the reader had it: a heading's gap above it, a blank line a paragraph's gap (.6em), not a line's
  // the heading scale of a chat reply (--prose-h*)
  '.md-h1': { fontSize: 'var(--prose-h1)', letterSpacing: '-.01em', lineHeight: '1.5', paddingTop: '.15em !important' },
  '.md-h2': { fontSize: 'var(--prose-h2)', paddingTop: '.55em !important' },
  '.md-h3': { fontSize: 'var(--prose-h3)', paddingTop: '.4em !important' },
  '.md-h4, .md-h5, .md-h6': { fontSize: '14px', paddingTop: '.3em !important' },
  '.md-blank': { lineHeight: '9px', fontSize: '9px' },
  '.md-strong': { fontWeight: 'var(--strong)' },
  '.md-em': { fontStyle: 'italic' },
  '.md-s, .md-s *': { textDecoration: 'line-through', color: 'var(--fg-3)' },
  // inline code and links as in a chat reply (.prose code, .prose a): the text's colour on a chip, the link colour
  '.md-code, .md-code *': { color: 'var(--fg)' },
  '.md-code': { font: 'var(--mono-w) 12.5px var(--mono)', background: 'var(--code)', borderRadius: '5px', padding: '1.5px 5px' },
  '.md-link, .md-link *': { color: 'var(--link)' },
  '.md-dim': { color: 'var(--fg-4)' },
  // a list's marker where a chat reply's sits, its text 1.5em in from the text's edge (.prose ul: padding-left 1.5em)
  '&.md-live .cm-line.md-li': { paddingLeft: 'calc(22px + .6em)' },
  '.md-bullet': { display: 'inline-block', width: '.9em', color: 'var(--fg-3)' },
  '.md-check': { display: 'inline-block', width: '13px', height: '13px', margin: '0 2px -2px 0', border: '1.5px solid var(--fg-4)', borderRadius: '4px', boxSizing: 'border-box', cursor: 'pointer', verticalAlign: 'baseline' },
  '.md-check.on': { background: 'var(--blue)', borderColor: 'var(--blue)', boxShadow: 'inset 0 0 0 2px var(--bg)' },
  '.md-quote': { marginLeft: '22px', borderLeft: '2px solid var(--line-2)', paddingLeft: '10px !important', color: 'var(--fg-2)' },
  // a composer's quote line (inlinePreview): the bar at the text's edge, as in a sent message
  '&.md-inline .md-quote': { marginLeft: '2px' },
  // a composer's heading: the reply's scale, no gap above (it is a prompt's line, not a document's section)
  '&.md-inline .cm-line.md-h': { paddingTop: '0 !important' },
  '&.md-inline .md-h1': { lineHeight: '1.4' },
  // a composer's list item (inlinePreview): the marker in a box --hang wide (set per line), wrapped lines under the text
  '&.md-inline .cm-line.md-cli': { paddingLeft: 'calc(2px + var(--hang))', textIndent: 'calc(-1 * var(--hang))' },
  '.md-lh': { display: 'inline-block', width: 'var(--hang)', boxSizing: 'border-box', textIndent: '0', whiteSpace: 'nowrap', userSelect: 'none' },
  // a composer's bullet by its level: a dot, a ring, a square (then again), drawn so each is the same size in any font
  '.md-lh .md-bullet': { width: '.34em', height: '.34em', margin: '0 0 .14em .45em', verticalAlign: 'middle', boxSizing: 'border-box', borderRadius: '50%', backgroundColor: 'var(--fg-3)' },
  '.md-lh .md-b1': { backgroundColor: 'transparent', border: '1.2px solid var(--fg-3)' },
  '.md-lh .md-b2': { borderRadius: '1px' },
  '.md-num': { color: 'var(--fg-3)', fontVariantNumeric: 'tabular-nums' },
  '.md-lh .md-check': { margin: '0 0 -1px .1em' },
  '.md-rule': { display: 'inline-block', width: '100%', borderTop: '1px solid var(--line)', verticalAlign: 'middle' },
  // code: a chat reply's code block (.cblk), its box on the text's left edge and the code inset in it
  '.md-fence': { font: 'var(--mono-w) 12px/1.6 var(--mono)', backgroundColor: 'var(--bg-2) !important', margin: '0 22px', padding: '0 12px !important' },
  '.md-fence.md-first': { borderTopLeftRadius: '10px', borderTopRightRadius: '10px', paddingTop: '10px !important' },
  '.md-fence.md-last': { borderBottomLeftRadius: '10px', borderBottomRightRadius: '10px', paddingBottom: '10px !important' },
  // the opening fence as the block's header: the language and Copy code; with no language, the button over the code
  '.md-fence.md-fhead': { paddingTop: '0 !important', paddingRight: '4px !important', height: '32px', font: '12px/32px var(--sans)', color: 'var(--fg-3)', userSelect: 'none' },
  '.md-cb-head': { display: 'inline-flex', alignItems: 'center', width: '100%', height: '32px', verticalAlign: 'top' },
  '.md-cb-head .ib': { marginLeft: 'auto' },
  '.md-fence.md-fhead.bare': { height: '10px', lineHeight: '10px', position: 'relative' },
  '.md-fhead.bare .md-cb-head': { position: 'absolute', top: '2px', right: '4px', height: 'auto' },
  '.md-fhead.bare .ib': { opacity: '0', transition: 'opacity var(--ease)' },
  '.md-fhead.bare:hover .ib, .md-fhead.bare:has(+ .md-fence:hover) .ib, .md-fhead .ib:focus-visible': { opacity: '1' },
  // the closing fence: only the block's bottom edge
  '.md-fence.md-fend': { height: '10px', lineHeight: '0', paddingBottom: '0 !important' },
  // a table (mdtable.ts): each row a line of cells, the hairline grid and rounded box of a chat reply's table (Cursor);
  // the cells are the file's text, each column as wide as its widest cell, shrinking to its floor when the pane is
  // narrower (a <style> the editor measures). Past that the editor scrolls sideways; its other lines keep the pane's width
  '&.md-live .cm-line.md-tr': { display: 'flex', width: 'fit-content', maxWidth: 'calc(100% - 44px)', margin: '0 22px', padding: '0', font: '13.5px/1.5 var(--sans)' },
  // the space around the table is the rows' padding, not a margin: CodeMirror measures a line's box, and a margin
  // it does not see puts every click below the table that far off
  '&.md-live .cm-line.md-tr.md-thead': { paddingTop: '2px' },
  '&.md-live .cm-line.md-tr.md-tlast': { paddingBottom: '6px' },
  '.md-td': { flex: '0 1 auto', boxSizing: 'border-box', minWidth: '48px', maxWidth: '28em', padding: '8px 12px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', borderRight: '1px solid var(--line)', borderBottom: '1px solid var(--line)', textAlign: 'left' },
  // while the widths are measured: every cell on one line
  '&.md-probe .md-td': { flex: 'none', width: 'auto !important', minWidth: '0 !important', maxWidth: 'none', whiteSpace: 'pre' },
  '.md-td.md-c0': { borderLeft: '1px solid var(--line)' },
  '.md-thead .md-td': { borderTop: '1px solid var(--line)', fontWeight: '600' },
  '.md-thead .md-td, .md-thead .md-td *': { color: 'var(--fg)' },
  '.md-thead .md-td.md-c0': { borderTopLeftRadius: '8px' },
  '.md-thead .md-td.md-cl': { borderTopRightRadius: '8px' },
  '.md-tlast .md-td.md-c0': { borderBottomLeftRadius: '8px' },
  '.md-tlast .md-td.md-cl': { borderBottomRightRadius: '8px' },
  // the |---| row: no height, as a chat reply has none
  '&.md-live .cm-line.md-tdelim': { height: '0', lineHeight: '0', fontSize: '0', padding: '0', overflow: 'hidden' },
  // a Mermaid diagram (markdown.ts Diagram): drawn in a code block's box, as a chat reply draws it; under its source
  // while the cursor is in it
  '.md-mmdw': { padding: '2px 22px 6px' },
  '.md-mmdw.edit': { padding: '6px 22px' },
  '.md-mmd': { backgroundColor: 'var(--bg-2)', borderRadius: '10px', cursor: 'text' },
  '.md-mmd .md-cb-head': { display: 'flex', padding: '0 4px 0 12px', font: '12px/32px var(--sans)', color: 'var(--fg-3)', userSelect: 'none' },
  '.md-mmd .md-cb-head .ib + .ib': { marginLeft: '2px' },
  '.md-mmd-view': { display: 'block', padding: '4px 16px 16px', overflowX: 'auto', cursor: 'zoom-in' },
  '.md-mmdw.edit .md-mmd-view': { paddingTop: '16px' },
  '.md-mmd-view.wait': { minHeight: '96px', cursor: 'text' },
  '.md-mmd-view.err': { display: 'block', padding: '10px 12px', font: '12px/1.5 var(--sans)', color: 'var(--fg-3)', whiteSpace: 'pre-wrap', cursor: 'text' },
  '.md-mmd-view svg': { display: 'block', margin: '0 auto', height: 'auto' },
  // V-LINE in the preview: the text column only, the same left edge as the text, quotes and code
  '&.md-live .cm-line.vsel, &.md-live.has-sel .cm-line.vsel': { backgroundColor: 'transparent', backgroundImage: 'linear-gradient(var(--sel), var(--sel))', backgroundClip: 'content-box' },
  '.md-sel': { backgroundColor: 'var(--sel)' },
  '&.vline .md-sel': { backgroundColor: 'transparent' },   // V-LINE paints the whole rows (vsel)
  '&.md-live .cm-line.vsel.md-fence': { backgroundImage: 'linear-gradient(var(--sel), var(--sel)), linear-gradient(var(--code), var(--code))', backgroundClip: 'content-box, border-box' },
  '.hit': { background: 'var(--hit)', borderRadius: '2px' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--active)', outline: 'none' },
  // Vim's own prompt, if a key reaches it (a count before :): Skein's popup surface, not a browser-default bar
  '.cm-panels': { backgroundColor: 'var(--pop)', color: 'var(--fg)', borderTop: '1px solid var(--line)' },
  '.cm-panels input': { background: 'none', border: 0, outline: 0, color: 'var(--fg)', font: 'inherit' },
});

/** Code's token kinds: the Lezer tags each --sx-* colour draws, for every grammar. The editor, the composer's
 *  fences and chat code blocks (as sx-* classes) all read this one table. */
const CODE: [kind: string, tags: Tag[]][] = [
  ['k', [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword, t.operatorKeyword, t.modifier, t.self, t.null, t.bool]],
  ['s', [t.string, t.special(t.string), t.regexp, t.inserted]],
  ['n', [t.number, t.integer, t.float, t.atom]],
  ['c', [t.comment, t.lineComment, t.blockComment, t.docComment]],
  ['t', [t.typeName, t.className, t.namespace, t.tagName, t.standard(t.typeName)]],
  ['f', [t.function(t.variableName), t.function(t.propertyName), t.macroName, t.attributeName]],
  ['d', [t.deleted]],
];
const sx = (k: string) => ({ color: `var(--sx-${k})`, ...(k === 'c' && { fontStyle: 'italic' }) });
const code = CODE.map(([k, tag]) => ({ tag, ...sx(k) }));

/** Code only, none of Markdown's own marks: the composer's fences, where its prose stays as the field draws it. */
export const codeHighlight = syntaxHighlighting(HighlightStyle.define(code));
/** The same colours as sx-* classes, for code drawn outside an editor (chat code blocks). */
export const codeClasses = tagHighlighter(CODE.map(([k, tag]) => ({ tag, class: `sx-${k}` })));

const style = HighlightStyle.define([
  ...code,
  { tag: [t.character, t.url], ...sx('s') },
  { tag: t.escape, ...sx('n') },
  { tag: t.heading, ...sx('t'), fontWeight: '600' },
  { tag: t.labelName, ...sx('f') },
  { tag: [t.meta, t.processingInstruction, t.punctuation, t.separator, t.angleBracket], color: 'var(--fg-3)' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: 'var(--blue)' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.invalid, color: 'var(--red)' },
  { tag: t.monospace, ...sx('s') },
]);
export const skeinHighlight = syntaxHighlighting(style);
