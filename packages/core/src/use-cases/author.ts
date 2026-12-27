import { asOneName, holdsEmail } from '../model/person-names.js';
import type { Actor } from '../model/schemas.js';
import { problemsOfNewTexts, whyNotOneLine } from '../model/texts.js';
import { CommandError } from './command-error.js';

/**
 * The name of a person as the list has it: the one that git has at that moment, and no other (ADR-0024, "Who somebody is"). When it
 * cannot be one, why, and what to do. That never repeats it, because it can end in a log.
 */
export function personInGit(inGit: string | undefined): { name: string } | { why: string; todo?: string } {
  const setting = 'git config user.name';
  const name = asOneName(inGit ?? '');
  if (name === '') return { why: `git has no name for you, and the answer is kept with it: set ${setting}` };
  const why = whyNotOneLine(name);
  if (why !== undefined) return { why: `${setting} ${why}` };
  if (holdsEmail(name)) return { why: `${setting} holds an e-mail, and only names are stored`, todo: 'set it to your name and surname' };
  return { name };
}

/** The name of the person who answers, as it is stored and shown. */
export function nameToAnswer(inGit: string | undefined): string {
  const person = personInGit(inGit);
  if ('name' in person) return person.name;
  throw new CommandError(`${person.why}. Nothing was saved${person.todo === undefined ? '' : `: ${person.todo}`}`);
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
