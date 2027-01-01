import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  askToConfirm,
  askToReaffirm,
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
  listCapabilities,
  parseDocument,
  reaffirmClaim,
  readCapability,
  renderStoreViews,
  serializeDocument,
  showCapability,
  unlinkClaim,
  type Anchoring,
  type Claim,
  type CodeText,
  type ConfirmContext,
  type LinkClaimInput,
  type ShownClaim,
  type Store,
  type TestResolution,
  type UnlinkInput,
  type Unresolved,
} from '../../src/index.js';
import { asShown, unmarked } from '../as-shown.js';
import { peopleRecord } from '../../src/testing/index.js';

// ADR-0024, "Every answer has its record": a tie that the records of a claim have and the claim does not.

const agent = { type: 'agent', name: 'Claude Code', model: 'a-model' } as const;
const [ada, pedro] = ['Ada Example', 'Pedro Example'];
const [price, notice, whole] = ['src/pricing.ts#priceOrder', 'src/notice.ts#sendNotice', 'src/limits.ts'];
const [bulkTest, taxTest] = ['test/pricing.test.ts#takes 10 % off', 'test/pricing.test.ts#adds the tax'];
const [pricing, rule] = ['order-pricing', 'clm-00000002'];

let store: Store;
let context: ConfirmContext;
/** What each target has now. */
let code: Map<string, string>;
/** The files of changes/ that nobody finds, and those that are there with other text. */
let deleted: Set<string>;
let spoiled: Set<string>;

function valueOf(target: string): Promise<Extract<TestResolution, { ok: true }> | Unresolved> {
  const found = code.get(target);
  if (found === 'unreadable') return Promise.resolve({ ok: false, reason: 'cannot-be-read', problem: 'mend the file' });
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
    return found.ok ? { ...found, fingerprint: `${found.fingerprint} from outside`, leavesOut: true, returnsNotWritten: [] } : found;
  },
  resolveFile: valueOf,
  resolveTest: ({ path, title }) => valueOf(`${path}#${title}`),
  textOf: (path, symbol) => textOf(symbol === undefined ? path : `${path}#${symbol}`),
  textOfTest: (path, title) => textOf(`${path}#${title}`),
};

beforeEach(async () => {
  let next = 0;
  code = new Map([[price, 'sum'], [notice, 'twice'], [whole, '5'], [bulkTest, '9000'], [taxTest, '9360']]);
  [deleted, spoiled] = [new Set(), new Set()];
  const memory = createMemoryStore();
  store = {
    ...memory,
    files: async (kind) =>
      (await memory.files(kind))
        .filter((file) => kind !== 'change' || !deleted.has(file.name))
        .map((file) => (kind === 'change' && spoiled.has(file.name) ? { name: file.name, ok: true, text: 'nothing of a record' } : file)),
  };
  context = {
    store,
    anchoring,
    clock: { now: () => new Date('2026-12-26T09:30:00Z') },
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, (next += 1)]) },
    nameInGit: () => Promise.resolve(ada),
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

/** Each of these gives the file of its record, as a message names it. */
async function link(targets: readonly string[], more: Partial<LinkClaimInput> = {}, where = store): Promise<string> {
  return (await linkClaim({ ...context, store: where }, { claim: rule, targets, actor: agent, ...more })).changeFile;
}
const linkTest = (target: string, strength: 'asserts-real' | 'runs-only' = 'asserts-real'): Promise<string> => link([], { tests: [{ target, strength }] });
async function confirm(): Promise<string> {
  return (await confirmClaim(context, await askToConfirm(context, rule))).changeFile;
}
const asked = (change: Partial<UnlinkInput>): UnlinkInput => ({ claim: rule, targets: [], tests: [], reason: 'It has nothing to do with it.', ...change });
async function letGo(change: Partial<UnlinkInput>): Promise<string> {
  return (await unlinkClaim(context, await askToUnlink(context, asked(change)))).changeFile;
}
async function confirmAsStillTrue(): Promise<void> {
  await reaffirmClaim(context, await askToReaffirm(context, { claim: rule, reason: 'Still true.' }));
}
const nameOf = (file: string): string => file.slice('changes/'.length);

const claimNow = async (): Promise<Claim> => onlyOne((await readCapability(store, pricing)).claims);
const shown = async (where = store): Promise<ShownClaim> => onlyOne((await showCapability({ store: where, anchoring }, pricing)).claims);
function onlyOne<T>(all: readonly T[]): T {
  const [one] = all;
  if (one === undefined || all.length > 1) throw new Error('there is not one');
  return one;
}
async function editClaim(change: (claim: Claim) => Claim): Promise<void> {
  const capability = await readCapability(store, pricing);
  await store.write('capability', pricing, serializeDocument('capability', { ...capability, claims: capability.claims.map(change) }));
}
/** By hand. */
const takeOut = (target: string): Promise<void> =>
  editClaim(({ tests, ...claim }) => {
    const left = tests?.filter((tie) => tie.target !== target) ?? [];
    return { ...claim, anchors: claim.anchors.filter((tie) => tie.target !== target), ...(left.length > 0 && { tests: left }) };
  });
/** What was made on the other side is thrown away, but for its records: a conflict where one side was kept whole. */
async function leftOut(other: () => Promise<unknown>): Promise<void> {
  const side = (await store.read('capability', pricing)) ?? '';
  await other();
  await store.write('capability', pricing, side);
}

/** The ties of a record of link in the one that brought the claim, and no record of that link. */
async function asIfAdded(file: string): Promise<string> {
  const id = nameOf(file).replace('.yaml', '');
  const change = (await claimNow()).provenance.changeId;
  const added = (await store.list('change')).find((name) => name.endsWith(change)) ?? '';
  const [of, to] = await Promise.all([id, added].map(async (name) => {
    const read = parseDocument('changeRecord', (await store.read('change', name)) ?? '');
    if (!read.ok) throw new Error(read.problems.join());
    if (!('status' in read.value)) throw new Error('expected a claim record');
    return read.value;
  }));
  if (of === undefined || to === undefined) throw new Error('a record is not there');
  const anchors = of.delta.flatMap((one) => (one.op === 'link' ? (one.anchors ?? []) : []));
  await store.write('change', added, serializeDocument('changeRecord', { ...to, delta: to.delta.map((one) => (one.op === 'add' ? { ...one, claim: { ...one.claim, anchors } } : one)) }));
  await store.write('change', id, serializeDocument('changeRecord', { ...of, status: 'discarded' }));
  return `changes/${added}.yaml`;
}

