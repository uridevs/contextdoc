import { asOneName, intentOfPeople } from '../model/person-names.js';
import type { ChangeRecord, Claim } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import { timestampOf } from '../ports/clock.js';
import { documentPath, sortIds, type Store } from '../ports/store.js';
import { lastAnswersOf } from './as-recorded.js';
import { nameToAnswer } from './author.js';
import { readListedCapability } from './capabilities.js';
import { CommandError } from './command-error.js';
import { assertNamesCanBeStored, readRecorded, type Recorded } from './lint.js';
import { linesOfWhoCanChange, type People } from './people.js';
import { questionOf, saveAsShown, type AnswerContext } from './two-steps.js';

// Starting the list of who can answer, while nobody is on it (ADR-0024, "The list"): in a store that has none, and when
// the branches that were joined have nobody in common.

/** All that a person has to see before starting the list. Nothing in it is cut, and it can go through JSON. */
export interface StartPeopleQuestion {
  /** As whom the person answers. */
  name: string;
  /** The whole list as a yes leaves it. */
  list: readonly string[];
  /** Whoever is in one of the last records and will not be on the list. */
  out: readonly string[];
  /** The last records of the list, which the new one comes after. None when the store has no list. */
  last: readonly { change: string; file: string }[];
  /** Whoever gave the last answer of a claim. With no last records, it is a sign that the store had a list and lost it. */
  answered: readonly string[];
}

/** The first step: the question, or why this person cannot start the list. */
export function askToStartPeople(context: AnswerContext): Promise<StartPeopleQuestion> {
  return questionOf(context.store, () => prepare(context));
}

/** The second step, for a yes: the record is written only if everything is as it was shown. */
export function startPeople(context: AnswerContext, shown: StartPeopleQuestion): Promise<{ changeRecord: ChangeRecord; changeFile: string }> {
  const { store } = context;
  return saveAsShown(store, shown, () => prepare(context), async ({ question }) => {
    const recordedAt = timestampOf(context.clock);
    const changeRecord = started(question, { change: context.ids.next('chg'), recordedAt });
    // Change records are kept as <date>-<id>, the layout of docs/architecture.md.
    const changeName = `${recordedAt.slice(0, 10)}-${changeRecord.id}`;
    await store.write('change', changeName, serializeDocument('changeRecord', changeRecord));
    return { changeRecord, changeFile: documentPath('change', changeName) };
  });
}

async function prepare({ store, nameInGit }: AnswerContext): Promise<{ question: StartPeopleQuestion }> {
  const name = nameToAnswer(await nameInGit());
  // The claims are read before the records: see readRecorded.
  const claims = await claimsOf(store);
  const recorded = await readRecorded(store);
  assertNamesCanBeStored(recorded);
  const { people, changeFiles } = recorded;
  assertCanStart(name, people);
  return {
    question: {
      name,
      list: [name],
      out: people.inSome.filter((one) => one !== name),
      last: people.last.map((change) => ({ change, file: changeFiles.get(change) ?? '' })),
      answered: whoAnswered(claims, recorded),
    },
  };
}

function assertCanStart(name: string, people: People): void {
  const { list, inSome } = people;
  const refuse = (why: string): never => {
    throw new CommandError(`${why}. Nothing was saved`, linesOfWhoCanChange(people));
  };
  if (list.includes(name)) refuse(`${name} is already on the list of who can answer, so there is nothing to start`);
  if (list.length > 0) refuse('the list of who can answer already has somebody, so it cannot be started');
  if (inSome.length > 0 && !inSome.includes(name)) {
    refuse(`${name} is in none of the last records of the list of who can answer, and only somebody who is can start it again`);
  }
}

async function claimsOf(store: Store): Promise<Claim[]> {
  const claims: Claim[] = [];
  for (const id of await store.list('capability')) claims.push(...(await readListedCapability(store, id)).claims);
  return claims;
}

/** Never the author of a record that no claim names: that answer was saved by half, or is not the last one. */
function whoAnswered(claims: readonly Claim[], { byClaim }: Recorded): string[] {
  return sortIds(new Set(claims.flatMap((claim) => lastAnswersOf(claim, byClaim.get(claim.id)).map(({ actor }) => asOneName(actor.name)))));
}

function started({ name, list, last }: StartPeopleQuestion, { change, recordedAt }: { change: string; recordedAt: string }): ChangeRecord {
  const names = sortIds(list);
  return {
    contextdoc: 1,
    id: change,
    origin: 'manual',
    actor: { type: 'human', name },
    intent: intentOfPeople,
    decisions: [],
    rules: [],
    refs: { commits: [] },
    files: [],
    // Nobody was in all the last ones, so everybody on the list is added.
    delta: [{ op: 'people', recordedAt, ...(last.length > 0 && { after: last.map((one) => one.change) }), list: names, add: names }],
    status: 'applied',
  };
}
