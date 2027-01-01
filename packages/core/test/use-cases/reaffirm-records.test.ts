import { beforeEach, describe, expect, it } from 'vitest';
import {
  addCapability,
  addClaim,
  askToConfirm,
  askToUnlink,
  checkClaims,
  claimsOfFile,
  confirmClaim,
  createMemoryStore,
  encodeId,
  initStore,
  linesOfWhy,
  linkClaim,
  lintStore,
  parseDocument,
  readCapability,
  readRecorded,
  renderStoreViews,
  serializeDocument,
  showCapability,
  tiesBefore,
  unlinkClaim,
  type Anchoring,
  type ChangeRecord,
  type Claim,
  type CodeText,
  type ConfirmContext,
  type ShownClaim,
  type Store,
  type TestResolution,
  type UnlinkInput,
  type Unresolved,
} from '../../src/index.js';
import { peopleRecord } from '../../src/testing/index.js';
import { reaffirmByHand } from './reaffirm-by-hand.js';
import { unmarked, asCheckNames, asLintNames } from '../as-shown.js';

// ADR-0024, "What is kept of an answer" and "Every answer has its record": what everything that reads the records says of
// an answer that reaffirms. Its record is written by the test.

const agent = { type: 'agent', name: 'Claude Code', model: 'a-model' } as const;
const [ada, pedro] = ['Ada Example', 'Pedro Example'];
const [price, notice, whole] = ['src/pricing.ts#priceOrder', 'src/notice.ts#sendNotice', 'src/limits.ts'];
const bulkTest = 'test/pricing.test.ts#takes 10 % off';
const [pricing, rule] = ['order-pricing', 'clm-00000002'];
const text = 'Five or more copies get 10% off.';
const added = 'changes/2026-12-26-chg-00000001.yaml';

let store: Store;
let context: ConfirmContext;
/** What each target has now. */
let code: Map<string, string>;
/** The files of changes/ that nobody finds. */
let deleted: Set<string>;
let now: string;
let who: string;

function valueOf(target: string): Promise<Extract<TestResolution, { ok: true }> | Unresolved> {
  const found = code.get(target);
  return Promise.resolve(found === undefined ? { ok: false, reason: 'not-there', problem: 'write it well' } : { ok: true, fingerprint: `v1:${found}`, pieces: [] });
}
async function textOf(target: string): ReturnType<CodeText['textOf']> {
  const found = await valueOf(target);
  return found.ok ? { ok: true, passages: [{ line: 3, text: found.fingerprint }] } : found;
}
const anchoring: Anchoring & CodeText = {
  resolve: ({ path, symbol }) => valueOf(`${path}#${symbol}`),
  resolveSignature: async ({ path, symbol }) => {
    const found = await valueOf(`${path}#${symbol}`);
    return found.ok ? { ...found, leavesOut: true, returnsNotWritten: [] } : found;
  },
  resolveFile: valueOf,
  resolveTest: ({ path, title }) => valueOf(`${path}#${title}`),
  textOf: (path, symbol) => textOf(symbol === undefined ? path : `${path}#${symbol}`),
  textOfTest: (path, title) => textOf(`${path}#${title}`),
};

beforeEach(async () => {
  let next = 0;
  [now, who] = ['2026-12-26T09:00:00Z', ada];
  code = new Map([[price, 'sum'], [notice, 'twice'], [whole, '5'], [bulkTest, '9000']]);
  deleted = new Set();
  const memory = createMemoryStore();
  store = { ...memory, files: async (kind) => (await memory.files(kind)).filter(({ name }) => kind !== 'change' || !deleted.has(`changes/${name}`)) };
  context = {
    store,
    anchoring,
    clock: { now: () => new Date(now) },
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, (next += 1)]) },
    nameInGit: () => Promise.resolve(who),
  };
  await initStore(store, { project: 'sample-app' });
  const people = peopleRecord({ id: 'a1', list: [ada, pedro] });
  await store.write('change', people.name, people.text);
  await addCapability(store, { id: pricing, title: 'Order price', summary: 'The price.', owners: [], paths: [] });
  await addClaim(context, {
    ...{ capability: pricing, kind: 'rule', audience: 'both', text, alternatives: [], actor: agent },
    ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
  });
});

