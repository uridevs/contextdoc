import type { ChangeRecord } from '../model/schemas.js';
import { parseDocument } from '../model/serialize.js';
import type { FileHistory, History } from '../ports/history.js';
import { sortIds, type Store } from '../ports/store.js';
import { CommandError } from './command-error.js';
import { isOfNewerVersion, readRecorded } from './lint.js';
import { comesAfterItself, notWhatItLeft, peopleByChange, whatItSaysOfPeople, type OfPeople } from './people.js';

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
  /** The clone does not have the whole history, and what is missing can have the good version. */
  | { do: 'get-history' }
  | { do: 'restore'; from: 'commit'; commit: string }
  /** From what was added with git add. */
  | { do: 'restore'; from: 'added' }
  /** Git never had it good. If it is added it has to leave there too, and what commits have of it can be looked at. */
  | { do: 'take-out'; added: boolean; inCommits: boolean }
);

type Source = { from: 'now' } | { from: 'commit'; commit: string } | { from: 'added' };
/** What a file has now, or had. With no people when it is a record of another kind. */
type Version = Source & { people?: OfPeople; said: string };
interface InGit {
  why?: readonly string[];
  whole: boolean;
  /** The ones that can be read as this change, the first one that git had first. */
  versions: Version[];
  hasNewer: boolean;
  added: boolean;
  inCommits: boolean;
}

/** One thing to do for each file that stops the commands, in the order of the files. Git is asked only for what may be wrong. */
export async function waysOut({ store, history }: { store: Store; history: History }): Promise<WayOut[]> {
  const { records, notRead, changeFiles, people } = await readRecorded(store);
  const byChange = peopleByChange(records);
  const now = new Map(records.map((one) => [one.file, versionOf(one.file, one.record, { from: 'now' })]));
  const because = new Map(notRead.map((one) => [one.file, one.because]));
  const changeOf = new Map([...[...changeFiles].map(([change, file]) => [file, change] as const), ...records.map(({ file, record }) => [file, record.id] as const)]);
  const ways = new Map<string, WayOut>();

  const inGit = new Map<string, InGit>();
  async function gitOf(file: string): Promise<InGit> {
    const known = inGit.get(file) ?? (await whatGitHas(history, file));
    inGit.set(file, known);
    return known;
  }

  async function* versionsOf(file: string, gitFirst: boolean): AsyncGenerator<Version> {
    const asItIs = now.get(file);
    if (asItIs !== undefined && !gitFirst) yield asItIs;
    for (const version of (await gitOf(file)).versions) {
      if (version.said !== asItIs?.said) yield version;
      else if (gitFirst) yield asItIs;
    }
    if (asItIs !== undefined && gitFirst) yield asItIs;
  }

  /** The files of a change: those that can be read or, when there are none, the one that cannot. */
  function filesOf(change: string): string[] {
    const files = (byChange.get(change) ?? []).map(({ file }) => file);
    const notThere = changeFiles.get(change);
    return files.length > 0 || notThere === undefined ? files : [notThere];
  }

  /** Whether a version is what its change left, by the good version of those before it, and not by what they have now. */
  async function isGood({ people: its }: Version, gitFirst = false): Promise<boolean> {
    if (its === undefined) return true;
    const before: OfPeople[] = [];
    let isKnown = true;
    for (const file of its.after.flatMap((change) => (filesOf(change).length > 0 ? filesOf(change) : [undefined]))) {
      const version = file === undefined ? undefined : await goodOf(file, gitFirst);
      if (version === undefined) isKnown = false;
      else if (version.people === undefined) return false;
      else before.push(version.people);
    }
    // Without one of them nobody knows what the list was.
    if (!isKnown) return true;
    const { tooMany, lacks } = notWhatItLeft(its, before);
    return tooMany.length + lacks.length === 0;
  }

  // While it is being looked for it is not known, so what goes round in a ring ends.
  const good = new Map<string, Version | undefined>();
  async function goodOf(file: string, gitFirst = false): Promise<Version | undefined> {
    if (!gitFirst && good.has(file)) return good.get(file);
    if (!gitFirst) good.set(file, undefined);
    for await (const version of versionsOf(file, gitFirst)) {
      if (!(await isGood(version))) continue;
      if (!gitFirst) good.set(file, version);
      return version;
    }
    return undefined;
  }

  async function setWay(file: string, version: Version | undefined): Promise<void> {
    if (version?.from === 'now' || ways.has(file)) return;
    ways.set(file, { file, ...(await wayTo(version, because.get(file), () => gitOf(file))) });
  }

  /** A last record, and those right before it: what one of them has is good or not by the others. */
  async function mendLast(file: string): Promise<void> {
    // Second, with those before it as git had them first: all that is compared in one of them may have been changed.
    for (const gitFirst of [false, true]) {
      for await (const version of versionsOf(file, false)) {
        if (!(await isGood(version, gitFirst))) continue;
        await setWay(file, version);
        await mendBefore(version, gitFirst);
        return;
      }
    }
    await setWay(file, undefined);
    const asItIs = now.get(file);
    if (asItIs !== undefined) await mendBefore(asItIs, false);
  }

  async function mendBefore({ people: its }: Version, gitFirst: boolean): Promise<void> {
    for (const file of (its?.after ?? []).flatMap(filesOf)) await setWay(file, await goodOf(file, gitFirst));
  }

  /** The ones of a ring that git has out of it. Only when it has none, all of them. */
  async function mendRing(files: readonly string[]): Promise<void> {
    const out: [string, Version][] = [];
    for (const file of files) {
      for (const version of (await gitOf(file)).versions) {
        if (comesAfterItself(changeOf.get(file) ?? '', version.people?.after ?? [], byChange) || !(await isGood(version))) continue;
        out.push([file, version]);
        break;
      }
    }
    for (const [file, version] of out) await setWay(file, version);
    if (out.length === 0) for (const file of files) await setWay(file, undefined);
  }

  const cannotBeRead = [...because.keys()];
  for (const file of cannotBeRead) {
    // What needs no git is said without asking it.
    if (because.get(file) !== undefined) await setWay(file, undefined);
  }
  const stops = new Set(people.wrong.map(({ file }) => file));
  const inRing = [...byChange].filter(([change, its]) => its.some(({ file, after }) => stops.has(file) && comesAfterItself(change, after, byChange)));
  await mendRing(inRing.flatMap(([, its]) => its.map(({ file }) => file)));
  for (const file of people.last.flatMap(filesOf)) {
    const before = (now.get(file)?.people?.after ?? []).flatMap(filesOf);
    if ([file, ...before].some((one) => stops.has(one) || because.has(one))) await mendLast(file);
  }
  const comesBefore = new Set([...byChange.values()].flat().flatMap(({ after }) => after));
  for (const file of cannotBeRead) {
    if (ways.has(file)) continue;
    if (comesBefore.has(changeOf.get(file) ?? '')) await setWay(file, await goodOf(file));
    else await mendLast(file);
  }
  return sortIds(ways.keys()).flatMap((file) => ways.get(file) ?? []);
}

