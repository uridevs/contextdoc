import { beforeEach, describe, expect, it } from 'vitest';
import {
  addCapability,
  addClaim,
  checkClaims,
  createMemoryStore,
  encodeId,
  initStore,
  linkClaim,
  lintStore,
  type Anchoring,
  type LintProblem,
  type LinkContext,
  type Store,
  type StoreFile,
} from '../../src/index.js';

// ADR-0024, "What is missing, and what cannot be read", and what of "Every answer has its record" needs no answer.

const ada = { type: 'human', name: 'Ada Lovelace' } as const;
const text = 'Five or more copies of one title get 10% off that title.';
const code = 'src/pricing.ts#priceOrder';
const test = 'test/pricing.test.ts#takes 10 % off';
const [bulk, tax] = ['clm-00000002', 'clm-00000004'];
const added = '2026-12-17-chg-00000001';
const addedFile = `changes/${added}.yaml`;
const linked = '2026-12-17-chg-00000005';
const linkedFile = `changes/${linked}.yaml`;
const pricing = 'capabilities/order-pricing.yaml';

let store: Store;
let context: LinkContext;
/** What files() gives in place of the documents of the store, by kind and name. Undefined takes the file away. */
let instead: Map<string, StoreFile | undefined>;

const found = { ok: true, fingerprint: 'v1:as it is', pieces: [] } as const;
const anchoring: Anchoring = {
  resolve: () => Promise.resolve(found),
  resolveSignature: () => Promise.resolve({ ...found, leavesOut: true, returnsNotWritten: [] }),
  resolveFile: () => Promise.resolve(found),
  resolveTest: () => Promise.resolve(found),
};

beforeEach(async () => {
  let next = 0;
  instead = new Map();
  const memory = createMemoryStore();
  store = {
    ...memory,
    async files(kind) {
      const files = new Map((await memory.files(kind)).map((file) => [file.name, file]));
      for (const [key, file] of instead) {
        const [ofKind, name = ''] = key.split('/');
        if (ofKind !== kind) continue;
        if (file === undefined) files.delete(name);
        else files.set(name, file);
      }
      return [...files.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
    },
  };
  context = {
    store,
    anchoring,
    clock: { now: () => new Date('2026-12-17T10:00:00Z') },
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, (next += 1)]) },
  };
  await initStore(store, { project: 'sample-app' });
  await addCapability(store, { id: 'order-pricing', title: 'Order price', summary: 'The price.', owners: [], paths: [] });
  for (const one of [text, 'The tax goes after the discount.']) {
    await addClaim(context, {
      capability: 'order-pricing',
      kind: 'rule',
      audience: 'both',
      text: one,
      sources: [{ type: 'ticket', ref: 'SHOP-12' }],
      alternatives: [],
      actor: ada,
      atCommit: '0123456789abcdef0123456789abcdef01234567',
    });
  }
  await linkClaim(context, { claim: bulk, targets: [code], tests: [{ target: test, strength: 'asserts-real' }], actor: ada });
  await linkClaim(context, { claim: tax, targets: [code], actor: ada });
});

const read = async (kind: 'capability' | 'change', id: string): Promise<string> => (await store.read(kind, id)) ?? '';

/** Changes the text of a file by hand. */
async function edit(kind: 'capability' | 'change', id: string, change: (text: string) => string): Promise<void> {
  const before = await read(kind, id);
  const after = change(before);
  expect(after).not.toBe(before);
  await store.write(kind, id, after);
}

/** The claim with that id taken out of its capability, as somebody would by hand. */
const without = (id: string) => (all: string): string => {
  const [head = '', ...claims] = all.split(/^(?= {2}- id: clm-)/m);
  return [claims.length > 1 ? head : head.replace('claims:', 'claims: []'), ...claims.filter((claim) => !claim.includes(`id: ${id}`))].join('');
};

