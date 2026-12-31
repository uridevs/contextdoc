import { isUtf8 } from 'node:buffer';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

export type Source = SourceText | 'missing' | 'nowhere' | 'outside';

/**
 * The text has one kind of line break, and so has not the one that is as it was written, where a lone carriage return
 * is left. A position is the same in both.
 */
type SourceText = { text: string; written: string } | { notUtf8: number };

/**
 * The text of a file, or its first line that is not UTF-8, unless there is no file with exactly that
 * path, or a symbolic link on the way leads nowhere or out of the repository: nothing is listed or
 * read there. Windows and macOS open src/Pricing.ts when the file is src/pricing.ts and Linux does
 * not, so every name on the way is compared with what the folder lists: a target is good on every
 * system or on none.
 */
export async function readSource(repository: string, path: string): Promise<Source> {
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
  return sourceOf(await readFile(folder));
}

/** The text of a file whose bytes are given. */
export function sourceOf(bytes: Buffer): SourceText {
  // Every wrong byte would be read as the same mark, and a change from one to another would be lost.
  if (!isUtf8(bytes)) return { notUtf8: firstLineNotUtf8(bytes) };
  // Line ends depend on how git checked the file out, and they would count inside a template.
  const written = bytes.toString('utf8').replace(/\r\n/g, '\n');
  return { text: written.replace(/\r/g, '\n'), written };
}

/** Latin-1 has one character for each byte, and no line end is part of a longer character in UTF-8. */
function firstLineNotUtf8(bytes: Buffer): number {
  const lines = bytes.toString('latin1').split(/\r\n?|\n/);
  return lines.findIndex((line) => !isUtf8(Buffer.from(line, 'latin1'))) + 1;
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
