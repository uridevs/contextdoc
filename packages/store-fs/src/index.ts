import { randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CommandError,
  InvalidStoreIdError,
  assertStoreId,
  documentPath,
  sortIds,
  storeLayout,
  type Store,
  type StoreKind,
} from '@contextdoc/core';

// The layout of docs/architecture.md, kept in the core:
//   <store>/contextdoc.yaml, capabilities/<id>.yaml, changes/<id>.yaml, views/<id>.md
const layout = storeLayout;

/** The file operations a test can replace, to interrupt a write. */
export interface FileOperations {
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export function createDirectoryStore(root: string, files: Partial<FileOperations> = {}): Store {
  const renameFile = files.rename ?? rename;
  const removeFile = files.remove ?? ((path: string) => rm(path, { force: true }));

  function folderOf(kind: StoreKind): string {
    return join(root, layout[kind].folder);
  }

  function pathOf(kind: StoreKind, id: string): string {
    assertStoreId(kind, id);
    return join(root, ...documentPath(kind, id).split('/'));
  }

  return {
    async list(kind) {
      const { extension } = layout[kind];
      let entries;
      try {
        entries = await readdir(folderOf(kind), { withFileTypes: true });
      } catch (error) {
        if (isMissing(error)) {
          return [];
        }
        throw error;
      }
      if (kind === 'capability') refuseLeftOut(entries);
      const ids = entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
        .map((entry) => entry.name.slice(0, -extension.length))
        .filter((id) => isStoreId(kind, id));
      return sortIds(ids);
    },

    async read(kind, id) {
      try {
        return await readFile(pathOf(kind, id), 'utf8');
      } catch (error) {
        if (isMissing(error)) {
          return undefined;
        }
        throw error;
      }
    },

    // Written to a temporary file in the same folder, then renamed over the old one: a rename
    // within one folder replaces the file whole, so an interrupted write leaves the old file.
    async write(kind, id, text) {
      const target = pathOf(kind, id);
      await mkdir(folderOf(kind), { recursive: true });
      const temporary = join(
        folderOf(kind),
        `.${id}${layout[kind].extension}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`,
      );
      try {
        await writeFile(temporary, text, 'utf8');
        await renameFile(temporary, target);
      } catch (error) {
        try {
          await removeFile(temporary);
        } catch {
          // The first error is the one that says what went wrong. The file left behind is never listed.
        }
        throw error;
      }
    },
  };
}

// A capability left out in silence takes its claims with it, and check would say that all is well.
function refuseLeftOut(entries: readonly Dirent[]): void {
  const { folder } = layout.capability;
  const problems = entries.flatMap((entry) => {
    const problem = whyLeftOut(entry);
    return problem === undefined ? [] : [`${folder}/${entry.name}: ${problem}`];
  });
  if (problems.length > 0) {
    throw new CommandError(`the store cannot be read: part of ${folder}/ would be left out`, sortIds(problems));
  }
}

/** Why something that looks like a capability is not read as one, or undefined when it is, or does not look like one. */
function whyLeftOut(entry: Dirent): string | undefined {
  const { extension } = layout.capability;
  // No id starts with a dot. Editors and systems leave such files: .#x.yaml is a lock of Emacs, ._x.yaml is of macOS.
  if (entry.name.startsWith('.')) return undefined;
  if (!/\.ya?ml$/i.test(entry.name)) return undefined;
  if (entry.isSymbolicLink()) return 'is a symbolic link; put the file itself in its place';
  if (!entry.isFile()) return 'is not a file';
  if (!entry.name.endsWith(extension)) return `must end in ${extension}, in lower case`;
  try {
    assertStoreId('capability', entry.name.slice(0, -extension.length));
    return undefined;
  } catch (error) {
    if (error instanceof InvalidStoreIdError) return error.message;
    throw error;
  }
}

function isStoreId(kind: StoreKind, id: string): boolean {
  try {
    assertStoreId(kind, id);
    return true;
  } catch {
    return false;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
