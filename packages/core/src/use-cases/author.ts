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
