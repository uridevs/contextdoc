import { unmarked } from '../as-shown.js';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  askToConfirm,
  askToStartPeople,
  askToUnlink,
  checkClaims,
  confirmClaim,
  createMemoryStore,
  encodeId,
  initStore,
  linkClaim,
  lintStore,
  readRecorded,
  startPeople,
  unlinkClaim,
  type Anchoring,
  type CodeText,
  type ConfirmContext,
  type Store,
  type StoreFile,
} from '../../src/index.js';
import { peopleRecord, type PeopleRecordCase } from '../../src/testing/index.js';

// ADR-0024: "people start works only while nobody is on the list", in the two steps of "How a person answers".

const [ada, marta, pedro] = ['Ada Example', 'Marta Example', 'Pedro Example'];
const pricing = 'order-pricing';
const [rule, other] = ['clm-00000002', 'clm-00000004'];
const change = (id: string): string => `chg-${id.padStart(8, '0')}`;
const fileOf = (id: string): string => `changes/2026-12-17-${change(id)}.yaml`;
const last = (id: string): object => ({ change: change(id), file: fileOf(id) });

let store: Store;
let context: ConfirmContext;
let name: string | undefined;
/** What files() gives in place of the change records of the store. Undefined takes the file away. */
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
  for (const of of ['Ten off.', 'Five off.']) {
    await addClaim(context, {
      ...{ capability: pricing, kind: 'rule', audience: 'both', text: of, alternatives: [], actor: { type: 'human', name: ada } },
      ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
    });
  }
});

async function save(...records: PeopleRecordCase[]): Promise<void> {
  for (const one of records) {
    const made = peopleRecord(one);
    await store.write('change', made.name, made.text);
  }
}

const start = async (): ReturnType<typeof startPeople> => startPeople(context, await askToStartPeople(context));
const confirm = async (id = rule): Promise<unknown> => confirmClaim(context, await askToConfirm(context, id));
const listNow = async (): Promise<readonly string[]> => (await readRecorded(store)).people.list;

async function endsWell(): Promise<void> {
  expect(await lintStore(store)).toEqual([]);
  expect(await checkClaims({ store, anchoring })).toMatchObject({ toReview: [], problems: [] });
}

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

describe('starting the list with nobody on it', () => {
  it('leaves on it only the person of git, who can then confirm', async () => {
    const question = await askToStartPeople(context);
    expect(question).toEqual({ name: pedro, list: [pedro], addedByNone: [], out: [], last: [], lost: [], answered: [] });
    const { changeRecord, changeFile } = await startPeople(context, JSON.parse(JSON.stringify(question)) as typeof question);
    expect(changeFile).toBe(`changes/2026-12-27-${changeRecord.id}.yaml`);
    expect(changeRecord).toMatchObject({
      ...{ origin: 'manual', actor: { type: 'human', name: pedro }, intent: 'Change the list of who can answer for the claims.', status: 'applied' },
      delta: [{ op: 'people', recordedAt: '2026-12-27T09:30:00Z', list: [pedro], add: [pedro] }],
    });
    expect(changeRecord.delta[0]).not.toHaveProperty('after');
    expect(await listNow()).toEqual([pedro]);
    await confirm();
    await endsWell();
  });

  it('keeps the name written in one way', async () => {
    name = ' Zoe\u0308   Example ';
    await start();
    expect(await listNow()).toEqual(['Zo\u00EB Example']);
  });

  it.each<[string, string | undefined, string]>([
    ['there is no name in git', undefined, 'git has no name for you'],
    ['the name in git is blank', '  ', 'git has no name for you'],
    ['git has an e-mail in its place', 'pedro@example.com', 'holds an e-mail'],
  ])('is refused when %s', async (_what, inGit, why) => {
    name = inGit;
    const said = await refused(start);
    expect(said).toContain(why);
    expect(said).not.toContain('pedro@');
  });

  it('is refused when somebody is on it, with who can change it', async () => {
    await save({ id: 'a1', list: [ada, marta] });
    expect(await refused(start)).toBe(`the list of who can answer already has somebody, so it cannot be started. Nothing was saved\nwho can answer:\n  ${ada}\n  ${marta}`);
    name = ada;
    expect(await refused(start)).toBe(`${ada} is already on the list of who can answer, so there is nothing to start. Nothing was saved\nwho can answer:\n  ${ada}\n  ${marta}`);
  });

  it('is refused before anybody is asked when the store has no folder to write in', async () => {
    context = { ...context, store: { ...store, assertFolders: () => Promise.reject(new CommandError('changes is not a folder')) } };
    expect(await refused(() => askToStartPeople(context))).toBe('changes is not a folder');
  });
});

