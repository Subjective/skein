import { EditorState } from '@codemirror/state';
import { expect, it } from 'vitest';
import { chipRanges, fieldText } from './fieldText';

it('shares chip offsets across cursor moves, refreshing for text and pattern changes', () => {
  const state = EditorState.create({ doc: 'a #one\nb #two' }), re = /#\w+/g;
  const offsets = chipRanges(state.doc, re);
  expect(offsets).toEqual([[2, 6], [9, 13]]);
  const moved = state.update({ selection: { anchor: 2 } }).state;
  expect(chipRanges(moved.doc, re)).toBe(offsets);
  const edited = moved.update({ changes: { from: 0, insert: 'x' } }).state;
  expect(fieldText(edited.doc)).toBe('xa #one\nb #two');
  expect(chipRanges(edited.doc, re)).toEqual([[3, 7], [10, 14]]);
  expect(chipRanges(edited.doc, /#two/g)).toEqual([[10, 14]]);
  expect(chipRanges(state.doc, re)).toBe(offsets);
});