const problems = async (where = store): Promise<string[]> => (await lintStore(where)).map(({ file, problem }) => `${file}: ${unmarked(problem)}`);
const aYes = 'a yes to ctxdoc reaffirm puts that tie back. If the claim should not have it, let it go with ctxdoc unlink';
const isNot = (target: string, file: string, its = ''): string => `is not tied to ${target}, and ${file}${its} has that tie: ${aYes}`;
/** What lint, which reads no code, says in the place of that. */
const sends = 'ctxdoc check says what to do';
/** What is said in the place of it while reaffirm is refused. */
const notYet = 'ctxdoc reaffirm cannot be done yet, and what to do with this claim says what comes first';
/** The same when an answer that the claim does not go back to let it go. */
const wasLetGoIn = (target: string, file: string, other: string): string =>
  `is not tied to ${target}, and ${file} has that tie. ${other} let it go, and is not among the answers that the claim goes back to: a yes to ctxdoc reaffirm puts that tie back. If the claim should not have it, let it go with ctxdoc unlink`;
const inLint = (line: string): string => line.replace(aYes, sends).replace(notYet, sends);
const answerNames = (target: string, file: string): string => `is tied to ${target}, and ${file} left the claim in doubt and names that tie`;
const canUnlink = (target: string, file: string): string => `${answerNames(target, file)}. If the claim should not have that tie, let it go: ctxdoc unlink ${rule} ${target} --reason '<why>'`;
/** Lint and check name it, with the claim, the target and the file, and show and the views have the claim in doubt. */
async function isNamed(...reasons: readonly string[]): Promise<void> {
  const wrong = reasons.map((reason) => `capabilities/${pricing}.yaml: claim ${rule} ${reason}`);
  expect((await problems()).map(unmarked)).toEqual(wrong.map((line) => inLint(line).replace(/\. If the claim should not have that tie, let it go: .+$/, '. To see what to do, run: ctxdoc check')));
  const checked = await checkClaims({ store, anchoring });
  expect(checked.problems.map(({ file, problem }) => `${file}: ${unmarked(problem)}`)).toEqual(wrong);
  expect(checked.toReview.map((one) => ({ ...one, records: one.records.map(unmarked) }))).toMatchObject([{ claim: rule, status: 'in-doubt', records: reasons }]);
  const claim = await shown();
  expect(claim.status).toBe('in-doubt');
  expect(linesOfWhy(claim).filter((line) => line.startsWith('In doubt: it')).map(unmarked)).toEqual(reasons.map((reason) => `In doubt: it ${reason}`));
  await renderStoreViews({ store, anchoring });
  for (const view of ['product', 'technical']) expect(await store.read('view', `${pricing}.${view}`)).toMatch(new RegExp(`_\\(in-doubt, (not tied, )?${rule}\\)_`));
}
async function nothingIsNamed(status = 'inferred'): Promise<void> {
  expect(await problems()).toEqual([]);
  expect(await shown()).toMatchObject({ status });
}

it('names the tie and answer in a review and clears the review after reaffirming', async () => {
  await link([price]);
  await confirm();
  await link([notice]);
  const before = await claimNow();
  let answer = '';
  await leftOut(async () => {
    code.set(notice, 'once');
    answer = await letGo({ targets: [notice] });
  });
  code.set(notice, 'twice');

  const says = answerNames(notice, answer);
  expect((await problems()).map(unmarked)).toEqual([expect.stringContaining(`${says}. To see what to do, run: ctxdoc check`)]);
  const checked = await checkClaims({ store, anchoring });
  expect(checked.problems).toHaveLength(1);
  expect(checked.problems[0]?.problem).toContain(says);
  expect(checked.toReview).toMatchObject([{ claim: rule, status: 'in-doubt' }]);
  expect(await shown()).toMatchObject({ status: 'in-doubt' });
  await renderStoreViews({ store, anchoring });
  for (const view of ['product', 'technical']) expect(await store.read('view', `${pricing}.${view}`)).toContain(says.replace('#', '\\#'));
  expect(await claimNow()).toEqual(before);
  await confirmAsStillTrue();
  await nothingIsNamed('confirmed');
  await letGo({ targets: [notice] });
  await link([notice]);
  await nothingIsNamed('confirmed');
});

it('keeps the review settled for a test after it is tied again', async () => {
  await link([price]);
  await confirm();
  await linkTest(taxTest);
  let answer = '';
  await leftOut(async () => {
    code.set(price, 'changed');
    answer = await letGo({ tests: [taxTest] });
    code.set(price, 'sum');
    await linkTest(taxTest);
  });
  expect((await problems()).map(unmarked)).toEqual([expect.stringContaining(answerNames(taxTest, answer))]);
  await letGo({ tests: [taxTest] });
  await confirmAsStillTrue();
  await linkTest(taxTest);
  expect((await problems()).map(unmarked)).toEqual([expect.stringContaining(answerNames(taxTest, answer))]);
  await confirmAsStillTrue();
  await letGo({ tests: [taxTest] });
  await linkTest(taxTest);
  await nothingIsNamed('confirmed');
});

it.each(['available', 'missing', 'known lost'])('checks the earlier record when it is %s', async (history) => {
  await link([price]);
  await confirm();
  await link([notice]);
  let branch = '';
  let acknowledged = '';
  let answer = '';
  await leftOut(async () => {
    branch = await letGo({ targets: [notice] });
    await confirmAsStillTrue();
    acknowledged = (await store.list('change')).at(-1) ?? '';
    await link([notice]);
    code.set(notice, 'once');
    answer = await letGo({ targets: [notice] });
    code.set(notice, 'twice');
  });
  await confirmAsStillTrue();
  await letGo({ targets: [notice] });
  await link([notice]);
  if (history !== 'available') deleted.add(nameOf(branch));
  if (history === 'known lost') {
    const read = parseDocument('changeRecord', (await store.read('change', acknowledged)) ?? '');
    if (!read.ok || !('status' in read.value)) throw new Error('answer record is missing');
    const delta = read.value.delta.map((op) => op.op === 'reaffirm' && op.after !== undefined ? { ...op, lost: [op.after] } : op);
    await store.write('change', acknowledged, serializeDocument('changeRecord', { ...read.value, delta }));
  }
  if (history === 'missing') expect((await problems()).map(unmarked)).toEqual([expect.stringContaining(answerNames(notice, answer))]);
  else await nothingIsNamed('confirmed');
});

it('does not offer to let go of a different tie while code cannot be read', async () => {
  await link([price]);
  await confirm();
  await link([notice]);
  let answer = '';
  await leftOut(async () => {
    code.set(notice, 'once');
    answer = await letGo({ targets: [notice] });
    code.set(notice, 'twice');
  });
  code.set(price, 'unreadable');
  expect((await shown()).why?.records.map(unmarked)).toEqual([answerNames(notice, answer)]);
});

