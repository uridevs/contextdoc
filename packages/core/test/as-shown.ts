import { jsonOf, partsAroundCommands, type LintProblem } from '../src/index.js';

// What the core says has its commands marked, for whoever prints it. Here it is read as it is printed.

export const unmarked = (sentence: string): string => partsAroundCommands(sentence).join('');

/** A result of the core as show --json prints it. */
export const asShown = <T>(result: T): T => JSON.parse(jsonOf(result)) as T;

/** What lint names, as check says it: only lint sends to check for what to do about a claim in doubt. */
export const asCheckNames = (problems: readonly LintProblem[]): LintProblem[] =>
  problems.map((one) => ({ ...one, problem: unmarked(one.problem).replace(/, and ctxdoc check says what to do$/, '') }));

/** What check names, as lint says it: lint reads no code, so of a tie or a record that is not there it sends to check. */
export const asLintNames = (problems: readonly LintProblem[]): LintProblem[] =>
  problems.map((one) => ({
    ...one,
    problem: unmarked(one.problem)
      .replace(/a yes to ctxdoc reaffirm puts that tie back\. If the claim should not have it, let it go with ctxdoc unlink$/, 'ctxdoc check says what to do')
      .replace(/(but not over another file), or(, once all of the code of the claim can be read,)? let go of those ties with ctxdoc unlink$/, '$1. If it cannot be, ctxdoc check says what to do')
      .replace(/(If nobody has that record, ).*(a yes stores that it is lost: .*|ctxdoc check says what to do)$/, '$1ctxdoc check says what to do'),
  }));
