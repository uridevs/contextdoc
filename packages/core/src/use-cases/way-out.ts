import type { ChangeRecord } from '../model/schemas.js';
import { parseDocument } from '../model/serialize.js';
import type { FileHistory, History } from '../ports/history.js';
import { sortIds, storeLayout, type Store } from '../ports/store.js';
import { CommandError } from './command-error.js';
import { isOfNewerVersion, readRecorded } from './lint.js';
import { comesAfterItself, inAllOf, notWhatItLeft, peopleByChange, peopleOf, whatItSaysOfPeople, type OfPeople } from './people.js';

/**
 * What to do with a file that stops every command that stores a name, an owner or an answer (ADR-0024, "What is missing, and
 * what cannot be read"). It is data: how each thing is done with git, who prints it says. Nothing here changes a file.
 */
export type WayOut = { file: string } & (
  /** A newer version wrote it. */
  | { do: 'update' }
  /** It cannot be opened, as with no permission to read it. What is wrong says why. */
  | { do: 'let-open' }
  /** Nobody knows what git has, until git can be read. */
  | { do: 'mend-git'; why: readonly string[] }
  /** The clone does not have the whole history, and what is missing can have the good version. With no remote, only another copy has it. */
  | { do: 'get-history'; noRemote?: true }
  | { do: 'restore'; from: 'commit'; commit: string }
  /** From what was added with git add. */
  | { do: 'restore'; from: 'added' }
  /**
   * Git has versions of that change, or records that can be this one, and nobody can tell from here whether they are good. The change is
   * the one to look for. Not in commits when only what was added with git add has it.
   */
  | { do: 'look'; change?: string; inCommits: boolean }
  /**
   * Git never had it good. If it is added it has to leave there too, and what commits have of it can be looked at. It says what would be
   * lost, in the file or in what was added: a record of the list can be made again, and any other one cannot. With the only copy, no
   * commit has it as it is.
   */
  | { do: 'take-out'; added: boolean; inCommits: boolean; holds: 'nothing' | 'list' | 'other'; isOnlyCopy: boolean }
);

type Source = { from: 'now' } | { from: 'commit'; commit: string } | { from: 'added' };
/** What a file has now, or had. With no people when it is a record of another kind. */
type Version = Source & { file: string; record: ChangeRecord; people?: OfPeople; said: string };
interface InGit {
  why?: readonly string[];
  whole: boolean;
  noRemote: boolean;
  /** The ones that can be read as this change: the one that was added, the one of the current commit, and the older ones, the newest first. */
  versions: Version[];
  /** The first thing that git had of it, when it is one of those. When it is not, the good one may never have been in git. */
  oldest?: Version;
  hasNewer: boolean;
  added: boolean;
  /** What was added, when it is text. */
  addedText?: string;
  inCommits: boolean;
  /** The text of each version that a commit has, also of those that cannot be read. */
  inSomeCommit: ReadonlySet<string | undefined>;
}
type Verdict = 'can be good' | 'nobody can tell' | 'never good';

// A file that goes back and forth between two versions, each one good for another record, is left for a person to look at.
const enoughTimes = 4;

/**
 * One thing to do for each file that stops the commands, in the order of the files. Git is asked only for what may be wrong.
 *
 * It works out how the store will be left: from how it is now, what is wrong is changed for a version that git has, until nothing stops
 * the commands. So each version is judged by what the others will have, and never by what one that is being mended has now.
 */
