import { commandLayout, commandWithStore, partsAroundCommands, visible, visibleCode, type CodePart, type Passage } from '@contextdoc/core';

// In a terminal, a line that is longer than it goes on at the left edge, where a text could look like another line of the
// tool. So the tool cuts the lines itself, and what follows goes further in than any line of its own starts. For a file
// or a pipe nothing is cut.

/** A line of the tool starts at 0 or 2 spaces. */
const goesOn = ' '.repeat(6);
/** For a terminal that does not say how wide it is. */
const usualColumns = 80;
/** With less room than this for a text, the terminal cuts it, and nothing can be done. */
const leastRoom = 8;

const howToFillIn = String.raw`In what you write between the quotes of a command, write each ' in it as '\''`;

/** What is printed: a line of the tool, or a command for a shell, to be copied. */
export type Line = string | { command: string; indent?: string };

/**
 * A line of the tool, with any text in it, as the lines that it takes in a terminal of that width. None for a file or a pipe. A command is
 * never cut: with a line break inside, a shell would run it by halves.
 */
export function linesFor(line: Line, columns: number | undefined, saysHowToFillIn = true, store?: string): string[] {
  if (typeof line !== 'string') return [`${line.indent ?? '    '}${visible(commandWithStore(line.command, store))}`];
  const parts = commandLayout(line, store, columns === undefined ? 'pipe' : 'terminal').map((part) => part.map(visible));
  const cut = (pieces: readonly string[], indent: string): string[] => {
    if (columns === undefined) return [indent + pieces.join('')];
    const firstRoom = roomIn(columns, indent.length);
    const nextRoom = roomIn(columns, goesOn.length);
    const [first = '', ...others] = store !== undefined && pieces.length > 1
      ? partsOfAdvice(pieces, firstRoom, nextRoom)
      : partsOf(pieces.join(''), firstRoom, nextRoom);
    return [indent + first, ...others.map((one) => goesOn + one)];
  };
  // The parts at an odd index are the commands that the tool built, each in a line of its own.
  const [whole = []] = parts;
  if (parts.length === 1) return cut(whole, '');
  const printed = parts.flatMap((part, index) => {
    if (index % 2 === 1) return [`    ${part.join('')}`];
    if (index === 0) return part.join('').trim() === '' ? [] : cut(part, '');
    const [start = '', ...tail] = part;
    const prose = [start.replace(/^\.?\s*/, ''), ...tail];
    const rest = prose.join('');
    // The correction is a second choice, not a continuation of the reaffirm command.
    const newStep = rest === 'If the text needs to change: ' || rest.startsWith('Only if the application no longer does this,');
    const indent = newStep ? /^ */.exec(whole.join(''))?.[0] ?? '' : goesOn;
    return rest === '' ? [] : cut(prose, indent);
  });
  return saysHowToFillIn && hasToFillIn(line) ? [...printed, ...cut([howToFillIn], '  ')] : printed;
}

/** Whether a line has a command in which something is to be written between quotes, so that it is said how. */
export function hasToFillIn(line: Line): boolean {
  return typeof line === 'string' && partsAroundCommands(line, undefined, 'terminal')
    .some((part, index) => index % 2 === 1 && part.includes("'<"));
}

/** The source lines in passage order, before making characters visible or wrapping. */
export function sourceLines(passages: readonly Passage[]): { number: string; text: string }[] {
  return passages.flatMap(({ line, text }) => text.split('\n').map((part, index) => ({ number: String(line + index), text: part })));
}

/** The lines of a piece of code, each behind a margin with its number. The part of one that goes on has the margin and no number. */
export function linesOfCodeFor(passages: readonly Passage[], columns: number | undefined, marked?: ReadonlySet<number>, showSpaces?: ReadonlySet<number>): string[] {
  return codeRowsFor(passages, columns, marked, showSpaces).map(({ text }) => text);
}

export interface CodeRow {
  text: string;
  changed: boolean;
  parts?: readonly CodePart[];
}

