import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintStore, readRecorded, waysOut } from '@contextdoc/core';
import { peopleRecord, type PeopleRecordCase } from '@contextdoc/core/testing';
import { createDirectoryStore } from '@contextdoc/store-fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemEnvironment } from '../src/index.js';

// Stores made at random, always the same ones, with the real git: whatever is spoiled in them, what git has good is put back and is
// never taken out. Each case that is known by its name is in way-out.test.ts, here and in the core.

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

/** Does what it is told until nothing stops the commands, and gives how many rounds it took and what each file was told. */
async function mendAtRandom(seed: number, isOneNeverGood: boolean): Promise<{ rounds: number; told: string[]; lint: string[]; never: string | undefined }> {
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
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--quiet', '--initial-branch=main', '--template=');
  expect(git('rev-parse', '--show-toplevel')).toBe(root);
  const commit = (): string => {
    git('add', '--all');
    git('commit', '--quiet', '--allow-empty', '--message', 'Change');
    return git('rev-parse', 'HEAD');
  };

  const records = goodRecords(random);
  const fileOf = ({ id }: Case): string => `changes/${peopleRecord({ id, list: ['Ada'] }).name}.yaml`;
  const never = isOneNeverGood ? oneOf(records) : undefined;
  const firstOf = (one: Case): string => (one === never ? oneOf(['', 'a: [', textOf({ ...one, list: sorted([...one.list, 'Zoe']) })]) : textOf(one));
  await writeFile(join(dir, 'contextdoc.yaml'), 'contextdoc: 1\nproject: sample-app\n');
  const start = commit();
  if (below(3) === 0) {
    // Each one in a branch that starts where those before it are joined, and then all of them.
    const at = new Map<string, string>();
    for (const one of records) {
      const [first = start, ...others] = one.after.flatMap((id) => at.get(id) ?? []);
      git('checkout', '--quiet', '--detach', first);
      for (const other of others) git('merge', '--quiet', '--no-ff', '--message', 'Join', other);
      await mkdir(join(dir, 'changes'), { recursive: true });
      await writeFile(join(dir, fileOf(one)), firstOf(one));
      at.set(one.id, commit());
    }
    git('checkout', '--quiet', 'main');
    for (const its of at.values()) git('merge', '--quiet', '--no-ff', '--message', 'Join', its);
  } else {
    for (const one of records) await writeFile(join(dir, fileOf(one)), firstOf(one));
    commit();
  }

  for (let times = 1 + below(3); times > 0; times -= 1) {
    const one = oneOf(records);
    // With another content that can be good alone, nobody could tell that one from the others.
    await writeFile(join(dir, fileOf(one)), one === never ? oneOf(['', 'a: [']) : spoiledIn(random, one, records.length));
    oneOf([() => undefined, () => git('add', '--all'), commit])();
  }

  const store = createDirectoryStore(dir);
  const toMend = async (): Promise<number> => {
    const { notRead, people } = await readRecorded(store);
    return notRead.length + people.wrong.length;
  };
  const told: string[] = [];
  let rounds = 0;
  for (; rounds < 4 && (await toMend()) > 0; rounds += 1) {
    const before = await everything(root);
    const ways = await waysOut({ store, history: systemEnvironment(root, env).git.history(dir) });
    expect(await everything(root)).toEqual(before);
    for (const way of ways) {
      told.push(`${way.do} ${way.file}`);
      if (way.do === 'take-out') await rm(join(dir, way.file));
      if (way.do === 'restore') git('restore', ...(way.from === 'commit' ? [`--source=${way.commit}`, '--staged'] : []), '--worktree', '--', `:(top,literal).contextdoc/${way.file}`);
    }
  }
  expect(await toMend()).toBe(0);
  const lint = (await lintStore(store)).map(({ problem }) => problem).filter((problem) => !problem.includes('do not say the same'));
  return { rounds, told, lint, never: never && fileOf(never) };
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
  it.each([1, 2, 3, 4, 5, 6])('puts back what git has good, and lint ends well: part %i', async (part) => {
    for (const seed of seeds(part * 1_000_003)) {
      const { rounds, told, lint } = await mendAtRandom(seed, false);
      expect({ seed, others: told.filter((one) => !one.startsWith('restore ')), lint }).toEqual({ seed, others: [], lint: [] });
      expect(rounds).toBeLessThanOrEqual(3);
    }
  }, 60_000);

  it.each([1, 2, 3])('takes out only the one that git never had good: part %i', async (part) => {
    for (const seed of seeds(part * 2_000_003)) {
      const { rounds, told, never } = await mendAtRandom(seed, true);
      expect({ seed, others: told.filter((one) => !one.startsWith('restore ') && one !== `take-out ${String(never)}`) }).toEqual({ seed, others: [] });
      expect(rounds).toBeLessThanOrEqual(3);
    }
  }, 60_000);
});
