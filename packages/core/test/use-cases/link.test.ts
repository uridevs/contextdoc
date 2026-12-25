import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  createMemoryStore,
  encodeId,
  initStore,
  linkClaim,
  lintStore,
  readCapability,
  storeKinds,
  type AddClaimInput,
  type AnchorPiece,
  type Anchoring,
  type IdSource,
  type Store,
} from '../../src/index.js';

const pedro = { type: 'human', name: 'Pedro Example' } as const;
const juan = { type: 'human', name: 'Juan Example' } as const;
const atCommit = '0123456789abcdef0123456789abcdef01234567';

const bulkRule: AddClaimInput = {
  capability: 'order-pricing',
  kind: 'rule',
  audience: 'both',
  text: 'Five or more copies of one title get 10% off that title.',
  sources: [{ type: 'ticket', ref: 'SHOP-12' }],
  alternatives: [],
  actor: juan,
  atCommit,
};

let store: Store;
let ids: IdSource;
/** What the anchoring was asked for, in order. */
let asked: string[];

const code = new Set(['src/pricing.ts#priceOrder', 'src/pricing.ts#BULK_QUANTITY', 'src/cart.ts#Cart.#total']);
const piecesOf = (symbol: string): AnchorPiece[] => [{ kind: 'function', line: symbol.length }];
const anchoring: Anchoring = {
  resolveTest: ({ title }) => Promise.reject(new Error(`no test is looked for, and ${title} was`)),
  resolve({ path, symbol }) {
    const target = `${path}#${symbol}`;
    asked.push(target);
    return Promise.resolve(
      code.has(target)
        ? { ok: true, fingerprint: `v1:${symbol}`, lang: 'typescript', pieces: piecesOf(symbol) }
        : { ok: false, problem: `${path} has nothing named ${symbol}` },
    );
  },
};
const anchorOf = (path: string, symbol: string): object => ({
  target: `${path}#${symbol}`,
  mode: 'body',
  fingerprint: `v1:${symbol}`,
  lang: 'typescript',
});

const at = (time: string): { store: Store; ids: IdSource; anchoring: Anchoring; clock: { now: () => Date } } => ({
  store,
  ids,
  anchoring,
  clock: { now: () => new Date(time) },
});

beforeEach(async () => {
  let next = 0;
  ids = {
    next(prefix) {
      next += 1;
      return encodeId(prefix, [0, 0, 0, 0, next]);
    },
  };
  asked = [];
  store = createMemoryStore();
  await initStore(store, { project: 'sample-app' });
  for (const id of ['customer-notice', 'order-pricing']) {
    await addCapability(store, { id, title: id, summary: 'One thing.', owners: [], paths: [] });
  }
  // Its record is chg-00000001 and its id clm-00000002.
  await addClaim(at('2026-12-17T10:00:00Z'), bulkRule);
  await addClaim(at('2026-12-17T10:00:00Z'), { ...bulkRule, text: 'The tax is applied after the discount.' });
});

async function everything(): Promise<string[]> {
  const documents: string[] = [];
  for (const kind of storeKinds) {
    for (const id of await store.list(kind)) documents.push(`${kind} ${id}\n${(await store.read(kind, id)) ?? ''}`);
  }
  return documents;
}

/** The error of a link that must leave the store exactly as it was. */
async function refusal(claim: string, targets: string[]): Promise<CommandError> {
  const before = await everything();
  try {
    await linkClaim(at('2026-12-18T09:30:00Z'), { claim, targets, actor: pedro });
  } catch (error) {
    expect(await everything()).toEqual(before);
    if (error instanceof CommandError) return error;
    throw error;
  }
  throw new Error('expected a CommandError');
}

