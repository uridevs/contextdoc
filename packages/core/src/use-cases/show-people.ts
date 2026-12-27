import type { Store } from '../ports/store.js';
import { personInGit } from './author.js';
import { CommandError } from './command-error.js';
import { readRecorded, toMendFirst, type LintProblem } from './lint.js';

/** The list of who can answer, as anyone can read it (ADR-0024, "The list"). */
export interface ShownPeople {
  /** Who can answer, or who could if nothing had to be mended first. */
  list: readonly string[];
  /** The last records of the list. None when the store has no list. */
  last: readonly { change: string; file: string }[];
  /** Whether the last records say the same. It is not looked at while something has to be mended. */
  lastDiffer?: LintProblem;
  /** What has to be mended before anybody can answer. While there is something, the list may be another one. */
  toMend: readonly LintProblem[];
  /** Whoever is in one of the last records and not in all of them. */
  notInAll: readonly string[];
  /** The name that git has now, or why it cannot be on the list, which does not repeat it. */
  inGit: { name: string; onTheList: boolean } | { problem: string };
}

/** It needs no answer and changes nothing. Without a name in git, or without git, the list is shown all the same. */
export async function showPeople({ store, nameInGit }: { store: Store; nameInGit: () => Promise<string | undefined> }): Promise<ShownPeople> {
  const recorded = await readRecorded(store);
  const { people, changeFiles } = recorded;
  const { list, last, inSome, differ } = people;
  const toMend = toMendFirst(recorded);
  return {
    list,
    last: last.map((change) => ({ change, file: changeFiles.get(change) ?? '' })),
    ...(differ !== undefined && toMend.length === 0 && { lastDiffer: differ }),
    toMend,
    notInAll: inSome.filter((name) => !list.includes(name)),
    inGit: await whoeverGitHas(nameInGit, list),
  };
}

async function whoeverGitHas(nameInGit: () => Promise<string | undefined>, list: readonly string[]): Promise<ShownPeople['inGit']> {
  let given: string | undefined;
  try {
    given = await nameInGit();
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    return { problem: error.message };
  }
  const person = personInGit(given);
  if ('name' in person) return { name: person.name, onTheList: list.includes(person.name) };
  return { problem: person.todo === undefined ? person.why : `${person.why}: ${person.todo}` };
}