async function wayTo(version: Version | undefined, because: 'newer' | 'not-opened' | undefined, gitOf: () => Promise<InGit>): Promise<DistributedOmit<WayOut, 'file'>> {
  if (because === 'newer') return { do: 'update' };
  if (because === 'not-opened') return { do: 'let-open' };
  const { why, whole, hasNewer, added, inCommits } = await gitOf();
  if (why !== undefined) return { do: 'mend-git', why };
  if (!whole) return { do: 'get-history' };
  if (version?.from === 'commit') return { do: 'restore', from: 'commit', commit: version.commit };
  if (version?.from === 'added') return { do: 'restore', from: 'added' };
  // That one may be good, and this version cannot tell.
  return hasNewer ? { do: 'update' } : { do: 'take-out', added, inCommits };
}

type DistributedOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

async function whatGitHas(history: History, file: string): Promise<InGit> {
  let its: FileHistory;
  try {
    its = (await history.of(file)) ?? { whole: true, versions: [] };
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    return { why: [error.message, ...error.problems], whole: true, versions: [], hasNewer: false, added: false, inCommits: false };
  }
  const { whole, versions, added } = its;
  const all = [
    ...versions.map(({ commit, text }) => ({ text, source: { from: 'commit', commit } as const })),
    ...(added === undefined ? [] : [{ text: added.text, source: { from: 'added' } as const }]),
  ];
  return {
    whole,
    versions: all.flatMap(({ text, source }) => {
      const read = text === undefined ? undefined : parseDocument('changeRecord', text);
      return read?.ok === true && isOfThisFile(file, read.value) ? [versionOf(file, read.value, source)] : [];
    }),
    hasNewer: all.some(({ text }) => text !== undefined && isOfNewerVersion(text)),
    added: added !== undefined,
    inCommits: versions.length > 0,
  };
}

function versionOf(file: string, record: ChangeRecord, source: Source): Version {
  const people = whatItSaysOfPeople({ file, record });
  return { ...source, ...(people !== undefined && { people }), said: JSON.stringify(record) };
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