/** What lint says, once it is sure that check says the same and goes on with the claims that can be read. */
async function problems(checked = 2): Promise<LintProblem[]> {
  const said = await lintStore(store);
  expect(await checkClaims(context)).toMatchObject({ problems: said, checked });
  return said;
}

const putBack = 'put it back from git as it was, or take it out of changes/ if it never was one';

describe('a claim that its record brought and is in no capability', () => {
  it('is named with its record and its text, and with the two ways out', async () => {
    await edit('capability', 'order-pricing', without(bulk));
    expect(await problems(1)).toEqual([
      {
        file: addedFile,
        problem: `brought claim ${bulk}, "${text}", which is in no capability: put it back there from this record, with the ties of ${linkedFile}, or delete this record if the claim never was there`,
      },
    ]);
  });

  it('is named by the record that ties it when the one that brought it is gone too', async () => {
    await edit('capability', 'order-pricing', without(bulk));
    instead.set(`change/${added}.yaml`, undefined);
    expect(await problems(1)).toEqual([
      {
        file: linkedFile,
        problem: `ties claim ${bulk}, which is in no capability and which no change record brings: put both back from git, or delete this record if the claim never was there`,
      },
    ]);
  });

  it('is not missing when its record was discarded', async () => {
    await edit('capability', 'order-pricing', without(bulk));
    for (const id of [added, linked]) await edit('change', id, (all) => all.replace('status: applied', 'status: discarded'));
    expect(await problems(1)).toEqual([]);
  });

  it('is not said to be missing while a capability that cannot be read may have it', async () => {
    instead.set('capability/order-pricing.yaml', { name: 'order-pricing.yaml', ok: false, problem: 'line 3: the file is not UTF-8' });
    expect(await problems(0)).toEqual([
      { file: pricing, problem: 'line 3: the file is not UTF-8' },
      { file: pricing, problem: `may have these claims, which change records brought and are in no capability that can be read: ${bulk}, ${tax}` },
    ]);
    expect((await checkClaims(context)).notRead).toEqual([pricing]);
  });

  it('is not named when a command was between its two writes at the first look', async () => {
    const whole: Store['files'] = (kind) => store.files(kind);
    const half = without(bulk)(await read('capability', 'order-pricing'));
    let looks = 0;
    const busy: Store = {
      ...store,
      files: async (kind) => {
        if (kind === 'change') return whole(kind);
        looks += 1;
        return looks === 1 ? [{ name: 'order-pricing.yaml', ok: true, text: half }] : whole(kind);
      },
    };
    expect(await lintStore(busy)).toEqual([]);
    expect(looks).toBe(2);
  });
});

describe('a change record that is not there or cannot be read', () => {
  it('is named by the claim that it brought, with the name of its file', async () => {
    instead.set(`change/${added}.yaml`, undefined);
    expect(await problems()).toEqual([
      { file: pricing, problem: `claim ${bulk} refers to change chg-00000001, which has no change record: put back ${addedFile}, for example from git` },
    ]);
  });

  it.each<[string, (all: string) => StoreFile, string[]]>([
    ['cannot be opened', () => ({ name: `${added}.yaml`, ok: false, problem: 'cannot be opened' }), ['cannot be opened']],
    ['is empty', () => ({ name: `${added}.yaml`, ok: true, text: '\n' }), [`is empty: ${putBack}`]],
    [
      'is not YAML',
      (all) => ({ name: `${added}.yaml`, ok: true, text: all.replace('decisions: []', 'decisions: [') }),
      [expect.stringMatching(/^line \d+: /) as string, `cannot be read as a change record: ${putBack}`],
    ],
    [
      'has a key that is not known',
      (all) => ({ name: `${added}.yaml`, ok: true, text: `${all}extra: 1\n` }),
      ['extra: unknown key', `cannot be read as a change record: ${putBack}`],
    ],
    [
      'is of a newer version, and is never to be deleted',
      (all) => ({ name: `${added}.yaml`, ok: true, text: all.replace('contextdoc: 1', 'contextdoc: 2') }),
      ['contextdoc: written by a newer ContextDoc (format 2): update ContextDoc to read it'],
    ],
  ])('is named once with its own words, and not as one that is missing: %s', async (_what, made, expected) => {
    instead.set(`change/${added}.yaml`, made(await read('change', added)));
    expect(await problems()).toEqual(expected.map((problem) => ({ file: addedFile, problem })));
  });

  it('is named by the ties that it made, when it is one of link', async () => {
    instead.set(`change/${linked}.yaml`, undefined);
    expect(await problems()).toEqual([
      {
        file: pricing,
        problem: `claim ${bulk} is tied to ${code}; ${test}, and no change record that can be read says so: put back the one that is missing, for example from git, or take those ties out and make them again with ctxdoc link`,
      },
    ]);
  });

  it('is not seen when nothing names or needs it', async () => {
    await store.write('change', '2026-12-18-chg-0000000z', (await read('change', linked)).replace('chg-00000005', 'chg-0000000z').replace('recordedAt: 2026-12-17', 'recordedAt: 2026-12-18'));
    expect(await problems()).toEqual([]);
    instead.set('change/2026-12-18-chg-0000000z.yaml', undefined);
    expect(await problems()).toEqual([]);
  });
});

