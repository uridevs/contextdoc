import { asShown, unmarked } from '../as-shown.js';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  askToChangePeople,
  askToConfirm,
  askToStartPeople,
  changePeople,
  checkClaims,
  confirmClaim,
  createMemoryStore,
  encodeId,
  initStore,
  lintStore,
  readRecorded,
  startPeople,
  type Anchoring,
  type ChangePeopleQuestion,
  type ChangeRecord,
  type CodeText,
  type ConfirmContext,
  type LintProblem,
  type Store,
  type StoreFile,
} from '../../src/index.js';
import { peopleRecord, type PeopleRecordCase } from '../../src/testing/index.js';

// A record of the list of who can answer that is not there and that another one comes after (ADR-0024, "What is missing, and what
// cannot be read"): any change of the list stores that it is lost.

const [ada, ana, marta, pedro] = ['Ada Example', 'Ana Example', 'Marta Example', 'Pedro Example'];
const pricing = 'order-pricing';
const rule = 'clm-00000002';
const change = (id: string): string => `chg-${id.padStart(8, '0')}`;
const fileOf = (id: string): string => `changes/2026-12-17-${change(id)}.yaml`;
const startAgain = /^Nothing was saved, because something is not as it was shown: start again/;

let store: Store;
let context: ConfirmContext;
let name: string | undefined;
/** The files of changes/ that are not there, by name. */
let gone: Map<string, StoreFile | undefined>;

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
  gone = new Map();
  const memory = createMemoryStore();
  store = {
    ...memory,
    async files(kind) {
      const files = await memory.files(kind);
      return kind !== 'change' ? files : files.flatMap((file) => (gone.has(file.name) ? (gone.get(file.name) ?? []) : file));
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
  await addClaim(context, {
    ...{ capability: pricing, kind: 'rule', audience: 'both', text: 'Ten off.', alternatives: [], actor: { type: 'human', name: ada } },
    ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
  });
});

async function save(...records: PeopleRecordCase[]): Promise<void> {
  for (const one of records) {
    const made = peopleRecord(one);
    await store.write('change', made.name, made.text);
  }
}
const lose = (...ids: string[]): void => { ids.forEach((id) => gone.set(fileOf(id).slice('changes/'.length), undefined)); };
const putBack = (...ids: string[]): void => { ids.forEach((id) => gone.delete(fileOf(id).slice('changes/'.length))); };

type Change = ChangePeopleQuestion['change'];
const ask = (what: Change, ...names: string[]): Promise<ChangePeopleQuestion> => askToChangePeople(context, { change: what, names });
const doIt = async (what: Change, ...names: string[]): Promise<ChangeRecord> => (await changePeople(context, await ask(what, ...names))).changeRecord;
const add = (...names: string[]): Promise<ChangeRecord> => doIt('add', ...names);
const start = async (): Promise<ChangeRecord> => (await startPeople(context, await askToStartPeople(context))).changeRecord;
const confirmAs = async (who: string): Promise<void> => {
  const before = name;
  name = who;
  await confirmClaim(context, await askToConfirm(context, rule));
  name = before;
};
const listNow = async (): Promise<readonly string[]> => (await readRecorded(store)).people.list;
/** What check and lint name, which is the same. */
async function problems(): Promise<LintProblem[]> {
  const named = asShown(await lintStore(store));
  expect(asShown(await checkClaims({ store, anchoring })).problems).toEqual(named);
  return named;
}
async function endsWell(): Promise<void> {
  expect(await problems()).toEqual([]);
  expect((await checkClaims({ store, anchoring })).toReview).toEqual([]);
}
const missing = (id: string): string => `comes after change ${change(id)}, which has no change record`;
const lostIn = ({ delta: [operation] }: ChangeRecord): unknown => (operation.op === 'people' ? operation.lost : 'not of the list');

async function refused(asked: () => Promise<unknown>): Promise<string> {
  const error: unknown = await asked().then(() => undefined, (why: unknown) => why);
  if (!(error instanceof CommandError)) throw new Error(`it was not refused: ${String(error)}`);
  return [error.message, ...error.problems].map(unmarked).join('\n');
}

const three: PeopleRecordCase[] = [
  { id: 'a1', list: [pedro] },
  { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] },
  { id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [marta] },
];

