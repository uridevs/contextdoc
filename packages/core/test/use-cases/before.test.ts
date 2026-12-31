import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  askToConfirm,
  askToUnlink,
  changeSince,
  codeOfBefore,
  confirmClaim,
  createMemoryStore,
  encodeId,
  initStore,
  linkClaim,
  parseDocument,
  readCapability,
  readRecorded,
  searchLimit,
  serializeDocument,
  textBefore,
  tiesBefore,
  unlinkClaim,
  type Anchor,
  type Anchoring,
  type ChangeRecord,
  type Claim,
  type CodeText,
  type ConfirmContext,
  type LinkClaimInput,
  type PastFiles,
  type PastVersion,
  type SearchLimit,
  type Store,
  type TestRef,
  type TestResolution,
  type TieBefore,
  type UnlinkInput,
  type Unresolved,
} from '../../src/index.js';
import { peopleRecord } from '../../src/testing/index.js';
import { reaffirmByHand } from './reaffirm-by-hand.js';

// ADR-0025, "The code of before": what the last answer that confirms left, and the code that gives that value.

const agent = { type: 'agent', name: 'Claude Code', model: 'a-model' } as const;
const [ada, pedro] = ['Ada Example', 'Pedro Example'];
const [price, notice, whole] = ['src/pricing.ts#priceOrder', 'src/notice.ts#sendNotice', 'src/limits.ts'];
const [bulkTest, taxTest] = ['test/pricing.test.ts#takes 10 % off', 'test/pricing.test.ts#adds the tax'];
const [pricing, rule] = ['order-pricing', 'clm-00000002'];
const reason = 'It has nothing to do with it.';

let store: Store;
let context: ConfirmContext;
/** What each target has now. */
let code: Map<string, string>;
let now: string;
let who: string;

/** The code of some targets, as this or an older version of their files has it. */
function codeWith(has: ReadonlyMap<string, string>): Anchoring & CodeText {
  const valueOf = (target: string, rules = 'v1'): Promise<Extract<TestResolution, { ok: true }> | Unresolved> => {
    const found = has.get(target);
    if (rules !== 'v1') return Promise.resolve({ ok: false, reason: 'cannot-be-compared', problem: 'update it' });
    if (found === 'broken') return Promise.resolve({ ok: false, reason: 'cannot-be-read', problem: 'a syntax error' });
    return Promise.resolve(found === undefined ? { ok: false, reason: 'not-there', problem: 'write it well' } : { ok: true, fingerprint: `v1:${found}`, pieces: [] });
  };
  const textOf = async (target: string): ReturnType<CodeText['textOf']> => {
    const found = await valueOf(target);
    return found.ok ? { ok: true, passages: [{ line: 3, text: `text of ${has.get(target) ?? ''}` }] } : found;
  };
  return {
    resolve: ({ path, symbol }, rules) => valueOf(`${path}#${symbol}`, rules),
    resolveSignature: async ({ path, symbol }, rules) => {
      const found = await valueOf(`${path}#${symbol}`, rules);
      return found.ok ? { ...found, fingerprint: `${found.fingerprint} from outside`, leavesOut: true, returnsNotWritten: [] } : found;
    },
    resolveFile: valueOf,
    resolveTest: ({ path, title }, rules) => valueOf(`${path}#${title}`, rules),
    textOf: (path, symbol) => textOf(symbol === undefined ? path : `${path}#${symbol}`),
    textOfTest: (path, title) => textOf(`${path}#${title}`),
  };
}

beforeEach(async () => {
  let next = 0;
  [now, who] = ['2026-12-26T09:00:00Z', ada];
  code = new Map([[price, 'sum'], [notice, 'twice'], [whole, '5'], [bulkTest, '9000'], [taxTest, '9360']]);
  store = createMemoryStore();
  context = {
    store,
    anchoring: codeWith(code),
    clock: { now: () => new Date(now) },
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, (next += 1)]) },
    nameInGit: () => Promise.resolve(who),
  };
  await initStore(store, { project: 'sample-app' });
  const people = peopleRecord({ id: 'a1', list: [ada, pedro] });
  await store.write('change', people.name, people.text);
  await addCapability(store, { id: pricing, title: 'Order price', summary: 'The price.', owners: [], paths: [] });
  await addClaim(context, {
    ...{ capability: pricing, kind: 'rule', audience: 'both', text: 'Five or more copies get 10% off.', alternatives: [], actor: agent },
    ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
  });
});

