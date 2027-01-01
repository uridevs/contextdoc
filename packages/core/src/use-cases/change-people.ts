import { inlineCommand } from '../model/texts.js';
import { asOneName, withoutWhatIsNotSeen, whyNotName } from '../model/person-names.js';
import type { ChangeRecord, Claim } from '../model/schemas.js';
import { sortIds, type Store } from '../ports/store.js';
import { CommandError } from './command-error.js';
import { readRecorded, type Recorded } from './lint.js';
import { lastRecordsOf, writePeople, type LastRecords } from './people-record.js';
import { linesOfWhoAnswers, lostOfTheList, oneInEachLine, wasEverAdded, type LostOfTheList, type People } from './people.js';
import { claimsOf, whoAnswered } from './start-people.js';
import { questionOf, saveAsShown, whoCanAnswer, type AnswerContext } from './two-steps.js';

// Adding and removing people, by somebody on the list of who can answer (ADR-0024, "The list"), in the two steps of
// two-steps.ts. While the last records do not say the same, any change settles it, because it comes after all of them. When a
// record of the list is not there, any change stores that it is lost, and then nobody is told of it again.

export interface PeopleToChange {
  change: 'add' | 'remove';
  /** As they were given, one for each person. */
  names: readonly string[];
}

/** All that a person has to see before changing the list. Nothing in it is cut, and it can go through JSON. */
export interface ChangePeopleQuestion {
  change: 'add' | 'remove';
  /** Who the command adds or removes, each one once. While the last records do not say the same, or a record of the list is not there, one to add can be in all of them. */
  names: readonly string[];
  /** As whom the person answers. */
  name: string;
  /** Who can answer now. */
  now: readonly string[];
  /** The whole list as a yes leaves it. */
  list: readonly string[];
  /** Whoever counts as added only because a record is not there, on the list or not: what they answered counts, and no record that is there says who added them. */
  addedByNone: readonly string[];
  /** Whoever comes in, and a change of the list took out before, or left out when it settled a join or started the list again. Whoever joins two branches may not know it. */
  takenOutBefore: readonly string[];
  /** Whoever comes in, was never added before and gave an answer that a claim is good by, which counts after a yes. */
  answered: readonly string[];
  /** Whoever the command does not name, is in one of the last records and not in all of them, and so will not be on the list. */
  out: readonly string[];
  /** Whether the person who answers will not be able to answer any more. */
  youStayOut: boolean;
  /** The last records of the list, which the new one comes after. */
  last: LastRecords;
  /** The records of the list that are not there and that another one comes after. A yes stores that they are lost. */
  lost: readonly LostOfTheList[];
  /** The names of the command that look like another one, of it or of the last records: only capital letters or characters that are not seen change. */
  alike: readonly { name: string; like: string }[];
  /** The names of the command in which nothing is seen. */
  nothingSeen: readonly string[];
}

/** The first step: the question, or why this person cannot make that change. */
export function askToChangePeople(context: AnswerContext, asked: PeopleToChange): Promise<ChangePeopleQuestion> {
  return questionOf(context.store, () => prepare(context, asked));
}

/** The second step, for a yes: the record is written only if everything is as it was shown. */
export function changePeople(context: AnswerContext, shown: ChangePeopleQuestion): Promise<{ changeRecord: ChangeRecord; changeFile: string }> {
  return saveAsShown(context.store, shown, () => prepare(context, shown), ({ question: { change, names, name, list, last, lost } }) =>
    writePeople(context, { name, list, [change]: names, last, lost }),
  );
}

