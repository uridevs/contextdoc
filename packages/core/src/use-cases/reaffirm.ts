import type { Anchor, Capability, Claim, TestRef } from '../model/schemas.js';
import type { Anchoring, CodeText, TextResolution } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { changeSince, textBefore, tiesBefore, type ChangeSince, type TextBefore, type TieBefore } from './before.js';
import { asCommand, problemsOfNewTexts, withoutNotSeen } from '../model/texts.js';
import { reaffirmIt, replacementText } from './answer-commands.js';
import { CommandError } from './command-error.js';
import { correctionsBefore } from './correction-before.js';
import { codeInQuestion, testInQuestion, type CodeInQuestion, type ConfirmContext, type TestInQuestion } from './confirm.js';
import { assertClaimId, findClaim, resolveAnchor, splitTarget } from './link.js';
import { filesOfTie, lostCorrectionTextAdvice, type ClaimRecords } from './as-recorded.js';
import { assertRetirementAllows, lostRecordsOf, readWithRecords, type LostRecord } from './lint.js';
import { asReviewed, leftOnce, testsOnce, tiesLacking, whatComesFirst, whatGoesBack, withItsTies, worthOfCode, type PutBack, type TiedTwice } from './reaffirmable.js';
import { saveAnswer, type SavedAnswer } from './save-answer.js';
import { fileByFile, linesOfReasons, linesOfWhy, namesNoTest, orCannotBeRead, shownWithItsTies, type ShownClaim, type ShownStatus } from './shown.js';
import { questionOf, saveAsShown, whoCanAnswer } from './two-steps.js';
import { assertReason } from './unlink.js';

// Saying that a claim in doubt, or a confirmed one, is still true with the code of now, in the two steps of two-steps.ts
// (ADR-0025, "What an answer does"). A correction uses these same steps with a replacement text.

export interface ReaffirmInput {
  claim: string;
  /** Why the claim is still true, or why its text changes. */
  reason: string;
  /** Only for a correction. */
  newText?: string;
}

/**
 * All that a person has to see before answering, but for the code of before, which whoever shows it looks for with codeOfBefore:
 * its value is here, and the same value is the same code. Nothing in it is cut, and it can go through JSON.
 */
export interface ReaffirmQuestion extends ReturnType<typeof correctionsBefore> {
  /** The id of its capability. */
  capability: string;
  /** As it is stored, with who wrote it. */
  claim: Claim;
  /** The one that is shown now, and not always the one that is stored. */
  status: ShownStatus;
  /** Each reason of that status, as show gives it. */
  why: readonly string[];
  /** What a yes leaves it tied to, also what it is not tied to now and is put back. */
  code: readonly CodeToReaffirm[];
  tests: readonly TestToReaffirm[];
  /** What was let go since the last answer that confirms, and is not tied now. */
  letGo: readonly LetGoSince[];
  /** In a correction, or when the text before differs or is unknown. */
  text?: TextBefore;
  newText?: string;
  twice: readonly TiedTwice[];
  /** What goes back to how it was in the record that brought the claim. */
  putBack: readonly PutBack[];
  /** The records about the claim that are not there. Without the one that brought it, nobody can tell what has to go back. */
  lost: readonly LostRecord[];
  reason: string;
  /** As whom the person answers. */
  name: string;
  /** Who can answer. If it is another one when the answer comes, nothing is saved. */
  list: readonly string[];
}

export interface CodeToReaffirm extends CodeInQuestion {
  /** The value that a yes stores, with the newest rules. */
  fingerprint: string;
  /** Against the value of before, and never against the one of its tie. */
  change: ChangeSince;
  /** Only when it is the same as before and not as its tie has it. A reason of the status says then that it changed. */
  changedSinceTied?: true;
  before: TieBefore;
  /** Only of one that the claim is not tied to: a yes puts it back. */
  notInClaim?: NotInClaim;
}

