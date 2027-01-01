import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  checkClaims,
  claimsOfFile,
  createMemoryStore,
  encodeId,
  initStore,
  linkClaim,
  listCapabilities,
  showCapability,
  type Anchoring,
  type LinkContext,
  type RepositoryFiles,
  type ShownClaim,
  type Store,
  type Unresolved,
} from '../../src/index.js';
import { asShown } from '../as-shown.js';

// ADR-0025, "What is shown".

const ada = { type: 'human', name: 'Ada Lovelace' } as const;
const [quantity, price, notice] = ['src/pricing.ts#BULK_QUANTITY', 'src/pricing.ts#priceOrder', 'src/notice.ts#sendNotice'];
const bulkTest = 'test/pricing.test.ts#takes 10 % off';
const [bulk, tax, euros] = ['clm-00000002', 'clm-00000004', 'clm-00000006'];
const addedFile = 'changes/2026-12-17-chg-00000001.yaml';
const linkedFile = 'changes/2026-12-17-chg-00000007.yaml';

let store: Store;
let context: LinkContext;
/** What each target holds now, or why there is no value for it. */
let code: Map<string, string | Unresolved | Error>;
/** The files that were asked for, in order. */
let asked: string[];

function valueOf(path: string, name: string): Promise<{ ok: true; fingerprint: string; pieces: [] } | Unresolved> {
  asked.push(path);
  const now = code.get(`${path}#${name}`);
  if (now instanceof Error) return Promise.reject(now);
  if (now === undefined) return Promise.resolve({ ok: false, reason: 'not-there', problem: 'write it well' });
  return Promise.resolve(typeof now === 'string' ? { ok: true, fingerprint: `v1:${now}`, pieces: [] } : now);
}
const anchoring: Anchoring = {
  resolve: ({ path, symbol }) => valueOf(path, symbol),
  resolveSignature: async ({ path, symbol }) => {
    const now = await valueOf(path, symbol);
    return now.ok ? { ...now, leavesOut: true, returnsNotWritten: [] } : now;
  },
  resolveFile: (path) => valueOf(path, ''),
  resolveTest: ({ path, title }) => valueOf(path, title),
};
const files: RepositoryFiles = { find: (path) => Promise.resolve({ ok: true, file: path }) };

beforeEach(async () => {
  let next = 0;
  store = createMemoryStore();
  asked = [];
  code = new Map([[quantity, '5'], [price, 'sum'], [notice, 'twice'], [bulkTest, '9000']]);
  context = {
    store,
    anchoring,
    clock: { now: () => new Date('2026-12-17T10:00:00Z') },
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, (next += 1)]) },
  };
  await initStore(store, { project: 'sample-app' });
  await addCapability(store, { id: 'order-pricing', title: 'Order price', summary: 'The price.', owners: [], paths: [] });
  for (const text of ['Five or more copies get 10% off.', 'The tax goes after the discount.', 'Prices are in euros.']) {
    await addClaim(context, {
      ...{ capability: 'order-pricing', kind: 'rule', audience: 'both', text, alternatives: [], actor: ada },
      ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
    });
  }
  await linkClaim(context, { claim: bulk, targets: [quantity, notice], tests: [{ target: bulkTest, strength: 'asserts-real' }], actor: ada });
  await linkClaim(context, { claim: tax, targets: [price], actor: ada });
});

const changed = 'has changed since it was linked (the whole piece counts)';
const testChanged = 'the test, or something around it in its file, has changed since it was linked';

async function edit(kind: 'capability' | 'change', id: string, from: string, to: string): Promise<void> {
  const before = (await store.read(kind, id)) ?? '';
  expect(before).toContain(from);
  await store.write(kind, id, before.replace(from, to));
}

/** The store without one of its change records. */
const withoutRecord = (file: string): Store => ({
  ...store,
  files: async (kind) => (await store.files(kind)).filter(({ name }) => `changes/${name}` !== file),
});

// This store has no list of who can answer, and that comes before any answer.
const whatToDo = 'somebody has to be able to answer first. Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start';

/** What is said of one claim, once it is sure that check, the two shows of a claim and the counts say the same. */
async function shown(id: string, from: Store = store): Promise<{ status: ShownClaim['status']; why: ShownClaim['why'] | undefined }> {
  const reading = { store: from, anchoring };
  const { claims } = await showCapability(reading, 'order-pricing');
  const claim = claims.find((one) => one.id === id);
  if (claim === undefined) throw new Error(`${id} is not shown`);
  const { status, why } = asShown(claim);

  const review = asShown(await checkClaims(reading)).toReview.find((one) => one.claim === id);
  expect(review && { status: review.status, why: { records: review.records, code: review.code, tests: review.tests, ...(review.whatToDo !== undefined && { whatToDo: review.whatToDo }) } }).toEqual(why && { status, why });
  for (const path of new Set([...claim.anchors, ...(claim.tests ?? [])].map(({ target }) => target.split('#', 1)[0] ?? ''))) {
    const ofFile = (await claimsOfFile({ ...reading, files }, path)).flatMap((one) => one.claims).find((one) => one.id === id);
    expect(asShown({ status: ofFile?.status, why: ofFile?.why, notTied: ofFile?.notTied }), path).toEqual({ status, why, notTied: claim.notTied });
  }
  const [summary] = await listCapabilities(reading);
  expect(summary?.claims[status]).toBe(claims.filter((one) => one.status === status).length);
  return { status, why };
}

