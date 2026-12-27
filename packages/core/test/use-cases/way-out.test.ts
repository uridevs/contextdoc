import { beforeEach, describe, expect, it } from 'vitest';
import { CommandError, createMemoryStore, initStore, waysOut, type FileHistory, type Store, type StoreFile, type WayOut } from '../../src/index.js';
import { peopleRecord, type PeopleRecordCase } from '../../src/testing/index.js';

// ADR-0024, "What is missing, and what cannot be read": how to put back the good one from git. Which version is good is
// looked at here; what the real git has, in the tests of the command line.

const [ada, bob, marta, pedro] = ['Ada Example', 'Bob Example', 'Marta Example', 'Pedro Example'];
const keyOf = (id: string): string => `2026-12-17-chg-${id.padStart(8, '0')}`;
const fileOf = (id: string): string => `changes/${keyOf(id)}.yaml`;
const textOf = (one: PeopleRecordCase): string => peopleRecord(one).text;

let store: Store;
let instead: Map<string, StoreFile>;
let git: Map<string, FileHistory>;
let asked: string[];

beforeEach(async () => {
  const memory = createMemoryStore();
  instead = new Map();
  git = new Map();
  asked = [];
  store = {
    ...memory,
    files: async (kind) => (await memory.files(kind)).map((file) => (kind === 'change' ? instead.get(file.name) : undefined) ?? file),
  };
  await initStore(store, { project: 'sample-app' });
});

const none: FileHistory = { whole: true, versions: [] };
const committed = (...texts: string[]): FileHistory => ({ whole: true, versions: texts.map((text, index) => ({ commit: `c${String(index + 1)}`, text })) });
const ways = (): Promise<WayOut[]> =>
  waysOut({
    store,
    history: {
      of: (file) => {
        asked.push(file);
        return Promise.resolve(git.get(file) ?? none);
      },
    },
  });
const now = (id: string, text: string): Promise<void> => store.write('change', keyOf(id), text);

/** A record that is in a commit as it was made. */
async function made(one: PeopleRecordCase): Promise<string> {
  const text = textOf(one);
  await now(one.id, text);
  git.set(fileOf(one.id), committed(text));
  return text;
}

const fromCommit = (id: string, commit = 'c1'): WayOut => ({ file: fileOf(id), do: 'restore', from: 'commit', commit });
const first = { id: 'a1', list: [ada] };
const second = { id: 'a2', after: ['a1'], list: [ada, pedro], add: [pedro] };
const third = { id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [marta] };
const without = (text: string, name: string): string => text.replace(`      - ${name}\n`, '');

