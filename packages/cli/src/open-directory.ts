import { CommandError, type Store } from '@contextdoc/core';
import { createDirectoryStore } from '@contextdoc/store-fs';
import type { CliEnvironment } from './environment.js';

export interface OpenedStore extends Store {
  /** Where it is, whole. */
  readonly folder: string;
}

/**
 * The directory store. A file that cannot be read or written is reported as such, not as a bug.
 * A person who stops the command while it waits for the store, or writes in it, is attended when it has let
 * go of the store: half way, it would leave the lock behind, or a change record without its claim.
 */
export function openDirectory(
  folder: string,
  { onStop, waitLimit }: Pick<CliEnvironment, 'onStop' | 'waitLimit'>,
  stopped: (exitCode: number) => void,
): OpenedStore {
  const stop = new AbortController();
  const store = createDirectoryStore(folder, { stop: stop.signal, ...(waitLimit === undefined ? {} : { waitLimit }) });
  return {
    folder,
    list: (kind) => reportingIo(store.list(kind)),
    files: (kind) => reportingIo(store.files(kind)),
    read: (kind, id) => reportingIo(store.read(kind, id)),
    write: (kind, id, text) => reportingIo(store.write(kind, id, text)),
    assertFolders: () => reportingIo(store.assertFolders()),
    async exclusively(change) {
      const forget = onStop?.((exitCode) => {
        stopped(exitCode);
        stop.abort();
      });
      const its = { started: false };
      try {
        return await store.exclusively(() => {
          its.started = true;
          return change();
        });
      } catch (error) {
        // What the change asks of the store is reported above. Any other error of the system in it is a bug.
        throw its.started ? error : reported(error);
      } finally {
        forget?.();
      }
    },
  };
}

/** Tells a failure of the file system, as a CommandError, apart from a bug. */
export async function reportingIo<T>(operation: Promise<T>, words?: (path: string) => string): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    throw reported(error, words);
  }
}

/** The path that the system names is told as it is, or in the words that are given for it. */
export function reported(error: unknown, words?: (path: string) => string): unknown {
  // Node names the system call only in errors that come from the operating system.
  if (!(error instanceof Error && 'syscall' in error)) return error;
  if (words === undefined || !('path' in error) || typeof error.path !== 'string') return new CommandError(error.message);
  const { path } = error;
  return new CommandError(error.message.replaceAll(`'${path}'`, () => words(path)));
}
