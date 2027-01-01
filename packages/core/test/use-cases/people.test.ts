import { asShown, unmarked } from '../as-shown.js';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  askToConfirm,
  checkClaims,
  confirmClaim,
  createMemoryStore,
  encodeId,
  initStore,
  lintStore,
  linkClaim,
  readRecorded,
  renderStoreViews,
  showCapability,
  type Anchoring,
  type CodeText,
  type ConfirmContext,
  type LintProblem,
  type Store,
  type StoreFile,
} from '../../src/index.js';
import { peopleRecord, type PeopleRecordCase } from '../../src/testing/index.js';

// ADR-0024, "The list", "Who somebody is", and what of "What is missing, and what cannot be read" is of the list.

const [ada, marta, pedro] = ['Ada Example', 'Marta Example', 'Pedro Example'];
const human = { type: 'human', name: ada } as const;
const pricing = 'order-pricing';
const pricingFile = `capabilities/${pricing}.yaml`;
const [rule, other] = ['clm-00000002', 'clm-00000004'];
const target = 'src/pricing.ts#priceOrder';
const fileOf = (id: string): string => `changes/2026-12-17-chg-${id.padStart(8, '0')}.yaml`;
const change = (id: string): string => `chg-${id.padStart(8, '0')}`;

let store: Store;
let context: ConfirmContext;
let name: string | undefined;
/** What files() gives in place of the documents of the store. Undefined takes the file away. */
let instead: Map<string, StoreFile | undefined>;

const found = { ok: true, fingerprint: 'v1:as it is', pieces: [] } as const;
const text = { ok: true, passages: [{ line: 1, text: 'the code' }] } as const;
const anchoring: Anchoring & CodeText = {
  resolve: () => Promise.resolve(found),
  resolveSignature: () => Promise.resolve({ ...found, leavesOut: true, returnsNotWritten: [] }),
  resolveFile: () => Promise.resolve(found),
  resolveTest: () => Promise.resolve(found),
  textOf: () => Promise.resolve(text),
  textOfTest: () => Promise.resolve(text),
};

beforeEach(async () => {
  let next = 0;
  name = pedro;
  instead = new Map();
  const memory = createMemoryStore();
  store = {
    ...memory,
    async files(kind) {
      const files = new Map((await memory.files(kind)).map((file) => [file.name, file]));
      for (const [fileName, file] of kind === 'change' ? instead : []) {
        if (file === undefined) files.delete(fileName);
        else files.set(fileName, file);
      }
      return [...files.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
    },
  };
  context = {
    store,
    anchoring,
    clock: { now: () => new Date('2026-12-27T09:30:00Z') },
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, (next += 1)]) },
    nameInGit: () => Promise.resolve(name),
  };
  await initStore(store, { project: 'sample-app' });
  await addCapability(store, { id: pricing, title: 'Order price', summary: 'The price.', owners: [], paths: [] });
  await add();
  await add();
});

async function add(): Promise<unknown> {
  return addClaim(context, {
    ...{ capability: pricing, kind: 'rule', audience: 'both', text: 'Five or more copies get 10% off.', alternatives: [], actor: human },
    ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
  });
}

async function save(...records: PeopleRecordCase[]): Promise<void> {
  for (const one of records) {
    const made = peopleRecord(one);
    await store.write('change', made.name, made.text);
  }
}

/** Changes a record of the list by hand. */
async function edit(id: string, from: string | RegExp, to: string): Promise<void> {
  const key = `2026-12-17-${change(id)}`;
  const before = (await store.read('change', key)) ?? '';
  const after = before.replace(from, () => to);
  expect(after).not.toBe(before);
  await store.write('change', key, after);
}

const listNow = async (): Promise<readonly string[]> => (await readRecorded(store)).people.list;
const problems = async (): Promise<LintProblem[]> => {
  const named = asShown(await lintStore(store));
  expect(asShown(await checkClaims({ store, anchoring })).problems).toEqual(named);
  return named;
};
const confirm = async (id = rule): Promise<unknown> => confirmClaim(context, await askToConfirm(context, id));

/** Every document of the store, byte by byte. */
async function stored(): Promise<string> {
  const all: unknown[] = [];
  for (const kind of ['settings', 'capability', 'change'] as const) {
    for (const id of await store.list(kind)) all.push([kind, id, await store.read(kind, id)]);
  }
  return JSON.stringify(all);
}

