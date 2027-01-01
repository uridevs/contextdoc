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
  showCapability,
  type Anchoring,
  type LintProblem,
  type LinkContext,
  type Store,
  type StoreFile,
} from '../../src/index.js';
import { asShown, asLintNames } from '../as-shown.js';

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
  const found = await checkClaims(context);
  expect({ ...found, problems: asLintNames(found.problems) }).toMatchObject({ problems: asLintNames(said), checked });
  return asShown(said);
}

const keepOne = 'compare them and keep one, with that name and everything that any of them has: the claims, and of each one its ties to code and to tests';
const sameNameAs = (name: string, others: string): string => `would take the same name, ${name}, as ${others}: compare them before you take one out`;
const cannotBeRead = (file: string): string => `But ${file} is there and cannot be read: do first what its line says, and then run ctxdoc lint again`;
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
        problem: `ties claim ${bulk}, which is in no capability and which no change record brings: put both back from git, but not over another file, or delete this record if the claim never was there`,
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
      { file: pricing, problem: `may have these claims, which change records brought and are in no capability that can be read: ${bulk}, ${tax}. Mend this file first` },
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
      { file: pricing, problem: `claim ${bulk} refers to change chg-00000001, which has no change record: put back ${addedFile}, for example from git. If nobody has that record, ctxdoc check says what to do` },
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
      ['extra: unknown key', 'has a field or an operation that this version does not know: update ContextDoc to read it'],
    ],
    [
      'is of a newer version, and is never to be deleted',
      (all) => ({ name: `${added}.yaml`, ok: true, text: all.replace('contextdoc: 1', 'contextdoc: 2') }),
      ['contextdoc: written by a newer ContextDoc (format 2): update ContextDoc to read it'],
    ],
  ])('is named with its own words, and so is the claim that nobody can compare with it: %s', async (_what, made, expected) => {
    instead.set(`change/${added}.yaml`, made(await read('change', added)));
    const its = `refers to change chg-00000001, and ${addedFile} cannot be read: mend that file first`;
    expect(await problems()).toEqual([...expected.map((problem) => ({ file: addedFile, problem })), { file: pricing, problem: `claim ${bulk} ${its}` }]);

    // Without the record, a text changed by hand is not seen: so it is not shown as good, changed or not (ADR-0024).
    await edit('capability', 'order-pricing', (all) => all.replace('Five or more', 'Six or more'));
    for (const [reader, status] of [[{ store, anchoring }, 'inferred'], [{ store }, 'not-checked']] as const) {
      const { claims } = await showCapability(reader, 'order-pricing');
      expect(claims.map((claim) => claim.status)).toEqual(['in-doubt', status]);
      expect(claims[0]?.why?.records).toEqual([its]);
    }
  });

  it('is named by the ties that it made, when it is one of link', async () => {
    instead.set(`change/${linked}.yaml`, undefined);
    expect(await problems()).toEqual([
      {
        file: pricing,
        problem: `claim ${bulk} is tied to ${code}; ${test}, and no change record that can be read says so: put back the one that is missing, for example from git but not over another file. If it cannot be, ctxdoc check says what to do`,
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
        { file: `changes/${name}`, problem: `change id chg-00000001 is also used in ${addedFile}, which has the right name and counts: ${keepOne}` },
      ]);
    },
  );

  it('is never to be put in the place of another one', async () => {
    const all = await read('change', added);
    instead.set(`change/${good}`, { name: good, ok: true, text: '' }).set(`change/${added}.yml`, { name: `${added}.yml`, ok: true, text: all });
    expect(await problems()).toEqual([
      { file: addedFile, problem: `is empty: ${putBack}` },
      { file: addedFile, problem: sameNameAs(good, `changes/${added}.yml`) },
      { file: `changes/${added}.yml`, problem: `must be called ${good}. ${cannotBeRead(addedFile)}` },
    ]);
  });

  it('of a record with no operation, which has no day, is good with any day', async () => {
    const empty = (await read('change', added)).replace(/delta:\n[^]*(?=^status:)/m, 'delta: []\n').replace('chg-00000001', 'chg-0000000z');
    await store.write('change', '2026-01-01-chg-0000000z', empty);
    expect(await problems()).toEqual([]);
    instead.set('change/2026-01-01-chg-0000000z.yaml', undefined).set('change/z.yaml', { name: 'z.yaml', ok: true, text: empty });
    expect(await problems()).toEqual([{ file: 'changes/z.yaml', problem: 'must be called by its day and its id, as in 2026-12-17-chg-0000000z.yaml' }]);
  });

  it('is read when it is a capability, and its claims are checked, also when the one with the good name is there', async () => {
    const all = await read('capability', 'order-pricing');
    const misnamed = { name: 'order-pricing.yml', ok: true, text: all } as const;
    instead.set('capability/order-pricing.yaml', undefined).set('capability/order-pricing.yml', misnamed);
    expect(await problems()).toEqual([{ file: 'capabilities/order-pricing.yml', problem: 'must be called order-pricing.yaml' }]);

    instead.clear();
    instead.set('capability/order-pricing.yml', { ...misnamed, text: all.replace('Five or more', 'Six or more') });
    expect(await problems()).toEqual([
      { file: 'capabilities/order-pricing.yml', problem: `must be called order-pricing.yaml, and ${pricing} is there too: ${keepOne}` },
      { file: 'capabilities/order-pricing.yml', problem: `claim ${bulk} has another text than ${addedFile}, which brought it: put back "${text}"` },
    ]);
  });
});

