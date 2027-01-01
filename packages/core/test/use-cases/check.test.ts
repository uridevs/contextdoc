import { asShown } from '../as-shown.js';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  checkClaims,
  createMemoryStore,
  encodeId,
  initStore,
  linkClaim,
  readCapability,
  type Anchoring,
  type Store,
  type Unresolved,
} from '../../src/index.js';

const pedro = { type: 'human', name: 'Pedro Example' } as const;
const quantity = 'src/pricing.ts#BULK_QUANTITY';
const price = 'src/pricing.ts#priceOrder';
const retry = 'src/notice.ts#sendNotice';
const bulkTest = 'test/pricing.test.ts#takes 10 % off: order #2';
const euroTest = 'test/pricing.test.ts#is in euros';

let store: Store;
/** The code: what each target holds now. A target that is not here is not found. */
let code: Map<string, string>;
let unreadable: Map<string, Error>;
/** The targets that are there and give no value, with what is said of each one. */
let refused: Map<string, string>;
/** The targets whose name is there, for something that a claim cannot be tied to. */
let anotherThing: Set<string>;
/** The rules that this version can make a value with, the newest one first. */
let rulesKnown: string[];

const notCompared = (rules: string): string => `cannot be compared: this version does not have the rules ${rules}`;
/** What is found, with its value under the rules that are asked for, or under the newest ones. */
const found = <T extends object>(text: string, rules = rulesKnown[0] ?? '', more: T): ({ ok: true; fingerprint: string } & T) | Unresolved =>
  rulesKnown.includes(rules) ? { ok: true, fingerprint: `${rules}:${text}`, ...more } : { ok: false, reason: 'cannot-be-compared', problem: notCompared(rules) };
/** Why there is no value for a target. The words of one that is not there are for who writes it. */
const notFound = (target: string): Unresolved => {
  if (anotherThing.has(target)) return { ok: false, reason: 'cannot-be-tied', problem: `write ${target} well` };
  const problem = refused.get(target);
  return problem === undefined ? { ok: false, reason: 'not-there', problem: `write ${target} well` } : { ok: false, reason: 'cannot-be-read', problem };
};

const anchoring: Anchoring = {
  resolve({ path, symbol }, rules) {
    const target = `${path}#${symbol}`;
    const failure = unreadable.get(target);
    if (failure !== undefined) return Promise.reject(failure);
    const text = code.get(target);
    return Promise.resolve(
      text === undefined
        ? notFound(`${path}#${symbol}`)
        : found(text, rules, { pieces: [{ kind: 'function', line: 1 }] }),
    );
  },
  resolveSignature({ path, symbol }, rules) {
    const text = code.get(`the signature of ${path}#${symbol}`);
    return Promise.resolve(
      text === undefined
        ? notFound(`${path}#${symbol}`)
        : found(text, rules, { pieces: [{ kind: 'function', line: 1 }], leavesOut: true, returnsNotWritten: [] }),
    );
  },
  resolveFile(path, rules) {
    const text = code.get(path);
    return Promise.resolve(
      text === undefined ? notFound(path) : found(text, rules, {}),
    );
  },
  resolveTest({ path, title }, rules) {
    const failure = unreadable.get(`${path}#${title}`);
    if (failure !== undefined) return Promise.reject(failure);
    const text = code.get(`${path}#${title}`);
    return Promise.resolve(
      text === undefined
        ? notFound(`${path}#${title}`)
        : found(text, rules, { pieces: [{ kind: 'test', line: 1 }] }),
    );
  },
};

const texts = {
  bulk: 'Five or more copies of one title get 10% off that title.',
  tax: 'The tax is applied after the discount.',
  retry: 'A failed notice is sent again twice.',
};
/** The id each claim got, by its key in texts. */
let ids: Record<keyof typeof texts, string>;

