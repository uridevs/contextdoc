import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { lintStore, readRecorded, waysOut } from '@contextdoc/core';
import { peopleRecord, type PeopleRecordCase } from '@contextdoc/core/testing';
import { createDirectoryStore } from '@contextdoc/store-fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemEnvironment } from '../src/index.js';
import { expectOwnRepository } from './own-repository.js';

// Stores made at random, always the same ones, with the real git: whatever is spoiled in them, a person who does what is said, and knows
// which version is good, ends with nothing wrong, and is never told to take out what git has. Each case that is known by its name is in
// way-out.test.ts, here and in the core.

const run = promisify(execFile);
let folder: string;
beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-way-out-random-')));
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

const names = ['Ada', 'Bob', 'Marta', 'Pedro'] as const;
const sorted = (list: readonly string[]): string[] => [...new Set(list)].sort();

interface Random {
  below: (limit: number) => number;
  oneOf: <T>(all: readonly T[]) => T;
}
function randomFrom(seed: number): Random {
  let state = seed;
  const below = (limit: number): number => {
    state = (state * 48271) % 2147483647;
    return Math.floor((state / 2147483647) * limit);
  };
  return { below, oneOf: (all) => all[below(all.length)] as (typeof all)[number] };
}

type Case = Required<Pick<PeopleRecordCase, 'id' | 'list' | 'add' | 'remove' | 'after'>>;
/** From 2 to 6 records, each one after one or two of the others, with the list that its change left. */
function goodRecords({ below, oneOf }: Random): Case[] {
  const all: Case[] = [];
  for (let size = 2 + below(5); all.length < size; ) {
    const before = all.length === 0 ? [] : [...new Set([below(4) === 0 ? oneOf(all) : (all.at(-1) as Case), ...(below(3) === 0 ? [oneOf(all)] : [])])];
    const inAll = names.filter((name) => before.length > 0 && before.every(({ list }) => list.includes(name)));
    const adds = inAll.length < 2 || below(2) === 0;
    const add = adds ? [oneOf(names)].filter((name) => !(inAll as string[]).includes(name)) : [];
    const remove = adds ? [] : [oneOf(inAll)];
    all.push({ id: String(all.length + 1), after: before.map(({ id }) => id), add, remove, list: sorted([...inAll, ...add]).filter((name) => !(remove as string[]).includes(name)) });
  }
  return all;
}

const textOf = (one: Case): string => peopleRecord(one).text;
const spoiledIn = ({ below, oneOf }: Random, one: Case, size: number): string => {
  const more = sorted([...one.list, oneOf(names)]);
  return oneOf([
    () => '',
    () => 'a: [',
    () => textOf({ ...one, list: more }),
    () => textOf({ ...one, list: more, add: sorted([...one.add, ...more.filter((name) => !one.list.includes(name))]) }),
    () => textOf({ ...one, list: ['Eve'], add: ['Eve'] }),
    () => textOf({ ...one, after: sorted([...one.after, String(1 + below(size))]) }),
  ])();
};