/** What the records say of a tie that the claim does not have. */
export interface NotInClaim {
  /** The ones that have it: several when they do not have it in the same way. */
  files: readonly string[];
  /** The last one that let go of it, which does not count: it does not lead to the claim as it is. */
  letGoIn?: string;
  /** The answer that is not there and can have let go of it. */
  mayBeLetGoIn?: string;
  /** Its answers come one after another in a ring, so nobody knows whether one let go of it. */
  inRing?: true;
}

export interface TestToReaffirm extends Omit<TestInQuestion, 'changed'> {
  change: ChangeSince;
  changedSinceTied?: true;
  before: TieBefore;
  notInClaim?: NotInClaim;
  /** Only of one that a yes does not accept, when check goes on naming it after the yes. */
  staysToReview?: true;
  /** Only when what it says of who gave its strength is what no record of it says: a yes stores the one of its records, or none. */
  sourceAfterAYes?: { is?: TestRef['strengthSource']; becomes?: TestRef['strengthSource'] };
}

export interface LetGoSince {
  before: TieBefore;
  change: ChangeSince;
  /** What is there now with that name, or why it cannot be shown. */
  now: TextResolution;
}

/** The first step: the question, or why nobody can answer it. */
export function askToReaffirm(context: ConfirmContext, input: ReaffirmInput): Promise<ReaffirmQuestion> {
  return questionOf(context.store, () => prepare(context, input));
}

/** The second step, for a yes: the claim is confirmed with the code of now only if everything is as it was shown. */
export function reaffirmClaim(context: ConfirmContext, shown: ReaffirmQuestion): Promise<SavedAnswer> {
  const { claim, reason, newText } = shown;
  const input: ReaffirmInput = { claim: claim.id, reason, ...(newText !== undefined && { newText }) };
  return saveAsShown(context.store, shown, () => prepare(context, input), ({ capability, question, ties }) =>
    saveAnswer(context.store, { capability, before: question.claim, ...asReviewed(question, ties, context.ids.next('chg'), timestampOf(context.clock)) }),
  );
}

