import { unmarked } from '../as-shown.js';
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
  readCapability,
  readRecorded,
  startPeople,
  type Anchoring,
  type ChangePeopleQuestion,
  type CodeText,
  type ConfirmContext,
  type Store,
} from '../../src/index.js';
import { peopleRecord, type PeopleRecordCase } from '../../src/testing/index.js';

// ADR-0024, "The list": "Anyone on it adds or removes others", in the two steps of "How a person answers".

const [ada, ana, marta, pedro] = ['Ada Example', 'Ana Example', 'Marta Example', 'Pedro Example'];
const pricing = 'order-pricing';
const [rule, other] = ['clm-00000002', 'clm-00000004'];
const change = (id: string): string => `chg-${id.padStart(8, '0')}`;
const fileOf = (id: string): string => `changes/2026-12-17-${change(id)}.yaml`;
const last = (id: string): object => ({ change: change(id), file: fileOf(id) });
const startAgain = /^Nothing was saved, because something is not as it was shown: start again/;

let store: Store;
let context: ConfirmContext;
let name: string | undefined;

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
  store = createMemoryStore();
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

type Change = ChangePeopleQuestion['change'];
type Saved = Awaited<ReturnType<typeof changePeople>>;
const as = <T>(who: string, run: () => Promise<T>): Promise<T> => {
  name = who;
  return run();
};
const ask = (what: Change, ...names: string[]): Promise<ChangePeopleQuestion> => askToChangePeople(context, { change: what, names });
const doIt = async (what: Change, ...names: string[]): Promise<Saved> => changePeople(context, await ask(what, ...names));
const add = (...names: string[]): Promise<Saved> => doIt('add', ...names);
const remove = (...names: string[]): Promise<Saved> => doIt('remove', ...names);
const confirm = async (id = rule): Promise<unknown> => confirmClaim(context, await askToConfirm(context, id));
const peopleNow = async (): Promise<Awaited<ReturnType<typeof readRecorded>>['people']> => (await readRecorded(store)).people;
const listNow = async (): Promise<readonly string[]> => (await peopleNow()).list;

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

