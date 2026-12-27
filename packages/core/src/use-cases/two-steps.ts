import type { Store } from '../ports/store.js';
import { nameToAnswer } from './author.js';
import type { ClaimContext } from './claims.js';
import { CommandError } from './command-error.js';
import { assertNamesCanBeStored, type Recorded } from './lint.js';
import { linesOfWhoAnswers } from './people.js';

// What a person answers takes two steps (ADR-0024, "How a person answers"): one gives the question as data, and the other
// takes the answer with what was shown. Here it is looked at that nothing changed in between. That a person is there and
// read it, only who calls can know: no tool for agents may offer either step.

export interface AnswerContext extends ClaimContext {
  /** The name that git has at that moment, as it is. Nothing else says who answers. */
  nameInGit: () => Promise<string | undefined>;
}

/** As whom the person answers. Whether that name can answer is asked here, and nowhere else: only who is on the list (ADR-0024). */
export function whoCanAnswer(inGit: string | undefined, recorded: Recorded): string {
  const name = nameToAnswer(inGit);
  assertNamesCanBeStored(recorded);
  const { people } = recorded;
  if (people.list.includes(name)) return name;
  throw new CommandError(`${name}, the name in git config user.name, is not on the list of who can answer. Nothing was saved`, linesOfWhoAnswers(people));
}

/** Reads all that a question has, or says why nobody can answer it. Both steps do it, so what refuses one refuses the other. */
type Prepare<P> = () => Promise<P>;

/** The first step. It takes nothing and changes nothing: the store is free while the question is open. */
export async function questionOf<Q>(store: Store, prepare: Prepare<{ question: Q }>): Promise<Q> {
  const { question } = await prepare();
  await store.assertFolders();
  return question;
}

/** The second step, for a yes: with the store taken, everything is read again, and it is saved only if all is as it was shown. */
export async function saveAsShown<Q, P extends { question: Q }, T>(store: Store, shown: Q, prepare: Prepare<P>, save: (prepared: P) => Promise<T>): Promise<T> {
  return store.exclusively(async () => {
    const prepared = await prepareAgain(prepare);
    if (JSON.stringify(prepared.question) !== JSON.stringify(shown)) throw new CommandError(startAgain);
    return save(prepared);
  });
}

const startAgain = 'Nothing was saved, because something is not as it was shown: start again';

async function prepareAgain<P>(prepare: Prepare<P>): Promise<P> {
  try {
    return await prepare();
  } catch (error) {
    // It was good when it was shown, so what refuses it now is what changed.
    if (error instanceof CommandError) throw new CommandError(startAgain, [error.message, ...error.problems]);
    throw error;
  }
}