describe('a change of the list while one of its records is not there', () => {
  it.each<[string, Change, string[], string[]]>([
    ['adding somebody', 'add', [ana], [ada, ana, marta, pedro]],
    ['removing somebody', 'remove', [ada], [marta, pedro]],
    ['adding somebody who is already on it', 'add', [pedro], [ada, marta, pedro]],
  ])('names it, stores that it is lost, and nobody is told of it again, also when it comes back: %s', async (_what, what, names, list) => {
    await save(...three);
    lose('a1');
    expect(await problems()).toMatchObject([{ file: fileOf('a2'), problem: expect.stringContaining(missing('a1')) as string }]);
    const question = await ask(what, ...names);
    expect(question).toMatchObject({ list, out: [], lost: [{ change: change('a1'), files: [fileOf('a2')] }] });
    const { changeRecord } = await changePeople(context, question);
    expect(changeRecord.delta).toMatchObject([{ after: [change('a3')], list, [what]: names, lost: [change('a1')] }]);
    expect(await listNow()).toEqual(list);
    await endsWell();
    putBack('a1');
    expect(await listNow()).toEqual(list);
    await endsWell();
  });

  it('has nothing lost when they are all there', async () => {
    await save(...three);
    expect((await ask('add', ana)).lost).toEqual([]);
    expect(lostIn(await add(ana))).toBeUndefined();
  });

  it('settles also the ones before it, which count again as last ones', async () => {
    await save(...three);
    lose('a2');
    expect(await listNow()).toEqual([pedro]);
    const question = await ask('add', pedro);
    expect(question).toMatchObject({ list: [pedro], out: [ada, marta], last: [{ change: change('a1') }, { change: change('a3') }], lost: [{ change: change('a2') }] });
    await changePeople(context, question);
    await endsWell();
    putBack('a2');
    expect(await listNow()).toEqual([pedro]);
    await endsWell();
  });

  it('is starting it again when nobody is in all the last ones', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] }, { id: 'a3', after: ['a2'], list: [ada], add: [], remove: [pedro] });
    lose('a2');
    expect(await refused(() => ask('add', pedro))).toContain('Any of these can start it again with ctxdoc people start');
    const question = await askToStartPeople(context);
    expect(question).toMatchObject({ list: [pedro], out: [ada], lost: [{ change: change('a2'), files: [fileOf('a3')] }] });
    expect(lostIn((await startPeople(context, question)).changeRecord)).toEqual([change('a2')]);
    await endsWell();
    putBack('a2');
    await endsWell();
  });

  it('stores all of them at once, each one once', async () => {
    await save(
      { id: 'a1', list: [pedro] },
      { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] },
      { id: 'b1', after: ['a2'], list: [ada, marta, pedro], add: [marta] },
      { id: 'b2', after: ['a2'], list: [ada, marta, pedro], add: [marta] },
      { id: 'b3', after: ['b1'], list: [ada, marta, pedro], add: [marta] },
    );
    lose('a2', 'b1');
    const question = await ask('add', ada, marta);
    expect(question.lost).toEqual([
      { change: change('a2'), files: [fileOf('b2')] },
      { change: change('b1'), files: [fileOf('b3')] },
    ]);
    expect(lostIn((await changePeople(context, question)).changeRecord)).toEqual([change('a2'), change('b1')]);
    await endsWell();
    putBack('b1');
    await endsWell();
    putBack('a2');
    await endsWell();
  });

  it('says of one to add that a change took them out before, also when the record right before that change is not there', async () => {
    await save({ id: 'a1', list: [marta, pedro] }, { id: 'a2', after: ['a1'], list: [ana, marta, pedro], add: [ana] }, { id: 'a3', after: ['a2'], list: [ana, pedro], add: [], remove: [marta] });
    lose('a2');
    expect((await ask('add', ana, marta)).takenOutBefore).toEqual([marta]);
  });

  it('gives once one that several come after, with each of their files', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] }, { id: 'a3', after: ['a1'], list: [ada, pedro], add: [ada] });
    lose('a1');
    expect((await ask('add', pedro)).lost).toEqual([{ change: change('a1'), files: [fileOf('a2'), fileOf('a3')] }]);
  });

  it('lets somebody who is already on it be added again only until that is stored', async () => {
    await save(...three);
    const again = 'somebody who is already on the list of who can answer cannot be added again';
    expect(await refused(() => ask('add', pedro))).toContain(again);
    lose('a1');
    await add(pedro);
    expect(await refused(() => ask('add', pedro))).toContain(again);
  });

  it('is refused to whoever is not on it, as always', async () => {
    await save(...three);
    lose('a1');
    name = ana;
    expect(await refused(() => ask('add', ana))).toContain(`${ana}, the name in git config user.name, is not on the list`);
  });

  it.each<[string, () => void]>([
    ['it comes back', () => { putBack('a1'); }],
    ['another one is lost', () => { lose('a2'); }],
  ])('saves nothing when %s while the question is open', async (_what, happens) => {
    await save(...three);
    lose('a1');
    for (const names of [[ana], [pedro]]) {
      const question = await ask('add', ...names);
      happens();
      expect(await refused(() => changePeople(context, question))).toMatch(startAgain);
      putBack('a2');
      lose('a1');
    }
  });

  it('never takes as lost one that is there and cannot be read', async () => {
    await save(...three);
    const file = fileOf('a1').slice('changes/'.length);
    gone.set(file, { name: file, ok: true, text: '' });
    expect(await refused(() => ask('add', ana))).toContain('no name, owner or answer can be stored until this is mended');
    // Nor what another record says of it hides what is wrong in it.
    await save({ id: 'a4', after: ['a3'], list: [ada, ana, marta, pedro], add: [ana], lost: ['a1'] });
    expect((await problems()).map((one) => one.file)).toEqual([fileOf('a1')]);
  });
});