/** Each step is some minutes after the one before, and gives the file of its record. */
function later(): void {
  now = new Date(Date.parse(now) + 600_000).toISOString().replace('.000Z', 'Z');
}
async function link(targets: readonly string[], more: Partial<LinkClaimInput> = {}): Promise<string> {
  later();
  return (await linkClaim(context, { claim: rule, targets, actor: agent, ...more })).changeFile;
}
const linkTest = (target: string): Promise<string> => link([], { tests: [{ target, strength: 'asserts-real' }] });
async function confirm(name = ada): Promise<string> {
  later();
  who = name;
  return (await confirmClaim(context, await askToConfirm(context, rule))).changeFile;
}
async function letGo(change: Partial<UnlinkInput>, name = pedro): Promise<string> {
  later();
  who = name;
  return (await unlinkClaim(context, await askToUnlink(context, { claim: rule, targets: [], tests: [], reason, ...change }))).changeFile;
}
/** Its record is written by the test, with the values of now. */
function reaffirm(name = pedro): Promise<string> {
  later();
  const valueOf = ({ target }: Anchor | TestRef): string => `v1:${code.get(target) ?? ''}`;
  return reaffirmByHand(store, { capability: pricing, claim: rule, change: context.ids.next('chg'), name, recordedAt: now, valueOf });
}
const nameOf = (file: string): string => file.slice('changes/'.length);
const idOf = (file: string): string => nameOf(file).replace(/\.yaml$/, '');

function without<T extends object, K extends keyof T>(all: T, ...names: readonly K[]): Omit<T, K> {
  return Object.fromEntries(Object.entries(all).filter(([name]) => !names.some((one) => one === name))) as Omit<T, K>;
}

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
  if (!read.ok) throw new Error('the record cannot be read');
  if (!('status' in read.value)) throw new Error('expected a claim record');
  await store.write('change', idOf(to), serializeDocument('changeRecord', change(read.value)));
}
const clockOfLink = (file: string, recordedAt: string): Promise<void> =>
  editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'link' ? { ...one, recordedAt } : one)) }));
/** As when the code changed after the link and an answer took it as it was: the answers have another value than the link. */
const valueOfLink = (file: string, fingerprint: string): Promise<void> =>
  editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'link' ? { ...one, anchors: (one.anchors ?? []).map((tie) => ({ ...tie, fingerprint })) } : one)) }));
/** What the records say when some of their files are not there. */
async function before(...deleted: readonly string[]): Promise<TieBefore[]> {
  const without: Store = { ...store, files: async (kind) => (await store.files(kind)).filter(({ name }) => !deleted.map(nameOf).includes(name)) };
  return tiesBefore(await claimNow(), await readRecorded(without));
}
/** Of each tie, in few words: its target, its value of before or why there is none, and who confirmed it. */
async function inFewWords(...deleted: readonly string[]): Promise<string[]> {
  return (await before(...deleted)).map(({ target, tie, confirmed, isTied, letGo: gone }) => {
    const value = 'fingerprint' in tie ? tie.fingerprint : tie.because;
    return `${target}: ${value}${confirmed === undefined ? '' : `, ${confirmed.name}`}${gone.length === 0 ? '' : `, let go ${String(gone.length)}`}${isTied ? '' : ', not tied'}`;
  });
}