it('keeps a review open when another answer only lets go of ties', async () => {
  await link([price, whole]);
  await confirm();
  await link([notice]);
  let answer = '';
  await leftOut(async () => {
    code.set(notice, 'once');
    answer = await letGo({ targets: [notice] });
    await letGo({ targets: [whole] });
  });
  code.set(notice, 'twice');
  expect((await shown()).why?.records.map(unmarked)).toEqual([canUnlink(notice, answer)]);
});

it('distinguishes keeping a tie from confirming it', async () => {
  await link([price, whole]);
  await confirm();
  await link([notice]);
  const before = await claimNow();
  await letGo({ targets: [whole] });
  await letGo({ targets: [notice] });
  await link([notice]);
  let answer = '';
  await leftOut(async () => {
    await editClaim(() => before);
    code.set(notice, 'once');
    answer = await letGo({ targets: [notice] });
  });
  code.set(notice, 'twice');
  expect((await shown()).why?.records.map(unmarked)).toEqual([canUnlink(notice, answer)]);
});

it('names a test of the claim as well as a piece of code', async () => {
  await link([price]);
  await confirm();
  await link([notice]);
  await linkTest(taxTest);
  let answer = '';
  await leftOut(async () => {
    code.set(notice, 'once');
    answer = await letGo({ targets: [notice] });
  });
  code.set(notice, 'twice');
  const { why } = await shown();
  expect(why?.records.map(unmarked)).toEqual([
    canUnlink(notice, answer),
    `${answerNames(taxTest, answer)}. If the claim should not have that tie, let it go: ctxdoc unlink ${rule} --test '${taxTest}' --reason '<why>'`,
  ]);
});

it('continues a review until reaffirmed without naming its current answer twice', async () => {
  await link([price, notice]);
  await confirm();
  code.set(notice, 'once');
  await letGo({ targets: [notice] });
  await link([notice]);
  expect(await problems()).toEqual([]);
  expect(await shown()).toMatchObject({ status: 'in-doubt' });
});

it('reviews a tie added after the most recent answer about that tie let it go', async () => {
  await link([price, notice]);
  await confirm();
  const before = await claimNow();
  await letGo({ targets: [notice] });
  await link([notice]);
  let answer = '';
  await leftOut(async () => {
    await editClaim(() => before);
    code.set(notice, 'once');
    answer = await letGo({ targets: [notice] });
  });
  code.set(notice, 'twice');
  expect((await shown()).why?.records.map(unmarked)).toEqual([canUnlink(notice, answer)]);
});

it('does not name a doubt acknowledged in a later answer', async () => {
  await link([price]);
  await confirm();
  await confirmAsStillTrue();
  const reaffirmed = (await store.list('change')).at(-1) ?? '';
  await link([notice]);
  let answer = '';
  await leftOut(async () => {
    code.set(notice, 'once');
    answer = await letGo({ targets: [notice] });
  });
  code.set(notice, 'twice');
  const recorded = parseDocument('changeRecord', (await store.read('change', reaffirmed)) ?? '');
  const doubt = parseDocument('changeRecord', (await store.read('change', nameOf(answer).replace(/\.yaml$/, ''))) ?? '');
  if (!recorded.ok || !doubt.ok || !('status' in recorded.value)) throw new Error('an answer is not there');
  const delta = recorded.value.delta.map((operation) => operation.op === 'reaffirm' ? { ...operation, lost: [doubt.value.id] } : operation);
  await store.write('change', reaffirmed, serializeDocument('changeRecord', { ...recorded.value, delta }));
  await nothingIsNamed('confirmed');
});

it.each([true, false])('does not name a settled answer in a review (tie confirmed: %s)', async (confirmed) => {
  await link(confirmed ? [price, notice] : [price]);
  await confirm();
  if (!confirmed) await link([notice]);
  await leftOut(async () => {
    if (confirmed) code.set(notice, 'once');
    await letGo({ targets: [notice] });
  });
  code.set(notice, 'twice');
  await nothingIsNamed('confirmed');
});

it.each(['an earlier answer is missing', 'an answer already resolved it', 'the claim is retired'])('limits the review when %s', async (condition) => {
  await link([price]);
  const first = await confirm();
  await confirmAsStillTrue();
  await link([notice]);
  await leftOut(async () => {
    code.set(notice, 'once');
    await letGo({ targets: [notice] });
    code.set(notice, 'twice');
    if (condition === 'an answer already resolved it') await confirmAsStillTrue();
  });
  if (condition === 'an earlier answer is missing') deleted.add(nameOf(first));
  if (condition === 'the claim is retired') await editClaim((claim) => ({ ...claim, status: 'retired' }));
  expect((await problems()).join('\n')).not.toContain('left the claim in doubt and names that tie');
  if (condition === 'an answer already resolved it') await nothingIsNamed('confirmed');
});

describe('a tie that is not in the claim, and whose code is gone', () => {
  const gone = `${notice}: the code is no longer there`;
  beforeEach(async () => {
    await link([price, notice, whole]);
    await takeOut(notice);
    code.delete(notice);
  });

  it('is said by check and show to have no code any more', async () => {
    expect((await shown()).why?.code).toMatchObject([{ target: notice, problem: 'the code is no longer there' }]);
    expect((await checkClaims({ store, anchoring })).toReview[0]?.code).toMatchObject([{ target: notice }]);
    expect(linesOfWhy(await shown())).toContainEqual(expect.stringContaining(gone) as string);
  });

  it('is said by the question of unlink, which names nothing that is not on its screen', async () => {
    const { why } = await askToUnlink(context, asked({ targets: [notice] }));
    expect(why.map(unmarked).join('\n')).toContain(gone);
    expect(why.map(unmarked).join('\n')).toContain('after this yes, ctxdoc reaffirm can be done');
    expect(why.map(unmarked).join('\n')).not.toContain('what to do with this claim');
    await letGo({ targets: [notice] });
    await confirmAsStillTrue();
    await nothingIsNamed('confirmed');
  });

  it('is not promised a reaffirm after a yes that lets go of another tie', async () => {
    const { why } = await askToUnlink(context, asked({ targets: [whole] }));
    expect(why.map(unmarked).join('\n')).toContain('ctxdoc reaffirm cannot be done yet');
    expect(why.map(unmarked).join('\n')).not.toContain('what to do with this claim');
    expect(why.map(unmarked).join('\n')).not.toContain('after this yes');
  });

  it('can be let go of while the code of another tie that is not there cannot be read', async () => {
    code.set(notice, 'unreadable');
    await expect(askToUnlink(context, asked({ targets: [whole] }))).resolves.toBeDefined();
  });
});

