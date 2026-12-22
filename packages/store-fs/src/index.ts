import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertStoreId, documentPath, sortIds, storeLayout, type Store, type StoreKind } from '@contextdoc/core';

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