describe('two files that would take the same name', () => {
  const file = (name: string, all: string): StoreFile => ({ name, ok: true, text: all });
  const together = (name: string, ...others: string[]): string =>
    `must be called ${name}, and ${others.join(' and ')} ${others.length === 1 ? 'is' : 'are'} there too: ${keepOne}`;
  const capabilities = (...names: string[]): string[] => names.map((name) => `capabilities/${name}`);
  const [yml, upper] = ['order-pricing.yml', 'order-pricing.YAML'];

  it('are both named with the other one, and the claims dealt out between them are all checked', async () => {
    const all = await read('capability', 'order-pricing');
    instead.set('capability/order-pricing.yaml', undefined).set(`capability/${yml}`, file(yml, without(tax)(all))).set(`capability/${upper}`, file(upper, without(bulk)(all)));
    expect(await problems()).toEqual([
      { file: `capabilities/${upper}`, problem: together('order-pricing.yaml', `capabilities/${yml}`) },
      { file: `capabilities/${yml}`, problem: together('order-pricing.yaml', `capabilities/${upper}`) },
    ]);
  });

  it('are named with the one that has the good name too, and no claim is said to be missing or used twice', async () => {
    const all = await read('capability', 'order-pricing');
    instead.set('capability/order-pricing.yaml', file('order-pricing.yaml', without(tax)(all))).set(`capability/${yml}`, file(yml, all)).set(`capability/${upper}`, file(upper, without(bulk)(all)));
    expect(await problems()).toEqual([
      { file: `capabilities/${upper}`, problem: together('order-pricing.yaml', ...capabilities('order-pricing.yaml', yml)) },
      { file: `capabilities/${yml}`, problem: together('order-pricing.yaml', ...capabilities(upper, 'order-pricing.yaml')) },
    ]);
  });

  it('are said to be so when the other one cannot be read', async () => {
    const all = await read('capability', 'order-pricing');
    instead.set('capability/order-pricing.yaml', undefined).set(`capability/${yml}`, { name: yml, ok: false, problem: 'cannot be opened' }).set(`capability/${upper}`, file(upper, all));
    expect(await problems()).toEqual([
      { file: `capabilities/${upper}`, problem: `must be called order-pricing.yaml. ${cannotBeRead(`capabilities/${yml}`)}` },
      { file: `capabilities/${yml}`, problem: 'cannot be opened' },
      { file: `capabilities/${yml}`, problem: sameNameAs('order-pricing.yaml', `capabilities/${upper}`) },
    ]);
  });

  it('are both named with the other one when neither can be read', async () => {
    instead.set('capability/order-pricing.yaml', undefined).set(`capability/${yml}`, file(yml, '')).set(`capability/${upper}`, file(upper, 'a: [\n'));
    const said = (await problems(0)).filter(({ problem }) => problem.startsWith('would take'));
    expect(said).toEqual([
      { file: `capabilities/${upper}`, problem: sameNameAs('order-pricing.yaml', `capabilities/${yml}`) },
      { file: `capabilities/${yml}`, problem: sameNameAs('order-pricing.yaml', `capabilities/${upper}`) },
    ]);
  });

  it('are not told to change their name for the one of their id, when it is the same id', async () => {
    const all = await read('capability', 'order-pricing');
    const either = (name: string, other: string): string =>
      `id order-pricing is not the file name ${name}, and capabilities/${other}.yaml is there too: give this one the id ${name}, or compare them and keep one, called order-pricing.yaml, with everything that any of them has: the claims, and of each one its ties to code and to tests`;
    instead.set('capability/order-pricing.yaml', undefined).set('capability/billing.yaml', file('billing.yaml', without(tax)(all))).set('capability/invoices.yaml', file('invoices.yaml', without(bulk)(all)));
    expect(await problems()).toEqual([
      { file: 'capabilities/billing.yaml', problem: either('billing', 'invoices') },
      { file: 'capabilities/invoices.yaml', problem: either('invoices', 'billing') },
    ]);
  });

  it('are named when they are two of one change record, and either one is good for its claim', async () => {
    const all = await read('change', added);
    const other = all.replace('Five or more', 'Six or more');
    for (const [one, two] of [[all, other], [other, all]] as const) {
      instead.set(`change/${added}.yaml`, undefined).set(`change/${added}.YAML`, file(`${added}.YAML`, one)).set(`change/${added}.yml`, file(`${added}.yml`, two));
      expect(await problems()).toEqual([
        { file: `changes/${added}.YAML`, problem: together(`${added}.yaml`, `changes/${added}.yml`) },
        { file: `changes/${added}.yml`, problem: together(`${added}.yaml`, `changes/${added}.YAML`) },
      ]);
    }
  });

  it('have every claim that any of them brought, when they are of one change record', async () => {
    const all = await read('change', added);
    const taxOnly = (await read('change', '2026-12-17-chg-00000003')).replaceAll('chg-00000003', 'chg-00000001');
    await edit('capability', 'order-pricing', (text) => text.replace('changeId: chg-00000003', 'changeId: chg-00000001'));
    instead.set('change/2026-12-17-chg-00000003.yaml', undefined);

    instead.set(`change/${added}.yml`, file(`${added}.yml`, taxOnly));
    expect(await problems()).toEqual([
      { file: `changes/${added}.yml`, problem: `change id chg-00000001 is also used in ${addedFile}, which has the right name and counts: ${keepOne}` },
    ]);

    instead.set(`change/${added}.yaml`, undefined).set(`change/${added}.YAML`, file(`${added}.YAML`, all));
    expect(await problems()).toEqual([
      { file: `changes/${added}.YAML`, problem: together(`${added}.yaml`, `changes/${added}.yml`) },
      { file: `changes/${added}.yml`, problem: together(`${added}.yaml`, `changes/${added}.YAML`) },
    ]);
  });
});

