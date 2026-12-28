import type { Passage } from '@contextdoc/core';
import type { Reading, Span, Stretch } from './reader.js';

// The text that a person looks at. It goes by whole lines: half of one would hide what is written beside it.

/** Where some spans of tokens are in the text. */
export function stretchesOf({ tokens }: Reading, spans: readonly Span[]): Stretch[] {
  return spans.flatMap(([from, to]) => {
    const [first, last] = [tokens[from], tokens[to - 1]];
    return first === undefined || last === undefined ? [] : [{ start: first.start, end: last.end }];
  });
}

/** The lines that have something of a stretch. */
export function linesIn(text: string, stretches: readonly Stretch[]): Passage[] {
  return passagesOf(text, (start, end) => stretches.some((one) => one.start < end && one.end > start));
}

/** The lines that have something out of every stretch, and the blank ones between them. */
export function linesWithout(text: string, stretches: readonly Stretch[]): Passage[] {
  const out = new Uint8Array(text.length);
  for (const { start, end } of stretches) out.fill(1, start, end);
  return passagesOf(text, (start, end) => {
    const kept = out.subarray(start, end);
    if (!kept.includes(1)) return true;
    return kept.some((isOut, index) => isOut === 0 && text.charAt(start + index).trim() !== '');
  });
}

/** The lines that count, those in a row together, with no blank one at either end. */
function passagesOf(text: string, counts: (start: number, end: number) => boolean): Passage[] {
  const passages: Passage[] = [];
  let lines: string[] = [];
  let start = 0;
  const close = (next: number): void => {
    const first = lines.findIndex((line) => line.trim() !== '');
    if (first !== -1) {
      const last = lines.findLastIndex((line) => line.trim() !== '');
      passages.push({ line: next - lines.length + first, text: lines.slice(first, last + 1).join('\n') });
    }
    lines = [];
  };
  const all = text.split('\n');
  for (const [index, line] of all.entries()) {
    const end = start + line.length;
    if (counts(start, end)) lines.push(line);
    else close(index + 1);
    start = end + 1;
  }
  close(all.length + 1);
  return passages;
}
