import { CommandError } from '@contextdoc/core';

export function isDenied(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM');
}

/**
 * What to say of a write that failed: that there is no permission, with the folder as it is called in the store and not
 * where it is in this computer, or the same error when it is another thing. The folder of the store itself has no name in it.
 */
export function orNoPermissionToWrite(error: unknown, folder: string, platform: NodeJS.Platform = process.platform): unknown {
  if (!isDenied(error)) return error;
  const [where, what] = folder === '' ? ['the folder of the store', 'the folder that contextdoc.yaml goes in'] : [`${folder}/`, folder];
  // Windows gives the same error for a file that another program has open.
  const orOpen = platform === 'win32' ? ', or close the program that has one of its files open' : '';
  return new CommandError(`the store cannot be written: there is no permission to write in ${where}`, [`${what}: give that permission back${orOpen}`]);
}
