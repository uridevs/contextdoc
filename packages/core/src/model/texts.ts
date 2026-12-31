// A text takes one line, and what cannot be seen in it is marked. This is the only place that says
// which characters those are: every new text and every output comes here.

/** Line breaks and control characters. No new text has one; a store that already does is still read. */
const refused = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const lineBreak = /[\n\v\f\r\u0085\p{Zl}\p{Zp}]/u;

/** Those, and the invisible ones, those that change the direction of reading and those with no meaning of their own. U+2800 is the blank of Braille. */
const notSeen = /[\p{Cc}\p{Zl}\p{Zp}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu;

// A command that the tool builds is marked inside its sentence, so that a terminal can give it a line of its own. The mark is
// new in each run, so no text of a store can have it. Nothing that is shown or printed has it: visible() and jsonOf() take it out.
const mark = `\u0000${Math.random().toString(36).slice(2)}\u0000`;

/** A command of the tool, to be put inside a sentence. */
export function asCommand(command: string, inStore = false): string {
  return `${mark}${inStore ? '\u0000' : ''}${command}${mark}`;
}

/** A sentence in the parts around its commands: those at an odd index are the commands. */
export function partsAroundCommands(sentence: string, inStore: (command: string) => string = (command) => command): string[] {
  return sentence.split(mark).map((part, index) => index % 2 === 1 && part.startsWith('\u0000') ? inStore(part.slice(1)) : part);
}

/** A text as it is shown to a person: one line, with {U+000A} in the place of a character that is not seen. */
export function visible(text: string): string {
  return partsAroundCommands(text).join('').replace(notSeen, (character) => `{${codeOf(character)}}`);
}

/** A text without the characters that visible() marks. */
export function withoutNotSeen(text: string): string {
  return text.replace(notSeen, '');
}

/** A line of code as it is shown: the same, but for its tabs, which stay. */
export function visibleCode(line: string): string {
  return line.split('\t').map(visible).join('\t');
}

/** JSON with the same data, where the characters that visible() marks are escaped. The line feeds are those between its fields. */
export function jsonOf(value: unknown, filter?: (key: string, value: unknown) => unknown): string {
  // As JSON writes the mark inside a string.
  const escapedMark = JSON.stringify(mark).slice(1, -1);
  return JSON.stringify(value, filter, 2).replaceAll(`${escapedMark}\\u0000`, '').replaceAll(escapedMark, '').replace(notSeen, (character) =>
    character === '\n' ? character : character.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''),
  );
}

/** Why a new text is refused, to be read after the name of its field, or undefined when it is not. It never repeats the text. */
export function whyNotOneLine(text: string): string | undefined {
  const index = text.search(refused);
  if (index === -1) return undefined;
  const character = text.charAt(index);
  const what = lineBreak.test(character) ? 'a line break' : character === '\t' ? 'a tab' : 'a control character';
  const place = Array.from(text.slice(0, index)).length + 1;
  return `has ${what} (${codeOf(character)}) at character ${String(place)}, and must be one line with no control characters`;
}

/** The problems of all the texts that a person gives at once, each with its field: "sources[0].ref: ...". */
export function problemsOfNewTexts(given: unknown, field = ''): string[] {
  if (typeof given === 'string') {
    const why = whyNotOneLine(given);
    return why === undefined ? [] : [`${field}: ${why}`];
  }
  if (Array.isArray(given)) return given.flatMap((item, index) => problemsOfNewTexts(item, `${field}[${String(index)}]`));
  if (typeof given !== 'object' || given === null) return [];
  return Object.entries(given).flatMap(([key, value]) => problemsOfNewTexts(value, field === '' ? key : `${field}.${key}`));
}

function codeOf(character: string): string {
  return `U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
}
