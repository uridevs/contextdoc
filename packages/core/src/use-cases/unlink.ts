import { holdsEmail, withoutWhatIsNotSeen } from '../model/person-names.js';
import type { Anchor, AnchorMode, Capability, Claim, TestRef, TestStrength } from '../model/schemas.js';
import { asCommand, problemsOfNewTexts, withoutNotSeen } from '../model/texts.js';
import type { Anchoring } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { CommandError } from './command-error.js';
import { correctionsLeftBehind, filesOfTie, tiesNotTold, type KindOfTie, type TieNotThere } from './as-recorded.js';
import { assertClaimId, findClaim } from './link.js';
import { assertRetirementAllows, readWithRecords, type Recorded } from './lint.js';
import { idOfNoneBefore, joined, recordedWith, tiesLacking, whatToDoAbout, withRetirementAdvice, type CodeToMend } from './reaffirmable.js';
import { saveAnswer, type AnswerGiven, type SavedAnswer } from './save-answer.js';
import { linesOfReasons, shownWithItsTies, type ShownStatus, type TieNow } from './shown.js';
import { questionOf, saveAsShown, whoCanAnswer, type AnswerContext } from './two-steps.js';

// Letting go of what a claim is tied to, in the two steps of two-steps.ts. It confirms nothing, and clears no doubt
// (ADR-0025, "Changing a tie does not clear a doubt").

export interface UnlinkContext extends AnswerContext {
  anchoring: Anchoring;
}

export interface UnlinkInput {
  claim: string;
  /** The code to let go of, each one as the claim has it or, when it has to have it and does not, as its records do. */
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
    /** What to do then about that doubt. Not there when the reasons of now already say it. */
    whatToDo?: string;
    /** Correction records that the claim still does not have. */
    corrections?: readonly string[];
  };
  /** As whom the person answers. */
  name: string;
  /** Who can answer. If it is another one when the answer comes, nothing is saved. */
  list: readonly string[];
}

/** In the order of the claim, and then those that it does not have. One that it has twice is there twice. */
export interface TiesInQuestion {
  code: readonly CodeTie[];
  tests: readonly TestTie[];
}

interface TieInQuestion extends TieNow {
  /** The records that have it, when the claim has to have it and does not: several when they do not have it with the same values. */
  onlyIn?: readonly string[];
}

export interface CodeTie extends TieInQuestion {
  target: string;
  /** What counts of it. */
  mode: AnchorMode;
}

export interface TestTie extends TieInQuestion {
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
  const input: UnlinkInput = { claim: shown.claim.id, targets: targetsOf(shown.goes.code), tests: targetsOf(shown.goes.tests), reason: shown.reason };
  return saveAsShown(context.store, shown, () => prepare(context, input), ({ capability, question, notThere }) =>
    saveAnswer(context.store, { capability, before: question.claim, ...asLetGo(question, notThere, context.ids.next('chg'), timestampOf(context.clock)) }),
  );
}

/** The claim as a yes to that question leaves it, and what its record says. */
function asLetGo({ capability, claim: before, goes, leaves, name, reason }: Omit<UnlinkQuestion, 'list'>, notThere: Required<Ties>, change: string, recordedAt: string): AnswerGiven & { claim: Claim } {
  const { id, answeredIn, text } = before;
  const code = parted(before.anchors, targetsOf(goes.code));
  const tests = parted(before.tests ?? [], targetsOf(goes.tests));
  const status = leaves.inDoubt ? 'in-doubt' : before.status;
  if (status === 'retired') throw new Error('a retired claim is refused before');
  const left = { anchors: code.stay, ...(tests.stay.length > 0 && { tests: tests.stay }) };
  const claim: Claim = { ...before, status, answeredIn: change, ...left };
  if (tests.stay.length === 0) delete claim.tests;
  return {
    ...{ claim, change, name },
    intent: `Let go of what ${id} of ${capability} is tied to.`,
    operation: {
      ...{ op: 'unlink', claim: id, recordedAt },
      ...(answeredIn !== undefined && { after: answeredIn }),
      ...{ status, text, ...left, why: reason },
      from: tiesOf([...code.go, ...notThere.anchors], [...tests.go, ...notThere.tests]),
    },
  };
}

const targetsOf = (ties: readonly { target: string }[]): string[] => [...new Set(ties.map(({ target }) => target))];