// What a yes does and the names alone do not say.
describe('whoever comes in', () => {
  const both = async (): Promise<void> => save({ id: 'a1', list: [marta, pedro] });
  const answers = async (): Promise<Pick<ChangePeopleQuestion, 'names' | 'takenOutBefore' | 'answered'>> => {
    const { names, takenOutBefore, answered } = await ask('add', marta, ana);
    return { names, takenOutBefore, answered };
  };
  const onlyMarta = { names: [ana, marta], takenOutBefore: [marta], answered: [] };

  it.each<[string, () => Promise<void>]>([
    ['the last record of its branch', () => save({ id: 'b1', after: ['a1'], list: [pedro], add: [], remove: [marta] })],
    [
      'followed by another change in its branch',
      () => save({ id: 'b1', after: ['a1'], list: [pedro], add: [], remove: [marta] }, { id: 'b2', after: ['b1'], list: ['Luis Example', pedro], add: ['Luis Example'] }),
    ],
  ])('is named apart when a branch took them out, and that change is %s', async (_, takesOut) => {
    await both();
    await takesOut();
    await save({ id: 'c1', after: ['a1'], list: [ana, marta, pedro], add: [ana] });
    expect(await answers()).toEqual(onlyMarta);
    await add(marta, ana);
    expect(await listNow()).toContain(marta);
    await endsWell();
  });

  it('is named apart with no branches too, each time that they come back, and it stops nobody', async () => {
    await both();
    for (let times = 0; times < 2; times += 1) {
      await remove(marta);
      expect(await answers()).toEqual(onlyMarta);
      await add(marta);
    }
    await endsWell();
  });

  it('is named apart when a change that settled a join left them out without taking them out', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [marta, pedro], add: [marta] }, { id: 'a3', after: ['a1'], list: ['Luis Example', pedro], add: ['Luis Example'] });
    // While it is not settled nobody has been left out.
    expect((await ask('add', marta)).takenOutBefore).toEqual([]);
    const settles = await ask('add', 'Luis Example');
    expect(settles.out).toEqual([marta]);
    await changePeople(context, settles);
    expect(await answers()).toEqual(onlyMarta);
    await add(ada);
    expect(await answers()).toEqual(onlyMarta);
    await add(marta);
    await endsWell();
  });

  it('is named apart when starting the list again left them out', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'b1', list: [marta] });
    await startPeople(context, await askToStartPeople(context));
    expect(await answers()).toEqual(onlyMarta);
    expect((await ask('add', ana)).takenOutBefore).toEqual([]);
  });

  it('is only who comes in: not who is taken out again, nor who is already in all the last records', async () => {
    await save(
      { id: 'a1', list: [marta, pedro] },
      { id: 'a2', after: ['a1'], list: [pedro], add: [], remove: [marta] },
      { id: 'a3', after: ['a2'], list: [marta, pedro], add: [marta] },
      { id: 'a4', after: ['a2'], list: [ana, marta, pedro], add: [ana, marta] },
    );
    expect(await ask('add', marta)).toMatchObject({ now: [marta, pedro], takenOutBefore: [] });
    expect(await ask('remove', marta)).toMatchObject({ takenOutBefore: [], answered: [] });
  });

  /** Marta confirmed the rule, and no record that is there ever added her: only Pedro is on the list. */
  const answeredByMarta = async (): Promise<void> => {
    await both();
    await as(marta, confirm);
    await store.write('change', peopleRecord({ id: 'a1', list: [pedro] }).name, peopleRecord({ id: 'a1', list: [pedro] }).text);
    name = pedro;
  };

  it('is named when they had answered and were never added, because a yes makes their answer count', async () => {
    await answeredByMarta();
    expect((await checkClaims({ store, anchoring })).toReview).toHaveLength(1);
    expect(await answers()).toEqual({ names: [ana, marta], takenOutBefore: [], answered: [marta] });
    expect((await ask('add', ana)).answered).toEqual([]);
    await add(marta);
    await endsWell();
  });

  it('is not named for that when a record had added them: what they answered counts already', async () => {
    await both();
    await as(marta, confirm);
    await as(pedro, () => remove(marta));
    expect(await answers()).toEqual(onlyMarta);
  });

  it('is asked about again when their answer arrives while the question is open', async () => {
    const pending = (await store.read('capability', pricing)) ?? '';
    await answeredByMarta();
    const answered = (await store.read('capability', pricing)) ?? '';
    await store.write('capability', pricing, pending);
    const question = await ask('add', marta);
    expect(question.answered).toEqual([]);
    await store.write('capability', pricing, answered);
    expect(await refused(() => changePeople(context, question))).toMatch(startAgain);
  });

  it('cannot be added while a capability cannot be read, but whoever is not on the list is told only that', async () => {
    await save({ id: 'a1', list: [pedro] });
    await store.write('capability', 'broken', 'id: [');
    const why = await refused(() => ask('add', marta));
    expect(why).toMatch(/^nobody can tell whether those who come in had already answered here, because not all the claims can be read\. Nothing was saved\n/);
    expect(why).toMatch(/\ncapabilities\/broken\.yaml cannot be read[^]*\nctxdoc check says what to do\. Then run this again$/);
    expect(await refused(() => as(marta, () => ask('add', marta)))).toMatch(/^Marta Example, the name in git config user\.name, is not on the list/);
  });
});