describe('a claim that is not what its records say', () => {
  const differs = (field: string, value: string): string => `claim ${bulk} has another ${field} than ${addedFile}, which brought it: put back ${value}`;

  it.each<[string, (all: string) => string, string]>([
    ['text', (all) => all.replace('Five or more', 'Six or more'), differs('text', `"${text}"`)],
    ['kind', (all) => all.replace('kind: rule', 'kind: edge-case'), differs('kind', '"rule"')],
    ['audience', (all) => all.replace('audience: both', 'audience: technical'), differs('audience', '"both"')],
    ['status', (all) => all.replace('status: inferred', 'status: confirmed'), differs('status', '"inferred"')],
    [
      'sources',
      (all) => all.replace('ref: SHOP-12', 'ref: SHOP-13'),
      `claim ${bulk} has other sources than ${addedFile}, which brought it: put back those of that record`,
    ],
    [
      'the value of its code',
      (all) => all.replace('fingerprint: v1:as it is', 'fingerprint: v1:other'),
      `claim ${bulk} is tied to ${code} with another fingerprint than ${linkedFile}: put back "v1:as it is"`,
    ],
    [
      'what counts of its code',
      (all) => all.replace('mode: body', 'mode: signature'),
      `claim ${bulk} is tied to ${code} with another mode than ${linkedFile}: put back "body"`,
    ],
    [
      'the strength of its test',
      (all) => all.replace('strength: asserts-real', 'strength: runs-only'),
      `claim ${bulk} is tied to ${test} with another strength than ${linkedFile}: put back "asserts-real"`,
    ],
    [
      'a strength that is not there any more',
      (all) => all.replace(/ +strength: asserts-real\n/, ''),
      `claim ${bulk} is tied to ${test} with another strength than ${linkedFile}: put back "asserts-real"`,
    ],
    [
      'a tie that is there twice',
      (all) => all.replace(/( {6}- target: src[^\n]*\n(?: {8}.*\n)+)/, '$1$1'),
      `claim ${bulk} is tied more than once to ${code}: leave only one of those ties`,
    ],
  ])('is named with what is different: %s', async (_what, change, problem) => {
    await edit('capability', 'order-pricing', change);
    expect((await lintStore(store))).toEqual([{ file: pricing, problem }]);
    expect((await checkClaims(context)).problems).toEqual([{ file: pricing, problem }]);
  });

  it('is named when the change that it names is of another claim, or was discarded', async () => {
    await edit('capability', 'order-pricing', (all) => all.replace('changeId: chg-00000001', 'changeId: chg-00000003'));
    expect(await problems()).toEqual([
      { file: pricing, problem: `claim ${bulk} refers to change chg-00000003, and changes/2026-12-17-chg-00000003.yaml did not bring it: put back chg-00000001` },
    ]);
    await edit('capability', 'order-pricing', (all) => all.replace('changeId: chg-00000003', 'changeId: chg-00000001'));
    await edit('change', added, (all) => all.replace('status: applied', 'status: discarded'));
    expect(await problems()).toEqual([
      { file: pricing, problem: `claim ${bulk} refers to change chg-00000001, and ${addedFile} was discarded: take the claim out, or put that record back from git as it was` },
    ]);
  });

  it('is what its records say when two of them tied it to the same code with another value', async () => {
    await store.write(
      'change',
      '2026-12-18-chg-0000000z',
      (await read('change', linked)).replace('chg-00000005', 'chg-0000000z').replace('recordedAt: 2026-12-17', 'recordedAt: 2026-12-18').replaceAll('v1:as it is', 'v1:later'),
    );
    expect(await problems()).toEqual([]);
  });
});

