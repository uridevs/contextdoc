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
/** The other files of the repository that commits have, now or before. */
let elsewhere: string[];

beforeEach(async () => {
  const memory = createMemoryStore();
  instead = new Map();
  git = new Map();
  asked = [];
  elsewhere = [];
  store = {
    ...memory,
    files: async (kind) => (await memory.files(kind)).map((file) => (kind === 'change' ? instead.get(file.name) : undefined) ?? file),
  };
  await initStore(store, { project: 'sample-app' });
});

const none: FileHistory = { whole: true, versions: [] };
/** With the first one that git had first. */
const committed = (...texts: string[]): FileHistory => ({ whole: true, versions: texts.map((text, index) => ({ commit: `c${String(index + 1)}`, text })).reverse() });
const ways = (): Promise<WayOut[]> =>
  waysOut({
    store,
    history: {
      of: (file) => {
        asked.push(file);
        return Promise.resolve(git.get(file) ?? none);
      },
      elsewhere: () => Promise.resolve(elsewhere),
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
type TakeOut = Extract<WayOut, { do: 'take-out' }>;
const takeOut = (id: string, how: Partial<TakeOut> = {}): WayOut => ({ file: fileOf(id), do: 'take-out', added: false, inCommits: false, holds: 'nothing', isOnlyCopy: false, ...how });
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
    expect(await ways()).toEqual([takeOut('a2', { inCommits: true, holds: 'list' })]);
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
    expect(await ways()).toEqual([takeOut('a1', { added: true, holds: 'list', isOnlyCopy: true })]);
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
    git.set(fileOf('a1'), { ...committed(textOf(first)), whole: false, noRemote: true });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'get-history', noRemote: true }]);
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
    const history = { of: () => Promise.reject(new CommandError('cannot read git: the git command was not found. Install git, or add it to PATH')), elsewhere: () => Promise.resolve([]) };
    expect(await waysOut({ store, history })).toEqual([
      { file: fileOf('a1'), do: 'mend-git', why: ['cannot read git: the git command was not found. Install git, or add it to PATH'] },
    ]);
  });

  it('is to take it out when the store is in no repository', async () => {
    await now('a1', '');
    expect(await waysOut({ store, history: { of: () => Promise.resolve(undefined), elsewhere: () => Promise.resolve([]) } })).toEqual([takeOut('a1')]);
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

  describe('is never to take out one that git has good', () => {
    const [dan, eve] = ['Dan Example', 'Eve Example'];
    const one = { id: 'a1', list: [dan] };
    const two = { id: 'a2', after: ['a1'], list: [bob, dan], add: [bob] };
    const three = { id: 'a3', after: ['a2'], list: [dan], add: [], remove: [bob] };
    const withEve = textOf({ ...one, list: [dan, eve] });
    const spoiledTwo = textOf({ ...two, list: [bob, dan, eve] });

    beforeEach(async () => {
      for (const its of [one, two, three]) await made(its);
    });

    it.each<[string, () => Promise<void>, WayOut[]]>([
      ['the first one has one more and the last one is empty', async () => { await now('a1', withEve); await now('a3', ''); }, [fromCommit('a3')]],
      ['the first one has one more and the next one is empty', async () => { await now('a1', withEve); await now('a2', ''); }, [fromCommit('a2')]],
      ['the first one has one more and the next one another list', async () => { await now('a1', withEve); await now('a2', spoiledTwo); }, [fromCommit('a2')]],
      ['the first two are changed to agree, and the last one is as it was', async () => { await now('a1', withEve); await now('a2', textOf({ ...two, list: [bob, dan, eve], add: [bob, eve] })); }, [fromCommit('a2')]],
      ['the first one has one more in a ring', async () => { await now('a1', withEve); await now('a2', textOf({ ...two, after: ['a1', 'a2'] })); }, [fromCommit('a2')]],
    ])('%s', async (_what, spoil, expected) => {
      await spoil();
      expect(await ways()).toEqual(expected);
    });

    it('when the one before it is the one that was changed, and it is the last one', async () => {
      await store.write('change', keyOf('a3'), textOf({ id: 'a3', list: [dan] }));
      git.delete(fileOf('a3'));
      await now('a1', withEve);
      await now('a2', '');
      expect(await ways()).toEqual([fromCommit('a1'), fromCommit('a2')]);
    });

    it('when the one before it was given another name, and then changed', async () => {
      const renamed = `changes/${keyOf('a1').replace('-17-', '-18-')}.yaml`;
      instead.set(`${keyOf('a1')}.yaml`, { name: `${keyOf('a1').replace('-17-', '-18-')}.yaml`, ok: true, text: withEve });
      await now('a3', '');
      git.set(fileOf('a3'), none);
      elsewhere = [`.contextdoc/${fileOf('a1')}`];
      const given = await ways();
      expect(given.find(({ file }) => file === fileOf('a2'))?.do).not.toBe('take-out');
      expect(given.find(({ file }) => file === renamed)?.do).not.toBe('take-out');
    });
  });

  describe('when one was never good in a commit, and was then changed by hand to be good alone', () => {
    const alone = textOf({ id: 'a1', list: [bob] });
    const taken = [takeOut('a1', { inCommits: true, holds: 'list', isOnlyCopy: true })];
    beforeEach(async () => {
      git.set(fileOf('a1'), committed('nothing'));
      await now('a1', alone);
      await made(second);
    });

    it('is to take out that one, and not the one after it that is in a commit', async () => {
      expect(await ways()).toEqual(taken);
      git.set(fileOf('a1'), { ...committed('nothing'), added: { text: alone } });
      expect(await ways()).toEqual([{ ...taken[0], added: true }]);
    });

    it('is also to put back the one after it, when that one was changed too', async () => {
      await now('a2', without(textOf(second), ada));
      expect(await ways()).toEqual([...taken, fromCommit('a2')]);
    });

    it('is also to put back the one after it, when that one was changed to come after itself', async () => {
      await now('a1', textOf({ id: 'a1', list: [ada, bob] }));
      await now('a2', textOf({ ...second, after: ['a1', 'a2'] }));
      expect(await ways()).toEqual([...taken, fromCommit('a2')]);
    });

    it('is to take out only the one that lacks somebody, when there are two', async () => {
      await now('a0', textOf(first).replace('000000a1', '000000a0'));
      await made({ ...second, after: ['a0', 'a1'] });
      expect(await ways()).toEqual(taken);
    });

    it('is to take out the one that closed a ring', async () => {
      await now('a1', textOf({ ...first, after: ['a2'] }));
      git.set(fileOf('a1'), { ...committed('nothing'), added: { text: textOf({ ...first, after: ['a2'] }) } });
      expect(await ways()).toEqual([{ ...taken[0], added: true }]);
    });

    it('is to look at the commits of the one after it, when the changed one is in a commit too', async () => {
      git.set(fileOf('a1'), committed('nothing', alone));
      expect(await ways()).toEqual([{ file: fileOf('a2'), do: 'look', change: 'chg-000000a2', inCommits: true }]);
    });
  });

  it('is to look at what was added, when only that can be good', async () => {
    const alone = textOf({ id: 'a1', list: [bob] });
    git.set(fileOf('a1'), { ...committed('nothing'), added: { text: alone } });
    await now('a1', alone.replace('list:\n', `list:\n      - ${ada}\n`).replace(/ {4}add:[^]*status/, 'status'));
    await made({ ...second, list: [bob, marta, pedro], add: [pedro] });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'look', change: 'chg-000000a1', inCommits: false, added: true }]);
  });

  it('is to look at both, when what was added can be good and git has something else too', async () => {
    git.set(fileOf('a1'), { ...committed('nothing'), added: { text: textOf({ id: 'a1', list: [bob] }) } });
    await now('a1', textOf({ id: 'a1', list: [ada, bob], add: [bob] }));
    await made({ ...second, list: [bob, marta, pedro], add: [pedro] });
    elsewhere = [`.contextdoc/${fileOf('a1')}`];
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'look', change: 'chg-000000a1', inCommits: true, added: true }]);
  });

  it('is to look, and never to take it out, when git has something else in the same file', async () => {
    await now('a1', '');
    elsewhere = [`.contextdoc/${fileOf('a1')}`];
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'look', change: 'chg-000000a1', inCommits: true }]);
    // Of what a name says no change, only that very name.
    await now('a1', textOf(first));
    instead.set(`${keyOf('a2')}.yaml`, { name: 'copy.yaml', ok: true, text: '' });
    await now('a2', '');
    elsewhere = ['.contextdoc/changes/copy.yaml'];
    expect(await ways()).toEqual([{ file: 'changes/copy.yaml', do: 'look', inCommits: true }]);
    elsewhere = ['.contextdoc/changes/another copy.yaml', '.contextdoc/xchanges/copy.yaml'];
    expect(await ways()).toEqual([{ ...takeOut('a2'), file: 'changes/copy.yaml' }]);
  });

  it('is one of the last commit, without asking what else git has', async () => {
    await now('a1', '');
    git.set(fileOf('a1'), committed(textOf(first)));
    const history = { of: () => Promise.resolve(committed(textOf(first))), elsewhere: () => Promise.reject(new CommandError('it was asked')) };
    expect(await waysOut({ store, history })).toEqual([fromCommit('a1')]);
  });

  it('is of each one, when there are more rings than times that one can be changed', async () => {
    const ids = ['1', '2', '3', '4', '5', '6', '7'];
    for (const id of ids) {
      await made({ id: `b${id}`, list: [ada] });
      await made({ id: `c${id}`, after: [`b${id}`], list: [ada], add: [] });
      await now(`b${id}`, textOf({ id: `b${id}`, after: [`c${id}`], list: [ada] }));
    }
    expect(await ways()).toEqual(ids.map((id) => fromCommit(`b${id}`)));
  });

  it('is to take out one that agrees only with a version that was never good either', async () => {
    await made(first);
    const spoiled = textOf({ ...second, list: [bob], add: [bob] });
    git.set(fileOf('a2'), committed(textOf(second), spoiled));
    await now('a2', '');
    git.set(fileOf('a3'), committed('nothing'));
    await now('a3', textOf({ ...third, list: [bob], add: [bob] }));
    expect(await ways()).toEqual([fromCommit('a2'), takeOut('a3', { inCommits: true, holds: 'list', isOnlyCopy: true })]);
  });

  it('is of the one that comes after a record of another kind, also when one of those before it is not there', async () => {
    await now('b1', textOf({ id: 'b1', list: [ada] }).replace(/delta:[^]*status/, 'delta: []\nstatus'));
    await made(first);
    await made(second);
    await now('a2', textOf({ ...second, after: ['b1', 'b2'] }));
    expect(await ways()).toEqual([fromCommit('a2')]);
  });

  it('ends when two files have the same change and one of them is empty', async () => {
    await made(first);
    const good = await made(second);
    const other = keyOf('a2').replace('-17-', '-18-');
    await store.write('change', other, good);
    await now('a2', '');
    await made(third);
    await now('a3', textOf({ ...third, list: [ada, bob, marta, pedro] }));
    expect(await ways()).toEqual([fromCommit('a2'), fromCommit('a3')]);
  });

  it('is to take out the one that comes after itself in every commit', async () => {
    await made({ id: 'a1', after: ['a1'], list: [ada] });
    expect(await ways()).toEqual([takeOut('a1', { inCommits: true, holds: 'list' })]);
  });

  describe('changes the fewest', () => {
    it('and leaves one that agrees with the last one, when two last ones come after the same', async () => {
      const spoiled = { ...second, list: [ada, marta, pedro], add: [marta, pedro] };
      await made(first);
      await made({ id: 'a4', after: ['a2'], list: [ada, bob, pedro], add: [bob] });
      git.set(fileOf('a2'), committed(textOf(second), textOf(spoiled)));
      await now('a2', textOf(spoiled));
      const other = textOf({ id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [] });
      git.set(fileOf('a3'), committed(textOf(third), other));
      await now('a3', other);
      expect(await ways()).toEqual([fromCommit('a2'), fromCommit('a3')]);
    });

    it('and changes again one that was put back for the one before it that is then put back too', async () => {
      const spoiled = textOf({ id: 'a1', list: [bob] });
      git.set(fileOf('a1'), committed(textOf(first), spoiled));
      await now('a1', spoiled);
      git.set(fileOf('a2'), committed(textOf(second), textOf({ ...second, list: [bob, pedro] })));
      await now('a2', '');
      await made({ id: 'a3', after: ['a1'], list: [ada, marta], add: [marta] });
      expect(await ways()).toEqual([fromCommit('a1'), fromCommit('a2')]);
    });

    it('and first those that no commit has as they are', async () => {
      await made({ id: 'a1', list: [ada] });
      await now('a1', textOf({ id: 'a1', list: [ada, bob] }));
      const current = await made({ id: 'a2', list: [ada, bob] });
      git.set(fileOf('a2'), committed(textOf({ id: 'a2', list: [ada] }), current));
      await made({ id: 'a3', after: ['a1', 'a2'], list: [ada], add: [] });
      expect(await ways()).toEqual([fromCommit('a1')]);
    });

    it('and not one that has the same people', async () => {
      await now('a1', (await made({ id: 'a1', list: [ada] })).replace(/intent: .*/, 'intent: Another.'));
      await made({ id: 'a2', list: [ada, bob] });
      await now('a2', textOf({ id: 'a2', list: [bob] }));
      await made({ id: 'a3', after: ['a1', 'a2'], list: [ada], add: [] });
      expect(await ways()).toEqual([fromCommit('a2')]);
    });

    it('and takes the version that agrees with the one before as it is, when a commit has them so', async () => {
      const [other, afterIt] = [textOf({ id: 'a1', list: [ada, marta] }), textOf({ ...second, list: [ada, marta, pedro] })];
      git.set(fileOf('a1'), committed(textOf(first), other));
      git.set(fileOf('a2'), committed(textOf(second), afterIt));
      await now('a1', other);
      await now('a2', '');
      expect(await ways()).toEqual([fromCommit('a2', 'c2')]);
    });

    it('and goes before the newest version, when somebody put back the one before it as it was', async () => {
      git.set(fileOf('a1'), committed(textOf(first), textOf({ id: 'a1', list: [marta] })));
      git.set(fileOf('a2'), committed(textOf(second), textOf({ ...second, list: [marta, pedro] })));
      await now('a1', textOf(first));
      await now('a2', '');
      expect(await ways()).toEqual([fromCommit('a2')]);
    });

    it('and the newest version goes first, when it agrees with the others as they are', async () => {
      const mended = textOf(second).replace(/intent: .*/, 'intent: Mended.');
      await made(first);
      git.set(fileOf('a2'), committed(textOf(second), mended));
      await now('a2', '');
      expect(await ways()).toEqual([fromCommit('a2', 'c2')]);
    });

    it('and in a ring, first the one that no commit has as it is', async () => {
      const current = await made({ id: 'a1', after: ['a2'], list: [ada], add: [] });
      git.set(fileOf('a1'), committed(textOf({ id: 'a1', list: [ada] }), current));
      await made({ id: 'a2', list: [ada] });
      await now('a2', textOf({ id: 'a2', after: ['a1'], list: [ada] }));
      expect(await ways()).toEqual([fromCommit('a2')]);
    });
  });

  it('is of two that cannot be read, each one as the one after it needs it', async () => {
    await made(first);
    git.set(fileOf('a2'), committed(textOf(second), textOf({ ...second, list: [ada, marta, pedro], add: [marta, pedro] })));
    await made({ id: 'a3', after: ['a2'], list: [ada, bob, marta, pedro], add: [bob] });
    await made({ id: 'a4', after: ['a3'], list: [ada, bob, marta], add: [], remove: [pedro] });
    await now('a2', '');
    await now('a3', '');
    expect(await ways()).toEqual([fromCommit('a2', 'c2'), fromCommit('a3')]);
  });

  it('is to put back one of a ring and to take out the other, when git never had that one good', async () => {
    git.set(fileOf('a1'), committed('nothing'));
    await now('a1', textOf({ ...first, after: ['a3'] }));
    for (const one of [second, third]) await made(one);
    await now('a2', textOf({ ...second, after: ['a1', 'a3'] }));
    expect(await ways()).toEqual([takeOut('a1', { inCommits: true, holds: 'list', isOnlyCopy: true }), fromCommit('a2')]);
  });

  it('is to look at the commits of one that is as git has it, when the one before it was changed after it was given another name', async () => {
    const name = `${keyOf('a1').replace('-17-', '-18-')}.yaml`;
    const changed = textOf({ id: 'a1', list: [bob] });
    await now('a1', changed);
    instead.set(`${keyOf('a1')}.yaml`, { name, ok: true, text: changed });
    git.set(`changes/${name}`, committed(changed));
    await made(second);
    elsewhere = [`.contextdoc/${fileOf('a1')}`];
    expect(await ways()).toEqual([{ file: fileOf('a2'), do: 'look', change: 'chg-000000a2', inCommits: true }]);
  });

  it('is of the two that closed a ring together', async () => {
    for (const one of [first, second, third]) await made(one);
    await now('a1', textOf({ ...first, after: ['a3'] }));
    await now('a2', textOf({ ...second, after: ['a1', 'a3'] }));
    expect(await ways()).toEqual([fromCommit('a1'), fromCommit('a2')]);
  });

  it('is of a version that git has, and not of the changed one, when one before it has to be taken out', async () => {
    await made(first);
    const wrong = without(textOf(second), ada);
    await now('a2', wrong);
    git.set(fileOf('a2'), committed(wrong));
    await made(third);
    await now('a3', textOf({ ...third, list: [ada, bob, marta, pedro] }));
    expect(await ways()).toEqual([takeOut('a2', { inCommits: true, holds: 'list' }), fromCommit('a3')]);
  });

  it('is what is wrong with git, when it cannot say what else it has', async () => {
    await now('a1', '');
    const history = { of: () => Promise.resolve(none), elsewhere: () => Promise.reject(new CommandError('cannot read it')) };
    expect(await waysOut({ store, history })).toEqual([{ file: fileOf('a1'), do: 'mend-git', why: ['cannot read it'] }]);
  });

  it('is to look at the commits when each of a ring can be good by the other, and nobody can tell which one', async () => {
    await made({ id: 'a1', after: ['a2'], list: [ada], add: [] });
    await made({ id: 'a2', after: ['a1'], list: [ada], add: [] });
    expect(await ways()).toEqual(['a1', 'a2'].map((id) => ({ file: fileOf(id), do: 'look', change: `chg-000000${id}`, inCommits: true })));
  });

  it.each<[string, string, string]>([
    ['in another folder', `${keyOf('a1')}.yaml`, `old/changes/${keyOf('a1')}.yaml`],
    ['with another name', `${keyOf('a1')}.yml`, `.contextdoc/changes/${keyOf('a1')}.yaml`],
  ])('is to look at the commits when git has that change %s', async (_what, name, other) => {
    instead.set(`${keyOf('a1')}.yaml`, { name, ok: true, text: '' });
    await now('a1', '');
    elsewhere = [other];
    expect(await ways()).toEqual([{ file: `changes/${name}`, do: 'look', change: 'chg-000000a1', inCommits: true }]);
    elsewhere = [other.replace('000000a1', '000000a9')];
    expect(await ways()).toEqual([{ ...takeOut('a1'), file: `changes/${name}` }]);
  });

  it('is to look at the commits when the name says no change and git has a record that is no longer here', async () => {
    await made(first);
    instead.set(`${keyOf('a2')}.yaml`, { name: 'copy.yaml', ok: true, text: '' });
    await now('a2', '');
    elsewhere = [`.contextdoc/${fileOf('a1')}`, `.contextdoc/${fileOf('a2')}`];
    expect(await ways()).toEqual([{ file: 'changes/copy.yaml', do: 'look', inCommits: true }]);
    elsewhere = [`.contextdoc/${fileOf('a1')}`];
    expect(await ways()).toEqual([{ ...takeOut('a1'), file: 'changes/copy.yaml' }]);
  });

  it('is the version that agrees with the one after it, and not only with the one before', async () => {
    await made(first);
    const mended = textOf({ ...second, list: [ada, marta, pedro], add: [marta, pedro] });
    await made({ id: 'a3', after: ['a2'], list: [ada, bob, marta, pedro], add: [bob] });
    git.set(fileOf('a2'), committed(textOf(second), mended));
    await now('a2', '');
    expect(await ways()).toEqual([fromCommit('a2', 'c2')]);
    // Nor when a good one that comes after both hides it.
    await made({ id: 'a4', after: ['a3'], list: [ada, bob, marta], add: [], remove: [pedro] });
    expect(await ways()).toEqual([fromCommit('a2', 'c2')]);
  });

  it('is not a version that is of another kind, for one that a record of the list comes after', async () => {
    const link = textOf(first).replace(/delta:[^]*status/, 'delta: []\nstatus');
    await made(second);
    git.set(fileOf('a1'), committed(link, textOf(first)));
    await now('a1', '');
    expect(await ways()).toEqual([fromCommit('a1', 'c2')]);
  });

  describe('says what would be lost with one that is to be taken out', () => {
    const other = textOf(first).replace(/delta:[^]*status/, 'delta:\n  - op: link\n    claim: clm-00000001\nstatus').replace('contextdoc: 1', 'contextdoc: one');
    const list = textOf(first).replace('contextdoc: 1', 'contextdoc: one');

    it.each<[string, string, FileHistory, Partial<TakeOut>]>([
      ['a record that is in no commit', other, none, { holds: 'other', isOnlyCopy: true }],
      ['one that was added and nothing else', other, { ...none, added: { text: other } }, { holds: 'other', isOnlyCopy: true, added: true }],
      ['one that a commit has as it is', other, committed(other), { holds: 'other', inCommits: true }],
      ['one that a commit has in another way', other, committed('nothing'), { holds: 'other', isOnlyCopy: true, inCommits: true }],
      ['one of the list', list, none, { holds: 'list', isOnlyCopy: true }],
      ['one that nobody can tell what it is', 'nothing', none, { holds: 'other', isOnlyCopy: true }],
      ['one that is empty', ' \n', none, {}],
      ['an empty one, when what was added is not', '', { ...none, added: { text: other } }, { holds: 'other', isOnlyCopy: true, added: true }],
      ['an empty one, when what was added is of the list', '', { ...none, added: { text: list } }, { holds: 'list', isOnlyCopy: true, added: true }],
      ['one with something else besides the list', list.replace('delta:\n', 'delta:\n  - op: link\n    claim: clm-00000001\n'), none, { holds: 'other', isOnlyCopy: true }],
      ['an empty one, when what was added is not text', '', { ...none, added: {} }, { holds: 'other', isOnlyCopy: true, added: true }],
      ['one of the list, when what was added is not', list, { ...none, added: { text: other } }, { holds: 'other', isOnlyCopy: true, added: true }],
    ])('%s', async (_what, text, its, how) => {
      await now('a1', text);
      git.set(fileOf('a1'), its);
      expect(await ways()).toEqual([takeOut('a1', how)]);
    });

    it('one that is not text', async () => {
      await now('a1', '');
      instead.set(`${keyOf('a1')}.yaml`, { name: `${keyOf('a1')}.yaml`, ok: false, problem: 'is not text in UTF-8' });
      expect(await ways()).toEqual([takeOut('a1', { holds: 'other', isOnlyCopy: true })]);
    });
  });
});