/** Why it was refused, all in one text, once it is sure that the store is the same byte by byte. */
async function refused(asked: () => Promise<unknown>): Promise<string> {
  const before = await stored();
  const error: unknown = await asked().then(() => undefined, (why: unknown) => why);
  if (!(error instanceof CommandError)) throw new Error(`it was not refused: ${String(error)}`);
  expect(await stored()).toBe(before);
  return [error.message, ...error.problems].map(unmarked).join('\n');
}

const withOwner = (): Promise<unknown> => addCapability(store, { id: 'notices', title: 'Notices', summary: 'What is sent.', owners: [ada], paths: [] });
const commands: [string, () => Promise<unknown>][] = [
  ['claim add', add],
  ['link', () => linkClaim(context, { claim: rule, targets: [target], actor: human })],
  ['capability add with an owner', withOwner],
  ['confirm', () => askToConfirm(context, rule)],
];

/** That each command that stores a name, an owner or an answer stops, and that the rest runs. */
async function everythingStops(...words: string[]): Promise<void> {
  for (const [command, run] of commands) {
    const why = await refused(run);
    expect(why, command).toMatch(/^no name, owner or answer can be stored until this is mended\. Nothing was saved\n/);
    for (const word of words) expect(why, command).toContain(word);
  }
  // One with no owner has no name in it.
  await addCapability(store, { id: `limits-${String((await store.list('capability')).length)}`, title: 'Limits', summary: 'What is let.', owners: [], paths: [] });
  await showCapability({ store, anchoring }, pricing);
  await renderStoreViews({ store, anchoring });
}

describe('who is on the list', () => {
  it('is nobody in a store that has none, which is no problem by itself', async () => {
    expect(await listNow()).toEqual([]);
    expect(await problems()).toEqual([]);
  });

  it('is whoever is in the last record, by what it comes after and not by its date', async () => {
    await save(
      { id: 'a1', list: [ada], recordedAt: '2026-12-17T10:00:00Z' },
      { id: 'a2', after: ['a1'], list: [ada, pedro], add: [pedro], recordedAt: '2025-12-17T10:00:00Z' },
      { id: 'a3', after: ['a2'], list: [pedro], add: [], remove: [ada], by: ada, recordedAt: '2024-12-17T10:00:00Z' },
    );
    expect(await listNow()).toEqual([pedro]);
    expect((await readRecorded(store)).people).toMatchObject({ last: [change('a3')], inSome: [pedro] });
    expect(await problems()).toEqual([]);
  });

  // Check 2.
  it('is nobody when two branches started it with one person each: both are named, and who is not in all', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', list: [marta] });
    expect(await listNow()).toEqual([]);
    const why = `and ${fileOf('a2')} are the last records of the list of who can answer, and they do not say the same. Nobody is in all of them, so nobody can answer until one of these starts the list again with ctxdoc people start:`;
    expect(await problems()).toEqual([{ file: fileOf('a1'), problem: why, names: [marta, pedro] }]);
    expect(await refused(() => askToConfirm(context, rule))).toBe(
      `${pedro}, the name in git config user.name, is not on the list of who can answer. Nothing was saved\nnobody is in all its last records, so nobody can answer. Any of these can start it again with ctxdoc people start:\n  ${marta}\n  ${pedro}`,
    );
  });

  it.each(['2026-12-17T10:00:00Z', '2025-12-17T10:00:00Z'])('is only whoever is in all the last ones, also when a clock is behind: %s', async (recordedAt) => {
    await save(
      { id: 'a1', list: [pedro] },
      { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada], recordedAt },
      { id: 'a3', after: ['a1'], list: [marta, pedro], add: [marta], recordedAt: '2026-12-17T11:00:00Z' },
    );
    expect(await listNow()).toEqual([pedro]);
    const [one, ...others] = await problems();
    expect(others).toEqual([]);
    expect(unmarked(one?.problem ?? '')).toMatch(
      /are the last records .* do not say the same\. Only whoever is in all of them can answer, until one of those changes the list with ctxdoc people add or ctxdoc people remove\. These are not in all of them:$/,
    );
    expect(one?.names).toEqual([ada, marta]);
    expect(`${one?.file ?? ''} ${one?.problem ?? ''}`).toContain(change('a2'));
    expect(`${one?.file ?? ''} ${one?.problem ?? ''}`).toContain(change('a3'));
    await confirm();
  });

  it('is good again after one more change that comes after both, also when it starts again', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', list: [marta] }, { id: 'a3', after: ['a1', 'a2'], list: [marta] });
    expect(await problems()).toEqual([]);
    expect(await listNow()).toEqual([marta]);
  });

  // Check 9.
  it('is the same when the record is in a file with another name', async () => {
    const { name: key, text: record } = peopleRecord({ id: 'a1', list: [pedro] });
    instead.set(`${key}.yml`, { name: `${key}.yml`, ok: true, text: record });
    expect(await listNow()).toEqual([pedro]);
    expect(await problems()).toMatchObject([{ file: `changes/${key}.yml`, problem: expect.stringContaining('must be called') as string }]);
    await confirm();
  });

  it('is what the file with the right name says when another one has the same change, and if none has it, whoever is in all', async () => {
    const { name: key, text: record } = peopleRecord({ id: 'a1', list: [pedro] });
    const both = peopleRecord({ id: 'a1', list: [ada, pedro] }).text;
    instead.set(`${key}.yaml`, { name: `${key}.yaml`, ok: true, text: record });
    instead.set('a copy.yaml', { name: 'a copy.yaml', ok: true, text: both });
    expect((await readRecorded(store)).people).toMatchObject({ list: [pedro], inSome: [pedro] });
    instead.delete(`${key}.yaml`);
    instead.set('b copy.yaml', { name: 'b copy.yaml', ok: true, text: record });
    expect((await readRecorded(store)).people).toMatchObject({ list: [pedro], inSome: [ada, pedro] });
  });
});