describe('a record that says that one is lost', () => {
  // Written by hand: no command stores as lost one that the same record comes after.
  const itsOwn: PeopleRecordCase = { id: 'a2', after: ['a1'], list: [ada, marta, pedro], add: [ada], lost: ['a1'] };
  const named = [{ file: fileOf('a2'), problem: expect.stringContaining(missing('a1')) as string }];

  it('does not count when it comes after that one itself', async () => {
    await save(itsOwn);
    expect(await problems()).toMatchObject(named);
    expect(lostIn(await add(pedro))).toEqual([change('a1')]);
    await endsWell();
  });

  it('does not count either when another one comes after it', async () => {
    await save(itsOwn, { id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [pedro] });
    expect(await problems()).toMatchObject(named);
  });

  it('counts when it comes after another one', async () => {
    await save({ ...itsOwn, lost: [] }, { id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [pedro], lost: ['a1'] });
    await endsWell();
  });
});

describe('who counts as added only because a record is not there', () => {
  it('is in the question, with somebody written by hand on the list who had answered', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    await confirmAs(marta);
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, marta, pedro], add: [ada] });
    expect((await checkClaims({ store, anchoring })).toReview).toHaveLength(1);
    lose('a1');
    expect((await checkClaims({ store, anchoring })).toReview).toEqual([]);
    name = marta;
    expect((await ask('add', marta)).addedByNone).toEqual([marta, pedro]);
  });

  it('is also whoever was taken out, and goes on being so once the loss is stored, until a record adds them', async () => {
    await save({ id: 'a1', list: [marta, pedro] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada], remove: [marta] });
    lose('a1');
    expect((await ask('remove', ada)).addedByNone).toEqual([marta, pedro]);
    await add(pedro);
    expect((await ask('add', ana)).addedByNone).toEqual([marta]);
  });

  it('is in the question of starting it again', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] }, { id: 'b1', list: [ana] });
    lose('a1');
    expect((await askToStartPeople(context)).addedByNone).toEqual([pedro]);
  });

  it('is nobody when they are all there', async () => {
    await save(...three);
    expect((await ask('add', ana)).addedByNone).toEqual([]);
    // Nor with a list written by hand, which has to be mended first.
    await save({ id: 'a3', after: ['a2'], list: [ada, ana, marta, pedro], add: [marta] });
    expect((await readRecorded(store)).people.addedByNone).toEqual([]);
  });
});

