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

it('keeps an optimal sequence of equal lines in order, as a simple table does', () => {
  let seed = 0x0225;
  const draw = (limit: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16) % limit;
  };
  const list = (): string[] => Array.from({ length: 1 + draw(12) }, () => ['a', 'b', '}', ''][draw(4)] ?? '');
  const lengthInTable = (left: readonly string[], right: readonly string[]): number => {
    const table = left.map(() => Array<number>(right.length).fill(0));
    for (const [i, line] of left.entries()) {
      for (const [j, other] of right.entries()) {
        const row = table[i];
        if (row === undefined) continue;
        row[j] = line === other
          ? 1 + (table[i - 1]?.[j - 1] ?? 0)
          : Math.max(table[i - 1]?.[j] ?? 0, row[j - 1] ?? 0);
      }
    }
    return table.at(-1)?.at(-1) ?? 0;
  };
  for (let i = 0; i < 1_000; i += 1) {
    const [before, now] = [list(), list()];
    const marks = changedLines(piece(before), piece(now));
    const [old, next] = [before.filter((_, n) => !marks.before.has(n)), now.filter((_, n) => !marks.now.has(n))];
    const example = JSON.stringify({ before, now });
    expect(old, example).toEqual(next);
    expect(old, example).toHaveLength(lengthInTable(before, now));
  }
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