describe('a name that a file with another thing has', () => {
  const file = (name: string, all: string): StoreFile => ({ name, ok: true, text: all });
  const [one, three, five] = [1, 3, 5].map((id) => `2026-12-17-chg-0000000${String(id)}`) as [string, string, string];
  const first = (path: string, what: string): string => `But ${path} holds another ${what}: give that one its own name first, as its line says`;
  const round = (path: string, what: string, name: string): string =>
    `But ${path} holds another ${what}, and their names go round: call this one aside-${name} first, which no file has, and ${name} when that name is free`;

  /** Gives each record the name of another one. */
  async function deal(names: Record<string, string>): Promise<void> {
    for (const id of [one, three, five]) instead.set(`change/${id}.yaml`, undefined);
    for (const [name, id] of Object.entries(names)) instead.set(`change/${name}`, file(name, await read('change', id)));
  }

  it('is not to be taken before that one has its own: a record in the place of another one', async () => {
    await deal({ [`${three}.yml`]: three, [`${three}.yaml`]: one, [`${five}.yaml`]: five });
    expect(await problems()).toEqual([
      { file: `changes/${three}.yaml`, problem: `must be called ${one}.yaml` },
      { file: `changes/${three}.yml`, problem: `must be called ${three}.yaml. ${first(`changes/${three}.yaml`, 'change, chg-00000001')}` },
    ]);
  });

  it('is given with one that goes aside first when two records have each the name of the other', async () => {
    await deal({ [`${one}.yaml`]: three, [`${three}.yaml`]: one, [`${five}.yaml`]: five });
    expect(await problems()).toEqual([
      { file: `changes/${one}.yaml`, problem: `must be called ${three}.yaml. ${first(`changes/${three}.yaml`, 'change, chg-00000001')}` },
      { file: `changes/${three}.yaml`, problem: `must be called ${one}.yaml. ${round(`changes/${one}.yaml`, 'change, chg-00000003', `${one}.yaml`)}` },
    ]);
  });

  it('is given with one that goes aside first when three records are in a ring', async () => {
    await deal({ [`${one}.yaml`]: three, [`${three}.yaml`]: five, [`${five}.yaml`]: one, [`aside-${one}.yaml`]: five });
    const said = await problems();
    expect(said.filter(({ problem }) => problem.includes('go round'))).toEqual([
      {
        file: `changes/${five}.yaml`,
        problem: `must be called ${one}.yaml. ${round(`changes/${one}.yaml`, 'change, chg-00000003', `${one}.yaml`).replace('call this one aside-', 'call this one aside-2-')}`,
      },
    ]);
    expect(said).toHaveLength(4);
  });

  it('is not to be taken by a record that is put back from git', async () => {
    await deal({ [`${three}.yaml`]: one, [`${five}.yaml`]: five });
    expect(await problems()).toEqual([
      { file: `changes/${three}.yaml`, problem: `must be called ${one}.yaml` },
      {
        file: pricing,
        problem: `claim ${tax} refers to change chg-00000003, which has no change record: put back changes/${three}.yaml, for example from git. ${first(`changes/${three}.yaml`, 'change, chg-00000001')}. If nobody has that record, ctxdoc check says what to do`,
      },
    ]);
  });

  it('is said of two capabilities too, and neither is told to take the id of the other', async () => {
    const all = await read('capability', 'order-pricing');
    const billing = without(tax)(without(bulk)(all)).replace('id: order-pricing', 'id: billing');
    instead.set('capability/order-pricing.yaml', file('order-pricing.yaml', billing)).set('capability/billing.yaml', file('billing.yaml', all));
    expect(await problems()).toEqual([
      {
        file: 'capabilities/billing.yaml',
        problem: `id order-pricing is not the file name billing: call it order-pricing.yaml. ${first(pricing, 'capability, billing')}`,
      },
      {
        file: pricing,
        problem: `id billing is not the file name order-pricing: call it billing.yaml. ${round('capabilities/billing.yaml', 'capability, order-pricing', 'billing.yaml')}`,
      },
    ]);
    instead.delete('capability/billing.yaml');
    instead.set('capability/order-pricing.yml', file('order-pricing.yml', all));
    expect(await problems()).toEqual([
      { file: pricing, problem: 'id billing is not the file name order-pricing: call it billing.yaml' },
      { file: 'capabilities/order-pricing.yml', problem: `must be called order-pricing.yaml. ${first(pricing, 'capability, billing')}` },
    ]);
  });
});

