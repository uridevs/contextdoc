import { access, constants, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { CommandError } from '@contextdoc/core';
import { refuseLinkToNoFolder } from '@contextdoc/store-fs';
import type { CliEnvironment } from './environment.js';
import { reported, reportingIo } from './open-directory.js';

export const DEFAULT_STORE_FOLDER = '.contextdoc';

/** A path as the person reads it: relative to the current directory, with forward slashes. */
export function shownPath(cwd: string, path: string): string {
  const shown = relative(cwd, path).split(sep).join('/');
  return shown === '' ? '.' : shown;
}

/**
 * The store is found by --store, then CONTEXTDOC_STORE, then the nearest .contextdoc/
 * walking up from the current directory.
 */
export async function locateStore(
  environment: CliEnvironment,
  storeOption: string | undefined,
  checkInherited: (store: string) => Promise<void>,
): Promise<string> {
  const named = storeOption ?? nonEmpty(environment.env['CONTEXTDOC_STORE']);
  if (named !== undefined) {
    const folder = resolve(environment.cwd, named);
    await isUsableFolder(environment.cwd, folder);
    if (!(await isFile(join(folder, 'contextdoc.yaml')))) {
      throw new CommandError(`${named} is not a ContextDoc store: it has no contextdoc.yaml`);
    }
    return folder;
  }
  for (let folder = environment.cwd; ; folder = dirname(folder)) {
    const candidate = join(folder, DEFAULT_STORE_FOLDER);
    if (await isUsableFolder(environment.cwd, candidate)) {
      if (folder !== environment.cwd) await checkInherited(candidate);
      if (!(await isFile(join(candidate, 'contextdoc.yaml')))) {
        throw new CommandError(
          `${shownPath(environment.cwd, candidate)} is not a ContextDoc store: it has no contextdoc.yaml`,
        );
      }
      return candidate;
    }
    if (dirname(folder) === folder) {
      break;
    }
  }
  throw new CommandError(
    // eslint-disable-next-line no-restricted-syntax -- This fallback is reached only without a selected store.
    'no ContextDoc store found. Create one with "ctxdoc init", or name one with --store <dir> or CONTEXTDOC_STORE.',
  );
}

/** Where init makes the store: a folder that is not there yet, or one that can be used. */
export async function placeForStore(environment: CliEnvironment, storeOption: string | undefined): Promise<string> {
  const folder = resolve(environment.cwd, storeOption ?? DEFAULT_STORE_FOLDER);
  await isUsableFolder(environment.cwd, folder);
  return folder;
}

/**
 * Gives false only when nothing is there. Anything else that is no folder to work in is refused: to go on up
 * would use, in silence, the store of a folder above.
 */
async function isUsableFolder(cwd: string, folder: string): Promise<boolean> {
  const shown = shownPath(cwd, folder);
  const refuse = (what: string, todo: string): never => {
    throw new CommandError(`the store cannot be read: ${what}`, [`${shown}: ${todo}`]);
  };
  let doing = 'read';
  try {
    await readdir(folder);
    doing = 'enter';
    await access(folder, constants.X_OK);
    return true;
  } catch (error) {
    await reportingIo(refuseLinkToNoFolder(folder, shown));
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ENOENT') return false;
    if (code === 'ENOTDIR') refuse(`${shown} is not a folder`, 'take it out of there, or put the folder of the store in its place');
    if (code === 'EACCES' || code === 'EPERM') refuse(`there is no permission to ${doing} ${shown}/`, 'give that permission back');
    throw reported(error);
  }
}

export function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
