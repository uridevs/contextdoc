import { assertStoreId, sortIds, storeLayout, type Store, type StoreKind } from './store.js';

// A store that lives in memory: for tests, and for checking a model before it is written.
export function createMemoryStore(): Store {
  const documents = new Map<StoreKind, Map<string, string>>();
  let lastChange: Promise<unknown> = Promise.resolve();

  function documentsOf(kind: StoreKind): Map<string, string> {
    let ofKind = documents.get(kind);
    if (ofKind === undefined) {
      ofKind = new Map();
      documents.set(kind, ofKind);
    }
    return ofKind;
  }

  return {
    list(kind) {
      return Promise.resolve(sortIds(documentsOf(kind).keys()));
    },
    files(kind) {
      const { extension } = storeLayout[kind];
      const documentsNow = documentsOf(kind);
      return Promise.resolve(sortIds(documentsNow.keys()).map((id) => ({ name: `${id}${extension}`, ok: true, text: documentsNow.get(id) ?? '' })));
    },
    read(kind, id) {
      return Promise.resolve().then(() => {
        assertStoreId(kind, id);
        return documentsOf(kind).get(id);
      });
    },
    write(kind, id, text) {
      return Promise.resolve().then(() => {
        assertStoreId(kind, id);
        documentsOf(kind).set(id, text);
      });
    },
    assertFolders: () => Promise.resolve(),
    exclusively(change) {
      const mine = lastChange.then(change);
      // One that fails lets the next one in.
      lastChange = mine.catch(() => undefined);
      return mine;
    },
  };
}
