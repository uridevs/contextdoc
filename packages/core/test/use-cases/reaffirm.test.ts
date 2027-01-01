import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  askToChangePeople,
  askToConfirm,
  askToReaffirm,
  askToUnlink,
  changePeople,
  checkClaims,
  confirmClaim,
  createMemoryStore,
  encodeId,
  initStore,
  linesOfWhy,
  linkClaim,
  lintStore,
  parseDocument,
  readCapability,
  renderCapabilityViews,
  reaffirmClaim,
  serializeDocument,
  showCapability,
  unlinkClaim,
  type Anchoring,
  type ChangeRecord,
  type Claim,
  type CodeText,
  type ConfirmContext,
  type DeltaOp,
  type LinkClaimInput,
  type ReaffirmQuestion,
  type ShownClaim,
  type Store,
  type TestResolution,
  type UnlinkInput,
  type Unresolved,
} from '../../src/index.js';
import { asShown, unmarked } from '../as-shown.js';
import { peopleRecord } from '../../src/testing/index.js';

// Story 02-07. ADR-0025, "What an answer does", "Changing a tie does not clear a doubt" and "The code of before"; ADR-0024, "What is kept of an answer".

const agent = { type: 'agent', name: 'Claude Code', model: 'a-model' } as const;
const [ada, pedro, marta] = ['Ada Example', 'Pedro Example', 'Marta Example'];
const [price, notice, whole] = ['src/pricing.ts#priceOrder', 'src/notice.ts#sendNotice', 'src/limits.ts'];
const [bulkTest, taxTest] = ['test/pricing.test.ts#takes 10 % off', 'test/pricing.test.ts#adds the tax'];
const [pricing, rule] = ['order-pricing', 'clm-00000002'];
const text = 'Five or more copies get 10% off.';
const reason = 'It gives the same, written in another way.';

type There = string | Unresolved | { value: string; stoppedBy: { word: string; line: number } };

let store: Store;
let context: ConfirmContext;
/** What each target has now, or why nothing can be said of it. */
let code: Map<string, There>;
/** The rules of a new value. A stored one is compared under its own, v1 or v2. */
let newest: string;
/** The files of changes/ that nobody finds. */
let deleted: Set<string>;
let now: string;
let who: string | undefined;

const notThere: Unresolved = { ok: false, reason: 'not-there', problem: 'write it well' };
const unreadable: Unresolved = { ok: false, reason: 'cannot-be-read', problem: 'line 2: something is missing' };
const newer: Unresolved = { ok: false, reason: 'cannot-be-compared', problem: 'Update ContextDoc' };

function valueOf(target: string, rules = newest): Promise<Extract<TestResolution, { ok: true }> | Unresolved> {
  const found = code.get(target) ?? notThere;
  if (typeof found !== 'string' && 'ok' in found) return Promise.resolve(found);
  if (!['v1', 'v2'].includes(rules)) return Promise.resolve(newer);
  const its = typeof found === 'string' ? { value: found } : found;
  return Promise.resolve({ ok: true, fingerprint: `${rules}:${its.value}`, pieces: [], ...('stoppedBy' in its && { stoppedBy: its.stoppedBy }) });
}
async function textOf(target: string): ReturnType<CodeText['textOf']> {
  const found = await valueOf(target);
  return found.ok ? { ok: true, passages: textWith(found.fingerprint.slice('v1:'.length)) } : found;
}
const textWith = (value: string): { line: number; text: string }[] => [{ line: 3, text: `text of ${value}` }];
const anchoring: Anchoring & CodeText = {
  resolve: ({ path, symbol }, rules) => valueOf(`${path}#${symbol}`, rules),
  // What comes after a space is inside, and the signature does not see it.
  resolveSignature: async ({ path, symbol }, rules) => {
    const found = await valueOf(`${path}#${symbol}`, rules);
    return found.ok ? { ...found, fingerprint: `${found.fingerprint.split(' ')[0] ?? ''} from outside`, leavesOut: true, returnsNotWritten: [] } : found;
  },
  resolveFile: valueOf,
  resolveTest: ({ path, title }, rules) => valueOf(`${path}#${title}`, rules),
  textOf: (path, symbol) => textOf(symbol === undefined || symbol === '' ? path : `${path}#${symbol}`),
  textOfTest: (path, title) => textOf(`${path}#${title}`),
};

beforeEach(async () => {
  let next = 0;
  [now, who, newest, deleted] = ['2026-12-26T09:00:00Z', ada, 'v1', new Set()];
  code = new Map([[price, 'sum'], [notice, 'twice'], [whole, '5'], [bulkTest, '9000'], [taxTest, '9360']]);
  const memory = createMemoryStore();
  store = { ...memory, files: async (kind) => (await memory.files(kind)).filter((file) => kind !== 'change' || !deleted.has(file.name)) };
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
  await add();
});

/** The record that brings the claim. */
const added = 'changes/2026-12-26-chg-00000001.yaml';
async function add(more: Partial<Pick<Claim, 'kind'>> & { alternatives?: string[] } = {}): Promise<string> {
  const { claim } = await addClaim(context, {
    ...{ capability: pricing, kind: 'rule', audience: 'both', text, alternatives: [], actor: agent },
    ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567', ...more },
  });
  return claim.id;
}

/** Each step is some minutes after the one before, and gives the file of its record. */
function later(): void {
  now = new Date(Date.parse(now) + 600_000).toISOString().replace('.000Z', 'Z');
}
async function link(targets: readonly string[], more: Partial<LinkClaimInput> = {}): Promise<string> {
  later();
  return (await linkClaim(context, { claim: rule, targets, actor: agent, ...more })).changeFile;
}
const linkTest = (target: string, strength: 'asserts-real' | 'runs-only' = 'asserts-real'): Promise<string> => link([], { tests: [{ target, strength }] });
async function confirm(name = ada, claim = rule): Promise<string> {
  later();
  who = name;
  return (await confirmClaim(context, await askToConfirm(context, claim))).changeFile;
}
async function letGo(change: Partial<UnlinkInput>, name = pedro): Promise<string> {
  later();
  who = name;
  return (await unlinkClaim(context, await askToUnlink(context, { claim: rule, targets: [], tests: [], reason: 'It is another.', ...change }))).changeFile;
}
const ask = (claim = rule, why = reason): Promise<ReaffirmQuestion> => askToReaffirm(context, { claim, reason: why });
async function reaffirm(name = pedro, claim = rule): Promise<string> {
  later();
  who = name;
  const { status, why } = await shown(claim);
  if (status === 'in-doubt') expect(why?.whatToDo).toMatch(saysReaffirm(claim));
  return (await reaffirmClaim(context, await ask(claim))).changeFile;
}
/** What every command says of a claim in doubt that can be reaffirmed as it is. */
const orCorrect = (claim: string): string => `If the text needs to change: ctxdoc correct ${claim} --text '<new text>' --reason '<why>'`;
const orRetire = (claim: string): string => `Only if the application no longer does this, a person on the list can retire it. Retiring cannot be undone: ctxdoc retire ${claim} --reason '<why>'`;
const saysReaffirm = (claim = rule): RegExp => new RegExp(`^if (what is missing cannot be put back and )?it is still true, a person on the list of who can answer can say so: ctxdoc reaffirm ${claim} --reason '<why>'(?:\\. ${orCorrect(claim)})?(?:\\. ${orRetire(claim)})?$`);
const idOf = (file: string): string => file.slice('changes/'.length).replace(/\.yaml$/, '');
const changeOf = (file: string): string => idOf(file).slice('2026-12-26-'.length);
const lose = (...files: readonly string[]): void => { files.forEach((file) => deleted.add(`${idOf(file)}.yaml`)); };

async function claimNow(id = rule): Promise<Claim> {
  const claim = (await readCapability(store, pricing)).claims.find((one) => one.id === id);
  if (claim === undefined) throw new Error(`${id} is not there`);
  return claim;
}
async function shown(id = rule): Promise<ShownClaim> {
  const claim = (await showCapability({ store, anchoring }, pricing)).claims.find((one) => one.id === id);
  if (claim === undefined) throw new Error(`${id} is not there`);
  return asShown(claim);
}
async function editClaim(change: (claim: Claim) => Claim, id = rule): Promise<void> {
  const capability = await readCapability(store, pricing);
  await store.write('capability', pricing, serializeDocument('capability', { ...capability, claims: capability.claims.map((one) => (one.id === id ? change(one) : one)) }));
}
async function recordIn(file: string): Promise<Extract<ChangeRecord, { status: unknown }>> {
  const read = parseDocument('changeRecord', (await store.read('change', idOf(file))) ?? '');
  if (!read.ok) throw new Error(read.problems.join());
  if (!('status' in read.value)) throw new Error('expected a claim record');
  return read.value;
}
async function editRecord(file: string, change: (record: Extract<ChangeRecord, { status: unknown }>) => ChangeRecord): Promise<void> {
  await store.write('change', idOf(file), serializeDocument('changeRecord', change(await recordIn(file))));
}
async function operationIn(file: string): Promise<DeltaOp> {
  const [operation] = (await recordIn(file)).delta;
  if (operation === undefined) throw new Error('there is none');
  return operation;
}
/** By hand. */
const takeOut = (target: string): Promise<void> => editClaim((claim) => ({ ...claim, anchors: claim.anchors.filter((tie) => tie.target !== target) }));
/** What was made on the other side is thrown away, but for its records: a conflict where one side was kept whole. */
async function leftOut<T>(other: () => Promise<T>): Promise<T> {
  const side = (await store.read('capability', pricing)) ?? '';
  const given = await other();
  await store.write('capability', pricing, side);
  return given;
}

/** Every document of the store, byte by byte. */
async function stored(): Promise<string> {
  const all: unknown[] = [];
  for (const kind of ['settings', 'capability', 'change', 'view'] as const) {
    for (const id of await store.list(kind)) all.push([kind, id, await store.read(kind, id)]);
  }
  return JSON.stringify(all);
}
/** Why it was refused, all in one text, once it is sure that the store is the same byte by byte. */
async function refused(asking: () => Promise<unknown> = ask, says = 'Nothing was saved'): Promise<string> {
  const before = await stored();
  const error: unknown = await asking().then(() => undefined, (why: unknown) => why);
  if (!(error instanceof CommandError)) throw new Error(`it was not refused: ${String(error)}`);
  expect(await stored()).toBe(before);
  expect(error.message).toContain(says);
  // No command says to do what is refused.
  if (asking === ask && [ada, pedro].some((name) => name === who) && (await claimNow()).status !== 'retired') {
    expect((await shown()).why?.whatToDo ?? '').not.toMatch(saysReaffirm());
  }
  return [error.message, ...error.problems].map(unmarked).join('\n');
}
const problems = async (): Promise<string[]> => (await lintStore(store)).map(({ file, problem }) => `${file}: ${unmarked(problem)}`);
async function isInDoubt(): Promise<void> {
  expect((await shown()).status).toBe('in-doubt');
}
/** Shown as confirmed by whoever it is, and check ends well. */
async function isConfirmedBy(name: string, id = rule): Promise<void> {
  const claim = await shown(id);
  expect(linesOfWhy(claim)).toEqual([`Confirmed by ${name} on ${now.slice(0, 10)}`]);
  expect(claim.status).toBe('confirmed');
  const { problems: wrong, toReview } = await checkClaims({ store, anchoring });
  expect({ wrong, toReview }).toEqual({ wrong: [], toReview: [] });
}

describe('the question', () => {
  it('has the claim, how it is shown and why, each piece of code and each test with its value of before and how it is now, and as whom one answers', async () => {
    await link([price, whole]);
    await linkTest(bulkTest);
    const file = await confirm();
    const confirmed = { name: ada, recordedAt: now, file };
    code.set(price, 'other');
    code.set(bulkTest, '9001');
    who = pedro;

    const before = await stored();
    const claim = await claimNow();
    expect(await ask()).toEqual({
      capability: pricing,
      claim,
      status: 'in-doubt',
      why: [
        `In doubt: ${price}: has changed since it was linked (the whole piece counts)`,
        'Last confirmed by Ada Example on 2026-12-26, which says nothing of its code as it is now',
        `To review: ${bulkTest}: the test, or something around it in its file, has changed since it was linked`,
      ],
      code: [
        { target: price, mode: 'body', fingerprint: 'v1:other', change: 'changed', passages: textWith('other'), before: { target: price, kind: 'code', isTied: true, tie: claim.anchors[0], confirmed, letGo: [] } },
        { target: whole, mode: 'file', fingerprint: 'v1:5', change: 'same', passages: textWith('5'), before: { target: whole, kind: 'code', isTied: true, tie: claim.anchors[1], confirmed, letGo: [] } },
      ],
      tests: [
        { target: bulkTest, strength: 'asserts-real', fingerprint: 'v1:9001', change: 'changed', passages: textWith('9001'), before: { target: bulkTest, kind: 'test', isTied: true, tie: claim.tests?.[0], confirmed, letGo: [] } },
      ],
      letGo: [],
      twice: [],
      putBack: [],
      lost: [],
      reason,
      name: pedro,
      list: [ada, pedro],
    });
    expect(await stored()).toBe(before);
  });

  it('can go through JSON and come back, as a page would send it', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'other');
    await reaffirmClaim(context, JSON.parse(JSON.stringify(await ask())) as ReaffirmQuestion);
    expect((await shown()).status).toBe('confirmed');
  });

  it('says that code tied since the last confirm has been confirmed by nobody', async () => {
    await link([price]);
    await confirm();
    await link([notice]);
    code.set(notice, 'once');
    const { code: its } = await ask();
    expect(its.map(({ change, before: { confirmed } }) => [change, confirmed?.name])).toEqual([['same', ada], ['changed', undefined]]);
  });
});