describe('a tie that no record has, while other code cannot be read, which stops unlink', () => {
  const added = 'src/new.ts';
  const start = `capabilities/${pricing}.yaml: claim ${rule} is tied to ${added}, and no change record that can be read says so: put back the one that is missing, for example from git but not over another file`;
  const inCheck = async (): Promise<string[]> => (await checkClaims({ store, anchoring })).problems.map(({ file, problem }) => `${file}: ${unmarked(problem)}`);
  beforeEach(async () => {
    code.set(added, 'new');
    await link([price]);
    await editClaim((claim) => ({ ...claim, anchors: [...claim.anchors, { target: added, mode: 'file', fingerprint: 'v1:new' }] }));
  });

  it('lint, which reads no code, sends to check, and check says to let go of it', async () => {
    expect(await problems()).toEqual([`${start}. If it cannot be, ctxdoc check says what to do`]);
    expect(await inCheck()).toEqual([`${start}, or let go of those ties with ctxdoc unlink`]);
  });

  it('check promises the unlink only once that code can be read', async () => {
    code.set(price, 'unreadable');
    expect(await inCheck()).toEqual([`${start}, or, once all of the code of the claim can be read, let go of those ties with ctxdoc unlink`]);
    await expect(askToUnlink(context, asked({ targets: [added] }))).rejects.toThrow('until that is mended');
  });
});

describe('a tie that is not in the claim is named, and puts it in doubt', () => {
  it('when only a record of link has it, also when its code had changed: taking it out ends no doubt', async () => {
    const file = await link([price, notice]);
    code.set(notice, 'once');
    expect((await shown()).status).toBe('in-doubt');
    await takeOut(notice);
    await isNamed(isNot(notice, file));
  });

  it('when it is a test', async () => {
    await link([price]);
    const file = await linkTest(bulkTest);
    await takeOut(bulkTest);
    await isNamed(isNot(bulkTest, file));
  });

  it('when the last answer has it, as before', async () => {
    await link([price]);
    const file = await confirm();
    await takeOut(price);
    await isNamed(isNot(price, file, ', its last answer,'));
  });

  it('when an answer before the last one has it, and the last one neither has it nor let it go', async () => {
    await link([price, notice, whole]);
    const file = await confirm();
    await takeOut(notice);
    await letGo({ targets: [whole] });
    const claim = await claimNow();
    expect(claim).toMatchObject({ status: 'in-doubt' });
    expect((await problems()).join()).toContain(inLint(isNot(notice, file)));
    expect((await shown()).status).toBe('in-doubt');
  });

  /** The record of an answer without a tie that it has. */
  async function withoutIn(file: string, target: string): Promise<string> {
    const read = parseDocument('changeRecord', (await store.read('change', nameOf(file).replace('.yaml', ''))) ?? '');
    if (!read.ok) throw new Error(read.problems.join());
    if (!('status' in read.value)) throw new Error('expected an answer record');
    const delta = read.value.delta.map((one) => (one.op === 'confirm' ? { ...one, anchors: one.anchors.filter((tie) => tie.target !== target) } : one));
    return serializeDocument('changeRecord', { ...read.value, delta });
  }

  it('when an answer has it from before the one that confirmed the claim, which does not', async () => {
    await link([price, notice, whole]);
    const file = await letGo({ targets: [whole] });
    const last = await confirm();
    await store.write('change', nameOf(last).replace('.yaml', ''), await withoutIn(last, notice));
    await takeOut(notice);
    await isNamed(isNot(notice, file));
  });

  it('with the record of link, when the last answer is in two files and only one of them has it', async () => {
    const file = await link([price, notice]);
    const last = await confirm();
    const [text, other] = [(await store.read('change', nameOf(last).replace('.yaml', ''))) ?? '', await withoutIn(last, notice)];
    deleted.add(nameOf(last));
    await store.write('change', 'one', text);
    await store.write('change', 'other', other);
    await takeOut(notice);
    expect((await problems()).join()).toContain(inLint(isNot(notice, file)));
  });

  it('when it was made after the last answer', async () => {
    await link([price]);
    await confirm();
    const file = await link([notice]);
    await takeOut(notice);
    await isNamed(isNot(notice, file));
  });

  it('when one side of two that only had link was kept whole', async () => {
    await link([price]);
    let file = '';
    await leftOut(async () => { file = await link([notice]); });
    await link([whole]);
    await isNamed(isNot(notice, file));
  });

  it('when the side of an answer was kept whole, and the other one had a link', async () => {
    await link([price]);
    let file = '';
    await leftOut(async () => { file = await link([notice]); });
    // The answer was made where nobody had that link.
    deleted.add(nameOf(file));
    await confirm();
    deleted.clear();
    await isNamed(isNot(notice, file));
  });

  it('when the side of a link was kept whole, and an answer let nothing of it go', async () => {
    await link([price, notice]);
    await leftOut(confirm);
    await nothingIsNamed();
    await takeOut(notice);
    expect((await problems()).join()).toContain(`is not tied to ${notice}`);
  });

  it('when it was let go, tied again, confirmed and then taken out', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    await link([notice]);
    const file = await confirm();
    await takeOut(notice);
    await isNamed(isNot(notice, file, ', its last answer,'));
  });

  it.each([['link', false], ['claim add', true]])('when it was let go in doubt in a side that was left out, and git took it out of the claim all the same: a tie of %s', async (_, ofAdd) => {
    let file = await link([price, notice]);
    if (ofAdd) file = await asIfAdded(file);
    code.set(notice, 'once');
    let other = '';
    await leftOut(async () => { other = await letGo({ targets: [notice] }); });
    await takeOut(notice);
    // The claim of the side that was kept does not have it, so there is nothing to put back from git.
    await isNamed(wasLetGoIn(notice, file, other), canUnlink(price, other));
    await confirmAsStillTrue();
    await nothingIsNamed('confirmed');
  });

  it.each([['link', false], ['claim add', true]])('when an answer that let it go was left out, and it was taken out later: a tie of %s', async (_, ofAdd) => {
    let file = await link([price, notice]);
    if (ofAdd) file = await asIfAdded(file);
    let other = '';
    await leftOut(async () => { other = await letGo({ targets: [notice] }); });
    await nothingIsNamed();
    await takeOut(notice);
    await isNamed(wasLetGoIn(notice, file, other));
  });

  it('when the side that was left out tied it and let it go', async () => {
    await link([price, whole]);
    const files: string[] = [];
    await leftOut(async () => { files.push(await link([notice]), await letGo({ targets: [notice] })); });
    const [file = '', other = ''] = files;
    await isNamed(wasLetGoIn(notice, file, other));
    await letGo({ targets: [whole] });
    expect((await problems()).join()).toContain(inLint(wasLetGoIn(notice, file, other)));
    await letGo({ targets: [notice] });
    await nothingIsNamed('in-doubt');
  });

  it('with the last record that has it when an answer does, also when one that was left out let it go', async () => {
    await link([price, notice]);
    const file = await confirm();
    let other = '';
    await leftOut(async () => { other = await letGo({ targets: [notice] }); });
    await takeOut(notice);
    await isNamed(wasLetGoIn(notice, `${file}, its last answer,`, other));
  });

  it('and says nothing of an answer that let it go while one on the way back is not there', async () => {
    await link([price, notice, whole]);
    const first = await letGo({ targets: [whole] });
    const file = await confirm();
    await leftOut(() => letGo({ targets: [notice] }));
    await takeOut(notice);
    deleted.add(nameOf(first));
    expect((await problems()).join()).toContain(inLint(isNot(notice, file, ', its last answer,')));
  });

  it('with the last record of link that has it, and one line for each tie', async () => {
    await link([price, notice]);
    await takeOut(notice);
    await takeOut(price);
    const files: string[] = [];
    await leftOut(async () => { files.push(await link([notice])); });
    await leftOut(async () => { files.push(await link([price])); });
    const [ofNotice = '', ofPrice = ''] = files;
    await isNamed(isNot(price, ofPrice), isNot(notice, ofNotice));
  });

  it('and it is not any more once it is put back as it is in that file', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    code.set(bulkTest, '9001');
    const file = await confirm();
    const accepted = (await claimNow()).tests;
    await letGo({ targets: [notice] });
    // The last answer does not have it: nobody could tell that when it was given.
    const last = (await store.list('change')).at(-1) ?? '';
    const read = parseDocument('changeRecord', (await store.read('change', last)) ?? '');
    if (!read.ok) throw new Error(read.problems.join());
    if (!('status' in read.value)) throw new Error('expected an answer record');
    const delta = read.value.delta.map((one) => { const its = { ...one }; if (its.op === 'unlink') delete its.tests; return its; });
    await store.write('change', last, serializeDocument('changeRecord', { ...read.value, delta }));
    await takeOut(bulkTest);
    await isNamed(isNot(bulkTest, file));
    await editClaim((claim) => ({ ...claim, tests: accepted ?? [] }));
    expect(await problems()).toEqual([]);
  });

  it('and the yes of reaffirm is what is said when only a record has the doubt, which that yes ends', async () => {
    await link([price, notice]);
    const file = await linkTest(taxTest);
    let answer = '';
    await leftOut(async () => { code.set(price, 'x'); answer = await letGo({ targets: [price] }); code.set(price, 'sum'); });
    await takeOut(taxTest);
    await isNamed(isNot(taxTest, file), canUnlink(price, answer), canUnlink(notice, answer));
    await confirmAsStillTrue();
    await nothingIsNamed('confirmed');
  });

  it('so it cannot be confirmed, and what is let go of it leaves it in doubt', async () => {
    const file = await link([price, notice]);
    await takeOut(notice);
    const refusal: unknown = await askToConfirm(context, rule).catch((error: unknown) => error);
    if (!(refusal instanceof CommandError)) throw new Error('confirm was not refused', { cause: refusal });
    expect(refusal.message).toBe(`${rule} is in doubt, so it cannot be confirmed. Nothing was saved`);
    expect(refusal.problems.map(unmarked)).toEqual([`In doubt: it ${isNot(notice, file)}`, expect.stringContaining('ctxdoc reaffirm')]);
    expect(asShown(await askToUnlink(context, asked({ targets: [price] })))).toMatchObject({ status: 'in-doubt', why: [`In doubt: it ${isNot(notice, file)}`], leaves: { inDoubt: true } });
  });
});

