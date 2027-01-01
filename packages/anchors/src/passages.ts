import type { CodePart, Passage } from '@contextdoc/core';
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
export function linesIn(text: string, stretches: readonly Stretch[], reading: Reading): Passage[] {
  return passagesOf(text, reading, (start, end) => stretches.some((one) => one.start < end && one.end > start));
}

/** The lines that have something out of every stretch, and the blank ones between them. */
export function linesWithout(text: string, stretches: readonly Stretch[], reading: Reading): Passage[] {
  const out = new Uint8Array(text.length);
  for (const { start, end } of stretches) out.fill(1, start, end);
  return passagesOf(text, reading, (start, end) => {
    const kept = out.subarray(start, end);
    if (!kept.includes(1)) return true;
    return kept.some((isOut, index) => isOut === 0 && text.charAt(start + index).trim() !== '');
  });
}

/** The lines that count, those in a row together, with no blank one at either end. */
function passagesOf(text: string, reading: Reading, counts: (start: number, end: number) => boolean): Passage[] {
  const passages: Passage[] = [];
  const parts = displayParts(reading, text.length);
  let partIndex = 0;
  let lines: string[] = [];
  let groupStart = 0;
  let start = 0;
  const close = (next: number): void => {
    const first = lines.findIndex((line) => line.trim() !== '');
    if (first !== -1) {
      const last = lines.findLastIndex((line) => line.trim() !== '');
      const written = lines.slice(first, last + 1).join('\n');
      const from = lines.slice(0, first).reduce((offset, line) => offset + line.length + 1, groupStart);
      const to = from + written.length;
      const clipped: CodePart[] = [];
      for (let part = parts[partIndex]; part !== undefined && part.end <= from; part = parts[partIndex]) partIndex++;
      for (let index = partIndex; index < parts.length; index++) {
        const part = parts[index];
        if (part === undefined || part.start >= to) break;
        clipped.push({ start: Math.max(part.start, from) - from, end: Math.min(part.end, to) - from, kind: part.kind });
      }
      passages.push({ line: next - lines.length + first, text: written, ...(clipped.length === 0 ? {} : { parts: clipped }) });
    }
    lines = [];
  };
  const all = text.split('\n');
  for (const [index, line] of all.entries()) {
    const end = start + line.length;
    if (counts(start, end)) {
      if (lines.length === 0) groupStart = start;
      lines.push(line);
    } else close(index + 1);
    start = end + 1;
  }
  close(all.length + 1);
  return passages;
}

/** The reader can fail to supply colours without failing to supply the code. */
const displayKinds = new Set<string>(['keyword', 'string', 'number', 'comment']);

function displayParts(reading: Reading, length: number): readonly CodePart[] {
  try {
    const parts = reading.parts?.() ?? [];
    let after = 0;
    for (const { start, end, kind } of parts) {
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < after || end <= start || end > length || !displayKinds.has(kind)) return [];
      after = end;
    }
    return parts;
  } catch {
    return [];
  }
}