describe('a yes', () => {
  it('leaves the claim confirmed by who answered, with the code of now and its tests accepted, and one record that says it', async () => {
    await link([price, whole]);
    await linkTest(bulkTest);
    const first = await confirm();
    code.set(price, 'other');
    await isInDoubt();

    const before = await store.list('change');
    const file = await reaffirm();
    const change = changeOf(file);
    const anchors = [{ target: price, mode: 'body', fingerprint: 'v1:other' }, { target: whole, mode: 'file', fingerprint: 'v1:5' }];
    const tests = [{ target: bulkTest, fingerprint: 'v1:9000', strength: 'asserts-real', acceptedIn: change }];
    expect(await claimNow()).toMatchObject({ status: 'confirmed', answeredIn: change, text, anchors, tests, provenance: { confirmedBy: { type: 'human', name: pedro }, confirmedAt: now } });
    expect(await store.list('change')).toHaveLength(before.length + 1);
    expect(await recordIn(file)).toEqual({
      ...{ contextdoc: 1, id: change, origin: 'manual', actor: { type: 'human', name: pedro }, intent: `Reaffirm ${rule} of ${pricing}.` },
      ...{ decisions: [], rules: [], refs: { commits: [] }, files: [], status: 'applied' },
      delta: [{ op: 'reaffirm', claim: rule, recordedAt: now, after: changeOf(first), status: 'confirmed', text, anchors, tests, why: reason }],
    });
    await isConfirmedBy(pedro);
  });

  it('is what the next one compares with: if the code changes again, the claim is in doubt again, and before is what it left', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'other');
    const file = await reaffirm();
    code.set(price, 'sum');
    await isInDoubt();
    const { code: [its] } = await ask();
    expect(its).toMatchObject({ change: 'changed', before: { tie: { fingerprint: 'v1:other' }, confirmed: { name: pedro, file } } });
    await reaffirm(ada);
    await isConfirmedBy(ada);
  });

  it('is good for a claim that nobody has confirmed and whose code changed', async () => {
    await link([price]);
    code.set(price, 'other');
    await reaffirm();
    await isConfirmedBy(pedro);
  });

  it('is good for a confirmed claim with nothing wrong, and for one that never had code', async () => {
    await link([price]);
    await confirm();
    expect(await ask()).toMatchObject({ status: 'confirmed', code: [{ change: 'same' }] });
    await reaffirm();
    await isConfirmedBy(pedro);

    const decision = await add({ kind: 'decision', alternatives: ['A table'] });
    await confirm(ada, decision);
    await reaffirm(pedro, decision);
    await isConfirmedBy(pedro, decision);
  });

  it('writes the value with the newest rules, and compares with before under its own', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    await confirm();
    newest = 'v2';
    code.set(notice, 'once');
    expect((await ask()).code.map(({ change, fingerprint }) => [change, fingerprint])).toEqual([['same', 'v2:sum'], ['changed', 'v2:once']]);
    await reaffirm();
    const { anchors, tests } = await claimNow();
    expect([...anchors, ...(tests ?? [])].map(({ fingerprint }) => fingerprint)).toEqual(['v2:sum', 'v2:once', 'v2:9000']);
    await isConfirmedBy(pedro);
  });

  it('leaves the rest of the capability as it was, and does not stop when another claim changes meanwhile', async () => {
    await link([price]);
    await confirm();
    const question = await ask();
    const other = await add();
    const its = await claimNow(other);
    await reaffirmClaim(context, question);
    expect(await claimNow(other)).toEqual(its);
  });

  it('does not lose the other half when the second write fails: the claim is still in doubt, and it works when it is run again', async () => {
    await link([price]);
    await letGo({ targets: [price] });
    await link([price]);
    code.set(price, 'other');
    await letGo({ targets: [], tests: [] }).catch(() => undefined);
    const question = await ask();
    const write = store.write.bind(store);
    store.write = (kind, id, content) => (kind === 'capability' ? Promise.reject(new CommandError('the disk is full')) : write(kind, id, content));
    const half = await reaffirmClaim(context, question).then(() => undefined, (error: unknown) => error);
    store.write = write;
    expect(half).toMatchObject({ message: expect.stringMatching(/^the disk is full\. Claim clm-00000002 did not change, and only the record of the answer was saved, in changes\/\S+$/) as unknown });
    await isInDoubt();
    await reaffirm();
    await isConfirmedBy(pedro);
  });
});

describe('a doubt that is stored', () => {
  it('ends only with a reaffirm, and not with the old code', async () => {
    await link([price, notice]);
    await confirm();
    code.set(notice, 'once');
    await letGo({ targets: [notice] });
    code.set(notice, 'twice');
    await isInDoubt();
    await reaffirm(ada);
    await isConfirmedBy(ada);
  });

  it('shows what was let go since, with who did it and why, the code of before and the one of now, when it is not tied any more', async () => {
    await link([price, notice, whole]);
    const file = await confirm();
    const confirmed = { name: ada, recordedAt: now, file };
    code.set(notice, 'once');
    const gone = await letGo({ targets: [notice, whole] });
    code.delete(whole);
    const itsLetGo = [{ name: pedro, recordedAt: now, why: 'It is another.', file: gone }];
    const { letGo: its } = await ask();
    expect(its).toEqual([
      { before: { target: notice, kind: 'code', isTied: false, tie: { target: notice, mode: 'body', fingerprint: 'v1:twice' }, confirmed, letGo: itsLetGo }, change: 'changed', now: { ok: true, passages: textWith('once') } },
      { before: { target: whole, kind: 'code', isTied: false, tie: { target: whole, mode: 'file', fingerprint: 'v1:5' }, confirmed, letGo: itsLetGo }, change: 'not-there', now: notThere },
    ]);
    await reaffirm();
    expect((await ask()).letGo).toEqual([]);
  });

  it('shows a test that was let go too, and one with no title', async () => {
    await link([price]);
    await linkTest(bulkTest);
    await confirm();
    await letGo({ tests: [bulkTest] });
    expect((await ask()).letGo).toMatchObject([{ before: { target: bulkTest, kind: 'test' }, change: 'same', now: { ok: true, passages: textWith('9000') } }]);

    await editRecord((await lastOf('unlink')), (record) => ({
      ...record,
      delta: record.delta.map((one) => (one.op === 'unlink' ? { ...one, from: { tests: [...(one.from.tests ?? []), { target: 'test/old.test.ts', fingerprint: 'v1:a' }] } } : one)),
    }));
    expect((await ask()).letGo).toMatchObject([{ before: { target: bulkTest } }, { before: { target: 'test/old.test.ts' }, change: 'not-known', now: { ok: false } }]);
  });

  it('says that the code changed when it was let go and tied again, though its tie has the value of now', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'other');
    await letGo({ targets: [price] });
    await link([price]);
    const { code: [its], letGo: gone } = await ask();
    expect((await claimNow()).anchors).toMatchObject([{ fingerprint: 'v1:other' }]);
    expect(its).toMatchObject({ change: 'changed', before: { tie: { fingerprint: 'v1:sum' }, confirmed: { name: ada }, letGo: [{ name: pedro }] } });
    expect(gone).toEqual([]);
  });

  it('says it of a part of the code too: what counted then, and not what counts now', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'sum inside');
    await letGo({ targets: [price] });
    await link([price], { signature: true });
    expect((await ask()).code).toMatchObject([{ mode: 'signature', change: 'changed', before: { tie: { mode: 'body' } } }]);
    code.set(price, 'sum');
    expect((await ask()).code).toMatchObject([{ mode: 'signature', change: 'same' }]);
  });

  it('says it when the value was changed by hand, and also after an unlink that took it as good', async () => {
    await link([price, notice]);
    await confirm();
    code.set(price, 'other');
    await editClaim((claim) => ({ ...claim, anchors: claim.anchors.map((tie) => (tie.target === price ? { ...tie, fingerprint: 'v1:other' } : tie)) }));
    const changed = { target: price, change: 'changed', before: { tie: { fingerprint: 'v1:sum' } } };
    expect((await ask()).code[0]).toMatchObject(changed);
    await letGo({ targets: [notice] });
    expect((await ask()).code).toMatchObject([changed]);
    await reaffirm();
    await isConfirmedBy(pedro);
  });

  it('says of what is as before that its tie has another value, because then a reason of its status says that it changed', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    await linkTest(taxTest);
    await confirm();
    expect((await ask()).code.every((its) => !('changedSinceTied' in its))).toBe(true);
    [[price, 'other'], [bulkTest, '9001']].forEach(([target = '', value = '']) => code.set(target, value));
    await letGo({ targets: [price], tests: [bulkTest] });
    await link([price]);
    await linkTest(bulkTest);
    expect((await ask()).code.find(({ target }) => target === price)).not.toHaveProperty('changedSinceTied');
    [[price, 'sum'], [bulkTest, '9000']].forEach(([target = '', value = '']) => code.set(target, value));
    const { why, code: its, tests } = await ask();
    expect(why).toContain(`In doubt: ${price}: has changed since it was linked (the whole piece counts)`);
    const those = [...its, ...tests].map(({ target, change, changedSinceTied }) => [target, change, changedSinceTied]);
    expect(those).toHaveLength(4);
    expect(those).toEqual(expect.arrayContaining([[price, 'same', true], [notice, 'same', undefined], [bulkTest, 'same', true], [taxTest, 'same', undefined]]));
  });
});

/** The file of the last record with that operation. */
async function lastOf(op: DeltaOp['op']): Promise<string> {
  for (const id of (await store.list('change')).reverse()) {
    const file = `changes/${id}.yaml`;
    if ((await recordIn(file)).delta.some((one) => one.op === op)) return file;
  }
  throw new Error(`there is no ${op}`);
}

describe('a test that proves nothing now', () => {
  it.each<[string, There, string]>([
    ['is not there', notThere, 'the test is no longer there'],
    ['cannot be read', unreadable, 'line 2: something is missing'],
    ['was tied by a newer version', newer, 'Update ContextDoc'],
    ['is written not to run', { value: '9000', stoppedBy: { word: 'skip', line: 7 } }, 'does not run, because of the "skip" in line 7'],
  ])('is left without the acceptance that it had when it %s, and the question says so', async (_, there, why) => {
    await link([price]);
    await linkTest(bulkTest);
    await linkTest(taxTest);
    await confirm();
    expect((await claimNow()).tests?.every(({ acceptedIn }) => acceptedIn !== undefined)).toBe(true);
    code.set(bulkTest, there);
    code.set(price, 'other');
    expect((await ask()).tests).toMatchObject([{ target: bulkTest, whyNotAccepted: why, fingerprint: 'v1:9000' }, { target: taxTest }]);
    // What check names after the yes, and no other.
    const toBeNamed = (await ask()).tests.flatMap(({ target, staysToReview }) => (staysToReview === true ? [target] : []));
    const file = await reaffirm();
    expect((await claimNow()).tests).toEqual([
      { target: bulkTest, fingerprint: 'v1:9000', strength: 'asserts-real' },
      { target: taxTest, fingerprint: 'v1:9360', strength: 'asserts-real', acceptedIn: changeOf(file) },
    ]);
    expect((await shown()).why?.tests.map(({ target }) => target) ?? []).toEqual(toBeNamed);
    expect(toBeNamed).toEqual(typeof there !== 'string' && 'value' in there ? [] : [bulkTest]);
    expect((await shown()).status).toBe('confirmed');
    expect(await problems()).toEqual([]);
  });
});