export async function waysOut({ store, history }: { store: Store; history: History }): Promise<WayOut[]> {
  const { records, notRead, changeFiles } = await readRecorded(store);
  const now = new Map(records.map(({ file, record }) => [file, versionOf(file, record, { from: 'now' })]));
  const because = new Map(notRead.map((one) => [one.file, one.because]));
  /** How the store will be left. A file that nobody can use yet, or that is to be taken out, is not in it. */
  const left = new Map(now);
  /** What was given to each file, which is nothing when git has no version to put back. */
  const given = new Map<string, Version | undefined>();
  const filesOf = new Map<string, Set<string>>();
  for (const [change, file] of changeFiles) isFileOf(change, file);
  for (const { file, record } of now.values()) isFileOf(record.id, file);

  function isFileOf(change: string, file: string): void {
    filesOf.set(change, (filesOf.get(change) ?? new Set()).add(file));
  }

  function give(file: string, version: Version | undefined): void {
    given.set(file, version);
    left.delete(file);
    if (version === undefined) return;
    left.set(file, version);
    isFileOf(version.record.id, file);
  }

  const inGit = new Map<string, Promise<InGit>>();
  function gitOf(file: string): Promise<InGit> {
    // What needs no git is said without asking it.
    const its = inGit.get(file) ?? (because.get(file) === undefined ? whatGitHas(history, file) : Promise.resolve(nothing));
    inGit.set(file, its);
    return its;
  }

  /** What a file will have, what it has, and then what git has, in its order. */
  async function versionsOf(file: string): Promise<Version[]> {
    const all = [left.get(file), now.get(file), ...(await gitOf(file)).versions].filter((one) => one !== undefined);
    return all.filter(({ said }, index) => all.findIndex((other) => other.said === said) === index);
  }

  async function thatCanBeGood(file: string): Promise<Version[]> {
    const versions: Version[] = [];
    for (const version of await versionsOf(file)) if ((await verdictOf(version)) !== 'never good') versions.push(version);
    return versions;
  }

  const beforeOf = ({ people }: Version): string[] => [...new Set(people?.after.flatMap((change) => [...(filesOf.get(change) ?? [])]))];
  const asLeft = (file: string): Version[] => [left.get(file)].filter((one) => one !== undefined);

  const verdicts = new Map<Version, Verdict>();
  /** Whether a version can be what its change left, by any of the versions of those before it. */
  async function verdictOf(version: Version): Promise<Verdict> {
    const known = verdicts.get(version);
    if (known !== undefined) return known;
    // While it is being looked for nobody can tell, so what goes round in a ring ends.
    verdicts.set(version, 'nobody can tell');
    const verdict = await workOut(version);
    verdicts.set(version, verdict);
    return verdict;
  }

  async function workOut(version: Version): Promise<Verdict> {
    if (version.people?.after.includes(version.record.id) === true) return 'never good';
    const before = beforeOf(version);
    // First with no git.
    const asTheyAre = before.map((file) => [now.get(file)].filter((one) => one !== undefined));
    if (asTheyAre.every((its) => its.length > 0) && agreeing(version, asTheyAre) !== undefined) return 'can be good';
    if (agreeing(version, await inTurn(before, thatCanBeGood)) !== undefined) return 'can be good';
    let verdict: Verdict = 'never good';
    const isKept = await isInCommit(version);
    for (const file of before) {
      // What was changed by hand says nothing against what is in a commit.
      const its = await verdictOfFile(file, isKept);
      // That one will be taken out, and then nothing says that this one is wrong.
      if (its === 'never good') return 'can be good';
      const { versions, oldest } = await gitOf(file);
      const isFirstGood = versions.length === 0 || (oldest !== undefined && (await verdictOf(oldest)) === 'can be good');
      if (its === 'nobody can tell' || !isFirstGood || (await isElsewhere(file)) !== false) verdict = 'nobody can tell';
    }
    return verdict;
  }

  async function isInCommit({ file, said }: Version): Promise<boolean> {
    return (await gitOf(file)).versions.some((one) => one.from === 'commit' && one.said === said);
  }

  async function verdictOfFile(file: string, onlyInCommits = false): Promise<Verdict> {
    const its = new Set<Verdict>();
    for (const version of await versionsOf(file)) if (!onlyInCommits || (await isInCommit(version))) its.add(await verdictOf(version));
    return its.has('can be good') ? 'can be good' : its.has('nobody can tell') ? 'nobody can tell' : 'never good';
  }

  /**
   * Whether commits have the change of a file in another one or, when nothing says its change, a record that is no longer here. When git
   * cannot say, why.
   */
  async function isElsewhere(file: string): Promise<boolean | { why: readonly string[] }> {
    const change = changeOf(file);
    let paths: readonly string[];
    try {
      paths = await history.elsewhere(file);
    } catch (error) {
      return { why: whyNotRead(error) };
    }
    const others = paths.map(changeAnywhereIn);
    return others.some((one) => one !== undefined && (change === undefined ? !filesOf.has(one) : one === change));
  }

  function changeOf(file: string): string | undefined {
    return now.get(file)?.record.id ?? changeAnywhereIn(file);
  }

  /** The first one that agrees with the records after it and with those before it, as they will be. */
  function best(versions: readonly Version[]): Version | undefined {
    if (versions.length < 2) return versions[0];
    const agreeAfter = versions.filter((version) =>
      [...left.values()].every((next) => next.people?.after.includes(version.record.id) !== true || agreeing(next, beforeOf(next).map((file) => (file === version.file ? [version] : asLeft(file)))) !== undefined),
    );
    const those = agreeAfter.length > 0 ? agreeAfter : versions;
    return those.find((version) => agreeing(version, beforeOf(version).map(asLeft)) !== undefined) ?? those[0];
  }

  /** Changed by hand and in no commit: what is most likely wrong. */
  async function isLoose(file: string): Promise<boolean> {
    const its = left.get(file);
    return its !== undefined && !(await isInCommit(its));
  }

  /** Those that cannot be read, each one after those that come after it, which say which version they need. */
  async function putBackWhatCannotBeRead(): Promise<void> {
    for (const [file, why] of because) if (why !== undefined) give(file, undefined);
    const rest = new Map<string, Version[]>();
    for (const [file, why] of because) if (why === undefined) rest.set(file, await thatCanBeGood(file));
    const waitFor = new Map<string, number>();
    const count = (versions: readonly Version[], by: number): void => {
      for (const file of new Set(versions.flatMap(beforeOf))) waitFor.set(file, (waitFor.get(file) ?? 0) + by);
    };
    for (const versions of rest.values()) count(versions, 1);
    while (rest.size > 0) {
      const [file, versions] = [...rest].find(([one]) => (waitFor.get(one) ?? 0) === 0) ?? [...rest][0] ?? ['', []];
      rest.delete(file);
      count(versions, -1);
      give(file, best(versions));
    }
  }

  const times = new Map<string, number>();
  function changeAgain(file: string): void {
    times.set(file, (times.get(file) ?? 0) + 1);
  }
  const isEnough = (file: string): boolean => (times.get(file) ?? 0) >= enoughTimes;

  /** A last record and those right before it: the fewest of them are changed, and before any other those that no commit has as they are. */
  async function mendLast(file: string): Promise<void> {
    const last = left.get(file);
    if (last === undefined || isEnough(file)) {
      give(file, undefined);
      return;
    }
    changeAgain(file);
    const all = [last];
    for (const one of await versionsOf(file)) if (one !== last && (await verdictOf(one)) !== 'never good') all.push(one);
    const canChange: ((one: string) => boolean | Promise<boolean>)[] = [
      (one) => one === file && isLoose(one),
      isLoose,
      (one) => one === file || !given.has(one),
      () => true,
    ];
    for (const [index, can] of canChange.entries()) {
      const isLastResort = index === canChange.length - 1;
      // When one before it has to be taken out nothing can be compared, and then a version that git has goes first.
      const first = isLastResort && (await isLoose(file)) ? all.filter((one) => one !== last) : [];
      for (const version of (await can(file)) ? new Set([...first, ...all]) : [last]) {
        const before = beforeOf(version);
        const its = await inTurn(before, async (one) => ((await can(one)) ? thatCanBeGood(one) : asLeft(one)));
        // One that git has and that is not used here is no reason to take this version as good.
        const isMissing = its.some((versions, at) => versions.length === 0 && left.has(before[at] ?? ''));
        const chosen = isMissing && !isLastResort ? undefined : agreeing(version, its);
        if (chosen === undefined) continue;
        if (version !== last) give(file, version);
        chosen.forEach((one) => {
          if (one !== left.get(one.file)) give(one.file, one);
        });
        before.forEach((one, at) => {
          if (its[at]?.length === 0 && left.has(one)) give(one, undefined);
        });
        return;
      }
    }
    // One before it that was changed by hand, and that git never had good, says nothing against one that is in a commit.
    for (const version of all) {
      if (!(await isInCommit(version))) continue;
      const wrong: string[] = [];
      for (const one of beforeOf(version)) if ((await verdictOfFile(one, true)) === 'never good') wrong.push(one);
      const lacksSomebody = (one: string): boolean => version.people?.list.some((name) => version.people?.add.includes(name) !== true && left.get(one)?.people?.list.includes(name) !== true) === true;
      const worst = wrong.find(lacksSomebody) ?? wrong[0];
      if (worst === undefined) continue;
      await reject(worst);
      if (version !== last) give(file, version);
      return;
    }
    give(file, undefined);
  }

  /** What was changed by hand is wrong. That it was also added is no reason to look at it. */
  async function reject(file: string): Promise<void> {
    const its = left.get(file);
    for (const one of [its, ...(await gitOf(file)).versions]) if (one !== undefined && one.said === its?.said) verdicts.set(one, 'never good');
    give(file, undefined);
  }

  /** Puts back one that git has out of the ring: the others of it can be good. */
  async function mendRing(files: readonly string[]): Promise<void> {
    const byChange = peopleByChange([...left.values()]);
    const loose: string[] = [];
    for (const file of files) if (await isLoose(file)) loose.push(file);
    const others = new Map<string, Version[]>();
    for (const file of new Set([...loose, ...files])) {
      if (isEnough(file)) continue;
      const its = (await thatCanBeGood(file)).filter((one) => one !== left.get(file));
      const out = its.filter(({ record, people }) => !comesAfterItself(record.id, people?.after ?? [], byChange));
      if (out.length > 0) {
        changeAgain(file);
        give(file, best(out));
        return;
      }
      if (its.length > 0 && !given.has(file)) others.set(file, its);
    }
    // Several were changed, and none gets out alone.
    for (const [file, its] of others) give(file, best(its));
    if (others.size > 0) return;
    const neverGood: string[] = [];
    for (const file of files) if ((await verdictOfFile(file, true)) === 'never good') neverGood.push(file);
    for (const file of neverGood) await reject(file);
    if (neverGood.length === 0) for (const file of files) give(file, undefined);
  }

  await putBackWhatCannotBeRead();
  for (;;) {
    const { wrong, last } = peopleOf([...left.values()]);
    if (wrong.length === 0) break;
    const byChange = peopleByChange([...left.values()]);
    const stops = new Set(wrong.map(({ file }) => file));
    const inRing = [...stops].filter((file) => {
      const its = left.get(file);
      return its?.people !== undefined && comesAfterItself(its.record.id, its.people.after, byChange);
    });
    if (inRing.length > 0) {
      await mendRing(inRing);
      continue;
    }
    for (const file of last.flatMap((change) => [...(filesOf.get(change) ?? [])])) {
      const its = left.get(file);
      if (its !== undefined && [file, ...beforeOf(its)].some((one) => stops.has(one))) await mendLast(file);
    }
  }

  const ways: WayOut[] = [];
  for (const file of sortIds(given.keys())) {
    const version = given.get(file);
    if (version === undefined || version.said !== now.get(file)?.said) ways.push({ file, ...(await wayTo(file, version)) });
  }
  return ways;

  async function wayTo(file: string, version: Version | undefined): Promise<DistributedOmit<WayOut, 'file'>> {
    if (because.get(file) === 'newer') return { do: 'update' };
    if (because.get(file) === 'not-opened') return { do: 'let-open' };
    const { why, whole, noRemote, versions, hasNewer, added, inCommits } = await gitOf(file);
    if (why !== undefined) return { do: 'mend-git', why };
    if (!whole) return { do: 'get-history', ...(noRemote && { noRemote }) };
    if (version?.from === 'commit') return { do: 'restore', from: 'commit', commit: version.commit };
    if (version?.from === 'added') return { do: 'restore', from: 'added' };
    // That one may be good, and this version cannot tell.
    if (hasNewer) return { do: 'update' };
    const canBeGood = new Set<Source['from']>();
    for (const one of versions) if ((await verdictOf(one)) !== 'never good') canBeGood.add(one.from);
    const elsewhere = await isElsewhere(file);
    if (typeof elsewhere === 'object') return { do: 'mend-git', why: elsewhere.why };
    if (elsewhere) canBeGood.add('commit');
    if (canBeGood.size === 0) return { do: 'take-out', added, inCommits, ...(await whatIsLost(file)) };
    const change = changeOf(file);
    return { do: 'look', ...(change !== undefined && { change }), inCommits: canBeGood.has('commit') };
  }

  async function whatIsLost(file: string): Promise<Pick<Extract<WayOut, { do: 'take-out' }>, 'holds' | 'isOnlyCopy'>> {
    const { added, addedText, inSomeCommit } = await gitOf(file);
    const here = (await store.files('change')).find(({ name }) => `${storeLayout.change.folder}/${name}` === file);
    // One that is not text can be anything.
    const all = [...(here === undefined ? [] : [here.ok ? here.text : undefined]), ...(added ? [addedText] : [])].filter((text) => text?.trim() !== '');
    const holds = all.length === 0 ? 'nothing' : all.every((text) => text !== undefined && isOfTheList(text)) ? 'list' : 'other';
    return { holds, isOnlyCopy: all.some((text) => !inSomeCommit.has(text)) };
  }
}