describe('the value of before', () => {
  it('is the one that the last confirm left, with who did it and when, and not the one of the tie now', async () => {
    await link([price]);
    await linkTest(bulkTest);
    const file = await confirm();
    await editClaim((claim) => ({ ...claim, anchors: claim.anchors.map((tie) => ({ ...tie, fingerprint: 'v1:by hand' })) }));

    const confirmed = { name: ada, recordedAt: now, file };
    expect(await before()).toEqual([
      { target: price, kind: 'code', isTied: true, tie: { target: price, mode: 'body', fingerprint: 'v1:sum' }, confirmed, letGo: [] },
      { target: bulkTest, kind: 'test', isTied: true, tie: { target: bulkTest, fingerprint: 'v1:9000', strength: 'asserts-real', acceptedIn: (await claimNow()).answeredIn }, confirmed, letGo: [] },
    ]);
  });

  it('is the one with which it was first tied when nobody has confirmed', async () => {
    await link([price, whole]);

    expect(await inFewWords()).toEqual([`${price}: v1:sum`, `${whole}: v1:5`]);
  });

  it('is the one with which it was first tied when it was tied after the last confirm, and says that nobody confirmed it', async () => {
    await link([price]);
    await confirm();
    await link([notice]);

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:twice`]);
  });

  it('is still the one of the last confirm when the code changed, was let go and was tied again, with who let it go and why', async () => {
    await link([price]);
    await confirm();
    code.set(price, 'other');
    const file = await letGo({ targets: [price] });
    const recordedAt = now;
    await link([price]);

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}, let go 1`]);
    expect((await before())[0]?.letGo).toEqual([{ name: pedro, recordedAt, why: reason, file }]);
  });

  it('is also given of what was let go since and is not tied', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    await confirm();
    await letGo({ targets: [notice], tests: [bulkTest] });

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:twice, ${ada}, let go 1, not tied`, `${bulkTest}: v1:9000, ${ada}, let go 1, not tied`]);
  });

  it('is also given of what was let go when nobody has confirmed, and of what was tied after the confirm', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    expect(await inFewWords()).toEqual([`${price}: v1:sum`, `${notice}: v1:twice, let go 1, not tied`]);

    await confirm();
    await link([whole]);
    await letGo({ targets: [whole] });
    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${whole}: v1:5, let go 1, not tied`]);
  });

  it('counts the first of several ties, and each time that it was let go, the last one first', async () => {
    await link([price]);
    for (const [index, value] of ['second', 'third'].entries()) {
      code.set(price, value);
      await letGo({ targets: [price], reason: `Reason ${String(index)}.` });
      await link([price]);
    }

    expect(await inFewWords()).toEqual([`${price}: v1:sum, let go 2`]);
    expect((await before())[0]?.letGo.map(({ why }) => why)).toEqual(['Reason 1.', 'Reason 0.']);
  });

  it('does not take the value of a tie that was let go before the last confirm as the one of a later tie', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    await confirm();
    code.set(notice, 'later');
    await link([notice]);

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:later`]);
  });

  it('is of a tie of another branch when its clock was before the confirm', async () => {
    await link([price]);
    await confirm();
    const file = await link([notice]);
    await editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'link' ? { ...one, recordedAt: '2026-01-01T00:00:00Z' } : one)) }));

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:twice`]);
  });

  it('is still given when every clock is before the one of whoever let it go', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    await confirm();
    const file = await link([notice]);
    await editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'link' ? { ...one, recordedAt: '2026-01-01T00:00:00Z' } : one)) }));

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:twice`]);
  });

  // Two computers whose clocks do not agree, and a tie that was let go before the last confirm.
  it('is not the one that was let go before the last confirm, when the clock of the later link is before the one of who let it go', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    await confirm();
    code.set(notice, 'later');
    await clockOfLink(await link([notice]), '2026-12-26T09:15:00Z');
    code.set(notice, 'twice');

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:later`]);
  });

  it('is not that one either when its own clock is after the one of who let it go', async () => {
    await link([price]);
    const first = await link([notice]);
    await letGo({ targets: [notice] });
    await confirm();
    await clockOfLink(first, now);
    code.set(notice, 'later');
    await link([notice]);

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:later`]);
  });

  it('is not that one either when it was tied and let go in the same second, and the clock of the later link is before', async () => {
    await link([price]);
    const first = await link([notice]);
    await letGo({ targets: [notice] });
    await clockOfLink(first, now);
    await confirm();
    code.set(notice, 'later');
    await clockOfLink(await link([notice]), '2026-12-26T09:15:00Z');

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: order-not-known`]);
  });

  it('is the one of a link of the same second in which the tie was let go, when it has another value', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    const letGoAt = now;
    await confirm();
    code.set(notice, 'later');
    await clockOfLink(await link([notice]), letGoAt);

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:later`]);
  });

  it('is the one of the later link also when that is the one that was let go, and the link of that one had another', async () => {
    await link([price]);
    const first = await link([notice]);
    await letGo({ targets: [notice] });
    await valueOfLink(first, 'v1:first');
    await confirm();
    const file = await link([notice]);
    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:twice`]);

    await clockOfLink(file, '2026-12-26T09:25:00Z');
    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: order-not-known`]);
  });

  it.each(['twice', 'later'])('is not known when the clock of the first link is after, its value was another than the one let go, and now it is %s', async (value) => {
    await link([price]);
    const first = await link([notice]);
    await letGo({ targets: [notice] });
    await valueOfLink(first, 'v1:first');
    await confirm();
    await clockOfLink(first, now);
    code.set(notice, value);
    await link([notice]);

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: order-not-known`]);
  });

  it('is the one of the later link of a test too, that was accepted before somebody let go of it', async () => {
    await linkTest(bulkTest);
    await link([price]);
    const file = await letGo({ tests: [bulkTest] });
    await confirm();
    const accepted = { target: bulkTest, fingerprint: 'v1:9000', strength: 'asserts-real', acceptedIn: idOf(file).slice('2026-12-26-'.length) } as const;
    await editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'unlink' ? { ...one, from: { tests: [accepted] } } : one)) }));
    code.set(bulkTest, '8000');
    await clockOfLink(await linkTest(bulkTest), '2026-12-26T09:25:00Z');

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${bulkTest}: v1:8000`]);
  });

  it('is not known when each link has a value that was let go, and no clock is after that', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    code.set(notice, 'second');
    await link([notice]);
    await letGo({ targets: [notice] });
    await confirm();
    code.set(notice, 'twice');
    await clockOfLink(await link([notice]), '2026-12-26T09:15:00Z');

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: order-not-known`]);
  });

  it('is the oldest one when two branches tied it and nobody let go of it', async () => {
    const file = await link([price]);
    const other = 'chg-000000zz';
    await editRecord(file, (record) => ({ ...record, id: other }), `changes/2026-12-26-${other}.yaml`);
    await valueOfLink(file, 'v1:older');
    await clockOfLink(file, '2026-12-26T09:05:00Z');

    expect(await inFewWords()).toEqual([`${price}: v1:older`]);
  });

  it('is the one that was let go first since, also when its clock is before the one of who let go of another, and not that of the next', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    await confirm();
    code.set(notice, 'second');
    await clockOfLink(await link([notice]), '2026-12-26T09:15:00Z');
    await letGo({ targets: [notice] });
    code.set(notice, 'third');
    await link([notice]);

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:second, let go 1`]);
  });

  it('is the one that was let go first since, whatever the clocks say', async () => {
    await link([price]);
    await confirm();
    await link([notice]);
    await letGo({ targets: [notice] });
    code.set(notice, 'later');
    await clockOfLink(await link([notice]), '2026-01-01T00:00:00Z');

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:twice, let go 1`]);
  });

  it('has the part of the code that counted then, whatever counts now', async () => {
    await link([price]);
    await confirm();
    await letGo({ targets: [price] });
    await link([price], { signature: true });

    expect((await claimNow()).anchors).toMatchObject([{ mode: 'signature' }]);
    expect((await before()).map(({ tie }) => tie)).toEqual([{ target: price, mode: 'body', fingerprint: 'v1:sum' }]);
  });

  it('is of the last confirm that there is, past the answers that only let go', async () => {
    await link([price, notice, whole]);
    await confirm(pedro);
    await letGo({ targets: [notice] }, ada);
    await letGo({ targets: [whole] }, ada);

    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${pedro}`, `${whole}: v1:5, ${pedro}, let go 1, not tied`, `${notice}: v1:twice, ${pedro}, let go 1, not tied`]);
  });

  it('is also of somebody whom nobody ever added to the list', async () => {
    await link([price]);
    const file = await confirm();
    await editRecord(file, (record) => ({ ...record, actor: { type: 'human', name: 'Zoe Example' } }));

    expect(await inFewWords()).toEqual([`${price}: v1:sum, Zoe Example`]);
  });

  it('is said once of a target that the claim has twice', async () => {
    await link([price]);
    await editClaim((claim) => ({ ...claim, anchors: [...claim.anchors, ...claim.anchors] }));

    expect(await inFewWords()).toEqual([`${price}: v1:sum`]);
  });
});

describe('the value of before, when somebody reaffirmed the claim', () => {
  it('is the one that the reaffirm left, and not that of the confirm before it, also past the answers that only let go', async () => {
    await link([price, notice]);
    await confirm();
    code.set(price, 'other');
    const file = await reaffirm();
    const at = now;
    expect(await inFewWords()).toEqual([`${price}: v1:other, ${pedro}`, `${notice}: v1:twice, ${pedro}`]);

    code.set(price, 'more');
    await letGo({ targets: [price] }, ada);
    await link([price]);
    const its = (await before()).find(({ target }) => target === price);
    expect(its).toMatchObject({ isTied: true, tie: { fingerprint: 'v1:other' }, confirmed: { name: pedro, recordedAt: at, file }, letGo: [{ name: ada }] });
  });

  it('has nothing of what was let go before it, and says that nobody has confirmed what was tied after it', async () => {
    await link([price, notice]);
    await confirm();
    await letGo({ targets: [notice] });
    await reaffirm();
    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${pedro}`]);
    code.set(notice, 'later');
    await link([notice]);
    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${pedro}`, `${notice}: v1:later`]);
  });

  it('is not given when its record is not there, and is when only the confirm before it is not', async () => {
    await link([price]);
    const first = await confirm();
    code.set(price, 'other');
    const file = await reaffirm();
    expect(await inFewWords(first)).toEqual([`${price}: v1:other, ${pedro}`]);
    expect(await inFewWords(file)).toEqual([`${price}: record-not-there`]);
  });
});

describe('the text of before', () => {
  const [text, other] = ['Five or more copies get 10% off.', 'Six or more.'];
  const added = 'changes/2026-12-26-chg-00000001.yaml';
  async function textOf(...deleted: readonly string[]): Promise<ReturnType<typeof textBefore>> {
    const without: Store = { ...store, files: async (kind) => (await store.files(kind)).filter(({ name }) => !deleted.map(nameOf).includes(name)) };
    return textBefore(await claimNow(), await readRecorded(without));
  }

  it('is the one of the last answer that confirms, with who gave it, and never the one that an unlink took as it was', async () => {
    await link([price, notice]);
    const first = await confirm();
    const at = now;
    await editClaim((claim) => ({ ...claim, text: other }));
    await letGo({ targets: [notice] });
    expect(await textOf()).toEqual({ text, file: first, confirmed: { name: ada, recordedAt: at } });
    const file = await reaffirm();
    expect(await textOf()).toEqual({ text: other, file, confirmed: { name: pedro, recordedAt: now } });
  });

  it('is the one with which it was brought when nobody has confirmed it, also after an unlink', async () => {
    await link([price, notice]);
    await editClaim((claim) => ({ ...claim, text: other }));
    expect(await textOf()).toEqual({ text, file: added });
    await letGo({ targets: [notice] });
    expect(await textOf()).toEqual({ text, file: added });
  });

  it('is not given when the record that says it is not there, or nobody knows which one it is', async () => {
    await link([price]);
    expect(await textOf(added)).toEqual({ because: 'record-not-there' });
    const file = await confirm();
    expect(await textOf(added)).toMatchObject({ text });
    expect(await textOf(file)).toEqual({ because: 'record-not-there' });
    await editRecord(file, (record) => record, file.replace('.yaml', '-one.yaml'));
    await editRecord(file, (record) => record, file.replace('.yaml', '-other.yaml'));
    expect(await textOf(file)).toMatchObject({ text });
    await editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'confirm' ? { ...one, text: other } : one)) }), file.replace('.yaml', '-other.yaml'));
    expect(await textOf(file)).toEqual({ because: 'records-differ' });
    await editClaim((claim) => without(claim, 'answeredIn'));
    expect(await textOf()).toEqual({ because: 'answer-not-named' });
  });

  it('is not given when the record that brought it is in two files with a wrong name that say another one', async () => {
    await link([price]);
    await editRecord(added, (record) => record, 'changes/one.yaml');
    await editRecord(added, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'add' ? { ...one, claim: { ...one.claim, text: other } } : one)) }), 'changes/other.yaml');
    expect(await textOf(added)).toEqual({ because: 'records-differ' });
  });
});

describe('whether something changed since', () => {
  const changes = async (...deleted: readonly string[]): Promise<string[]> => Promise.all((await before(...deleted)).map((one) => changeSince(context.anchoring, one)));

  it('is said against the value of before, and not against the one of the tie now', async () => {
    await link([price, notice, whole]);
    await linkTest(bulkTest);
    await confirm();
    expect(await changes()).toEqual(['same', 'same', 'same', 'same']);

    code.set(price, 'other').set(bulkTest, '9001');
    code.delete(whole);
    await letGo({ targets: [price] });
    await link([price]);
    expect(await changes()).toEqual(['same', 'not-there', 'changed', 'changed']);
  });

  it('counts the part that counted then, whatever counts now', async () => {
    await link([price], { signature: true });
    await confirm();
    await letGo({ targets: [price] });
    await link([price]);
    expect((await claimNow()).anchors).toMatchObject([{ mode: 'body' }]);
    expect(await changes()).toEqual(['same']);
  });

  it('is not known without that value, or when the code cannot be read or compared', async () => {
    await link([price, notice]);
    const file = await confirm();
    expect(await changes(file)).toEqual(['not-known', 'not-known']);
    code.set(price, 'broken');
    expect(await changes()).toEqual(['not-known', 'same']);
    expect(await changeSince(context.anchoring, { tie: { target: notice, mode: 'body', fingerprint: 'v9:twice' } })).toBe('not-known');
  });

  it('is not known of an old test with no title', async () => {
    expect(await changeSince(context.anchoring, { tie: { target: 'test/old.test.ts', fingerprint: 'v1:a' } })).toBe('not-known');
  });
});

describe('the value of before, when nobody knows it', () => {
  it('is not given when the last answer is not there, also of what a link has', async () => {
    await link([price]);
    const file = await confirm();
    await link([notice]);

    expect(await inFewWords(file)).toEqual([`${price}: record-not-there`, `${notice}: record-not-there`]);
  });

  it('is not given when the confirm behind an answer is not there, and that answer still says what it let go', async () => {
    await link([price, notice]);
    const file = await confirm();
    await letGo({ targets: [notice] });

    expect(await inFewWords(file)).toEqual([`${price}: record-not-there`, `${notice}: record-not-there, let go 1, not tied`]);
  });

  it.each([
    ['who confirmed it', (claim: Claim): Claim => ({ ...claim, status: 'in-doubt', provenance: without(claim.provenance, 'confirmedAt') })],
    ['when somebody confirmed it', (claim: Claim): Claim => ({ ...claim, status: 'in-doubt', provenance: without(claim.provenance, 'confirmedBy') })],
    ['that it is confirmed', (claim: Claim): Claim => ({ ...claim, provenance: without(claim.provenance, 'confirmedBy', 'confirmedAt') })],
  ])('is not given when somebody took out by hand which answer was the last one, and the claim still says %s', async (_, change) => {
    const file = await link([price]);
    await confirm();
    await valueOfLink(file, 'v1:first');
    await editClaim((claim) => change(without(claim, 'answeredIn')));

    expect(await inFewWords()).toEqual([`${price}: answer-not-named`]);
  });

  it('is not given when what was let go before the last confirm had another value than its link, and no clock is after that', async () => {
    await link([price]);
    const first = await link([notice]);
    await letGo({ targets: [notice] });
    await valueOfLink(first, 'v1:first');
    await confirm();
    code.set(notice, 'later');
    const file = await link([notice]);
    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: v1:later`]);

    await clockOfLink(file, '2026-12-26T09:25:00Z');
    expect(await inFewWords()).toEqual([`${price}: v1:sum, ${ada}`, `${notice}: order-not-known`]);
  });

  it('is given when only a record before the last confirm is not there', async () => {
    await link([price, notice]);
    const file = await letGo({ targets: [notice] });
    await confirm();

    expect(await inFewWords(file)).toEqual([`${price}: v1:sum, ${ada}`]);
  });

  it('is not given when the answers come one after another in a ring', async () => {
    await link([price, notice]);
    const file = await letGo({ targets: [notice] });
    await editRecord(file, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'unlink' ? { ...one, after: record.id } : one)) }));

    expect(await inFewWords()).toEqual([`${price}: records-in-a-ring`, `${notice}: records-in-a-ring, let go 1, not tied`]);
  });

  it('is not given when the record of the confirm is in two files with a wrong name that do not say the same', async () => {
    await link([price]);
    const file = await confirm();
    const [one, other] = ['-one.yaml', '-other.yaml'].map((end) => file.replace('.yaml', end));
    if (one === undefined || other === undefined) throw new Error('there are two');
    await editRecord(file, (record) => record, one);
    await editRecord(file, (record) => record, other);
    expect(await inFewWords(file)).toEqual([`${price}: v1:sum, ${ada}`]);

    await editRecord(file, (record) => ({ ...record, delta: record.delta.map((its) => (its.op === 'confirm' ? { ...its, anchors: its.anchors.map((tie) => ({ ...tie, fingerprint: 'v1:other' })) } : its)) }), other);
    expect(await inFewWords(file)).toEqual([`${price}: records-differ`]);

    // One of them does not have the tie.
    await editRecord(file, (record) => ({ ...record, delta: record.delta.map((its) => (its.op === 'confirm' ? { ...its, anchors: [] } : its)) }), other);
    expect(await inFewWords(file)).toEqual([`${price}: records-differ`]);
  });

  it('is not given of a tie that no record has', async () => {
    await link([price]);
    await confirm();
    const file = await link([notice]);
    await letGo({ targets: [price] });

    expect(await inFewWords(file)).toEqual([`${notice}: no-record-of-tie`, `${price}: v1:sum, ${ada}, let go 1, not tied`]);
  });
});