describe('what somebody changed by hand', () => {
  it('goes back to what it was in the record of claim add, and the question says each thing', async () => {
    await link([price]);
    await confirm();
    const claim = await claimNow();
    const [recordedAt, atCommit] = ['2026-01-01T00:00:00Z', 'f'.repeat(40)];
    await editClaim((one) => ({
      ...one,
      ...{ kind: 'edge-case', audience: 'product', sources: [{ type: 'pr', ref: '7' }] },
      provenance: { ...one.provenance, recordedBy: { type: 'human', name: marta, email: 'marta@example.com' }, recordedAt, atCommit },
    }));
    await isInDoubt();
    const { putBack } = await ask();
    expect(putBack).toEqual([
      { field: 'kind', now: 'edge-case', before: 'rule', file: added },
      { field: 'audience', now: 'product', before: 'both', file: added },
      { field: 'sources', now: [{ type: 'pr', ref: '7' }], before: claim.sources, file: added },
      { field: 'recordedBy', now: { type: 'human', name: marta }, before: agent, file: added },
      { field: 'recordedAt', now: recordedAt, before: claim.provenance.recordedAt, file: added },
      { field: 'atCommit', now: atCommit, before: claim.provenance.atCommit, file: added },
    ]);
    const file = await reaffirm();
    expect(await claimNow()).toEqual({ ...claim, answeredIn: changeOf(file), provenance: { ...claim.provenance, confirmedBy: { type: 'human', name: pedro }, confirmedAt: now } });
    await isConfirmedBy(pedro);
  });

  it('goes back also when it is the alternatives, one more or none, or the change that brought it', async () => {
    const decision = await add({ kind: 'decision', alternatives: ['A table'] });
    await confirm(ada, decision);
    const { alternatives, provenance: { changeId } } = await claimNow(decision);
    const [put] = [(change: (claim: Claim) => Claim) => editClaim(change, decision)];
    await put((claim) => ({ ...claim, alternatives: ['A table', 'A file'] }));
    expect((await ask(decision)).putBack).toMatchObject([{ field: 'alternatives', now: ['A table', 'A file'], before: ['A table'] }]);
    await put((claim) => { const its = { ...claim }; delete its.alternatives; return its; });
    expect((await ask(decision)).putBack).toMatchObject([{ field: 'alternatives', now: [], before: ['A table'] }]);
    await put((claim) => ({ ...claim, provenance: { ...claim.provenance, changeId: 'chg-00000001' } }));
    expect((await ask(decision)).putBack).toMatchObject([{ field: 'alternatives' }, { field: 'changeId', now: 'chg-00000001', before: changeId }]);
    await reaffirm(pedro, decision);
    expect(await claimNow(decision)).toMatchObject({ alternatives, provenance: { changeId } });
    await isConfirmedBy(pedro, decision);
  });

  it('takes the alternatives out of a claim that never had them, with its kind', async () => {
    await confirm();
    await editClaim((claim) => ({ ...claim, kind: 'decision', alternatives: ['A table'] }));
    await reaffirm();
    expect(await claimNow()).not.toHaveProperty('alternatives');
    await isConfirmedBy(pedro);
  });

  it('does not bring back an e-mail that an old record has, and changes nothing of who wrote it for one', async () => {
    await link([price]);
    await confirm();
    const withEmail = { type: 'human', name: marta, email: 'marta@example.com' } as const;
    const record = await store.read('change', idOf(added));
    await editRecord(added, (one) => ({ ...one, actor: withEmail, delta: one.delta.map((its) => (its.op === 'add' ? { ...its, claim: { ...its.claim, provenance: { ...its.claim.provenance, recordedBy: withEmail } } } : its)) }));
    expect(record).not.toBeUndefined();
    const { putBack } = await ask();
    expect(putBack).toMatchObject([{ field: 'recordedBy', before: { type: 'human', name: marta } }]);
    expect(JSON.stringify(putBack)).not.toContain('@');
    await reaffirm();
    expect((await claimNow()).provenance.recordedBy).toEqual({ type: 'human', name: marta });
    expect((await ask()).putBack).toEqual([]);
  });

  it('is refused when the kind that goes back can have no tests and it has some, which can be let go', async () => {
    const decision = await add({ kind: 'decision' });
    await link([price], { claim: decision });
    await confirm(ada, decision);
    await editClaim((claim) => ({ ...claim, kind: 'rule' }), decision);
    await link([], { claim: decision, tests: [{ target: bulkTest, strength: 'asserts-real' }] });
    expect(await refused(() => ask(decision))).toBe([
      `${decision} cannot be reaffirmed: its kind goes back to decision, and only a rule or an edge case has tests. Nothing was saved`,
      bulkTest,
      `let go first of its test: ctxdoc unlink ${decision} --test '${bulkTest}' --reason '<why>'`,
    ].join('\n'));
    await letGo({ claim: decision, tests: [bulkTest] });
    await reaffirm(pedro, decision);
    await isConfirmedBy(pedro, decision);
  });

  it.each([
    ['a title that a shell reads as another thing', 'test/pricing.test.ts#costs $5 `now`', "'test/pricing.test.ts#costs $5 `now`'"],
    ['a title with quotes', 'test/pricing.test.ts#says "no"', `'test/pricing.test.ts#says "no"'`],
    ['a title with a single quote', "test/pricing.test.ts#it's free", String.raw`'test/pricing.test.ts#it'\''s free'`],
    ['a title with what is not seen', 'test/pricing.test.ts#a\u202eb', "'<that test>'"],
    ['a title of one word', 'test/pricing.test.ts#adds', 'test/pricing.test.ts#adds'],
  ])('and the command that lets go of a test can be copied as it is: %s', async (_, target, inTheCommand) => {
    code.set(target, '1');
    const decision = await add({ kind: 'decision' });
    await editClaim((claim) => ({ ...claim, kind: 'rule' }), decision);
    await link([], { claim: decision, tests: [{ target, strength: 'asserts-real' }] });
    expect(await refused(() => ask(decision))).toContain(`\n${target}\nlet go first of its test: ctxdoc unlink ${decision} --test ${inTheCommand} --reason '<why>'`);
  });

  describe('in the text', () => {
    it('is taken as it is on the screen, and the question has the one that was confirmed, and by whom', async () => {
      await link([price]);
      const file = await confirm();
      const recordedAt = now;
      expect(await ask()).not.toHaveProperty('text');
      await editClaim((claim) => ({ ...claim, text: 'Six or more.' }));
      expect(await ask()).toMatchObject({ claim: { text: 'Six or more.' }, text: { text, file, confirmed: { name: ada, recordedAt } } });
      const last = await reaffirm();
      expect(await claimNow()).toMatchObject({ text: 'Six or more.' });
      expect(await operationIn(last)).toMatchObject({ text: 'Six or more.' });
      await isConfirmedBy(pedro);
      expect(await ask()).not.toHaveProperty('text');
    });

    it('has the one that was confirmed also when an unlink took the other as it was', async () => {
      await link([price, notice]);
      const file = await confirm();
      await editClaim((claim) => ({ ...claim, text: 'Six or more.' }));
      await letGo({ targets: [notice] });
      expect((await ask()).text).toMatchObject({ text, file, confirmed: { name: ada } });
    });

    it('has the one of claim add when nobody confirmed, also after an unlink, and says nobody', async () => {
      await link([price, notice]);
      await editClaim((claim) => ({ ...claim, text: 'Six or more.' }));
      expect((await ask()).text).toEqual({ text, file: added });
      await letGo({ targets: [notice] });
      expect((await ask()).text).toEqual({ text, file: added });
    });

    it('says when nobody can know which one it was', async () => {
      await link([price]);
      const file = await confirm();
      lose(file);
      expect((await ask()).text).toEqual({ because: 'record-not-there' });
      deleted.clear();
      const other = await add();
      await link([price], { claim: other });
      code.set(price, 'other');
      lose(`changes/2026-12-26-${(await claimNow(other)).provenance.changeId}.yaml`);
      expect((await ask(other)).text).toEqual({ because: 'record-not-there' });
    });
  });

  it('is refused when it says which change brought it and that one is discarded, with what check says', async () => {
    await link([price]);
    await confirm();
    await editRecord(added, (record) => ({ ...record, status: 'discarded' }));
    const says = `refers to change chg-00000001, and ${added} was discarded: take the claim out, or put that record back from git as it was`;
    expect(await problems()).toEqual([`capabilities/${pricing}.yaml: claim ${rule} ${says}`]);
    expect(await refused()).toContain(`it ${says}`);
  });

  it('is refused so too when the doubt is stored, and it does not say to take the claim out', async () => {
    await link([price, notice]);
    await confirm();
    code.set(price, 'other');
    await letGo({ targets: [notice] });
    await editRecord(added, (record) => ({ ...record, status: 'discarded' }));
    const why = await refused();
    expect(why).toContain(`it refers to change chg-00000001, and ${added} was discarded: put that record back from git as it was. Without it the claim stays in doubt`);
    expect(why).not.toContain('take the claim out');
  });

  it('is refused when it names a change that did not bring it, and no record did', async () => {
    const file = await link([price]);
    await editClaim((claim) => ({ ...claim, provenance: { ...claim.provenance, changeId: changeOf(file) } }));
    lose(added);
    expect(await refused()).toContain(`it refers to change ${changeOf(file)}, and ${file} did not bring it`);
  });
});

describe('a test', () => {
  type Source = 'person' | 'probe';
  const withSource = <T extends object>(tests: readonly T[], strengthSource: Source): (T & { strengthSource: Source })[] => tests.map((test) => ({ ...test, strengthSource }));
  const handWritten = (strengthSource: Source): Promise<void> => editClaim((claim) => ({ ...claim, tests: withSource(claim.tests ?? [], strengthSource) }));
  const inRecord = async (file: string, strengthSource: Source): Promise<void> =>
    editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'confirm' ? { ...one, tests: withSource(one.tests ?? [], strengthSource) } : one)) }));
  const stored = { target: bulkTest, fingerprint: 'v1:9000', strength: 'asserts-real' };

  it('keeps all that it says of itself and its records say, but for whether it is accepted', async () => {
    await link([price]);
    await linkTest(bulkTest);
    await inRecord(await confirm(), 'person');
    await handWritten('person');
    const question = await ask();
    expect(question.tests[0]).not.toHaveProperty('sourceAfterAYes');
    const file = await reaffirm();
    expect((await claimNow()).tests).toEqual([{ ...stored, strengthSource: 'person', acceptedIn: changeOf(file) }]);
    await isConfirmedBy(pedro);
  });

  it('loses a strengthSource that no record of it has, as the question says', async () => {
    await link([price]);
    await linkTest(bulkTest);
    await confirm();
    await handWritten('probe');
    const question = await ask();
    expect(question.why.join()).toContain('take its strengthSource out');
    expect(question.tests[0]).toMatchObject({ sourceAfterAYes: { is: 'probe' } });
    const file = await reaffirm();
    expect((await claimNow()).tests).toEqual([{ ...stored, acceptedIn: changeOf(file) }]);
    await isConfirmedBy(pedro);
  });

  it('gets back the strengthSource of its records, as the question says', async () => {
    await link([price]);
    await linkTest(bulkTest);
    await inRecord(await confirm(), 'person');
    await handWritten('probe');
    const question = await ask();
    expect(question.tests[0]).toMatchObject({ sourceAfterAYes: { is: 'probe', becomes: 'person' } });
    const file = await reaffirm();
    expect((await claimNow()).tests).toEqual([{ ...stored, strengthSource: 'person', acceptedIn: changeOf(file) }]);
    await isConfirmedBy(pedro);
  });
});

describe('a tie that is there twice', () => {
  it('is left once, with the value of now: of code, the one that covers more, and the question says which', async () => {
    await link([price, notice]);
    await confirm();
    const [body] = (await claimNow()).anchors;
    const signature = { target: price, mode: 'signature', fingerprint: 'v1:sum from outside' } as const;
    await editClaim((claim) => ({ ...claim, anchors: [signature, ...claim.anchors] }));
    code.set(price, 'other');
    const { twice, code: its } = await ask();
    expect(twice).toEqual([{ target: price, kind: 'code', stays: body, goes: [signature] }]);
    expect(its.map(({ target, mode }) => [target, mode])).toEqual([[price, 'body'], [notice, 'body']]);
    await reaffirm();
    expect((await claimNow()).anchors).toEqual([{ target: price, mode: 'body', fingerprint: 'v1:other' }, { target: notice, mode: 'body', fingerprint: 'v1:twice' }]);
    await isConfirmedBy(pedro);
  });

  it('is left once: of a test, the one that proves less, and none that says nothing of it', async () => {
    await link([price]);
    await linkTest(bulkTest);
    await confirm();
    const [strong] = (await claimNow()).tests ?? [];
    if (strong === undefined) throw new Error('there is none');
    const weak = { ...strong, strength: 'runs-only' } as const;
    await editClaim((claim) => ({ ...claim, tests: [strong, weak] }));
    expect((await ask()).twice).toEqual([{ target: bulkTest, kind: 'test', stays: weak, goes: [strong] }]);
    const file = await reaffirm();
    expect((await claimNow()).tests).toEqual([{ ...weak, acceptedIn: changeOf(file) }]);
    await isConfirmedBy(pedro);

    const { target, fingerprint } = strong;
    await editClaim((claim) => ({ ...claim, tests: [weak, { target, fingerprint }] }));
    expect((await ask()).twice).toMatchObject([{ stays: { target, fingerprint }, goes: [weak] }]);
  });

  it('is left once also when both are the same', async () => {
    await link([price]);
    await confirm();
    await editClaim((claim) => ({ ...claim, anchors: [...claim.anchors, ...claim.anchors] }));
    expect((await ask()).twice).toMatchObject([{ target: price, goes: [{ mode: 'body' }] }]);
    await reaffirm();
    await isConfirmedBy(pedro);
  });
});