describe('the ties of two files of one change record', () => {
  const other = 'src/pricing.ts#roundPrice';
  it.each([linked, 'a copy'])('all count, whichever file has them: the record %s', async (name) => {
    const all = await read('change', linked);
    await edit('capability', 'order-pricing', (text) => text.replace(/( {6}- target: src[^\n]*\n(?: {8}.*\n)+)/, (tie) => tie + tie.replace(code, other)));
    if (name !== linked) instead.set(`change/${linked}.yaml`, undefined).set(`change/${name}.yaml`, { name: `${name}.yaml`, ok: true, text: all });
    instead.set(`change/${linked}.yml`, { name: `${linked}.yml`, ok: true, text: all.replace(code, other) });
    expect((await problems()).filter(({ file }) => file === pricing)).toEqual([]);
  });
});

describe('a capability that is not valid', () => {
  it.each<[string, (all: string) => string, unknown]>([
    ['its YAML', (all) => `${all}a: [\n`, expect.stringMatching(/^line \d+: /)],
    ['a value', (all) => all.replace('kind: rule', 'kind: rul'), expect.stringMatching(/^claims\[0\]\.kind: /)],
  ])('is named with what to do: %s', async (_what, change, problem) => {
    await edit('capability', 'order-pricing', change);
    expect((await problems(0)).slice(0, 2)).toEqual([
      { file: pricing, problem },
      { file: pricing, problem: 'cannot be read as a capability: correct that, or put it back from git as it was, or take it out of capabilities/ if it never was one' },
    ]);
  });
});
