import type { Store } from '../ports/store.js';
import { personInGit } from './author.js';
import { CommandError } from './command-error.js';
import { readRecorded, toMendFirst, type LintProblem, type Recorded } from './lint.js';
import { peopleOf, type People } from './people.js';

/** The list of who can answer, as anyone can read it (ADR-0024, "The list"). */
export interface ShownPeople {
  /** Who can answer or, when something has to be mended first, who is on the list by the records that are not wrong. */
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
  const { changeFiles } = recorded;
  const { list, last, inSome, differ } = withNoWrongOne(recorded);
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

/** The list without the records that are wrong: what one of them says names nobody. Without it, the one before it can be wrong too. */
function withNoWrongOne({ records, people }: Recorded): People {
  let [rest, its] = [records, people];
  while (its.wrong.length > 0) {
    const wrong = new Set(its.wrong.map(({ file }) => file));
    rest = rest.filter(({ file }) => !wrong.has(file));
    its = peopleOf(rest);
  }
  return its;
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