describe('a record that is not there', () => {
  it('is said, and what brought it is known to be that, and check ends well after it, also when it comes back', async () => {
    await link([price]);
    await confirm();
    lose(added);
    expect((await problems()).join()).toContain('refers to change chg-00000001, which has no change record');
    expect((await shown()).status).toBe('confirmed');
    expect((await ask()).lost).toEqual([{ change: 'chg-00000001', is: 'add', putBack: `put back ${added}, for example from git` }]);
    const file = await reaffirm();
    expect(await operationIn(file)).toMatchObject({ why: reason, lost: ['chg-00000001'] });
    await isConfirmedBy(pedro);
    deleted.clear();
    await isConfirmedBy(pedro);
  });

  it('is said when it is the last answer, or one before it, and check ends well after it, also when it comes back', async () => {
    await link([price, notice]);
    const first = await confirm();
    const second = await letGo({ targets: [notice] });
    for (const [file, change] of [[second, changeOf(second)], [first, changeOf(first)]] as const) {
      const side = await store.read('capability', pricing);
      lose(file);
      await isInDoubt();
      if (file === second) {
        // It was the one that let go of a tie, and nobody can know that now: a yes would put it back.
        expect((await ask()).code.at(-1)).toMatchObject({ target: notice, notInClaim: { mayBeLetGoIn: change } });
      } else {
        expect((await ask()).lost).toEqual([{ change, is: 'answer', putBack: 'put it back, for example from git but not over another file' }]);
        const last = await reaffirm();
        expect(await operationIn(last)).toMatchObject({ after: changeOf(second), lost: [change] });
        await isConfirmedBy(pedro);
      }
      deleted.clear();
      if (file === first) await isConfirmedBy(pedro);
      else await store.write('capability', pricing, side ?? '');
    }
  });

  it('is said when it is the last answer, which confirmed it, and nothing that it left is given as confirmed', async () => {
    await link([price]);
    const file = await confirm();
    lose(file);
    const question = await ask();
    expect(question).toMatchObject({ lost: [{ change: changeOf(file), is: 'answer' }], code: [{ change: 'not-known', before: { tie: { because: 'record-not-there' } } }] });
    const last = await reaffirm();
    expect(await operationIn(last)).toMatchObject({ after: changeOf(file), lost: [changeOf(file)] });
    await isConfirmedBy(pedro);
    // Letting go of something later is as good.
    await link([notice]);
    await letGo({ targets: [notice] });
    expect(await problems()).toEqual([]);
    deleted.clear();
    expect(await problems()).toEqual([]);
  });

  it('is named again by check when the record that has it is not there either', async () => {
    await link([price]);
    await confirm();
    lose(added);
    lose(await reaffirm());
    expect((await problems()).join()).toContain('refers to change chg-00000001, which has no change record');
    await isInDoubt();
  });

  it('is named by every reaffirm while it is not there, because the one that named it can be lost too', async () => {
    await link([price]);
    const first = await confirm();
    lose(added, first);
    const both = ['chg-00000001', changeOf(first)];
    const second = await reaffirm();
    expect(await operationIn(second)).toMatchObject({ lost: both });
    expect((await ask()).lost.map(({ change }) => change)).toEqual(both);
    const third = await reaffirm(ada);
    expect(await operationIn(third)).toMatchObject({ after: changeOf(second), lost: both });
    lose(second);
    // That one is new, and the others are not said again.
    expect((await problems()).join()).toContain(`has an answer in ${changeOf(second)}, before its last one`);
    expect(await problems()).toHaveLength(1);
    const last = await reaffirm();
    expect((await operationIn(last) as { lost?: string[] }).lost?.toSorted()).toEqual([...both, changeOf(second)].toSorted());
    await isConfirmedBy(pedro);
    deleted.clear();
    await isConfirmedBy(pedro);
  });

  it('is not named any more when it came back', async () => {
    await link([price]);
    await confirm();
    lose(added);
    await reaffirm();
    deleted.clear();
    expect((await ask()).lost).toEqual([]);
  });

  it('is named with its file when it is known when it was given, and also when the claim says that it is the one that brought it', async () => {
    await link([price]);
    await linkTest(bulkTest);
    const file = await confirm();
    lose(file);
    expect((await ask()).lost).toEqual([{ change: changeOf(file), is: 'answer', putBack: `put back ${file}, for example from git` }]);
    await editClaim((claim) => ({ ...claim, provenance: { ...claim.provenance, changeId: changeOf(file) } }));
    expect(await ask()).toMatchObject({ lost: [{ change: changeOf(file), is: 'answer' }], putBack: [{ field: 'changeId', before: 'chg-00000001' }] });
    await reaffirm();
    await isConfirmedBy(pedro);
  });

  it('is named by check while the answer that has it was saved by half', async () => {
    await link([price]);
    await confirm();
    lose(added);
    await leftOut(() => reaffirm());
    expect((await problems()).join()).toContain('refers to change chg-00000001, which has no change record');
  });

  it('is not said when it is of a tie: then no record made it', async () => {
    const file = await link([price]);
    lose(file);
    await isInDoubt();
    expect(await ask()).toMatchObject({ lost: [], code: [{ change: 'not-known', before: { tie: { because: 'no-record-of-tie' } } }] });
    await reaffirm();
    await isConfirmedBy(pedro);
  });
});

describe('each reason to be in doubt', () => {
  it('ends with it: an answer of somebody whom nobody ever added', async () => {
    await link([price]);
    const first = await confirm();
    await editRecord(first, (record) => ({ ...record, actor: { type: 'human', name: marta } }));
    expect((await shown()).why?.records.join()).toContain(`was answered by ${marta}`);
    expect((await ask()).code).toMatchObject([{ before: { confirmed: { name: marta } } }]);
    await reaffirm();
    await isConfirmedBy(pedro);
  });

  it('ends with it: an e-mail in the record of an answer', async () => {
    await link([price]);
    await editRecord(await confirm(), (record) => ({ ...record, actor: { ...record.actor, email: 'ada@example.com' } }));
    await isInDoubt();
    const question = await ask();
    expect(question.why.join()).toContain('whose actor has an email');
    expect(JSON.stringify(question)).not.toContain('@');
    await reaffirm();
    await isConfirmedBy(pedro);
  });

  it('ends with it: answers in a ring, which say nothing of before', async () => {
    await link([price, notice]);
    const first = await confirm();
    const second = await letGo({ targets: [notice] });
    // None of them confirms: one that does is where the way back ends.
    await editRecord(second, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'unlink' ? { ...one, after: changeOf(second) } : one)) }));
    expect((await shown()).why?.records.join()).toContain('in a ring');
    expect(await ask()).toMatchObject({ lost: [], text: { because: 'records-in-a-ring' }, code: [{ change: 'not-known', before: { tie: { because: 'records-in-a-ring' } } }] });
    await reaffirm();
    await isConfirmedBy(pedro);
    expect(first).not.toBe(second);
  });

  it('ends with it: a tie by hand that no record has, which nobody confirmed', async () => {
    await link([price]);
    await confirm();
    await editClaim((claim) => ({ ...claim, anchors: [...claim.anchors, { target: notice, mode: 'body', fingerprint: 'v1:a' }] }));
    await isInDoubt();
    const question = await ask();
    expect(question.why.join()).toContain(`is tied to ${notice}, and no change record that can be read says so`);
    expect(question.code).toMatchObject([{ change: 'same' }, { target: notice, change: 'not-known', fingerprint: 'v1:twice', before: { tie: { because: 'no-record-of-tie' } } }]);
    expect(question.code[1]?.before).not.toHaveProperty('confirmed');
    await reaffirm();
    await isConfirmedBy(pedro);
    expect((await ask()).code).toMatchObject([{ change: 'same' }, { change: 'same', before: { confirmed: { name: pedro } } }]);
  });

  it('ends with it when the clock goes back between two answers: the order is the one of the records', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'other');
    now = '2026-12-20T09:00:00Z';
    const file = await reaffirm();
    await isConfirmedBy(pedro);
    code.set(price, 'more');
    expect((await ask()).code).toMatchObject([{ before: { tie: { fingerprint: 'v1:other' }, confirmed: { name: pedro, file } } }]);
    now = '2026-12-10T09:00:00Z';
    await reaffirm(ada);
    await isConfirmedBy(ada);
  });

  it('ends with it: the mix of two branches that reaffirmed, with the code of the other', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'one');
    await leftOut(() => reaffirm(ada));
    code.set(price, 'other');
    await reaffirm(pedro);
    // Each side kept whole, with its code.
    await isConfirmedBy(pedro);
    code.set(price, 'one');
    await isInDoubt();
    await reaffirm(ada);
    await isConfirmedBy(ada);
  });
});