async function prepare({ store, nameInGit }: AnswerContext, { change, names: given }: PeopleToChange): Promise<{ question: ChangePeopleQuestion }> {
  const inGit = await nameInGit();
  const recorded = await readRecorded(store);
  // Before anything of the command is looked at, so that nobody else is told of anything but this.
  const name = whoCanAnswer(inGit, recorded);
  assertAddsOrRemoves(change);
  const names = namesToStore(given);
  const { people } = recorded;
  assertCanChange(change, names, people);
  const { list: now, inSome } = people;
  const list = change === 'add' ? sortIds(new Set([...now, ...names])) : now.filter((one) => !names.includes(one));
  if (list.length === 0) {
    throw new CommandError(`the list of who can answer cannot be left with nobody: add somebody else first, with ${inlineCommand('ctxdoc people add')}. Nothing was saved`, linesOfWhoAnswers(people));
  }
  const comeIn = change === 'add' ? names.filter((one) => !now.includes(one)) : [];
  return {
    question: {
      ...{ change, names, name, now, list },
      addedByNone: people.addedByNone,
      takenOutBefore: comeIn.filter((one) => people.everOut.has(one)),
      answered: await answeredBefore(store, recorded, comeIn.filter((one) => !wasEverAdded(people, one))),
      out: inSome.filter((one) => !now.includes(one) && !names.includes(one)),
      youStayOut: !list.includes(name),
      last: lastRecordsOf(recorded),
      lost: lostOfTheList(people),
      alike: alikeOnes(names, inSome),
      nothingSeen: names.filter((one) => withoutWhatIsNotSeen(one) === ''),
    },
  };
}

/**
 * Here the claims are read after the records, so that whoever is not on the list is told only that. An answer that is saved
 * in between is seen when all is read again with the store taken, and then nothing is saved.
 */
async function answeredBefore(store: Store, recorded: Recorded, neverAdded: readonly string[]): Promise<string[]> {
  if (neverAdded.length === 0) return [];
  const answered = whoAnswered(await claimsToTell(store), recorded);
  return neverAdded.filter((name) => answered.includes(name));
}

async function claimsToTell(store: Store): Promise<Claim[]> {
  try {
    return await claimsOf(store);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    const why = 'nobody can tell whether those who come in had already answered here, because not all the claims can be read. Nothing was saved';
    throw new CommandError(why, [error.message, ...error.problems, `${inlineCommand('ctxdoc check')} says what to do. Then run this again`]);
  }
}

/** Any other would leave a record that says nothing of what changed, and lint would then stop everybody. */
function assertAddsOrRemoves(change: string): void {
  if (change !== 'add' && change !== 'remove') throw new CommandError('the list of who can answer can only be changed with add or remove. Nothing was saved');
}

/** Each one once, as it is stored. One that is refused is said by its place, because it can be an e-mail and end in a log. */
function namesToStore(given: readonly string[]): string[] {
  if (given.length === 0) throw new CommandError('no name was given. Nothing was saved');
  const names = given.map(asOneName);
  const problems = names.flatMap((name, index) => {
    const why = whyNotName(name);
    return why === undefined ? [] : [`name ${String(index + 1)} ${why}`];
  });
  if (problems.length > 0) throw new CommandError('one of the names cannot be on the list of who can answer. Nothing was saved', problems);
  return sortIds(new Set(names));
}

function assertCanChange(change: 'add' | 'remove', names: readonly string[], people: People): void {
  const { list, inSome, differ, missing } = people;
  const refuse = (why: string, title: string, those: readonly string[]): void => {
    if (those.length > 0) throw new CommandError(`${why}. Nothing was saved`, [title, ...oneInEachLine(those), ...linesOfWhoAnswers(people)]);
  };
  if (change === 'remove') {
    refuse('somebody who is not on the list of who can answer cannot be removed', 'not on it:', names.filter((name) => !inSome.includes(name)));
  } else if (differ === undefined && missing.length === 0) {
    refuse('somebody who is already on the list of who can answer cannot be added again', 'already on it:', names.filter((name) => list.includes(name)));
  }
}

/** Two of the command that look the same are given once. */
function alikeOnes(names: readonly string[], inSome: readonly string[]): { name: string; like: string }[] {
  // First in small letters: the capital sharp s gives the small one, and only that one gives two letters.
  const looks = (name: string): string => asOneName(withoutWhatIsNotSeen(name).toLowerCase().toUpperCase().toLowerCase());
  return names.flatMap((name, index) => {
    if (withoutWhatIsNotSeen(name) === '') return [];
    const others = new Set([...inSome.filter((other) => !names.includes(other)), ...names.slice(0, index)]);
    return [...others].filter((other) => looks(other) === looks(name)).map((like) => ({ name, like }));
  });
}
