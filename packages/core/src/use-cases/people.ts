import { inlineCommand } from '../model/texts.js';
import { asOneName } from '../model/person-names.js';
import { sortIds } from '../ports/store.js';
import type { KeptRecord } from './as-recorded.js';
import type { LintProblem } from './lint.js';
import { lostIn } from './lost.js';

// The list of who can answer (ADR-0024, "The list"). It stops slips and shortcuts: whoever changes the files by hand
// can get past it, and a name in git proves nothing about who a person is.

/** Who is on the list, worked out from its records and from nothing else. */
export interface People {
  /** Who can answer: whoever is in all the last records. In the order that a record keeps. */
  list: readonly string[];
  /** The changes that no other comes after, which are those that the next one comes after. */
  last: readonly string[];
  /** Whoever is in one of the last records. While the list has nobody, they can start it again. */
  inSome: readonly string[];
  /** Whoever a record ever added, also if they are not on the list now, and also when that record is not there and one after it shows it. */
  everAdded: ReadonlySet<string>;
  /** Those of them whom no record that is there added. In the order that a record keeps. */
  addedByNone: readonly string[];
  /** Whoever a record ever took out or left out, also if they are on the list again. */
  everOut: ReadonlySet<string>;
  /** The records whose list nobody can take as good. While there is one, no name, owner or answer is stored. */
  wrong: readonly LintProblem[];
  /** The changes that a record comes after, that no record that can be read has and that none says to be lost. They stop nobody. */
  missing: readonly { file: string; change: string }[];
  /** The last records do not say the same. */
  differ?: LintProblem;
}

/** What a record says of the list, with the file that it is in. */
interface OfPeople {
  file: string;
  after: readonly string[];
  list: readonly string[];
  add: readonly string[];
  remove: readonly string[];
  lost: readonly string[];
}

/** By change. One has several only when it is in several files with wrong names, and nobody knows which one is good. */
type ByChange = ReadonlyMap<string, readonly OfPeople[]>;

/** The records of the list. */
function peopleByChange(records: readonly KeptRecord[]): ByChange {
  const byChange = new Map<string, OfPeople[]>();
  for (const one of records) {
    const its = whatItSaysOfPeople(one);
    if (its !== undefined) byChange.set(one.record.id, [...(byChange.get(one.record.id) ?? []), its]);
  }
  return byChange;
}

export function whatItSaysOfPeople({ file, record }: KeptRecord): OfPeople | undefined {
  for (const operation of record.delta) {
    if (operation.op !== 'people') continue;
    const { after = [], list, add = [], remove = [] } = operation;
    return { file, after, list, add, remove, lost: lostIn(operation) };
  }
  return undefined;
}

/** This is the only place that says who is on the list. */
export function peopleOf(records: readonly KeptRecord[]): People {
  const byChange = peopleByChange(records);
  const all = [...byChange.values()].flat();
  const comesBefore = new Set(all.flatMap(({ after }) => after));
  // By what each one comes after, and never by its date: a clock can be wrong.
  const last = sortIds([...byChange.keys()].filter((change) => !comesBefore.has(change)));
  const lastRecords = last.flatMap((change) => byChange.get(change) ?? []);
  const others = new Map(records.filter(({ record }) => !byChange.has(record.id)).map(({ file, record }) => [record.id, file]));
  const list = inAllOf(lastRecords);
  const inSome = sortIds(new Set(lastRecords.flatMap((one) => one.list)));
  const differ = whyTheyDiffer(lastRecords, list, inSome);
  const isThere = (change: string): boolean => byChange.has(change) || others.has(change);
  // It counts from any record, also from one of another branch: whoever answered was told. But not from one that comes after the
  // lost one itself, which no command writes: a record comes only after those that were there.
  const saidToBeLost = new Set(all.flatMap(({ after, lost }) => lost.filter((change) => !after.includes(change))));
  const added = new Set(all.flatMap(({ add }) => add));
  // Whoever was on the list right after a record that is not there had been added by then. When all are there, only what they add counts.
  const addedByThen = all.flatMap(({ after, list: its, remove }) => (after.every(isThere) ? [] : [...its, ...remove]));
  return {
    list,
    last,
    inSome,
    everAdded: new Set([...added, ...addedByThen]),
    addedByNone: sortIds(new Set(addedByThen.filter((name) => !added.has(name)))),
    everOut: new Set(all.flatMap((one) => [...one.remove, ...leftOutBy(one, byChange)])),
    wrong: [...whyInRings(byChange), ...lastRecords.flatMap((one) => whyNotWhatItLeft(one, byChange, others))].filter(isFirst),
    missing: all.flatMap(({ file, after }) => after.filter((change) => !isThere(change) && !saidToBeLost.has(change)).map((change) => ({ file, change }))),
    ...(differ !== undefined && { differ }),
  };
}