describe('what is refused, with nothing saved', () => {
  it('somebody who is not on the list, before anything of the claim is said', async () => {
    who = marta;
    expect(await refused()).toContain(`${marta}, the name in git config user.name, is not on the list`);
    who = undefined;
    expect(await refused()).toContain('git has no name for you');
  });

  it.each([['none', '  '], ['only what is not seen', '\u200b'], ['a line break', 'one\ntwo']])('a reason with %s', async (_, why) => {
    await link([price]);
    await confirm();
    expect(await refused(() => ask(rule, why))).toContain('reason');
  });

  it('an id that is not one, or that no claim has', async () => {
    expect(await refused(() => ask('R1')).catch(() => 'R1 is not a claim id')).toContain('is not a claim id');
    await expect(ask('clm-0000000z')).rejects.toThrow('does not exist');
  });

  it('an inferred claim, and names confirm', async () => {
    await link([price]);
    expect(await refused()).toBe(`${rule} is inferred, and nobody has confirmed it yet, so there is nothing to reaffirm. Nothing was saved\nTo confirm it: ctxdoc confirm ${rule}`);
  });

  it.each(['retired', 'proposed'] as const)('a claim that is %s', async (status) => {
    await editClaim((claim) => ({ ...claim, status }));
    const why = status === 'retired'
      ? 'says retired, but no record that counts says who retired it'
      : 'is proposed';
    expect(await refused()).toContain(`${rule} ${why}`);
  });

  it('while a change record cannot be read', async () => {
    await store.write('change', '2026-12-26-chg-0000000z', 'nothing');
    expect(await refused()).toContain('no name, owner or answer can be stored until this is mended');
  });

  describe('when some code is not there, or cannot be read or compared', () => {
    beforeEach(async () => {
      await link([price, notice]);
      await confirm();
    });

    it('that is not there: it says to tie the claim to where it is now and to let go of where it was', async () => {
      code.delete(price);
      const why = await refused();
      expect(why).toContain(`${price}: the code is no longer there`);
      expect(why).toMatch(/\nWhat to do: tie the claim to .*ctxdoc link.*ctxdoc unlink.*\nAfter that, if it is still true: ctxdoc reaffirm \S+ --reason '<why>'$/);
    });

    it('that is not there, next to other that cannot be read: what cannot be read goes first', async () => {
      code.delete(price);
      code.set(notice, unreadable);
      expect(await refused()).toMatch(new RegExp(`${notice}: line 2.*\nWhat to do: mend first what cannot be read or compared or, if the claim is not about that code, let go of it: ctxdoc unlink ${rule} ${notice} --reason '<why>'\n${price}: the code is no longer there\nThen tie the claim.*ctxdoc link ${rule} and that code, .*ctxdoc unlink ${rule} ${price} --reason '<why>'`));
    });

    it('that cannot be tied to any more', async () => {
      code.set(price, { ok: false, reason: 'cannot-be-tied', problem: 'write it well' });
      expect(await refused()).toContain(`${price}: the file still has something with that name`);
    });

    it.each([['read', unreadable], ['compared', newer]])('that cannot be %s, also when the claim is in doubt for another tie', async (_, there) => {
      code.set(price, there);
      expect((await shown()).status).toBe('not-checked');
      expect(await refused()).toMatch(new RegExp(`${price}: ${there.problem}\n.*mend.*ctxdoc unlink`));
      code.set(notice, 'once');
      await isInDoubt();
      const why = await refused();
      expect(why).toContain(`${price}: ${there.problem}`);
      expect(why).not.toContain(notice);
    });
  });

  describe('in doubt and tied to no code', () => {
    it('is good when its last answer left it so, and it is in doubt for something else', async () => {
      await confirm();
      await editClaim((claim) => ({ ...claim, audience: 'product' }));
      await isInDoubt();
      await reaffirm();
      await isConfirmedBy(pedro);
    });

    it('is good when nobody has answered and it was brought so, and its record is lost too unless the doubt is stored', async () => {
      await editClaim((claim) => ({ ...claim, audience: 'product' }));
      expect(await ask()).toMatchObject({ status: 'in-doubt', code: [], putBack: [{ field: 'audience' }] });
      lose(added);
      expect(await ask()).toMatchObject({ status: 'in-doubt', lost: [{ is: 'add' }] });
      await editClaim((claim) => ({ ...claim, status: 'in-doubt' }));
      expect(await refused()).toMatch(/tied to no code.*ctxdoc link/);
      deleted.clear();
      await editClaim((claim) => ({ ...claim, status: 'inferred' }));
      await reaffirm();
      await isConfirmedBy(pedro);
    });

    it('is refused when its last answer left it in doubt, and names link', async () => {
      await link([price]);
      await confirm();
      code.set(price, 'other');
      await letGo({ targets: [price] });
      expect(await refused()).toMatch(/is in doubt and is tied to no code.*ctxdoc link/);
      await link([notice]);
      await reaffirm();
      await isConfirmedBy(pedro);
    });

    it('says all the way of a claim that is about no code, and it ends well with no code', async () => {
      const decision = await add({ kind: 'decision', alternatives: ['A table'] });
      await link([price], { claim: decision });
      await confirm(ada, decision);
      code.set(price, 'other');
      await letGo({ claim: decision, targets: [price] });
      expect(await refused(() => ask(decision))).toBe([
        `${decision} is in doubt and is tied to no code, so there is nothing to compare it with: tie it first to its code, with ctxdoc link ${decision} and that code. Nothing was saved`,
        `Then, if it is still true: ctxdoc reaffirm ${decision} --reason '<why>'. If the claim is about no code, let go of that code after that, with ctxdoc unlink ${decision}, that code and --reason '<why>'`,
      ].join('\n'));
      await link([notice], { claim: decision });
      await reaffirm(pedro, decision);
      await letGo({ claim: decision, targets: [notice] });
      expect(await shown(decision)).toMatchObject({ status: 'confirmed', anchors: [], notTied: true });
      expect(await checkClaims({ store, anchoring })).toMatchObject({ problems: [], toReview: [] });
    });

    it('is refused when the last answer is not there, because nobody knows what it left', async () => {
      const file = await confirm();
      lose(file);
      const why = await refused();
      expect(why).toContain('nobody knows what it left');
      // Nobody knows either when it was given, so its file cannot be named.
      expect(why).toContain(changeOf(file));
      expect(why).toMatch(/put it back, for example from git.*ctxdoc link/);
    });

    it('is refused when it has the doubt and does not name its last answer, and a record says which one it was', async () => {
      await linkTest(bulkTest);
      await confirm();
      await editClaim((claim) => ({ ...claim, audience: 'product' }));
      await letGo({ tests: [bulkTest] });
      await linkTest(bulkTest);
      await editClaim((claim) => { const its = { ...claim, audience: 'both' as const }; delete its.answeredIn; return its; });
      expect(await refused()).toMatch(/is in doubt and is tied to no code.*ctxdoc link/);
    });

    it('is refused when the record that it names as its last answer is not one', async () => {
      await confirm();
      await editClaim((claim) => ({ ...claim, answeredIn: 'chg-00000001' }));
      expect(await refused()).toMatch(/nobody knows what it left.*\nput the claim back from git as it was, or .*ctxdoc link/);
    });

    it('shows the tie that only a link has, when one behind its last answer is lost: a yes puts it back', async () => {
      await confirm();
      const gone = await reaffirm();
      await reaffirm();
      await link([price]);
      code.set(price, 'other');
      await letGo({ targets: [price] });
      await leftOut(() => link([notice]));
      lose(gone);
      code.set(notice, 'once');
      expect(await refused(() => link([notice]), 'was not linked')).toMatch(/changes\/\S+ has that tie of the claim/);
      expect((await ask()).code.map(({ target, notInClaim }) => [target, notInClaim !== undefined])).toEqual([[notice, true]]);
      await reaffirm();
      await isConfirmedBy(pedro);
    });

    // It gives the tie to notice as a record has it, and no refusal of reaffirm names that tie.
    it('says what to do when link refuses its code, which changed, because its last answer is lost, with the records of its links: it works', async () => {
      await confirm();
      const linked = [await link([notice]), await link([price])];
      code.set(price, 'other');
      const letGoIn = await operationIn(await letGo({ targets: [notice, price] }));
      linked.push(await link([whole]), await letGo({ targets: [whole] }));
      lose(...linked);
      const ties = (letGoIn.op === 'unlink' ? letGoIn.from.anchors?.filter(({ target }) => target === notice) : undefined) ?? [];
      expect(ties).toHaveLength(1);
      code.set(notice, 'once');
      expect(await refused()).toContain(`or tie the claim to its code with ctxdoc link ${rule} and that code or, when link refuses it and names the record that has that tie, put it back in the claim as it is there`);
      expect(await refused(() => link([notice]), 'was not linked')).toMatch(/changes\/\S+ has that tie of the claim/);
      await editClaim((claim) => ({ ...claim, anchors: [...claim.anchors, ...ties] }));
      await reaffirm();
      await isConfirmedBy(pedro);
    });

    it('is good when it was let go of its last code while it was good', async () => {
      await link([price]);
      await confirm();
      await letGo({ targets: [price] });
      expect((await shown()).status).toBe('confirmed');
      await editClaim((claim) => ({ ...claim, audience: 'product' }));
      await reaffirm();
      await isConfirmedBy(pedro);
    });
  });

  describe('when it lacks a tie', () => {
    const unlinkOf = (target: string): string => `ctxdoc unlink ${rule} ${target} --reason '<why>'`;
    const putBack = async (): Promise<unknown[]> => {
      const { code: its, tests } = await ask();
      return [...its, ...tests].flatMap(({ target, notInClaim }) => (notInClaim === undefined ? [] : [{ target, ...notInClaim }]));
    };
    const tied = async (): Promise<string[]> => {
      const { anchors, tests = [] } = await claimNow();
      return [...anchors, ...tests].map(({ target }) => target).sort();
    };
    async function putsBack(...those: readonly string[]): Promise<void> {
      await reaffirm();
      await isConfirmedBy(pedro);
      expect(await tied()).toEqual([...those].sort());
      expect(await problems()).toEqual([]);
    }

    it('that check names: the question shows it, with its value of before and how it is now, and a yes puts it back', async () => {
      await link([price]);
      await confirm();
      const file = await link([notice]);
      await takeOut(notice);
      code.set(notice, 'once');
      expect(await putBack()).toEqual([{ target: notice, files: [file] }]);
      expect((await ask()).code.map(({ target, change, fingerprint, before }) => [target, change, fingerprint, 'fingerprint' in before.tie && before.tie.fingerprint])).toEqual([
        [price, 'same', 'v1:sum', 'v1:sum'],
        [notice, 'changed', 'v1:once', 'v1:twice'],
      ]);
      await putsBack(price, notice);
    });

    it('several, of code and of tests, each with what it was said to prove', async () => {
      await link([price, notice, whole]);
      await linkTest(bulkTest);
      await linkTest(taxTest, 'runs-only');
      await confirm();
      await takeOut(notice);
      await takeOut(whole);
      await editClaim((claim) => ({ ...claim, tests: claim.tests?.filter(({ target }) => target !== taxTest) ?? [] }));
      expect(await putBack()).toEqual([notice, whole, taxTest].map((target) => expect.objectContaining({ target }) as unknown));
      expect((await ask()).tests.at(-1)).toMatchObject({ target: taxTest, strength: 'runs-only' });
      await putsBack(price, notice, whole, bulkTest, taxTest);
      expect((await claimNow()).tests?.at(-1)).toMatchObject({ target: taxTest, strength: 'runs-only' });
    });

    it('that is all the code it has', async () => {
      await link([price]);
      await confirm();
      await takeOut(price);
      await putsBack(price);
    });

    it('that was made and let go in the side of a join that was left out', async () => {
      await link([price, whole]);
      await confirm();
      const [file, other] = await leftOut(async () => [await link([notice]), await letGo({ targets: [notice] })] as const);
      await letGo({ targets: [whole] });
      expect(await putBack()).toEqual([{ target: notice, files: [file], letGoIn: other }]);
      await putsBack(price, notice);
    });

    it('that an unlink saved by half let go and somebody took out by hand', async () => {
      await link([price]);
      await confirm();
      const file = await link([notice]);
      const half = await leftOut(() => letGo({ targets: [notice] }));
      await takeOut(notice);
      expect(await putBack()).toEqual([{ target: notice, files: [file], letGoIn: half }]);
      await putsBack(price, notice);
    });

    it('that only an answer of the side that was left out has, because the record of its link is not there', async () => {
      await link([price, whole]);
      await confirm();
      const [linked, has, other] = await leftOut(async () => [await link([notice]), await letGo({ targets: [whole] }), await letGo({ targets: [notice] })] as const);
      lose(linked);
      expect(await problems()).toEqual([]);
      expect(await putBack()).toEqual([{ target: notice, files: [has], letGoIn: other }]);
      await putsBack(price, notice, whole);
    });

    it.each<[string, There]>([
      ['is as it was', 'twice'],
      ['changed', 'once'],
    ])('that an answer that is lost for ever can have let go of, when its code %s', async (_, found) => {
      await link([price]);
      await confirm();
      const file = await link([notice]);
      const lost = await letGo({ targets: [notice] });
      lose(lost);
      code.set(notice, found);
      expect(await putBack()).toEqual([{ target: notice, files: [file], mayBeLetGoIn: changeOf(lost) }]);
      await putsBack(price, notice);
      expect((await operationIn(`changes/2026-12-26-${(await claimNow()).answeredIn ?? ''}.yaml`))).toMatchObject({ lost: [changeOf(lost)] });
    });

    it('that was let go before an answer that is lost, with one that confirms after it', async () => {
      await link([price]);
      await confirm();
      const file = await link([notice]);
      const letGoIn = await letGo({ targets: [notice] });
      const gone = await reaffirm();
      await reaffirm();
      lose(gone);
      code.set(notice, 'once');
      expect(await putBack()).toEqual([expect.objectContaining({ target: notice, files: [file], letGoIn })]);
      await putsBack(price, notice);
    });

    type Lacks = [string, () => Promise<unknown>];
    it.each<Lacks>([
      ['that check names', async () => { await link([notice]); await takeOut(notice); }],
      ['that an answer that is lost for ever can have let go of', async () => { await link([notice]); lose(await letGo({ targets: [notice] })); }],
    ])('%s, with code that is not there: it says to tie it to where it is now and to let go of where it was, and both work', async (_, lacks) => {
      await link([price]);
      await confirm();
      await lacks();
      code.set(notice, notThere);
      const why = await refused();
      expect(why).toContain(`${notice}: the code is no longer there`);
      expect(why).toContain(`with ctxdoc link ${rule} and that code, and then let go of where it was: ${unlinkOf(notice)}`);
      expect((await shown()).why?.whatToDo).toContain(unlinkOf(notice));
      await link([whole]);
      await letGo({ targets: [notice] });
      await putsBack(price, whole);
    });

    it('that an answer that is lost can have let go of, with code that cannot be read', async () => {
      await link([price]);
      await confirm();
      await link([notice]);
      lose(await letGo({ targets: [notice] }));
      code.set(notice, unreadable);
      expect(await refused()).toContain(`let go of it: ${unlinkOf(notice)}`);
      await letGo({ targets: [notice] });
      await putsBack(price);
    });

    it('of a test too, when its answers come in a ring', async () => {
      await link([price, notice]);
      await linkTest(bulkTest);
      const file = await letGo({ targets: [notice] });
      await editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => {
        if (one.op !== 'unlink') return one;
        const its = { ...one, after: changeOf(file) };
        delete its.tests;
        return its;
      }) }));
      await editClaim((claim) => { const its = { ...claim }; delete its.tests; return its; });
      expect(await putBack()).toEqual(expect.arrayContaining([expect.objectContaining({ target: bulkTest, inRing: true })]));
      await reaffirm();
      expect(await tied()).toContain(bulkTest);
      expect((await shown()).status).toBe('confirmed');
    });

    it('with records that have it in two ways: the one that covers more code and, of a test, the one that proves less', async () => {
      await link([price]);
      await confirm();
      const [linked, proves] = await leftOut(async () => [await link([notice], { signature: true }), await linkTest(bulkTest)] as const);
      // Another branch made them in the other way, and did not have those records.
      lose(linked, proves);
      const [other, less] = [await link([notice]), await linkTest(bulkTest, 'runs-only')];
      deleted.clear();
      await takeOut(notice);
      await editClaim((claim) => { const its = { ...claim }; delete its.tests; return its; });
      const { code: its, tests } = await ask();
      expect([its.at(-1)?.mode, [...(its.at(-1)?.notInClaim?.files ?? [])].sort()]).toEqual(['body', [linked, other].sort()]);
      expect([tests[0]?.strength, [...(tests[0]?.notInClaim?.files ?? [])].sort()]).toEqual(['runs-only', [proves, less].sort()]);
      await putsBack(price, notice, bulkTest);
    });

    it('of a test recorded in two ways, the one that proves less, also when its record is the older one', async () => {
      await link([price]);
      await confirm();
      const proves = await leftOut(() => linkTest(bulkTest, 'runs-only'));
      lose(proves);
      await linkTest(bulkTest);
      deleted.clear();
      await editClaim((claim) => { const its = { ...claim }; delete its.tests; return its; });
      expect((await ask()).tests[0]?.strength).toBe('runs-only');
    });

    it('and not one that was let go on the way back from its last answer', async () => {
      await link([price, notice]);
      await letGo({ targets: [notice] });
      await confirm();
      expect(await putBack()).toEqual([]);
      await putsBack(price);
    });

    it.each<Lacks>([
      ['the tie comes back', () => editClaim((claim) => ({ ...claim, anchors: [...claim.anchors, { target: notice, mode: 'body', fingerprint: 'v1:twice' }] }))],
      ['another one is taken out', () => takeOut(price)],
      ['the code of the one that is put back changes', () => Promise.resolve(code.set(notice, 'once'))],
    ])('saves nothing when, while it asks, %s', async (_, meanwhile) => {
      await link([price, notice]);
      await confirm();
      await takeOut(notice);
      const question = await ask();
      await meanwhile();
      expect(await refused(() => reaffirmClaim(context, question))).toContain('start again');
    });
  });
});

/** The line that every command says of a claim in doubt, once it is sure that all of them say the same. */
async function whatToDo(claim = rule): Promise<string | undefined> {
  const its = (await shown(claim)).why?.whatToDo;
  const { toReview } = asShown(await checkClaims({ store, anchoring }));
  expect(toReview.find((one) => one.claim === claim)?.whatToDo).toBe(its);
  const views = renderCapabilityViews(await showCapability({ store, anchoring }, pricing)).map(({ text: view }) => view);
  expect(views.length).toBeGreaterThan(0);
  for (const view of views) expect(view.includes('What to do: ')).toBe(its !== undefined);
  expect(linesOfWhy(await shown(claim)).filter((line) => line.startsWith('What to do: '))).toEqual(its === undefined ? [] : [`What to do: ${its}`]);
  return its;
}