describe('a last record that is not what its change left', () => {
  // Check 3.
  it.each<[string, () => Promise<unknown>, string]>([
    ['somebody puts herself in it', () => edit('a1', / +- Pedro Example\n +add:/, `      - ${marta}\n      - ${pedro}\n    add:`), `${marta} should not be on it`],
    ['somebody is taken out of it', () => edit('a1', /list:\n +- Ada Example\n +- Pedro Example\n/, 'list:\n      - Ada Example\n'), `${pedro} should be on it`],
    ['a name is there twice', () => edit('a1', /list:\n +- Ada Example\n/, 'list:\n      - Ada Example\n      - Ada Example\n'), 'is there twice'],
    ['it is not in order', () => edit('a1', /list:\n +- Ada Example\n +- Pedro Example\n/, 'list:\n      - Pedro Example\n      - Ada Example\n'), 'is not in its place'],
    ['it is empty', () => edit('a1', /list:\n +- Ada Example\n +- Pedro Example\n/, 'list: []\n'), 'must have at least one name'],
  ])('is named, and nothing with a name is stored: %s', async (_what, change, why) => {
    await save({ id: 'a1', list: [ada, pedro] });
    expect(await problems()).toEqual([]);
    await change();
    const named = await problems();
    expect(new Set(named.map(({ file }) => file))).toEqual(new Set([fileOf('a1')]));
    expect(named[0]?.problem).toContain(why);
    await everythingStops(fileOf('a1'), why);
  });

  it('is not seen when list and add are both changed: this stops slips and not somebody who wants to cheat', async () => {
    await save({ id: 'a1', list: [ada, pedro] });
    await edit('a1', /list:\n/, `list:\n      - Aaron\n`);
    await edit('a1', /add:\n/, `add:\n      - Aaron\n`);
    expect(await problems()).toEqual([]);
    expect(await listNow()).toEqual(['Aaron', ada, pedro]);
  });

  // Check 4.
  it('names the one before it, when that is the one that was changed', async () => {
    await save({ id: 'a1', list: [ada] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [pedro] }, { id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [marta] });
    await edit('a2', /list:\n +- Ada Example\n/, 'list:\n');
    expect(await problems()).toEqual([
      { file: fileOf('a2'), problem: `does not have the list that its change left: ${ada} should be on it. Put this file back from git as it was. If it is as it was there, look at ${fileOf('a1')}, which it comes after` },
    ]);
    await everythingStops(fileOf('a2'));
  });

  it('is only looked at in the last ones and in those right before', async () => {
    await save({ id: 'a1', list: [ada] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [pedro] }, { id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [marta] });
    await edit('a1', /list:\n +- Ada Example\n/, 'list:\n      - Bob\n');
    expect(await problems()).toEqual([]);
  });

  it('is an error when it comes after itself, alone or in a ring, and it ends', async () => {
    await save({ id: 'a1', after: ['a1'], list: [pedro] });
    const why = 'comes after itself, so nobody can tell which record of the list of who can answer is the last one. Put this file back from git as it was';
    expect(await problems()).toEqual([{ file: fileOf('a1'), problem: why }]);
    await everythingStops(fileOf('a1'));
    await save({ id: 'a1', after: ['a2'], list: [pedro] }, { id: 'a2', after: ['a1'], list: [pedro] }, { id: 'a3', after: ['a2'], list: [pedro] });
    expect(await problems()).toEqual([{ file: fileOf('a1'), problem: why }, { file: fileOf('a2'), problem: why }]);
    await everythingStops(fileOf('a1'), fileOf('a2'));
  });

  it('is an error when it comes after a record of another kind', async () => {
    await save({ id: 'a1', after: ['1'], list: [pedro] });
    const brought = 'changes/2026-12-27-chg-00000001.yaml';
    expect(await problems()).toEqual([{ file: fileOf('a1'), problem: `says that it comes after ${brought}, which is not a record of the list of who can answer. Put this file back from git as it was` }]);
    await everythingStops(fileOf('a1'));
  });

  it('is not looked at when the one before it is not there, which is named and stops nobody', async () => {
    await save({ id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] });
    expect(await problems()).toEqual([
      { file: fileOf('a2'), problem: `comes after change ${change('a1')}, which has no change record: put it back, for example from git but not over another file. If nobody has that record, leave this file as it is: any change of the list stores that it is lost, also ctxdoc people add with a name that is already on it. Name there too whoever would stay out and has to stay on the list. Only these can answer now, and change the list:`, names: [ada, pedro] },
    ]);
    expect(await listNow()).toEqual([ada, pedro]);
    await confirm();
  });
});