// Check 2.
describe('adding somebody', () => {
  it('lets them confirm, and keeps who added them and when', async () => {
    await save({ id: 'a1', list: [pedro] });
    const question = await ask('add', marta);
    expect(question).toEqual({
      ...{ change: 'add', names: [marta], name: pedro, now: [pedro], list: [marta, pedro], out: [], youStayOut: false },
      ...{ addedByNone: [], takenOutBefore: [], answered: [], last: [last('a1')], lost: [], alike: [], nothingSeen: [] },
    });
    const { changeRecord, changeFile } = await changePeople(context, JSON.parse(JSON.stringify(question)) as typeof question);
    expect(changeFile).toBe(`changes/2026-12-27-${changeRecord.id}.yaml`);
    expect(changeRecord).toMatchObject({
      ...{ origin: 'manual', actor: { type: 'human', name: pedro }, intent: 'Change the list of who can answer for the claims.', status: 'applied' },
    });
    expect(changeRecord.delta).toEqual([{ op: 'people', recordedAt: '2026-12-27T09:30:00Z', after: [change('a1')], list: [marta, pedro], add: [marta] }]);
    await as(marta, confirm);
    expect((await readCapability(store, pricing)).claims[0]).toMatchObject({ status: 'confirmed', provenance: { confirmedBy: { name: marta } } });
    await endsWell();
  });

  it('changes nothing with the question alone, which is what a no leaves', async () => {
    await save({ id: 'a1', list: [pedro] });
    const before = await stored();
    await ask('add', marta);
    await ask('add', marta, ana);
    expect(await stored()).toBe(before);
  });

  it('takes several at once, sorted, in one record', async () => {
    await save({ id: 'a1', list: [pedro] });
    const { changeRecord } = await add(marta, ana);
    expect(changeRecord.delta).toMatchObject([{ list: [ana, marta, pedro], add: [ana, marta] }]);
    await endsWell();
  });
});

// Check 3.
describe('removing somebody', () => {
  it('stops them from answering, and what they confirmed stays with their name', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    await as(marta, confirm);
    const before = await store.read('capability', pricing);
    name = pedro;
    const { changeRecord } = await remove(marta);
    expect(changeRecord.delta).toEqual([{ op: 'people', recordedAt: '2026-12-27T09:30:00Z', after: [change('a1')], list: [pedro], remove: [marta] }]);
    name = marta;
    expect(await refused(() => confirm(other))).toContain(`${marta}, the name in git config user.name, is not on the list of who can answer. Nothing was saved`);
    expect(await store.read('capability', pricing)).toBe(before);
    expect((await readCapability(store, pricing)).claims[0]).toMatchObject({ status: 'confirmed', provenance: { confirmedBy: { name: marta } } });
    await endsWell();
  });
});

// Check 4.
describe('who can change the list', () => {
  const both: Change[] = ['add', 'remove'];

  it.each(both)('is only somebody on it, with what confirm says to anybody else: %s', async (what) => {
    await save({ id: 'a1', list: [ada, pedro] });
    name = marta;
    const why = await refused(() => ask(what, what === 'add' ? marta : pedro));
    expect(why).toBe(`${marta}, the name in git config user.name, is not on the list of who can answer. Nothing was saved\nwho can answer:\n  ${ada}\n  ${pedro}`);
    expect(await refused(() => askToConfirm(context, rule))).toBe(why);
    expect(await refused(() => ask(what, ana))).toBe(why);
  });

  it.each(both)('is looked at before the names are: whoever is not on it is told only that: %s', async (what) => {
    await save({ id: 'a1', list: [ada, pedro] });
    name = marta;
    const why = await refused(() => askToConfirm(context, rule));
    for (const names of [['ana@example.com'], [''], ['Ana\nExample'], [pedro], [ana], []]) expect(await refused(() => ask(what, ...names))).toBe(why);
  });

  it.each(both)('is nobody while the list has nobody, and says how to start it: %s', async (what) => {
    expect(await refused(() => ask(what, pedro))).toContain('start it with ctxdoc people start');
  });

  it.each<[string, string | undefined, string]>([
    ['no name', undefined, 'git has no name for you'],
    ['an e-mail', 'pedro@example.com', 'holds an e-mail'],
  ])('is nobody when git has %s, which is not repeated', async (_what, inGit, why) => {
    await save({ id: 'a1', list: [pedro] });
    name = inGit;
    for (const what of both) {
      const said = await refused(() => ask(what, marta));
      expect(said).toContain(why);
      expect(said).not.toContain('pedro@');
    }
  });

  it.each(both)('is nobody while a record of the list is wrong: %s', async (what) => {
    await save({ id: 'a1', list: [marta, pedro] });
    const file = `2026-12-17-${change('a1')}`;
    await store.write('change', file, ((await store.read('change', file)) ?? '').replace('list:\n', 'list:\n      - Aaron\n'));
    const why = await refused(() => ask(what, what === 'add' ? ana : marta));
    expect(why).toMatch(/^no name, owner or answer can be stored until this is mended\. Nothing was saved\n/);
    expect(why).toContain(fileOf('a1'));
  });

  it.each(['Remove', 'toString', ''])('adds or removes, and does nothing else, whatever the caller sends: %j', async (sent) => {
    await save({ id: 'a1', list: [marta, pedro] });
    const other = sent as Change;
    expect(await refused(() => ask(other, marta))).toBe('the list of who can answer can only be changed with add or remove. Nothing was saved');
    const shown = await ask('remove', marta);
    expect(await refused(() => changePeople(context, { ...shown, change: other }))).toMatch(startAgain);
    await endsWell();
  });

  it('is asked before anything is shown whether there is a folder to write in', async () => {
    await save({ id: 'a1', list: [pedro] });
    context = { ...context, store: { ...store, assertFolders: () => Promise.reject(new CommandError('changes is not a folder')) } };
    expect(await refused(() => ask('add', marta))).toBe('changes is not a folder');
  });
});