/** Whoever was on one of the lists that a change comes after and is not on its own: taken out or, after a join, not in all of them. */
function leftOutBy({ after, list }: OfPeople, byChange: ByChange): string[] {
  return after.flatMap((change) => byChange.get(change) ?? []).flatMap((before) => before.list.filter((name) => !list.includes(name)));
}

/** A record of the list that is not there, with the files of those that come after it. */
export interface LostOfTheList {
  change: string;
  files: readonly string[];
}

/** The ones that a change of the list has to name, and that it stores as lost. */
export function lostOfTheList({ missing }: Pick<People, 'missing'>): LostOfTheList[] {
  return sortIds(new Set(missing.map(({ change }) => change))).map((change) => ({ change, files: missing.filter((one) => one.change === change).map(({ file }) => file) }));
}

/** Whether a record ever added that person. An answer of before the list can have a name written in another way. */
export function wasEverAdded({ everAdded }: People, name: string): boolean {
  return everAdded.has(asOneName(name));
}

const howToStart = `is on the list: if the project had one, put its change records back from git, and if not, start it with ${inlineCommand('ctxdoc people start')}`;

/** Who can answer, for a reason that takes one line: it says where to see the names, because one with a comma would be read as two people. */
export function whereToSeeWhoAnswers({ list, inSome }: People): string {
  if (list.length > 0) return `${inlineCommand('ctxdoc people')} shows who can answer now`;
  if (inSome.length > 0) return `Nobody is in all the last records of the list, so nobody can answer: ${inlineCommand('ctxdoc people')} shows who can start it again`;
  return `Nobody ${howToStart}`;
}

/** Who can answer or, when nobody can, what to do, for a refusal: each name in its own line. No name in it is the one of whoever asks. */
export function linesOfWhoAnswers(people: People): string[] {
  const { list, inSome } = people;
  if (list.length > 0) return ['who can answer:', ...oneInEachLine(list)];
  if (inSome.length > 0) return [`nobody is in all its last records, so nobody can answer. Any of these can start it again with ${inlineCommand('ctxdoc people start')}:`, ...oneInEachLine(inSome)];
  return [`nobody ${howToStart}`];
}

/** Names as they are read in a list. */
export function oneInEachLine(names: readonly string[]): string[] {
  return names.map((name) => `  ${name}`);
}