describe('who has already answered', () => {
  it('is said when the record of the list was deleted', async () => {
    const { changeFile } = await start();
    await confirm();
    instead.set(changeFile.replace('changes/', ''), undefined);
    expect(await askToStartPeople(context)).toMatchObject({ list: [pedro], answered: [pedro] });
  });

  it('is each one once and in order, by the last answer that each claim names', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    await confirm();
    name = marta;
    await confirm(other);
    instead.set(`2026-12-17-${change('a1')}.yaml`, undefined);
    expect((await askToStartPeople(context)).answered).toEqual([marta, pedro]);
  });

  it('is also who confirmed a claim that somebody else let go of a tie of since', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    const target = 'src/pricing.ts#priceOrder';
    await linkClaim(context, { claim: rule, targets: [target], actor: { type: 'agent', name: 'Claude Code', model: 'a-model' } });
    await confirm();
    name = marta;
    await unlinkClaim(context, await askToUnlink(context, { claim: rule, targets: [target], tests: [], reason: 'A slip.' }));
    instead.set(`2026-12-17-${change('a1')}.yaml`, undefined);
    expect((await askToStartPeople(context)).answered).toEqual([marta, pedro]);
  });

  it('is never the author of a record that no claim names', async () => {
    await save({ id: 'a1', list: [pedro] });
    const before = (await store.read('capability', pricing)) ?? '';
    await confirm();
    await store.write('capability', pricing, before);
    instead.set(`2026-12-17-${change('a1')}.yaml`, undefined);
    expect((await askToStartPeople(context)).answered).toEqual([]);
  });
});

describe('starting it again after joining branches with nobody in common', () => {
  it('takes only somebody who is in one of the last records', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', list: [marta] });
    name = ada;
    const why = await refused(start);
    expect(why).toBe(
      `${ada} is in none of the last records of the list of who can answer, and only somebody who is can start it again. Nothing was saved\n` +
        `nobody is in all its last records, so nobody can answer. Any of these can start it again with ctxdoc people start:\n  ${marta}\n  ${pedro}`,
    );
    expect(why).not.toContain('git config');

    name = pedro;
    expect(await askToStartPeople(context)).toEqual({ name: pedro, list: [pedro], addedByNone: [], out: [marta], last: [last('a1'), last('a2')], lost: [], answered: [] });
    const { changeRecord } = await start();
    expect(changeRecord.delta).toMatchObject([{ after: [change('a1'), change('a2')], list: [pedro], add: [pedro] }]);
    expect(await listNow()).toEqual([pedro]);
    await endsWell();
  });

  it('keeps the answer that the other one gave in their branch', async () => {
    await save({ id: 'a2', list: [marta] });
    name = marta;
    await confirm();
    await save({ id: 'a1', list: [pedro] });
    name = pedro;
    expect(await askToStartPeople(context)).toMatchObject({ out: [marta], answered: [marta] });
    await start();
    await endsWell();
  });

  it('takes also somebody whom another branch removed', async () => {
    await save(
      { id: 'a1', list: [ada, pedro] },
      { id: 'a2', after: ['a1'], list: [ada], add: [], remove: [pedro] },
      { id: 'a3', after: ['a1'], list: [pedro], add: [], remove: [ada] },
    );
    await start();
    expect(await listNow()).toEqual([pedro]);
    await endsWell();
  });

  it('is refused when somebody is in all of them', async () => {
    await save({ id: 'a1', list: [ada, pedro] }, { id: 'a2', list: [marta, pedro] });
    expect(await refused(start)).toContain(`${pedro} is already on the list`);
  });
});