beforeEach(async () => {
  let next = 0;
  const context = {
    store: createMemoryStore(),
    ids: {
      next(prefix: 'clm' | 'chg') {
        next += 1;
        return encodeId(prefix, [0, 0, 0, 0, next]);
      },
    },
    clock: { now: () => new Date('2026-12-18T09:30:00Z') },
    anchoring,
  };
  store = context.store;
  code = new Map([[quantity, '5'], [price, 'sum'], [retry, 'twice'], [bulkTest, '9000'], [euroTest, 'EUR']]);
  unreadable = new Map();
  refused = new Map();
  anotherThing = new Set();
  rulesKnown = ['v1'];
  await initStore(store, { project: 'sample-app' });
  for (const id of ['order-pricing', 'customer-notice']) {
    await addCapability(store, { id, title: id, summary: 'One thing.', owners: [], paths: [] });
  }
  const add = async (capability: string, text: string, targets: string[]): Promise<string> => {
    const { claim } = await addClaim(context, {
      capability,
      kind: 'rule',
      audience: 'both',
      text,
      sources: [{ type: 'ticket', ref: 'SHOP-12' }],
      alternatives: [],
      actor: pedro,
      atCommit: '0123456789abcdef0123456789abcdef01234567',
    });
    if (targets.length > 0) await linkClaim(context, { claim: claim.id, targets, actor: pedro });
    return claim.id;
  };
  ids = {
    bulk: await add('order-pricing', texts.bulk, [price, quantity]),
    tax: await add('order-pricing', texts.tax, [price]),
    retry: await add('customer-notice', texts.retry, [retry]),
  };
  await add('order-pricing', 'Prices are in euros.', []);
});

const codeGone = 'the code is no longer there';
const nameLeft =
  'the file still has something with that name, but not something that a claim can be tied to: the code that was tied may be another thing now, or gone';
const testGone = 'the test is no longer there';
const pieceChanged = 'has changed since it was linked (the whole piece counts)';
// This store has no list of who can answer, and that comes before any answer.
const whatToDo = 'somebody has to be able to answer first. Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start';
const bulkToReview = (target: string, problem: string, inDoubt = true): object => ({
  capability: 'order-pricing',
  claim: ids.bulk,
  text: texts.bulk,
  status: inDoubt ? 'in-doubt' : 'not-checked',
  records: [],
  code: [{ target, problem, inDoubt }],
  tests: [],
  ...(inDoubt && { whatToDo }),
});

