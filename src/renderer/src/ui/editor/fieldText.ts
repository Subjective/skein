import type { Text } from '@codemirror/state';

// CodeMirror's Text is immutable. Its transaction filters, chip decorations, Markdown preview and owner all need
// the same draft. Flatten the document and locate its chips once per revision, including across cursor moves.
type Ranges = readonly (readonly [number, number])[];
interface FieldText { text: string; chips?: { pattern: string; ranges: Ranges } }
const cache = new WeakMap<Text, FieldText>();
function read(doc: Text): FieldText {
  let v = cache.get(doc);
  if (!v) { v = { text: doc.toString() }; cache.set(doc, v); }
  return v;
}
export function fieldText(doc: Text): string { return read(doc).text; }
export function chipRanges(doc: Text, re: RegExp): Ranges {
  const value = read(doc);
  if (value.chips?.pattern === re.source) return value.chips.ranges;
  const ranges: [number, number][] = [], g = new RegExp(re.source, 'g');
  for (let m; (m = g.exec(value.text));) { ranges.push([m.index, m.index + m[0].length]); if (!m[0].length) g.lastIndex++; }
  value.chips = { pattern: re.source, ranges };
  return ranges;
}