/** Each step is some minutes after the one before, and gives the file of its record. */
function later(name = who): void {
  now = new Date(Date.parse(now) + 600_000).toISOString().replace('.000Z', 'Z');
  who = name;
}
async function link(...targets: readonly string[]): Promise<string> {
  later();
  return (await linkClaim(context, { claim: rule, targets, actor: agent })).changeFile;
}
async function linkTest(): Promise<string> {
  later();
  return (await linkClaim(context, { claim: rule, targets: [], tests: [{ target: bulkTest, strength: 'asserts-real' }], actor: agent })).changeFile;
}
async function confirm(): Promise<string> {
  later(ada);
  return (await confirmClaim(context, await askToConfirm(context, rule))).changeFile;
}
const asked = (...targets: readonly string[]): UnlinkInput => ({ claim: rule, targets, tests: [], reason: 'It is of another one.' });
async function letGo(...targets: readonly string[]): Promise<string> {
  later(ada);
  return (await unlinkClaim(context, await askToUnlink(context, asked(...targets)))).changeFile;
}
function reaffirm(more: { lost?: readonly string[]; half?: boolean; name?: string } = {}): Promise<string> {
  later();
  return reaffirmByHand(store, {
    ...{ capability: pricing, claim: rule, change: context.ids.next('chg'), name: pedro, recordedAt: now },
    ...{ valueOf: ({ target }) => `v1:${code.get(target) ?? ''}`, ...more },
  });
}

const idOf = (file: string): string => file.replace(/^changes\//, '').replace(/\.yaml$/, '');
const changeOf = (file: string): string => idOf(file).slice('2026-12-26-'.length);
async function claimNow(): Promise<Claim> {
  const [claim] = (await readCapability(store, pricing)).claims;
  if (claim === undefined) throw new Error('there is none');
  return claim;
}
async function editClaim(change: (claim: Claim) => Claim): Promise<void> {
  const capability = await readCapability(store, pricing);
  await store.write('capability', pricing, serializeDocument('capability', { ...capability, claims: capability.claims.map(change) }));
}
async function editRecord(file: string, change: (record: Extract<ChangeRecord, { status: unknown }>) => ChangeRecord, to = file): Promise<void> {
  const read = parseDocument('changeRecord', (await store.read('change', idOf(file))) ?? '');
  if (!read.ok) throw new Error(read.problems.join());
  if (!('status' in read.value)) throw new Error('expected a claim record');
  await store.write('change', idOf(to), serializeDocument('changeRecord', change(read.value)));
}

const shown = async (): Promise<ShownClaim> => {
  const [claim] = (await showCapability({ store, anchoring }, pricing)).claims;
  if (claim === undefined) throw new Error('there is none');
  return claim;
};
/** What lint says, once it is sure that check says the same. */
async function problems(): Promise<string[]> {
  const said = await lintStore(store);
  expect(asLintNames((await checkClaims({ store, anchoring })).problems)).toEqual(asCheckNames(said));
  return said.map(({ file, problem }) => `${file}: ${unmarked(problem)}`);
}
const says = (reason: string): string => `capabilities/${pricing}.yaml: claim ${rule} ${reason}`;
/** The status, by whom, and what gives the value of before of each tie. */
async function state(): Promise<{ status: string; by: string | undefined; before: (string | undefined)[] }> {
  const { status, provenance } = await shown();
  const ties = tiesBefore(await claimNow(), await readRecorded(store));
  return { status, by: provenance.confirmedBy?.name, before: ties.map(({ tie, confirmed }) => ('because' in tie ? tie.because : [tie.fingerprint, confirmed?.name].join())) };
}
async function isConfirmedByPedro(): Promise<void> {
  expect(await problems()).toEqual([]);
  expect(await shown()).toMatchObject({ status: 'confirmed', provenance: { confirmedBy: { name: pedro } } });
}

describe('a claim whose last answer reaffirms it', () => {
  it('is confirmed by who did it, in everything that shows it, until its code changes again', async () => {
    await link(price);
    await linkTest();
    await confirm();
    code.set(price, 'other');
    expect((await shown()).status).toBe('in-doubt');
    await reaffirm();

    await isConfirmedByPedro();
    expect(await checkClaims({ store, anchoring })).toMatchObject({ problems: [], toReview: [] });
    expect(linesOfWhy(await shown())).toEqual([`Confirmed by ${pedro} on 2026-12-26`]);
    expect((await shown()).tests).toEqual((await claimNow()).tests);
    expect(await claimsOfFile({ store, anchoring, files: { find: (path) => Promise.resolve({ ok: true, file: path }) } }, 'src/pricing.ts')).toMatchObject([{ claims: [{ status: 'confirmed' }] }]);
    await renderStoreViews({ store, anchoring });
    expect(await store.read('view', `${pricing}.technical`)).toMatch(new RegExp(`_\\(confirmed, ${rule}\\)_`));
    expect(await state()).toEqual({ status: 'confirmed', by: pedro, before: [`v1:other,${pedro}`, `v1:9000,${pedro}`] });
    await expect(askToConfirm(context, rule)).rejects.toMatchObject({ message: `${rule} is already confirmed. Nothing was saved`, problems: [`Confirmed by ${pedro} on 2026-12-26`] });

    code.set(price, 'more');
    expect(await problems()).toEqual([]);
    expect((await shown()).status).toBe('in-doubt');
    await expect(askToConfirm(context, rule)).rejects.toMatchObject({ message: `${rule} is in doubt, so it cannot be confirmed. Nothing was saved` });
  });

  it('is in doubt when it is not what that answer left, and each thing is said against it', async () => {
    await link(price);
    await confirm();
    const file = await reaffirm();
    const good = await claimNow();
    const cases: [change: Partial<Claim>, reason: string][] = [
      [{ text: 'Six or more.' }, `has another text than ${file}, its last answer: put back "${text}"`],
      [{ status: 'inferred' }, `has another status than ${file}, its last answer: put back "confirmed"`],
      [{ provenance: { ...good.provenance, confirmedBy: { type: 'human', name: ada } } }, `has another confirmedBy than ${file}, its last answer: put back "${pedro}"`],
      [{ provenance: { ...good.provenance, confirmedAt: '2026-12-26T09:20:00Z' } }, `has another confirmedAt than ${file}, its last answer: put back "${now}"`],
      [{ anchors: [{ target: price, mode: 'body', fingerprint: 'v1:mine' }] }, `is tied to ${price} with another fingerprint than ${file}: put back "v1:sum"`],
      [{ anchors: [] }, `is not tied to ${price}, and ${file}, its last answer, has that tie: ctxdoc check says what to do`],
    ];
    for (const [change, reason] of cases) {
      await editClaim(() => ({ ...good, ...change }));
      expect(await problems()).toEqual([says(reason)]);
      expect((await shown()).status).toBe('in-doubt');
    }
  });

  it('takes a link after it, and link puts back a tie of it only with its value', async () => {
    await link(price);
    await confirm();
    code.set(price, 'other');
    await reaffirm();
    const { anchors } = await claimNow();
    await link(notice);
    await isConfirmedByPedro();

    await editClaim((claim) => ({ ...claim, anchors: claim.anchors.filter(({ target }) => target !== price) }));
    code.set(price, 'sum');
    await expect(link(price)).rejects.toThrow();
    code.set(price, 'other');
    await link(price);
    expect((await claimNow()).anchors).toEqual(expect.arrayContaining(anchors));
    await isConfirmedByPedro();
  });

  it('has no doubt left from before: what is wrong later is mended piece by piece', async () => {
    await link(price, notice);
    code.set(price, 'other');
    await letGo(notice);
    expect((await claimNow()).status).toBe('in-doubt');
    const file = await reaffirm();
    await isConfirmedByPedro();
    await editClaim((claim) => ({ ...claim, status: 'inferred' }));
    expect(await problems()).toEqual([says(`has another status than ${file}, its last answer: put back "confirmed"`)]);
  });

  it('counts one copy of its record, the one with the right name, whatever the other one says', async () => {
    await link(price);
    await confirm();
    code.set(price, 'other');
    const file = await reaffirm();
    await editRecord(
      file,
      (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'reaffirm' ? { ...one, text: 'Six or more.', anchors: [{ target: notice, mode: 'body', fingerprint: 'v1:twice' }] } : one)) }),
      'changes/copy.yaml',
    );
    expect(await problems()).toEqual([expect.stringMatching(/^changes\/copy\.yaml: .* has the right name and counts/)]);
    expect(await state()).toEqual({ status: 'confirmed', by: pedro, before: [`v1:other,${pedro}`] });
  });
});