// Check 5.
describe('the last one on the list', () => {
  const nobodyLeft = 'the list of who can answer cannot be left with nobody: add somebody else first, with ctxdoc people add. Nothing was saved';

  it('cannot be removed, alone or with all the others', async () => {
    await save({ id: 'a1', list: [pedro] });
    expect(await refused(() => ask('remove', pedro))).toBe(`${nobodyLeft}\nwho can answer:\n  ${pedro}`);
    await save({ id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] });
    expect(await refused(() => ask('remove', pedro, ada))).toBe(`${nobodyLeft}\nwho can answer:\n  ${ada}\n  ${pedro}`);
  });

  it('is counted only with whoever is in all the last records', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [marta, pedro], add: [marta] }, { id: 'a3', after: ['a1'], list: [ana, pedro], add: [ana] });
    expect(await refused(() => ask('remove', pedro))).toContain(nobodyLeft);
  });

  it('is not whoever removes themselves while somebody else stays, and the question says that they stay out', async () => {
    await save({ id: 'a1', list: [ada, pedro] });
    expect(await ask('remove', pedro)).toMatchObject({ list: [ada], youStayOut: true });
    expect(await ask('remove', ada)).toMatchObject({ list: [pedro], youStayOut: false });
    await remove(pedro);
    expect(await listNow()).toEqual([ada]);
    expect(await refused(confirm)).toContain(`${pedro}, the name in git config user.name, is not on the list`);
    await endsWell();
  });
});