describe('two branches', () => {
  it('that each stored a lost record need one change of the list, or none when they say the same', async () => {
    await save(...three, { id: 'b1', after: ['a3'], list: [ada, ana, marta, pedro], add: [ana], lost: ['a1'] }, { id: 'c1', after: ['a3'], list: [ada, marta, pedro], add: [pedro], lost: ['a2'] });
    lose('a1', 'a2');
    expect(await problems()).toMatchObject([{ problem: expect.stringContaining('do not say the same') as string, names: [ana] }]);
    const question = await ask('add', ana);
    expect(question.lost).toEqual([]);
    await changePeople(context, question);
    await endsWell();
    putBack('a1', 'a2');
    await endsWell();
  });

  it('are told of a record that only the other one lost no more, once they are joined', async () => {
    await save(...three, { id: 'b1', after: ['a3'], list: [ada, ana, marta, pedro], add: [ana] });
    lose('a1');
    expect(await problems()).toHaveLength(1);
    await save({ id: 'c1', after: ['a3'], list: [ada, ana, marta, pedro], add: [ana], lost: ['a1'] });
    await endsWell();
  });
});

describe('a lost record that comes back alone', () => {
  const four: PeopleRecordCase[] = [
    { id: 'a1', list: [pedro] },
    { id: 'a2', after: ['a1'], list: [ana, pedro], add: [ana] },
    { id: 'a3', after: ['a2'], list: [pedro], add: [], remove: [ana] },
    { id: 'a4', after: ['a3'], list: [ada, pedro], add: [ada] },
  ];
  beforeEach(async () => {
    await save(...four);
    lose('a2', 'a3');
    expect(lostIn(await add(ada))).toEqual([change('a3')]);
    await endsWell();
  });

  it('and does not say what the others say is settled by one change', async () => {
    putBack('a2');
    expect(await problems()).toMatchObject([{ problem: expect.stringMatching(/^and .* do not say the same/) as string, names: [ada, ana] }]);
    expect((await ask('add', ada)).lost).toEqual([]);
    await add(ada);
    expect(await listNow()).toEqual([ada, pedro]);
    await endsWell();
  });

  it('and comes after another lost one is settled by one change too', async () => {
    putBack('a3');
    expect(await problems()).toMatchObject([{ file: fileOf('a3'), problem: expect.stringContaining(missing('a2')) as string }]);
    expect(lostIn(await add(pedro))).toEqual([change('a2')]);
    await endsWell();
    putBack('a2');
    await endsWell();
  });
});

describe('what check and lint say of it', () => {
  const howBack = 'put it back, for example from git but not over another file. If nobody has that record,';

  it('is who can answer now, and that any change of the list stores that it is lost', async () => {
    await save(...three);
    lose('a1');
    expect(await problems()).toEqual([
      {
        file: fileOf('a2'),
        problem: `${missing('a1')}: ${howBack} leave this file as it is: any change of the list stores that it is lost, also ctxdoc people add with a name that is already on it. Name there too whoever would stay out and has to stay on the list. Only these can answer now, and change the list:`,
        names: [ada, marta, pedro],
      },
    ]);
  });

  it('agrees with what they say of last records that do not say the same', async () => {
    await save(...three);
    lose('a2');
    const [one, other, ...more] = await problems();
    expect(more).toEqual([]);
    expect(one).toMatchObject({ problem: expect.stringMatching(/Only these can answer now, and change the list:$/) as string, names: [pedro] });
    expect(other).toMatchObject({ problem: expect.stringMatching(/These are not in all of them:$/) as string, names: [ada, marta] });
  });

  it('is who can start it again when nobody can answer', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] }, { id: 'a3', after: ['a2'], list: [ada], add: [], remove: [pedro] });
    lose('a2');
    const [one, other] = await problems();
    expect(one).toEqual({
      file: fileOf('a3'),
      problem: `${missing('a2')}: ${howBack} leave this file as it is: starting the list again stores that it is lost. Nobody can answer now, and any of these can start it again with ctxdoc people start:`,
      names: [ada, pedro],
    });
    expect(other).toMatchObject({ problem: expect.stringContaining('until one of these starts the list again with ctxdoc people start:') as string, names: [ada, pedro] });
    await start();
    await endsWell();
  });

  it('names nobody while something has to be mended first, because then the list can be another one', async () => {
    await save(...three);
    lose('a1');
    const file = '2026-12-17-chg-000000zz.yaml';
    await store.write('change', file.slice(0, -'.yaml'.length), 'nothing');
    const its = (await problems()).filter((one) => one.file === fileOf('a2'));
    expect(its).toEqual([{ file: fileOf('a2'), problem: `${missing('a1')}: ${howBack} leave this file as it is, and mend first changes/${file}: until then nobody can answer nor change the list` }]);
  });
});