describe('what is shown of a claim', () => {
  it('is what is stored, with nothing to say, while its code and its tests are as they were linked', async () => {
    for (const id of [bulk, tax, euros]) expect(await shown(id)).toEqual({ status: 'inferred', why: undefined });
  });

  it('is in doubt when one of its ties changed, whatever file it is in, and the others are as they were', async () => {
    code.set(notice, 'three times');
    expect(await shown(bulk)).toEqual({ status: 'in-doubt', why: { records: [], code: [{ target: notice, problem: changed, inDoubt: true }], tests: [], whatToDo } });
    expect(await shown(tax)).toEqual({ status: 'inferred', why: undefined });
    expect(await shown(euros)).toEqual({ status: 'inferred', why: undefined });
  });

  it('is what it was when the code is again as it was, with nothing written meanwhile', async () => {
    const writing = (): never => { throw new Error('something was written'); };
    store = { ...store, write: writing, exclusively: writing };
    code.set(quantity, '6');
    expect((await shown(bulk)).status).toBe('in-doubt');
    code.set(quantity, '5');
    expect(await shown(bulk)).toEqual({ status: 'inferred', why: undefined });
  });

  it('is in doubt when the code is no longer there', async () => {
    code.delete(price);
    expect(await shown(tax)).toEqual({
      status: 'in-doubt',
      why: { records: [], code: [{ target: price, problem: 'the code is no longer there', inDoubt: true }], tests: [], whatToDo },
    });
  });

  it('is in doubt when the name is there for something that cannot be tied to', async () => {
    code.set(price, { ok: false, reason: 'cannot-be-tied', problem: 'write it well' });
    const { status, why } = await shown(tax);
    expect(status).toBe('in-doubt');
    expect(why?.code).toEqual([{ target: price, problem: expect.stringContaining('may be another thing now, or gone') as string, inDoubt: true }]);
  });

  it.each<[string, Unresolved | Error, string]>([
    ['cannot be read', { ok: false, reason: 'cannot-be-read', problem: 'it is not exported' }, 'it is not exported'],
    ['cannot be compared', { ok: false, reason: 'cannot-be-compared', problem: 'other rules' }, 'other rules'],
    ['is in a file that the system does not let read', new CommandError('EACCES: permission denied'), 'EACCES: permission denied'],
  ])('is not checked when the code %s, which is told, and as it was when it is again as before', async (_, now, problem) => {
    code.set(price, now);
    expect(await shown(tax)).toEqual({ status: 'not-checked', why: { records: [], code: [{ target: price, problem, inDoubt: false }], tests: [] } });
    // The rest are looked at all the same.
    code.set(quantity, '6');
    expect((await shown(bulk)).status).toBe('in-doubt');
    expect(await shown(euros)).toEqual({ status: 'inferred', why: undefined });
    code.set(price, 'sum');
    expect(await shown(tax)).toEqual({ status: 'inferred', why: undefined });
    code.set(price, 'another sum');
    expect((await shown(tax)).status).toBe('in-doubt');
  });

  it('is in doubt when one of its ties changed and another one cannot be read, and both are told', async () => {
    code.set(quantity, new CommandError('EACCES: permission denied'));
    code.set(notice, 'three times');
    expect(await shown(bulk)).toEqual({
      status: 'in-doubt',
      why: {
        records: [],
        code: [{ target: quantity, problem: 'EACCES: permission denied', inDoubt: false }, { target: notice, problem: changed, inDoubt: true }],
        tests: [],
        whatToDo,
      },
    });
  });

  it('is in doubt when it is not what its records say, also when its code cannot be read', async () => {
    code.set(price, new CommandError('EACCES: permission denied'));
    await edit('capability', 'order-pricing', 'The tax goes after the discount.', 'The tax goes first.');
    expect(await shown(tax)).toMatchObject({ status: 'in-doubt', why: { code: [{ target: price, inDoubt: false }] } });
  });

  it('is not in doubt when only a test changed, is gone or cannot be read, and it is told', async () => {
    for (const [now, problem] of [
      ['8000', `${testChanged}, and not the code`],
      [undefined, 'the test is no longer there'],
      [new CommandError('EACCES: permission denied'), 'EACCES: permission denied'],
    ] as const) {
      if (now === undefined) code.delete(bulkTest);
      else code.set(bulkTest, now);
      expect(await shown(bulk)).toEqual({ status: 'inferred', why: { records: [], code: [], tests: [{ target: bulkTest, problem }] } });
    }
  });

  it('is in doubt when its text was changed by hand, also with no code', async () => {
    await edit('capability', 'order-pricing', 'Prices are in euros.', 'Prices are in dollars.');
    const reason = 'has another text than changes/2026-12-17-chg-00000005.yaml, which brought it: put back "Prices are in euros."';
    expect(await shown(euros)).toEqual({ status: 'in-doubt', why: { records: [reason], code: [], tests: [], whatToDo } });
    expect((await shown(tax)).status).toBe('inferred');
  });

  it('is in doubt when the record that brought it is not there, or the one of a tie', async () => {
    expect(asShown(await shown(bulk, withoutRecord(addedFile)))).toEqual({
      status: 'in-doubt',
      why: { records: [`refers to change chg-00000001, which has no change record: put back ${addedFile}, for example from git. If nobody has that record, once somebody can answer, ctxdoc check says what to do`], code: [], tests: [], whatToDo },
    });
    const { status, why } = await shown(bulk, withoutRecord(linkedFile));
    expect(status).toBe('in-doubt');
    expect(why?.records).toEqual([expect.stringContaining(`is tied to ${quantity}; ${notice}; ${bulkTest}, and no change record`)]);
    expect((await shown(tax, withoutRecord(linkedFile))).status).toBe('inferred');
  });

  it('is as it was when it has no code and its test cannot be read', async () => {
    await linkClaim(context, { claim: euros, targets: [], tests: [{ target: bulkTest, strength: 'none' }], actor: ada });
    code.set(bulkTest, { ok: false, reason: 'cannot-be-read', problem: 'line 2' });
    expect(await shown(euros)).toEqual({ status: 'inferred', why: { records: [], code: [], tests: [{ target: bulkTest, problem: 'line 2' }] } });
    expect((await showCapability({ store }, 'order-pricing')).claims[2]?.status).toBe('inferred');
  });

  it('is in doubt when only its stored status says retired, without looking at its code', async () => {
    await edit('capability', 'order-pricing', 'status: inferred', 'status: retired');
    code.set(quantity, '6');
    asked = [];
    expect(await showCapability(context, 'order-pricing')).not.toHaveProperty('retiredCount');
    expect(asked).not.toContain('src/notice.ts');
    const shown = (await showCapability({ store }, 'order-pricing')).claims.find(({ id }) => id === bulk);
    expect(shown?.status).toBe('in-doubt');
    expect(shown?.why?.records.join()).toContain('no record that counts says who retired it');
  });

  it('is in doubt when that is stored, whatever its code says', async () => {
    await edit('capability', 'order-pricing', 'status: inferred', 'status: in-doubt');
    await edit('change', '2026-12-17-chg-00000001', 'status: inferred', 'status: in-doubt');
    const { claims } = await showCapability(context, 'order-pricing');
    expect(claims.map(({ status }) => status)).toEqual(['in-doubt', 'inferred', 'inferred']);
    expect((await checkClaims(context)).toReview).toMatchObject([{ claim: bulk, status: 'in-doubt', records: [], code: [], tests: [] }]);
  });

  it('does not take a bug for code that cannot be read', async () => {
    code.set(price, new TypeError('a bug'));
    await expect(showCapability(context, 'order-pricing')).rejects.toThrow(TypeError);
  });
});

