import { jsonOf, partsAroundCommands } from '../src/index.js';

// What the core says has its commands marked, for whoever prints it. Here it is read as it is printed.

export const unmarked = (sentence: string): string => partsAroundCommands(sentence).join('');

/** A result of the core as show --json prints it. */
export const asShown = <T>(result: T): T => JSON.parse(jsonOf(result)) as T;