describe('an answer of somebody whom a lost record added', () => {
  it('counts when a record that comes after it has them on its list, before and after the loss is stored', async () => {
    await save(...three);
    await confirmAs(pedro);
    lose('a1');
    expect((await checkClaims({ store, anchoring })).toReview).toEqual([]);
    await add(ana);
    await endsWell();
  });

  it('counts when a record that comes after it takes them out', async () => {
    await save({ id: 'a1', list: [marta, pedro] }, { id: 'a2', after: ['a1'], list: [pedro], add: [], remove: [marta] });
    // As when she answered in her branch.
    lose('a2');
    await confirmAs(marta);
    putBack('a2');
    lose('a1');
    await add(ana);
    await endsWell();
  });

  it('counts when only one of those that the record comes after is not there', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    await confirmAs(marta);
    await save(
      { id: 'a1', list: [pedro] },
      { id: 'b1', after: ['a1'], list: [marta, pedro], add: [marta] },
      { id: 'c1', after: ['a1'], list: [marta, pedro], add: [marta] },
      { id: 'd1', after: ['b1', 'c1'], list: [pedro], add: [], remove: [marta] },
    );
    lose('b1');
    // The one that is there, written by hand, does not say that it added her.
    await save({ id: 'c1', after: ['a1'], list: [marta, pedro], add: [pedro] });
    expect((await checkClaims({ store, anchoring })).toReview).toEqual([]);
  });

  it('does not count when no record that is there has them', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    await confirmAs(marta);
    await save({ id: 'a1', list: [ana, pedro] }, { id: 'a2', after: ['a1'], list: [pedro], add: [], remove: [ana] });
    lose('a1');
    expect((await checkClaims({ store, anchoring })).toReview).toMatchObject([{ records: [expect.stringContaining(`was answered by ${marta}, whom no change record ever added`) as string] }]);
  });

  it('does not count for being taken out when the record before is there and did not add them', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    await confirmAs(marta);
    // The first one written by hand. The next one leaves what it says, so nothing else names it.
    await save({ id: 'a1', list: [marta, pedro], add: [pedro] }, { id: 'a2', after: ['a1'], list: [pedro], add: [], remove: [marta] });
    expect((await checkClaims({ store, anchoring })).toReview).toMatchObject([{ records: [expect.stringContaining('whom no change record ever added') as string] }]);
  });

  it('does not count for a list that comes after a record of something else, which is there', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    await confirmAs(marta);
    const [ofAClaim = ''] = (await store.files('change')).flatMap((file) => (file.ok && file.text.includes('op: add') ? (/chg-(\w{8})/.exec(file.name)?.[1] ?? []) : []));
    await save({ id: 'a1', after: [ofAClaim], list: [marta, pedro], add: [pedro] });
    const { toReview, problems: named } = await checkClaims({ store, anchoring });
    expect(toReview).toMatchObject([{ records: [expect.stringContaining('whom no change record ever added') as string] }]);
    // And it is not named as one that is not there.
    expect(named.filter(({ file }) => file.startsWith('changes/'))).toMatchObject([{ file: fileOf('a1'), problem: expect.stringContaining('which is not a record of the list of who can answer') as string }]);
  });

  it('is not given by a list whose records before it are all there: only who is in what was added counts', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    await confirmAs(marta);
    // A list written by hand, which is wrong and stops everybody until it is mended.
    const { name: file, text: of } = peopleRecord({ id: 'a1', list: [pedro] });
    await store.write('change', file, of.replace(/list:\n/, `list:\n      - ${marta}\n`));
    expect((await checkClaims({ store, anchoring })).toReview).toMatchObject([{ records: [expect.stringContaining('whom no change record ever added') as string] }]);
  });
});