describe('the mark of a claim that is tied to no code', () => {
  /** The claims of the capability that have it, once it is sure that no other value of it is given and that no file stores it. */
  async function marked(reading: { store: Store; anchoring?: Anchoring } = context): Promise<string[]> {
    const { claims } = await showCapability(reading, 'order-pricing');
    for (const claim of claims) expect('notTied' in claim ? claim.notTied : true).toBe(true);
    for (const kind of ['capability', 'change'] as const) {
      for (const id of await store.list(kind)) expect(await store.read(kind, id)).not.toContain('notTied');
    }
    return claims.filter((claim) => 'notTied' in claim).map(({ id }) => id);
  }

  it('is on every kind but a purpose, and not on one that is tied to code', async () => {
    const added = [];
    for (const kind of ['purpose', 'edge-case', 'decision', 'constraint'] as const) {
      const { claim } = await addClaim(context, {
        ...{ capability: 'order-pricing', kind, audience: 'both', text: `One more: ${kind}.`, alternatives: [], actor: ada },
        ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
      });
      added.push(claim.id);
    }
    expect(await marked()).toEqual([euros, ...added.slice(1)]);
    // It does not depend on whether the code can be looked at.
    expect(await marked({ store })).toEqual([euros, ...added.slice(1)]);
  });

  it('is on a rule that has only tests, also when it is asked for by the file of the test', async () => {
    await linkClaim(context, { claim: euros, targets: [], tests: [{ target: bulkTest, strength: 'asserts-real' }], actor: ada });
    expect(await marked()).toEqual([euros]);
    const [capability] = await claimsOfFile({ ...context, files }, 'test/pricing.test.ts');
    // The first one is tied to code in other files, which are not given here.
    expect(capability?.claims.map(({ id, anchors, notTied }) => ({ id, anchors, notTied }))).toEqual([
      { id: bulk, anchors: [], notTied: undefined },
      { id: euros, anchors: [], notTied: true },
    ]);
  });

  it('does not take the place of the doubt, and does not come from code that is gone or cannot be read', async () => {
    await edit('capability', 'order-pricing', 'Prices are in euros.', 'Prices are in dollars.');
    code.delete(price);
    code.set(quantity, { ok: false, reason: 'cannot-be-read', problem: 'line 2' });
    expect(await marked()).toEqual([euros]);
    const { claims } = await showCapability(context, 'order-pricing');
    expect(claims.map(({ status }) => status)).toEqual(['not-checked', 'in-doubt', 'in-doubt']);
  });

  it('changes nothing of check, which does not name it', async () => {
    expect(await marked()).toEqual([euros]);
    expect(await checkClaims(context)).toEqual({ checked: 2, toReview: [], problems: [], notRead: [] });
    await edit('capability', 'order-pricing', 'Prices are in euros.', 'Prices are in dollars.');
    const { toReview } = await checkClaims(context);
    expect(toReview.map(({ claim }) => claim)).toEqual([euros]);
    expect(toReview[0]).not.toHaveProperty('notTied');
  });

  it('a retirement problem is shown on its own, without the not-tied mark', async () => {
    expect(await marked()).toEqual([euros]);
    await edit('capability', 'order-pricing', 'text: Prices are in euros.\n    status: inferred', 'text: Prices are in euros.\n    status: retired');
    expect(await marked()).toEqual([]);
  });
});

