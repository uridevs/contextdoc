import { readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { FoundFile, RepositoryFiles } from '@contextdoc/core';
import { shownPath } from './locate-store.js';
import { reportingIo } from './open-directory.js';

/** The files of a repository, given by its root folder. A folder that cannot be read is reported as such, not as a bug. */
export function openRepository(root: string): RepositoryFiles {
  return { find: (path) => reportingIo(find(root, path), (place) => placeIn(root, place)) };
}

/**
 * A path of the system as it is said from the root of the repository, and nothing of one that is not in it: what is
 * said of a claim is also written in the views, which others read.
 */
export function placeIn(root: string, path: string): string {
  if (!isInside(root, path)) return 'a path outside the repository';
  const place = shownPath(root, path);
  return place === '.' ? 'the root of the repository' : `'${place}'`;
}

/**
 * Follows a path with the rules and the words that link has for the code: every name is compared
 * with what its folder lists, because Windows and macOS open src/Pricing.ts when the file is
 * src/pricing.ts, and nothing is listed outside the repository.
 */
async function find(repository: string, path: string): Promise<FoundFile> {
  const missing: FoundFile = {
    ok: false,
    problem: `there is no file ${path} in the repository (write its path from the root, with the same capital letters)`,
  };
  const root = await realpath(repository);
  let place = root;
  for (const name of path.split('/')) {
    if (!(await isFolder(place)) || !(await readdir(place)).includes(name)) return missing;
    const next = await followed(join(place, name));
    if (next === undefined) {
      return { ok: false, problem: `${path} leads nowhere: a symbolic link on the way is broken or goes round in a loop` };
    }
    place = next;
    if (!isInside(root, place)) {
      return { ok: false, problem: `${path} leads outside the repository through a symbolic link` };
    }
  }
  return (await isFolder(place)) ? missing : { ok: true, file: place };
}

// What systems answer for a link to nothing, to something inside a file, and to itself.
const leadsNowhere = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);

/** The real path of something that its folder lists, or undefined for a link that leads nowhere. */
async function followed(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && leadsNowhere.has(String(error.code))) return undefined;
    throw error;
  }
}

/** Whether a real path is under a real folder. Between two drives of Windows it stays absolute. */
export function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

async function isFolder(path: string): Promise<boolean> {
  return (await stat(path)).isDirectory();
}
