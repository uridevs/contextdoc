import type { Anchor } from '../model/schemas.js';
import type { Anchoring } from '../ports/anchoring.js';
import type { Store } from '../ports/store.js';
import { readListedCapability } from './capabilities.js';
import { CommandError } from './command-error.js';

export interface CheckContext {
  store: Store;
  anchoring: Anchoring;
}

/** A claim to look at again, with only the pieces of its code that gave a reason to. */
export interface ClaimToReview {
  capability: string;
  claim: string;
  text: string;
  code: { target: string; problem: string }[];
}

/**
 * Compares the stored fingerprint of every anchor with the code as it is now (ADR-0008). It only
 * informs: no claim and no file changes. Code that is not found or cannot be read is a reason to
 * review its claim, and the rest are checked all the same.
 */
export async function checkClaims({ store, anchoring }: CheckContext): Promise<{ checked: number; toReview: ClaimToReview[] }> {
  let checked = 0;
  const toReview: ClaimToReview[] = [];
  for (const id of await store.list('capability')) {
    const capability = await readListedCapability(store, id);
    for (const claim of capability.claims) {
      if (claim.anchors.length === 0) continue;
      checked += 1;
      const code: ClaimToReview['code'] = [];
      for (const anchor of claim.anchors) {
        const problem = await problemOf(anchoring, anchor);
        if (problem !== undefined) code.push({ target: anchor.target, problem });
      }
      if (code.length > 0) toReview.push({ capability: capability.id, claim: claim.id, text: claim.text, code });
    }
  }
  return { checked, toReview };
}

/** Why the code of an anchor has to be looked at, or undefined when it is as it was linked. */
async function problemOf(anchoring: Anchoring, { target, mode, fingerprint }: Anchor): Promise<string | undefined> {
  // The schema has more modes than link writes. Their fingerprints are not of the body.
  if (mode !== 'body') return `cannot be checked: its mode is ${mode}, and only body can be compared`;
  const hash = target.indexOf('#');
  if (hash === -1) return 'cannot be checked: it names no symbol';
  try {
    const now = await anchoring.resolve({ path: target.slice(0, hash), symbol: target.slice(hash + 1) });
    if (!now.ok) return now.problem;
    return now.fingerprint === fingerprint ? undefined : 'has changed since it was linked';
  } catch (error) {
    if (error instanceof CommandError) return error.message;
    throw error;
  }
}
