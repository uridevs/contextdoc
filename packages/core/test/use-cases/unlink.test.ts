import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  askToConfirm,
  askToUnlink,
  checkClaims,
  confirmClaim,
  createMemoryStore,
  encodeId,
  initStore,
  isAccepted,
  linesOfWhy,
  linkClaim,
  lintStore,
  parseDocument,
  readCapability,
  renderCapabilityViews,
  serializeDocument,
  showCapability,
  unlinkClaim,
  type Anchoring,
  type Claim,
  type CodeText,
  type ConfirmContext,
  type ShownClaim,
  type Store,
  type TestResolution,
  type UnlinkInput,
  type UnlinkQuestion,
  type Unresolved,
} from '../../src/index.js';
import { asLintNames, asShown, unmarked } from '../as-shown.js';
import { peopleRecord } from '../../src/testing/index.js';

// ADR-0024, "What is kept of an answer" and "Every answer has its record"; ADR-0025, "Changing a tie does not clear a doubt".

const agent = { type: 'agent', name: 'Claude Code', model: 'a-model' } as const;
const [ada, pedro, marta] = ['Ada Example', 'Pedro Example', 'Marta Example'];
const [price, notice, whole] = ['src/pricing.ts#priceOrder', 'src/notice.ts#sendNotice', 'src/limits.ts'];
const [bulkTest, taxTest] = ['test/pricing.test.ts#takes 10 % off', 'test/pricing.test.ts#adds the tax'];
/** A rule tied to the three and to both tests, and a purpose tied to nothing. */
const [rule, purpose] = ['clm-00000002', 'clm-00000004'];
const [added, linked] = ['2026-12-17-chg-00000001', '2026-12-17-chg-00000005'];
const pricing = 'order-pricing';
const why = 'The notice has nothing to do with the price.';

let store: Store;
let context: ConfirmContext;
let now: string;
let name: string | undefined;
/** What each target has now, or why nothing can be said of it. */
let code: Map<string, { value: string } | Unresolved>;
/** The files of changes/ that nobody finds. */
let deleted: Set<string>;

const notThere: Unresolved = { ok: false, reason: 'not-there', problem: 'write it well' };
const unreadable: Unresolved = { ok: false, reason: 'cannot-be-read', problem: 'line 2: something is missing' };
const newer: Unresolved = { ok: false, reason: 'cannot-be-compared', problem: 'Update ContextDoc' };
function valueOf(target: string): Promise<Extract<TestResolution, { ok: true }> | Unresolved> {
  const found = code.get(target) ?? notThere;
  return Promise.resolve('ok' in found ? found : { ok: true, fingerprint: `v1:${found.value}`, pieces: [] });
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
  now = '2026-12-17T10:00:00Z';
  name = ada;
  deleted = new Set();
  code = new Map([[price, { value: 'sum' }], [notice, { value: 'twice' }], [whole, { value: '5' }], [bulkTest, { value: '9000' }], [taxTest, { value: '9360' }]]);
  const memory = createMemoryStore();
  store = { ...memory, files: async (kind) => (await memory.files(kind)).filter((file) => kind !== 'change' || !deleted.has(file.name)) };
  context = {
    store,
    anchoring,
    clock: { now: () => new Date(now) },
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, (next += 1)]) },
    nameInGit: () => Promise.resolve(name),
  };
  await initStore(store, { project: 'sample-app' });
  for (const people of [
    peopleRecord({ id: 'a1', list: [pedro] }),
    peopleRecord({ id: 'a2', list: [ada, pedro], add: [ada], after: ['a1'], by: pedro }),
  ]) await store.write('change', people.name, people.text);
  await addCapability(store, { id: pricing, title: 'Order price', summary: 'The price.', owners: [], paths: [] });
  await add('rule', 'Five or more copies get 10% off.');
  await add('purpose', 'The customer knows what an order costs.');
  await linkClaim(context, {
    claim: rule,
    targets: [price, notice, whole],
    tests: [{ target: bulkTest, strength: 'asserts-real' }, { target: taxTest, strength: 'runs-only' }],
    actor: agent,
  });
  now = '2026-12-26T09:30:00Z';
});

async function add(kind: Claim['kind'], text: string): Promise<string> {
  const { claim } = await addClaim(context, {
    ...{ capability: pricing, kind, audience: 'both', text, alternatives: [], actor: agent },
    ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
  });
  return claim.id;
}

const read = async (kind: 'capability' | 'change', id: string): Promise<string> => (await store.read(kind, id)) ?? '';

async function edit(kind: 'capability' | 'change', id: string, from: string, to: string): Promise<void> {
  const before = await read(kind, id);
  expect(before).toContain(from);
  await store.write(kind, id, before.replace(from, () => to));
}

/** Every document of the store, byte by byte. */
async function stored(): Promise<string> {
  const all: unknown[] = [];
  for (const kind of ['settings', 'capability', 'change', 'view'] as const) {
    for (const id of await store.list(kind)) all.push([kind, id, await store.read(kind, id)]);
  }
  return JSON.stringify(all);
}

const asked = (change: Partial<UnlinkInput>): UnlinkInput => ({ claim: rule, targets: [], tests: [], reason: why, ...change });
const ask = (change: Partial<UnlinkInput>): Promise<UnlinkQuestion> => askToUnlink(context, asked(change));
/** As Pedro, and Ada is again the one in git afterwards. Gives the name of the record. */
async function letGo(change: Partial<UnlinkInput>): Promise<string> {
  name = pedro;
  now = '2026-12-27T08:00:00Z';
  const { changeFile } = await unlinkClaim(context, await ask(change));
  name = ada;
  return changeFile.slice('changes/'.length, -'.yaml'.length);
}
/** As Ada. Gives the name of the record. */
async function confirm(id = rule): Promise<string> {
  const { changeFile } = await confirmClaim(context, await askToConfirm(context, id));
  return changeFile.slice('changes/'.length, -'.yaml'.length);
}
const idOf = (record: string): string => record.slice('2026-12-26-'.length);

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
const whyNow = async (): Promise<string> => linesOfWhy(await shown()).join('\n');

async function operationOf(record: string): Promise<unknown> {
  const parsed = parseDocument('changeRecord', await read('change', record));
  if (!parsed.ok) throw new Error(parsed.problems.join());
  return parsed.value.delta[0];
}

/** Why it was refused, all in one text, once it is sure that the store is the same byte by byte. */
async function refused(asking: () => Promise<unknown>): Promise<string> {
  const before = await stored();
  const error: unknown = await asking().then(() => undefined, (reason: unknown) => reason);
  if (!(error instanceof CommandError)) throw new Error(`it was not refused: ${String(error)}`);
  expect(await stored()).toBe(before);
  return [error.message, ...error.problems].map(unmarked).join('\n');
}

const stays = /a tie was let go in changes\/\S+\.yaml while the claim was in doubt, or while some of its code could not be read or compared: it stays in doubt until a person on the list of who can answer says that it is still true, also if everything goes back to what it was/;

describe('the question', () => {
  it('has the claim, how it is shown and why, each tie that goes and that stays with how it is now and its value, and what a yes leaves', async () => {
    code.set(price, { value: 'another sum' });
    code.delete(bulkTest);
    const before = await stored();
    expect(asShown(await ask({ targets: [notice], tests: [bulkTest] }))).toEqual({
      capability: pricing,
      claim: await claimNow(),
      status: 'in-doubt',
      why: [`In doubt: ${price}: has changed since it was linked (the whole piece counts)`, `To review: ${bulkTest}: the test is no longer there`],
      goes: {
        code: [{ target: notice, mode: 'body', is: 'same', now: 'v1:twice' }],
        tests: [{ target: bulkTest, strength: 'asserts-real', is: 'not-there' }],
      },
      stays: {
        code: [{ target: price, mode: 'body', is: 'changed', now: 'v1:another sum' }, { target: whole, mode: 'file', is: 'same', now: 'v1:5' }],
        tests: [{ target: taxTest, strength: 'runs-only', is: 'same', now: 'v1:9360' }],
      },
      reason: why,
      leaves: { inDoubt: true, noCode: false, whatToDo: `if it is still true, a person on the list of who can answer can say so: ctxdoc reaffirm ${rule} --reason '<why>'. If the text needs to change: ctxdoc correct ${rule} --text '<new text>' --reason '<why>'. Only if the application no longer does this, a person on the list can retire it. Retiring cannot be undone: ctxdoc retire ${rule} --reason '<why>'` },
      name: ada,
      list: [ada, pedro],
    } satisfies UnlinkQuestion);
    expect(await stored()).toBe(before);
  });

  it('says that code which is there and nothing can be tied to is not there, and that what cannot be compared cannot be read', async () => {
    code.set(price, { ok: false, reason: 'cannot-be-tied', problem: 'a variable' });
    code.set(notice, newer);
    const { goes, stays } = await ask({ targets: [notice] });
    expect([...goes.code, ...stays.code].map(({ target, is }) => [target, is])).toEqual([[notice, 'cannot-be-read'], [price, 'not-there'], [whole, 'same']]);
  });

  it('can go through JSON and come back, as a page would send it', async () => {
    await unlinkClaim(context, JSON.parse(JSON.stringify(await ask({ targets: [notice] }))) as UnlinkQuestion);
    expect((await claimNow()).anchors.map(({ target }) => target)).toEqual([price, whole]);
  });
});