describe('what is shown when the code cannot be looked at', () => {
  it('is not checked when it is tied to code, what is stored when it is not, and in doubt when it is not what its records say', async () => {
    code.clear();
    await edit('capability', 'order-pricing', 'Prices are in euros.', 'Prices are in dollars.');
    const { claims } = await showCapability({ store }, 'order-pricing');
    expect(claims.map(({ id, status }) => [id, status])).toEqual([[bulk, 'not-checked'], [tax, 'not-checked'], [euros, 'in-doubt']]);
    expect(claims[0]).not.toHaveProperty('why');
    expect((await listCapabilities({ store }))[0]?.claims).toMatchObject({ inferred: 0, 'in-doubt': 1, 'not-checked': 2 });
    await edit('capability', 'order-pricing', 'Prices are in dollars.', 'Prices are in euros.');
    expect((await showCapability({ store }, 'order-pricing')).claims[2]?.status).toBe('inferred');
  });
});

describe('how the code is asked for', () => {
  it('goes file by file, so that each one is read once', async () => {
    await linkClaim(context, { claim: euros, targets: [quantity, notice], actor: ada });
    for (const look of [() => checkClaims(context), () => listCapabilities(context), () => showCapability(context, 'order-pricing')]) {
      asked = [];
      await look();
      expect(asked).toHaveLength(6);
      expect(asked.filter((path, index) => path !== asked[index - 1])).toHaveLength(3);
    }
  });

  it('asks at once for all that is in one file, and for the next one when those are answered', async () => {
    await linkClaim(context, { claim: euros, targets: [quantity], actor: ada });
    let waiting: string[] = [];
    const together: string[][] = [];
    const slow: Anchoring = {
      ...anchoring,
      resolve: async (target) => {
        waiting.push(target.path);
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        if (waiting.length > 0) together.push(waiting);
        waiting = [];
        return anchoring.resolve(target);
      },
    };
    await showCapability({ store, anchoring: slow }, 'order-pricing');
    expect(together).toEqual([['src/pricing.ts', 'src/pricing.ts', 'src/pricing.ts'], ['src/notice.ts']]);
  });

  it('is only for the claims that show gives', async () => {
    asked = [];
    await claimsOfFile({ store, anchoring, files }, 'src/pricing.ts');
    expect(asked).toContain('src/notice.ts');
    asked = [];
    await claimsOfFile({ store, anchoring, files }, 'src/other.ts');
    expect(asked).toEqual([]);
  });
});
