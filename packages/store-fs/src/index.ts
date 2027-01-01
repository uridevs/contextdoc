import { inlineCommand } from '@contextdoc/core';
import { isUtf8 } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CommandError,
  InvalidStoreIdError,
  assertStoreId,
  documentPath,
  everythingOfThem,
  nameForText,
  sortIds,
  storeLayout,
  type Store,
  type StoreFile,
  type StoreKind,
} from '@contextdoc/core';
import { withLock, type LockOptions } from './lock.js';
import { isDenied, orNoPermissionToWrite } from './permission.js';

// The layout of docs/architecture.md, kept in the core:
//   <store>/contextdoc.yaml, capabilities/<id>.yaml, changes/<id>.yaml, views/<id>.md
// and, while a command writes, its lock: <store>/.lock/
const layout = storeLayout;

/** The file operations a test can replace, to interrupt a write. */
export interface FileOperations {
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export function createDirectoryStore(root: string, options: Partial<FileOperations> & LockOptions = {}): Store {
  const renameFile = options.rename ?? rename;
  const removeFile = options.remove ?? ((path: string) => rm(path, { force: true }));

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
        if (isNeverLeftOut(kind)) await refuseWhatIsNoFolder(folderOf(kind), layout[kind].folder, error);
        if (isMissing(error)) {
          return [];
        }
        throw error;
      }
      if (isNeverLeftOut(kind)) await refuseLeftOut(kind, folderOf(kind), entries);
      const ids = entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
        .map((entry) => entry.name.slice(0, -extension.length))
        .filter((id) => isStoreId(kind, id));
      return sortIds(ids);
    },

    async files(kind) {
      const { folder } = layout[kind];
      let entries: Dirent[];
      try {
        entries = await readdir(folderOf(kind), { withFileTypes: true });
      } catch (error) {
        await refuseWhatIsNoFolder(folderOf(kind), folder, error);
        if (isMissing(error)) return [];
        throw error;
      }
      const files: StoreFile[] = [];
      for (const entry of entries.filter(({ name }) => looksLikeOne(kind, name))) {
        const { name } = entry;
        const why = whyNotAPlainFile(entry);
        if (why !== undefined) {
          files.push({ name, ok: false, problem: entry.isSymbolicLink() ? why : `${why}; take it out of ${folder}/` });
          continue;
        }
        const file = await readWhole(join(folderOf(kind), name));
        // One that went since the folder was listed is not there.
        if (file !== undefined) files.push({ name, ...file });
      }
      // By the name without its ending, as list does.
      const keyOf = ({ name }: StoreFile): string => `${meantId(name)}\0${name}`;
      return files.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
    },

    async read(kind, id) {
      let bytes: Buffer;
      try {
        bytes = await readFile(pathOf(kind, id));
      } catch (error) {
        if (isMissing(error)) {
          return undefined;
        }
        if (isDenied(error)) throw new CommandError(`${documentPath(kind, id)} cannot be read`, [noPermission]);
        throw error;
      }
      if (!isUtf8(bytes)) throw new CommandError(`${documentPath(kind, id)} cannot be read`, [whyNotUtf8(bytes)]);
      return bytes.toString('utf8');
    },

    // Written to a temporary file in the same folder, then renamed over the old one: a rename
    // within one folder replaces the file whole, so an interrupted write leaves the old file.
    async write(kind, id, text) {
      const target = pathOf(kind, id);
      try {
        await mkdir(folderOf(kind), { recursive: true });
      } catch (error) {
        throw orNoPermissionToWrite(error, layout[kind].folder, options.platform);
      }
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
        throw orNoPermissionToWrite(error, layout[kind].folder, options.platform);
      }
    },

    assertFolders,

    exclusively: (change) =>
      withLock(
        root,
        async () => {
          await assertFolders();
          return change();
        },
        options,
      ),
  };

  async function assertFolders(): Promise<void> {
    for (const { folder } of [layout.capability, layout.change, layout.view]) await refuseFileInItsPlace(join(root, folder), folder);
  }
}

/** The text of a file, or why it cannot be read, or undefined when it is not there. */
async function readWhole(path: string): Promise<{ ok: true; text: string } | { ok: false; problem: string; notOpened?: true } | undefined> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    // Node names the system call only in errors that come from the operating system.
    if (!(error instanceof Error && 'syscall' in error)) throw error;
    return { ok: false, notOpened: true, problem: isDenied(error) ? noPermission : `cannot be opened: ${error.message}` };
  }
  return isUtf8(bytes) ? { ok: true, text: bytes.toString('utf8') } : { ok: false, problem: whyNotUtf8(bytes) };
}

const noPermission = 'cannot be opened: there is no permission to read it. Give that permission back';

function whyNotUtf8(bytes: Buffer): string {
  // Latin-1 has one character for each byte, and a line feed is never part of a longer character in UTF-8.
  const line = bytes.toString('latin1').split('\n').findIndex((one) => !isUtf8(Buffer.from(one, 'latin1'))) + 1;
  return `line ${String(line)}: the file is not UTF-8; put it back from git, or save it in UTF-8 and correct the characters that are wrong`;
}

// A capability left out in silence takes its claims with it, and a change record the reason of a claim:
// check would say that all is well.
function isNeverLeftOut(kind: StoreKind): kind is 'capability' | 'change' {
  return kind === 'capability' || kind === 'change';
}

/**
 * Refuses a link that does not lead to a folder, and says what to do. A folder that is not there is
 * a new project: a link that leads nowhere looks the same when it is read, and is not.
 */
