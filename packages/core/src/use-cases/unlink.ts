import { withoutWhatIsNotSeen } from '../model/person-names.js';
import type { Anchor, AnchorMode, Capability, Claim, TestRef, TestStrength } from '../model/schemas.js';
import { problemsOfNewTexts } from '../model/texts.js';
import type { Anchoring } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { CommandError } from './command-error.js';
import { assertClaimId, findClaim } from './link.js';
import { readWithRecords } from './lint.js';
import { saveAnswer, type SavedAnswer } from './save-answer.js';
import { linesOfWhy, shownWithItsTies, type ShownStatus, type TieNow } from './shown.js';
import { questionOf, saveAsShown, whoCanAnswer, type AnswerContext } from './two-steps.js';

// Letting go of what a claim is tied to, in the two steps of two-steps.ts. It confirms nothing, and clears no doubt
// (ADR-0025, "Changing a tie does not clear a doubt").

export interface UnlinkContext extends AnswerContext {
  anchoring: Anchoring;
}

export interface UnlinkInput {
  claim: string;
  /** The code to let go of, each one as the claim has it. */
  targets: readonly string[];
  /** The same for its tests. */
  tests: readonly string[];
  /** Why, as the person says it. */
  reason: string;
}

/** All that a person has to see before answering. Nothing in it is cut, and it can go through JSON. */
export interface UnlinkQuestion {
  /** The id of its capability. */
  capability: string;
  /** As it is stored, with who wrote it. */
  claim: Claim;
  /** The one that is shown now, and not always the one that is stored. */
  status: ShownStatus;
  /** Each reason of that status, as show gives it. */
  why: readonly string[];
  goes: TiesInQuestion;
  stays: TiesInQuestion;
  /** Why they are let go. */
  reason: string;
  /** What a yes leaves, besides the ties. */
  leaves: {
    /** The claim is in doubt, and stays so also if the code goes back. */
    inDoubt: boolean;
    /** It had code, and has none. */
    noCode: boolean;
  };
  /** As whom the person answers. */
  name: string;
  /** Who can answer. If it is another one when the answer comes, nothing is saved. */
  list: readonly string[];
}

/** In the order of the claim. One that it has twice is there twice. */
export interface TiesInQuestion {
  code: readonly CodeTie[];
  tests: readonly TestTie[];
}

export interface CodeTie extends TieNow {
  target: string;
  /** What counts of it. */
  mode: AnchorMode;
}

export interface TestTie extends TieNow {
  target: string;
  /** How much it is said to prove. */
  strength?: TestStrength;
}

/** The first step: the question, or why nobody can answer it. */
export function askToUnlink(context: UnlinkContext, input: UnlinkInput): Promise<UnlinkQuestion> {
  return questionOf(context.store, () => prepare(context, input));
}

/** The second step, for a yes: the ties of the question are let go only if everything is as it was shown. */
export function unlinkClaim(context: UnlinkContext, shown: UnlinkQuestion): Promise<SavedAnswer> {
  const targetsOf = (ties: readonly { target: string }[]): string[] => [...new Set(ties.map(({ target }) => target))];
  const input: UnlinkInput = { claim: shown.claim.id, targets: targetsOf(shown.goes.code), tests: targetsOf(shown.goes.tests), reason: shown.reason };
  return saveAsShown(context.store, shown, () => prepare(context, input), ({ capability, question }) => {
    const { claim: before, goes, leaves, name, reason } = question;
    const { id, answeredIn, text } = before;
    const change = context.ids.next('chg');
    const code = parted(before.anchors, targetsOf(goes.code));
    const tests = parted(before.tests ?? [], targetsOf(goes.tests));
    const status = leaves.inDoubt ? 'in-doubt' : before.status;
    if (status === 'retired') throw new Error('a retired claim is refused before');
    const left = { anchors: code.stay, ...(tests.stay.length > 0 && { tests: tests.stay }) };
    const claim: Claim = { ...before, status, answeredIn: change, ...left };
    if (tests.stay.length === 0) delete claim.tests;
    return saveAnswer(context.store, {
      ...{ capability, before, claim, change, name },
      intent: `Let go of what ${id} of ${capability.id} is tied to.`,
      operation: {
        ...{ op: 'unlink', claim: id, recordedAt: timestampOf(context.clock) },
        ...(answeredIn !== undefined && { after: answeredIn }),
        ...{ status, text, ...left, why: reason },
        from: { ...(code.go.length > 0 && { anchors: code.go }), ...(tests.go.length > 0 && { tests: tests.go }) },
      },
    });
  });
}

