import { assertStoreId, sortIds, type Store, type StoreKind } from './store.js';

// A store that lives in memory: for tests, and for checking a model before it is written.
export function createMemoryStore(): Store {
  const documents = new Map<StoreKind, Map<string, string>>();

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
  };
}