/** The same wrapped rows, keeping the mark separately for the final painting step. */
export function codeRowsFor(passages: readonly Passage[], columns: number | undefined, marked?: ReadonlySet<number>, showSpaces?: ReadonlySet<number>, keepParts = false): CodeRow[] {
  const numbered = sourceLines(passages);
  const partsByLine = keepParts ? passages.flatMap(lineParts) : undefined;
  const width = numberWidth(numbered);
  const room = columns === undefined ? Infinity : roomIn(columns, width + 5);
  return numbered.flatMap(({ number, text }, index) => {
    const changed = marked?.has(index) === true;
    const show = changed && showSpaces?.has(index) === true;
    const written = changed ? visibleEscapeText(text) : text;
    const code = visibleCode(show ? spacesAsCodes(written) : written);
    const visibleParts = projectParts(text, partsByLine?.[index] ?? [], changed, show, code);
    let start = 0;
    let next = 0;
    return partsOf(code, room, room).map((part, index) => {
      const margin = `${changed ? '*' : ' '} ${(index === 0 ? number : '').padStart(width)} | `;
      const end = start + part.length;
      const runs: CodePart[] = [];
      for (let range = visibleParts[next]; range !== undefined && range.start < end; range = visibleParts[next]) {
        runs.push({ start: margin.length + Math.max(range.start - start, 0), end: margin.length + Math.min(range.end, end) - start, kind: range.kind });
        if (range.end > end) break;
        next++;
      }
      start = end;
      return { changed, text: margin + part, ...(runs.length === 0 ? {} : { parts: runs }) };
    });
  });
}

/** Clip passage offsets to their lines, without losing a range that spans several lines. */
function lineParts({ text, parts = [] }: Passage): CodePart[][] {
  let start = 0;
  let next = 0;
  return text.split('\n').map((line) => {
    const end = start + line.length;
    const ranges: CodePart[] = [];
    for (let part = parts[next]; part !== undefined && part.start < end; part = parts[next]) {
      if (part.end > start && end > start) ranges.push({
        start: Math.max(part.start - start, 0), end: Math.min(part.end, end) - start, kind: part.kind,
      });
      if (part.end > end) break;
      next++;
    }
    start = end + 1;
    return ranges;
  });
}

/** Project ranges through the same visibility rules as the row. The original rendered text always wins. */
function projectParts(text: string, parts: readonly CodePart[], changed: boolean, spaces: boolean, code: string): CodePart[] {
  if (parts.length === 0) return [];
  const trailing = spaces ? text.search(/ *$/) : text.length;
  const shown = (from: number, to: number): string => {
    const raw = text.slice(from, to);
    const escaped = changed ? visibleEscapeText(raw, text.slice(to, to + 9)) : raw;
    return visibleCode(spaces ? spacesAsCodes(escaped, to >= trailing) : escaped);
  };
  let at = 0;
  let rendered = '';
  const ranges = parts.map(({ start, end, kind }) => {
    rendered += shown(at, start);
    const from = rendered.length;
    rendered += shown(start, end);
    at = end;
    return { start: from, end: rendered.length, kind };
  });
  return rendered + shown(at, text.length) === code ? ranges.filter(({ start, end }) => start < end) : [];
}

const numberWidth = (lines: readonly { number: string }[]): number => lines.reduce((most, { number }) => Math.max(most, number.length), 4);

// Keep a typed escape distinct from an invisible character printed as that escape.
const visibleEscapeText = (text: string, following = ''): string =>
  (text + following).replace(/\{(?=U\+[0-9A-F]{4,6}\})/g, (brace: string, index: number) => index < text.length ? '{U+007B}' : brace)
    .slice(0, following === '' ? undefined : -following.length);

function spacesAsCodes(text: string, trailing = true): string {
  const visible = text.replace(/[\t\p{Zs}]/gu, (space) => space === ' ' ? space : `{U+${space.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}}`);
  return trailing ? visible.replace(/ +$/, (spaces) => '{U+0020}'.repeat(spaces.length)) : visible;
}

/** Unmatched lines that would look like a different, unmatched line in the other version without showing their whitespace. */
export function hiddenSpaces(before: readonly Passage[], now: readonly Passage[], marks: { before: ReadonlySet<number>; now: ReadonlySet<number> }): { before: ReadonlySet<number>; now: ReadonlySet<number> } {
  const [old, next] = [appearances(before, marks.before), appearances(now, marks.now)];
  const which = (side: typeof old, other: typeof old): ReadonlySet<number> => {
    const byLook = new Map<string, Set<string>>();
    for (const { text, look } of other) {
      const texts = byLook.get(look) ?? new Set<string>();
      texts.add(text);
      byLook.set(look, texts);
    }
    return new Set(side.filter(({ text, look }) => {
      const candidates = byLook.get(look);
      return candidates !== undefined && candidates.size > Number(candidates.has(text)) && spacesAsCodes(text) !== text;
    }).map(({ index }) => index));
  };
  return { before: which(old, next), now: which(next, old) };
}