export function together(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

function inAllOf([first, ...others]: readonly Pick<OfPeople, 'list'>[]): string[] {
  return (first?.list ?? []).filter((name) => others.every(({ list }) => list.includes(name)));
}

function isFirst({ file, problem }: LintProblem, index: number, all: readonly LintProblem[]): boolean {
  return all.findIndex((other) => other.file === file && other.problem === problem) === index;
}

const ofTheList = 'of the list of who can answer';
const putBack = 'Put this file back from git as it was';

function whyTheyDiffer(last: readonly OfPeople[], list: readonly string[], inSome: readonly string[]): LintProblem | undefined {
  const [first, ...others] = last;
  const notInAll = inSome.filter((name) => !list.includes(name));
  if (first === undefined || notInAll.length === 0) return undefined;
  const who =
    list.length === 0
      ? `Nobody is in all of them, so nobody can answer until one of these starts the list again with ${inlineCommand('ctxdoc people start')}`
      : `Only whoever is in all of them can answer, until one of those changes the list with ${inlineCommand('ctxdoc people add')} or ${inlineCommand('ctxdoc people remove')}. These are not in all of them`;
  return {
    file: first.file,
    problem: `and ${together(others.map(({ file }) => file))} are the last records ${ofTheList}, and they do not say the same. ${who}:`,
    names: notInAll,
  };
}

/**
 * Why a last record does not have the list that its change left. What it takes as good can be what was changed, so
 * when one right before it is wrong too, that one is named in its place.
 */
function whyNotWhatItLeft(record: OfPeople, byChange: ByChange, others: ReadonlyMap<string, string>): LintProblem[] {
  const its = whyWrong(record, byChange, others);
  if (its.length === 0) return [];
  const before = record.after.flatMap((change) => byChange.get(change) ?? []).flatMap((one) => (one === record ? [] : whyWrong(one, byChange, others)));
  return before.length > 0 ? before : its;
}

function whyWrong({ file, after, list, add, remove }: OfPeople, byChange: ByChange, others: ReadonlyMap<string, string>): LintProblem[] {
  const ofAnotherKind = after.flatMap((change) => others.get(change) ?? []);
  if (ofAnotherKind.length > 0) {
    return [{ file, problem: `says that it comes after ${together(ofAnotherKind)}, which is not a record ${ofTheList}. ${putBack}` }];
  }
  // Without one of them nobody knows what the list was.
  if (after.some((change) => !byChange.has(change))) return [];
  const before = after.flatMap((change) => byChange.get(change) ?? []);
  const { tooMany, lacks } = notWhatItLeft({ list, add, remove }, before);
  if (tooMany.length + lacks.length === 0) return [];
  const wrong = [
    ...(tooMany.length > 0 ? [`${together(tooMany)} should not be on it`] : []),
    ...(lacks.length > 0 ? [`${together(lacks)} should be on it`] : []),
  ].join(', and ');
  const orBefore = before.length === 0 ? '' : `. If it is as it was there, look at ${together(before.map((one) => one.file))}, which it comes after`;
  return [{ file, problem: `does not have the list that its change left: ${wrong}. ${putBack}${orBefore}` }];
}

/** Who is on a list and should not be, and who should be and is not, by what its change did to the records before it. */
function notWhatItLeft({ list, add, remove }: Pick<OfPeople, 'list' | 'add' | 'remove'>, before: readonly Pick<OfPeople, 'list'>[]): { tooMany: string[]; lacks: string[] } {
  const left = new Set([...inAllOf(before), ...add].filter((name) => !remove.includes(name)));
  return { tooMany: list.filter((name) => !left.has(name)), lacks: sortIds(left).filter((name) => !list.includes(name)) };
}

/** The records that come after themselves. None of a ring is a last one, so without this the list would look empty. */
function whyInRings(byChange: ByChange): LintProblem[] {
  const beforeOf = (change: string): string[] => (byChange.get(change) ?? []).flatMap(({ after }) => after).filter((one) => byChange.has(one));
  // First goes all that comes after nothing that is left, which is nearly always all of it, however long the history is.
  const waitsFor = new Map([...byChange.keys()].map((change) => [change, new Set(beforeOf(change))]));
  const next = new Map<string, string[]>();
  for (const [change, before] of waitsFor) for (const one of before) next.set(one, [...(next.get(one) ?? []), change]);
  const free = [...waitsFor].filter(([, before]) => before.size === 0).map(([change]) => change);
  for (let change = free.pop(); change !== undefined; change = free.pop()) {
    waitsFor.delete(change);
    for (const one of next.get(change) ?? []) {
      const before = waitsFor.get(one);
      before?.delete(change);
      if (before?.size === 0) free.push(one);
    }
  }
  // What is left is in a ring, or after one.
  return [...waitsFor.keys()]
    .filter((change) => comesAfterItself(change, beforeOf(change), byChange))
    .flatMap((change) => byChange.get(change) ?? [])
    .map(({ file }) => ({ file, problem: `comes after itself, so nobody can tell which record ${ofTheList} is the last one. ${putBack}` }));
}

/** Whether a change comes after itself, by one step or by several, if it comes after those. */
function comesAfterItself(change: string, after: readonly string[], byChange: ByChange): boolean {
  const seen = new Set<string>();
  const toSee = [...after];
  for (let one = toSee.pop(); one !== undefined; one = toSee.pop()) {
    if (one === change) return true;
    if (seen.has(one)) continue;
    seen.add(one);
    toSee.push(...(byChange.get(one) ?? []).flatMap((its) => its.after));
  }
  return false;
}