describe('which refusal comes first, and what a proposed claim is promised', () => {
  it('ties a claim with no code to its code before it lets go of the tests that its kind cannot have', async () => {
    await link([price]);
    await linkTest(bulkTest);
    await confirm();
    code.set(price, 'other');
    await letGo({ targets: [price] });
    await editRecord(added, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'add' ? { ...one, claim: { ...one.claim, kind: 'purpose' } } : one)) }));

    const why = await refused();
    expect(why).toContain('is tied to no code, so there is nothing to compare it with');
    expect(why).not.toContain('its kind goes back');
  });

  it('does not say until when a proposed claim stays in doubt: no answer is for it', async () => {
    await link([price]);
    lose(await confirm());
    await editClaim((claim) => ({ ...claim, status: 'proposed' }));

    const [line = ''] = (await problems()).filter((one) => one.includes('has its last answer in'));
    expect(line).toMatch(/Without it the claim stays in doubt$/);
  });
});

describe('what to do about a claim in doubt', () => {
  it('is to reaffirm it when its code changed: check, show, the views and confirm say it, and the question of reaffirm does not', async () => {
    await link([price]);
    await confirm();
    expect(await whatToDo()).toBeUndefined();
    code.set(price, 'other');
    const its = await whatToDo();
    expect(its).toBe(`if it is still true, a person on the list of who can answer can say so: ctxdoc reaffirm ${rule} --reason '<why>'. ${orCorrect(rule)}. ${orRetire(rule)}`);
    const said = await refused(() => askToConfirm(context, rule));
    expect(said).toContain(`${rule} is in doubt, so it cannot be confirmed. Nothing was saved\n`);
    expect(said).toContain(`\nWhat to do: ${its ?? ''}`);
    expect((await ask()).why.join()).not.toContain('What to do');
    await reaffirm();
    await isConfirmedBy(pedro);
  });

  it('is to mend its code first when it is not there or cannot be read, and is said only of a claim in doubt', async () => {
    await link([price, notice]);
    await confirm();
    code.set(price, unreadable);
    expect((await shown()).status).toBe('not-checked');
    expect(await whatToDo()).toBeUndefined();
    code.set(notice, notThere);
    expect(await whatToDo()).toBe(
      `mend first what cannot be read or compared or, if the claim is not about that code, let go of it: ctxdoc unlink ${rule} ${price} --reason '<why>'. Then tie the claim to where the code that is not there is now, with ctxdoc link ${rule} and that code, and then let go of where it was: ctxdoc unlink ${rule} ${notice} --reason '<why>'. ${orRetire(rule)}`,
    );
  });

  it('is to reaffirm it when it lacks a tie, also with no answer that the claim names', async () => {
    await link([price, notice]);
    await confirm();
    code.set(price, 'other');
    await letGo({ targets: [notice] });
    await editClaim((claim) => {
      const rest = { ...claim };
      delete rest.answeredIn;
      return rest;
    });
    expect(await whatToDo()).toMatch(saysReaffirm());
    expect(linesOfWhy(await shown()).join()).not.toContain('check says how');
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the one that brought it', () => { lose(added); return Promise.resolve(); }],
    ['its last answer', async () => { lose(await confirm()); }],
    ['an answer before the last one', async () => { const first = await confirm(); code.set(price, 'other'); await reaffirm(); lose(first); }],
  ])('is said by unlink also when a record is not there, and is what check says after the yes: %s', async (_, loseOne) => {
    await link([price, notice]);
    await loseOne();
    code.set(price, 'changed again');
    const { leaves } = asShown(await askToUnlink(context, { claim: rule, targets: [price], tests: [], reason: 'It is another.' }));
    await letGo({ targets: [price] });
    expect(leaves.inDoubt).toBe(true);
    expect(leaves.whatToDo).toBeDefined();
    expect(leaves.whatToDo).toBe(await whatToDo());
  });

  it('puts after -- a target that starts with a hyphen, so that the command can be copied', async () => {
    const hyphen = '-pricing.ts#price';
    code.set(hyphen, '1');
    await link([price, hyphen]);
    await confirm();
    code.delete(hyphen);
    expect(await refused()).toContain(`ctxdoc unlink ${rule} --reason '<why>' -- '${hyphen}'`);
    code.delete(price);
    expect(await refused()).toContain(`ctxdoc unlink ${rule} ${price} --reason '<why>' -- '${hyphen}'`);
  });

  it('says first what to do with code that is not there, also when a tie is not in the claim', async () => {
    await link([price, notice]);
    await confirm();
    await takeOut(notice);
    code.delete(price);
    expect(await refused()).toContain('because some of its code is not there');
  });

  it('is to run check where its code is, when nobody looked at it', async () => {
    await link([price]);
    await confirm();
    await editClaim((claim) => ({ ...claim, text: 'Six or more copies get 10% off.' }));
    const [its] = (await showCapability({ store }, pricing)).claims;
    expect(its?.status).toBe('in-doubt');
    expect(asShown(its)?.why?.whatToDo).toBe('its code was not looked at. In the git repository of that code, ctxdoc check says what to do');
    expect(await whatToDo()).toMatch(saysReaffirm());
  });

  it('is to mend first a record that cannot be read, and then to have somebody who can answer', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'other');
    const list = (await store.list('change')).find((id) => id.endsWith('chg-000000a1')) ?? '';
    const before = (await store.read('change', list)) ?? '';
    await store.write('change', list, 'contextdoc: 1');
    expect(await whatToDo()).toBe(`mend first changes/${list}.yaml: until then nobody can answer`);
    await store.write('change', list, before);
    deleted.add(`${list}.yaml`);
    const its = await whatToDo();
    expect(its).toMatch(/^somebody has to be able to answer first\. Nobody /);
    expect(its).not.toContain('ctxdoc reaffirm');
  });

  it('is to reaffirm it when it lacks a tie that check names, and nothing for one that is proposed', async () => {
    await link([price]);
    await confirm();
    await link([notice]);
    await takeOut(notice);
    expect((await shown()).why?.records.join()).toContain('ctxdoc unlink');
    expect(await whatToDo()).toMatch(saysReaffirm());
    await editClaim((claim) => ({ ...claim, status: 'proposed' }));
    expect((await shown()).status).toBe('in-doubt');
    expect(await whatToDo()).toBeUndefined();
  });

  it('says nothing is missing once an answer stored that the record is lost', async () => {
    await link([price]);
    lose(await confirm());
    await reaffirm();
    code.set(price, 'other');
    expect(await whatToDo()).toBe(`if it is still true, a person on the list of who can answer can say so: ctxdoc reaffirm ${rule} --reason '<why>'. ${orCorrect(rule)}. ${orRetire(rule)}`);
  });

  describe('is to confirm it, for an inferred claim whose record of claim add is lost', () => {
    const lost = `claim ${rule} refers to change chg-00000001, which has no change record: put back ${added}, for example from git. If nobody has that record, `;
    const inCheck = async (): Promise<string[]> => asShown(await checkClaims({ store, anchoring })).problems.map(({ problem }) => problem);
    const inLint = async (): Promise<string[]> => (await lintStore(store)).map(({ problem }) => unmarked(problem));
    /** The record of the unlink, which leaves the claim in doubt while it, or the list that its name is on, is not there. */
    let unlinked: string;
    beforeEach(async () => {
      await link([price, notice]);
      unlinked = await letGo({ targets: [notice] });
      lose(added);
    });

    it('when confirm can: check says so, lint sends to check, and after the yes both end well', async () => {
      expect(await inCheck()).toEqual([`${lost}a yes stores that it is lost: ctxdoc confirm ${rule}`]);
      expect(await inLint()).toEqual([`${lost}ctxdoc check says what to do`]);
      await confirm();
      expect(await inCheck()).toEqual([]);
      expect(await inLint()).toEqual([]);
    });

    const reaffirms = `a yes stores that it is lost: ctxdoc reaffirm ${rule} --reason '<why>'`;

    it('and to reaffirm it when its code changed, which confirm refuses', async () => {
      code.set(price, 'other');
      expect(await inCheck()).toEqual([`${lost}${reaffirms}`]);
      expect(await refused(() => askToConfirm(context, rule))).toContain('cannot be confirmed');
      await reaffirm();
      expect(await inCheck()).toEqual([]);
      expect(await inLint()).toEqual([]);
    });

    // Put back by hand, the claim is not in doubt and only confirm takes it. Tied again and let go of where it was, only reaffirm does.
    it('to run check once its code can be taken, when it cannot now: which of the two it is depends on how', async () => {
      code.set(price, notThere);
      expect(await inCheck()).toEqual([`${lost}once all of its code is there and can be read, ctxdoc check says what to do`]);
      code.set(price, 'sum');
      expect(await inCheck()).toEqual([`${lost}a yes stores that it is lost: ctxdoc confirm ${rule}`]);
      code.set(price, notThere);
      await link([whole]);
      await letGo({ targets: [price] });
      expect(await whatToDo()).toMatch(saysReaffirm());
      await reaffirm();
      expect(await inCheck()).toEqual([]);
    });

    /** Mended, check is asked again and what it says is done: here the claim is not in doubt any more, so it is confirm. */
    const followsToTheEnd = async (): Promise<void> => {
      expect(await inCheck()).toEqual([`${lost}a yes stores that it is lost: ctxdoc confirm ${rule}`]);
      await confirm();
      expect(await inCheck()).toEqual([]);
      expect(await inLint()).toEqual([]);
    };

    it('to run check once a record that cannot be read is mended, with no command promised before', async () => {
      const [id, before = ''] = [idOf(unlinked), await store.read('change', idOf(unlinked))];
      await store.write('change', id, 'nothing');
      const said = await inCheck();
      expect(said.filter((one) => one.startsWith(lost))).toEqual([`${lost}once ${unlinked} is mended, ctxdoc check says what to do`]);
      expect(said.join('\n')).not.toMatch(/ctxdoc (confirm|reaffirm)/);
      await store.write('change', id, before);
      await followsToTheEnd();
    });

    it('to run check once somebody can answer, with no command promised before', async () => {
      const list = `${peopleRecord({ id: 'a1', list: [ada, pedro] }).name}.yaml`;
      deleted.add(list);
      const said = await inCheck();
      expect(said.filter((one) => one.startsWith(lost))).toEqual([`${lost}once somebody can answer, ctxdoc check says what to do`]);
      expect(said.join('\n')).not.toMatch(/ctxdoc (confirm|reaffirm)/);
      deleted.delete(list);
      await followsToTheEnd();
    });
  });

  describe('with the record of claim add lost, is never to take the claim out while a yes can store that it is lost', () => {
    const lost = `claim ${rule} refers to change chg-00000001, which has no change record: put back ${added}, for example from git`;
    const reaffirms = `a yes stores that it is lost: ctxdoc reaffirm ${rule} --reason '<why>'`;
    const inCheck = async (): Promise<string[]> => asShown(await checkClaims({ store, anchoring })).problems.map(({ problem }) => problem);
    const inLint = async (): Promise<string[]> => (await lintStore(store)).map(({ problem }) => unmarked(problem));
    const endsWell = async (): Promise<void> => {
      await reaffirm();
      expect(await inCheck()).toEqual([]);
      expect(await inLint()).toEqual([]);
    };

    it('of a claim that is confirmed', async () => {
      await link([price]);
      await confirm();
      lose(added);
      expect(await inCheck()).toEqual([`${lost}. If nobody has that record, ${reaffirms}`]);
      expect(await inLint()).toEqual([`${lost}. If nobody has that record, ctxdoc check says what to do`]);
      await endsWell();
    });

    it('of a claim that is in doubt because of it, and the question of reaffirm sends to do nothing by hand', async () => {
      await link([price]);
      lose(added);
      expect(asShown(await shown()).why?.records).toEqual([`${lost.slice(`claim ${rule} `.length)}. If nobody has that record, ${reaffirms}`]);
      expect(await inLint()).toEqual([`${lost}. If nobody has that record, ctxdoc check says what to do`]);
      expect((await ask()).why.join()).toContain(lost.slice(`claim ${rule} `.length));
      expect((await ask()).why.join()).not.toContain('If nobody has');
      await endsWell();
    });

    it('and of one that is in doubt whatever its code does, it names reaffirm also before its code can be taken', async () => {
      await link([price]);
      lose(added);
      code.set(price, notThere);
      expect(await inCheck()).toEqual([`${lost}. If nobody has that record, once all of its code is there and can be read, ${reaffirms}`]);
      code.set(price, 'sum');
      await endsWell();
    });
  });

  it('is to reaffirm it when its last answer is lost for ever: no message says to confirm it again, which is refused', async () => {
    await link([price]);
    lose(await confirm());
    const its = await whatToDo();
    expect(its).toMatch(/^if what is missing cannot be put back and it is still true, /);
    expect(its).toMatch(saysReaffirm());
    const [said = ''] = await problems();
    expect(said).toContain('Without it the claim stays in doubt until a person on the list of who can answer says that it is still true');
    expect(said).not.toMatch(/confirm it again|put back "inferred"|ctxdoc reaffirm/);
    await reaffirm();
    await isConfirmedBy(pedro);
  });

  it('is said by unlink of the claim as a yes leaves it', async () => {
    await link([price, notice, whole]);
    await confirm();
    const leaves = async (...targets: string[]): Promise<string | undefined> => {
      const question = await askToUnlink(context, { claim: rule, targets, tests: [], reason: 'It is another.' });
      expect(question.why.join()).not.toContain('What to do');
      return asShown(question.leaves).whatToDo;
    };
    expect(await leaves(notice)).toBeUndefined();
    code.set(price, notThere);
    code.set(whole, 'other');
    expect(await leaves(notice)).toMatch(/^tie the claim to where the code that is not there is now/);
    expect(await leaves(price)).toMatch(saysReaffirm());
    expect(await leaves(price, notice, whole)).toMatch(new RegExp(`^tie it first to its code, with ctxdoc link ${rule} and that code\\. Then, if it is still true: ctxdoc reaffirm ${rule} `));
    const said = await leaves(price);
    await letGo({ targets: [price] });
    expect(await whatToDo()).toBe(said);
    await reaffirm();
    await isConfirmedBy(pedro);
  });
});

