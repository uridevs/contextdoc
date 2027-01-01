import { asShown } from '../as-shown.js';
import { describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  createMemoryStore,
  documentPath,
  encodeId,
  initStore,
  lintStore,
  listCapabilities,
  parseDocument,
  readCapability,
  serializeDocument,
  type AddClaimInput,
  type Clock,
  type IdSource,
  type Store,
} from '../../src/index.js';

const clock: Clock = { now: () => new Date('2026-12-17T10:00:00.250Z') };

function counterIds(): IdSource {
  let next = 0;
  return {
    next(prefix) {
      next += 1;
      return encodeId(prefix, [0, 0, 0, 0, next]);
    },
  };
}

const ada = { type: 'human', name: 'Ada Lovelace' } as const;
const atCommit = '0123456789abcdef0123456789abcdef01234567';

async function newStore(): Promise<Store> {
  const store = createMemoryStore();
  await initStore(store, { project: 'sample-app' });
  await addCapability(store, {
    id: 'order-pricing',
    title: 'Order pricing',
    summary: 'How the price of an order is computed.',
    owners: ['Zoe Example', 'Ada Example'],
    paths: ['src/pricing.ts'],
  });
  return store;
}

const bulkRule: AddClaimInput = {
  capability: 'order-pricing',
  kind: 'rule',
  audience: 'both',
  text: 'Five or more copies of one title get 10% off that title.',
  sources: [{ type: 'ticket', ref: 'SHOP-12' }],
  alternatives: [],
  actor: ada,
  atCommit,
};