describe('a file with another name', () => {
  const good = `${added}.yaml`;

  it.each([`${added}.yml`, `${added}.YAML`, 'chg-00000001.yaml', '2026-12-18-chg-00000001.yaml', '2026-12-17-chg-0000000a.yaml', 'a copy.yaml'])(
    'counts when it is a change record, and the name that it must have is said: %s',
    async (name) => {
      const all = await read('change', added);
      instead.set(`change/${good}`, undefined).set(`change/${name}`, { name, ok: true, text: all });
      expect(await problems()).toEqual([{ file: `changes/${name}`, problem: `must be called ${good}` }]);

      // With the good one there, the good one counts: the other one has a text that is not the one of the claim.
      instead.clear();
      instead.set(`change/${name}`, { name, ok: true, text: all.replace('Five or more', 'Six or more') });
      expect(await problems()).toEqual([
        { file: `changes/${name}`, problem: `change id chg-00000001 is also used in ${addedFile}, which has the right name and counts: compare them and keep one` },
      ]);
    },
  );

  it('is never to be put in the place of another one', async () => {
    const all = await read('change', added);
    instead.set(`change/${good}`, { name: good, ok: true, text: '' }).set(`change/${added}.yml`, { name: `${added}.yml`, ok: true, text: all });
    expect(await problems()).toEqual([
      { file: addedFile, problem: `is empty: ${putBack}` },
      { file: `changes/${added}.yml`, problem: `must be called ${good}, and ${addedFile} is there too: compare them and keep one, with that name` },
    ]);
  });

  it('of a record with no operation, which has no day, is good with any day', async () => {
    const empty = (await read('change', added)).replace(/delta:\n[^]*(?=^status:)/m, 'delta: []\n').replace('chg-00000001', 'chg-0000000z');
    await store.write('change', '2026-01-01-chg-0000000z', empty);
    expect(await problems()).toEqual([]);
    instead.set('change/2026-01-01-chg-0000000z.yaml', undefined).set('change/z.yaml', { name: 'z.yaml', ok: true, text: empty });
    expect(await problems()).toEqual([{ file: 'changes/z.yaml', problem: 'must be called by its day and its id, as in 2026-12-17-chg-0000000z.yaml' }]);
  });

  it('is read when it is a capability, and its claims are checked, unless the one with the good name is there', async () => {
    const all = await read('capability', 'order-pricing');
    const misnamed = { name: 'order-pricing.yml', ok: true, text: all } as const;
    instead.set('capability/order-pricing.yaml', undefined).set('capability/order-pricing.yml', misnamed);
    expect(await problems()).toEqual([{ file: 'capabilities/order-pricing.yml', problem: 'must be called order-pricing.yaml' }]);

    instead.clear();
    instead.set('capability/order-pricing.yml', { ...misnamed, text: all.replace('Five or more', 'Six or more') });
    expect(await problems()).toEqual([
      { file: 'capabilities/order-pricing.yml', problem: `must be called order-pricing.yaml, and ${pricing} is there too: compare them and keep one, with that name` },
    ]);
  });
});
