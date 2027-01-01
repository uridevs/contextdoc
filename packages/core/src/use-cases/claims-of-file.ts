import type { Capability, Claim } from '../model/schemas.js';
import type { RepositoryFiles } from '../ports/repository-files.js';
import { CommandError } from './command-error.js';
import { problemOfTarget, splitTarget } from './link.js';
import { everyCapability, shownIn, type ShowContext, type ShownCapability } from './show.js';
import { isShownRetired } from './shown.js';

/**
 * The capabilities with a claim that depends on a file, each with only those claims, and each claim
 * with only its code and its tests in that file. What is shown of a claim and why counts everything that it is
 * tied to, also in other files. Every capability is read, or there is no answer.
 */
export async function claimsOfFile({ files, ...context }: ShowContext & { files: RepositoryFiles }, path: string): Promise<ShownCapability[]> {
  const { store } = context;
  const form = path === '' || path.includes('#') ? 'the <path> of a file, without #, for example src/pricing.ts' : undefined;
  const problem = problemOfTarget(path, form, []);
  if (problem !== undefined) throw new CommandError(problem);

  // With all the ties of each claim, and only then without those to other files.
  let isInFile: (tie: { target: string }) => boolean = () => false;
  const shown = await shownIn(context, () => everyCapability(store), false, async (found, recorded) => {
    const capabilities = found.map((capability) => ({
      ...capability, claims: capability.claims.filter((claim) => !isShownRetired(claim, recorded)),
    }));
    isInFile = await isInFileOf(files, path, capabilities);
    const depends = ({ anchors, tests = [] }: Claim): boolean => [...anchors, ...tests].some(isInFile);
    return capabilities.map((capability) => ({ ...capability, claims: capability.claims.filter(depends) })).filter(({ claims }) => claims.length > 0);
  });
  return shown.map((capability) => ({
    ...capability,
    claims: capability.claims.map(({ anchors, tests = [], ...claim }) => {
      const itsTests = tests.filter(isInFile);
      return { ...claim, anchors: anchors.filter(isInFile), ...(itsTests.length > 0 ? { tests: itsTests } : {}) };
    }),
  }));
}

/** Whether a tie of those capabilities is to that file, once it is sure that the file can be asked for. */
async function isInFileOf(files: RepositoryFiles, path: string, capabilities: readonly Capability[]): Promise<(tie: { target: string }) => boolean> {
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
  return ({ target }) => same.get(splitTarget(target)[0]) === true;
}