describe('a claim that was reaffirmed, and then let go of a tie', () => {
  it('is still confirmed by who reaffirmed it, with what that one left as before', async () => {
    await link(price, notice);
    await confirm();
    code.set(price, 'other');
    await reaffirm();
    await letGo(notice);
    await isConfirmedByPedro();
    expect(await state()).toEqual({ status: 'confirmed', by: pedro, before: [`v1:other,${pedro}`, `v1:twice,${pedro}`] });
  });

  it('is in doubt when it does not say who that was, or has a text that they did not confirm', async () => {
    await link(price, notice);
    await confirm();
    const file = await reaffirm();
    const good = await claimNow();
    await editClaim((claim) => ({ ...claim, text: 'Six or more.' }));
    await letGo(notice);
    await editClaim((claim) => ({ ...claim, text: 'Seven or more.' }));
    expect(await problems()).toEqual([says(`has another text than ${file}, which confirmed it: put back "${text}"`)]);
    await editClaim((claim) => ({ ...claim, text }));
    expect(await problems()).toEqual([]);
    await editClaim((claim) => ({ ...claim, provenance: { ...good.provenance, confirmedBy: { type: 'human', name: ada } } }));
    expect(await problems()).toEqual([says(`has another confirmedBy than ${file}, which confirmed it: put back "${pedro}"`)]);
  });

  it('stays in doubt when it was in doubt then, also when the code goes back', async () => {
    await link(price, notice);
    await confirm();
    await reaffirm();
    code.set(price, 'other');
    const file = await letGo(notice);
    code.set(price, 'sum');
    expect(await problems()).toEqual([]);
    expect(linesOfWhy(await shown()).join()).toContain(file);
    expect(await state()).toMatchObject({ status: 'in-doubt', before: [`v1:sum,${pedro}`, `v1:twice,${pedro}`] });
  });
});