/** Everything that a question has, or why nobody can answer it. Whoever cannot answer is told only that. */
async function prepare(context: ConfirmContext, { claim: id, reason, newText }: ReaffirmInput): Promise<{ capability: Capability; question: ReaffirmQuestion; ties: readonly TestRef[] }> {
  const { store, anchoring } = context;
  assertClaimId(id);
  const inGit = await context.nameInGit();
  const { found: { capability, claim }, recorded } = await readWithRecords(store, () => findClaim(context, id), (found) => [{ claims: [found.claim] }]);
  const name = whoCanAnswer(inGit, recorded);
  assertRetirementAllows(claim, recorded, capability.id);
  assertReason(reason);
  const correcting = newText !== undefined;
  const { shown, nowOf, toMend } = await shownWithItsTies(claim, { anchors: [] }, recorded, anchoring, { reviewing: correcting ? 'correct' : 'reaffirm' });
  assertCanBeReviewed(claim, shown, correcting);
  const first = whatComesFirst(claim, recorded, toMend, correcting);
  if (first !== undefined) throw new CommandError(first.message, first.lines);
  const lost = lostRecordsOf(claim, recorded);

  const whole = withItsTies(claim, recorded);
  const lacking = tiesLacking(claim, recorded);
  const notInClaim = (target: string, kind: 'anchors' | 'tests'): { notInClaim?: NotInClaim } => {
    const its = lacking.find((one) => one.target === target && one.kind === kind);
    if (its === undefined) return {};
    const { ties, letGoIn, stops } = its;
    const lost = stops !== undefined && (stops.inRing ? { inRing: true as const } : { mayBeLetGoIn: stops.change });
    return { notInClaim: { files: filesOfTie(ties), ...(letGoIn !== undefined && { letGoIn }), ...lost } };
  };
  const before = tiesBefore(whole, recorded);
  const beforeOf = (tie: Anchor | TestRef): TieBefore => {
    const its = before.find(({ target, kind, isTied }) => isTied && target === tie.target && kind === ('mode' in tie ? 'code' : 'test'));
    if (its === undefined) throw new Error('a tie has nothing of before');
    return its;
  };
  // A value that no record made was changed by hand: that says nothing of the code. A reason of the status names it.
  const made = valuesInRecords(recorded.byClaim.get(id));
  /** Of a target that is tied more than once, any of its ties. */
  const otherThanTied = (its: { target: string; change: ChangeSince }, ties: readonly (Anchor | TestRef)[]): { changedSinceTied?: true } =>
    its.change === 'same' && ties.some((tie) => tie.target === its.target && nowOf(tie).is === 'changed' && made.has(`${tie.target}\n${tie.fingerprint}`)) ? { changedSinceTied: true } : {};
  const anchors = leftOnce(whole.anchors, 'code', worthOfCode);
  const tests = testsOnce(whole);
  const sources = tests.stay.map((test) => sourceAfterAYes(test, recorded.byClaim.get(id)));
  const text = textBefore(claim, recorded);
  const [codeNow, testsNow] = [
    await fileByFile(anchors.stay.map((anchor) => ({ target: anchor.target, ask: () => codeToReaffirm(anchoring, anchor, beforeOf(anchor)) }))),
    await fileByFile(tests.stay.map((test) => ({ target: test.target, ask: async () => ({ test, its: await testToReaffirm(anchoring, test, beforeOf(test)) }) }))),
  ];
  const replacement = newText === undefined ? undefined : correctionText(newText, claim, shown.status);
  const why = linesOfReasons(shown).map((line) =>
    !correcting && line.startsWith('In doubt: it has another text than ') && line.endsWith(lostCorrectionTextAdvice)
      ? line.slice(0, -lostCorrectionTextAdvice.length)
      : line,
  );
  const question: ReaffirmQuestion = {
    ...{ capability: capability.id, claim, status: shown.status, why },
    code: codeNow.map((its) => ({ ...its, ...otherThanTied(its, whole.anchors), ...notInClaim(its.target, 'anchors') })),
    tests: testsNow.map(({ test, its }) => ({
      ...sources[tests.stay.indexOf(test)],
      ...{ ...its, ...otherThanTied(its, whole.tests ?? []), ...notInClaim(its.target, 'tests') },
      // It keeps the value that it had, so what is wrong with it now still is after a yes.
      ...(its.whyNotAccepted !== undefined && nowOf(test).is !== 'same' && { staysToReview: true as const }),
    })),
    letGo: await fileByFile(before.filter(({ isTied }) => !isTied).map((one) => ({ target: one.target, ask: () => letGoSince(anchoring, one) }))),
    ...((newText !== undefined || 'because' in text || text.text !== claim.text) && { text }),
    ...(replacement !== undefined && { newText: replacement }),
    twice: [...anchors.twice, ...tests.twice],
    putBack: whatGoesBack(claim, recorded.byClaim.get(id)),
    ...{ lost, reason, name, list: recorded.people.list },
    ...correctionsBefore(claim, recorded),
  };
  return { capability, question, ties: tests.stay.map((test, index) => withSourceAfter(test, sources[index])) };
}

/** When no record of a test says who gave its strength as the claim does, a yes stores what the last one says. */
function sourceAfterAYes({ target, strengthSource }: TestRef, { added = [], linked = [], answers = [] }: Partial<ClaimRecords> = {}): Pick<TestToReaffirm, 'sourceAfterAYes'> {
  const all = [...added.map(({ claim }) => claim), ...linked, ...answers.map(({ answer }) => answer)];
  const its = all.flatMap((one) => ('tests' in one ? (one.tests ?? []) : [])).filter((test) => test.target === target);
  const last = its.at(-1);
  if (last === undefined || its.some((test) => test.strengthSource === strengthSource)) return {};
  return { sourceAfterAYes: { ...(strengthSource !== undefined && { is: strengthSource }), ...(last.strengthSource !== undefined && { becomes: last.strengthSource }) } };
}

function withSourceAfter(test: TestRef, { sourceAfterAYes: after }: Pick<TestToReaffirm, 'sourceAfterAYes'> = {}): TestRef {
  if (after === undefined) return test;
  const rest = { ...test };
  delete rest.strengthSource;
  return { ...rest, ...(after.becomes !== undefined && { strengthSource: after.becomes }) };
}