/** What a record that cannot be read is of: it is of the list when all that it can be seen to do is that. */
function isOfTheList(text: string): boolean {
  const operations = [...text.matchAll(/^[\s-]*op:\s*["']?([\w-]*)/gm)];
  return operations.length > 0 && operations.every(([, name]) => name === 'people');
}

type DistributedOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const nothing: InGit = { whole: true, noRemote: false, versions: [], hasNewer: false, added: false, inCommits: false, inSomeCommit: new Set() };

/**
 * One version of each record before this one with which its list is what its change left, or undefined when there is none: the first ones
 * that do. When one of those has no version nobody knows what the list was, and any do.
 */
function agreeing({ people: its }: Version, before: readonly (readonly Version[])[]): Version[] | undefined {
  // A record of another kind says nothing of the list, so none comes after it.
  if (its !== undefined && before.some((versions) => versions.length > 0 && versions.every(({ people }) => people === undefined))) return undefined;
  if (its === undefined || before.some((versions) => versions.length === 0)) return before.flatMap((versions) => versions.slice(0, 1));
  // By who is in all of those chosen so far, which is all that counts of them: many branches have few lists.
  let soFar: { list: readonly string[] | undefined; chosen: Version[] }[] = [{ list: undefined, chosen: [] }];
  for (const versions of before) {
    const next = new Map<string, (typeof soFar)[number]>();
    for (const { list, chosen } of soFar) {
      for (const version of versions) {
        if (version.people === undefined) continue;
        const both = inAllOf([...(list === undefined ? [] : [{ list }]), version.people]);
        const key = JSON.stringify(both);
        if (!next.has(key)) next.set(key, { list: both, chosen: [...chosen, version] });
      }
    }
    soFar = [...next.values()];
  }
  return soFar.find(({ list }) => {
    const { tooMany, lacks } = notWhatItLeft(its, list === undefined ? [] : [{ list }]);
    return tooMany.length + lacks.length === 0;
  })?.chosen;
}

async function inTurn<T>(files: readonly string[], ask: (file: string) => Promise<T>): Promise<T[]> {
  const all: T[] = [];
  for (const file of files) all.push(await ask(file));
  return all;
}

function whyNotRead(error: unknown): string[] {
  if (!(error instanceof CommandError)) throw error;
  return [error.message, ...error.problems];
}

async function whatGitHas(history: History, file: string): Promise<InGit> {
  let its: FileHistory;
  try {
    its = (await history.of(file)) ?? { whole: true, versions: [] };
  } catch (error) {
    return { ...nothing, why: whyNotRead(error) };
  }
  const { whole, noRemote = false, versions, added } = its;
  // When a commit has what was added, that commit is named: to put it back from there does the same.
  const sources = new Map<string, Source>(versions.toReversed().flatMap(({ commit, text }) => (text === undefined ? [] : [[text, { from: 'commit', commit }]])));
  const texts = [...(added === undefined ? [] : [added.text]), ...versions.map(({ text }) => text)];
  const read = new Map<string | undefined, Version>();
  for (const text of new Set(texts)) {
    const its = text === undefined ? undefined : parseDocument('changeRecord', text);
    if (text !== undefined && its?.ok === true && isOfThisFile(file, its.value)) read.set(text, versionOf(file, its.value, sources.get(text) ?? { from: 'added' }));
  }
  const oldest = read.get(texts.at(-1));
  return {
    whole,
    noRemote,
    versions: [...read.values()],
    ...(oldest !== undefined && { oldest }),
    hasNewer: texts.some((text) => text !== undefined && isOfNewerVersion(text)),
    added: added !== undefined,
    ...(added?.text !== undefined && { addedText: added.text }),
    inCommits: versions.length > 0,
    inSomeCommit: new Set(versions.map(({ text }) => text)),
  };
}

function versionOf(file: string, record: ChangeRecord, source: Source): Version {
  const people = whatItSaysOfPeople({ file, record });
  return { ...source, file, record, ...(people !== undefined && { people }), said: JSON.stringify(record) };
}

/**
 * Whether a record can be the one of a file: the one of the same change, whatever day the name has, because a wrong day stops nobody. A
 * file whose name is not as the tool writes it can hold any.
 */
function isOfThisFile(file: string, record: ChangeRecord): boolean {
  const change = changeInName(file);
  return change === undefined || change === record.id;
}

/** The change that the name of a record says, when it is written as the tool writes it: <date>-<id>, the layout of docs/architecture.md. */
export function changeInName(file: string): string | undefined {
  return /^changes\/\d{4}-\d\d-\d\d-(chg-[0-9a-z]{8})\.yaml$/.exec(file)?.[1];
}

/** The change that a path has in the name of its file, however the rest of it is written. */
function changeAnywhereIn(path: string): string | undefined {
  return /chg-[0-9a-z]{8}(?=[^/]*$)/.exec(path)?.[0];
}
