import { type Passage } from '@contextdoc/core';
import { sourceLines } from './lines.js';

interface SourceLine {
  index: number;
  text: string;
}

/** Unmatched source lines, by their order across all passages, not by their file numbers. */
export function changedLines(before: readonly Passage[], now: readonly Passage[]): { before: ReadonlySet<number>; now: ReadonlySet<number> } {
  const raw = (passages: readonly Passage[]): SourceLine[] => sourceLines(passages).map(({ text }, index) => ({ index, text }));
  const [left, right] = [raw(before), raw(now)];
  const [oldMarks, newMarks] = [new Set(left.map(({ index }) => index)), new Set(right.map(({ index }) => index))];
  const [oldTexts, newTexts] = [new Set(left.map(({ text }) => text)), new Set(right.map(({ text }) => text))];
  // Lines absent from the other side cannot match. In particular, wholly different pieces need no quadratic search.
  match(left.filter(({ text }) => newTexts.has(text)), right.filter(({ text }) => oldTexts.has(text)), (old, next) => {
    oldMarks.delete(old.index);
    newMarks.delete(next.index);
  });
  return { before: oldMarks, now: newMarks };
}

/** Hirschberg's longest common subsequence: match equal lines in order without a quadratic table. */
function match(left: readonly SourceLine[], right: readonly SourceLine[], keep: (old: SourceLine, next: SourceLine) => void): void {
  let first = 0;
  for (;;) {
    const [old, next] = [left[first], right[first]];
    if (old === undefined || next === undefined || old.text !== next.text) break;
    keep(old, next);
    first += 1;
  }
  let [endLeft, endRight] = [left.length, right.length];
  while (first < endLeft && first < endRight) {
    const [old, next] = [left[endLeft - 1], right[endRight - 1]];
    if (old === undefined || next === undefined || old.text !== next.text) break;
    keep(old, next);
    endLeft -= 1;
    endRight -= 1;
  }
  if (first === endLeft || first === endRight) return;
  if (endLeft - first === 1) {
    const old = left[first];
    if (old === undefined) return;
    const next = right.slice(first, endRight).find(({ text }) => text === old.text);
    if (next !== undefined) keep(old, next);
    return;
  }
  const middle = Math.floor((first + endLeft) / 2);
  const [head, tail, other] = [left.slice(first, middle), left.slice(middle, endLeft), right.slice(first, endRight)];
  const split = splitAt(head, tail, other);
  match(head, other.slice(0, split), keep);
  match(tail, other.slice(split), keep);
}

function splitAt(head: readonly SourceLine[], tail: readonly SourceLine[], other: readonly SourceLine[]): number {
  const prefix = lengths(head, other);
  const suffix = lengths(tail.toReversed(), other.toReversed());
  let [split, best] = [0, -1];
  for (let i = 0; i <= other.length; i += 1) {
    const length = (prefix[i] ?? 0) + (suffix[other.length - i] ?? 0);
    if (length > best) [split, best] = [i, length];
  }
  return split;
}

/** The length that matches each prefix of right, keeping only the latest row. */
function lengths(left: readonly SourceLine[], right: readonly SourceLine[]): Uint32Array {
  const row = new Uint32Array(right.length + 1);
  for (const { text } of left) {
    let diagonal = 0;
    for (let i = 1; i < row.length; i += 1) {
      const above = row[i] ?? 0;
      row[i] = text === right[i - 1]?.text ? diagonal + 1 : Math.max(above, row[i - 1] ?? 0);
      diagonal = above;
    }
  }
  return row;
}
