import type { Anchor, TestRef } from '../model/schemas.js';
import type { AnchorResolution, Anchoring, TestResolution } from '../ports/anchoring.js';
import type { Store } from '../ports/store.js';
import { readListedCapability } from './capabilities.js';
import { CommandError } from './command-error.js';
import { splitTarget } from './link.js';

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

/**
 * Compares the stored fingerprint of every anchor and every test with the code as it is now
 * (ADR-0008). It only informs: no claim and no file changes, and no test is run. What is not found
 * or cannot be read is a reason to review its claim, and the rest are checked all the same.
 */
export async function checkClaims({ store, anchoring }: CheckContext): Promise<{ checked: number; toReview: ClaimToReview[] }> {
  let checked = 0;
  const toReview: ClaimToReview[] = [];
  for (const id of await store.list('capability')) {
    const capability = await readListedCapability(store, id);
    for (const claim of capability.claims) {
      const testRefs = claim.tests ?? [];
      if (claim.anchors.length === 0 && testRefs.length === 0) continue;
      checked += 1;
      const code: Reason[] = [];
      for (const anchor of claim.anchors) {
        const problem = await problemOf(anchoring, anchor);
        if (problem !== undefined) code.push({ target: anchor.target, problem });
      }
      const codeIsTheSame = claim.anchors.length > 0 && code.length === 0;
      const tests: Reason[] = [];
      for (const test of testRefs) {
        const problem = await problemOfTest(anchoring, test, codeIsTheSame);
        if (problem !== undefined) tests.push({ target: test.target, problem });
      }
      if (code.length > 0 || tests.length > 0) {
        toReview.push({ capability: capability.id, claim: claim.id, text: claim.text, code, tests });
      }
    }
  }
  return { checked, toReview };
}

/** Why the code of an anchor has to be looked at, or undefined when it is as it was linked. */
async function problemOf(anchoring: Anchoring, { target, mode, fingerprint }: Anchor): Promise<string | undefined> {
  // The schema has more modes than link writes. Their fingerprints are not of the body.
  if (mode !== 'body') return `cannot be checked: its mode is ${mode}, and only body can be compared`;
  const [path, symbol] = splitTarget(target);
  if (symbol === '') return 'cannot be checked: it names no symbol';
  return problemWith(anchoring.resolve({ path, symbol }), fingerprint, 'has changed since it was linked');
}

/** The same for a test. One value covers its file without the other tests, so it cannot tell what changed in it (ADR-0021). */
async function problemOfTest(anchoring: Anchoring, { target, fingerprint }: TestRef, codeIsTheSame: boolean): Promise<string | undefined> {
  const [path, title] = splitTarget(target);
  if (title === '') return 'cannot be checked: it names no test';
  const changed = 'the test, or something around it in its file, has changed since it was linked';
  return problemWith(anchoring.resolveTest({ path, title }), fingerprint, codeIsTheSame ? `${changed}, and not the code` : changed);
}

async function problemWith(
  resolving: Promise<AnchorResolution | TestResolution>,
  fingerprint: string,
  changed: string,
): Promise<string | undefined> {
  try {
    const now = await resolving;
    if (!now.ok) return now.problem;
    return now.fingerprint === fingerprint ? undefined : changed;
  } catch (error) {
    if (error instanceof CommandError) return error.message;
    throw error;
  }
}