describe('the way out of a file that stops the commands', () => {
  it('is none, and git is not asked, while nothing stops them', async () => {
    await made(first);
    await made(second);
    expect(await ways()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('is only of the file that was changed, with the others as they are', async () => {
    await made(first);
    await now('a2', without(await made(second), ada));
    expect(await ways()).toEqual([fromCommit('a2')]);
  });

  it('is the version that was mended, and not the one that added it wrong', async () => {
    await made(first);
    const good = textOf(second);
    git.set(fileOf('a2'), committed(without(good, ada), good));
    await now('a2', without(good, pedro));
    expect(await ways()).toEqual([fromCommit('a2', 'c2')]);
  });

  it('is of the one before, when that is the one that was changed', async () => {
    await made(first);
    const good = await made(second);
    await made(third);
    await now('a2', without(good, ada));
    expect(await ways()).toEqual([fromCommit('a2')]);
  });

  it.each([
    ['its list', (text: string) => without(text, ada)],
    ['all of it', () => 'nothing'],
  ])('is of each one when a last record and one of its after were both changed: %s', async (_what, spoil) => {
    await made(first);
    const [before, last] = [await made(second), await made(third)];
    await now('a2', spoil(before));
    await now('a3', without(last, marta));
    expect(await ways()).toEqual([fromCommit('a2'), fromCommit('a3')]);
  });

  it('is of the last one and of the first one, and says nothing of a good one between them', async () => {
    const text = await made(first);
    await made(second);
    const last = await made(third);
    await now('a1', without(text, ada).replace('list:\n', `list:\n      - ${bob}\n`));
    await now('a3', without(last, marta));
    expect(await ways()).toEqual([fromCommit('a3')]);
  });

  it('is of the one before when it was changed in all that is compared, and the last one is as it was', async () => {
    await made(first);
    const good = await made(second);
    await made(third);
    await now('a2', good.replaceAll(pedro, 'Petra Example'));
    expect(await ways()).toEqual([fromCommit('a2')]);
  });

  it('is never to take out one that git has good, also when the one before never was', async () => {
    await made(first);
    const wrong = without(textOf(second), ada);
    await now('a2', wrong);
    git.set(fileOf('a2'), committed(wrong));
    await made(third);
    expect(await ways()).toEqual([{ file: fileOf('a2'), do: 'take-out', added: false, inCommits: true }]);
  });

  it('is of the one that closed the ring, and not of the others in it', async () => {
    const good = await made(first);
    await made(second);
    await now('a1', good.replace('    list:', '    after:\n      - chg-000000a2\n    list:'));
    expect(await ways()).toEqual([fromCommit('a1')]);
  });

  it('is to take out what is in a ring only when git has none of them good', async () => {
    const itself = textOf({ id: 'a1', after: ['a1'], list: [ada] });
    await now('a1', itself);
    git.set(fileOf('a1'), { ...none, added: { text: itself } });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'take-out', added: true, inCommits: false }]);
  });

  it('is what was added when no commit has a good one', async () => {
    const good = textOf(first);
    git.set(fileOf('a1'), { ...committed('nothing'), added: { text: good } });
    await now('a1', '');
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'restore', from: 'added' }]);
  });

  it('is a version of a record of any kind, but not one of another change', async () => {
    const link = textOf(first).replace(/delta:[^]*status/, 'delta: []\nstatus');
    git.set(fileOf('a1'), committed(textOf({ id: 'a9', list: [ada] }), link));
    await now('a1', '');
    expect(await ways()).toEqual([fromCommit('a1', 'c2')]);
  });

  it('is a version of the same change, whatever day the name of the file has', async () => {
    const [good, other] = [textOf(first), `changes/${keyOf('a1').replace('-17-', '-18-')}.yaml`];
    git.set(other, committed(textOf({ id: 'a9', list: [ada] }), good));
    for (const spoiled of ['', without(good, ada)]) {
      await store.write('change', keyOf('a1').replace('-17-', '-18-'), spoiled);
      expect(await ways()).toEqual([{ file: other, do: 'restore', from: 'commit', commit: 'c2' }]);
    }
    git.set(other, { ...none, added: { text: good } });
    expect(await ways()).toEqual([{ file: other, do: 'restore', from: 'added' }]);
  });

  it('is to get the whole history first, whatever the part that is there has', async () => {
    await now('a1', without(await made(first), ada));
    git.set(fileOf('a1'), { ...committed(textOf(first)), whole: false });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'get-history' }]);
  });

  it('is to update when it is of a newer version, and git is not asked', async () => {
    await now('a1', textOf(first).replace('contextdoc: 1', 'contextdoc: 2'));
    await now('a2', `${textOf({ id: 'a2', list: [ada] })}lost: []\n`);
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'update' }, { file: fileOf('a2'), do: 'update' }]);
    expect(asked).toEqual([]);
  });

  it('is to update, and not to take it out, when git has it only as a newer version left it', async () => {
    git.set(fileOf('a1'), committed(textOf(first).replace('contextdoc: 1', 'contextdoc: 2')));
    await now('a1', '');
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'update' }]);
  });

  it('is to let it be opened when it cannot be, whatever git has', async () => {
    await made(first);
    instead.set(`${keyOf('a1')}.yaml`, { name: `${keyOf('a1')}.yaml`, ok: false, notOpened: true, problem: 'cannot be opened: there is no permission to read it. Give that permission back' });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'let-open' }]);
  });

  it('is to mend git when it cannot be read, and never to take the file out', async () => {
    await now('a1', '');
    const history = { of: () => Promise.reject(new CommandError('cannot read git: the git command was not found. Install git, or add it to PATH')) };
    expect(await waysOut({ store, history })).toEqual([
      { file: fileOf('a1'), do: 'mend-git', why: ['cannot read git: the git command was not found. Install git, or add it to PATH'] },
    ]);
  });

  it('is to take it out when the store is in no repository', async () => {
    await now('a1', '');
    expect(await waysOut({ store, history: { of: () => Promise.resolve(undefined) } })).toEqual([{ file: fileOf('a1'), do: 'take-out', added: false, inCommits: false }]);
  });

  it('ends in a history with many branches that were joined', async () => {
    await made({ id: '100', list: [ada] });
    let before = ['100'];
    for (let n = 101; n < 160; n += 2) {
      const both = [String(n), String(n + 1)];
      for (const id of both) await made({ id, after: before, list: [ada], add: [ada] });
      before = both;
    }
    const last = { id: '200', after: before, list: [ada, pedro], add: [pedro] };
    await now('200', without(await made(last), ada));
    expect(await ways()).toEqual([fromCommit('200')]);
    expect(asked).toEqual([fileOf('200')]);
  });
});
