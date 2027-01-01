import { unmarked } from '../as-shown.js';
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
  type TestToLink,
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
  resolve({ path, symbol }) {
    const target = `${path}#${symbol}`;
    asked.push(target);
    return Promise.resolve(
      code.has(target)
        ? { ok: true, fingerprint: `v1:${symbol}`, pieces: piecesOf(symbol) }
        : { ok: false, reason: 'not-there', problem: `${path} has nothing named ${symbol}` },
    );
  },
  resolveSignature({ path, symbol }) {
    const target = `${path}#${symbol}`;
    asked.push(`the signature of ${target}`);
    return Promise.resolve(
      code.has(target)
        ? {
            ok: true,
            fingerprint: `v1:signature of ${symbol}`,
            pieces: piecesOf(symbol),
            leavesOut: symbol !== 'BULK_QUANTITY',
            returnsNotWritten: symbol === 'Cart.#total' ? [3] : [],
          }
        : { ok: false, reason: 'not-there', problem: `${path} has nothing named ${symbol}` },
    );
  },
  resolveFile(path) {
    asked.push(path);
    return Promise.resolve(
      path === 'src/pricing.ts'
        ? { ok: true, fingerprint: 'v1:all of it' }
        : { ok: false, reason: 'not-there', problem: `there is no file ${path}` },
    );
  },
  resolveTest({ path, title }) {
    asked.push(`${path}#${title}`);
    const pieces = [{ kind: 'test', line: 7 }];
    if (title === 'is slow') {
      return Promise.resolve({ ok: true, fingerprint: 'v1:slow', pieces, stoppedBy: { word: 'skip', line: 7 } });
    }
    if (title === 'is empty') {
      return Promise.resolve({ ok: true, fingerprint: 'v1:empty', pieces, stoppedBy: { line: 7 } });
    }
    return Promise.resolve(
      title.startsWith('takes')
        ? { ok: true, fingerprint: `v1:${title}`, pieces }
        : { ok: false, reason: 'not-there', problem: `${path} has no test titled "${title}"` },
    );
  },
};
const takes10 = 'test/pricing.test.ts#takes 10 % off';
const takesMore = 'test/pricing.test.ts#takes more: 20 % off, order #2';
const anchorOf = (path: string, symbol: string): object => ({
  target: `${path}#${symbol}`,
  mode: 'body',
  fingerprint: `v1:${symbol}`,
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
async function refusal(claim: string, targets: string[], tests: TestToLink[] = [], signature = false): Promise<CommandError> {
  const before = await everything();
  try {
    await linkClaim(at('2026-12-18T09:30:00Z'), { claim, targets, tests, signature, actor: pedro });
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
      { target: 'src/pricing.ts#priceOrder', mode: 'body', pieces: [{ kind: 'function', line: 10 }] },
      { target: 'src/pricing.ts#BULK_QUANTITY', mode: 'body', pieces: [{ kind: 'function', line: 13 }] },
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

describe('linkClaim with a part of the code', () => {
  it('ties every target of the command to its signature, and gives back what it does not see', async () => {
    const targets = ['src/pricing.ts#priceOrder', 'src/pricing.ts#BULK_QUANTITY', 'src/cart.ts#Cart.#total'];
    const { changeRecord, links } = await linkClaim(at('2026-12-18T09:30:00Z'), { claim: 'clm-00000002', targets, signature: true, actor: pedro });

    expect(asked).toEqual(targets.map((target) => `the signature of ${target}`));
    const anchors = targets.map((target) => ({
      target,
      mode: 'signature',
      fingerprint: `v1:signature of ${target.slice(target.indexOf('#') + 1)}`,
    }));
    expect((await readCapability(store, 'order-pricing')).claims[0]?.anchors).toEqual(anchors);
    expect(changeRecord.delta).toEqual([{ op: 'link', claim: 'clm-00000002', anchors, recordedAt: '2026-12-18T09:30:00Z' }]);
    expect(links.map(({ mode, leavesOut, returnsNotWritten }) => ({ mode, leavesOut, returnsNotWritten }))).toEqual([
      { mode: 'signature', leavesOut: true, returnsNotWritten: [] },
      { mode: 'signature', leavesOut: false, returnsNotWritten: [] },
      { mode: 'signature', leavesOut: true, returnsNotWritten: [3] },
    ]);
    expect((await everything()).join('\n')).not.toMatch(/leavesOut|returnsNotWritten/);
    expect(await lintStore(store)).toEqual([]);
  });

  it('ties a path without a name to the whole file, beside a piece of it', async () => {
    const { links } = await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: ['src/pricing.ts', 'src/pricing.ts#priceOrder'],
      actor: pedro,
    });
    expect((await readCapability(store, 'order-pricing')).claims[0]?.anchors).toEqual([
      { target: 'src/pricing.ts', mode: 'file', fingerprint: 'v1:all of it' },
      anchorOf('src/pricing.ts', 'priceOrder'),
    ]);
    expect(links[0]).toEqual({ target: 'src/pricing.ts', mode: 'file', pieces: [] });
    expect(await lintStore(store)).toEqual([]);
  });
});

describe('linkClaim with tests', () => {
  const testRef = (target: string, title: string, strength: string): object => ({
    target,
    fingerprint: `v1:${title}`,
    strength,
  });

  it('adds each test to the claim with the strength the person gives it, and not to its anchors', async () => {
    const [first, second] = (await readCapability(store, 'order-pricing')).claims;
    const { changeRecord, tests } = await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: [],
      tests: [{ target: takes10, strength: 'asserts-real' }, { target: takesMore, strength: 'runs-only' }],
      actor: pedro,
    });

    const refs = [
      testRef(takes10, 'takes 10 % off', 'asserts-real'),
      testRef(takesMore, 'takes more: 20 % off, order #2', 'runs-only'),
    ];
    expect((await readCapability(store, 'order-pricing')).claims).toEqual([{ ...first, tests: refs }, second]);
    expect(changeRecord.delta).toEqual([
      { op: 'link', claim: 'clm-00000002', tests: refs, recordedAt: '2026-12-18T09:30:00Z' },
    ]);
    expect(changeRecord).toHaveProperty('intent', 'Link clm-00000002 of order-pricing to its tests by hand.');
    expect(tests).toEqual([
      { target: takes10, pieces: [{ kind: 'test', line: 7 }] },
      { target: takesMore, pieces: [{ kind: 'test', line: 7 }] },
    ]);
    expect(await lintStore(store)).toEqual([]);
  });

  it('ties code and tests through one record', async () => {
    const { changeRecord } = await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: ['src/pricing.ts#priceOrder'],
      tests: [{ target: takes10, strength: 'asserts-with-fakes' }],
      actor: pedro,
    });
    expect(changeRecord.delta).toEqual([
      {
        op: 'link',
        claim: 'clm-00000002',
        anchors: [anchorOf('src/pricing.ts', 'priceOrder')],
        tests: [testRef(takes10, 'takes 10 % off', 'asserts-with-fakes')],
        recordedAt: '2026-12-18T09:30:00Z',
      },
    ]);
    expect(changeRecord).toHaveProperty('intent', 'Link clm-00000002 of order-pricing to its code and its tests by hand.');
  });

  it('keeps the tests and the anchors the claim already had', async () => {
    const link = (targets: string[], tests: TestToLink[]): Promise<unknown> =>
      linkClaim(at('2026-12-18T09:30:00Z'), { claim: 'clm-00000002', targets, tests, actor: pedro });
    await link(['src/pricing.ts#priceOrder'], [{ target: takes10, strength: 'asserts-real' }]);
    await link([], [{ target: takesMore, strength: 'none' }]);
    await link(['src/pricing.ts#BULK_QUANTITY'], []);
    const [claim] = (await readCapability(store, 'order-pricing')).claims;
    expect(claim?.anchors).toHaveLength(2);
    expect(claim?.tests?.map(({ target }) => target)).toEqual([takes10, takesMore]);
  });

  it('takes an edge case too, and a test that does not run with strength none', async () => {
    const { claim } = await addClaim(at('2026-12-17T10:00:00Z'), { ...bulkRule, kind: 'edge-case', text: 'An empty order.' });
    const slow = { target: 'test/pricing.test.ts#is slow', strength: 'none' } as const;
    await linkClaim(at('2026-12-18T09:30:00Z'), { claim: claim.id, targets: [], tests: [slow], actor: pedro });
    expect((await readCapability(store, 'order-pricing')).claims.at(-1)?.tests).toHaveLength(1);
  });

  it('refuses a test that has nothing to run, which no word says', async () => {
    const error = await refusal('clm-00000002', [], [{ target: 'test/pricing.test.ts#is empty', strength: 'asserts-real' }]);
    expect(error.problems).toEqual([
      'test/pricing.test.ts#is empty: does not run, because it has no code to run in line 7, so it proves nothing: it can only be tied with strength none',
    ]);
  });

  it.each(['runs-only', 'asserts-with-fakes', 'asserts-real'] as const)(
    'refuses a test that does not run with strength %s, and writes nothing',
    async (strength) => {
      const error = await refusal('clm-00000002', [], [{ target: 'test/pricing.test.ts#is slow', strength }]);
      expect(error.problems).toEqual([
        'test/pricing.test.ts#is slow: does not run, because of the "skip" in line 7, so it proves nothing: it can only be tied with strength none',
      ]);
    },
  );

  it('refuses a test that is not there, and does not tie the code given with it', async () => {
    const error = await refusal('clm-00000002', ['src/pricing.ts#priceOrder'], [
      { target: takes10, strength: 'asserts-real' },
      { target: 'test/pricing.test.ts#is gone', strength: 'asserts-real' },
    ]);
    expect(error.message).toBe('clm-00000002 was not linked');
    expect(error.problems).toEqual(['test/pricing.test.ts has no test titled "is gone"']);
  });

  it.each(['purpose', 'decision', 'constraint'] as const)('refuses a %s, before looking for the test', async (kind) => {
    const { claim } = await addClaim(at('2026-12-17T10:00:00Z'), { ...bulkRule, kind });
    const error = await refusal(claim.id, ['src/pricing.ts#priceOrder'], [{ target: takes10, strength: 'none' }]);
    expect(error.message).toBe(`${claim.id} is a ${kind}: only a rule or an edge case can be tied to tests`);
    expect(asked).toEqual([]);
  });

  it('refuses a test given twice, with one strength or two, and one the claim already has', async () => {
    const real = { target: takes10, strength: 'asserts-real' } as const;
    const twice = await refusal('clm-00000002', [], [real, { ...real, strength: 'none' }]);
    expect(twice.problems).toEqual([`${takes10}: is given twice`]);

    await linkClaim(at('2026-12-18T09:30:00Z'), { claim: 'clm-00000002', targets: [], tests: [real], actor: pedro });
    const again = await refusal('clm-00000002', [], [{ ...real, strength: 'none' }]);
    expect(again.problems).toEqual([`${takes10}: the claim is already linked to it`]);
  });

  it.each(['test/pricing.test.ts', 'test/pricing.test.ts#', '#takes 10 % off'])(
    'refuses a target that is not a path and a title: %s',
    async (target) => {
      const error = await refusal('clm-00000002', [], [{ target, strength: 'none' }]);
      expect(error.problems).toEqual([
        `${target}: must be <path>#<title of the test>, for example test/pricing.test.ts#rounds half a cent up`,
      ]);
    },
  );

  it('refuses a test outside the repository', async () => {
    const error = await refusal('clm-00000002', [], [{ target: '../a.test.ts#a', strength: 'none' }]);
    expect(error.problems).toEqual(['../a.test.ts#a: must be relative to the repository root and use forward slashes']);
    expect(asked).toEqual([]);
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

  it.each(['src/pricing.ts#', '#priceOrder', '#', ''])(
    'a target that is not a path, or a path and a symbol: %s',
    async (target) => {
      const error = await refusal('clm-00000002', [target]);
      expect(error.problems).toEqual([`${target}: must be <path>#<symbol>, for example src/pricing.ts#priceOrder, or only the <path> of a whole file`]);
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

  it.each([
    ['the whole piece', 'src/pricing.ts#priceOrder', false],
    ['its signature', 'src/pricing.ts#priceOrder', true],
    ['the whole file', 'src/pricing.ts', false],
  ])('a target the claim is already linked to, with either mode, saying that what counts is %s', async (counts, target, signature) => {
    const context = at('2026-12-18T09:30:00Z');
    await linkClaim(context, { claim: 'clm-00000002', targets: [target], signature, actor: pedro });
    for (const again of target.includes('#') ? [true, false] : [false]) {
      const error = await refusal('clm-00000002', [target], [], again);
      expect(error.problems).toEqual([`${target}: the claim is already linked to it, and what counts is ${counts}`]);
    }
  });

  it('the signature of a whole file, before looking for it, and does not tie the others', async () => {
    const error = await refusal('clm-00000002', ['src/pricing.ts#priceOrder', 'src/pricing.ts'], [], true);
    expect(error.problems).toEqual(['src/pricing.ts: a whole file has no signature: name something in it, for example src/pricing.ts#priceOrder']);
    expect(asked).not.toContain('src/pricing.ts');
  });

  it('a signature when no code is given', async () => {
    const error = await refusal('clm-00000002', [], [{ target: takes10, strength: 'none' }], true);
    expect(error.message).toBe('a signature needs at least one target in the code');
  });

  it('a file that is not there', async () => {
    expect((await refusal('clm-00000002', ['src/gone.ts'])).problems).toEqual(['there is no file src/gone.ts']);
  });

  it('a target the claim is already linked to, so its fingerprint is not replaced unnoticed', async () => {
    await linkClaim(at('2026-12-18T09:30:00Z'), {
      claim: 'clm-00000002',
      targets: ['src/pricing.ts#priceOrder'],
      actor: pedro,
    });
    const error = await refusal('clm-00000002', ['src/pricing.ts#BULK_QUANTITY', 'src/pricing.ts#priceOrder']);
    expect(error.problems).toEqual(['src/pricing.ts#priceOrder: the claim is already linked to it, and what counts is the whole piece']);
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
    expect(unmarked(error.message)).toBe('claim clm-00000002 is in more than one place (copied, order-pricing): run ctxdoc lint');
  });
});
