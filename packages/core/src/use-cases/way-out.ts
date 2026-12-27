import type { FileHistory, History } from '../ports/history.js';
import { sortIds, storeLayout, type Store } from '../ports/store.js';
import { CommandError } from './command-error.js';
import { readRecorded, toMendFirst } from './lint.js';
import { whatItSaysOfPeople } from './people.js';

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
  /**
   * Git has versions of it, and a person chooses: nothing here says which one is good. The change is the one to look for. Added is only
   * for a version that git add left, that no commit has and that is not what the file has now. Merging is while a merge is not finished.
   */
  | { do: 'choose'; change?: string; inCommits: boolean; merging?: true; added: boolean; before: readonly string[] }
  /** Git has no version of it but, at most, the one that is there now, added. What it holds would be lost: a record of the list can be made again, and any other one cannot. */
  | { do: 'take-out'; holds: 'nothing' | 'list' | 'other'; before: readonly string[] }
);
// Before are the files of the records that it comes after, when it can be read: the changed one can be one of them, and this one be good.

/** One thing to do for each file that stops the commands, in the order of the files. Git is asked only for what may be wrong. */
export async function waysOut({ store, history }: { store: Store; history: History }): Promise<WayOut[]> {
  const recorded = await readRecorded(store);
  const { records, notRead, changeFiles } = recorded;
  const because = new Map(notRead.map((one) => [one.file, one.because]));
  const ways: WayOut[] = [];
  for (const file of sortIds(new Set(toMendFirst(recorded).map((one) => one.file)))) ways.push({ file, ...(await wayTo(file)) });
  return ways;

  async function wayTo(file: string): Promise<DistributedOmit<WayOut, 'file'>> {
    if (because.get(file) === 'newer') return { do: 'update' };
    if (because.get(file) === 'not-opened') return { do: 'let-open' };
    let its: FileHistory;
    try {
      its = (await history.of(file)) ?? { whole: true, inCommits: [] };
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      return { do: 'mend-git', why: [error.message, ...error.problems] };
    }
    if (!its.whole) return { do: 'get-history', ...(its.noRemote === true && { noRemote: true }) };
    const kept = records.find((one) => one.file === file);
    const change = changeAnywhereIn(file) ?? kept?.record.id;
    const after = kept === undefined ? [] : (whatItSaysOfPeople(kept)?.after ?? []);
    const before = sortIds(new Set(after.flatMap((one) => changeFiles.get(one) ?? []))).filter((one) => one !== file);
    const versions = its.inCommits.filter(({ path }) => canBe(file, change, path));
    const added = its.added !== undefined && !versions.some(({ id }) => id === its.added);
    if (versions.length > 0 || added) return { do: 'choose', ...(change !== undefined && { change }), inCommits: versions.length > 0, ...(its.merging === true && { merging: true }), added, before };
    return { do: 'take-out', holds: await whatItHolds(file), before };
  }

  /** Itself, its change in another file or, when nothing says its change, a record that is no longer here. */
  function canBe(file: string, change: string | undefined, path: string): boolean {
    const one = changeAnywhereIn(path);
    return `/${path}`.endsWith(`/${file}`) || (one !== undefined && (change === undefined ? !changeFiles.has(one) : one === change));
  }

  async function whatItHolds(file: string): Promise<'nothing' | 'list' | 'other'> {
    const here = (await store.files('change')).find(({ name }) => `${storeLayout.change.folder}/${name}` === file);
    if (here === undefined || (here.ok && here.text.trim() === '')) return 'nothing';
    // One that is not text can be anything.
    return here.ok && isOfTheList(here.text) ? 'list' : 'other';
  }
}

/** What a record that cannot be read is of: it is of the list when all that it can be seen to do is that. */
function isOfTheList(text: string): boolean {
  const operations = [...text.matchAll(/^[\s-]*op:\s*["']?([\w-]*)/gm)];
  return operations.length > 0 && operations.every(([, name]) => name === 'people');
}

type DistributedOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The change that the name of a record says, when it is written as the tool writes it: <date>-<id>, the layout of docs/architecture.md. */
export function changeInName(file: string): string | undefined {
  return /^changes\/\d{4}-\d\d-\d\d-(chg-[0-9a-z]{8})\.yaml$/.exec(file)?.[1];
}

/** The change that a path has in the name of its file, however the rest of it is written. */
function changeAnywhereIn(path: string): string | undefined {
  return /chg-[0-9a-z]{8}(?=[^/]*$)/.exec(path)?.[0];
}
