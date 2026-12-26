import { InvalidStoreIdError, SETTINGS_ID, storeKinds, type Store, type StoreKind } from '../ports/store.js';

// The behaviour every Store must have. Each store's tests run these cases against a fresh,
// empty store; a later store (Confluence, a home folder) must pass the same ones.
// The cases throw on failure, so they run under any test framework:
//
//   for (const { name, run } of storeContract) it(name, async () => run(await createEmptyStore()));

export interface StoreContractCase {
  name: string;
  run: (store: Store) => Promise<void>;
}

class ContractFailure extends Error {
  override name = 'ContractFailure';
}

function same(actual: unknown, expected: unknown, what: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new ContractFailure(`${what}: expected ${e}, got ${a}`);
  }
}

async function refuses(action: () => Promise<unknown>, what: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof InvalidStoreIdError) {
      return;
    }
    throw new ContractFailure(`${what}: expected an InvalidStoreIdError, got ${String(error)}`);
  }
  throw new ContractFailure(`${what}: expected an InvalidStoreIdError, and it was accepted`);
}

// One valid id per kind: the settings kind only has SETTINGS_ID.
const idFor: Record<StoreKind, string> = {
  settings: SETTINGS_ID,
  capability: 'order-pricing',
  change: '2026-12-17-chg-0000000a',
  view: 'order-pricing.product',
};

const text = 'contextdoc: 1\ntitle: "Précis — ünïcode, 日本語"\n';

const unsafeIds = [
  '',
  '.',
  '..',
  '../x',
  'x/../y',
  'a/b',
  'a\\b',
  '/abs',
  'C:x',
  '.hidden',
  'x..y',
  // Windows device names: a file named after one can reach the device instead.
  'CON',
  'nul',
  'Aux',
  'prn',
  'COM1',
  'lpt9',
  'con.product',
  // Longer than any file system keeps once the folder and extension are added.
  'a'.repeat(129),
];

export const storeContract: readonly StoreContractCase[] = [
  {
    name: 'an empty store lists no ids of any kind',
    async run(store) {
      for (const kind of storeKinds) {
        same(await store.list(kind), [], `list(${kind})`);
      }
    },
  },
  {
    name: 'reading an id that was never written gives undefined',
    async run(store) {
      for (const kind of storeKinds) {
        same(await store.read(kind, idFor[kind]), undefined, `read(${kind})`);
      }
    },
  },
  {
    name: 'reads back the exact text it wrote, for every kind',
    async run(store) {
      for (const kind of storeKinds) {
        await store.write(kind, idFor[kind], text);
        same(await store.read(kind, idFor[kind]), text, `read(${kind}) after write`);
      }
    },
  },
  {
    name: 'a second write replaces the first',
    async run(store) {
      await store.write('capability', 'order-pricing', 'first\n');
      await store.write('capability', 'order-pricing', 'second\n');
      same(await store.read('capability', 'order-pricing'), 'second\n', 'read after two writes');
      same(await store.list('capability'), ['order-pricing'], 'list after two writes');
    },
  },
  {
    name: 'lists the ids of one kind, sorted',
    async run(store) {
      for (const id of ['order-placement', 'billing', 'order-pricing', 'Zeta', 'a.b']) {
        await store.write('capability', id, `${id}\n`);
      }
      same(
        await store.list('capability'),
        ['Zeta', 'a.b', 'billing', 'order-placement', 'order-pricing'],
        'list(capability)',
      );
    },
  },
  {
    name: 'gives the files of the capabilities and of the change records, with their names and their texts',
    async run(store) {
      for (const kind of ['capability', 'change'] as const) {
        same(await store.files(kind), [], `files(${kind}) of an empty store`);
        await store.write(kind, idFor[kind], text);
        same(await store.files(kind), [{ name: `${idFor[kind]}.yaml`, ok: true, text }], `files(${kind})`);
      }
    },
  },
  {
    name: 'keeps kinds apart, even for the same id',
    async run(store) {
      await store.write('capability', 'order-pricing', 'capability\n');
      await store.write('view', 'order-pricing', 'view\n');
      same(await store.read('capability', 'order-pricing'), 'capability\n', 'read(capability)');
      same(await store.read('view', 'order-pricing'), 'view\n', 'read(view)');
      same(await store.list('change'), [], 'list(change)');
      same(await store.list('settings'), [], 'list(settings)');
    },
  },
  {
    name: 'lists the settings document once it is written',
    async run(store) {
      await store.write('settings', SETTINGS_ID, 'contextdoc: 1\n');
      same(await store.list('settings'), [SETTINGS_ID], 'list(settings)');
    },
  },
  {
    name: 'refuses an id that could leave the store, on write and on read',
    async run(store) {
      for (const id of unsafeIds) {
        await refuses(() => store.write('capability', id, 'x\n'), `write(capability, ${JSON.stringify(id)})`);
        await refuses(() => store.read('view', id), `read(view, ${JSON.stringify(id)})`);
      }
      same(await store.list('capability'), [], 'list(capability) after refused writes');
    },
  },
  {
    name: 'accepts an id of 128 characters',
    async run(store) {
      const id = 'a'.repeat(128);
      await store.write('view', id, 'x\n');
      same(await store.read('view', id), 'x\n', 'read(view) of a 128-character id');
    },
  },
  {
    name: 'refuses a settings id other than the settings document',
    async run(store) {
      await refuses(() => store.write('settings', 'other', 'x\n'), 'write(settings, "other")');
    },
  },
  {
    name: 'gives back what a change gives, and what it wrote stays',
    async run(store) {
      const given = await store.exclusively(async () => {
        await store.write('view', 'order-pricing', 'x\n');
        return store.read('view', 'order-pricing');
      });
      same(given, 'x\n', 'what the change gave');
      same(await store.read('view', 'order-pricing'), 'x\n', 'read(view) after the change');
    },
  },
  {
    name: 'makes the changes asked for at once one after another, so none is lost',
    async run(store) {
      await store.write('view', 'count', '0');
      const addOne = async (): Promise<void> => {
        const count = Number(await store.read('view', 'count'));
        await store.write('view', 'count', String(count + 1));
      };
      await Promise.all(Array.from({ length: 20 }, () => store.exclusively(addOne)));
      same(await store.read('view', 'count'), '20', 'the count after twenty changes at once');
    },
  },
  {
    name: 'gives the error of a change that fails, and lets the next one in',
    async run(store) {
      const failure = new Error('it failed');
      const given: unknown = await store.exclusively(() => Promise.reject(failure)).catch((error: unknown) => error);
      if (given !== failure) throw new ContractFailure(`a change that fails: expected its error, got ${String(given)}`);
      same(await store.exclusively(() => Promise.resolve('in')), 'in', 'the change after one that failed');
    },
  },
];