// Check 4.
describe('a yes', () => {
  it('takes the tie out and changes nothing of who confirmed it, and its record has the reason, the answer before and the tie whole', async () => {
    const confirmed = await confirm();
    const before = await claimNow();
    const record = await letGo({ targets: [notice] });
    const anchors = before.anchors.filter(({ target }) => target !== notice);
    const left = { ...before, answeredIn: idOf(record), anchors };
    expect(await claimNow()).toEqual(left);
    expect(parseDocument('changeRecord', await read('change', record))).toEqual({
      ok: true,
      value: {
        ...{ contextdoc: 1, id: idOf(record), origin: 'manual', actor: { type: 'human', name: pedro }, intent: `Let go of what ${rule} of ${pricing} is tied to.` },
        ...{ decisions: [], rules: [], refs: { commits: [] }, files: [], status: 'applied' },
        delta: [
          {
            ...{ op: 'unlink', claim: rule, recordedAt: now, after: idOf(confirmed), status: 'confirmed', text: before.text, anchors, tests: before.tests },
            ...{ why, from: { anchors: [{ target: notice, mode: 'body', fingerprint: 'v1:twice' }] } },
          },
        ],
      },
    });
    expect(await shown()).toEqual(left);
    expect(await lintStore(store)).toEqual([]);

    code.set(notice, { value: 'once' });
    expect(await whyNow()).toBe('Confirmed by Ada Example on 2026-12-26');
    expect((await shown()).status).toBe('confirmed');
    expect(await checkClaims({ store, anchoring })).toMatchObject({ problems: [], toReview: [] });
  });

  it('writes no list of tests when none is left', async () => {
    const record = await letGo({ tests: [bulkTest, taxTest] });
    expect(await claimNow()).not.toHaveProperty('tests');
    expect(await operationOf(record)).not.toHaveProperty('tests');
    expect(await operationOf(record)).toMatchObject({ from: { tests: [{ target: bulkTest }, { target: taxTest }] } });
    expect((await shown()).status).toBe('inferred');
    expect(await lintStore(store)).toEqual([]);
  });

  // Check 8.
  it('leaves the other tests as they were: one that changed, one that was never accepted and one that is good', async () => {
    code.set(taxTest, notThere);
    await confirm();
    const third = 'test/pricing.test.ts#has no discount';
    code.set(third, { value: '1' });
    code.set(taxTest, { value: '9360' });
    await linkClaim(context, { claim: rule, targets: [], tests: [{ target: third, strength: 'none' }], actor: agent });
    code.set(bulkTest, { value: '8000' });
    const { tests = [] } = await claimNow();
    expect(tests.map(({ acceptedIn }) => acceptedIn !== undefined)).toEqual([true, false, false]);
    await letGo({ targets: [notice] });
    expect((await claimNow()).tests).toEqual(tests);
    await letGo({ tests: [third] });
    expect((await claimNow()).tests).toEqual(tests.slice(0, 2));
    const claim = await shown();
    expect(claim.status).toBe('confirmed');
    expect(claim.tests?.map((test) => isAccepted(test))).toEqual([true, false]);
    expect(await lintStore(store)).toEqual([]);
  });

  // Check 5.
  it('leaves a claim with no code not tied, but for a purpose, and says so before', async () => {
    await linkClaim(context, { claim: purpose, targets: [price], actor: agent });
    expect((await ask({ claim: purpose, targets: [price] })).leaves).toEqual({ inDoubt: false, noCode: true });
    await letGo({ claim: purpose, targets: [price] });
    expect(await shown(purpose)).toMatchObject({ status: 'inferred', anchors: [] });
    expect(await shown(purpose)).not.toHaveProperty('notTied');
    await letGo({ targets: [price, notice, whole] });
    expect(await shown()).toMatchObject({ status: 'inferred', anchors: [], notTied: true });
    expect(await lintStore(store)).toEqual([]);
  });

  it('lets go of the two when the claim is tied twice to one target, with their values, and shows and counts both', async () => {
    const tie = `      - target: ${notice}\n        mode: body\n        fingerprint: v1:twice\n`;
    await edit('capability', pricing, tie, tie + tie.replace('body', 'signature'));
    const question = await ask({ targets: [notice] });
    expect(question.goes.code).toEqual([{ target: notice, mode: 'body', is: 'same', now: 'v1:twice' }, { target: notice, mode: 'signature', is: 'same', now: 'v1:twice' }]);
    const record = await letGo({ targets: [notice] });
    expect((await claimNow()).anchors.map(({ target }) => target)).toEqual([price, whole]);
    expect(await operationOf(record)).toMatchObject({ from: { anchors: [{ mode: 'body' }, { mode: 'signature' }] } });
    // It was not what its records say.
    expect((await shown()).status).toBe('in-doubt');
    expect(await lintStore(store)).toEqual([]);
  });

  it('lets go of an old test with no title, which link would refuse today', async () => {
    for (const [kind, id] of [['capability', pricing], ['change', linked]] as const) await edit(kind, id, taxTest, 'test/pricing.test.ts');
    const question = await ask({ tests: ['test/pricing.test.ts'] });
    expect(question.goes.tests).toEqual([{ target: 'test/pricing.test.ts', strength: 'runs-only', is: 'cannot-be-read' }]);
    await letGo({ tests: ['test/pricing.test.ts'] });
    expect((await claimNow()).tests?.map(({ target }) => target)).toEqual([bulkTest]);
    expect((await shown()).status).toBe('inferred');
  });

  it('does not lose the other half when the second write fails: the record says it, and the message what to do', async () => {
    const question = await ask({ targets: [notice] });
    const failing: Store = { ...store, write: (kind, ...given) => (kind === 'capability' ? Promise.reject(new CommandError('no room')) : store.write(kind, ...given)) };
    const error: unknown = await unlinkClaim({ ...context, store: failing }, question).catch((reason: unknown) => reason);
    expect(String(error)).toMatch(/no room\. Claim clm-00000002 did not change, and only the record of the answer was saved, in changes\//);
    expect((await shown()).status).toBe('inferred');
    await letGo({ targets: [notice] });
    expect(await lintStore(store)).toEqual([]);
  });
});

// Checks 5 and 7.
describe('a claim that was in doubt', () => {
  it.each<[string, () => unknown, Partial<UnlinkInput>, () => unknown]>([
    ['its code changed, and that code goes', () => code.set(price, { value: 'x' }), { targets: [price] }, () => code.set(price, { value: 'sum' })],
    ['its code changed, and other code goes', () => code.set(price, { value: 'x' }), { targets: [notice] }, () => code.set(price, { value: 'sum' })],
    ['its code changed, and a test goes', () => code.set(price, { value: 'x' }), { tests: [taxTest] }, () => code.set(price, { value: 'sum' })],
    ['its code is gone', () => code.delete(price), { targets: [price] }, () => code.set(price, { value: 'sum' })],
    ['its code changed, and all of it goes', () => code.set(price, { value: 'x' }), { targets: [price, notice, whole] }, () => code.set(price, { value: 'sum' })],
    ['its text was changed by hand, and a good tie goes', () => edit('capability', pricing, 'Five or more', 'Six or more'), { targets: [notice] }, () => undefined],
    ['its code cannot be read, and goes', () => code.set(price, unreadable), { targets: [price] }, () => code.set(price, { value: 'sum' })],
    ['its code was tied by a newer version, and goes', () => code.set(price, newer), { targets: [price] }, () => code.set(price, { value: 'sum' })],
  ])('stays in doubt, also when the code goes back, and every command says why: %s', async (_, change, ties, goBack) => {
    await confirm();
    await change();
    expect((await ask(ties)).leaves.inDoubt).toBe(true);
    const record = await letGo(ties);
    expect((await claimNow()).status).toBe('in-doubt');
    expect(await operationOf(record)).toMatchObject({ status: 'in-doubt' });
    await goBack();
    const claim = await shown();
    expect(claim.status).toBe('in-doubt');
    expect((await claimNow()).provenance).toMatchObject({ confirmedBy: { name: ada }, confirmedAt: '2026-12-26T09:30:00Z' });
    expect(await whyNow()).toMatch(stays);
    expect(await whyNow()).toContain(`changes/${record}.yaml`);
    // Of a text that was changed by hand, nobody confirmed what there is.
    if (_.startsWith('its text')) expect(await whyNow()).not.toContain(ada);
    else expect(await whyNow()).toContain('Last confirmed by Ada Example on 2026-12-26');
    for (const { text } of renderCapabilityViews(await showCapability({ store, anchoring }, pricing))) expect(text).toMatch(/was let go in/);
    const { toReview, problems } = await checkClaims({ store, anchoring });
    expect(problems).toEqual([]);
    expect(toReview).toMatchObject([{ claim: rule, status: 'in-doubt', letGo: expect.stringMatching(stays) as string }]);
    // Letting go of more does not end it, and what is named is where it began.
    await letGo({ targets: claim.anchors.slice(0, 1).map(({ target }) => target), tests: claim.anchors.length > 0 ? [] : [bulkTest] });
    expect((await shown()).status).toBe('in-doubt');
    expect(await whyNow()).toContain(`changes/${record}.yaml`);
    expect(await refused(() => askToConfirm(context, rule))).toContain(`${rule} is in doubt, so it cannot be confirmed. Nothing was saved`);
  });

  it('is in doubt since the first tie let go in doubt, and not since one let go before, when it was good', async () => {
    const good = await letGo({ targets: [notice] });
    code.set(price, { value: 'x' });
    const record = await letGo({ targets: [price] });
    expect(await whyNow()).toContain(`changes/${record}.yaml`);
    expect(await whyNow()).not.toContain(good);
  });

  it('stays as it was stored when it was good', async () => {
    await letGo({ targets: [notice] });
    expect(await claimNow()).toMatchObject({ status: 'inferred' });
    expect(await shown()).not.toHaveProperty('why');
  });

  it('is what the message for a tie that no record has leads to, and the doubt does not go away', async () => {
    await confirm();
    code.set('src/new.ts#isNew', { value: 'new' });
    await linkClaim(context, { claim: rule, targets: ['src/new.ts#isNew'], actor: agent });
    const [last = ''] = (await store.list('change')).filter((id) => id.startsWith('2026-12-26')).slice(-1);
    deleted.add(`${last}.yaml`);
    code.set('src/new.ts#isNew', { value: 'newer' });
    const said = (await lintStore(store)).map(({ problem }) => unmarked(problem)).join('\n');
    expect(said).toContain('is tied to src/new.ts#isNew, and no change record that can be read says so: put back the one that is missing, for example from git but not over another file. If it cannot be, ctxdoc check says what to do');
    expect(said).not.toContain('ctxdoc link');
    await letGo({ targets: ['src/new.ts#isNew'] });
    expect((await shown()).status).toBe('in-doubt');
    expect(await whyNow()).toMatch(stays);
  });
});

// What a tie let go takes as it is, and nobody confirmed (ADR-0024, "Every answer has its record").
describe('who confirmed a claim, and which tests were accepted', () => {
  const byHand = `      - target: src/new.ts\n        mode: file\n        fingerprint: v1:new\n`;
  /** Whether each command says who confirmed the claim, and whether any says that a test was accepted. */
  async function said(): Promise<{ named: boolean[]; accepted: boolean[] }> {
    const claim = await shown();
    const { toReview } = await checkClaims({ store, anchoring });
    const views = renderCapabilityViews(await showCapability({ store, anchoring }, pricing)).map(({ text }) => text);
    const texts = [linesOfWhy(claim).join(), JSON.stringify(claim), JSON.stringify(toReview), ...views];
    return { named: texts.map((text) => text.includes(ada)), accepted: [(claim.tests ?? []).some((test) => isAccepted(test)), JSON.stringify(claim.tests).includes('acceptedIn')] };
  }
  const all = { named: [true, true, true, true, true], accepted: [true, true] };
  const nothing = { named: [false, false, false, false, false], accepted: [false, false] };

  it.each<[string, string, string]>([
    ['the text', 'Five or more', 'Six or more'],
    ['the kind', 'kind: rule', 'kind: edge-case'],
    ['the strength of a test', 'strength: runs-only', 'strength: asserts-real'],
    ['a tie put by hand', `      - target: ${notice}\n`, `${byHand}      - target: ${notice}\n`],
    ['a value put by hand', 'fingerprint: v1:sum', 'fingerprint: v1:other'],
    ['a tie taken out by hand', `      - target: ${price}\n        mode: body\n        fingerprint: v1:sum\n`, ''],
  ])('are not shown when something else than the ties let go is not as it was confirmed, however many are let go after: %s', async (_, from, to) => {
    code.set('src/new.ts', { value: 'new' });
    await confirm();
    await edit('capability', pricing, from, to);
    expect(await said()).toEqual(nothing);
    for (const ties of [{ targets: [notice] }, { targets: [whole] }, { tests: [bulkTest] }]) {
      await letGo(ties);
      expect((await shown()).status).toBe('in-doubt');
      expect(await said()).toEqual(nothing);
    }
  });

  it('are shown when only ties let go are different, also in doubt, and when one is tied again, by link, with the value of now', async () => {
    await confirm();
    code.set(price, { value: 'x' });
    await letGo({ targets: [notice] });
    expect(await said()).toEqual(all);
    await letGo({ targets: [price], tests: [taxTest] });
    expect(await said()).toEqual(all);
    now = '2026-12-28T08:00:00Z';
    await linkClaim(context, { claim: rule, targets: [price], actor: agent });
    expect(await said()).toEqual(all);
    await letGo({ targets: [whole] });
    expect(await said()).toEqual(all);
  });

  it('are shown when a tie that link made since is let go of or stays, also if the record of that link is lost after a good answer', async () => {
    await confirm();
    code.set('src/new.ts', { value: 'new' });
    const { changeFile } = await linkClaim(context, { claim: rule, targets: ['src/new.ts'], actor: agent });
    await letGo({ targets: [notice] });
    deleted.add(changeFile.slice('changes/'.length));
    expect((await shown()).status).toBe('confirmed');
    expect(linesOfWhy(await shown()).join()).toContain(ada);
    await letGo({ targets: ['src/new.ts'] });
    expect((await shown()).status).toBe('confirmed');
    expect(linesOfWhy(await shown()).join()).toContain(ada);
  });

  it('are not shown of a test that somebody accepted by hand, in a claim that nobody confirmed', async () => {
    await edit('capability', pricing, 'strength: asserts-real\n', 'strength: asserts-real\n        acceptedIn: chg-0000000z\n');
    expect(await said()).toEqual(nothing);
    await letGo({ targets: [notice] });
    expect((await claimNow()).tests?.[0]).toHaveProperty('acceptedIn');
    expect(await said()).toEqual(nothing);
  });

  it.each([
    ['the text', 'Five or more', 'Six or more'],
    ['the strength of a test', `strength: runs-only`, 'strength: none'],
  ])('are shown again when what was changed by hand is put back as it was confirmed, and no message sends to anything else: %s', async (_, from, to) => {
    await confirm();
    await edit('capability', pricing, from, to);
    await letGo({ targets: [notice] });
    await edit('capability', pricing, to, from);
    expect(await lintStore(store)).toEqual([]);
    expect((await shown()).status).toBe('in-doubt');
    expect(await whyNow()).toMatch(stays);
    expect(await said()).toEqual(all);
  });
});

describe('a tie that was let go and made again with another value', () => {
  it('is not good with the value that was confirmed, when the last answer left the claim good', async () => {
    await confirm();
    await letGo({ targets: [price] });
    code.set(price, { value: 'x' });
    await linkClaim(context, { claim: rule, targets: [price], actor: agent });
    const last = await letGo({ targets: [notice] });
    expect((await claimNow()).status).toBe('confirmed');
    expect(await lintStore(store)).toEqual([]);
    await edit('capability', pricing, 'fingerprint: v1:x', 'fingerprint: v1:sum');
    expect((await lintStore(store)).map(({ problem }) => problem)).toEqual([`claim ${rule} is tied to ${price} with another fingerprint than changes/${last}.yaml: put back "v1:x"`]);
  });
});

describe('a text that was changed by hand before a tie was let go', () => {
  const problems = async (): Promise<string> => (await lintStore(store)).map(({ problem }) => unmarked(problem)).join('\n');

  it.each([['of a claim that was confirmed', true], ['of a claim that nobody confirmed', false]])('is not the one that a message sends to: %s', async (_, isConfirmed) => {
    const from = isConfirmed ? `changes/${await confirm()}.yaml, which confirmed it` : `changes/${added}.yaml, which brought it`;
    await edit('capability', pricing, 'Five or more', 'Six or more');
    const record = await letGo({ targets: [notice] });
    expect(await problems()).toBe('');
    await edit('capability', pricing, 'Six or more', 'Seven or more');
    expect(await problems()).toBe(`claim ${rule} has another text than ${from}: put back "Five or more copies get 10% off."`);
    await edit('capability', pricing, 'Seven or more', 'Five or more');
    expect(await problems()).toBe('');
    expect((await shown()).status).toBe('in-doubt');
    if (isConfirmed) return;
    // With no record of the good one, no text is given.
    await edit('capability', pricing, 'Five or more', 'Seven or more');
    deleted.add(`${added}.yaml`);
    expect(await problems()).toContain(`has another text than changes/${record}.yaml, its last answer: put the claim back from git as it was`);
    expect(await problems()).not.toMatch(/(Five|Six) or more/);
  });
});

describe('a tie that was changed by hand before another one was let go', () => {
  const problems = async (): Promise<string> => (await lintStore(store)).map(({ problem }) => unmarked(problem)).join('\n');
  type Tie = Claim['anchors'][number] | NonNullable<Claim['tests']>[number];
  /** The claim with one of its ties as it is given, or as it was when nothing is. */
  const withTie = async (target: string, change: (tie: Tie) => Tie): Promise<void> => {
    const capability = await readCapability(store, pricing);
    const changed = <T extends Tie>(ties: readonly T[]): T[] => ties.map((tie) => (tie.target === target ? (change(tie) as T) : tie));
    const claims = capability.claims.map((claim) => (claim.id === rule ? { ...claim, anchors: changed(claim.anchors), ...(claim.tests !== undefined && { tests: changed(claim.tests) }) } : claim));
    await store.write('capability', pricing, serializeDocument('capability', { ...capability, claims }));
  };
  const tieNow = async (target: string): Promise<Tie> => {
    const { anchors, tests = [] } = await claimNow();
    const tie = [...anchors, ...tests].find((one) => one.target === target);
    if (tie === undefined) throw new Error('it is not tied to it');
    return tie;
  };
  const without = (field: string) => (tie: Tie): Tie => Object.fromEntries(Object.entries(tie).filter(([name]) => name !== field)) as unknown as Tie;

  const states = [['confirmed', true], ['that nobody confirmed', false]] as const;
  const fields = [
    ['value', price, 'fingerprint', 'v1:other', 'v1:third'],
    ['value of a test', bulkTest, 'fingerprint', 'v1:other', 'v1:third'],
    ['strength', bulkTest, 'strength', 'none', 'runs-only'],
    ['acceptance', bulkTest, 'acceptedIn', 'chg-0000000a', 'chg-0000000b'],
  ] as const;
  it.each(states.flatMap(([how, isConfirmed]) => fields.map(([what, ...given]) => [how, what, isConfirmed, given] as const)))('is good as it was before too, and that is the one that a message asks for: of a claim %s, its %s', async (_how, _what, isConfirmed, [target, field, other, third]) => {
    const record = isConfirmed ? await confirm() : linked;
    const good = await tieNow(target);
    await withTie(target, (tie) => ({ ...tie, [field]: other }));
    await letGo({ targets: [notice] });
    expect(await problems()).toBe('');
    await withTie(target, (tie) => ({ ...tie, [field]: third }));
    const was = (good as unknown as Record<string, string | undefined>)[field];
    expect(await problems()).toBe(`claim ${rule} is tied to ${target} with another ${field} than changes/${record}.yaml: ${was === undefined ? 'put the claim back from git as it was. Without that it stays in doubt until a person on the list of who can answer says that it is still true, and ctxdoc check says what to do' : `put back "${was}"`}`);
    await withTie(target, (tie) => (was === undefined ? without(field)(tie) : { ...tie, [field]: was }));
    expect(await tieNow(target)).toEqual(good);
    expect(await problems()).toBe('');
    expect((await shown()).status).toBe('in-doubt');
    // The same after one more, which takes the claim as it is.
    await letGo({ targets: [whole] });
    await withTie(target, (tie) => ({ ...tie, [field]: other }));
    expect(await problems()).toContain(`is tied to ${target} with another ${field} than changes/${record}.yaml`);
    expect((await shown()).status).toBe('in-doubt');
  });

  it('is good as link made it when that was after the last one that confirmed the claim, or after it was let go', async () => {
    await confirm();
    await letGo({ targets: [price] });
    code.set(price, { value: 'new' });
    code.set('src/late.ts', { value: '1' });
    const { changeFile } = await linkClaim(context, { claim: rule, targets: [price, 'src/late.ts'], actor: agent });
    for (const target of [price, 'src/late.ts']) await withTie(target, (tie) => ({ ...tie, fingerprint: 'v1:other' }));
    await letGo({ targets: [notice] });
    for (const target of [price, 'src/late.ts']) await withTie(target, (tie) => ({ ...tie, fingerprint: 'v1:third' }));
    expect(await problems()).toContain(`is tied to ${price} with another fingerprint than ${changeFile}: put back "v1:new"`);
    expect(await problems()).toContain(`is tied to src/late.ts with another fingerprint than ${changeFile}: put back "v1:1"`);
    await withTie(price, (tie) => ({ ...tie, fingerprint: 'v1:new' }));
    await withTie('src/late.ts', (tie) => ({ ...tie, fingerprint: 'v1:1' }));
    expect(await problems()).toBe('');
    expect((await shown()).status).toBe('in-doubt');
  });

  it('is good as it was confirmed when it was let go in doubt and somebody puts it back, also a test with its acceptance', async () => {
    await confirm();
    const accepted = await tieNow(bulkTest);
    code.set(price, { value: 'x' });
    await letGo({ tests: [bulkTest] });
    const capability = await readCapability(store, pricing);
    const claims = capability.claims.map((claim) => (claim.id === rule ? { ...claim, tests: [...(claim.tests ?? []), accepted as NonNullable<Claim['tests']>[number]] } : claim));
    await store.write('capability', pricing, serializeDocument('capability', { ...capability, claims }));
    expect(await problems()).toBe('');
    expect((await shown()).status).toBe('in-doubt');
  });

  it('is only as the last answer has it when that one left the claim good', async () => {
    await letGo({ targets: [notice] });
    code.set(price, { value: 'x' });
    const { changeFile } = await linkClaim({ ...context, store }, { claim: purpose, targets: [price], actor: agent });
    // Another link of the same code, as another branch would make it.
    const id = changeFile.slice('changes/'.length, -'.yaml'.length);
    await store.write('change', id, (await read('change', id)).replace(purpose, rule));
    await withTie(price, (tie) => ({ ...tie, fingerprint: 'v1:x' }));
    expect(await problems()).toContain(`claim ${rule} is tied to ${price} with another fingerprint than`);
  });
});

// No message leads out of a doubt that is stored.
describe('the messages about a claim that was left in doubt', () => {
  const toCheck = '. To see what to do, run: ctxdoc check';
  const answerNames = (answer: string, target: string): string => `claim ${rule} is tied to ${target}, and changes/${answer}.yaml left the claim in doubt and names that tie`;
  /** What check and lint say of it, once it is sure that both name the same and that it is shown in doubt. */
  async function messages(): Promise<string> {
    const lint = (await lintStore(store)).map(({ problem }) => unmarked(problem));
    const { problems, toReview } = await checkClaims({ store, anchoring });
    const likeLint = asLintNames(problems).map(({ problem }) => unmarked(problem).replace(/(left the claim in doubt and names that tie).*$/, `$1${toCheck}`));
    expect(likeLint).toEqual(lint.map((one) => one.replace(/, and ctxdoc check says what to do$/, '')));
    expect(toReview).toMatchObject([{ claim: rule, status: 'in-doubt' }]);
    const claim = await shown();
    expect(claim.status).toBe('in-doubt');
    return [...lint, ...linesOfWhy(claim).map(unmarked)].join('\n');
  }

  describe.each([['inferred', false], ['confirmed', true]])('and was %s before', (_, wasConfirmed) => {
    const lost = ['answeredIn', 'the last answer', 'the record that brought it', ...(wasConfirmed ? ['the one that confirmed it'] : [])];
    const cases = lost.flatMap((one, index) => [[one], ...lost.slice(index + 1).map((other) => [one, other])]);
    it.each(cases.map((one) => [one.join(' and '), one] as const))('say to put back what is lost, and that without it the doubt stays: %s', async (_name, its) => {
      const confirmed = wasConfirmed ? await confirm() : '';
      code.set(price, { value: 'x' });
      const record = await letGo({ targets: [price] });
      const files: Record<string, string> = { 'the last answer': record, 'the record that brought it': added, 'the one that confirmed it': confirmed };
      for (const one of its) {
        if (one === 'answeredIn') await edit('capability', pricing, `    answeredIn: ${idOf(record)}\n`, '');
        else deleted.add(`${files[one] ?? ''}.yaml`);
      }
      const said = await messages();
      expect(said).not.toMatch(/inferred|add it again|confirm it again|put back "confirmed"|If nobody has|take .* out/);
      expect(said).toMatch(/put (it|the claim|changes\/\S+) back|put back changes/);
      expect(said).toMatch(/Without (it|that) (the claim|it) stays in doubt/);
    });

    it('do not say to put back the status of another answer, when the claim names that one', async () => {
      const before = wasConfirmed ? await confirm() : await letGo({ tests: [taxTest] });
      code.set(price, { value: 'x' });
      const record = await letGo({ targets: [price] });
      await edit('capability', pricing, `answeredIn: ${idOf(record)}`, `answeredIn: ${idOf(before)}`);
      const said = await messages();
      expect(said).toContain(`is in doubt, and changes/${before}.yaml, its last answer, did not leave it so: put the claim back from git as it was. Without that it stays in doubt`);
      expect(said).not.toMatch(/inferred|put back "confirmed"/);
    });
  });

  // Somebody wrote another status over the doubt: the record that left it so still counts for what they say.
  describe.each([['inferred', false], ['confirmed', true]])('and was %s before, with "inferred" written over the doubt', (_, wasConfirmed) => {
    const leadsOut = /put back "(inferred|confirmed)"|take .* out|add it again|confirm it again|If nobody has/;
    const lintNow = async (): Promise<string[]> => (await lintStore(store)).map(({ problem }) => unmarked(problem));
    let left: string;

    beforeEach(async () => {
      if (wasConfirmed) await confirm();
      code.set(price, { value: 'x' });
      left = await letGo({ targets: [price] });
      code.set(price, { value: 'sum' });
    });
    const writeOver = (status = 'inferred'): Promise<void> => edit('capability', pricing, 'status: in-doubt', `status: ${status}`);

    it('say to put back "in-doubt" while nothing else is wrong', async () => {
      await writeOver();
      expect(await lintNow()).toEqual([`claim ${rule} has another status than changes/${left}.yaml, its last answer: put back "in-doubt"`]);
    });

    it('say to put the claim back when answeredIn is taken out too, and name the tie that was let go: no answer of the claim says so any more', async () => {
      await writeOver();
      await edit('capability', pricing, `    answeredIn: ${idOf(left)}\n`, '');
      const back = 'put the claim back from git as it was. Without that it stays in doubt until a person on the list of who can answer says that it is still true, and ctxdoc check says what to do';
      const isLetGo = `claim ${rule} is not tied to ${price}, and changes/${linked}.yaml has that tie. changes/${left}.yaml let it go, and is not among the answers that the claim goes back to: ctxdoc check says what to do`;
      expect(await lintNow()).toEqual([
        ...(wasConfirmed ? [
          `claim ${rule} says who confirmed it or when, and names no answer: ${back}`,
          `claim ${rule} is tied to ${bulkTest} with another acceptedIn than changes/${linked}.yaml: ${back}`,
          `claim ${rule} is tied to ${taxTest} with another acceptedIn than changes/${linked}.yaml: ${back}`,
        ] : []),
        isLetGo,
        ...[notice, whole, bulkTest, taxTest].map((target) => answerNames(left, target) + toCheck),
      ]);
      expect(await messages()).not.toMatch(leadsOut);
    });

    it('say the same of what else was changed by hand, and of a status "confirmed" that names no answer', async () => {
      await writeOver('confirmed');
      await edit('capability', pricing, `    answeredIn: ${idOf(left)}\n`, '');
      await edit('capability', pricing, 'Five or more', 'Six or more');
      const said = await messages();
      expect(said).toContain(`has another text than changes/${added}.yaml, which brought it: put the claim back from git as it was. Without that it stays in doubt`);
      expect(said).toContain(`has another status than changes/${added}.yaml, which brought it: put the claim back from git as it was. Without that it stays in doubt`);
      expect(said).not.toMatch(leadsOut);
    });

    it('say to put the last record back when it is lost, and an earlier one that left it in doubt is there', async () => {
      const last = await letGo({ targets: [notice] });
      await writeOver();
      deleted.add(`${last}.yaml`);
      const said = await messages();
      expect(said).toContain(`has its last answer in ${idOf(last)}, which has no change record: put it back, for example from git but not over another file. Without it the claim stays in doubt`);
      expect(said).not.toMatch(leadsOut);
    });

    it('say to put back the record that brought it, and "in-doubt", when that record is lost or was discarded', async () => {
      await writeOver();
      await edit('change', added, 'status: applied', 'status: discarded');
      let said = await messages();
      expect(said).toContain(`changes/${added}.yaml was discarded: put that record back from git as it was. Without it the claim stays in doubt`);
      expect(said).not.toMatch(leadsOut);
      deleted.add(`${added}.yaml`);
      said = await messages();
      expect(said).toContain(`refers to change chg-00000001, which has no change record: put back changes/${added}.yaml, for example from git. Without it the claim stays in doubt`);
      expect(said).toContain(`has another status than changes/${left}.yaml, its last answer: put back "in-doubt"`);
      expect(said).not.toMatch(leadsOut);
      // Of a file that cannot be read whole nobody knows more than that.
      await edit('capability', pricing, 'audience: both', 'audience: nobody');
      const its = (await lintNow()).filter((line) => line.startsWith(`claim ${rule} `));
      expect(its).toEqual([`claim ${rule} refers to change chg-00000001, which has no change record: put back changes/${added}.yaml, for example from git`]);
    });
  });

  it.each([['inferred', false], ['confirmed', true]])('do not say to put back the status of the answer before, when the claim names that one and "proposed" is written over the doubt: %s', async (_, wasConfirmed) => {
    const before = wasConfirmed ? await confirm() : await letGo({ tests: [taxTest] });
    code.set(price, { value: 'x' });
    const record = await letGo({ targets: [price] });
    code.set(price, { value: 'sum' });
    await edit('capability', pricing, 'status: in-doubt', 'status: proposed');
    await edit('capability', pricing, `answeredIn: ${idOf(record)}`, `answeredIn: ${idOf(before)}`);
    const said = await messages();
    expect(said).toContain(`has another status than changes/${before}.yaml, its last answer: put the claim back from git as it was. Without that it stays in doubt`);
    expect(said).not.toMatch(/put back "(inferred|confirmed)"/);
  });

  it('are none when the kept answer already has the ties', async () => {
    await confirm();
    const side = await read('capability', pricing);
    code.set(price, { value: 'x' });
    await letGo({ targets: [price] });
    code.set(price, { value: 'sum' });
    await store.write('capability', pricing, side);
    expect(await lintStore(store)).toEqual([]);
    expect((await shown()).status).toBe('confirmed');
    expect(await checkClaims({ store, anchoring })).toMatchObject({ problems: [], toReview: [] });
    // It is good without the record that brought it, so it is not said that it stays in doubt.
    deleted.add(`${added}.yaml`);
    expect((await shown()).status).toBe('confirmed');
    expect((await lintStore(store)).map(({ problem }) => problem)).toEqual([`claim ${rule} refers to change chg-00000001, which has no change record: put back changes/${added}.yaml, for example from git`]);
  });

  it('name the ties and answer when the kept claim has no answer about those ties', async () => {
    const side = await read('capability', pricing);
    code.set(price, { value: 'x' });
    const answer = await letGo({ targets: [price] });
    code.set(price, { value: 'sum' });
    await store.write('capability', pricing, side);
    expect((await lintStore(store)).map(({ problem }) => unmarked(problem))).toEqual(
      [price, notice, whole, bulkTest, taxTest].map((target) => answerNames(answer, target) + toCheck),
    );
    expect((await shown()).status).toBe('in-doubt');
  });

  it('say what to do with a record, and not with the claim, when that is what is wrong in the side that was kept whole', async () => {
    code.set('src/new.ts', { value: 'new' });
    const { changeFile } = await linkClaim(context, { claim: rule, targets: ['src/new.ts'], actor: agent });
    const side = await read('capability', pricing);
    code.set(price, { value: 'x' });
    await letGo({ targets: [price] });
    code.set(price, { value: 'sum' });
    await store.write('capability', pricing, side);
    deleted.add(changeFile.slice('changes/'.length));
    // The record of the unlink has that tie too, but the claim does not name that answer.
    expect(await messages()).toContain('is tied to src/new.ts, and no change record that can be read says so: put back the one that is missing, for example from git but not over another file. If it cannot be, ctxdoc check says what to do');
  });

  it('do not say to take out what somebody wrote by hand in a claim that has the doubt stored', async () => {
    code.set(price, { value: 'x' });
    await letGo({ targets: [price] });
    const line = '      changeId: chg-00000001\n';
    await edit('capability', pricing, line, `${line}      confirmedAt: 2026-12-20T09:00:00Z\n`);
    await edit('capability', pricing, 'strength: asserts-real\n', 'strength: asserts-real\n        acceptedIn: chg-0000000z\n');
    const said = await messages();
    expect(said).toContain('says who confirmed it or when, and none of its answers confirmed it: put the claim back from git as it was. Without that it stays in doubt');
    expect(said).toMatch(/with another acceptedIn than changes\/\S+: put the claim back from git as it was\. Without that it stays in doubt/);
    expect(said).not.toMatch(/take .* out/);
  });

  it('send to check, and not to add it again, when an answer that confirms comes after the doubt, as of any claim', async () => {
    code.set(price, { value: 'x' });
    await letGo({ targets: [price] });
    const before = await letGo({ tests: [taxTest] });
    // No command clears a doubt yet, so the answer that does is written here, with the ties that the one before it left.
    const last = '2026-12-27-chg-0000000y';
    const text = (await read('change', before)).replace(/ {4}from:\n(?: {6}.*\n)+/, '').replace(/after: chg-\w+/, `after: ${idOf(before)}`);
    await store.write('change', last, text.replace(`id: ${idOf(before)}`, `id: ${idOf(last)}`));
    for (const [from, to] of [['op: unlink', 'op: confirm'], ['status: in-doubt', 'status: confirmed'], [`    why: ${why}\n`, '']] as const) await edit('change', last, from, to);
    await edit('capability', pricing, `answeredIn: ${idOf(before)}`, `answeredIn: ${idOf(last)}`);
    expect(parseDocument('changeRecord', await read('change', last)).ok).toBe(true);
    expect(await operationOf(last)).toMatchObject({ op: 'confirm', after: idOf(before) });
    const line = '      changeId: chg-00000001\n';
    await edit('capability', pricing, line, `${line}      confirmedBy:\n        type: human\n        name: ${pedro}\n      confirmedAt: 2026-12-27T08:00:00Z\n`);
    await edit('capability', pricing, 'status: in-doubt', 'status: confirmed');
    expect(await lintStore(store)).toEqual([]);
    deleted.add(`${added}.yaml`);
    expect((await lintStore(store)).map(({ problem }) => unmarked(problem)).join()).toContain('If nobody has that record, ctxdoc check says what to do');
  });

  it('do not say to take it out when the record that brought it was discarded, nor to add it again when its file cannot be read whole', async () => {
    code.set(price, { value: 'x' });
    await letGo({ targets: [price] });
    await edit('change', added, 'status: applied', 'status: discarded');
    expect(await messages()).toContain(`changes/${added}.yaml was discarded: put that record back from git as it was. Without it the claim stays in doubt`);
    deleted.add(`${added}.yaml`);
    await edit('capability', pricing, 'audience: both', 'audience: nobody');
    const said = (await lintStore(store)).map(({ problem }) => unmarked(problem)).join('\n');
    expect(said).toContain(`claim ${rule} refers to change chg-00000001, which has no change record`);
    expect(said.split('\n').filter((line) => line.includes(`claim ${rule} `)).join()).not.toMatch(/add it again/);
  });
});

describe('a claim in doubt that is in two capabilities', () => {
  const twice = `claim id ${rule} is also used in capabilities/billing.yaml: leave it only once, `;
  const every = 'with every tie that any of them has';
  const saidOf = async (id: string): Promise<string[]> => (await lintStore(store)).map(({ problem }) => problem).filter((problem) => problem.startsWith(`claim id ${id} `));
  const copyTo = (text: string): Promise<void> => store.write('capability', 'billing', text.replace(`id: ${pricing}`, 'id: billing'));

  it('is said to be left in doubt, as its last answer left it, whichever of the two has the doubt, and with every tie', async () => {
    const before = await read('capability', pricing);
    code.set(price, { value: 'x' });
    await letGo({ targets: [price] });
    const after = await read('capability', pricing);
    for (const [first, second] of [[before, after], [after, before], [after, after]] as const) {
      await copyTo(first);
      await store.write('capability', pricing, second);
      expect(await saidOf(rule)).toEqual([`${twice}in doubt, as its last answer left it, ${every}`]);
      // The other one is as it was.
      expect(await saidOf(purpose)).toEqual([`claim id ${purpose} is also used in capabilities/billing.yaml: leave it only once, as its change record says, ${every}`]);
    }
  });

  it('is said so also when "inferred" is written over the doubt in both', async () => {
    code.set(price, { value: 'x' });
    await letGo({ targets: [price] });
    await edit('capability', pricing, 'status: in-doubt', 'status: inferred');
    await copyTo(await read('capability', pricing));
    expect(await saidOf(rule)).toEqual([`${twice}in doubt, as its last answer left it, ${every}`]);
  });

  it('is not said to be as an answer left it when nobody has answered', async () => {
    await copyTo(await read('capability', pricing));
    await edit('capability', pricing, 'status: inferred', 'status: in-doubt');
    expect(await saidOf(rule)).toEqual([`${twice}in doubt, ${every}`]);
  });
});

// Check 7.
describe('code that cannot be read or compared', () => {
  it.each([['cannot be read', unreadable], ['was tied by a newer version', newer]])('is the only thing that can be let go, whole or nothing: %s', async (_, there) => {
    code.set(price, there);
    code.set(whole, { value: 'x' });
    for (const ties of [{ targets: [notice] }, { targets: [whole] }, { tests: [bulkTest] }, { targets: [price, whole] }, { targets: [price], tests: [bulkTest] }]) {
      const said = await refused(() => ask(ties));
      expect(said).toContain('some of its code cannot be read or compared, and until that is mended only that code can be let go. Nothing was saved');
      expect(said).toContain(`${price}: ${there.problem}`);
    }
    await letGo({ targets: [price] });
    expect((await claimNow()).status).toBe('in-doubt');
    await letGo({ targets: [notice] });
  });

  it('does not count of a test, which changes nothing of what is shown', async () => {
    code.set(bulkTest, unreadable);
    await letGo({ targets: [notice] });
    expect((await claimNow()).status).toBe('inferred');
    await letGo({ tests: [bulkTest] });
    expect((await claimNow()).status).toBe('inferred');
  });
});

// Checks 4 and 5.
describe('an answer that confirms nothing, among the records', () => {
  const problems = async (): Promise<string> => (await lintStore(store)).map(({ problem }) => unmarked(problem)).join('\n');

  it('is not who confirmed it: that is compared with the last record that confirms, whatever was let go since', async () => {
    await confirm();
    await letGo({ targets: [notice] });
    await letGo({ tests: [taxTest] });
    expect(await problems()).toBe('');
    await edit('capability', pricing, `name: ${ada}`, `name: ${pedro}`);
    expect(await problems()).toMatch(/has another confirmedBy than changes\/2026-12-26-\S+, which confirmed it: put back "Ada Example"/);
    await edit('capability', pricing, `name: ${pedro}`, `name: ${ada}`);
    await edit('capability', pricing, 'confirmedAt: 2026-12-26', 'confirmedAt: 2026-12-27');
    expect(await problems()).toMatch(/has another confirmedAt than changes\/2026-12-26-\S+, which confirmed it: put back "2026-12-26T09:30:00Z"/);
    expect((await shown()).status).toBe('in-doubt');
  });

  it('leaves in doubt a claim that lacks a record on the way back to the one that confirmed it, and says to put it back', async () => {
    const confirmed = await confirm();
    const first = await letGo({ targets: [notice] });
    await letGo({ tests: [taxTest] });
    for (const record of [confirmed, first]) {
      deleted = new Set([`${record}.yaml`]);
      expect((await shown()).status).toBe('in-doubt');
      const said = await problems();
      expect(said).toContain(`has an answer in ${idOf(record)}, before its last one, which has no change record: put it back, for example from git but not over another file. Without it the claim stays in doubt`);
      expect(said).not.toMatch(/inferred/);
      expect(await whyNow()).not.toMatch(/confirmed by/i);
    }
  });

  it('leaves in doubt a claim when a record on that way cannot be read, or is no answer about it', async () => {
    const confirmed = await confirm();
    await letGo({ targets: [notice] });
    const before = await read('change', confirmed);
    await store.write('change', confirmed, 'nothing');
    expect((await shown()).why?.records).toEqual([`has an answer in changes/${confirmed}.yaml, before its last one, which cannot be read: mend that file first`]);
    await store.write('change', confirmed, before.replaceAll(rule, purpose));
    expect((await shown()).why?.records).toEqual([expect.stringMatching(/^has its last answer in changes\/\S+, which comes after chg-\w+, and changes\/\S+ is not an answer about it: put that record back from git as it was$/)]);
  });

  it('leaves in doubt a claim when somebody on that way was never on the list, each one said once', async () => {
    await confirm();
    await letGo({ targets: [notice] });
    expect((await shown()).status).toBe('confirmed');
    deleted.add(peopleRecord({ id: 'a2', list: [ada] }).name + '.yaml');
    expect((await shown()).status).toBe('in-doubt');
    expect((await problems()).match(/was answered by Ada Example, whom no change record ever added/g)).toHaveLength(1);
    expect(await problems()).not.toContain('answered by Pedro');
  });

  it('leaves in doubt a claim that has an e-mail in the record that confirmed it, and says in which one', async () => {
    const confirmed = await confirm();
    await letGo({ targets: [notice] });
    await edit('change', confirmed, `  name: ${ada}\n`, `  name: ${ada}\n  email: ada@example.com\n`);
    expect(await problems()).toBe(`claim ${rule} was confirmed in changes/${confirmed}.yaml, whose actor has an email, and only names are stored: take that email out of that file`);
  });

  it('leaves in doubt a claim that has an e-mail in it, put by hand, and says in which one, also behind the last one and when nobody confirmed', async () => {
    const withEmail = (record: string): Promise<void> => edit('change', record, `  name: ${pedro}\n`, `  name: ${pedro}\n  email: pedro@example.com\n`);
    const [start, end] = [`claim ${rule} has`, 'whose actor has an email, and only names are stored: take that email out of that file'];
    const first = await letGo({ targets: [notice] });
    await withEmail(first);
    expect(await problems()).toBe(`${start} its last answer in changes/${first}.yaml, ${end}`);
    expect((await shown()).status).toBe('in-doubt');
    await edit('change', first, '  email: pedro@example.com\n', '');
    expect(await problems()).toBe('');

    await confirm();
    const [second, third] = [await letGo({ targets: [whole] }), await letGo({ tests: [taxTest] })];
    await withEmail(second);
    expect(await problems()).toBe(`${start} an answer in changes/${second}.yaml, ${end}`);
    await withEmail(third);
    expect((await problems()).split('\n')).toEqual([`${start} its last answer in changes/${third}.yaml, ${end}`, `${start} an answer in changes/${second}.yaml, ${end}`]);
    expect(await problems()).not.toContain('@');
  });

  it('counts nothing of a copy of its record that has another name, which is named', async () => {
    const record = await letGo({ targets: [notice] });
    const tie = '      - target: src/new.ts\n        mode: file\n        fingerprint: v1:new\n';
    const more = (all: string): string => all.replace('    anchors:\n', `    anchors:\n${tie}`);
    const text = more(await read('change', record));
    expect(text).toContain(tie);
    const files = store.files.bind(store);
    store.files = async (kind) => [...(await files(kind)), ...(kind === 'change' ? [{ name: 'a.yaml', ok: true as const, text }] : [])];
    expect((await shown()).status).toBe('inferred');
    expect(await problems()).toMatch(/^change id chg-\w+ is also used in changes\/\S+, which has the right name and counts/);
    // Nor does a tie that only the copy has.
    await store.write('capability', pricing, more(await read('capability', pricing)));
    expect((await shown()).why?.records).toEqual([expect.stringContaining('is tied to src/new.ts, and no change record that can be read says so')]);
  });

  it('leaves in doubt a claim whose answers come one after another in a ring', async () => {
    await confirm();
    const first = await letGo({ targets: [notice] });
    const second = await letGo({ tests: [taxTest] });
    const { after } = (await operationOf(first)) as { after: string };
    await edit('change', first, `after: ${after}`, `after: ${idOf(second)}`);
    expect((await shown()).status).toBe('in-doubt');
    expect(await whyNow()).toMatch(/has answers that come one after another in a ring/);
  });

  it('leaves in doubt a claim that says it is confirmed when no answer confirmed it, also if the record of the last one says so', async () => {
    const record = await letGo({ targets: [notice] });
    await edit('capability', pricing, 'status: inferred', 'status: confirmed');
    await edit('change', record, 'status: inferred', 'status: confirmed');
    expect(await whyNow()).toContain('is confirmed, and none of its answers confirmed it: put the claim and its records back from git as they were');
    await edit('capability', pricing, 'status: confirmed', 'status: inferred');
    await edit('change', record, 'status: confirmed', 'status: inferred');
    const line = '      changeId: chg-00000001\n';
    await edit('capability', pricing, line, `${line}      confirmedBy:\n        type: human\n        name: ${pedro}\n      confirmedAt: 2026-12-20T09:00:00Z\n`);
    expect(await whyNow()).toContain('says who confirmed it or when, and none of its answers confirmed it: take confirmedBy and confirmedAt out');
  });

  it('is compared like any other: what is in the claim has to be what it left', async () => {
    const record = await letGo({ targets: [notice] });
    const than = `than changes/${record}.yaml, its last answer`;
    await edit('capability', pricing, 'Five or more', 'Six or more');
    expect(await problems()).toContain(`has another text ${than}: put back "Five or more copies get 10% off."`);
    await edit('capability', pricing, 'Six or more', 'Five or more');
    await edit('capability', pricing, 'fingerprint: v1:sum', 'fingerprint: v1:other');
    expect(await problems()).toContain(`is tied to ${price} with another fingerprint than changes/${record}.yaml: put back "v1:sum"`);
  });

  it('comes before the one that confirms, which names it, and without it the claim is good and check fails', async () => {
    const record = await letGo({ targets: [notice] });
    const confirmed = await confirm();
    expect(await operationOf(confirmed)).toMatchObject({ op: 'confirm', after: idOf(record) });
    expect((await shown()).status).toBe('confirmed');
    expect(await lintStore(store)).toEqual([]);
    deleted.add(`${record}.yaml`);
    expect((await shown()).status).toBe('confirmed');
    expect(await problems()).toBe(`has an answer in ${idOf(record)}, before its last one, which has no change record: put it back, for example from git but not over another file`.replace(/^/, `claim ${rule} `));
    expect((await checkClaims({ store, anchoring })).problems).toHaveLength(1);
  });

  it('when it is lost, is not said to be of the day on which the claim was confirmed', async () => {
    const confirmed = await confirm();
    const record = await letGo({ targets: [notice] });
    deleted.add(`${record}.yaml`);
    expect(await problems()).toContain(`has its last answer in ${idOf(record)}, which has no change record: put it back, for example from git but not over another file`);
    deleted = new Set([`${confirmed}.yaml`]);
    expect(await problems()).not.toContain('changes/2026-12-26-');
  });

  it('when it is lost with the one that confirmed the claim, no day is said, and when the lost one is known to have confirmed it, its day is', async () => {
    const confirmed = await confirm();
    deleted.add(`${confirmed}.yaml`);
    expect(await problems()).toContain(`has its last answer in ${idOf(confirmed)}, which has no change record: put back changes/${confirmed}.yaml, for example from git`);
    deleted.clear();
    const record = await letGo({ targets: [notice] });
    deleted = new Set([`${confirmed}.yaml`, `${record}.yaml`]);
    expect(await problems()).toContain(`has its last answer in ${idOf(record)}, which has no change record: put it back, for example from git but not over another file`);
    expect(await problems()).not.toContain('changes/2026-12-2');
  });

  it('when it is lost and the claim was good, the message says until when it stays in doubt, and not to confirm it again', async () => {
    const record = await letGo({ targets: [notice] });
    deleted.add(`${record}.yaml`);
    code.set(price, { value: 'x' });
    expect(await problems()).toContain('Without it the claim stays in doubt until a person on the list of who can answer says that it is still true');
    expect(await problems()).not.toMatch(/inferred|confirm it again/);
  });

  it('is not before the first one that confirms a claim', async () => {
    expect(await operationOf(await confirm())).not.toHaveProperty('after');
  });

  it('when it is the last one and is lost, the message does not say how to be good again if the claim was left in doubt', async () => {
    await confirm();
    code.set(price, { value: 'x' });
    const record = await letGo({ targets: [price] });
    deleted.add(`${record}.yaml`);
    code.set(price, { value: 'sum' });
    expect((await shown()).status).toBe('in-doubt');
    const said = await problems();
    expect(said).toContain(`has its last answer in ${idOf(record)}, which has no change record: put it back, for example from git but not over another file. Without it the claim stays in doubt`);
    expect(said).not.toMatch(/inferred|If nobody has/);
  });

  it('is the one that a claim in no capability is put back as, by what comes after what and not by the names of the files', async () => {
    const [first, second] = [await confirm(), await letGo({ targets: [notice] })];
    await edit('change', first, 'recordedAt: 2026-12-26', 'recordedAt: 2026-12-28');
    await store.write('change', first.replace('12-26', '12-28'), await read('change', first));
    deleted.add(`${first}.yaml`);
    const all = await read('capability', pricing);
    await store.write('capability', pricing, all.slice(0, all.indexOf(`  - id: ${rule}`)) + all.slice(all.indexOf(`  - id: ${purpose}`)));
    expect(await problems()).toContain(`put it back there from git, as changes/${second}.yaml left it`);
  });
});

describe('what is refused, with nothing saved', () => {
  it.each<[string, Partial<UnlinkInput>, RegExp]>([
    ['no target', {}, /^nothing to let go of was given: .*Nothing was saved$/],
    ['a tie that the claim does not have, with one that it has', { targets: [notice, 'src/other.ts'] }, /^nothing was let go of clm-00000002\. Nothing was saved\nsrc\/other\.ts: the claim is not tied to it\nTo see what it is tied to: ctxdoc show order-pricing$/i],
    ['code given as a test', { tests: [notice] }, /^nothing was let go of clm-00000002\. Nothing was saved\nsrc\/notice\.ts#sendNotice: the claim is tied to it as code, and not as a test$/],
    ['a test given as code', { targets: [bulkTest] }, /takes 10 % off: the claim is tied to it as a test: give it with --test$/],
    ['the same target twice', { targets: [notice, notice] }, /src\/notice\.ts#sendNotice: is given twice$/],
    ['no reason', { reason: '' }, /^a reason is needed.*Nothing was saved$/],
    ['a reason of one space', { reason: ' ' }, /^a reason is needed.*Nothing was saved$/],
    ['a reason in which nothing is seen', { reason: '\u200B \u00A0' }, /^a reason is needed.*Nothing was saved$/],
    ['a reason of two lines', { reason: 'One.\nTwo.' }, /reason: has a line break \(U\+000A\) at character 5/],
    ['a reason with a control character', { reason: 'One\u001b[2K' }, /reason: has a control character \(U\+001B\)/],
    ['a claim that is not there', { claim: 'clm-0000000z', targets: [notice] }, /^claim clm-0000000z does not exist/],
    ['what is not the id of a claim', { claim: 'R1', targets: [notice] }, /^R1 is not a claim id/],
  ])('%s', async (_, change, words) => {
    expect(await refused(() => ask({ targets: change.tests === undefined && _ !== 'no target' ? [notice] : [], ...change }))).toMatch(words);
  });

  it('somebody who is not on the list, before anything of the command is said', async () => {
    for (const [who, words] of [[marta, 'Marta Example, the name in git config user.name, is not on the list'], [undefined, 'git has no name for you']] as const) {
      name = who;
      for (const change of [{ targets: [notice] }, { targets: ['src/other.ts'] }]) expect(await refused(() => ask(change))).toContain(words);
    }
  });

  it('a retired claim, saying so', async () => {
    for (const [kind, id] of [['capability', pricing], ['change', added]] as const) await edit(kind, id, 'status: inferred', 'status: retired');
    expect(await refused(() => ask({ targets: [notice] }))).toContain(`${rule} says retired, but no record that counts says who retired it`);
  });

  it('any claim while a change record cannot be read', async () => {
    await store.write('change', '2026-12-18-chg-0000000z', '');
    expect(await refused(() => ask({ targets: [notice] }))).toMatch(/^no name, owner or answer can be stored until this is mended\. Nothing was saved\nchanges\/2026-12-18-chg-0000000z\.yaml: is empty/);
  });

  it('refuses a reason with an e-mail before asking, without saving or repeating it', async () => {
    const message = await refused(() => ask({ targets: [notice], reason: 'Asked by ana@example.com.' }));
    expect(message).toContain('e-mail or something that looks like one in the reason. Nothing was saved');
    expect(message).not.toContain('ana@example.com');
  });
});

// Check 9.
describe('something that changes while the question is open', () => {
  const startAgain = 'Nothing was saved, because something is not as it was shown: start again';

  it.each<[string, () => unknown]>([
    ['the text of the claim', () => edit('capability', pricing, 'Five or more', 'Six or more')],
    ['the code that goes', () => code.set(notice, { value: 'once' })],
    ['the code of a tie that stays', () => code.set(whole, { value: '6' })],
    ['the code that was in doubt, which goes back', () => code.set(price, { value: 'sum' })],
    ['the code that was in doubt, which changes again', () => code.set(price, { value: 'y' })],
    ['the code that was in doubt, which is gone', () => code.delete(price)],
    ['a test', () => code.set(taxTest, { value: '1' })],
    ['a test that had changed, which changes again', () => code.set(bulkTest, { value: '7000' })],
    ['who can answer', async () => {
      const { name: file, text } = peopleRecord({ id: 'a3', list: [ada, marta, pedro], add: [marta], after: ['a2'], by: ada });
      await store.write('change', file, text);
    }],
    ['the name in git', () => { name = pedro; }],
    ['a tie made with link', () => linkClaim(context, { claim: rule, targets: ['src/new.ts'], actor: agent })],
    ['somebody else who lets go of the same', async () => { await letGo({ targets: [notice] }); }],
    ['somebody else who lets go of another', async () => { await letGo({ targets: [whole] }); }],
  ])('stops the answer, and it says to start again: %s', async (_, change) => {
    code.set(price, { value: 'x' });
    code.set(bulkTest, { value: '8000' });
    code.set('src/new.ts', { value: '1' });
    const question = await ask({ targets: [notice] });
    await change();
    expect(await refused(() => unlinkClaim(context, question))).toMatch(startAgain);
  });

  it('stops it when what is sent back is not what was asked', async () => {
    const question = await ask({ targets: [notice] });
    for (const sent of [
      { ...question, reason: ' ' },
      { ...question, name: pedro },
      { ...question, leaves: { inDoubt: false, noCode: true } },
      { ...question, goes: { ...question.goes, code: [] } },
      { ...question, stays: { ...question.stays, tests: [] } },
    ]) expect(await refused(() => unlinkClaim(context, sent))).toMatch(startAgain);
  });

  it('does not stop it when it is another claim, which stays', async () => {
    const question = await ask({ targets: [notice] });
    const other = await add('rule', 'The tax goes after the discount.');
    await unlinkClaim(context, question);
    expect((await readCapability(store, pricing)).claims.map(({ id }) => id)).toEqual([rule, purpose, other]);
  });
});

describe('two people who let go at once', () => {
  it('leave one record each time, and the other has to start again, twenty times', async () => {
    for (let round = 0; round < 20; round += 1) {
      code.set('src/new.ts', { value: '1' });
      await linkClaim(context, { claim: rule, targets: ['src/new.ts'], actor: agent });
      const records = (await store.list('change')).length;
      const each = await Promise.all(
        [ada, pedro].map(async (who) => {
          const its = { ...context, nameInGit: () => Promise.resolve(who) };
          return { its, question: await askToUnlink(its, asked({ targets: ['src/new.ts'] })) };
        }),
      );
      const ends = await Promise.allSettled(each.map(({ its, question }) => unlinkClaim(its, question)));
      const failed = ends.flatMap((end) => (end.status === 'rejected' ? [String(end.reason)] : []));
      expect(failed).toEqual([expect.stringContaining('start again')]);
      expect(await store.list('change')).toHaveLength(records + 1);
      expect(await lintStore(store)).toEqual([]);
    }
    expect((await claimNow()).anchors.map(({ target }) => target)).toEqual([price, notice, whole]);
  });
});