describe('a tie that is not in the claim, while reaffirm is refused', () => {
  const file = (): Promise<string> => link([price, notice]);
  const whatToDo = async (): Promise<string> => (await shown()).why?.whatToDo ?? '';

  it.each([
    ['is not there', () => { code.delete(notice); }],
    ['cannot be compared', () => { code.set(notice, 'unreadable'); }],
  ])('says nothing of a yes when its code %s, and says where the way on is', async (_, breakIt) => {
    const its = await file();
    await takeOut(notice);
    breakIt();
    await expect(askToReaffirm(context, { claim: rule, reason: 'Still true.' })).rejects.toBeInstanceOf(CommandError);
    await isNamed(`is not tied to ${notice}, and ${its} has that tie: ${notYet}`);
    expect(await whatToDo()).toContain(`ctxdoc unlink ${rule} ${notice}`);
  });

  it('and nothing of a yes when the code of another of its ties is not there', async () => {
    const its = await file();
    await takeOut(notice);
    code.delete(price);
    const reason = `is not tied to ${notice}, and ${its} has that tie: ${notYet}`;
    expect((await shown()).why?.records).toEqual([reason]);
    expect((await checkClaims({ store, anchoring })).problems.map(({ problem }) => problem)).toEqual([`claim ${rule} ${reason}`]);
  });

  it('and what it says to do ends the claim as it says, with nothing refused', async () => {
    await file();
    await takeOut(notice);
    code.delete(notice);
    const moved = 'src/notice.ts#sendTheNotice';
    code.set(moved, 'twice');
    expect(unmarked(await whatToDo())).toMatch(new RegExp(`^tie the claim to where [\\s\\S]*ctxdoc link ${rule} and that code, and then let go of where it was:\\s+ctxdoc unlink ${rule} ${notice} `));
    await link([moved]);
    await letGo({ targets: [notice] });
    await confirmAsStillTrue();
    await nothingIsNamed('confirmed');
  });

  it('sends lint to check, and says to put it back by hand where no answer takes the claim', async () => {
    const its = await file();
    await takeOut(notice);
    await editClaim((claim) => ({ ...claim, status: 'proposed' }));
    expect(await problems()).toContain(`capabilities/${pricing}.yaml: claim ${rule} is not tied to ${notice}, and ${its} has that tie: put it back as it is there, or let it go with ctxdoc unlink`);
  });

  it('sends to check where the code is not looked at', async () => {
    const its = await file();
    await takeOut(notice);
    const [claim] = (await showCapability({ store }, pricing)).claims;
    expect(claim?.why?.records.map(unmarked)).toEqual([`is not tied to ${notice}, and ${its} has that tie: ${sends}`]);
  });
});