/** Everything that a question has, or why nobody can answer it. Whoever cannot answer is told only that. */
async function prepare(context: UnlinkContext, { claim: id, targets, tests: testTargets, reason }: UnlinkInput): Promise<{ capability: Capability; question: UnlinkQuestion }> {
  const { store, anchoring } = context;
  assertClaimId(id);
  const inGit = await context.nameInGit();
  const { found: { capability, claim }, recorded } = await readWithRecords(store, () => findClaim(context, id), (found) => [{ claims: [found.claim] }]);
  const name = whoCanAnswer(inGit, recorded);
  if (claim.status === 'retired') throw new CommandError(`${id} is retired, so nothing that it is tied to counts any more. Nothing was saved`);
  assertCanLetGo(capability, claim, { targets, tests: testTargets, reason });

  const { shown, nowOf } = await shownWithItsTies(claim, recorded, anchoring);
  const inCode = parted(claim.anchors, targets);
  const inTests = parted(claim.tests ?? [], testTargets);
  const codeTie = (anchor: Anchor): CodeTie => ({ target: anchor.target, mode: anchor.mode, ...nowOf(anchor) });
  const testTie = (test: TestRef): TestTie => ({ target: test.target, ...(test.strength !== undefined && { strength: test.strength }), ...nowOf(test) });
  const goes = { code: inCode.go.map(codeTie), tests: inTests.go.map(testTie) };
  const stays = { code: inCode.stay.map(codeTie), tests: inTests.stay.map(testTie) };

  const notRead = (shown.why?.code ?? []).filter(({ inDoubt }) => !inDoubt);
  if (notRead.length > 0 && (goes.tests.length > 0 || goes.code.some(({ is }) => is !== 'cannot-be-read'))) {
    throw new CommandError(
      `nothing was let go of ${id}: some of its code cannot be read or compared, and until that is mended only that code can be let go. Nothing was saved`,
      notRead.map(({ target, problem }) => `${target}: ${problem}`),
    );
  }
  const question: UnlinkQuestion = {
    ...{ capability: capability.id, claim, status: shown.status, why: linesOfWhy(shown), goes, stays, reason },
    leaves: {
      inDoubt: shown.status === 'in-doubt' || goes.code.some(({ is }) => is === 'cannot-be-read'),
      noCode: goes.code.length > 0 && stays.code.length === 0,
    },
    ...{ name, list: recorded.people.list },
  };
  return { capability, question };
}

function assertCanLetGo(capability: Capability, { id, anchors, tests: testRefs = [] }: Claim, { targets, tests, reason }: Omit<UnlinkInput, 'claim'>): void {
  if (targets.length + tests.length === 0) throw new CommandError('nothing to let go of was given: name some code or a test that the claim is tied to. Nothing was saved');
  assertReason(reason);

  // As they are stored, and not as a link would take them today: an old tie can be let go too.
  const isIn = (ties: readonly { target: string }[], target: string): boolean => ties.some((tie) => tie.target === target);
  const whyNot = (its: readonly { target: string }[], others: readonly { target: string }[], ofTheOther: string) => (target: string, index: number, given: readonly string[]): string[] => {
    if (given.indexOf(target) !== index) return [`${target}: is given twice`];
    if (isIn(its, target)) return [];
    return [`${target}: the claim is ${isIn(others, target) ? ofTheOther : 'not tied to it'}`];
  };
  const given = [...targets, ...tests];
  const problems = [
    ...targets.flatMap(whyNot(anchors, testRefs, 'tied to it as a test: give it with --test')),
    ...tests.flatMap(whyNot(testRefs, anchors, 'tied to it as code, and not as a test')),
  ];
  // Of one that it has and was given in another way, the problem itself says what to do.
  const whereToLook = given.every((target) => isIn([...anchors, ...testRefs], target)) ? '' : `: ctxdoc show ${capability.id} says what it is tied to`;
  if (problems.length > 0) throw new CommandError(`nothing was let go of ${id}. Nothing was saved${whereToLook}`, problems);
}

/** Of every answer that needs one. */
export function assertReason(reason: string): void {
  if (withoutWhatIsNotSeen(reason) === '') throw new CommandError('a reason is needed, to be kept with the answer. Nothing was saved');
  const wrong = problemsOfNewTexts({ reason });
  if (wrong.length > 0) throw new CommandError('the reason is not valid. Nothing was saved', wrong);
}

/** The ties to those targets, and the others, each in the order of the claim. */
function parted<T extends { target: string }>(ties: readonly T[], targets: readonly string[]): { go: T[]; stay: T[] } {
  return { go: ties.filter(({ target }) => targets.includes(target)), stay: ties.filter(({ target }) => !targets.includes(target)) };
}