// Check 6.
describe('after joining branches that changed the list', () => {
  const oneEach: PeopleRecordCase[] = [
    { id: 'a1', list: [pedro] },
    { id: 'a2', after: ['a1'], list: [marta, pedro], add: [marta] },
    { id: 'a3', after: ['a1'], list: [ana, pedro], add: [ana] },
  ];

  it('nobody who is only in one of them can answer, and check names each one', async () => {
    await save(...oneEach);
    name = marta;
    expect(await refused(confirm)).toContain(`who can answer:\n  ${pedro}`);
    expect(await refused(() => ask('add', marta))).toContain(`who can answer:\n  ${pedro}`);
    const { problems } = await checkClaims({ store, anchoring });
    expect(problems).toHaveLength(1);
    expect(problems[0]?.names).toEqual([ana, marta]);
  });

  it.each<[string, Change, string[], { list: string[]; out: string[] }]>([
    ['adding both', 'add', [marta, ana], { list: [ana, marta, pedro], out: [] }],
    ['adding one of them', 'add', [marta], { list: [marta, pedro], out: [ana] }],
    ['adding only themselves', 'add', [pedro], { list: [pedro], out: [ana, marta] }],
    ['adding somebody new', 'add', [ada], { list: [ada, pedro], out: [ana, marta] }],
    ['removing one of them, which takes the other out too', 'remove', [marta], { list: [pedro], out: [ana] }],
  ])('any change settles it, and the question names who stays out: %s', async (_what, what, names, { list, out }) => {
    await save(...oneEach);
    const question = await ask(what, ...names);
    expect(question).toMatchObject({ now: [pedro], list, out, last: [last('a2'), last('a3')] });
    const { changeRecord } = await changePeople(context, question);
    expect(changeRecord.delta).toMatchObject([{ after: [change('a2'), change('a3')], list, [what]: [...names].sort() }]);
    expect(await peopleNow()).toMatchObject({ list, last: [changeRecord.id], inSome: list });
    await endsWell();
  });

  it('nobody can change it when nobody is in all of them, and whoever is in one can start it again', async () => {
    await save({ id: 'a1', list: [ada, pedro] }, { id: 'a2', after: ['a1'], list: [ada], add: [], remove: [pedro] }, { id: 'a3', after: ['a1'], list: [pedro], add: [], remove: [ada] });
    for (const what of ['add', 'remove'] as const) {
      expect(await refused(() => ask(what, ada))).toContain(`Any of these can start it again with ctxdoc people start:\n  ${ada}\n  ${pedro}`);
    }
    name = marta;
    expect(await refused(() => askToStartPeople(context))).toContain(`${marta} is in none of the last records`);
    name = pedro;
    await startPeople(context, await askToStartPeople(context));
    expect(await listNow()).toEqual([pedro]);
    await endsWell();
  });

  it('whoever is in none of them cannot be removed', async () => {
    await save(...oneEach);
    expect(await refused(() => ask('remove', ada))).toContain(`not on it:\n  ${ada}\n`);
  });
});

// Check 7.
describe('between the question and the answer', () => {
  beforeEach(() => save({ id: 'a1', list: [ada, pedro] }));

  const happenings: [string, () => Promise<unknown>][] = [
    ['somebody is added', () => as(ada, () => add(ana))],
    ['who answers is removed', () => as(ada, () => remove(pedro))],
    ['somebody is added and taken out again, which leaves the same list', () => as(ada, async () => { await add(ana); await remove(ana); })],
    ['a record of another branch arrives', () => save({ id: 'b1', list: [ada, pedro] })],
    ['somebody else makes the same change', () => as(ada, () => add(marta))],
  ];

  it.each(happenings.flatMap(([when, happens]) => ([['add', marta], ['remove', ada]] as const).map(([what, who]) => [what, when, who, happens] as const)))(
    'saves nothing to %s when %s',
    async (what, _when, who, happens) => {
      const shown = await ask(what, who);
      await happens();
      name = pedro;
      expect(await refused(() => changePeople(context, shown))).toMatch(startAgain);
    },
  );

  it('saves nothing when the name in git changes to another one of the list', async () => {
    const shown = await ask('add', marta);
    name = ada;
    expect(await refused(() => changePeople(context, shown))).toMatch(startAgain);
  });

  it('saves no answer of somebody who was removed while the question of confirm was open', async () => {
    await as(pedro, () => add(marta));
    name = marta;
    const shown = await askToConfirm(context, rule);
    await as(pedro, () => remove(marta));
    name = marta;
    expect(await refused(() => confirmClaim(context, shown))).toMatch(startAgain);
  });

  it('reads everything again with the store taken', async () => {
    const shown = await ask('add', marta);
    let taken = false;
    const watched: Store = {
      ...store,
      exclusively: (work) => store.exclusively(async () => { taken = true; return work().finally(() => { taken = false; }); }),
      files: (kind) => { expect(taken).toBe(true); return store.files(kind); },
      write: (kind, id, what) => { expect(taken).toBe(true); return store.write(kind, id, what); },
    };
    await changePeople({ ...context, store: watched }, shown);
    expect(await listNow()).toEqual([ada, marta, pedro]);
  });
});