describe('linkClaim', () => {
  it('adds an anchor to the claim for each target, and leaves the rest of the claim as it was', async () => {
    const before = await readCapability(store, 'order-pricing');
    const linked = await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: ['src/pricing.ts#priceOrder', 'src/pricing.ts#BULK_QUANTITY'],
      actor: pedro,
    });

    const [first, second] = before.claims;
    expect(linked.capability).toBe('order-pricing');
    expect((await readCapability(store, 'order-pricing')).claims).toEqual([
      { ...first, anchors: [anchorOf('src/pricing.ts', 'priceOrder'), anchorOf('src/pricing.ts', 'BULK_QUANTITY')] },
      second,
    ]);
    expect(await lintStore(store)).toEqual([]);
  });

  it('writes a change record that says who linked it and when', async () => {
    const { changeRecord } = await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: ['src/pricing.ts#priceOrder'],
      actor: pedro,
    });

    expect(changeRecord).toEqual({
      contextdoc: 1,
      id: 'chg-00000005',
      origin: 'manual',
      actor: pedro,
      intent: 'Link clm-00000002 of order-pricing to its code by hand.',
      decisions: [],
      rules: [],
      refs: { commits: [] },
      files: [],
      delta: [
        {
          op: 'link',
          claim: 'clm-00000002',
          anchors: [anchorOf('src/pricing.ts', 'priceOrder')],
          recordedAt: '2026-12-18T09:30:00Z',
        },
      ],
      status: 'applied',
    });
    expect(await store.read('change', '2026-12-18-chg-00000005')).toContain('name: Pedro Example\n');
  });

  it('gives back what each target stands for, which is not kept in the store', async () => {
    const { links } = await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: ['src/pricing.ts#priceOrder', 'src/pricing.ts#BULK_QUANTITY'],
      actor: pedro,
    });

    expect(links).toEqual([
      { target: 'src/pricing.ts#priceOrder', pieces: [{ kind: 'function', line: 10 }] },
      { target: 'src/pricing.ts#BULK_QUANTITY', pieces: [{ kind: 'function', line: 13 }] },
    ]);
    expect((await everything()).join('\n')).not.toMatch(/pieces|kind: function/);
  });

  it('keeps the anchors the claim already had', async () => {
    for (const symbol of ['priceOrder', 'BULK_QUANTITY']) {
      await linkClaim(at('2026-12-18T09:30:00Z'), {
        claim: 'clm-00000002',
        targets: [`src/pricing.ts#${symbol}`],
        actor: pedro,
      });
    }
    const [claim] = (await readCapability(store, 'order-pricing')).claims;
    expect(claim?.anchors.map(({ target }) => target)).toEqual([
      'src/pricing.ts#priceOrder',
      'src/pricing.ts#BULK_QUANTITY',
    ]);
  });

  it('writes the record before the capability, so no anchor is ever without its record', async () => {
    const written: string[] = [];
    const watched: Store = {
      ...store,
      write: (kind, id, text) => {
        written.push(kind);
        return store.write(kind, id, text);
      },
    };
    await linkClaim(
      { ...at('2026-12-18T09:30:00Z'), store: watched },
      { claim: 'clm-00000002', targets: ['src/pricing.ts#priceOrder'], actor: pedro },
    );
    expect(written).toEqual(['change', 'capability']);
  });

  it('takes a private method, whose name has a # too', async () => {
    await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: ['src/cart.ts#Cart.#total'],
      actor: pedro,
    });
    expect(asked).toEqual(['src/cart.ts#Cart.#total']);
  });
});

describe('linkClaim refuses, and writes nothing', () => {
  it('code that is not there, naming every target that failed and not only the first', async () => {
    const error = await refusal('clm-00000002', [
      'src/pricing.ts#priceOrders',
      'src/pricing.ts#priceOrder',
      'src/pricing.ts#BULK',
    ]);
    expect(error.message).toBe('clm-00000002 was not linked');
    expect(error.problems).toEqual([
      'src/pricing.ts has nothing named priceOrders',
      'src/pricing.ts has nothing named BULK',
    ]);
  });

  it.each(['src/pricing.ts', 'src/pricing.ts#', '#priceOrder'])(
    'a target that is not a path and a symbol: %s',
    async (target) => {
      const error = await refusal('clm-00000002', [target]);
      expect(error.problems).toEqual([`${target}: must be <path>#<symbol>, for example src/pricing.ts#priceOrder`]);
      expect(asked).toEqual([]);
    },
  );

  it.each(['../secret.ts#key', '/etc/code.ts#key', 'C:/code.ts#key', 'src\\pricing.ts#priceOrder'])(
    'a path that leaves the repository or is not written with forward slashes, before looking for it: %s',
    async (target) => {
      const error = await refusal('clm-00000002', [target]);
      expect(error.problems).toEqual([`${target}: must be relative to the repository root and use forward slashes`]);
      expect(asked).toEqual([]);
    },
  );

  it('a target the claim is already linked to, so its fingerprint is not replaced unnoticed', async () => {
    await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: ['src/pricing.ts#priceOrder'],
      actor: pedro,
    });
    const error = await refusal('clm-00000002', ['src/pricing.ts#BULK_QUANTITY', 'src/pricing.ts#priceOrder']);
    expect(error.problems).toEqual(['src/pricing.ts#priceOrder: the claim is already linked to it']);
  });

  it('a target given twice', async () => {
    const error = await refusal('clm-00000002', ['src/pricing.ts#priceOrder', 'src/pricing.ts#priceOrder']);
    expect(error.problems).toEqual(['src/pricing.ts#priceOrder: is given twice']);
  });

  it('no target at all', async () => {
    expect((await refusal('clm-00000002', [])).message).toBe('a link needs at least one target');
  });

  it('a claim that does not exist', async () => {
    const error = await refusal('clm-zzzzzzzz', ['src/pricing.ts#priceOrder']);
    expect(error.message).toBe('claim clm-zzzzzzzz does not exist in any capability');
  });

  it('something that is not the id of a claim', async () => {
    const error = await refusal('R1', ['src/pricing.ts#priceOrder']);
    expect(error.message).toBe('R1 is not a claim id');
    expect(error.problems).toEqual(['must be clm- and 8 characters of lowercase Crockford base32']);
  });

  it('a claim id that two capabilities use, which lint reports', async () => {
    const text = (await store.read('capability', 'order-pricing')) ?? '';
    await store.write('capability', 'copied', text.replace('id: order-pricing', 'id: copied'));
    const error = await refusal('clm-00000002', ['src/pricing.ts#priceOrder']);
    expect(error.message).toBe('claim clm-00000002 is in more than one place (copied, order-pricing): run ctxdoc lint');
  });
});