// Check 5.
describe('a change record that cannot be read', () => {
  const file = '2026-12-17-chg-000000zz.yaml';
  const newer = ['update ContextDoc to read it'];
  const link = `contextdoc: 1\nid: chg-000000zz\norigin: manual\nactor:\n  type: human\n  name: ${ada}\nintent: Link it.\ndecisions: []\nrules: []\nrefs:\n  commits: []\nfiles: []\ndelta: []\nstatus: applied\n`;
  const roles = peopleRecord({ id: 'zz', list: [pedro] }).text.replace('    recordedAt:', '    anonymize: true\n    recordedAt:');

  it.each<[string, StoreFile, string[], boolean]>([
    ['is empty', { name: file, ok: true, text: '' }, ['is empty'], false],
    ['has no permission to be read', { name: file, ok: false, problem: 'cannot be opened: EACCES' }, ['cannot be opened: EACCES'], false],
    ['is not UTF-8', { name: file, ok: false, problem: 'is not UTF-8' }, ['is not UTF-8'], false],
    ['is not valid', { name: file, ok: true, text: link.replace('origin: manual', 'origin: mine') }, ['origin: ', 'cannot be read as a change record'], false],
    ['is of a newer format', { name: file, ok: true, text: link.replace('contextdoc: 1', 'contextdoc: 2') }, newer, true],
    ['has a field that is not known', { name: file, ok: true, text: `${link}lost: []\n` }, ['lost: unknown key', ...newer], true],
    ['has an operation that is not known', { name: file, ok: true, text: link.replace('delta: []', 'delta:\n  - op: hold\n    claim: clm-00000002') }, newer, true],
    ['turns roles on', { name: file, ok: true, text: roles }, ['delta[0].anonymize: unknown key', ...newer], true],
  ])('stops what stores a name, an owner or an answer, and nothing else: one that %s', async (_what, there, words, isNewer) => {
    await save({ id: 'a1', list: [pedro] });
    instead.set(file, there);
    const named = (await problems()).filter((one) => one.file === `changes/${file}`).map(({ problem }) => problem).join('\n');
    for (const word of words) expect(named).toContain(word);
    // Whoever deletes one of a newer version loses what it says.
    if (isNewer) expect(named).not.toMatch(/delete|take it out|back from git/);
    await everythingStops(`changes/${file}: `, ...words);
  });

  it('is named alone when the last ones come after it or do not say the same, because it may be what is missing', async () => {
    await save({ id: 'zz', list: [pedro] }, { id: 'a2', after: ['zz'], list: [ada, pedro], add: [ada] }, { id: 'a3', after: ['zz'], list: [marta, pedro], add: [marta] });
    expect(await problems()).toMatchObject([{ problem: expect.stringContaining('do not say the same') as string }]);
    instead.set(file, { name: file, ok: true, text: '' });
    expect((await problems()).map((one) => one.file)).toEqual([`changes/${file}`]);
    await everythingStops(`changes/${file}: is empty`);
  });

  it('stops nobody from adding a capability with no owner, and stops the second step of link too', async () => {
    let looks = 0;
    const late: Store = {
      ...store,
      files: async (kind) => {
        if (kind === 'change') looks += 1;
        return kind === 'change' && looks > 1 ? [{ name: file, ok: true, text: '' }] : store.files(kind);
      },
    };
    expect(await refused(() => linkClaim({ ...context, store: late }, { claim: rule, targets: [target], actor: human }))).toContain(`changes/${file}: is empty`);
    expect(looks).toBe(2);
  });
});