/** Versions of files, the newest first, or the reason why one is not read. */
type Versions = Readonly<Record<string, readonly (Readonly<Record<string, string>> | Extract<PastVersion, { gap: unknown }>['gap'])[]>>;

/** `lasts`: how many milliseconds each file takes, whatever its limit is. */
function git(files: Versions, lasts = 0): PastFiles & { asked: [string, SearchLimit][]; read: number } {
  let time = 5_000;
  const its = {
    asked: [] as [string, SearchLimit][],
    read: 0,
    now: () => time,
    async *versionsOf(path: string, limit: SearchLimit): AsyncGenerator<PastVersion> {
      its.asked.push([path, limit]);
      time += lasts;
      await Promise.resolve();
      for (const version of files[path] ?? []) {
        its.read += 1;
        yield typeof version === 'string' ? { gap: version } : { code: codeWith(new Map(Object.entries(version).map(([name, value]) => [name === '' ? path : `${path}#${name}`, value]))) };
      }
    },
  };
  return its;
}

describe('the code of before', () => {
  const [pricingFile, noticeFile, testFile] = ['src/pricing.ts', 'src/notice.ts', 'test/pricing.test.ts'];
  const codeIn = async (files: PastFiles): Promise<unknown[]> => (await codeOfBefore(files, await before())).map(({ code: its }) => its);

  it('is the one of the newest version that gives the value of before', async () => {
    await link([price]);
    await confirm();
    const past = git({ [pricingFile]: [{ priceOrder: 'newest' }, {}, { priceOrder: 'broken' }, { priceOrder: 'sum' }, { priceOrder: 'sum' }] });

    expect(await codeIn(past)).toEqual([{ found: true, passages: [{ line: 3, text: 'text of sum' }] }]);
    expect(past.read).toBe(4);
  });

  it('is given with what was asked of it', async () => {
    await link([price]);
    const asked = await before();

    expect(await codeOfBefore(git({}), asked)).toEqual(asked.map((one) => ({ ...one, code: { found: false, because: [{ is: 'in-no-version' }] } })));
  });

  it('is compared by what counted then: the signature, the file or the test', async () => {
    await link([price], { signature: true });
    await link([whole]);
    await linkTest(bulkTest);
    const past = git({
      [pricingFile]: [{ priceOrder: 'other' }, { priceOrder: 'sum' }],
      [whole]: [{ '': '6' }, { '': '5' }],
      [testFile]: [{ 'takes 10 % off': '8000' }, { 'takes 10 % off': '9000' }],
    });

    expect(await codeIn(past)).toEqual(['sum', '5', '9000'].map((text) => ({ found: true, passages: [{ line: 3, text: `text of ${text}` }] })));
  });

  it('is looked for once in each file, however many ties are of it, each file with its part of the time', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    await linkTest(taxTest);
    const past = git({
      [testFile]: [{ 'takes 10 % off': '9000' }, { 'takes 10 % off': 'older', 'adds the tax': '9360' }, {}],
      [noticeFile]: [{ sendNotice: 'other' }],
    });

    expect(await codeIn(past)).toMatchObject([{ found: false }, { found: false }, { found: true }, { found: true }]);
    const limit = { ...searchLimit, milliseconds: searchLimit.milliseconds / 3 };
    expect(past.asked).toEqual([pricingFile, noticeFile, testFile].map((path) => [path, limit]));
    expect(past.read).toBe(3);
  });

  it('is not looked for in any other file once the time of the whole question ended, and says that it stopped', async () => {
    await link([price, notice, whole]);
    const files: Versions = { [pricingFile]: [{ priceOrder: 'sum' }], [noticeFile]: [{ sendNotice: 'other' }], [whole]: [{ '': '5' }] };

    const slow = git(files, 600);
    const limit = { ...searchLimit, milliseconds: 900 };
    expect((await codeOfBefore(slow, await before(), limit)).map(({ code: its }) => its)).toMatchObject([{ found: true }, { found: false, because: [{ is: 'in-no-version' }] }, { found: false, because: [{ is: 'stopped' }] }]);
    // Each one has its part, and never more than what is left.
    expect(slow.asked.map(([path, its]) => [path, its.milliseconds])).toEqual([[pricingFile, 300], [noticeFile, 300]]);

    const last = git(files, 400);
    await codeOfBefore(last, await before(), limit);
    expect(last.asked.map(([, its]) => its.milliseconds)).toEqual([300, 300, 100]);
  });

  it('is not looked for when nobody knows its value, and says why', async () => {
    await link([price]);
    const file = await confirm();
    const past = git({ [pricingFile]: [{ priceOrder: 'sum' }] });

    expect((await codeOfBefore(past, await before(file))).map(({ code: its }) => its)).toEqual([{ found: false, because: [{ is: 'record-not-there' }] }]);
    expect(past.asked).toEqual([]);
  });

  it('says each thing that was not looked at, once, and does not say then that no version has it', async () => {
    await link([price]);
    const past = git({ [pricingFile]: ['history-not-whole', { priceOrder: 'other' }, 'version-not-here', 'version-too-big', 'version-too-big', 'stopped'] });

    expect(await codeIn(past)).toEqual([
      { found: false, because: [{ is: 'history-not-whole' }, { is: 'version-not-here' }, { is: 'version-too-big' }, { is: 'stopped' }] },
    ]);
  });

  it('says that no version has it when what was not looked at is of another file', async () => {
    await link([price, notice]);

    expect(await codeIn(git({ [noticeFile]: ['stopped'] }))).toEqual([{ found: false, because: [{ is: 'in-no-version' }] }, { found: false, because: [{ is: 'stopped' }] }]);
  });

  it('says that the value has rules that this version does not have', async () => {
    await link([price]);
    const asked = (await before()).map((one) => ({ ...one, tie: { target: price, mode: 'body' as const, fingerprint: 'v9:sum' } }));

    expect((await codeOfBefore(git({ [pricingFile]: [{ priceOrder: 'sum' }] }), asked)).map(({ code: its }) => its)).toEqual([{ found: false, because: [{ is: 'cannot-be-compared' }] }]);
  });

  it('says what git says when it cannot be read, of each tie, and does not stop', async () => {
    await link([price, notice]);
    const failing: PastFiles = {
      now: () => 0,
      // eslint-disable-next-line @typescript-eslint/require-await, require-yield
      async *versionsOf(path) {
        throw new CommandError(`cannot read ${path}`);
      },
    };

    expect(await codeIn(failing)).toEqual([pricingFile, noticeFile].map((path) => ({ found: false, because: [{ is: 'git-cannot-be-read', problem: `cannot read ${path}` }] })));
  });

  it('does not hide a bug', async () => {
    await link([price]);
    const failing: PastFiles = {
      now: () => 0,
      // eslint-disable-next-line @typescript-eslint/require-await, require-yield
      async *versionsOf() {
        throw new Error('a bug');
      },
    };

    await expect(codeIn(failing)).rejects.toThrow('a bug');
  });
});