describe('two records of link with the same tie and another value', () => {
  it('are both named, in what is said of the tie that is missing and in the question of unlink', async () => {
    await link([price]);
    await confirm();
    code.set(notice, 'one');
    const first = await leftOut(() => link([notice]));
    code.set(notice, 'two');
    // Each one in its branch, where the record of the other is not there.
    lose(first);
    const second = await link([notice]);
    deleted.clear();
    await takeOut(notice);
    expect((await shown()).why?.records).toEqual([
      `is not tied to ${notice}, and ${second} and ${first} have that tie, not with the same values: a yes to ctxdoc reaffirm puts that tie back. If the claim should not have it, let it go with ctxdoc unlink`,
    ]);
    const { goes } = await askToUnlink(context, { claim: rule, targets: [notice], tests: [], reason: 'It is another.' });
    expect(goes.code).toMatchObject([{ target: notice, onlyIn: [second, first] }]);
  });

  it('is one when the value is the same', async () => {
    await link([price]);
    await confirm();
    await leftOut(() => link([notice]));
    const second = await link([notice]);
    await takeOut(notice);
    expect((await shown()).why?.records).toEqual([`is not tied to ${notice}, and ${second} has that tie: a yes to ctxdoc reaffirm puts that tie back. If the claim should not have it, let it go with ctxdoc unlink`]);
    expect((await askToUnlink(context, { claim: rule, targets: [notice], tests: [], reason: 'It is another.' })).goes.code).toMatchObject([{ onlyIn: [second] }]);
  });
});

describe('something that changes while the question is open', () => {
  const startAgain = 'Nothing was saved, because something is not as it was shown: start again';

  it.each<[string, () => unknown]>([
    ['the text of the claim', () => editClaim((claim) => ({ ...claim, text: 'Six or more.' }))],
    ['something that is put back', () => editClaim((claim) => ({ ...claim, audience: 'product' }))],
    ['the code', () => code.set(price, 'y')],
    ['the code, which goes back', () => code.set(price, 'sum')],
    ['the code, which is gone', () => code.delete(price)],
    ['code that was let go', () => code.set(whole, '6')],
    ['a test', () => code.set(bulkTest, '1')],
    ['a tie made with link', () => link(['src/new.ts'])],
    ['who can answer', async () => {
      const { name: file, text: its } = peopleRecord({ id: 'a3', list: [ada, marta, pedro], add: [marta], after: ['a1'], by: ada });
      await store.write('change', file, its);
    }],
    ['the name in git', () => { who = ada; }],
    ['the record of the last confirm, which is lost', async () => { lose(await lastOf('confirm')); }],
    ['the record that brought it, which is lost', () => { lose(added); }],
    ['the value of before', async () => editRecord(await lastOf('confirm'), (record) => ({
      ...record,
      delta: record.delta.map((one) => (one.op === 'confirm' ? { ...one, anchors: one.anchors.map((tie) => ({ ...tie, fingerprint: 'v1:a' })) } : one)),
    }))],
    ['why something was let go', async () => editRecord(await lastOf('unlink'), (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'unlink' ? { ...one, why: 'Another.' } : one)) }))],
    ['somebody else who answers', () => leftOut(() => reaffirm(ada)).then(() => reaffirm(ada))],
  ])('stops the answer, and it says to start again: %s', async (_, change) => {
    code.set('src/new.ts', '1');
    await link([price, whole]);
    await linkTest(bulkTest);
    await confirm();
    code.set(price, 'x');
    await letGo({ targets: [whole] });
    const question = await ask();
    await change();
    expect(await refused(() => reaffirmClaim(context, question))).toMatch(startAgain);
  });

  it('stops it when what is sent back is not what was asked', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'x');
    const question = await ask();
    for (const sent of [
      { ...question, reason: ' ' },
      { ...question, name: ada === question.name ? pedro : ada },
      { ...question, lost: [{ change: 'chg-00000001', is: 'add', putBack: '' }] },
      { ...question, code: question.code.map((one) => ({ ...one, change: 'same' })) },
      { ...question, status: 'confirmed' },
    ] as ReaffirmQuestion[]) expect(await refused(() => reaffirmClaim(context, sent))).toMatch(startAgain);
  });

  it('is read and compared with the store taken, which is free while the question is open', async () => {
    await link([price]);
    await confirm();
    let taken = false;
    const exclusively = store.exclusively.bind(store);
    const whenRead: boolean[] = [];
    store.exclusively = (change) => exclusively(async () => { taken = true; try { return await change(); } finally { taken = false; } });
    const resolve = anchoring.resolve.bind(anchoring);
    context.anchoring = { ...anchoring, resolve: (...given) => { whenRead.push(taken); return resolve(...given); } };
    const question = await ask();
    expect(whenRead.length).toBeGreaterThan(0);
    expect(whenRead.every((one) => !one)).toBe(true);
    whenRead.length = 0;
    await reaffirmClaim(context, question);
    expect(whenRead.length).toBeGreaterThan(0);
    expect(whenRead.every(Boolean)).toBe(true);
  });
});

describe('a doubt that was let go in, with an answer after it that is lost', () => {
  // The unlink and the reaffirm are linked by nothing, so the messages go on as if the doubt could be there: they lead back to what the last answer left.
  it('is over with the reaffirm, and what the messages say to do later takes back no answer and hides no doubt', async () => {
    await link([price, notice, whole]);
    await confirm();
    code.set(price, 'other');
    await letGo({ targets: [notice] });
    const inDoubt = await store.read('capability', pricing);
    await link([notice]);
    lose(await letGo({ targets: [whole] }));
    await link([whole]);
    const file = await reaffirm();
    await isConfirmedBy(pedro);
    const good = await store.read('capability', pricing);

    await editClaim((claim) => ({ ...claim, text: 'Six or more.', status: 'inferred' }));
    const why = (await shown()).why?.records ?? [];
    expect(why).toHaveLength(2);
    for (const one of why) expect(one).toMatch(new RegExp(`${file}, its last answer: put the claim back from git as it was`));
    await store.write('capability', pricing, good ?? '');
    await isConfirmedBy(pedro);
    // One from before that answer, when git does not have it yet.
    await store.write('capability', pricing, inDoubt ?? '');
    await isInDoubt();
  });
});

describe('two people who reaffirm at once', () => {
  it('leave one record each time, and the other has to start again, twenty times', async () => {
    await link([price]);
    await confirm();
    for (let round = 0; round < 20; round += 1) {
      code.set(price, `x${String(round)}`);
      const records = (await store.list('change')).length;
      const each = await Promise.all(
        [ada, pedro].map(async (name) => {
          const its = { ...context, nameInGit: () => Promise.resolve(name) };
          return { its, question: await askToReaffirm(its, { claim: rule, reason }) };
        }),
      );
      const ends = await Promise.allSettled(each.map(({ its, question }) => reaffirmClaim(its, question)));
      expect(ends.flatMap((end) => (end.status === 'rejected' ? [String(end.reason)] : []))).toEqual([expect.stringContaining('start again')]);
      expect(await store.list('change')).toHaveLength(records + 1);
      expect(await problems()).toEqual([]);
    }
  });
});

describe('what comes after a reaffirm', () => {
  it('is in doubt when its record is not there', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'other');
    lose(await reaffirm());
    await isInDoubt();
  });

  it('is in doubt when a tie is let go in doubt, also when the old code comes back, until somebody answers again', async () => {
    await link([price, notice]);
    await confirm();
    code.set(price, 'other');
    await reaffirm();
    code.set(price, 'more');
    await letGo({ targets: [notice] });
    code.set(price, 'other');
    await isInDoubt();
    expect((await ask()).code).toMatchObject([{ change: 'same', before: { confirmed: { name: pedro } } }]);
    await reaffirm(ada);
    await isConfirmedBy(ada);
  });

  it('is as it was when a good tie is let go: whoever reaffirmed it confirmed it', async () => {
    await link([price, notice]);
    await confirm();
    await reaffirm();
    const at = now.slice(0, 10);
    await letGo({ targets: [notice] }, ada);
    expect(linesOfWhy(await shown())).toEqual([`Confirmed by ${pedro} on ${at}`]);
    expect(await problems()).toEqual([]);
  });

  it('counts one copy of its record, the one with the right name', async () => {
    await link([price]);
    await confirm();
    const file = await reaffirm();
    await store.write('change', 'copy', (await store.read('change', idOf(file))) ?? '');
    expect((await problems()).join()).toContain('has the right name and counts');
    expect((await shown()).status).toBe('confirmed');
  });
});

describe('what unlink, link and check say after a reaffirm', () => {
  const [other, mine] = ['Six or more copies get 10% off.', 'Somebody wrote this.'];
  const isTied = (target: string, fingerprint: string) => (claim: Claim): Claim => ({ ...claim, anchors: claim.anchors.map((tie) => (tie.target === target ? { ...tie, fingerprint } : tie)) });
  const test = (change: Partial<NonNullable<Claim['tests']>[number]>) => (claim: Claim): Claim => ({ ...claim, tests: (claim.tests ?? []).map((tie) => ({ ...tie, ...change })) });

  it('what is good after an unlink in doubt is what the reaffirm before it left, and not what the confirm before that one did', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    const first = await confirm();
    code.set(price, 'other');
    code.set(notice, 'once');
    code.set(bulkTest, '9001');
    await editClaim((claim) => ({ ...claim, text: other }));
    const file = await reaffirm();
    // An unlink takes the claim as it is, with all this.
    await editClaim((claim) => test({ fingerprint: 'v1:mine', strength: 'runs-only', acceptedIn: 'chg-000000zz' })(isTied(price, 'v1:mine')({ ...claim, text: mine })));
    await letGo({ targets: [notice] });
    const left = await claimNow();
    expect(await problems()).toEqual([]);

    const good = test({ fingerprint: 'v1:9001', strength: 'asserts-real', acceptedIn: changeOf(file) })(isTied(price, 'v1:other')({ ...left, text: other }));
    // The tie that it let go of too, put back by hand.
    const withNotice = (value: string): Claim => ({ ...good, anchors: [...good.anchors, { target: notice, mode: 'body', fingerprint: `v1:${value}` }] });
    for (const its of [good, { ...left, text: other }, isTied(price, 'v1:other')(left), withNotice('once')]) {
      await editClaim(() => its);
      expect(await problems()).toEqual([]);
      await isInDoubt();
    }
    for (const its of [{ ...good, text }, isTied(price, 'v1:sum')(good), test({ fingerprint: 'v1:9000' })(good), test({ acceptedIn: changeOf(first) })(good), test({ strength: 'runs-only' })(good)]) {
      await editClaim(() => its);
      expect(await problems()).toEqual([expect.stringContaining(file)]);
    }
  });

  it('what was let go before the reaffirm stays so, and once it is tied and reaffirmed again it has to be there', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    await confirm();
    await letGo({ targets: [notice], tests: [bulkTest] });
    await reaffirm();
    await isConfirmedBy(pedro);
    await link([notice]);
    const last = await reaffirm();
    await takeOut(notice);
    expect(await problems()).toEqual([expect.stringContaining(`is not tied to ${notice}, and ${last}, its last answer, has that tie: ctxdoc check says what to do`)]);
  });

  it('an unlink of the side that was left out does not count against the reaffirm of the one that stays', async () => {
    await link([price, notice]);
    await confirm();
    const half = await leftOut(() => letGo({ targets: [notice] }));
    const file = await reaffirm();
    await isConfirmedBy(pedro);
    await takeOut(notice);
    expect(await problems()).toEqual([
      expect.stringContaining(`is not tied to ${notice}, and ${file}, its last answer, has that tie. ${half} let it go, and is not among the answers that the claim goes back to: `),
    ]);
  });

  it('names the lost correction instead of a tie doubt it already answered', async () => {
    await link([price]);
    await confirm();
    await link([notice]);
    const side = await store.read('capability', pricing) ?? '';
    code.set(notice, 'different');
    const doubt = await letGo({ targets: [notice] });
    const withDoubt = await store.read('capability', pricing) ?? '';
    code.set(notice, 'twice');
    await store.write('capability', pricing, side);
    expect(await problems()).toEqual([expect.stringContaining(`${doubt} left the claim in doubt`)]);
    await isInDoubt();

    await store.write('capability', pricing, withDoubt);
    who = pedro;
    const question = await askToReaffirm(context, { claim: rule, newText: other, reason });
    const { changeFile } = await reaffirmClaim(context, question);
    await isConfirmedBy(pedro);
    await store.write('capability', pricing, side);
    expect(await problems()).toEqual([expect.stringContaining(`does not have the correction recorded in ${changeFile}`)]);
    await isInDoubt();
  });

  it('nor does a reaffirm of the side that was left out count against the unlink of the one that stays', async () => {
    await link([price, notice]);
    await confirm();
    await leftOut(() => reaffirm());
    await letGo({ targets: [notice] });
    await isConfirmedBy(ada);
  });

  describe('link, while the record of a reaffirm is not there', () => {
    const untold = (file: string): string => `${notice}: ${file} has that tie of the claim with another value than the one of now, and until then nobody can tell whether it was let go, so a new link could hide a change, or let go of it: ctxdoc unlink ${rule} ${notice} --reason '<why>'. Then run this link again, and then, if the claim is in doubt and it is still true, a person on the list of who can answer says so: ctxdoc reaffirm ${rule} --reason '<why>'`;

    it.each([['the last answer', 'has its last answer in'], ['one before it', 'has an answer in']])('takes no new value of what it can have had, when it is %s', async (which, how) => {
      await link([price, whole]);
      await confirm();
      const file = await link([notice]);
      const gone = await reaffirm();
      await takeOut(notice);
      if (which === 'one before it') await letGo({ targets: [whole] });
      lose(gone);
      code.set(notice, 'once');
      const why = (await refused(() => link([notice]), 'was not linked')).split('\n');
      expect(why).toEqual([expect.any(String), expect.stringContaining(`${rule} ${how} ${changeOf(gone)}`), untold(file)]);
      // The one that a record has is good, and what no record has is as always.
      code.set(notice, 'twice');
      code.set('src/new.ts', '1');
      await link([notice, 'src/new.ts']);
    });

    it('says that a reaffirm that is there has it, and not that nobody can tell', async () => {
      await link([price, notice]);
      const gone = await confirm();
      const file = await reaffirm();
      await takeOut(notice);
      lose(gone);
      code.set(notice, 'once');
      expect(await refused(() => link([notice]), 'was not linked')).toContain(`${file} has that tie of the claim with another value than the one of now, so a new link could hide a change: put it back in the claim as it is there`);
    });
  });
});