describe('a tie that is not in the claim is not named', () => {
  it('when it was let go', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    await letGo({ targets: [notice], tests: [bulkTest] });
    await nothingIsNamed();
    await confirm();
    await nothingIsNamed('confirmed');
  });

  it('when it was let go in the side that was kept', async () => {
    await link([price]);
    await leftOut(() => link([whole]));
    await link([whole, notice]);
    await letGo({ targets: [whole, notice] });
    await nothingIsNamed();
  });

  it('when it was let go in the side that was left out, and the claim still has it', async () => {
    await link([price, notice]);
    await leftOut(() => letGo({ targets: [notice] }));
    await nothingIsNamed();
  });

  it('when letting go of it was saved by half and then done again', async () => {
    await link([price, notice]);
    await leftOut(() => letGo({ targets: [notice] }));
    await letGo({ targets: [notice] });
    await nothingIsNamed();
  });

  it('when it was let go, tied again and then taken out: nobody can tell that from putting it back and undoing that', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    await link([notice]);
    await takeOut(notice);
    await nothingIsNamed();
  });

  it('when the claim is retired', async () => {
    await link([price, notice]);
    await editClaim((claim) => ({ ...claim, status: 'retired' }));
    const before = await problems();
    await takeOut(notice);
    expect(await problems()).toEqual(before);
  });

  it('when the record of its link was discarded', async () => {
    await link([price]);
    const file = await link([notice]);
    await takeOut(notice);
    const id = nameOf(file).replace('.yaml', '');
    await store.write('change', id, ((await store.read('change', id)) ?? '').replace('status: applied', 'status: discarded'));
    await nothingIsNamed();
  });

  it('when the record that let it go is not there, and that record is what is named', async () => {
    await link([price, notice]);
    const file = await letGo({ targets: [notice] });
    deleted.add(nameOf(file));
    const said = await problems();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('has its last answer in');
    expect(said[0]).not.toContain(notice);
  });

  it('when one before the last answer is not there, and may have let it go', async () => {
    await link([price, notice, whole]);
    const file = await letGo({ targets: [notice] });
    await letGo({ targets: [whole] });
    deleted.add(nameOf(file));
    expect((await problems()).join()).not.toContain('is not tied to');
  });

  it('when any record cannot be read, unless an answer has it', async () => {
    await link([price, notice]);
    await takeOut(notice);
    const other = await link([whole]);
    spoiled.add(nameOf(other));
    expect((await problems()).join()).not.toContain(`is not tied to ${notice}`);
    spoiled.clear();
    await link([notice]);
    await confirm();
    await takeOut(notice);
    spoiled.add(nameOf(other));
    expect((await problems()).join()).toContain(`is not tied to ${notice}`);
  });
});

describe('unlink, on a tie that is not there', () => {
  const operationIn = async (file: string): Promise<unknown> => {
    const read = parseDocument('changeRecord', (await store.read('change', nameOf(file).replace('.yaml', ''))) ?? '');
    return read.ok ? read.value.delta[0] : read.problems;
  };

  it('asks about it as about any other, and says which file has it', async () => {
    const file = await link([price, notice]);
    const other = await linkTest(bulkTest);
    code.set(notice, 'once');
    await takeOut(notice);
    await takeOut(bulkTest);
    expect(asShown(await askToUnlink(context, asked({ targets: [price, notice], tests: [bulkTest] })))).toMatchObject({
      status: 'in-doubt',
      why: [`In doubt: it ${isNot(notice, file)}`, `In doubt: it ${isNot(bulkTest, other)}`],
      goes: {
        code: [{ target: price, is: 'same' }, { target: notice, mode: 'body', is: 'changed', now: 'v1:once', onlyIn: [file] }],
        tests: [{ target: bulkTest, strength: 'asserts-real', is: 'same', onlyIn: [other] }],
      },
      stays: { code: [], tests: [] },
      leaves: { inDoubt: true, noCode: true },
    });
    expect((await askToUnlink(context, asked({ targets: [price] }))).goes.code[0]).not.toHaveProperty('onlyIn');
  });

  it('leaves the claim in doubt, no longer names it, and keeps it in its record as the other has it', async () => {
    await link([price, notice]);
    code.set(notice, 'once');
    await takeOut(notice);
    const last = await letGo({ targets: [notice] });
    expect(await operationIn(last)).toMatchObject({ op: 'unlink', status: 'in-doubt', anchors: [{ target: price }], from: { anchors: [{ target: notice, mode: 'body', fingerprint: 'v1:twice' }] } });
    expect((await claimNow()).status).toBe('in-doubt');
    await nothingIsNamed('in-doubt');
  });

  it('does not say that a yes leaves a claim with no code when it already has none', async () => {
    await link([notice]);
    await takeOut(notice);
    expect(asShown((await askToUnlink(context, asked({ targets: [notice] }))).leaves)).toEqual({
      ...{ inDoubt: true, noCode: false },
      whatToDo: `tie it first to its code, with ctxdoc link ${rule} and that code. Then, if it is still true: ctxdoc reaffirm ${rule} --reason '<why>'. If the claim is about no code, let go of that code after that, with ctxdoc unlink ${rule}, that code and --reason '<why>'`,
    });
  });

  it('does the same in a claim that was confirmed and in one that was in doubt, with a test as it was accepted', async () => {
    await link([price, notice]);
    await linkTest(bulkTest);
    await confirm();
    const accepted = (await claimNow()).tests;
    await takeOut(bulkTest);
    expect(await operationIn(await letGo({ tests: [bulkTest] }))).toMatchObject({ status: 'in-doubt', from: { tests: accepted } });
    await nothingIsNamed('in-doubt');
    await takeOut(notice);
    const last = await letGo({ targets: [notice] });
    expect(await operationIn(last)).toMatchObject({ status: 'in-doubt', from: { anchors: [{ target: notice }] } });
    await nothingIsNamed('in-doubt');
    // Put back by hand, a record has it: nobody can tell, and the claim is still in doubt.
    await editClaim((claim) => ({ ...claim, anchors: [...claim.anchors, { target: notice, mode: 'body', fingerprint: 'v1:twice' }] }));
    await nothingIsNamed('in-doubt');
  });

  it('names both files when two records of link have other values, and keeps the one of the first', async () => {
    await link([price]);
    let [before, file] = ['', ''];
    await leftOut(async () => { before = await link([notice]); });
    deleted.add(nameOf(before));
    code.set(notice, 'once');
    await leftOut(async () => { file = await link([notice]); });
    deleted.clear();
    expect((await askToUnlink(context, asked({ targets: [notice] }))).goes.code).toMatchObject([{ onlyIn: [file, before] }]);
    expect(await operationIn(await letGo({ targets: [notice] }))).toMatchObject({ from: { anchors: [{ fingerprint: 'v1:once' }] } });
  });

  it('is refused for one that no record has, and for one that is given as the other kind', async () => {
    const file = await link([price, notice]);
    const other = await linkTest(bulkTest);
    await takeOut(notice);
    await takeOut(bulkTest);
    const problemsOf = (change: Partial<UnlinkInput>): Promise<unknown> => askToUnlink(context, asked(change)).then(() => [], (error: unknown) => (error instanceof CommandError ? error.problems : error));
    expect(((await problemsOf({ targets: [whole] })) as string[]).map(unmarked)).toEqual([`${whole}: the claim is not tied to it`, `To see what it is tied to: ctxdoc show ${pricing}`]);
    expect(await problemsOf({ targets: [bulkTest] })).toEqual([`${bulkTest}: ${other} has that tie of the claim as a test: give it with --test`]);
    expect(await problemsOf({ tests: [notice] })).toEqual([`${notice}: ${file} has that tie of the claim as code, and not as a test`]);
  });

  it('ends what is said when the record that let go of a tie is lost for ever', async () => {
    const file = await link([price, notice]);
    await confirm();
    deleted.add(nameOf(await letGo({ targets: [notice] })));
    expect((await problems()).join()).toContain('Without it the claim stays in doubt until a person on the list of who can answer says that it is still true');
    await editClaim(({ provenance: { recordedBy, recordedAt, changeId, atCommit }, ...before }) => {
      const claim: Claim = { ...before, status: 'inferred', provenance: { recordedBy, recordedAt, changeId, atCommit } };
      delete claim.answeredIn;
      return claim;
    });
    await isNamed(isNot(notice, file));
    await letGo({ targets: [notice] });
    await nothingIsNamed('in-doubt');
  });
});

