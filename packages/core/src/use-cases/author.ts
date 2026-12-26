import type { Actor } from '../model/schemas.js';
import { problemsOfNewTexts, whyNotOneLine } from '../model/texts.js';
import { CommandError } from './command-error.js';

/**
 * Whether a name holds an e-mail: an @ with something right before it and right after it. A handle
 * such as @acme/payments is not one. NFKC turns the wide and the small @ into the plain one.
 */
export function holdsEmail(name: string): boolean {
  return /[^\s([{<]@\S/u.test(name.normalize('NFKC'));
}

/**
 * The name of the person who answers, as it is stored and shown: the one that git has at that moment, and no other
 * (ADR-0024, "Who somebody is"). It is not repeated in the error, which can end in a log.
 */
export function nameToAnswer(inGit: string | undefined): string {
  const setting = 'git config user.name';
  // Only the spaces around it: trim() would also take away an invisible character.
  const name = (inGit ?? '').replace(/^\p{Zs}+|\p{Zs}+$/gu, '');
  if (name === '') throw new CommandError(`git has no name for you, and the answer is kept with it: set ${setting}. Nothing was saved`);
  const why = whyNotOneLine(name);
  if (why !== undefined) throw new CommandError(`${setting} ${why}. Nothing was saved`);
  if (holdsEmail(name)) {
    throw new CommandError(`${setting} holds an e-mail, and only names are stored. Nothing was saved: set it to your name and surname`);
  }
  return name;
}

/**
 * The author as it is stored: name and surname, in one line, and never an e-mail. Every use case that writes who
 * did something takes it from here, before its first write. The value is not repeated in the error,
 * which can end in a log.
 */
export function authorToStore({ type, name, model }: Actor): Actor {
  const why = whyNotOneLine(name);
  if (why !== undefined) {
    throw new CommandError(`the name of the author ${why}. Nothing was saved`);
  }
  const problems = problemsOfNewTexts({ model });
  if (problems.length > 0) {
    throw new CommandError('the author is not valid', problems);
  }
  if (holdsEmail(name)) {
    throw new CommandError('the name of the author holds an e-mail. Nothing was saved: give a name and surname instead');
  }
  return { type, name, ...(model === undefined ? {} : { model }) };
}