/** Each value that some record gave to a tie of the claim, with its target. */
function valuesInRecords({ added = [], linked = [], answers = [] }: Partial<ClaimRecords> = {}): Set<string> {
  const all = [...added.map(({ claim }) => claim), ...linked, ...answers.map(({ answer }) => answer)];
  return new Set(all.flatMap((one) => [...('anchors' in one ? one.anchors : []), ...('tests' in one ? (one.tests ?? []) : [])].map(({ target, fingerprint }) => `${target}\n${fingerprint}`)));
}

function assertCanBeReviewed({ status: stored }: Claim, shown: ShownClaim, correcting: boolean): void {
  const { id, status } = shown;
  if (stored === 'proposed') throw new CommandError(`${id} is proposed, ${correcting ? 'so it cannot be corrected' : 'and only a claim that is confirmed or in doubt can be reaffirmed'}. Nothing was saved`, linesOfWhy(shown));
  if (!correcting && status === 'inferred') {
    throw new CommandError(`${id} is inferred, and nobody has confirmed it yet, so there is nothing to reaffirm. Nothing was saved`, [`To confirm it: ${asCommand(`ctxdoc confirm ${id}`)}`]);
  }
}

function correctionText(newText: string, { id, text }: Claim, status: ShownStatus): string {
  const problems = problemsOfNewTexts({ text: newText });
  if (problems.length > 0) throw new CommandError('the new text is not valid. Nothing was saved', problems);
  const written = withoutNotSeen(newText).trim();
  if (written === '') throw new CommandError('a new text is needed. Nothing was saved');
  if (written === replacementText) throw new CommandError(`write the new text in the place of ${replacementText}. Nothing was saved`);
  const trimmed = newText.trim();
  if (trimmed === text.trim()) {
    const command = status === 'inferred' ? asCommand(`ctxdoc confirm ${id}`, true) : reaffirmIt(id, true);
    throw new CommandError('the new text is the same as the text in the claim. Nothing was saved', [`To keep it: ${command}`]);
  }
  return trimmed;
}

async function codeToReaffirm(anchoring: Anchoring & CodeText, anchor: Anchor, before: TieBefore): Promise<CodeToReaffirm> {
  // All at once, so that the file is read once and the text is the one of that value.
  const [its, now, change] = await Promise.all([codeInQuestion(anchoring, anchor), resolveAnchor(anchoring, anchor.target, anchor.mode), changeSince(anchoring, before)]);
  if (!now.ok) throw new CommandError(`${anchor.target} cannot be shown: ${now.problem}. Nothing was saved`);
  return { ...its, fingerprint: now.fingerprint, change, before };
}

async function testToReaffirm(anchoring: Anchoring & CodeText, test: TestRef, before: TieBefore): Promise<TestToReaffirm> {
  const [path, title] = splitTarget(test.target);
  const newest = title === '' ? undefined : orCannotBeRead(anchoring.resolveTest({ path, title }));
  const [{ target, strength, fingerprint, passages, whyNotAccepted }, now, change] = await Promise.all([testInQuestion(anchoring, test), newest, changeSince(anchoring, before)]);
  return {
    ...{ target, ...(strength !== undefined && { strength }) },
    fingerprint: whyNotAccepted === undefined && now?.ok === true ? now.fingerprint : fingerprint,
    ...{ change, passages, before, ...(whyNotAccepted !== undefined && { whyNotAccepted }) },
  };
}

async function letGoSince(anchoring: Anchoring & CodeText, before: TieBefore): Promise<LetGoSince> {
  const [path, name] = splitTarget(before.target);
  const textNow = (): Promise<TextResolution> => {
    if (before.kind === 'code') return name === '' ? anchoring.textOf(path) : anchoring.textOf(path, name);
    return name === '' ? Promise.resolve({ ok: false, reason: 'cannot-be-read', problem: namesNoTest }) : anchoring.textOfTest(path, name);
  };
  const [change, now] = await Promise.all([changeSince(anchoring, before), orCannotBeRead(textNow())]);
  return { before, change, now };
}