/** The other way out that a refusal of link gives, to the end. */
const orLetGo = (named: string): string =>
  `, or let go of it: ctxdoc unlink ${rule} ${named} --reason '<why>'. Then run this link again, and then, if the claim is in doubt and it is still true, a person on the list of who can answer says so: ctxdoc reaffirm ${rule} --reason '<why>'`;

describe('link, on a tie that is not there', () => {
  const start = `${rule} was not linked`;
  async function refused(linking: () => Promise<unknown>): Promise<readonly string[]> {
    const before = [await store.list('change'), await store.read('capability', pricing)];
    const error: unknown = await linking().then(() => undefined, (reason: unknown) => reason);
    if (!(error instanceof CommandError)) throw new Error(`it was not refused: ${String(error)}`);
    expect([await store.list('change'), await store.read('capability', pricing)]).toEqual(before);
    expect(error.message).toBe(start);
    return error.problems.map(unmarked);
  }
  const hides = (target: string, file: string): string =>
    `${target}: ${file} has that tie of the claim with another value than the one of now, so a new link could hide a change: put it back in the claim as it is there${orLetGo(target === bulkTest ? `--test '${bulkTest}'` : target)}`;

  it('is refused when its code has changed, with nothing saved, also with others that are good', async () => {
    const file = await link([price, notice]);
    code.set(notice, 'once');
    await takeOut(notice);
    expect(await refused(() => link([whole, notice]))).toEqual([hides(notice, file)]);
    await isNamed(isNot(notice, file));
  });

  it('is refused when the test has changed', async () => {
    const file = await linkTest(bulkTest);
    code.set(bulkTest, '1');
    await takeOut(bulkTest);
    expect(await refused(() => linkTest(bulkTest))).toEqual([hides(bulkTest, file)]);
  });

  it('puts it back when its code is as the record has it', async () => {
    await link([price, notice]);
    const before = await claimNow();
    await takeOut(notice);
    await link([notice]);
    expect(await claimNow()).toEqual(before);
    await nothingIsNamed();
  });

  it('puts back a test as it was accepted', async () => {
    await link([price]);
    await linkTest(bulkTest);
    await confirm();
    const before = await claimNow();
    await takeOut(bulkTest);
    const file = await linkTest(bulkTest);
    expect(await claimNow()).toEqual(before);
    await nothingIsNamed('confirmed');
    // Only an answer accepts a test.
    expect(await store.read('change', nameOf(file).replace('.yaml', ''))).not.toContain('acceptedIn');
  });

  it('takes the value of any record of link, and only the one of the answer when an answer has it', async () => {
    await link([price]);
    await leftOut(() => link([notice]));
    deleted.add(nameOf(`changes/${(await store.list('change')).at(-1) ?? ''}.yaml`));
    code.set(notice, 'once');
    await leftOut(() => link([notice]));
    deleted.clear();
    for (const value of ['twice', 'once']) {
      code.set(notice, value);
      await leftOut(async () => { await link([notice]); await nothingIsNamed(); });
    }
    code.set(notice, 'once');
    await link([notice]);
    const file = await confirm();
    await takeOut(notice);
    code.set(notice, 'twice');
    expect(await refused(() => link([notice]))).toEqual([hides(notice, file)]);
  });

  it('is refused when it counts another part of the code, and says how to give it', async () => {
    const file = await link([price], { signature: true });
    const other = await link([notice]);
    await takeOut(price);
    await takeOut(notice);
    expect(await refused(() => link([price]))).toEqual([`${price}: ${file} has that tie of the claim, and what counts there is its signature: give it with --signature${orLetGo(price)}`]);
    expect(await refused(() => link([notice], { signature: true }))).toEqual([`${notice}: ${other} has that tie of the claim, and what counts there is the whole piece: give it without --signature${orLetGo(notice)}`]);
    await link([price], { signature: true });
    await link([notice]);
    await nothingIsNamed();
  });

  it('is refused when an answer has the test with another strength, and says which', async () => {
    await linkTest(bulkTest);
    const file = await confirm();
    await takeOut(bulkTest);
    expect(await refused(() => linkTest(bulkTest, 'runs-only'))).toEqual([`${bulkTest}: ${file} has that tie of the claim with strength asserts-real: give that one${orLetGo(`--test '${bulkTest}'`)}`]);
  });

  it('is refused when only a record of link has the test, with another strength, and says which', async () => {
    const file = await linkTest(bulkTest);
    await takeOut(bulkTest);
    expect(await refused(() => linkTest(bulkTest, 'runs-only'))).toEqual([`${bulkTest}: ${file} has that tie of the claim with strength asserts-real: give that one${orLetGo(`--test '${bulkTest}'`)}`]);
    await linkTest(bulkTest);
    await nothingIsNamed();
  });

  it('takes the strength of any record of link that has its value, and names the one that has it', async () => {
    let first = '';
    await leftOut(async () => { first = await linkTest(bulkTest); });
    deleted.add(nameOf(first));
    code.set(bulkTest, '1');
    await leftOut(() => linkTest(bulkTest, 'runs-only'));
    deleted.clear();
    expect(await refused(() => linkTest(bulkTest))).toEqual([expect.stringMatching(/with strength runs-only: give that one, or let go of it: /)]);
    code.set(bulkTest, '9000');
    expect(await refused(() => linkTest(bulkTest, 'runs-only'))).toEqual([`${bulkTest}: ${first} has that tie of the claim with strength asserts-real: give that one${orLetGo(`--test '${bulkTest}'`)}`]);
    await linkTest(bulkTest);
    await nothingIsNamed();
  });

  it('says to put it back by hand when the record has the test with no strength', async () => {
    const file = await linkTest(bulkTest);
    const id = nameOf(file).replace('.yaml', '');
    await store.write('change', id, ((await store.read('change', id)) ?? '').replace(/\n *strength: asserts-real/, ''));
    await takeOut(bulkTest);
    expect(await refused(() => linkTest(bulkTest))).toEqual([`${bulkTest}: ${file} has that tie of the claim with no strength: put it back in the claim as it is there${orLetGo(`--test '${bulkTest}'`)}`]);
  });

  describe('while the record of an answer is not there', () => {
    const untold = (target: string, file: string): string =>
      `${target}: ${file} has that tie of the claim with another value than the one of now, and until then nobody can tell whether it was let go, so a new link could hide a change${orLetGo(target === bulkTest ? `--test '${bulkTest}'` : target)}`;
    /** The last answer, made after a link of the notice; or one before it. */
    async function lost(which: 'last' | 'before'): Promise<{ file: string; change: string }> {
      const file = await link([price, notice, whole]);
      const answer = which === 'last' ? await confirm() : await letGo({ targets: [whole] });
      if (which === 'before') {
        await takeOut(notice);
        await letGo({ targets: [price] });
      }
      await takeOut(notice);
      deleted.add(nameOf(answer));
      return { file, change: nameOf(answer).slice('2026-12-26-'.length, -'.yaml'.length) };
    }

    it.each([['the last one', 'last', 'has its last answer in'], ['one behind it', 'before', 'has an answer in']] as const)('takes no new value, and says first which record: %s', async (_, which, how) => {
      const { file, change } = await lost(which);
      code.set(notice, 'once');
      const [first, ...others] = await refused(() => link([notice]));
      expect(first).toContain(`${rule} ${how} ${change}`);
      expect(first).toContain('which has no change record: put it back, for example from git');
      expect(others).toEqual([untold(notice, file)]);
      // Another one, which no record has, is as always.
      code.set('src/new.ts', '1');
      await link(['src/new.ts']);
    });

    it('takes the value that a record has', async () => {
      await lost('last');
      await link([notice]);
      expect((await claimNow()).anchors.at(-1)).toEqual({ target: notice, mode: 'body', fingerprint: 'v1:twice' });
    });

    it('says the same behind the one that confirmed the claim, but not of a tie that an answer that is there let go of', async () => {
      await link([price]);
      await linkTest(bulkTest);
      const first = await letGo({ targets: [price] });
      await letGo({ tests: [bulkTest] });
      await link([notice]);
      await confirm();
      deleted.add(nameOf(first));
      code.set(bulkTest, '1');
      await link([], { tests: [{ target: bulkTest, strength: 'runs-only' }] });
      expect((await claimNow()).tests).toMatchObject([{ target: bulkTest, fingerprint: 'v1:1' }]);
      code.set(price, 'x');
      const said = await refused(() => link([price]));
      expect(said[0]).toMatch(/has an answer in chg-\w+, before its last one, which has no change record/);
      expect(said[1]).toMatch(new RegExp(`^${price}: changes/.* and until then nobody can tell`));
    });

    it('takes no new value either when only an answer behind it, which let go of the tie, still has it', async () => {
      await link([price]);
      const linked = await link([notice], { tests: [{ target: bulkTest, strength: 'asserts-real' }] });
      const file = await letGo({ targets: [notice], tests: [bulkTest] });
      const last = await confirm();
      deleted.add(nameOf(linked));
      deleted.add(nameOf(last));
      code.set(notice, 'once');
      code.set(bulkTest, '1');
      const [first, ...others] = await refused(() => link([notice], { tests: [{ target: bulkTest, strength: 'asserts-real' }] }));
      expect(first).toContain(`${rule} has its last answer in`);
      expect(others).toEqual([untold(notice, file), untold(bulkTest, file)]);
    });
  });

  it('is as always on code that was let go, whatever it has now', async () => {
    await link([price, notice]);
    await letGo({ targets: [notice] });
    code.set(notice, 'once');
    await link([notice]);
    await nothingIsNamed();
  });
});

