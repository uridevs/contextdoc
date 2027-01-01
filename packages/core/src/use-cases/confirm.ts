import type { Anchor, AnchorMode, Capability, Claim, TestRef, TestStrength } from '../model/schemas.js';
import type { Anchoring, CodeText, Passage } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { CommandError } from './command-error.js';
import { assertClaimId, findClaim, splitTarget, whyItDoesNotRun } from './link.js';
import { assertRetirementAllows, lostRecordsOf, readWithRecords, type LostRecord } from './lint.js';
import { storedAsLost } from './lost.js';
import { saveAnswer, type SavedAnswer } from './save-answer.js';
import { fileByFile, lastConfirmed, linesOfWhy, namesNoTest, orCannotBeRead, rulesOf, shownClaims, testIsGone, type ShownClaim } from './shown.js';
import { questionOf, saveAsShown, whoCanAnswer, type AnswerContext } from './two-steps.js';

// Confirming a claim, in the two steps of two-steps.ts.

export interface ConfirmContext extends AnswerContext {
  anchoring: Anchoring & CodeText;
}

/** All that a person has to see before answering. Nothing in it is cut, and it can go through JSON. */
export interface ConfirmQuestion {
  /** The id of its capability. */
  capability: string;
  /** As it is stored, with who wrote it. */
  claim: Claim;
  code: CodeInQuestion[];
  tests: TestInQuestion[];
  /** The records about the claim that are not there, which a yes stores as lost (ADR-0024). */
  lost: LostRecord[];
  /** As whom the person answers. */
  name: string;
  /** Who can answer. If it is another one when the answer comes, nothing is saved. */
  list: readonly string[];
}

export interface CodeInQuestion {
  target: string;
  /** What counts of it. The passages have the whole piece, also when it is only the signature. */
  mode: AnchorMode;
  passages: readonly Passage[];
}

export interface TestInQuestion {
  target: string;
  /** How much it is said to prove. */
  strength?: TestStrength;
  /** The value that a yes stores: the one of now or, of a test that is not accepted, the one it had. */
  fingerprint: string;
  /** Whether it is another than when it was tied. */
  changed: boolean;
  /** All that counts of it as it is now. None when it cannot be read. */
  passages: readonly Passage[];
  /** Why a yes does not accept it, to be read after its target. It proves nothing as it is now. */
  whyNotAccepted?: string;
}

/** The first step: the question, or why nobody can answer it. */
export function askToConfirm(context: ConfirmContext, id: string): Promise<ConfirmQuestion> {
  return questionOf(context.store, () => prepare(context, id));
}

/**
 * The second step, for a yes: the claim is confirmed only if everything is as it was shown. Another claim of its
 * capability can have changed meanwhile, and stays as it is.
 */
export function confirmClaim(context: ConfirmContext, shown: ConfirmQuestion): Promise<SavedAnswer> {
  const { store } = context;
  return saveAsShown(store, shown, () => prepare(context, shown.claim.id), ({ capability, claim, question }) => {
    const change = context.ids.next('chg');
    const recordedAt = timestampOf(context.clock);
    const { id, answeredIn, text, anchors } = claim;
    const tests = testsAccepted(claim, question, change);
    return saveAnswer(store, {
      ...{ capability, before: claim, change, name: question.name },
      claim: {
        ...claim,
        status: 'confirmed',
        answeredIn: change,
        ...(tests !== undefined && { tests }),
        provenance: { ...claim.provenance, confirmedBy: { type: 'human', name: question.name }, confirmedAt: recordedAt },
      },
      intent: `Confirm ${id} of ${capability.id}.`,
      operation: {
        ...{ op: 'confirm', claim: id, recordedAt },
        ...(answeredIn !== undefined && { after: answeredIn }),
        ...{ status: 'confirmed', text, anchors, ...(tests !== undefined && { tests }) },
        ...storedAsLost(question.lost),
      },
    });
  });
}

