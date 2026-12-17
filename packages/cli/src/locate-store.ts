import { stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { CommandError } from '@contextdoc/core';
import type { CliEnvironment } from './environment.js';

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
export async function locateStore(environment: CliEnvironment, storeOption: string | undefined): Promise<string> {
  const named = storeOption ?? nonEmpty(environment.env['CONTEXTDOC_STORE']);
  if (named !== undefined) {
    const folder = resolve(environment.cwd, named);
    if (!(await isFile(join(folder, 'contextdoc.yaml')))) {
      throw new CommandError(`${named} is not a ContextDoc store: it has no contextdoc.yaml`);
    }
    return folder;
  }
  for (let folder = environment.cwd; ; folder = dirname(folder)) {
    const candidate = join(folder, DEFAULT_STORE_FOLDER);
    if (await isDirectory(candidate)) {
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
    'no ContextDoc store found. Create one with "ctxdoc init", or name one with --store <dir> or CONTEXTDOC_STORE.',
  );
}

export function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
