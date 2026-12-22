import { CommandError, type Store } from '@contextdoc/core';
import { createDirectoryStore } from '@contextdoc/store-fs';

/**
 * The directory store, with a failure of the file system told apart from a bug: a file that cannot
 * be read or written becomes a CommandError, and anything else goes through as it is.
 */
export function openDirectory(folder: string): Store {
  const store = createDirectoryStore(folder);
  return {
    list: (kind) => reportingIo(store.list(kind)),
    read: (kind, id) => reportingIo(store.read(kind, id)),
    write: (kind, id, text) => reportingIo(store.write(kind, id, text)),
  };
}

async function reportingIo<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    // Node names the system call only in errors that come from the operating system.
    if (error instanceof Error && 'syscall' in error) {
      throw new CommandError(error.message);
    }
    throw error;
  }
}