describe('a test whose value the last answer did not accept', () => {
  /** A confirm that accepts the test, and then an answer that keeps it with that value without accepting it. */
  async function answeredWithoutAccepting(valueThen: string): Promise<string> {
    await link([price]);
    await linkTest(bulkTest);
    const file = await confirm();
    code.set(bulkTest, valueThen);
    const second = await reaffirm();
    await editRecord(second, (record) => ({ ...record, delta: record.delta.map((one) => (one.op === 'reaffirm' ? { ...one, tests: (one.tests ?? []).map((tie) => without(tie, 'acceptedIn')) } : one)) }));
    return file;
  }
  const ofTheTest = async (...deleted: readonly string[]): Promise<TieBefore['notAccepted']> => (await before(...deleted)).find(({ kind }) => kind === 'test')?.notAccepted;

  it('was accepted by nobody, when what somebody accepted is another value', async () => {
    await answeredWithoutAccepting('9001');

    expect(await ofTheTest()).toBe('by-nobody');
  });

  it('is not said to be accepted by nobody with a record lost, which can be the one that accepted it', async () => {
    const file = await answeredWithoutAccepting('9000');

    expect(await ofTheTest()).toBe('by-that-answer');
    expect(await ofTheTest(file)).toBe('by-that-answer');
  });
});