function appearances(passages: readonly Passage[], marked: ReadonlySet<number>): { index: number; text: string; look: string }[] {
  const lines = sourceLines(passages);
  const margin = numberWidth(lines) + 5;
  return lines.flatMap(({ text }, index) => {
    if (!marked.has(index)) return [];
    let column = margin;
    let look = '';
    for (const character of visibleCode(visibleEscapeText(text))) {
      const part = character === '\t' ? ' '.repeat(8 - column % 8) : /\p{Zs}/u.test(character) ? ' ' : character;
      column += mostColumnsOf(part);
      look += part;
    }
    return [{ index, text, look: look.trimEnd() }];
  });
}

/** The last column is left free: some terminals go to the next line when it is written, and others do not. */
function roomIn(columns: number, taken: number): number {
  return Math.max(leastRoom, (columns > 0 ? columns : usualColumns) - 1 - taken);
}

/** What is read as one character, such as a letter with its accent or a flag, can be several in the text. The language does not matter. */
const readAsOne = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** A text in parts that fit, one after another. Nothing is left out: the spaces where it is cut stay at the end of a part. */
function partsOf(text: string, first: number, others: number): string[] {
  return cutAtWidths(charactersOf(text, Math.min(first, others)), first, others);
}

function charactersOf(text: string, room: number): string[] {
  // One that is longer than a whole line is cut too: if not, the terminal would do it.
  return Array.from(readAsOne.segment(text), ({ segment }) => segment).flatMap((one) => (mostColumnsOf(one) > room ? Array.from(one) : one));
}

/** Keep a scoped command and its punctuation in one wrapping unit, amid ordinary prose. */
function partsOfAdvice(pieces: readonly string[], first: number, others: number): string[] {
  const room = Math.min(first, others);
  const characters = charactersOf(pieces[0] ?? '', room);
  const commands = new Set<number>();
  for (let index = 1; index < pieces.length; index += 2) {
    const tail = pieces[index + 1] ?? '';
    const attached = /^[,.:;!?]* */.exec(tail)?.[0] ?? '';
    commands.add(characters.length);
    characters.push((pieces[index] ?? '') + attached);
    for (const character of charactersOf(tail.slice(attached.length), room)) characters.push(character);
  }
  return cutAtWidths(characters, first, others, commands);
}

function cutAtWidths(characters: readonly string[], first: number, others: number, commands?: ReadonlySet<number>): string[] {
  const parts: string[] = [];
  let from = 0;
  do {
    const to = endOfPart(characters, from, parts.length === 0 ? first : others, commands);
    parts.push(characters.slice(from, to).join(''));
    from = to;
  } while (from < characters.length);
  return parts;
}

/** Where the part that fits ends: after a word when that does not leave it nearly empty, and if not, wherever it is full. */
function endOfPart(characters: readonly string[], from: number, room: number, commands?: ReadonlySet<number>): number {
  let [end, width, afterWord, widthAfterWord] = [from, 0, from, 0];
  let hasText = false;
  // Only as far as it fits: to go over the rest for each part would take the square of the time.
  while (end < characters.length) {
    const character = characters[end] ?? '';
    width += mostColumnsOf(character);
    const command = commands?.has(end) === true;
    if (width > room && end > from && (!command || hasText)) return !command && widthAfterWord * 2 > room ? afterWord : end;
    hasText ||= character !== ' ';
    end += 1;
    if (character === ' ' || command) [afterWord, widthAfterWord] = [end, width];
  }
  return end;
}

/** No system says how wide a character is. This never says less than it is, so a line is cut early at worst, and never late. */
function mostColumnsOf(text: string): number {
  if (text === '\t') return 8;
  return Array.from(text).reduce((sum, character) => sum + (character < '\u0300' ? 1 : 2), 0);
}