describe('checkClaims', () => {
  it('finds nothing to review while the code is as it was linked, and counts only the claims tied to code', async () => {
    expect(asShown(await checkClaims({ store, anchoring }))).toEqual({ checked: 3, toReview: [], problems: [], notRead: [] });
  });

  it('names the claim whose code changed and only the piece that did', async () => {
    code.set(quantity, '6');
    expect(asShown(await checkClaims({ store, anchoring }))).toEqual({
      checked: 3,
      toReview: [bulkToReview(quantity, pieceChanged)],
      problems: [],
      notRead: [],
    });
  });

  it('names every piece of a claim that changed, not only the first', async () => {
    code.set(price, 'another sum');
    code.set(quantity, '6');
    const { toReview } = await checkClaims({ store, anchoring });
    const pieces = toReview.find(({ claim }) => claim === ids.bulk)?.code ?? [];
    expect(pieces.map(({ target }) => target).sort()).toEqual([quantity, price]);
  });

  it('names every claim tied to code that changed, capability by capability', async () => {
    code.set(price, 'another sum');
    code.set(retry, 'three times');
    const { toReview } = await checkClaims({ store, anchoring });
    expect(toReview.map(({ capability, claim }) => [capability, claim])).toEqual([
      ['customer-notice', ids.retry],
      ['order-pricing', ids.bulk],
      ['order-pricing', ids.tax],
    ]);
  });

  it('says that the code of a claim is no longer there, with none of the words for who ties, and checks the others all the same', async () => {
    code.delete(quantity);
    code.set(retry, 'three times');
    const { toReview } = await checkClaims({ store, anchoring });
    expect(toReview.map(({ claim }) => claim)).toEqual([ids.retry, ids.bulk]);
    expect(asShown(toReview[1])).toEqual(bulkToReview(quantity, codeGone));
  });

  it('names the claim whose code cannot be read, and checks the others all the same', async () => {
    unreadable.set(retry, new CommandError('EACCES: permission denied'));
    code.set(quantity, '6');
    const { toReview } = await checkClaims({ store, anchoring });
    expect(asShown(toReview)).toEqual([
      {
        capability: 'customer-notice',
        claim: ids.retry,
        text: texts.retry,
        status: 'not-checked',
        records: [],
        code: [{ target: retry, problem: 'EACCES: permission denied', inDoubt: false }],
        tests: [],
      },
      bulkToReview(quantity, pieceChanged),
    ]);
  });

  it('says what happens to code that is there and gives no value, and neither that it is gone nor that it changed', async () => {
    code.delete(quantity);
    refused.set(quantity, 'BULK_QUANTITY is a constant that is not exported');
    expect(asShown(await checkClaims({ store, anchoring })).toReview).toEqual([bulkToReview(quantity, 'BULK_QUANTITY is a constant that is not exported', false)]);
  });

  it('chooses its words by the reason, and never by what the sentence says', async () => {
    code.delete(quantity);
    refused.set(quantity, 'there is no file, and nothing is there');
    expect(asShown(await checkClaims({ store, anchoring })).toReview).toEqual([bulkToReview(quantity, 'there is no file, and nothing is there', false)]);
  });

  it('says that the name is there for something else, with none of the words for who ties, and not that the code is gone', async () => {
    code.delete(quantity);
    anotherThing.add(quantity);
    expect(asShown(await checkClaims({ store, anchoring })).toReview).toEqual([bulkToReview(quantity, nameLeft)]);
  });

  it('does not take a bug for code that cannot be read', async () => {
    unreadable.set(retry, new TypeError('a bug'));
    await expect(checkClaims({ store, anchoring })).rejects.toThrow(TypeError);
  });

  it('names a capability with an anchor whose target is not of its mode, instead of saying that it is as it was', async () => {
    const text = (await store.read('capability', 'customer-notice')) ?? '';
    expect(text).toContain(retry);
    await store.write('capability', 'customer-notice', text.replace(retry, 'src/notice.ts'));
    const file = 'capabilities/customer-notice.yaml';
    expect(asShown(await checkClaims({ store, anchoring }))).toEqual({
      checked: 2,
      toReview: [],
      problems: [
        { file, problem: 'claims[0].anchors[0].target: must be <path>#<symbol> when its mode is body' },
        { file, problem: 'cannot be read as a capability: correct that, or put it back from git as it was, or take it out of capabilities/ if it never was one' },
      ],
      notRead: [file],
    });
  });

  it('writes nothing', async () => {
    code.set(quantity, '6');
    code.delete(retry);
    const readOnly: Store = { ...store, write: () => Promise.reject(new Error('check wrote to the store')) };
    expect((await checkClaims({ store: readOnly, anchoring })).toReview).toHaveLength(2);
  });

  it('refuses a store whose change records cannot be reached, instead of saying that all is well', async () => {
    const refusal = new CommandError('changes/ is a symbolic link that leads nowhere');
    const notReached: Store = { ...store, files: (kind) => (kind === 'change' ? Promise.reject(refusal) : store.files(kind)) };
    await expect(checkClaims({ store: notReached, anchoring })).rejects.toBe(refusal);
  });

  it('names a capability that cannot be read, and checks the claims of the others all the same', async () => {
    await store.write('capability', 'customer-notice', 'contextdoc: 1\n');
    code.set(quantity, '6');
    const { checked, toReview, problems, notRead } = await checkClaims({ store, anchoring });
    expect(asShown({ checked, toReview, notRead })).toEqual({
      checked: 2,
      toReview: [bulkToReview(quantity, pieceChanged)],
      notRead: ['capabilities/customer-notice.yaml'],
    });
    expect(problems).toContainEqual({ file: 'capabilities/customer-notice.yaml', problem: 'title: Invalid input: expected string, received undefined' });
  });
});