describe('an answer', () => {
  const inDoubt = async (id = rule): Promise<string[] | undefined> => {
    const claim = (await showCapability({ store, anchoring }, pricing)).claims.find((one) => one.id === id);
    const records = claim?.status === 'in-doubt' ? claim.why?.records.map(unmarked) : undefined;
    const reviewed = (await checkClaims({ store, anchoring })).toReview.find((one) => one.claim === id);
    expect(reviewed?.records.map(unmarked)).toEqual(records);
    if (records !== undefined) expect(await problems()).toEqual(expect.arrayContaining(records.map((reason) => ({ file: pricingFile, problem: `claim ${id} ${reason}` }))));
    return records;
  };
  const neverAdded = `was answered by ${pedro}, whom no change record ever added to the list of who can answer`;

  // Check 6.
  it('counts when somebody ever added its author, also if they are not on the list now', async () => {
    await save({ id: 'a1', list: [ada, pedro] });
    await confirm();
    await save({ id: 'a2', after: ['a1'], list: [ada], add: [], remove: [pedro] });
    expect(await listNow()).toEqual([ada]);
    expect(await inDoubt()).toBeUndefined();
    expect(await problems()).toEqual([]);
  });

  it('puts its claim in doubt when nobody ever added its author, with the name and where to see who can answer', async () => {
    await save({ id: 'a1', list: [pedro] });
    await confirm();
    instead.set(`${peopleRecord({ id: 'a1', list: [pedro] }).name}.yaml`, undefined);
    await save({ id: 'a2', list: [ada, marta] });
    expect(await inDoubt()).toEqual([`${neverAdded}. If one did, put it back from git. ctxdoc people shows who can answer now`]);
    // To be in the list is not to have been added: somebody wrote it by hand.
    await save({ id: 'a3', after: ['a2'], list: [ada, marta], add: [marta] });
    await edit('a3', /list:\n/, `list:\n      - Aaron\n`);
    expect(await inDoubt()).toEqual([`${neverAdded}. Nobody can tell until this is mended: ${fileOf('a3')}`]);
  });

  // Check 9.
  it('says first to put the file back when the record of the list was deleted, and then how to start it', async () => {
    await save({ id: 'a1', list: [pedro] });
    await confirm();
    instead.set(`${peopleRecord({ id: 'a1', list: [pedro] }).name}.yaml`, undefined);
    expect(await listNow()).toEqual([]);
    expect(await inDoubt()).toEqual([
      `${neverAdded}. Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start`,
    ]);
    expect(await inDoubt(other)).toBeUndefined();
  });

  it('does not say that nobody is on the list while a record cannot be read, because that one may say it', async () => {
    await save({ id: 'a1', list: [pedro] });
    await confirm();
    const file = `${peopleRecord({ id: 'a1', list: [pedro] }).name}.yaml`;
    instead.set(file, { name: file, ok: true, text: '' });
    expect(await inDoubt()).toEqual([`${neverAdded}. Nobody can tell until this is mended: changes/${file}`]);
    for (const { problem } of await problems()) expect(problem).not.toContain('Nobody is on the list');
  });

  it('that was saved by half is no answer of that person', async () => {
    await save({ id: 'a1', list: [pedro] });
    const before = (await store.read('capability', pricing)) ?? '';
    await confirm();
    await store.write('capability', pricing, before);
    instead.set(`${peopleRecord({ id: 'a1', list: [pedro] }).name}.yaml`, undefined);
    expect(await problems()).toEqual([]);
    expect(await inDoubt()).toBeUndefined();
  });

  it('is good with the name of its author written in another way, as one of before the list can be', async () => {
    name = 'Zo\u00EB Example';
    await save({ id: 'a1', list: ['Zo\u00EB Example'] });
    await confirm();
    const id = '2026-12-27-chg-00000005';
    for (const [kind, key] of [['change', id], ['capability', pricing]] as const) {
      const before = (await store.read(kind, key)) ?? '';
      expect(before).toContain('Zo\u00EB Example');
      await store.write(kind, key, before.replaceAll('Zo\u00EB Example', 'Zoe\u0308  Example'));
    }
    expect(await inDoubt()).toBeUndefined();
  });
});

