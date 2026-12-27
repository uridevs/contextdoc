import { beforeEach, describe, expect, it } from 'vitest';
import { CommandError, createMemoryStore, initStore, waysOut, type FileHistory, type Store, type StoreFile, type WayOut } from '../../src/index.js';
import { peopleRecord, type PeopleRecordCase } from '../../src/testing/index.js';

// ADR-0024, "What is missing, and what cannot be read": what to do with each file that stops the commands. What the real git has is
// looked at in the tests of the command line.

const [ada, bob, pedro] = ['Ada Example', 'Bob Example', 'Pedro Example'];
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

const none: FileHistory = { whole: true, inCommits: [] };
const inCommits = (...paths: string[]): FileHistory => ({ whole: true, inCommits: paths.map((path, index) => ({ path, id: `b${String(index + 1)}` })) });
const has = (id: string): void => { git.set(fileOf(id), inCommits(`.contextdoc/${fileOf(id)}`)); };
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
const made = (one: PeopleRecordCase): Promise<void> => now(one.id, textOf(one));

type Choose = Extract<WayOut, { do: 'choose' }>;
type TakeOut = Extract<WayOut, { do: 'take-out' }>;
const choose = (id: string, how: Partial<Choose> = {}): WayOut => ({ file: fileOf(id), do: 'choose', change: `chg-${id.padStart(8, '0')}`, inCommits: true, added: false, before: [], ...how });
const takeOut = (id: string, how: Partial<TakeOut> = {}): WayOut => ({ file: fileOf(id), do: 'take-out', change: `chg-${id.padStart(8, '0')}`, holds: 'nothing', before: [], ...how });
const first = { id: 'a1', list: [ada] };
const second = { id: 'a2', after: ['a1'], list: [ada, pedro], add: [pedro] };
const without = (text: string, name: string): string => text.replace(`      - ${name}\n`, '');