describe('checkClaims with tests', () => {
  const testChanged = 'the test, or something around it in its file, has changed since it was linked';
  let euros: string;

  // The bulk rule has code and a test, and the one about euros has only a test.
  beforeEach(async () => {
    const { claims } = await readCapability(store, 'order-pricing');
    euros = claims.find(({ text }) => text === 'Prices are in euros.')?.id ?? '';
    const link = (claim: string, target: string, second: number): Promise<unknown> =>
      linkClaim(
        {
          store,
          anchoring,
          // The ones before came from another counter.
          ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 1, second]) },
          clock: { now: () => new Date('2026-12-18T09:30:00Z') },
        },
        { claim, targets: [], tests: [{ target, strength: 'asserts-real' }], actor: pedro },
      );
    await link(ids.bulk, bulkTest, 1);
    await link(euros, euroTest, 2);
  });

  const review = async (): Promise<object[]> =>
    (await checkClaims({ store, anchoring })).toReview.map(({ claim, code: pieces, tests }) => ({ claim, code: pieces, tests }));

  it('counts a claim that has tests and no code', async () => {
    expect(asShown(await checkClaims({ store, anchoring }))).toEqual({ checked: 4, toReview: [], problems: [], notRead: [] });
  });

  it('says that it is the test that changed, and not the code', async () => {
    code.set(bulkTest, '8000');
    expect(await review()).toEqual([
      { claim: ids.bulk, code: [], tests: [{ target: bulkTest, problem: `${testChanged}, and not the code` }] },
    ]);
  });

  it('says nothing of the test when only the code changed', async () => {
    code.set(quantity, '6');
    expect(await review()).toEqual([
      { claim: ids.bulk, code: [{ target: quantity, problem: pieceChanged, inDoubt: true }], tests: [] },
    ]);
  });

  it('names the code and the test apart when both changed, and does not say that the code is as it was', async () => {
    code.set(quantity, '6');
    code.set(bulkTest, '8000');
    expect(await review()).toEqual([
      {
        claim: ids.bulk,
        code: [{ target: quantity, problem: pieceChanged, inDoubt: true }],
        tests: [{ target: bulkTest, problem: testChanged }],
      },
    ]);
  });

  it('reviews a claim with only a test, and says nothing of a code it does not have', async () => {
    code.set(euroTest, 'USD');
    expect(await review()).toEqual([{ claim: euros, code: [], tests: [{ target: euroTest, problem: testChanged }] }]);
  });

  it('says that a test is no longer there, or why it cannot be read', async () => {
    code.delete(bulkTest);
    unreadable.set(euroTest, new CommandError('EACCES: permission denied'));
    expect(await review()).toEqual([
      {
        claim: ids.bulk,
        code: [],
        tests: [{ target: bulkTest, problem: testGone }],
      },
      { claim: euros, code: [], tests: [{ target: euroTest, problem: 'EACCES: permission denied' }] },
    ]);
  });

  it('does not say that a test without a title, which it cannot compare, is as it was', async () => {
    const text = (await store.read('capability', 'order-pricing')) ?? '';
    expect(text).toContain(euroTest);
    await store.write('capability', 'order-pricing', text.replace(euroTest, 'test/pricing.test.ts'));
    expect(await review()).toEqual([
      { claim: euros, code: [], tests: [{ target: 'test/pricing.test.ts', problem: 'cannot be checked: it names no test' }] },
    ]);
  });
});

