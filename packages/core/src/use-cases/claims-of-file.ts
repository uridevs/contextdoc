import type { Capability } from '../model/schemas.js';
import type { RepositoryFiles } from '../ports/repository-files.js';
import type { Store } from '../ports/store.js';
import { readListedCapability } from './capabilities.js';
import { CommandError } from './command-error.js';
import { problemOfTarget, splitTarget } from './link.js';

/**
 * The capabilities with a claim that depends on a file, each with only those claims, and each claim
 * with only its code and its tests in that file. It reads what was linked and not the code, so it
 * does not know whether the code changed. Every capability is read, or there is no answer.
 */
export async function claimsOfFile({ store, files }: { store: Store; files: RepositoryFiles }, path: string): Promise<Capability[]> {
  const form = path === '' || path.includes('#') ? 'the <path> of a file, without #, for example src/pricing.ts' : undefined;
  const problem = problemOfTarget(path, form, []);
  if (problem !== undefined) throw new CommandError(problem);

  const capabilities: Capability[] = [];
  for (const id of await store.list('capability')) {
    capabilities.push(await readListedCapability(store, id));
  }
  const asked = await files.find(path);
  if (!asked.ok) throw new CommandError(asked.problem);

  // Two paths can lead to one file through a symbolic link, and a claim may be tied by the other one.
  const same = new Map([[path, true]]);
  for (const { target } of capabilities.flatMap(({ claims }) => claims.flatMap(({ anchors, tests = [] }) => [...anchors, ...tests]))) {
    const [tied] = splitTarget(target);
    if (same.has(tied)) continue;
    const found = await files.find(tied);
    same.set(tied, found.ok && found.file === asked.file);
  }
  const isInFile = ({ target }: { target: string }): boolean => same.get(splitTarget(target)[0]) === true;

  return capabilities.flatMap((capability) => {
    const claims = capability.claims.flatMap(({ anchors, tests = [], ...claim }) => {
      const code = anchors.filter(isInFile);
      const itsTests = tests.filter(isInFile);
      if (code.length === 0 && itsTests.length === 0) return [];
      return [{ ...claim, anchors: code, ...(itsTests.length > 0 ? { tests: itsTests } : {}) }];
    });
    return claims.length > 0 ? [{ ...capability, claims }] : [];
  });
}