describe('a link between the reading of the claims and the one of the records', () => {
  /** The same store, where each of those commands ends just before the records are read, one each time. */
  function withInBetween(...commands: (() => Promise<unknown>)[]): Store {
    return {
      ...store,
      files: async (kind) => {
        if (kind === 'change') await commands.shift()?.();
        return store.files(kind);
      },
    };
  }
  const files = { find: (path: string) => Promise.resolve({ ok: true as const, file: path }) };
  const readers: [string, (where: Store) => Promise<string | undefined>][] = [
    ['show', async (where) => (await shown(where)).status],
    ['the list of show', async (where) => ((await listCapabilities({ store: where, anchoring }))[0]?.claims['in-doubt'] === 0 ? 'inferred' : 'in-doubt')],
    ['show of a file', async (where) => (await claimsOfFile({ store: where, anchoring, files }, 'src/pricing.ts'))[0]?.claims[0]?.status],
    ['render', async (where) => { await renderStoreViews({ store: { ...where, exclusively: (change) => change() }, anchoring }); return /_\(([\w-]+), clm/.exec((await store.read('view', `${pricing}.product`)) ?? '')?.[1]; }],
    ['check', async (where) => (await checkClaims({ store: where, anchoring })).toReview[0]?.status ?? 'inferred'],
    ['confirm', async (where) => (await askToConfirm({ ...context, store: where }, rule)).claim.status],
    ['unlink', async (where) => (await askToUnlink({ ...context, store: where }, asked({ targets: [price] }))).status],
  ];

  it.each(readers)('gives no doubt in %s, also when there is another one at the second reading', async (_, statusIn) => {
    await link([price]);
    expect(await statusIn(withInBetween(() => link([notice])))).toBe('inferred');
    expect(await statusIn(withInBetween(() => linkTest(bulkTest), () => link([whole])))).toBe('inferred');
  });

  it.each(readers.filter(([name]) => name !== 'confirm'))('hides none that is not there in both, in %s', async (_, statusIn) => {
    const file = await link([price, notice]);
    await takeOut(notice);
    expect(await statusIn(withInBetween(() => link([whole])))).toBe('in-doubt');
    await isNamed(isNot(notice, file));
  });

  it('gives no doubt in check when something else is wrong in both', async () => {
    await link([price]);
    // Its list comes after one that nobody has.
    const people = peopleRecord({ id: 'a2', list: [ada, pedro], add: [], after: ['a0', 'a1'] });
    await store.write('change', people.name, people.text);
    const { toReview, problems: said } = await checkClaims({ store: withInBetween(() => link([notice]), () => link([whole])), anchoring });
    expect(toReview).toEqual([]);
    expect(said.map(({ file }) => file)).toEqual([`changes/${people.name}.yaml`]);
  });
});