async function errorOf(action: () => Promise<unknown>): Promise<CommandError> {
  try {
    await action();
  } catch (error) {
    if (error instanceof CommandError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a CommandError');
}

describe('encodeId', () => {
  it('writes a prefix and 8 characters of lowercase Crockford base32 from 5 bytes', () => {
    expect(encodeId('clm', [0, 0, 0, 0, 0])).toBe('clm-00000000');
    expect(encodeId('chg', [255, 255, 255, 255, 255])).toBe('chg-zzzzzzzz');
    expect(encodeId('clm', [0x08, 0x42, 0x10, 0x84, 0x21])).toBe('clm-11111111');
  });

  it('refuses anything but 5 bytes', () => {
    expect(() => encodeId('clm', [1, 2, 3])).toThrow('an id needs 5 bytes');
  });
});

describe('documentPath', () => {
  it('names each document as the layout of docs/architecture.md does', () => {
    expect(documentPath('settings', 'contextdoc')).toBe('contextdoc.yaml');
    expect(documentPath('capability', 'order-pricing')).toBe('capabilities/order-pricing.yaml');
    expect(documentPath('change', '2026-12-17-chg-00000001')).toBe('changes/2026-12-17-chg-00000001.yaml');
    expect(documentPath('view', 'order-pricing.product')).toBe('views/order-pricing.product.md');
  });
});

describe('initStore', () => {
  it('writes contextdoc.yaml with the format version and the project', async () => {
    const store = createMemoryStore();
    await initStore(store, { project: 'sample-app' });

    expect(await store.read('settings', 'contextdoc')).toBe('contextdoc: 1\nproject: sample-app\n');
  });

  it('refuses to overwrite an existing store', async () => {
    const store = await newStore();
    const error = await errorOf(() => initStore(store, { project: 'other' }));

    expect(error.message).toBe('a ContextDoc store already exists here (contextdoc.yaml)');
    expect(await store.read('settings', 'contextdoc')).toBe('contextdoc: 1\nproject: sample-app\n');
  });
});

describe('addCapability', () => {
  it('writes the capability with no claims, owners and paths sorted', async () => {
    const store = await newStore();

    expect(await store.read('capability', 'order-pricing')).toBe(
      [
        'contextdoc: 1',
        'id: order-pricing',
        'title: Order pricing',
        'summary: How the price of an order is computed.',
        'owners:',
        '  - Ada Example',
        '  - Zoe Example',
        'paths:',
        '  - src/pricing.ts',
        'claims: []',
        '',
      ].join('\n'),
    );
  });

  it('refuses an id that exists', async () => {
    const store = await newStore();
    const error = await errorOf(() =>
      addCapability(store, { id: 'order-pricing', title: 'Other', summary: 'Other.', owners: [], paths: [] }),
    );

    expect(error.message).toBe('capability order-pricing already exists (capabilities/order-pricing.yaml)');
  });

  it('refuses an id that is not a kebab-case slug, naming the rule', async () => {
    const store = await newStore();
    const error = await errorOf(() =>
      addCapability(store, { id: 'Order_Pricing', title: 'T', summary: 'S.', owners: [], paths: [] }),
    );

    expect(error.message).toBe('the capability is not valid');
    expect(error.problems).toEqual(['id: must be a kebab-case slug of at most 64 characters']);
    expect(await store.list('capability')).toEqual(['order-pricing']);
  });

  it.each(['marta@example.com', 'Marta Example <marta@example.com>', 'marta＠example.com'])(
    'refuses an owner with an e-mail, %s, without repeating it, and writes nothing',
    async (owner) => {
      const store = await newStore();
      const error = await errorOf(() =>
        addCapability(store, { id: 'billing', title: 'Billing', summary: 'Invoices.', owners: ['Ada Example', owner], paths: [] }),
      );

      expect(error.message).toBe('the capability is not valid');
      expect(error.problems).toEqual(['owners[1]: must be a name or a team such as @acme/payments, and not an e-mail']);
      expect(await store.list('capability')).toEqual(['order-pricing']);
    },
  );

  it('takes a name or a team as an owner', async () => {
    const store = await newStore();
    const owners = ['@acme/payments', 'Marta Example'];
    await addCapability(store, { id: 'billing', title: 'Billing', summary: 'Invoices.', owners, paths: [] });

    expect((await readCapability(store, 'billing')).owners).toEqual(owners);
  });
});

describe('addClaim', () => {
  it('writes a manual change record with one add operation, then the claim, inferred, in the capability', async () => {
    const store = await newStore();
    const { claim, changeRecord } = await addClaim({ store, clock, ids: counterIds() }, bulkRule);

    expect(claim).toEqual({
      id: 'clm-00000002',
      kind: 'rule',
      audience: 'both',
      text: bulkRule.text,
      status: 'inferred',
      anchors: [],
      sources: [{ type: 'ticket', ref: 'SHOP-12' }],
      provenance: { recordedBy: ada, recordedAt: '2026-12-17T10:00:00Z', changeId: 'chg-00000001', atCommit },
    });
    expect(changeRecord).toEqual({
      contextdoc: 1,
      id: 'chg-00000001',
      origin: 'manual',
      actor: ada,
      intent: 'Add a rule to order-pricing by hand.',
      decisions: [],
      rules: [],
      refs: { commits: [] },
      files: [],
      delta: [{ op: 'add', claim }],
      status: 'applied',
    });
    expect(await store.list('change')).toEqual(['2026-12-17-chg-00000001']);
    expect(await store.read('change', '2026-12-17-chg-00000001')).toBe(serializeDocument('changeRecord', changeRecord));
    const capability = parseDocument('capability', (await store.read('capability', 'order-pricing')) ?? '');
    expect(capability.ok && capability.value.claims).toEqual([claim]);
  });

  it('keeps the claims in the order they were added', async () => {
    const store = await newStore();
    const context = { store, clock, ids: counterIds() };
    await addClaim(context, bulkRule);
    await addClaim(context, { ...bulkRule, kind: 'purpose', text: 'Price an order.' });

    expect((await readCapability(store, 'order-pricing')).claims.map((claim) => claim.text)).toEqual([
      bulkRule.text,
      'Price an order.',
    ]);
  });

  it('records the alternatives of a decision', async () => {
    const store = await newStore();
    const { claim } = await addClaim(
      { store, clock, ids: counterIds() },
      { ...bulkRule, kind: 'decision', text: 'Tax after the discount.', alternatives: ['Tax first.'] },
    );

    expect(claim.alternatives).toEqual(['Tax first.']);
  });

  it('accepts alternatives only for a decision', async () => {
    const store = await newStore();
    const error = await errorOf(() =>
      addClaim({ store, clock, ids: counterIds() }, { ...bulkRule, alternatives: ['Something else.'] }),
    );

    expect(error.message).toBe('alternatives are accepted only for a decision');
    expect(await store.list('change')).toEqual([]);
  });

  it('requires at least one source', async () => {
    const store = await newStore();
    const error = await errorOf(() => addClaim({ store, clock, ids: counterIds() }, { ...bulkRule, sources: [] }));

    expect(error.message).toBe('a claim needs at least one source');
    expect(await store.list('change')).toEqual([]);
  });

  it('refuses a capability that does not exist, and writes nothing', async () => {
    const store = await newStore();
    const error = await errorOf(() =>
      addClaim({ store, clock, ids: counterIds() }, { ...bulkRule, capability: 'billing' }),
    );

    expect(error.message).toBe('capability billing does not exist (capabilities/billing.yaml)');
    expect(await store.list('change')).toEqual([]);
  });

  it('refuses an invalid claim, naming the field, and writes nothing', async () => {
    const store = await newStore();
    const error = await errorOf(() =>
      addClaim({ store, clock, ids: counterIds() }, { ...bulkRule, kind: 'wish' as AddClaimInput['kind'] }),
    );

    expect(error.message).toBe('the claim is not valid');
    expect(error.problems).toEqual([
      'kind: Invalid option: expected one of "purpose"|"rule"|"edge-case"|"decision"|"constraint"',
    ]);
    expect(await store.list('change')).toEqual([]);
  });
});

describe('listCapabilities', () => {
  it('lists every capability with its claim counts by status', async () => {
    const store = await newStore();
    await addCapability(store, { id: 'billing', title: 'Billing', summary: 'Invoices.', owners: [], paths: [] });
    const context = { store, clock, ids: counterIds() };
    await addClaim(context, bulkRule);
    await addClaim(context, { ...bulkRule, text: 'Tax after discount.' });

    expect(await listCapabilities({ store })).toEqual([
      {
        id: 'billing',
        title: 'Billing',
        claims: { proposed: 0, inferred: 0, confirmed: 0, 'in-doubt': 0, 'not-checked': 0, retired: 0 },
      },
      {
        id: 'order-pricing',
        title: 'Order pricing',
        claims: { proposed: 0, inferred: 2, confirmed: 0, 'in-doubt': 0, 'not-checked': 0, retired: 0 },
      },
    ]);
  });

  it('refuses a capability file that does not pass its schema, naming the file', async () => {
    const store = await newStore();
    await store.write('capability', 'broken', 'contextdoc: 1\nid: broken\n');
    const error = await errorOf(() => listCapabilities({ store }));

    expect(error.message).toBe('capabilities/broken.yaml cannot be read');
    expect(error.problems).toContain('title: Invalid input: expected string, received undefined');
  });
});

describe('lintStore', () => {
  const notSettings = 'cannot be read as the settings of the store: correct that, or put it back from git as it was';
  const notACapability =
    'cannot be read as a capability: correct that, or put it back from git as it was, or take it out of capabilities/ if it never was one';

  async function storeWithClaims(): Promise<Store> {
    const store = await newStore();
    const context = { store, clock, ids: counterIds() };
    await addClaim(context, bulkRule);
    return store;
  }

  it('finds nothing in a store the commands wrote', async () => {
    expect(await lintStore(await storeWithClaims())).toEqual([]);
  });

  it('reports a file that does not pass its schema', async () => {
    const store = await storeWithClaims();
    await store.write('settings', 'contextdoc', 'contextdoc: 1\nproject: sample-app\nowner: ada\n');

    expect(asShown(await lintStore(store))).toEqual([
      { file: 'contextdoc.yaml', problem: 'owner: unknown key' },
      { file: 'contextdoc.yaml', problem: notSettings },
    ]);
  });

  it('names the file and the line of a YAML syntax error', async () => {
    const store = await storeWithClaims();
    await store.write('settings', 'contextdoc', 'contextdoc: 1\nproject: [sample-app\n');
    await store.write('capability', 'billing', 'contextdoc: 1\nid: billing\ntitle: *missing\n');

    expect(asShown(await lintStore(store))).toEqual([
      {
        file: 'contextdoc.yaml',
        problem: 'line 3: Flow sequence in block collection must be sufficiently indented and end with a ]',
      },
      { file: 'contextdoc.yaml', problem: notSettings },
      {
        file: 'capabilities/billing.yaml',
        problem: 'line 3: Unresolved alias (the anchor must be set before the alias): missing',
      },
      { file: 'capabilities/billing.yaml', problem: notACapability },
    ]);
  });

  it('checks the claims of a capability that fails its schema against the other files', async () => {
    const store = await storeWithClaims();
    const text = (await store.read('capability', 'order-pricing')) ?? '';
    await store.write(
      'capability',
      'billing',
      text.replace('id: order-pricing', 'id: billing').replace(/^title: .*\n/m, '').replace('chg-00000001', 'chg-00000009'),
    );

    expect(asShown(await lintStore(store))).toEqual([
      { file: 'capabilities/billing.yaml', problem: 'title: Invalid input: expected string, received undefined' },
      { file: 'capabilities/billing.yaml', problem: notACapability },
      {
        file: 'capabilities/billing.yaml',
        problem:
          'claim clm-00000002 refers to change chg-00000009, which has no change record: put back changes/2026-12-17-chg-00000009.yaml, for example from git. If nobody has that record, ctxdoc check says what to do once this file can be read',
      },
      {
        file: 'capabilities/order-pricing.yaml',
        problem: 'claim id clm-00000002 is also used in capabilities/billing.yaml: mend first capabilities/billing.yaml, which cannot be read whole, and then leave it only once, as its change record says, with every tie that any of them has',
      },
    ]);
  });

  it('does not call a change record missing when its file is there and fails its schema', async () => {
    const store = await storeWithClaims();
    const file = '2026-12-17-chg-00000001';
    const text = (await store.read('change', file)) ?? '';
    await store.write('change', file, `${text}extra: 1\n`);

    expect((await lintStore(store)).map(({ problem }) => problem).join('\n')).not.toContain('has no change record');
    expect((await lintStore(store)).map((found) => found.file)).toEqual([`changes/${file}.yaml`, `changes/${file}.yaml`, 'capabilities/order-pricing.yaml']);

    await store.write('change', file, 'id: [\n');
    expect((await lintStore(store)).map((found) => found.file)).toEqual([`changes/${file}.yaml`, `changes/${file}.yaml`, 'capabilities/order-pricing.yaml']);
  });

  it('reads no claims from a capability written by a newer ContextDoc', async () => {
    const store = await storeWithClaims();
    const text = (await store.read('capability', 'order-pricing')) ?? '';
    await store.write('capability', 'billing', text.replace('contextdoc: 1', 'contextdoc: 2'));

    expect(asShown(await lintStore(store))).toEqual([
      { file: 'capabilities/billing.yaml', problem: 'contextdoc: written by a newer ContextDoc (format 2): update ContextDoc to read it' },
    ]);
  });

  it('reports a claim with no source', async () => {
    const store = await storeWithClaims();
    const capability = await readCapability(store, 'order-pricing');
    const [claim] = capability.claims;
    await store.write(
      'capability',
      'order-pricing',
      serializeDocument('capability', { ...capability, claims: claim ? [{ ...claim, sources: [] }] : [] }),
    );

    expect(asShown(await lintStore(store))).toEqual([
      { file: 'capabilities/order-pricing.yaml', problem: 'claim clm-00000002 has no source: put back the one of its change record' },
      {
        file: 'capabilities/order-pricing.yaml',
        problem:
          'claim clm-00000002 has other sources than changes/2026-12-17-chg-00000001.yaml, which brought it: put back those of that record',
      },
    ]);
  });

  it('reports an id used twice', async () => {
    const store = await storeWithClaims();
    const capability = await readCapability(store, 'order-pricing');
    await store.write(
      'capability',
      'billing',
      serializeDocument('capability', { ...capability, id: 'billing', title: 'Billing' }),
    );

    expect(asShown(await lintStore(store))).toEqual([
      {
        file: 'capabilities/order-pricing.yaml',
        problem: 'claim id clm-00000002 is also used in capabilities/billing.yaml: leave it only once, as its change record says, with every tie that any of them has',
      },
    ]);
  });

  it('reports a change id used twice', async () => {
    const store = await storeWithClaims();
    const text = (await store.read('change', '2026-12-17-chg-00000001')) ?? '';
    await store.write('change', '2026-12-18-chg-00000001', text);

    expect(asShown(await lintStore(store))).toEqual([
      {
        file: 'changes/2026-12-18-chg-00000001.yaml',
        problem:
          'change id chg-00000001 is also used in changes/2026-12-17-chg-00000001.yaml, which has the right name and counts: compare them and keep one, with that name and everything that any of them has: the claims, and of each one its ties to code and to tests',
      },
    ]);
  });

  it('reports a capability whose id is not its file name', async () => {
    const store = await storeWithClaims();
    await addCapability(store, { id: 'billing', title: 'Billing', summary: 'Invoices.', owners: [], paths: [] });
    const text = (await store.read('capability', 'billing')) ?? '';
    await store.write('capability', 'invoices', text);

    expect(asShown(await lintStore(store))).toEqual([
      { file: 'capabilities/invoices.yaml', problem: 'id billing is not the file name invoices, and capabilities/billing.yaml is there too: give this one the id invoices, or compare them and keep one, called billing.yaml, with everything that any of them has: the claims, and of each one its ties to code and to tests' },
    ]);
  });

  it('reports a claim whose change has no change record', async () => {
    const store = createMemoryStore();
    await initStore(store, { project: 'sample-app' });
    const source = await storeWithClaims();
    await store.write('capability', 'order-pricing', (await source.read('capability', 'order-pricing')) ?? '');

    expect(asShown(await lintStore(store))).toEqual([
      {
        file: 'capabilities/order-pricing.yaml',
        problem:
          'claim clm-00000002 refers to change chg-00000001, which has no change record: put back changes/2026-12-17-chg-00000001.yaml, for example from git. If nobody has that record, ctxdoc check says what to do',
      },
    ]);
  });

  it('reports a missing contextdoc.yaml', async () => {
    const store = createMemoryStore();

    expect(asShown(await lintStore(store))).toEqual([{ file: 'contextdoc.yaml', problem: 'missing: put it back from git' }]);
  });
});