describe('confirm', () => {
  it('refuses who is not on the list, in both steps, with the name that was read and who can do it', async () => {
    await save({ id: 'a1', list: [ada, pedro] });
    const shown = await askToConfirm(context, rule);
    expect(shown).toMatchObject({ name: pedro, list: [ada, pedro] });
    name = marta;
    const why = `${marta}, the name in git config user.name, is not on the list of who can answer. Nothing was saved\nwho can answer:\n  ${ada}\n  ${pedro}`;
    expect(await refused(() => askToConfirm(context, rule))).toBe(why);
    expect(await refused(() => confirmClaim(context, shown))).toBe(`Nothing was saved, because something is not as it was shown: start again\n${why}`);
  });

  it('says how to start the list when nobody is on it', async () => {
    expect(await refused(() => askToConfirm(context, rule))).toBe(
      `${pedro}, the name in git config user.name, is not on the list of who can answer. Nothing was saved\nnobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start`,
    );
  });

  // Check 7.
  it.each<[string, PeopleRecordCase[], PeopleRecordCase]>([
    ['another person starts it', [], { id: 'a2', list: [marta] }],
    ['one more arrives with somebody else', [{ id: 'a1', list: [pedro] }], { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] }],
  ])('saves nothing when the list changes while the question is open: %s', async (_what, before, arrives) => {
    await save({ id: 'a0', list: [pedro] }, ...before.map((one) => ({ ...one, after: ['a0'] })));
    const shown = await askToConfirm(context, rule);
    await save({ ...arrives, after: before.length === 0 ? [] : ['a1'] });
    expect(await refused(() => confirmClaim(context, shown))).toMatch(/^Nothing was saved, because something is not as it was shown: start again/);
  });

  // Check 8.
  it('takes as one person a name with its accents apart or with more spaces, and as another one with other capital letters', async () => {
    await save({ id: 'a1', list: ['Zo\u00EB Example'] });
    for (const same of ['Zo\u00EB Example', 'Zoe\u0308 Example', 'Zo\u00EB   Example', ' Zo\u00EB\u00A0Example ']) {
      name = same;
      expect((await askToConfirm(context, rule)).name).toBe('Zo\u00EB Example');
    }
    for (const another of ['zo\u00EB Example', 'Zo\u00EB\u200B Example', '\u202EZo\u00EB Example']) {
      name = another;
      expect(await refused(() => askToConfirm(context, rule))).toContain('is not on the list');
    }
  });

  it('keeps on the list the names with a character that is not seen, each as another person', async () => {
    const [hidden, turned] = ['Pe\u200Bdro', 'Pe\u202Edro'];
    await save({ id: 'a1', list: [hidden, turned] });
    expect(await problems()).toEqual([]);
    expect(await listNow()).toEqual([hidden, turned]);
  });
});