describe('the way out of a file that stops the commands', () => {
  it('is none, and git is not asked, while nothing stops them', async () => {
    await made(first);
    await made(second);
    expect(await ways()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('is of each file that cannot be read, and of no other', async () => {
    for (const one of [first, second]) await made(one);
    for (const id of ['a1', 'a2', 'a3']) has(id);
    await now('a3', '');
    await now('a2', 'nothing');
    expect(await ways()).toEqual([choose('a2'), choose('a3')]);
    expect(asked).toEqual([fileOf('a2'), fileOf('a3')]);
  });

  it('names what a wrong last record comes after, because that can be the changed one', async () => {
    await now('a1', textOf({ id: 'a1', list: [ada, bob] }));
    await made(second);
    has('a2');
    expect(await ways()).toEqual([choose('a2', { before: [fileOf('a1')] })]);
    git.clear();
    expect(await ways()).toEqual([takeOut('a2', { holds: 'list', before: [fileOf('a1')] })]);
  });

  it('names the others of a ring, and not itself', async () => {
    await made({ ...first, after: ['a1', 'a2'] });
    await made(second);
    for (const id of ['a1', 'a2']) has(id);
    expect(await ways()).toEqual([choose('a1', { before: [fileOf('a2')] }), choose('a2', { before: [fileOf('a1')] })]);
  });

  it('is to choose what was added too, only when no commit has it', async () => {
    await now('a1', '');
    git.set(fileOf('a1'), { ...none, added: 'b1' });
    expect(await ways()).toEqual([choose('a1', { inCommits: false, added: true })]);
    git.set(fileOf('a1'), { ...inCommits(`.contextdoc/${fileOf('a1')}`), added: 'b2' });
    expect(await ways()).toEqual([choose('a1', { added: true })]);
    git.set(fileOf('a1'), { ...inCommits(`.contextdoc/${fileOf('a1')}`), added: 'b1' });
    expect(await ways()).toEqual([choose('a1')]);
    // Another record had it so, and what shows the versions of this one does not show that.
    git.set(fileOf('a1'), { ...inCommits(`.contextdoc/${fileOf('a9')}`), added: 'b1' });
    expect(await ways()).toEqual([choose('a1', { inCommits: false, added: true })]);
  });

  it.each<[string, string, string]>([
    ['in another folder', `${keyOf('a1')}.yaml`, `old/changes/${keyOf('a1')}.yaml`],
    ['with another name', `${keyOf('a1')}.yml`, `.contextdoc/changes/${keyOf('a1')}.yaml`],
  ])('is to choose when git has that change %s, and not when it has another', async (_what, name, other) => {
    instead.set(`${keyOf('a1')}.yaml`, { name, ok: true, text: '' });
    await now('a1', '');
    git.set(`changes/${name}`, inCommits(other));
    expect(await ways()).toEqual([{ ...choose('a1'), file: `changes/${name}` }]);
    git.set(`changes/${name}`, inCommits(other.replace('000000a1', '000000a9')));
    expect(await ways()).toEqual([{ ...takeOut('a1'), file: `changes/${name}` }]);
  });

  it('is by the change that the record says, when the name says none', async () => {
    instead.set(`${keyOf('a1')}.yaml`, { name: 'copy.yaml', ok: true, text: textOf({ ...first, after: ['a1'] }) });
    await made(first);
    git.set('changes/copy.yaml', inCommits(`.contextdoc/${fileOf('a1')}`));
    expect(await ways()).toEqual([{ ...choose('a1'), file: 'changes/copy.yaml' }]);
  });

  it('is to choose among the records that are no longer here, when nothing says its change', async () => {
    await made(first);
    instead.set(`${keyOf('a2')}.yaml`, { name: 'copy.yaml', ok: true, text: '' });
    await now('a2', '');
    const its: WayOut = { file: 'changes/copy.yaml', do: 'choose', inCommits: true, added: false, before: [] };
    const nothing: WayOut = { file: 'changes/copy.yaml', do: 'take-out', holds: 'nothing', before: [] };
    for (const [path, expected] of [
      [`.contextdoc/${fileOf('a2')}`, its],
      ['.contextdoc/changes/copy.yaml', its],
      [`.contextdoc/${fileOf('a1')}`, nothing],
      ['.contextdoc/changes/another copy.yaml', nothing],
      ['.contextdoc/xchanges/copy.yaml', nothing],
    ] as const) {
      git.set('changes/copy.yaml', inCommits(path));
      expect(await ways()).toEqual([expected]);
    }
  });

  it('is to get the whole history first, whatever the part that is there has', async () => {
    await now('a1', '');
    git.set(fileOf('a1'), { ...inCommits(`.contextdoc/${fileOf('a1')}`), whole: false });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'get-history', change: 'chg-000000a1' }]);
    git.set(fileOf('a1'), { ...none, whole: false, noRemote: true });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'get-history', change: 'chg-000000a1', noRemote: true }]);
  });

  it('says that a merge is not finished, also when git has no version of it', async () => {
    await now('a1', '');
    git.set(fileOf('a1'), { ...none, merging: true });
    expect(await ways()).toEqual([takeOut('a1', { merging: true })]);
  });

  it('is to update when it is of a newer version, and git is not asked', async () => {
    await now('a1', textOf(first).replace('contextdoc: 1', 'contextdoc: 2'));
    await now('a2', `${textOf({ id: 'a2', list: [ada] })}lost: []\n`);
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'update' }, { file: fileOf('a2'), do: 'update' }]);
    expect(asked).toEqual([]);
  });

  it('is to let it be opened when it cannot be, whatever git has', async () => {
    await made(first);
    has('a1');
    instead.set(`${keyOf('a1')}.yaml`, { name: `${keyOf('a1')}.yaml`, ok: false, notOpened: true, problem: 'cannot be opened: there is no permission to read it. Give that permission back' });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'let-open' }]);
  });

  it('is to mend git when it cannot be read, and never to take the file out', async () => {
    await now('a1', '');
    const history = { of: () => Promise.reject(new CommandError('cannot read git: the git command was not found', ['Install git'])) };
    expect(await waysOut({ store, history })).toEqual([{ file: fileOf('a1'), do: 'mend-git', why: ['cannot read git: the git command was not found', 'Install git'] }]);
    await expect(waysOut({ store, history: { of: () => Promise.reject(new Error('a bug')) } })).rejects.toThrow('a bug');
  });

  it('is to take it out when the store is in no repository, and says so', async () => {
    await now('a1', '');
    expect(await waysOut({ store, history: { of: () => Promise.resolve(undefined) } })).toEqual([takeOut('a1', { noGit: true })]);
  });

  describe('says what would be lost with one that is to be taken out', () => {
    const other = textOf(first).replace(/delta:[^]*status/, 'delta:\n  - op: link\n    claim: clm-00000001\nstatus').replace('contextdoc: 1', 'contextdoc: one');
    const list = textOf(first).replace('contextdoc: 1', 'contextdoc: one');

    it.each<[string, string, TakeOut['holds']]>([
      ['a record of another kind', other, 'other'],
      ['one of the list', list, 'list'],
      ['one of the list that can be read and is wrong', without(textOf(first), ada), 'list'],
      ['one that nobody can tell what it is', 'nothing', 'other'],
      ['one that is empty', ' \n', 'nothing'],
      ['one with something else besides the list', list.replace('delta:\n', 'delta:\n  - op: link\n    claim: clm-00000001\n'), 'other'],
    ])('%s', async (_what, text, holds) => {
      await now('a1', text);
      expect(await ways()).toEqual([takeOut('a1', { holds })]);
    });

    it('one that is not text', async () => {
      await now('a1', '');
      instead.set(`${keyOf('a1')}.yaml`, { name: `${keyOf('a1')}.yaml`, ok: false, problem: 'is not text in UTF-8' });
      expect(await ways()).toEqual([takeOut('a1', { holds: 'other' })]);
    });
  });
});
