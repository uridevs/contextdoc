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

/** A command of the tool, to be put inside a sentence. Some older advice has its own line even in a pipe. */
export function asCommand(command: string, ownLineInPipe = false): string {
  return `${mark}${ownLineInPipe ? '\u0000' : ''}${command}${mark}`;
}

/** Advice that stays inside its sentence. */
export function inlineCommand(command: string): string {
  return `${mark}\u0001${command}${mark}`;
}

export function shellQuote(word: string, windows = false): string {
  return `'${word.replaceAll("'", windows ? "''" : String.raw`'\''`)}'`;
}

/** Prefix only commands made by ContextDoc, not Git or another program. */
export function commandWithStore(command: string, store: string | undefined, windows = false): string {
  // eslint-disable-next-line no-restricted-syntax -- This is the renderer, not a message.
  return store === undefined ? command : command.replace(/^ctxdoc(?= |$)/, () => `ctxdoc --store=${shellQuote(store, windows)}`);
}

/** The commands are the odd parts. A layout keeps the old placement when no store was typed. */
export function partsAroundCommands(sentence: string, store?: string, layout?: 'terminal' | 'pipe'): string[] {
  return commandLayout(sentence, store, layout).map((part) => part.join(''));
}

/** Odd groups are standalone commands. Within a prose group, its odd pieces are inline commands. */
export function commandLayout(sentence: string, store?: string, layout?: 'terminal' | 'pipe'): string[][] {
  const [first = '', ...rest] = sentence.split(mark);
  let prose = [first];
  const parts = [prose];
  const split = layout !== 'pipe' || rest.some((part, index) => index % 2 === 0 && part.startsWith('\u0000'));
  for (let index = 0; index < rest.length; index += 2) {
    const raw = rest[index] ?? '';
    const tail = rest[index + 1] ?? '';
    const inline = raw.startsWith('\u0001');
    const command = commandWithStore(inline || raw.startsWith('\u0000') ? raw.slice(1) : raw, store);
    if (!split || (inline && layout !== undefined)) {
      prose.push(command, tail);
    } else {
      prose = [tail];
      parts.push([command], prose);
    }
  }
  return parts;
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
export function jsonOf(value: unknown, filter?: (key: string, value: unknown) => unknown, store?: string): string {
  return JSON.stringify(value, (key: string, item: unknown): unknown => {
    const kept = filter === undefined ? item : filter(key, item);
    return typeof kept === 'string' ? partsAroundCommands(kept, store).join('') : kept;
  }, 2).replace(notSeen, (character) =>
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