/** Everything that a question has, or why nobody can answer it. Whoever cannot answer is told only that. */
async function prepare(context: UnlinkContext, { claim: id, targets, tests: testTargets, reason }: UnlinkInput): Promise<{ capability: Capability; question: UnlinkQuestion; notThere: Required<Ties> }> {
  const { store, anchoring } = context;
  assertClaimId(id);
  const inGit = await context.nameInGit();
  const { found: { capability, claim }, recorded } = await readWithRecords(store, () => findClaim(context, id), (found) => [{ claims: [found.claim] }]);
  const name = whoCanAnswer(inGit, recorded);
  assertRetirementAllows(claim, recorded, capability.id);
  // Also each one that link takes no new value for: letting go of it is the way to one.
  const lacks = joined(tiesLacking(claim, recorded), tiesNotTold(claim, recorded.byClaim.get(id)));
  assertCanLetGo(capability, claim, lacks, { targets, tests: testTargets, reason });

  // The one that is let go of is the one of the file that is named.
  const asRecorded = (kind: KindOfTie, given: readonly string[]): { files: string[]; tie: Anchor | TestRef }[] =>
    lacks.flatMap(({ kind: its, target, ties }) => (its === kind && given.includes(target) ? ties.slice(0, 1).map(({ tie }) => ({ files: filesOfTie(ties), tie })) : []));
  const codeNotThere = asRecorded('anchors', targets) as { files: string[]; tie: Anchor }[];
  const testsNotThere = asRecorded('tests', testTargets) as { files: string[]; tie: TestRef }[];
  const notThere = { anchors: codeNotThere.map(({ tie }) => tie), tests: testsNotThere.map(({ tie }) => tie) };
  const { shown, nowOf, toMend } = await shownWithItsTies(claim, notThere, recorded, anchoring, { lettingGo: targets });
  const inCode = parted(claim.anchors, targets);
  const inTests = parted(claim.tests ?? [], testTargets);
  const codeTie = (anchor: Anchor): CodeTie => ({ target: anchor.target, mode: anchor.mode, ...nowOf(anchor) });
  const testTie = (test: TestRef): TestTie => ({ target: test.target, ...(test.strength !== undefined && { strength: test.strength }), ...nowOf(test) });
  const goes = {
    code: [...inCode.go.map(codeTie), ...codeNotThere.map(({ files, tie }) => ({ ...codeTie(tie), onlyIn: files }))],
    tests: [...inTests.go.map(testTie), ...testsNotThere.map(({ files, tie }) => ({ ...testTie(tie), onlyIn: files }))],
  };
  const stays = { code: inCode.stay.map(codeTie), tests: inTests.stay.map(testTie) };

  // Only what it is tied to stops this: a tie that is lacking stays lacking.
  const notRead = (shown.why?.code ?? []).filter(({ target, inDoubt }) => !inDoubt && claim.anchors.some((anchor) => anchor.target === target));
  if (notRead.length > 0 && (goes.tests.length > 0 || goes.code.some(({ is }) => is !== 'cannot-be-read'))) {
    throw new CommandError(
      `nothing was let go of ${id}: some of its code cannot be read or compared, and until that is mended only that code can be let go. Nothing was saved`,
      notRead.map(({ target, problem }) => `${target}: ${problem}`),
    );
  }
  const question: UnlinkQuestion = {
    ...{ capability: capability.id, claim, status: shown.status, why: linesOfReasons(shown), goes, stays, reason },
    leaves: {
      inDoubt: shown.status === 'in-doubt' || goes.code.some(({ is }) => is === 'cannot-be-read'),
      noCode: inCode.go.length > 0 && inCode.stay.length === 0,
    },
    ...{ name, list: recorded.people.list },
  };
  const whatToDo = question.leaves.inDoubt ? whatToDoAfter(question, notThere, recorded, toMend) : undefined;
  const corrections = correctionsLeftBehind(claim, recorded.byClaim.get(id)).map(({ file }) => file);
  return { capability, question: { ...question, leaves: { ...question.leaves, ...(whatToDo !== undefined && { whatToDo }), ...(corrections.length > 0 && { corrections }) } }, notThere };
}