// Check 8.
describe('two people who change the list at once', () => {
  it('leave one record each time, and the other has to start again', async () => {
    await save({ id: 'a1', list: [ada, pedro] });
    for (let round = 0; round < 20; round += 1) {
      const records = (await store.list('change')).length;
      const each = await Promise.all(
        [ada, pedro].map(async (who) => {
          const its = { ...context, nameInGit: () => Promise.resolve(who) };
          return { its, shown: await askToChangePeople(its, { change: 'add', names: [`${who} ${String(round)}`] }) };
        }),
      );
      const ends = await Promise.allSettled(each.map(({ its, shown }) => changePeople(its, shown)));
      const failed = ends.flatMap((end) => (end.status === 'rejected' ? [String(end.reason)] : []));
      expect(failed).toEqual([expect.stringContaining('start again')]);
      expect(await store.list('change')).toHaveLength(records + 1);
      await endsWell();
    }
    expect(await listNow()).toHaveLength(22);
  });
});

// Check 9.
describe('the names of the command', () => {
  const hidden = 'Mar\u200Bta Example';
  const [joined, apart] = ['Zo\u00EB Example', 'Zoe\u0308 Example'];

  it.each<[string, Change, string[], string]>([
    ['somebody who is on it', 'add', [pedro], `somebody who is already on the list of who can answer cannot be added again. Nothing was saved\nalready on it:\n  ${pedro}\nwho can answer:\n  ${marta}\n  ${pedro}`],
    ['one new and one who is on it', 'add', [ana, pedro], `already on it:\n  ${pedro}\nwho can answer:`],
    ['somebody who is not on it', 'remove', [ana], `somebody who is not on the list of who can answer cannot be removed. Nothing was saved\nnot on it:\n  ${ana}\nwho can answer:\n  ${marta}\n  ${pedro}`],
    ['one who is on it and one who is not', 'remove', [marta, ana], `not on it:\n  ${ana}\nwho can answer:`],
    ['other capital letters', 'remove', ['marta example'], 'not on it:\n  marta example\n'],
    ['a character that is not seen', 'remove', [hidden], `not on it:\n  ${hidden}\n`],
    ['nothing at all', 'add', [], 'no name was given. Nothing was saved'],
    ['an empty name', 'add', [''], 'one of the names cannot be on the list of who can answer. Nothing was saved\nname 1 must be a name'],
    ['only spaces', 'add', [ana, ' \u00A0 '], 'name 2 must be a name'],
    ['a line break', 'add', ['Ana\nExample'], 'name 1 has a line break (U+000A) at character 4'],
    ['a control character', 'remove', ['Ana\u001B[2K'], 'name 1 has a control character (U+001B)'],
  ])('are refused, and nothing is saved: %s, %s', async (_what, what, names, why) => {
    await save({ id: 'a1', list: [marta, pedro] });
    expect(await refused(() => ask(what, ...names))).toContain(why);
  });

  it.each(['add', 'remove'] as const)('are refused with an e-mail in one, which is not repeated: %s', async (what) => {
    await save({ id: 'a1', list: [marta, pedro] });
    for (const email of ['ana@example.com', 'Ana <ana@example.com>', 'ana\uFF20example.com', 'ana@example.com\n']) {
      const why = await refused(() => ask(what, marta, email));
      expect(why).toContain('name 2 holds an e-mail, and only names are stored');
      expect(why).not.toContain('ana');
    }
  });

  it('are one person when only the spaces or the way of writing an accent change', async () => {
    await save({ id: 'a1', list: [pedro, joined] });
    for (const same of [joined, apart, ' Zo\u00EB   Example ']) {
      expect(await refused(() => ask('add', same))).toContain(`already on it:\n  ${joined}\n`);
      expect(await ask('remove', same)).toMatchObject({ names: [joined], list: [pedro] });
    }
    expect(await ask('add', 'Ana  Example', ana, ` ${ana}`)).toMatchObject({ names: [ana], alike: [] });
  });

  it('are as many people as arguments: a comma does not part one, and a space with no quotes does', async () => {
    await save({ id: 'a1', list: [pedro] });
    expect(await ask('add', 'Example, Marta')).toMatchObject({ names: ['Example, Marta'], list: ['Example, Marta', pedro] });
    expect(await ask('add', 'Marta', 'Example')).toMatchObject({ names: ['Example', 'Marta'] });
  });

  it('bring a warning, and are not refused, when they look like another one', async () => {
    await save({ id: 'a1', list: [marta, pedro] });
    const alike = async (...names: string[]): Promise<unknown> => (await ask('add', ...names)).alike;
    expect(await alike('marta example')).toEqual([{ name: 'marta example', like: marta }]);
    expect(await alike(hidden)).toEqual([{ name: hidden, like: marta }]);
    expect(await alike('MARTA \u202E Example')).toEqual([{ name: 'MARTA \u202E Example', like: marta }]);
    expect(await alike('Ana', 'ana')).toEqual([{ name: 'ana', like: 'Ana' }]);
    expect(await alike(ana, 'M\u00E1rta Example')).toEqual([]);
    await add('marta example');
    expect(await listNow()).toEqual([marta, pedro, 'marta example']);
    expect(await ask('remove', 'marta example')).toMatchObject({ list: [marta, pedro], alike: [{ name: 'marta example', like: marta }] });
    await endsWell();
  });

  it.each([
    ['the sharp s and its capital', 'Gro\u00DF Example', 'GRO\u1E9E EXAMPLE'],
    ['the sharp s and the two letters that are its capitals', 'Gro\u00DF Example', 'GROSS EXAMPLE'],
    ['its capital and those two letters', 'GRO\u1E9E EXAMPLE', 'gross example'],
    // In capitals and back, the first is three characters and the second is two.
    ['accents that a change of capitals takes apart', '\u0390 Example', '\u03AA\u0301 Example'],
  ])('bring it whatever the capital letters are made of: %s', async (_what, one, two) => {
    await save({ id: 'a1', list: [pedro, one].sort() });
    expect((await ask('add', two)).alike).toEqual([{ name: two, like: one }]);
    await save({ id: 'a2', after: ['a1'], list: [pedro, two].sort(), add: [two], remove: [one] });
    expect((await ask('add', one)).alike).toEqual([{ name: one, like: two }]);
  });

  it('bring one warning, and not two, when both are of the command and the last records do not say the same', async () => {
    const small = 'marta example';
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [marta, pedro], add: [marta] }, { id: 'a3', after: ['a1'], list: [pedro, small], add: [small] });
    expect((await ask('remove', marta, small)).alike).toEqual([{ name: small, like: marta }]);
  });

  it('bring it too when the other one is in only some of the last records', async () => {
    await save({ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [marta, pedro], add: [marta] }, { id: 'a3', after: ['a1'], list: [ana, pedro], add: [ana] });
    expect(await ask('add', 'marta example')).toMatchObject({ out: [ana, marta], alike: [{ name: 'marta example', like: marta }] });
  });

  it('bring another one when nothing of them is seen', async () => {
    await save({ id: 'a1', list: [pedro] });
    expect(await ask('add', '\u200B', '\u2800', ana)).toMatchObject({ names: [ana, '\u200B', '\u2800'], nothingSeen: ['\u200B', '\u2800'], alike: [] });
    for (const unseen of ['\u00AD', '\uFEFF', '\u200B \u200B']) expect(await ask('add', unseen, ana)).toMatchObject({ nothingSeen: [unseen], alike: [] });
  });
});
