import { beforeEach, describe, expect, it } from 'vitest';
import {
  addCapability,
  addClaim,
  createMemoryStore,
  encodeId,
  initStore,
  linkClaim,
  readCapability,
  renderStoreViews,
  type AddClaimInput,
  type Anchoring,
  type LinkContext,
  type Store,
} from '../../src/index.js';

// ADR-0024, "Two people at once": the whole change, from its first read of the store to its last write,
// happens with nobody else in between.

const ada = { type: 'human', name: 'Ada Lovelace' } as const;
const rule: AddClaimInput = {
  capability: 'order-pricing',
  kind: 'rule',
  audience: 'both',
  text: 'Five or more copies of one title get 10% off that title.',
  sources: [{ type: 'ticket', ref: 'SHOP-12' }],
  alternatives: [],
  actor: ada,
  atCommit: '0123456789abcdef0123456789abcdef01234567',
};
const pricing = { id: 'order-pricing', title: 'Order pricing', summary: 'The price of an order.', owners: [], paths: [] };

let store: Store;
/** What was asked of the store and of the code, in order. What is asked with nobody else in between starts with "alone:". */
let asked: string[];
let context: LinkContext;

/** The same store, which writes down what it is asked for. */
function watched(inner: Store): Store {
  let alone = false;
  const note = (what: string): void => {
    asked.push(alone ? `alone: ${what}` : what);
  };
  return {
    list: (kind) => {
      note(`list ${kind}`);
      return inner.list(kind);
    },
    files: (kind) => {
      note(`files ${kind}`);
      return inner.files(kind);
    },
    read: (kind, id) => {
      note(`read ${kind}`);
      return inner.read(kind, id);
    },
    write: (kind, id, text) => {
      note(`write ${kind}`);
      return inner.write(kind, id, text);
    },
    assertFolders: () => inner.assertFolders(),
    exclusively: (change) =>
      inner.exclusively(() => {
        alone = true;
        return change().finally(() => {
          alone = false;
        });
      }),
  };
}

beforeEach(() => {
  let next = 0;
  asked = [];
  store = createMemoryStore();
  const found = (target: string): Promise<{ ok: true; fingerprint: string; pieces: [] }> => {
    asked.push(`code ${target}`);
    return Promise.resolve({ ok: true, fingerprint: `v1:${target}`, pieces: [] });
  };
  const anchoring: Anchoring = {
    resolve: ({ symbol }) => found(symbol),
    resolveSignature: () => Promise.reject(new Error('no signature is asked for')),
    resolveFile: (path) => found(path),
    resolveTest: ({ title }) => found(title),
  };
  context = {
    store,
    anchoring,
    clock: { now: () => new Date('2026-12-26T10:00:00Z') },
    ids: {
      next: (prefix) => {
        next += 1;
        return encodeId(prefix, [0, 0, 0, 0, next]);
      },
    },
  };
});

describe('a change of the store', () => {
  it('is made with nobody else in between, from its first read to its last write', async () => {
    const watching = watched(store);
    await initStore(watching, { project: 'sample-app' });
    await addCapability(watching, pricing);
    await addClaim({ ...context, store: watching }, rule);
    await renderStoreViews({ store: watching });
    await renderStoreViews({ store: watching }, 'order-pricing');

    expect(asked.filter((what) => what.includes('write'))).toHaveLength(8);
    expect(asked.filter((what) => !what.startsWith('alone: '))).toEqual([]);
  });

  it('reads the code before, in link, and then the claim again', async () => {
    await initStore(store, { project: 'sample-app' });
    await addCapability(store, pricing);
    const { claim } = await addClaim(context, rule);
    await linkClaim(
      { ...context, store: watched(store) },
      { claim: claim.id, targets: ['src/a.ts#a'], tests: [{ target: 'test/a.test.ts#b', strength: 'asserts-real' }], actor: ada },
    );

    expect(asked).toEqual([
      'list capability',
      'read capability',
      'files change',
      'code a',
      'code b',
      'alone: list capability',
      'alone: read capability',
      'alone: files change',
      'alone: write change',
      'alone: write capability',
    ]);
  });
});

describe('changes at once', () => {
  beforeEach(async () => {
    await initStore(store, { project: 'sample-app' });
    await addCapability(store, pricing);
  });

  it('keep every claim and every tie, also of one claim', async () => {
    const { claim } = await addClaim(context, rule);
    const names = Array.from({ length: 10 }, (_, index) => `src/a.ts#f${String(index)}`);
    await Promise.all(
      names.flatMap((target) => [
        addClaim(context, { ...rule, text: `The rule of ${target}.` }),
        linkClaim(context, { claim: claim.id, targets: [target], actor: ada }),
      ]),
    );

    const { claims } = await readCapability(store, 'order-pricing');
    expect(claims.map(({ text }) => text).sort()).toEqual([rule.text, ...names.map((target) => `The rule of ${target}.`)].sort());
    expect(claims[0]?.anchors.map(({ target }) => target).sort()).toEqual(names);
    expect(await store.list('change')).toHaveLength(21);
  });

  it('tie a claim once to one target, and refuse the other with nothing written', async () => {
    const { claim } = await addClaim(context, rule);
    const link = (): Promise<unknown> =>
      linkClaim(context, {
        claim: claim.id,
        targets: ['src/a.ts#a', 'src/a.ts#b'],
        tests: [{ target: 'test/a.test.ts#c', strength: 'asserts-real' }],
        actor: ada,
      });
    const ended = await Promise.allSettled([link(), link()]);

    expect(ended.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(ended.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: {
        message: `${claim.id} was not linked`,
        problems: [
          'src/a.ts#a: the claim is already linked to it, and what counts is the whole piece',
          'src/a.ts#b: the claim is already linked to it, and what counts is the whole piece',
          'test/a.test.ts#c: the claim is already linked to it',
        ],
      },
    });
    const [linked] = (await readCapability(store, 'order-pricing')).claims;
    expect(linked?.anchors).toHaveLength(2);
    expect(linked?.tests).toHaveLength(1);
    expect(await store.list('change')).toHaveLength(2);
  });

  it('make one capability of two with one id', async () => {
    const add = (title: string): Promise<unknown> => addCapability(store, { ...pricing, id: 'billing', title });
    const ended = await Promise.allSettled([add('One'), add('Other')]);

    expect(ended).toMatchObject([
      { status: 'fulfilled' },
      { status: 'rejected', reason: { message: 'capability billing already exists (capabilities/billing.yaml)' } },
    ]);
    expect((await readCapability(store, 'billing')).title).toBe('One');
  });

  it('make one store of two', async () => {
    const empty = createMemoryStore();
    const ended = await Promise.allSettled([initStore(empty, { project: 'one' }), initStore(empty, { project: 'other' })]);

    expect(ended).toMatchObject([
      { status: 'fulfilled' },
      { status: 'rejected', reason: { message: 'a ContextDoc store already exists here (contextdoc.yaml)' } },
    ]);
  });
});

it('a project whose name is refused asks nothing of the store, which would leave a new folder', async () => {
  await expect(initStore(watched(store), { project: 'two\nlines' })).rejects.toThrow('the store was not created');
  expect(asked).toEqual([]);
});