/** Does what it is told until nothing stops the commands, and gives how many rounds it took and what is still wrong. */
async function mendAtRandom(seed: number, isOneNeverGood: boolean): Promise<{ rounds: number; lint: string[] }> {
  const random = randomFrom(seed);
  const { below, oneOf } = random;
  const root = join(folder, String(seed));
  const dir = join(root, '.contextdoc');
  await mkdir(join(dir, 'changes'), { recursive: true });
  const env = {
    ...process.env,
    ...{ GIT_CONFIG_GLOBAL: join(folder, 'no-such-config'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: folder },
    ...{ GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.com' },
  };
  // Without holding the others: on Windows git takes some 90 ms each time, and here it is run two thousand times.
  const git = async (...args: string[]): Promise<string> => (await run('git', args, { cwd: root, env })).stdout.trim();
  await git('init', '--quiet', '--initial-branch=main', '--template=');
  expectOwnRepository(await git('rev-parse', '--show-toplevel'), root);
  const commit = async (): Promise<string> => {
    await git('add', '--all');
    await git('commit', '--quiet', '--allow-empty', '--message', 'Change');
    return await git('rev-parse', 'HEAD');
  };

  const records = goodRecords(random);
  const fileOf = ({ id }: Case): string => `changes/${peopleRecord({ id, list: ['Ada'] }).name}.yaml`;
  const never = isOneNeverGood ? oneOf(records) : undefined;
  const firstOf = (one: Case): string => (one === never ? oneOf(['', 'a: [', textOf({ ...one, list: sorted([...one.list, 'Zoe']) })]) : textOf(one));
  await writeFile(join(dir, 'contextdoc.yaml'), 'contextdoc: 1\nproject: sample-app\n');
  const start = await commit();
  if (below(3) === 0) {
    // Each one in a branch that starts where those before it are joined, and then all of them.
    const at = new Map<string, string>();
    for (const one of records) {
      const [first = start, ...others] = one.after.flatMap((id) => at.get(id) ?? []);
      await git('checkout', '--quiet', '--detach', first);
      for (const other of others) await git('merge', '--quiet', '--no-ff', '--message', 'Join', other);
      await mkdir(join(dir, 'changes'), { recursive: true });
      await writeFile(join(dir, fileOf(one)), firstOf(one));
      at.set(one.id, await commit());
    }
    await git('checkout', '--quiet', 'main');
    for (const its of at.values()) await git('merge', '--quiet', '--no-ff', '--message', 'Join', its);
  } else {
    for (const one of records) await writeFile(join(dir, fileOf(one)), firstOf(one));
    await commit();
  }

  for (let times = 1 + below(3); times > 0; times -= 1) {
    const one = oneOf(records);
    // With another content that can be good alone, nobody could tell that one from the others.
    await writeFile(join(dir, fileOf(one)), one === never ? oneOf(['', 'a: [']) : spoiledIn(random, one, records.length));
    await oneOf([() => undefined, () => git('add', '--all'), commit])();
  }

  const store = createDirectoryStore(dir);
  const goodOf = new Map(records.filter((one) => one !== never).map((one) => [fileOf(one), textOf(one)]));
  /** Gives whether the file was not already good. Of one that never was good, no version does, and it is taken out. */
  const putBack = async (file: string): Promise<boolean> => {
    const good = goodOf.get(file);
    if (good !== undefined && (await readFile(join(dir, file), 'utf8')) === good) return false;
    await (good === undefined ? rm(join(dir, file)) : writeFile(join(dir, file), good));
    return true;
  };
  let rounds = 0;
  for (; ; rounds += 1) {
    const { notRead, people } = await readRecorded(store);
    if (notRead.length + people.wrong.length === 0) break;
    expect({ seed, rounds }).not.toEqual({ seed, rounds: 8 });
    const before = await everything(root);
    const ways = await waysOut({ store, history: systemEnvironment(root, env).git.history(dir) });
    expect(await everything(root)).toEqual(before);
    expect(ways.map(({ file }) => file)).toEqual([...new Set([...notRead, ...people.wrong].map(({ file }) => file))].sort());
    let isChanged = false;
    for (const way of ways) {
      if (way.do !== 'choose') throw new Error(`${String(seed)}: ${way.do} ${way.file}`);
      if (await putBack(way.file)) isChanged = true;
      // When the one that is named was good, the changed one is one of those that it comes after.
      else for (const file of way.before) if (await putBack(file)) isChanged = true;
    }
    expect({ seed, isChanged }).toEqual({ seed, isChanged: true });
  }
  const lint = (await lintStore(store)).map(({ problem }) => problem).filter((problem) => !problem.includes('do not say the same'));
  return { rounds, lint };
}

/** Every file but the objects of git: also the index. */
async function everything(at: string): Promise<Record<string, string>> {
  const all: Record<string, string> = {};
  for (const entry of await readdir(at, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !path.includes(join('.git', 'objects'))) all[path] = await readFile(path, 'latin1');
  }
  return all;
}

const seeds = (from: number): number[] => Array.from({ length: 10 }, (_, index) => from + index * 7919);

describe.concurrent('the way out of what is spoiled at random', () => {
  it.each([1, 2, 3, 4, 5, 6])('ends with nothing wrong, when git has all of them good: part %i', async (part) => {
    for (const seed of seeds(part * 1_000_003)) {
      const { rounds, lint } = await mendAtRandom(seed, false);
      expect({ seed, lint }).toEqual({ seed, lint: [] });
      expect(rounds).toBeLessThanOrEqual(3);
    }
  }, 180_000);

  it.each([1, 2, 3])('ends too when one of them was never good: part %i', async (part) => {
    for (const seed of seeds(part * 2_000_003)) expect((await mendAtRandom(seed, true)).rounds).toBeLessThanOrEqual(4);
  }, 180_000);
});