describe('checkClaims with a signature and a whole file', () => {
  const signatureOfPrice = `the signature of ${price}`;
  const link = (claim: string, targets: string[], second: number, more: object = {}): Promise<unknown> =>
    linkClaim(
      {
        store,
        anchoring,
        ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 1, second]) },
        clock: { now: () => new Date('2026-12-18T09:30:00Z') },
      },
      { claim, targets, actor: pedro, ...more },
    );
  let euros: string;

  // The rule about euros has the signature of the price, the whole file and a test.
  beforeEach(async () => {
    const { claims } = await readCapability(store, 'order-pricing');
    euros = claims.find(({ text }) => text === 'Prices are in euros.')?.id ?? '';
    code.set(signatureOfPrice, '(lines)').set('src/pricing.ts', 'all of it');
    await link(euros, [price], 1, { signature: true });
  });

  const review = async (claim: string): Promise<object | undefined> => {
    const found = (await checkClaims({ store, anchoring })).toReview.find((one) => one.claim === claim);
    return found && { code: found.code, tests: found.tests };
  };

  it('says nothing of a claim tied to a signature when only the inside changes', async () => {
    code.set(price, 'another sum');
    expect(await review(euros)).toBeUndefined();
    expect(await review(ids.tax)).toEqual({ code: [{ target: price, problem: pieceChanged, inDoubt: true }], tests: [] });
  });

  it('says that it was the signature', async () => {
    code.set(signatureOfPrice, '(lines, coupon)');
    expect(await review(euros)).toEqual({ code: [{ target: price, problem: 'its signature has changed since it was linked', inDoubt: true }], tests: [] });
    expect(await review(ids.tax)).toBeUndefined();
  });

  it('says that it was the file', async () => {
    await link(ids.tax, ['src/pricing.ts'], 2);
    expect(await review(ids.tax)).toBeUndefined();
    code.set('src/pricing.ts', 'something else');
    expect(await review(ids.tax)).toEqual({
      code: [{ target: 'src/pricing.ts', problem: 'something in the file has changed since it was linked', inDoubt: true }],
      tests: [],
    });
  });

  it('says the same of a signature and of a whole file', async () => {
    await link(ids.tax, ['src/pricing.ts'], 2);
    code.delete(signatureOfPrice);
    code.delete('src/pricing.ts');
    expect(await review(euros)).toEqual({ code: [{ target: price, problem: codeGone, inDoubt: true }], tests: [] });
    expect(await review(ids.tax)).toEqual({ code: [{ target: 'src/pricing.ts', problem: codeGone, inDoubt: true }], tests: [] });
  });

  it('does not say that the code is as it was when only its signature is known to be', async () => {
    await link(euros, [], 2, { tests: [{ target: euroTest, strength: 'asserts-real' }] });
    code.set(euroTest, 'USD');
    expect(await review(euros)).toEqual({
      code: [],
      tests: [
        {
          target: euroTest,
          problem: 'the test, or something around it in its file, has changed since it was linked, and not the signature of the code',
        },
      ],
    });
  });
});

describe('checkClaims with values made with other rules', () => {
  const all = 'src/pricing.ts';
  const signatureOfPrice = `the signature of ${price}`;

  // The rule about tax has the whole piece, a signature, a file and a test: every way to be tied.
  beforeEach(async () => {
    code.set(signatureOfPrice, '(lines)').set(quantity, '5').set(all, 'all of it').set(`the signature of ${quantity}`, 'is 5');
    let next = 0;
    const context = {
      store,
      anchoring,
      ids: { next: (prefix: 'clm' | 'chg') => encodeId(prefix, [0, 0, 0, 1, (next += 1)]) },
      clock: { now: () => new Date('2026-12-18T09:30:00Z') },
    };
    await linkClaim(context, { claim: ids.tax, targets: [quantity], signature: true, actor: pedro });
    await linkClaim(context, { claim: ids.tax, targets: [all], tests: [{ target: bulkTest, strength: 'asserts-real' }], actor: pedro });
  });

  const reviewOfTax = async (): Promise<object | undefined> => {
    const one = (await checkClaims({ store, anchoring })).toReview.find(({ claim }) => claim === ids.tax);
    return one && { code: one.code, tests: one.tests };
  };

  it('compares each one under its own rules, also when there are newer ones', async () => {
    rulesKnown = ['v2', 'v1'];
    expect(asShown(await checkClaims({ store, anchoring })).toReview).toEqual([]);
    code.set(price, 'another sum');
    expect(await reviewOfTax()).toEqual({ code: [{ target: price, problem: pieceChanged, inDoubt: true }], tests: [] });
  });

  it('never says that it changed, nor that there is nothing to review, when the rules are not known', async () => {
    rulesKnown = ['v2'];
    const problem = notCompared('v1');
    expect(await reviewOfTax()).toEqual({
      code: [price, quantity, all].map((target) => ({ target, problem, inDoubt: false })),
      tests: [{ target: bulkTest, problem }],
    });
  });
});
