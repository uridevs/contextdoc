import * as z from 'zod';
import { whyNotOneLine, withoutNotSeen } from './texts.js';

// The names of people on the list of who can answer (ADR-0024, "Who somebody is").

/** The intent of every record of the list. The tool writes it, and no name goes in it. */
export const intentOfPeople = 'Change the list of who can answer for the claims.';

/**
 * Whether a name holds an e-mail: an @ with something right before it and right after it. A handle
 * such as @acme/payments is not one. NFKC turns the wide and the small @ into the plain one.
 */
export function holdsEmail(name: string): boolean {
  return /[^\s([{<]@\S/u.test(name.normalize('NFKC'));
}

/**
 * A name as it is stored and compared: Unicode NFC, every run of spaces as one, and none around it. Two names are the
 * same when this gives the same. Not trim(): it would also take away an invisible character.
 */
export function asOneName(name: string): string {
  return name.normalize('NFC').replace(/\p{Zs}+/gu, ' ').replace(/^ | $/g, '');
}

/** What is seen of a name, written as a name is. Nothing when it has only characters that are not seen. */
export function withoutWhatIsNotSeen(name: string): string {
  return asOneName(withoutNotSeen(name));
}

/** Names of people, as a set that is written in one way: the same on every machine, whatever its language. */
export const personNames = z.array(z.string()).superRefine((names, context) => {
  const problem = (message: string, ...path: number[]): void => { context.addIssue({ code: 'custom', message, path }); };
  const seen = new Set<string>();
  names.forEach((name, index) => {
    const one = asOneName(name);
    const why = whyNotName(name);
    if (why !== undefined) problem(why, index);
    if (seen.has(one)) problem('is there twice', index);
    else if (index > 0 && name < (names[index - 1] ?? '')) problem('is not in its place: the names go in the order of the codes of their characters', index);
    seen.add(one);
  });
});

/** Why a name cannot be on the list, to be read after what it is. It never repeats the name, which can be an e-mail and end in a log. */
export function whyNotName(name: string): string | undefined {
  if (asOneName(name) === '') return 'must be a name';
  if (holdsEmail(name)) return 'holds an e-mail, and only names are stored';
  return whyNotOneLine(name) ?? (asOneName(name) === name ? undefined : 'must be written with its accents joined to their letters (Unicode NFC) and with single spaces');
}

/** Whether a text has one of the names in it, as whole words, whatever the capital letters. */
export function hasNameIn(text: string, names: readonly string[]): boolean {
  const flat = (one: string): string => asOneName(one).toLowerCase();
  const all = flat(text);
  const isWord = (character: string | undefined): boolean => character !== undefined && /[\p{L}\p{N}]/u.test(character);
  return names.map(flat).some((name) => {
    if (name === '') return false;
    for (let at = all.indexOf(name); at !== -1; at = all.indexOf(name, at + 1)) {
      if (!isWord(Array.from(all.slice(0, at)).at(-1)) && !isWord(Array.from(all.slice(at + name.length))[0])) return true;
    }
    return false;
  });
}