export async function refuseLinkToNoFolder(path: string, folder: string): Promise<void> {
  try {
    if (!(await lstat(path)).isSymbolicLink()) return;
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  let code: unknown;
  try {
    await readdir(path);
    return;
  } catch (error) {
    code = codeOf(error);
  }
  const refuse = (where: string, todo: string): never => {
    throw new CommandError(`the store cannot be read: ${folder}/ is a symbolic link ${where}`, [
      `${folder}: ${todo}, or put the folder itself in its place`,
    ]);
  };
  if (code === 'ENOENT') refuse('that leads nowhere', 'put back the folder it leads to');
  if (code === 'ELOOP') refuse('in a loop, so it leads nowhere', 'make it lead to the folder');
  if (code === 'ENOTDIR') refuse('that does not lead to a folder', 'make it lead to the folder');
}

/** Refuses a folder that could not be read, with what to do. Not one that is not there, nor another error. */
async function refuseWhatIsNoFolder(path: string, folder: string, error: unknown): Promise<void> {
  await refuseLinkToNoFolder(path, folder);
  if (codeOf(error) === 'ENOTDIR') throw notAFolder(folder);
  if (isDenied(error)) throw new CommandError(`the store cannot be read: there is no permission to read ${folder}/`, [`${folder}: give that permission back`]);
}

/** The same before a change, for a folder that it may write in without having read it. One that is not there will be made. */
async function refuseFileInItsPlace(path: string, folder: string): Promise<void> {
  await refuseLinkToNoFolder(path, folder);
  let there;
  try {
    there = await stat(path);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  if (!there.isDirectory()) throw notAFolder(folder);
}

function notAFolder(folder: string): CommandError {
  return new CommandError(`the store cannot be read: ${folder} is not a folder`, [
    `${folder}: take it out of there, and put the folder back in its place, for example from git`,
  ]);
}

async function refuseLeftOut(kind: 'capability' | 'change', path: string, entries: readonly Dirent[]): Promise<void> {
  const { folder, extension } = layout[kind];
  const looked = await Promise.all(
    entries
      .filter(({ name }) => looksLikeOne(kind, name))
      .map(async (entry) => {
        const meant = meantId(entry.name);
        if (isStoreId(kind, meant) || !entry.isFile()) return { entry, goodName: `${meant}${extension}` };
        // Its name says nothing, so what it holds does.
        const file = await readWhole(join(path, entry.name));
        return { entry, goodName: file?.ok === true ? nameForText(kind, file.text) : undefined };
      }),
  );
  const problems = looked.flatMap(({ entry, goodName }) => {
    const others = looked.filter((other) => other.entry !== entry && goodName !== undefined && other.goodName === goodName);
    const problem = whyLeftOut(kind, entry, goodName, sortIds(others.map((other) => other.entry.name)));
    return problem === undefined ? [] : [`${folder}/${entry.name}: ${problem}`];
  });
  if (problems.length > 0) {
    throw new CommandError(`the store cannot be read: part of ${folder}/ would be left out`, sortIds(problems));
  }
}

const yamlEnding = /\.ya?ml$/i;
// Emacs makes `.#<name>` while a file has changes that are not saved, and macOS `._<name>` on some disks.
// In capabilities/ nothing that starts with a dot counts: no id does, and other programs leave such files.
const madeByOthers = (kind: StoreKind): RegExp => (kind === 'capability' ? /^\./ : /^\.[#_]/);

function looksLikeOne(kind: StoreKind, name: string): boolean {
  return yamlEnding.test(name) && !madeByOthers(kind).test(name);
}

function whyNotAPlainFile(entry: Dirent): string | undefined {
  if (entry.isSymbolicLink()) return 'is a symbolic link; put the file itself in its place';
  return entry.isFile() ? undefined : 'is not a file';
}

/** The id that a file is meant to have, whatever its ending in YAML, or its endings. */
function meantId(name: string): string {
  return name.replace(/(\.ya?ml)+$/i, '');
}

/** Why something that looks like a document of a kind is not read as one, or undefined when it is. */
function whyLeftOut(kind: 'capability' | 'change', entry: Dirent, goodName: string | undefined, others: readonly string[]): string | undefined {
  const { folder, extension } = layout[kind];
  const { name } = entry;
  const why = whyNotAPlainFile(entry);
  if (why !== undefined) return why;
  // Several files for one name: to rename one could replace another, and nobody looked here at whether they hold the same.
  const sameName =
    others.length === 0 || goodName === undefined
      ? undefined
      : `${others.join(' and ')} ${others.length === 1 ? 'is' : 'are'} there too; if they hold the same, compare them and keep one, ` +
        `called ${goodName}, with ${everythingOfThem}; if they do not, ${inlineCommand('ctxdoc lint')} says what to call each one`;
  const wellEnded = name.endsWith(extension);
  try {
    assertStoreId(kind, wellEnded ? name.slice(0, -extension.length) : meantId(name));
  } catch (error) {
    if (!(error instanceof InvalidStoreIdError)) throw error;
    const [what, byItsId] =
      kind === 'change'
        ? ['a change record', 'call it by its date and its id, as in 2026-12-17-chg-0000000a.yaml, but not over another file']
        : ['a capability', 'call it by its id, as in order-pricing.yaml, but not over another file'];
    return `${error.message}; if it is ${what}, ${sameName ?? (goodName === undefined ? byItsId : `call it ${goodName}`)}; if not, take it out of ${folder}/`;
  }
  if (wellEnded) return undefined;
  if (sameName !== undefined) return sameName;
  // The name of a change record is long and nobody chose it, so it is written whole.
  return kind === 'change' || yamlEnding.test(name.replace(yamlEnding, ''))
    ? `must be called ${meantId(name)}${extension}`
    : `must end in ${extension}, in lower case`;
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
  return codeOf(error) === 'ENOENT';
}

function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}