describe('a record of the list and one of a claim that are both lost', () => {
  const list = 'chg-000000a1';

  it('are stored in the order of their ids, and not in the one of the question', async () => {
    const claim = await add();
    await link([price], { claim });
    const { ids } = context;
    context = { ...context, ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, 2]) } };
    const first = await confirm(ada, claim);
    context = { ...context, ids };
    lose('changes/2026-12-26-chg-00000003.yaml', first);
    expect((await ask(claim)).lost.map(({ change }) => change)).toEqual(['chg-00000003', 'chg-00000002']);
    expect(await operationIn(await reaffirm(pedro, claim))).toMatchObject({ lost: ['chg-00000002', 'chg-00000003'] });
  });

  it('are each stored by the answer that is about it, and by no other', async () => {
    await link([price]);
    const gone = await confirm();
    who = ada;
    later();
    await changePeople(context, await askToChangePeople(context, { change: 'add', names: [marta] }));
    deleted.add((await store.list('change')).filter((id) => id.endsWith(list)).map((id) => `${id}.yaml`)[0] ?? '');
    lose(gone);
    const named = async (): Promise<string[]> => {
      const said = await problems();
      return [list, changeOf(gone)].filter((change) => said.some((one) => one.includes(change)));
    };
    expect(await named()).toEqual([list, changeOf(gone)]);

    expect(await operationIn(await reaffirm())).toMatchObject({ lost: [changeOf(gone)] });
    expect(await named()).toEqual([list]);

    later();
    const { changeFile } = await changePeople(context, await askToChangePeople(context, { change: 'add', names: [marta] }));
    expect(await operationIn(changeFile)).toMatchObject({ lost: [list] });
    expect(await problems()).toEqual([]);
    await isConfirmedBy(pedro);
  });
});

describe('records that are lost, in confirm', () => {
  const askIt = (): ReturnType<typeof askToConfirm> => askToConfirm(context, rule);
  /** A claim that nobody has confirmed, with an answer, and without the record that brought it. */
  async function unanswered(): Promise<string> {
    await link([price, notice]);
    const file = await letGo({ targets: [notice] });
    lose(added);
    return file;
  }

  it('are named in the question and stored, and then nothing names them, also when they come back', async () => {
    const file = await unanswered();
    expect((await askIt()).lost).toEqual([{ change: 'chg-00000001', is: 'add', putBack: `put back ${added}, for example from git` }]);
    const answered = await confirm();
    expect(await operationIn(answered)).toMatchObject({ op: 'confirm', after: changeOf(file), lost: ['chg-00000001'] });
    await isConfirmedBy(ada);
    expect(await problems()).toEqual([]);
    deleted.clear();
    await isConfirmedBy(ada);
    expect(await problems()).toEqual([]);
  });

  it('are none when every record is there, and nothing is stored', async () => {
    await link([price]);
    expect((await askIt()).lost).toEqual([]);
    expect(await operationIn(await confirm())).not.toHaveProperty('lost');
  });

  it('cannot be an answer of a claim that can be confirmed: with one lost it is in doubt', async () => {
    await link([price, notice, whole]);
    const first = await letGo({ targets: [notice] });
    await letGo({ targets: [whole] });
    lose(first);
    expect(await refused(askIt)).toContain('is in doubt, so it cannot be confirmed');
  });

  it.each<[string, () => void]>([
    ['is lost', () => { lose(added); }],
    ['comes back', () => { deleted.clear(); }],
  ])('are asked again when one %s while the question is open: a yes saves nothing', async (name, happens) => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    if (name === 'comes back') lose(added);
    const question = await askIt();
    happens();
    later();
    await refused(() => confirmClaim(context, question), 'start again');
  });
});

describe('link, once an answer says that a record is lost', () => {
  const unlinkOf = (target: string): string => `ctxdoc unlink ${rule} ${target} --reason '<why>'`;
  const reaffirmOf = `ctxdoc reaffirm ${rule} --reason '<why>'`;
  const named = async (target: string): Promise<boolean> => (await problems()).some((one) => one.includes(`is not tied to ${target}`));
  const targets = async (): Promise<string[]> => {
    const { anchors, tests = [] } = await claimNow();
    return [...anchors, ...tests].map(({ target }) => target).sort();
  };
  /** Confirmed and reaffirmed, and the record of the confirm is lost, which a second reaffirm stores. */
  async function storedLoss(): Promise<void> {
    await link([price]);
    const confirmed = await confirm();
    await reaffirm();
    lose(confirmed);
    await reaffirm();
    expect(await problems()).toEqual([]);
  }
  it('does not take for lost a record that is there, whatever an answer says of it', async () => {
    await link([price]);
    const confirmed = await confirm();
    await reaffirm();
    lose(confirmed);
    await reaffirm();
    // It is back, and it is no longer an answer about this claim: the way back still stops at it.
    deleted.clear();
    await editRecord(confirmed, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'confirm' ? { ...one, claim: 'clm-0000000z' } : one)) }));
    await link([notice]);
    await takeOut(notice);
    expect(await named(notice)).toBe(false);
  });

  /** Each step that the refusal of link names, in its order. */
  async function follow(tie: 'code' | 'test', again: () => Promise<string>): Promise<void> {
    const target = tie === 'code' ? notice : bulkTest;
    const why = await refused(again, 'was not linked');
    const unlink = tie === 'code' ? unlinkOf(notice) : `ctxdoc unlink ${rule} --test '${bulkTest}' --reason '<why>'`;
    expect(why).toContain(unlink);
    expect(why).toContain('. Then run this link again');
    expect(why).toContain(reaffirmOf);
    await letGo(tie === 'code' ? { targets: [target] } : { tests: [target] });
    await again();
    await isInDoubt();
    await reaffirm();
    await isConfirmedBy(pedro);
    expect(await targets()).toEqual([price, target].sort());
    expect(await problems()).toEqual([]);
  }
  const takeOutTie = (tie: 'code' | 'test'): Promise<void> =>
    tie === 'code' ? takeOut(notice) : editClaim((claim) => { const its = { ...claim }; delete its.tests; return its; });

  it.each(['code', 'test'] as const)('takes no new value for its %s made after that answer: check names it, and the way out is unlink', async (tie) => {
    await storedLoss();
    const again = () => (tie === 'code' ? link([notice]) : linkTest(bulkTest));
    await again();
    code.set(tie === 'code' ? notice : bulkTest, 'once');
    await takeOutTie(tie);
    expect(await named(tie === 'code' ? notice : bulkTest)).toBe(true);
    await isInDoubt();
    await follow(tie, again);
  });

  it('so too of the tie that the side of a join left out, with nobody editing by hand', async () => {
    await storedLoss();
    await leftOut(() => link([notice]));
    await link([whole]);
    code.set(notice, 'once');
    expect(await named(notice)).toBe(true);
    expect(await refused(() => link([notice]), 'was not linked')).toContain(unlinkOf(notice));
    await letGo({ targets: [notice] });
    await link([notice]);
    await reaffirm();
    expect(await problems()).toEqual([]);
  });

  it('and of the one that the lost unlink let go, once it is taken out again: what a reaffirm put back', async () => {
    await link([price]);
    await link([notice]);
    const gone = await letGo({ targets: [notice] });
    await confirm();
    lose(gone);
    await reaffirm();
    expect(await targets()).toEqual([price, notice].sort());
    await takeOut(notice);
    code.set(notice, 'once');
    await follow('code', () => link([notice]));
  });

  it('lets go of a tie that only an answer from before the loss has, which no link record says, and then links it', async () => {
    await link([price]);
    const made = await link([notice]);
    await confirm();
    const gone = await letGo({ targets: [notice] });
    await confirm().catch(() => reaffirm());
    lose(made, gone);
    await reaffirm();
    code.set(notice, 'once');
    expect(await refused(() => link([notice]), 'was not linked')).toContain(unlinkOf(notice));
    await letGo({ targets: [notice] });
    await link([notice]);
    expect(await targets()).toEqual([price, notice].sort());
  });

  it('is refused while the answers have only other records as lost, and before any answer says it', async () => {
    await link([price]);
    await link([notice]);
    const gone = await letGo({ targets: [notice] });
    await confirm();
    lose(gone);
    // Good without that record: it is shown as it is, and only the record is named.
    expect((await shown()).status).toBe('confirmed');
    expect(await named(notice)).toBe(false);
    code.set(notice, 'once');
    expect(await refused(() => link([notice]), 'was not linked')).toContain('nobody can tell whether it was let go');
  });
});

describe('a tie that only a link has, with the record of an answer lost', () => {
  /** Confirmed, reaffirmed and tied to more code, which changes; the record of the confirm and the line of the tie go out. */
  async function lacks(): Promise<string> {
    await link([price]);
    const confirmed = await confirm();
    await reaffirm();
    const made = await link([notice]);
    code.set(notice, 'once');
    lose(confirmed);
    await takeOut(notice);
    return made;
  }

  it('is shown by the question of reaffirm, and a yes puts it back', async () => {
    const made = await lacks();
    expect((await ask()).code.map(({ target, notInClaim }) => [target, notInClaim?.files])).toEqual([[price, undefined], [notice, [made]]]);
    await reaffirm();
    expect((await claimNow()).anchors.map(({ target }) => target)).toEqual([price, notice]);
    expect(await problems()).toEqual([]);
  });

  it('can be let go with unlink, and then a reaffirm ends it for good', async () => {
    await lacks();
    await letGo({ targets: [notice] });
    await reaffirm();
    expect((await claimNow()).anchors.map(({ target }) => target)).toEqual([price]);
    expect(await problems()).toEqual([]);
  });
});

describe('lint on a claim in doubt says to run check when check says what to do about it, and only then', () => {
  const until = 'until a person on the list of who can answer says that it is still true';
  const sends = `${until}, and ctxdoc check says what to do`;
  /** The lines of lint that say until when, once it is sure that check, which names the same, sends nowhere. */
  async function untilWhen(): Promise<string[]> {
    const { problems: named } = await checkClaims({ store, anchoring });
    expect(named.filter(({ problem }) => problem.includes('ctxdoc check'))).toEqual([]);
    return (await problems()).filter((one) => one.includes(until));
  }
  /** Confirmed, its code changed, reaffirmed: the record that brought it and two answers. */
  async function answeredTwice(): Promise<[string, string]> {
    await link([price]);
    const first = await confirm();
    code.set(price, 'other');
    return [first, await reaffirm()];
  }

  it.each<[string, () => Promise<unknown>]>([
    ['the record that brought it is lost', async () => { await answeredTwice(); await editClaim((claim) => ({ ...claim, status: 'in-doubt' })); lose(added); }],
    ['its last answer is lost', async () => { lose((await answeredTwice())[1]); }],
    ['an answer before the last one is lost, and the last one confirms nothing', async () => {
      await link([price, notice]);
      const first = await confirm();
      code.set(price, 'other');
      await letGo({ targets: [notice] });
      lose(first);
    }],
    ['its status says in doubt and no answer left it so', async () => { await link([price]); await editClaim((claim) => ({ ...claim, status: 'in-doubt' })); }],
  ])('sends to check: %s', async (_, leave) => {
    await leave();
    expect(await whatToDo()).toBeDefined();
    const said = await untilWhen();
    expect(said.length).toBeGreaterThan(0);
    for (const line of said) expect(line.endsWith(sends), line).toBe(true);
  });

  it('does not send to check when only the reasons say how to end it: its last answer lost, and the record that brought it discarded', async () => {
    lose((await answeredTwice())[1]);
    await editRecord(added, (record) => ({ ...record, status: 'discarded' }));
    expect(await whatToDo()).toBeUndefined();
    const said = await untilWhen();
    expect(said.length).toBeGreaterThan(0);
    for (const line of said) expect(line.endsWith(until), line).toBe(true);
  });
});
