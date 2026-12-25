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
  type Anchoring,
  type Store,
} from '../../src/index.js';

const pedro = { type: 'human', name: 'Pedro Example' } as const;
const quantity = 'src/pricing.ts#BULK_QUANTITY';
const price = 'src/pricing.ts#priceOrder';
const retry = 'src/notice.ts#sendNotice';

let store: Store;
/** The code: what each target holds now. A target that is not here is not found. */
let code: Map<string, string>;
let unreadable: Map<string, Error>;

const anchoring: Anchoring = {
  resolveTest: ({ title }) => Promise.reject(new Error(`no test is looked for, and ${title} was`)),
  resolve({ path, symbol }) {
    const target = `${path}#${symbol}`;
    const failure = unreadable.get(target);
    if (failure !== undefined) return Promise.reject(failure);
    const text = code.get(target);
    return Promise.resolve(
      text === undefined
        ? { ok: false, problem: `${path} has nothing named ${symbol}` }
        : { ok: true, fingerprint: `v1:${text}`, lang: 'typescript', pieces: [{ kind: 'function', line: 1 }] },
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
  code = new Map([[quantity, '5'], [price, 'sum'], [retry, 'twice']]);
  unreadable = new Map();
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

const bulkToReview = (target: string, problem: string): object => ({
  capability: 'order-pricing',
  claim: ids.bulk,
  text: texts.bulk,
  code: [{ target, problem }],
});

describe('checkClaims', () => {
  it('finds nothing to review while the code is as it was linked, and counts only the claims tied to code', async () => {
    expect(await checkClaims({ store, anchoring })).toEqual({ checked: 3, toReview: [] });
  });

  it('names the claim whose code changed and only the piece that did', async () => {
    code.set(quantity, '6');
    expect(await checkClaims({ store, anchoring })).toEqual({
      checked: 3,
      toReview: [bulkToReview(quantity, 'has changed since it was linked')],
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

  it('names the claim whose code is not found any more, and checks the others all the same', async () => {
    code.delete(quantity);
    code.set(retry, 'three times');
    const { toReview } = await checkClaims({ store, anchoring });
    expect(toReview.map(({ claim }) => claim)).toEqual([ids.retry, ids.bulk]);
    expect(toReview[1]).toEqual(bulkToReview(quantity, 'src/pricing.ts has nothing named BULK_QUANTITY'));
  });

  it('names the claim whose code cannot be read, and checks the others all the same', async () => {
    unreadable.set(retry, new CommandError('EACCES: permission denied'));
    code.set(quantity, '6');
    const { toReview } = await checkClaims({ store, anchoring });
    expect(toReview).toEqual([
      {
        capability: 'customer-notice',
        claim: ids.retry,
        text: texts.retry,
        code: [{ target: retry, problem: 'EACCES: permission denied' }],
      },
      bulkToReview(quantity, 'has changed since it was linked'),
    ]);
  });

  it('does not take a bug for code that cannot be read', async () => {
    unreadable.set(retry, new TypeError('a bug'));
    await expect(checkClaims({ store, anchoring })).rejects.toThrow(TypeError);
  });

  it.each(['signature', 'file'])('does not say that an anchor of mode %s, which it cannot compare, is as it was', async (mode) => {
    const text = (await store.read('capability', 'customer-notice')) ?? '';
    await store.write('capability', 'customer-notice', text.replace('mode: body', `mode: ${mode}`));
    const { toReview } = await checkClaims({ store, anchoring });
    expect(toReview.map(({ code: pieces }) => pieces)).toEqual([
      [{ target: retry, problem: `cannot be checked: its mode is ${mode}, and only body can be compared` }],
    ]);
  });

  it('does not say that an anchor without a symbol, which it cannot compare, is as it was', async () => {
    const text = (await store.read('capability', 'customer-notice')) ?? '';
    expect(text).toContain(retry);
    await store.write('capability', 'customer-notice', text.replace(retry, 'src/notice.ts'));
    const { toReview } = await checkClaims({ store, anchoring });
    expect(toReview.map(({ code: pieces }) => pieces)).toEqual([
      [{ target: 'src/notice.ts', problem: 'cannot be checked: it names no symbol' }],
    ]);
  });

  it('writes nothing', async () => {
    code.set(quantity, '6');
    code.delete(retry);
    const readOnly: Store = { ...store, write: () => Promise.reject(new Error('check wrote to the store')) };
    expect((await checkClaims({ store: readOnly, anchoring })).toReview).toHaveLength(2);
  });

  it('refuses a store with a capability that cannot be read, instead of leaving its claims out', async () => {
    await store.write('capability', 'customer-notice', 'contextdoc: 1\n');
    await expect(checkClaims({ store, anchoring })).rejects.toThrow('capabilities/customer-notice.yaml cannot be read');
  });
});