describe('each record that is not there, of a claim that was confirmed and then reaffirmed', () => {
  let records: Record<'added' | 'linked' | 'confirmed' | 'reaffirmed', string>;
  const good = { status: 'confirmed', by: pedro, before: [`v1:other,${pedro}`] };
  beforeEach(async () => {
    const [linked, confirmed] = [await link(price), await confirm()];
    code.set(price, 'other');
    records = { added, linked, confirmed, reaffirmed: await reaffirm() };
  });

  it.each<[keyof typeof records, object, (its: string) => string[]]>([
    ['added', good, () => [`refers to change chg-00000001, which has no change record: put back ${added}`]],
    ['linked', good, () => []],
    ['confirmed', good, (change) => [`has an answer in ${change}, before its last one, which has no change record: put it back`]],
    ['reaffirmed', { status: 'in-doubt', by: undefined, before: ['record-not-there'] }, (change) => [`has its last answer in ${change}, which has no change record: put `]],
  ])('%s', async (which, expected, named) => {
    deleted.add(records[which]);
    expect(await state()).toEqual(expected);
    expect(await problems()).toEqual(named(changeOf(records[which])).map((reason) => expect.stringContaining(says(reason)) as string));
  });
});

describe('a record that an answer says was lost', () => {
  const addIsMissing = [expect.stringContaining('refers to change chg-00000001, which has no change record') as string];

  it('is not named when that answer is on the way back from the last one, and nothing fails when it comes back', async () => {
    await link(price, notice, whole);
    const first = await confirm();
    deleted.add(added).add(first);
    expect(await problems()).toHaveLength(2);
    await reaffirm({ lost: ['chg-00000001', changeOf(first)] });
    await isConfirmedByPedro();
    // Also past the answers after it, those that let go and those that confirm.
    await letGo(notice);
    await isConfirmedByPedro();
    await reaffirm();
    await isConfirmedByPedro();

    deleted.delete(first);
    await isConfirmedByPedro();
    deleted.clear();
    await isConfirmedByPedro();
  });

  it('is named when that answer has only the other one', async () => {
    await link(price);
    const first = await confirm();
    deleted.add(added).add(first);
    await reaffirm({ lost: ['chg-00000001'] });
    expect(await problems()).toEqual([expect.stringContaining(`has an answer in ${changeOf(first)}, before its last one, which has no change record`)]);
  });

  it('is named when that answer was saved by half, or is of the side that was left out', async () => {
    await link(price);
    await confirm();
    deleted.add(added);
    await reaffirm({ lost: ['chg-00000001'], half: true });
    expect(await problems()).toEqual(addIsMissing);
    await reaffirm();
    expect(await problems()).toEqual(addIsMissing);
  });

  it('is named again when that answer is not there either', async () => {
    await link(price);
    await confirm();
    deleted.add(added);
    const middle = await reaffirm({ lost: ['chg-00000001'] });
    await reaffirm();
    expect(await problems()).toEqual([]);
    deleted.add(middle);
    expect(await problems()).toEqual([...addIsMissing, expect.stringContaining(`has an answer in ${changeOf(middle)}, before its last one`)]);
  });

  it('is named when that answer is in two files and only one of them says so', async () => {
    await link(price);
    await confirm();
    deleted.add(added);
    const file = await reaffirm({ lost: ['chg-00000001'] });
    await editRecord(file, (record) => record, 'changes/one.yaml');
    await editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => { const its = { ...one }; if (its.op === 'reaffirm') delete its.lost; return its; }) }), 'changes/other.yaml');
    deleted.add(file);
    expect((await problems()).filter((one) => one.startsWith('capabilities/'))).toEqual(addIsMissing);
  });

  it('leaves no doubt when it comes back and had one, though the answer that came after it is not there', async () => {
    await link(price, notice);
    code.set(price, 'other');
    const doubt = await letGo(notice);
    deleted.add(doubt);
    const middle = await reaffirm({ lost: [changeOf(doubt)] });
    const last = await reaffirm({ lost: [changeOf(doubt)] });
    deleted.delete(doubt);
    deleted.add(middle);
    expect(await state()).toMatchObject({ status: 'confirmed', by: pedro });
    await editClaim((claim) => ({ ...claim, status: 'inferred' }));
    expect(await problems()).toContain(says(`has another status than ${last}, its last answer: put back "confirmed"`));
  });
});