describe('between the question and the answer', () => {
  const startAgain = /^Nothing was saved, because something is not as it was shown: start again/;

  it.each<[string, () => Promise<unknown>]>([
    ['another person starts the list', () => save({ id: 'a9', list: [marta] })],
    ['the name in git changes', () => { name = ada; return Promise.resolve(); }],
    ['a record of the list cannot be read', () => { instead.set('x.yaml', { name: 'x.yaml', ok: true, text: '' }); return Promise.resolve(); }],
  ])('saves nothing in a store with no list when %s', async (_what, happens) => {
    const shown = await askToStartPeople(context);
    await happens();
    expect(await refused(() => startPeople(context, shown))).toMatch(startAgain);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['one more record of the list arrives', () => save({ id: 'a3', list: [ada] })],
    ['one that comes after the last ones arrives', () => save({ id: 'a3', after: ['a1'], list: [ada, pedro], add: [ada] })],
    ['the name in git changes to another one that could start it', () => { name = marta; return Promise.resolve(); }],
  ])('saves nothing after a join when %s', async (_what, happens) => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', list: [marta] });
    const shown = await askToStartPeople(context);
    await happens();
    expect(await refused(() => startPeople(context, shown))).toMatch(startAgain);
  });

  it('saves nothing when an answer of somebody else arrives', async () => {
    await save({ id: 'a1', list: [marta] });
    name = marta;
    const before = (await store.read('capability', pricing)) ?? '';
    await confirm();
    const after = (await store.read('capability', pricing)) ?? '';
    instead.set(`2026-12-17-${change('a1')}.yaml`, undefined);
    await store.write('capability', pricing, before);
    name = pedro;
    const shown = await askToStartPeople(context);
    await store.write('capability', pricing, after);
    expect(await refused(() => startPeople(context, shown))).toMatch(startAgain);
  });

  it('reads everything again with the store taken', async () => {
    const shown = await askToStartPeople(context);
    let taken = false;
    const watched: Store = {
      ...store,
      exclusively: (work) => store.exclusively(async () => { taken = true; return work().finally(() => { taken = false; }); }),
      files: (kind) => { expect(taken).toBe(true); return store.files(kind); },
      write: (kind, id, what) => { expect(taken).toBe(true); return store.write(kind, id, what); },
    };
    await startPeople({ ...context, store: watched }, shown);
    expect(await listNow()).toEqual([pedro]);
  });
});

describe('while a record of the list is wrong', () => {
  const first = `2026-12-17-${change('a1')}`;
  const edit = (from: string | RegExp, to: string) => async (): Promise<void> => {
    const before = (await store.read('change', first)) ?? '';
    const after = before.replace(from, () => to);
    expect(after).not.toBe(before);
    await store.write('change', first, after);
  };
  const there = (file: { ok: true; text: string } | { ok: false; problem: string }) => (): Promise<void> => {
    instead.set(`${first}.yaml`, { name: `${first}.yaml`, ...file });
    return Promise.resolve();
  };
  const ways: [string, () => Promise<void>][] = [
    ['somebody puts themself in it', edit(/list:\n/, 'list:\n      - Aaron\n')],
    ['somebody is taken out of it', edit(/list:\n +- Ada Example\n/, 'list:\n')],
    ['a name is there twice', edit(/list:\n/, `list:\n      - ${ada}\n`)],
    ['it is empty', edit(/list:\n +- Ada Example\n +- Pedro Example\n/, 'list: []\n')],
    ['it comes after itself', edit(/ {4}list:/, `    after:\n      - ${change('a1')}\n    list:`)],
    ['it comes after a record of another kind', edit(/ {4}list:/, `    after:\n      - chg-00000001\n    list:`)],
    ['the file is empty', there({ ok: true, text: '' })],
    ['there is no permission to read it', there({ ok: false, problem: 'cannot be opened: there is no permission' })],
    ['it is not UTF-8', there({ ok: false, problem: 'line 1: the file is not UTF-8' })],
    ['it is of a newer version', edit('contextdoc: 1', 'contextdoc: 2')],
    ['it has a field that is not known', edit(/ {4}list:/, '    anonymize: true\n    list:')],
  ];

  it.each(ways.flatMap(([what, spoil]) => [marta, pedro].map((who) => [what, who, spoil] as const)))('is refused, and the file named: %s, %s', async (_what, who, spoil) => {
    await save({ id: 'a1', list: [ada, pedro] });
    await spoil();
    name = who;
    const why = await refused(start);
    expect(why).toMatch(/^no name, owner or answer can be stored until this is mended\. Nothing was saved\n/);
    expect(why).toContain(fileOf('a1'));
  });
});
