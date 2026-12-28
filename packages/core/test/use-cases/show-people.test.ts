import { beforeEach, describe, expect, it } from 'vitest';
import { CommandError, createMemoryStore, initStore, showPeople, type ShownPeople, type Store } from '../../src/index.js';
import { peopleRecord, type PeopleRecordCase } from '../../src/testing/index.js';

// ADR-0024, "The list": anybody can read who is on it, and nothing of that needs an answer nor changes a file.

const [ada, marta, pedro] = ['Ada Example', 'Marta Example', 'Pedro Example'];
const change = (id: string): string => `chg-${id.padStart(8, '0')}`;
const fileOf = (id: string): string => `changes/2026-12-17-${change(id)}.yaml`;
const last = (id: string): object => ({ change: change(id), file: fileOf(id) });

let store: Store;

beforeEach(async () => {
  store = createMemoryStore();
  await initStore(store, { project: 'sample-app' });
});

async function save(...records: PeopleRecordCase[]): Promise<void> {
  for (const one of records) {
    const { name, text } = peopleRecord(one);
    await store.write('change', name, text);
  }
}
const show = (nameInGit: () => Promise<string | undefined> = () => Promise.resolve(pedro)): Promise<ShownPeople> => showPeople({ store, nameInGit });

describe('who is on the list', () => {
  it('is nobody in a store with no list, and there is nothing to mend', async () => {
    expect(await show()).toEqual({ list: [], last: [], toMend: [], notInAll: [], inGit: { name: pedro, onTheList: false } });
  });

  it('is whoever the last record has, with the file it is in', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] });
    expect(await show()).toEqual({ list: [ada, pedro], last: [last('a2')], toMend: [], notInAll: [], inGit: { name: pedro, onTheList: true } });
  });

  it('is whoever is in all the last ones, and it says who is not and that they differ', async () => {
    await save({ id: 'a1', list: [ada, pedro] }, { id: 'a2', list: [marta, pedro] });
    const shown = await show();
    expect(shown).toMatchObject({ list: [pedro], last: [last('a1'), last('a2')], toMend: [], notInAll: [ada, marta] });
    expect(shown.lastDiffer?.file).toBe(fileOf('a1'));
    expect(shown.lastDiffer?.problem).toContain(ada);
    expect(shown.lastDiffer?.problem).toContain(marta);
  });

  it('does not differ when the last ones have the same names', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', list: [pedro] });
    const shown = await show();
    expect(shown).toMatchObject({ list: [pedro], notInAll: [] });
    expect(shown).not.toHaveProperty('lastDiffer');
  });
});

describe('while something has to be mended', () => {
  it('says what, and shows the list that the others leave', async () => {
    await save({ id: 'a1', list: [pedro] });
    await store.write('change', peopleRecord({ id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] }).name, '');
    expect(await show()).toMatchObject({ list: [pedro], last: [last('a1')], toMend: [{ file: fileOf('a2') }] });
  });

  it.each<[string, PeopleRecordCase[], string[], string[]]>([
    ['the only one', [{ id: 'a1', list: [marta, pedro], add: [marta] }], [], []],
    ['the last one', [{ id: 'a1', list: [ada] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [marta] }], [ada], ['a1']],
    ['the last two, and without the first nobody can tell of the other', [{ id: 'a1', list: [ada] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [marta] }, { id: 'a3', after: ['a2'], list: [pedro], add: [marta] }], [], ['a1', 'a3']],
    ['two that come after each other, and the one before them', [{ id: 'a1', list: [ada, pedro], add: [ada] }, { id: 'a2', after: ['a1', 'a3'], list: [pedro] }, { id: 'a3', after: ['a2'], list: [pedro] }], [], []],
    ['one of the two last ones', [{ id: 'a1', list: [ada, marta] }, { id: 'a2', list: [ada, pedro], add: [ada] }], [ada, marta], ['a1']],
  ])('names nobody from a record that is wrong: %s', async (_, records, list, lastOnes) => {
    await save(...records);
    const shown = await show();
    expect(shown).toMatchObject({ list, last: lastOnes.map(last), inGit: { name: pedro, onTheList: false } });
    expect(shown.toMend.length).toBeGreaterThan(0);
  });

  it('does not say that the last ones differ, because the list can be another one', async () => {
    await save({ id: 'a1', list: [ada] }, { id: 'a2', list: [pedro] });
    expect(await show()).toHaveProperty('lastDiffer');
    await store.write('change', peopleRecord({ id: 'a3', list: [pedro] }).name, '');
    const shown = await show();
    expect(shown.toMend).toHaveLength(1);
    expect(shown).not.toHaveProperty('lastDiffer');
  });
});

describe('the name in git', () => {
  beforeEach(() => save({ id: 'a1', list: [pedro] }));

  it.each<[string, string, ShownPeople['inGit']]>([
    ['is on the list', pedro, { name: pedro, onTheList: true }],
    ['is on it with other spaces', ' Pedro   Example ', { name: pedro, onTheList: true }],
    ['is not on it', marta, { name: marta, onTheList: false }],
    ['is not on it with another capital letter', 'pedro Example', { name: 'pedro Example', onTheList: false }],
  ])('%s', async (_, name, expected) => {
    expect((await show(() => Promise.resolve(name))).inGit).toEqual(expected);
  });

  it.each<[string, () => Promise<string | undefined>, RegExp]>([
    ['is not set', () => Promise.resolve(undefined), /git has no name for you/],
    ['holds an e-mail', () => Promise.resolve('pedro@example.com'), /holds an e-mail/],
    ['cannot be read', () => Promise.reject(new CommandError('the git command was not found')), /^the git command was not found$/],
  ])('%s: the list is shown all the same, and it says why without repeating it', async (_, nameInGit, why) => {
    const shown = await show(nameInGit);
    expect(shown.list).toEqual([pedro]);
    expect(shown.inGit).toEqual({ problem: expect.stringMatching(why) as string });
    expect(JSON.stringify(shown)).not.toContain('@');
  });

  it('does not hide a bug', async () => {
    await expect(show(() => Promise.reject(new TypeError('a bug')))).rejects.toThrow(TypeError);
  });
});

it('changes no file', async () => {
  await save({ id: 'a1', list: [ada] }, { id: 'a2', list: [pedro] });
  const before = await store.files('change');
  store = { ...store, write: () => Promise.reject(new Error('it wrote')) };
  await show();
  expect(await store.files('change')).toEqual(before);
});
