// The store keeps documents and knows nothing about the model (ADR-0007): parsing and
// serializing stay in the core. A directory store and an in-memory store implement it.

export type StoreKind = 'settings' | 'capability' | 'change' | 'view';

export const storeKinds: readonly StoreKind[] = ['settings', 'capability', 'change', 'view'];

// Where each kind lives in a store, as in the layout of docs/architecture.md.
export const storeLayout: Readonly<Record<StoreKind, { folder: string; extension: string }>> = {
  settings: { folder: '', extension: '.yaml' },
  capability: { folder: 'capabilities', extension: '.yaml' },
  change: { folder: 'changes', extension: '.yaml' },
  view: { folder: 'views', extension: '.md' },
};

/** The path of a document inside its store, with forward slashes: capabilities/order-pricing.yaml. */
export function documentPath(kind: StoreKind, id: string): string {
  const { folder, extension } = storeLayout[kind];
  return folder === '' ? `${id}${extension}` : `${folder}/${id}${extension}`;
}

// The settings kind holds one document, contextdoc.yaml.
export const SETTINGS_ID = 'contextdoc';

/** A file that is, or looks like, a document of a kind, whatever its name: its text, or why it cannot be read and what to do. */
export type StoreFile = { name: string } & (
  | { ok: true; text: string }
  /** notOpened when the system does not let it be opened, such as for lack of permission: nobody knows what is in it. */
  | { ok: false; problem: string; notOpened?: true }
);

export interface Store {
  /**
   * The ids of one kind, sorted. Rejects with a CommandError when capabilities or change records
   * cannot be reached, or when something there looks like one and cannot be read as one: a store
   * never leaves it out in silence. A store with none yet gives an empty list.
   */
  list(kind: StoreKind): Promise<string[]>;
  /**
   * The same files that list looks at, sorted, with what list refuses among them: only for check and
   * lint, which name each one and go on. It rejects only when the folder itself cannot be reached.
   */
  files(kind: 'capability' | 'change'): Promise<StoreFile[]>;
  /**
   * The text of one document, or undefined when there is none. Rejects with a CommandError when it is
   * not UTF-8: read with another character in place of a wrong byte, it could be written back so.
   */
  read(kind: StoreKind, id: string): Promise<string | undefined>;
  /** Writes one document, replacing the one with the same id. */
  write(kind: StoreKind, id: string, text: string): Promise<void>;
  /**
   * Rejects with a CommandError when something else is in the place of a folder, as exclusively does before a change. It is
   * for whoever asks a person first, so that nobody answers for nothing, and for check and lint, which do not read every folder. It changes nothing and waits for nobody.
   */
  assertFolders(): Promise<void>;
  /**
   * Makes one change with nobody else in between, from its first read to its last write (ADR-0024),
   * and gives what it gives. Every use case that writes does it inside, and never one inside another:
   * it would wait for itself. When the store cannot be had, it rejects with a CommandError and the
   * change is not started.
   */
  exclusively<T>(change: () => Promise<T>): Promise<T>;
}

// An id names a file, so it can never leave the store: no separators, no "..",
// no drive letters, no leading dot, no Windows device name (CON, NUL, COM1...) whatever
// follows its first dot, and no more than 128 characters.
const storeIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const deviceNamePattern = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;
const MAX_STORE_ID_LENGTH = 128;

export class InvalidStoreIdError extends Error {
  constructor(kind: StoreKind, id: string) {
    super(`invalid ${kind} id ${JSON.stringify(id)}: use up to 128 letters, digits, ".", "_" and "-", no ".." and no device name`);
    this.name = 'InvalidStoreIdError';
  }
}

export function assertStoreId(kind: StoreKind, id: string): void {
  const valid =
    id.length <= MAX_STORE_ID_LENGTH &&
    storeIdPattern.test(id) &&
    !id.includes('..') &&
    !deviceNamePattern.test(id) &&
    (kind !== 'settings' || id === SETTINGS_ID);
  if (!valid) {
    throw new InvalidStoreIdError(kind, id);
  }
}

// The same order on every machine, whatever its locale.
export function sortIds(ids: Iterable<string>): string[] {
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
