import { expect, it } from 'vitest';
import { changedLines } from '../src/changed-lines.js';

const piece = (text: readonly string[]) => [{ line: 1, text: text.join('\n') }];

it.each([
  ['added', ['a', 'c'], ['a', 'b', 'c'], [], [1]],
  ['removed', ['a', 'b', 'c'], ['a', 'c'], [1], []],
  ['moved', ['a', 'move', 'b', 'c'], ['a', 'b', 'c', 'move'], [1], [3]],
  ['repeated', ['a', '}', '', 'b'], ['a', '}', '}', '', 'b'], [], [2]],
  ['ends', ['a', 'b', 'c'], ['x', 'b', 'y'], [0, 2], [0, 2]],
  ['everything', ['a', 'b'], ['c', 'd'], [0, 1], [0, 1]],
  ['nothing', ['a', 'b'], ['a', 'b'], [], []],
  ['comment', ['// old', 'a'], ['// new', 'a'], [0], [0]],
  ['indentation', ['  a', 'b'], ['\ta', 'b'], [0], [0]],
  ['invisible', ['a{U+200B}'], ['a\u200b'], [0], [0]],
] as const)('compares source lines in order: %s', (_, before, now, oldMarks, newMarks) => {
  const marks = changedLines(piece(before), piece(now));
  expect([...marks.before]).toEqual(oldMarks);
  expect([...marks.now]).toEqual(newMarks);
});

it('matches a line across passage boundaries without comparing file line numbers', () => {
  const marks = changedLines([{ line: 1, text: 'a\nb' }, { line: 8, text: 'c' }], [{ line: 3, text: 'a' }, { line: 9, text: 'b\nc' }]);
  expect(marks).toEqual({ before: new Set(), now: new Set() });
});

it('marks all 5,000 wholly different lines on either side in less than a second', () => {
  const before = piece(Array.from({ length: 5_000 }, (_, i) => `before ${String(i)}`));
  const now = piece(Array.from({ length: 5_000 }, (_, i) => `now ${String(i)}`));
  const start = performance.now();
  const marks = changedLines(before, now);
  const elapsed = performance.now() - start;
  expect([marks.before.size, marks.now.size]).toEqual([5_000, 5_000]);
  expect(elapsed, `Comparison: ${elapsed.toFixed(2)} ms`).toBeLessThan(1_000);
});