/** What to do about the claim once those ties are let go. */
function whatToDoAfter(question: UnlinkQuestion, notThere: Required<Ties>, recorded: Recorded, toMend: readonly CodeToMend[]): string | undefined {
  const after = asLetGo(question, notThere, idOfNoneBefore, question.claim.provenance.recordedAt);
  const gone = targetsOf(question.goes.code);
  const records = recordedWith(recorded, after);
  const next = whatToDoAbout(after.claim, records, toMend.filter(({ target }) => !gone.includes(target)));
  return withRetirementAdvice(next, after.claim, records, question.stays.code.some(({ is }) => is === 'changed' || is === 'not-there'));
}

type Ties = Pick<Claim, 'anchors' | 'tests'>;

/** With only the lists that have something. */
function tiesOf(anchors: Anchor[], tests: TestRef[]): Partial<Ties> {
  return { ...(anchors.length > 0 && { anchors }), ...(tests.length > 0 && { tests }) };
}

function assertCanLetGo(capability: Capability, { id, anchors, tests: testRefs = [] }: Claim, lacks: readonly TieNotThere[], { targets, tests, reason }: Omit<UnlinkInput, 'claim'>): void {
  if (targets.length + tests.length === 0) throw new CommandError('nothing to let go of was given: name some code or a test that the claim is tied to. Nothing was saved');
  assertReason(reason);

  // As they are stored, and not as a link would take them today: an old tie can be let go too.
  const isIn = (ties: readonly { target: string }[], target: string): boolean => ties.some((tie) => tie.target === target);
  const given = [...targets, ...tests];
  const known = [...anchors, ...testRefs, ...lacks];
  const seeTies = `To see what it is tied to: ${asCommand(`ctxdoc show ${capability.id}`)}`;
  // An unquoted reason can leave words among the targets. An @ at the start of a path part is fine.
  if (given.some((target) => !isIn(known, target) && target.split('/').some((part) => holdsEmail(withoutNotSeen(part))))) {
    throw new CommandError('a target looks like an e-mail. Nothing was saved: put the reason between quotes and leave out the e-mail', [seeTies]);
  }
  const whyNot = (its: readonly { target: string }[], kind: KindOfTie, others: readonly { target: string }[], asTheOther: string) => (target: string, index: number, given: readonly string[]): string[] => {
    if (given.indexOf(target) !== index) return [`${target}: is given twice`];
    const lacking = lacks.filter((one) => one.target === target);
    if (isIn(its, target) || lacking.some((one) => one.kind === kind)) return [];
    if (isIn(others, target)) return [`${target}: the claim is tied to it ${asTheOther}`];
    const [first] = lacking;
    return [`${target}: ${first === undefined ? 'the claim is not tied to it' : `${first.file} has that tie of the claim ${asTheOther}`}`];
  };
  const problems = [
    ...targets.flatMap(whyNot(anchors, 'anchors', testRefs, 'as a test: give it with --test')),
    ...tests.flatMap(whyNot(testRefs, 'tests', anchors, 'as code, and not as a test')),
  ];
  // Of one that it has and was given in another way, the problem itself says what to do.
  const whereToLook = given.every((target) => isIn(known, target)) ? [] : [seeTies];
  if (problems.length > 0) throw new CommandError(`nothing was let go of ${id}. Nothing was saved`, [...problems, ...whereToLook]);
}

/** Of every answer that needs one. */
export function assertReason(reason: string): void {
  // A command that the tool gives has it in the place of the reason, and it can be copied without writing one.
  if (reason.trim() === '<why>') throw new CommandError('write the reason in the place of <why>. Nothing was saved');
  if (withoutWhatIsNotSeen(reason) === '') throw new CommandError('a reason is needed, to be kept with the answer. Nothing was saved');
  const wrong = problemsOfNewTexts({ reason });
  if (wrong.length > 0) throw new CommandError('the reason is not valid. Nothing was saved', wrong);
  if (holdsEmail(withoutNotSeen(reason))) {
    throw new CommandError('e-mail or something that looks like one in the reason. Nothing was saved: remove the e-mail, or reword text that looks like one');
  }
}

/** The ties to those targets, and the others, each in the order of the claim. */
function parted<T extends { target: string }>(ties: readonly T[], targets: readonly string[]): { go: T[]; stay: T[] } {
  return { go: ties.filter(({ target }) => targets.includes(target)), stay: ties.filter(({ target }) => !targets.includes(target)) };
}
