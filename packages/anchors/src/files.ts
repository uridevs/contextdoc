import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

/**
 * The text of a file, unless there is none with exactly that path, or a symbolic link on the way
 * leads nowhere or out of the repository: nothing is listed or read there. Windows and macOS open
 * src/Pricing.ts when the file is src/pricing.ts and Linux does not, so every name on the way is
 * compared with what the folder lists: a target is good on every system or on none.
 */
export async function readSource(repository: string, path: string): Promise<{ text: string } | 'missing' | 'nowhere' | 'outside'> {
  const root = await realpath(repository);
  let folder = root;
  for (const name of path.split('/')) {
    if (!(await isFolder(folder)) || !(await readdir(folder)).includes(name)) return 'missing';
    const next = await followed(join(folder, name));
    if (next === undefined) return 'nowhere';
    folder = next;
    if (!isInside(root, folder)) return 'outside';
  }
  if (await isFolder(folder)) return 'missing';
  // Line ends depend on how git checked the file out, and they would count inside a template.
  return { text: (await readFile(folder, 'utf8')).replace(/\r\n?/g, '\n') };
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
function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

async function isFolder(path: string): Promise<boolean> {
  return (await stat(path)).isDirectory();
}
