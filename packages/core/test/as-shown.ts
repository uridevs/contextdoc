import { jsonOf, partsAroundCommands, type LintProblem } from '../src/index.js';

// What the core says has its commands marked, for whoever prints it. Here it is read as it is printed.

export const unmarked = (sentence: string): string => partsAroundCommands(sentence).join('');

/** A result of the core as show --json prints it. */
export const asShown = <T>(result: T): T => JSON.parse(jsonOf(result)) as T;

/** What lint names, as check says it: only lint sends to check for what to do about a claim in doubt. */
export const asCheckNames = (problems: readonly LintProblem[]): LintProblem[] =>
  problems.map((one) => ({ ...one, problem: one.problem.replace(/, and ctxdoc check says what to do$/, '') }));
