import system, { type PlatformPath } from 'node:path';
import { expect } from 'vitest';

// git writes every path with /, also on Windows, where Node gives them with \. The system is given only to try the two on any computer.

/** Whether two whole paths are of the same folder, however each one is written. */
export function isSameFolder(one: string, other: string, on: PlatformPath = system): boolean {
  return on.relative(one, other) === '';
}

/** Keeps a test out of a repository that is not its own: with none in its folder, git takes the one above. Given what git rev-parse --show-toplevel says. */
export function expectOwnRepository(topLevel: string, root: string): void {
  expect(isSameFolder(topLevel, root), `git works in ${topLevel}, and the test is in ${root}`).toBe(true);
}

/** The address of a repository, so that git clones it as from another computer. On Windows git takes file://C:/ and not \. */
export function fileUrlOf(root: string, on: PlatformPath = system): string {
  return `file://${root.split(on.sep).join('/')}`;
}
