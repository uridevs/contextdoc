import type { Anchoring } from '../ports/anchoring.js';
import type { Store } from '../ports/store.js';
import { readWholeStore, type LintProblem } from './lint.js';
import { isShownRetired, lastConfirmed, shownClaims, type ShownStatus, type Why } from './shown.js';

export interface CheckContext {
  store: Store;
  anchoring: Anchoring;
}

/** A claim to look at again, with only the pieces of its code and the tests that gave a reason to. */
export interface ClaimToReview extends Why {
  capability: string;
  claim: string;
  text: string;
  /** The one that is shown: a test that changed, or that cannot be read, does not change it. */
  status: ShownStatus;
  /** Who confirmed it, or who did it last, as a person reads it, when somebody has. */
  lastConfirmed?: string;
}

export interface CheckResult {
  /** How many claims were compared with their code and their tests, or are in doubt with neither. */
  checked: number;
  toReview: ClaimToReview[];
  /** What is wrong or missing in the store itself: the same that lint names. */
  problems: LintProblem[];
  /** The files of the capabilities that could not be read, whose claims were not checked. */
  notRead: string[];
}

/**
 * Compares the stored fingerprint of every anchor and every test with the code as it is now
 * (ADR-0008), and every claim with its change records. It only informs: no claim and no file changes, and no
 * test is run. What is no longer there or cannot be read is a reason to review its claim, and so is a value
 * that this version cannot compare, because it does not have its rules. The rest are checked all the same, and
 * so are they when something of the store is missing or cannot be read, which is named too (ADR-0024).
 */
export async function checkClaims({ store, anchoring }: CheckContext): Promise<CheckResult> {
  // views/ is never read here, and one that leads nowhere would go unsaid.
  await store.assertFolders();
  let checked = 0;
  const toReview: ClaimToReview[] = [];
  const { problems, capabilities, notRead, recorded } = await readWholeStore(store, { anchoring });
  const claims = capabilities.flatMap((capability) => capability.claims.map((claim) => ({ capability: capability.id, claim })));
  const shown = await shownClaims(claims.map(({ claim }) => claim), recorded, anchoring);
  for (const [index, one] of shown.entries()) {
    const { id, text, status, anchors, tests = [], why } = one;
    if (isShownRetired(one)) continue;
    const isToReview = status === 'in-doubt' || why !== undefined;
    if (isToReview || anchors.length + tests.length > 0) checked += 1;
    if (!isToReview) continue;
    const last = lastConfirmed(one);
    toReview.push({
      capability: claims[index]?.capability ?? '',
      claim: id,
      text,
      status,
      ...(last !== undefined && { lastConfirmed: last }),
      ...(why ?? { records: [], code: [], tests: [] }),
    });
  }
  return { checked, toReview, problems, notRead };
}