/** Everything that a question has, or why nobody can answer it. */
async function prepare(context: ConfirmContext, id: string): Promise<{ capability: Capability; claim: Claim; question: ConfirmQuestion }> {
  const { store, anchoring } = context;
  assertClaimId(id);
  const inGit = await context.nameInGit();
  const { found: { capability, claim }, recorded } = await readWithRecords(store, () => findClaim(context, id), (found) => [{ claims: [found.claim] }]);
  const name = whoCanAnswer(inGit, recorded);
  assertRetirementAllows(claim, recorded, capability.id);
  const [shown] = await shownClaims([{ claim, capability: capability.id }], recorded, anchoring);
  if (shown === undefined) throw new Error('what was read is not shown');
  assertInferred(shown);
  const code = await fileByFile(claim.anchors.map((anchor) => ({ target: anchor.target, ask: () => codeInQuestion(anchoring, anchor) })));
  const tests = await fileByFile((claim.tests ?? []).map((test) => ({ target: test.target, ask: () => testInQuestion(anchoring, test) })));
  return { capability, claim, question: { capability: capability.id, claim, code, tests, lost: lostRecordsOf(claim, recorded), name, list: recorded.people.list } };
}

function assertInferred(shown: ShownClaim): void {
  const { id, status } = shown;
  switch (status) {
    case 'inferred':
      return;
    case 'in-doubt':
      throw new CommandError(`${id} is in doubt, so it cannot be confirmed. Nothing was saved`, linesOfWhy(shown));
    case 'not-checked':
      throw new CommandError(`${id} cannot be confirmed, because some of its code cannot be read or compared: mend that first. Nothing was saved`, linesOfWhy(shown));
    case 'confirmed':
      throw new CommandError(`${id} is already confirmed. Nothing was saved`, [lastConfirmed(shown) ?? []].flat());
    case 'proposed':
    case 'retired':
      throw new CommandError(`${id} is ${status}, and only a claim that is inferred can be confirmed. Nothing was saved`);
  }
}

export async function codeInQuestion(anchoring: CodeText, { target, mode }: Anchor): Promise<CodeInQuestion> {
  const [path, symbol] = splitTarget(target);
  const text = await (mode === 'file' ? anchoring.textOf(path) : anchoring.textOf(path, symbol));
  // Its value was the same a moment ago, so something is changing it.
  if (!text.ok) throw new CommandError(`${target} cannot be shown: ${text.problem}. Nothing was saved`);
  return { target, mode, passages: text.passages };
}

export async function testInQuestion(anchoring: Anchoring & CodeText, { target, strength, fingerprint }: TestRef): Promise<TestInQuestion> {
  const [path, title] = splitTarget(target);
  const its = { target, ...(strength !== undefined && { strength }), fingerprint };
  const notAccepted = (why: string, passages: readonly Passage[] = []): TestInQuestion => ({ ...its, changed: false, passages, whyNotAccepted: why });
  if (title === '') return notAccepted(namesNoTest);
  // Under the rules of its value: with others, nobody could say whether it changed.
  const now = await orCannotBeRead(anchoring.resolveTest({ path, title }, rulesOf(fingerprint)));
  const text = now.ok ? await orCannotBeRead(anchoring.textOfTest(path, title)) : now;
  if (!now.ok || !text.ok) {
    const { reason, problem } = now.ok ? (text as Extract<typeof text, { ok: false }>) : now;
    return notAccepted(reason === 'not-there' ? testIsGone : problem);
  }
  if (now.stoppedBy !== undefined) return notAccepted(whyItDoesNotRun(now.stoppedBy), text.passages);
  return { ...its, fingerprint: now.fingerprint, changed: now.fingerprint !== fingerprint, passages: text.passages };
}

/** The tests of a claim as a yes leaves them. */
function testsAccepted({ tests }: Claim, question: ConfirmQuestion, change: string): TestRef[] | undefined {
  return tests?.map((test, index) => {
    const shown = question.tests[index];
    if (shown === undefined) throw new Error('a test is not in the question');
    return shown.whyNotAccepted === undefined ? { ...test, fingerprint: shown.fingerprint, acceptedIn: change } : test;
  });
}
