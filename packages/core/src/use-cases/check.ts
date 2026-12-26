import type { Anchor, AnchorMode, TestRef } from '../model/schemas.js';
import type { Anchoring, Unresolved } from '../ports/anchoring.js';
import type { Store } from '../ports/store.js';
import { CommandError } from './command-error.js';
import { resolveAnchor, splitTarget } from './link.js';
import { readWholeStore, type LintProblem } from './lint.js';

export interface CheckContext {
  store: Store;
  anchoring: Anchoring;
}

interface Reason {
  target: string;
  problem: string;
}

/** A claim to look at again, with only the pieces of its code and the tests that gave a reason to. */
export interface ClaimToReview {
  capability: string;
  claim: string;
  text: string;
  code: Reason[];
  tests: Reason[];
}

export interface CheckResult {
  /** How many claims were compared with their code and their tests. */
  checked: number;
  toReview: ClaimToReview[];
  /** What is wrong or missing in the store itself: the same that lint names. */
  problems: LintProblem[];
  /** The files of the capabilities that could not be read, whose claims were not checked. */
  notRead: string[];
}

/**
 * Compares the stored fingerprint of every anchor and every test with the code as it is now
 * (ADR-0008). It only informs: no claim and no file changes, and no test is run. What is no longer
 * there or cannot be read is a reason to review its claim, and so is a value that this version
 * cannot compare, because it does not have its rules. The rest are checked all the same, and so are
 * they when something of the store is missing or cannot be read, which is named too (ADR-0024).
 */
export async function checkClaims({ store, anchoring }: CheckContext): Promise<CheckResult> {
  let checked = 0;
  const toReview: ClaimToReview[] = [];
  const { problems, capabilities, notRead } = await readWholeStore(store);
  for (const capability of capabilities) {
    for (const claim of capability.claims) {
      const testRefs = claim.tests ?? [];
      if (claim.anchors.length === 0 && testRefs.length === 0) continue;
      checked += 1;
      const code: Reason[] = [];
      for (const anchor of claim.anchors) {
        const problem = await problemOf(anchoring, anchor);
        if (problem !== undefined) code.push({ target: anchor.target, problem });
      }
      const same = code.length === 0 ? whatIsTheSame(claim.anchors) : undefined;
      const tests: Reason[] = [];
      for (const test of testRefs) {
        const problem = await problemOfTest(anchoring, test, same);
        if (problem !== undefined) tests.push({ target: test.target, problem });
      }
      if (code.length > 0 || tests.length > 0) {
        toReview.push({ capability: capability.id, claim: claim.id, text: claim.text, code, tests });
      }
    }
  }
  return { checked, toReview, problems, notRead };
}

const changedIn: Readonly<Record<AnchorMode, string>> = {
  body: 'has changed since it was linked (the whole piece counts)',
  signature: 'its signature has changed since it was linked',
  file: 'something in the file has changed since it was linked',
};

/** Said of a name that is there and cannot be tied to. Whether it is the same code, nobody knows. */
const nameIsLeft =
  'the file still has something with that name, but not something that a claim can be tied to: the code that was tied may be another thing now, or gone';

/** Why the code of an anchor has to be looked at, or undefined when what counts of it is as it was linked. */
function problemOf(anchoring: Anchoring, { target, mode, fingerprint }: Anchor): Promise<string | undefined> {
  return problemWith(resolveAnchor(anchoring, target, mode, rulesOf(fingerprint)), fingerprint, { gone: 'the code is no longer there', changed: changedIn[mode] });
}

/** What is known not to have changed when no anchor did: behind a signature, the code can be another. */
function whatIsTheSame(anchors: readonly Anchor[]): string | undefined {
  if (anchors.length === 0) return undefined;
  return anchors.some(({ mode }) => mode === 'signature') ? 'the signature of the code' : 'the code';
}

/** The same for a test. One value covers its file without the other tests, so it cannot tell what changed in it (ADR-0021). */
async function problemOfTest(anchoring: Anchoring, { target, fingerprint }: TestRef, same: string | undefined): Promise<string | undefined> {
  const [path, title] = splitTarget(target);
  if (title === '') return 'cannot be checked: it names no test';
  const changed = 'the test, or something around it in its file, has changed since it was linked';
  return problemWith(anchoring.resolveTest({ path, title }, rulesOf(fingerprint)), fingerprint, {
    gone: 'the test is no longer there',
    changed: same === undefined ? changed : `${changed}, and not ${same}`,
  });
}

/** The rules that a value was made with, which are written before it. What they are, only who reads the code knows (ADR-0023). */
function rulesOf(fingerprint: string): string {
  return fingerprint.slice(0, Math.max(0, fingerprint.indexOf(':')));
}

async function problemWith(
  resolving: Promise<{ ok: true; fingerprint: string } | Unresolved>,
  fingerprint: string,
  words: { gone: string; changed: string },
): Promise<string | undefined> {
  try {
    const now = await resolving;
    if (!now.ok) {
      // For these two the problem is for who writes a target, and here nobody wrote one.
      if (now.reason === 'not-there') return words.gone;
      return now.reason === 'cannot-be-tied' ? nameIsLeft : now.problem;
    }
    return now.fingerprint === fingerprint ? undefined : words.changed;
  } catch (error) {
    if (error instanceof CommandError) return error.message;
    throw error;
  }
}
