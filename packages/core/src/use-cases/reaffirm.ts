import { testStrengths, type Actor, type Anchor, type Capability, type Claim, type TestRef } from '../model/schemas.js';
import type { Anchoring, CodeText, TextResolution } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { encodeId } from '../ports/id-source.js';
import { everyAnswerBack, lastAnswersOf, lastByOrder, recordsByClaim, tiesNotKnown, whyNotTiedToAll, type ClaimRecords, type TieNotKnown } from './as-recorded.js';
import { changeSince, textBefore, tiesBefore, type ChangeSince, type TextBefore, type TieBefore } from './before.js';
import { CommandError } from './command-error.js';
import { codeInQuestion, testInQuestion, type CodeInQuestion, type ConfirmContext, type TestInQuestion } from './confirm.js';
import { assertClaimId, findClaim, resolveAnchor, splitTarget } from './link.js';
import { lostRecordsOf, readWithRecords, tiesNotThereOf, whatIsMissingOf, whyNotWhatIsRecorded, type LostRecord, type Recorded } from './lint.js';
import { storedAsLost } from './lost.js';
import { recordOfAnswer, saveAnswer, type AnswerGiven, type SavedAnswer } from './save-answer.js';
import { fileByFile, linesOfWhy, namesNoTest, orCannotBeRead, shownWithItsTies, type ShownClaim, type ShownStatus, type TieNow } from './shown.js';
import { questionOf, saveAsShown, whoCanAnswer } from './two-steps.js';
import { assertReason } from './unlink.js';

// Saying that a claim in doubt, or a confirmed one, is still true with the code of now, in the two steps of two-steps.ts
// (ADR-0025, "What an answer does"). It is the only answer that ends a doubt and leaves the text as it is.

export interface ReaffirmInput {
  claim: string;
  /** Why it is still true, as the person says it. */
  reason: string;
}

/**
 * All that a person has to see before answering, but for the code of before, which whoever shows it looks for with codeOfBefore:
 * its value is here, and the same value is the same code. Nothing in it is cut, and it can go through JSON.
 */
export interface ReaffirmQuestion {
  /** The id of its capability. */
  capability: string;
  /** As it is stored, with who wrote it. */
  claim: Claim;
  /** The one that is shown now, and not always the one that is stored. */
  status: ShownStatus;
  /** Each reason of that status, as show gives it. */
  why: readonly string[];
  /** What a yes leaves it tied to. */
  code: readonly CodeToReaffirm[];
  tests: readonly TestToReaffirm[];
  /** What was let go since the last answer that confirms, and is not tied now. */
  letGo: readonly LetGoSince[];
  /** Only when the text of before is another, or nobody knows which one it was. The one of the claim is what a yes takes. */
  text?: TextBefore;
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
}

export interface TestToReaffirm extends Omit<TestInQuestion, 'changed'> {
  change: ChangeSince;
  changedSinceTied?: true;
  before: TieBefore;
  /** Only of one that a yes does not accept, when check goes on naming it after the yes. */
  staysToReview?: true;
}

export interface LetGoSince {
  before: TieBefore;
  change: ChangeSince;
  /** What is there now with that name, or why it cannot be shown. */
  now: TextResolution;
}

/** A target that the claim has more than once, with its ties as they are stored. */
export interface TiedTwice {
  target: string;
  kind: 'code' | 'test';
  stays: Anchor | TestRef;
  goes: readonly (Anchor | TestRef)[];
}

/** Something that no answer changes and somebody changed by hand. No e-mail is ever in it. */
export type PutBack = { [F in keyof NeverChanged]: { field: F; now: NeverChanged[F]; before: NeverChanged[F]; file: string } }[keyof NeverChanged];

type NeverChanged = Pick<Claim, 'kind' | 'audience' | 'sources'> & Required<Pick<Claim, 'alternatives'>> & Pick<Claim['provenance'], 'recordedBy' | 'recordedAt' | 'changeId' | 'atCommit'>;

/** The first step: the question, or why nobody can answer it. */
export function askToReaffirm(context: ConfirmContext, input: ReaffirmInput): Promise<ReaffirmQuestion> {
  return questionOf(context.store, () => prepare(context, input));
}

/** The second step, for a yes: the claim is confirmed with the code of now only if everything is as it was shown. */
export function reaffirmClaim(context: ConfirmContext, shown: ReaffirmQuestion): Promise<SavedAnswer> {
  const input: ReaffirmInput = { claim: shown.claim.id, reason: shown.reason };
  return saveAsShown(context.store, shown, () => prepare(context, input), ({ capability, question }) =>
    saveAnswer(context.store, { capability, before: question.claim, ...asReaffirmed(question, context.ids.next('chg'), timestampOf(context.clock)) }),
  );
}

/** Everything that a question has, or why nobody can answer it. Whoever cannot answer is told only that. */
async function prepare(context: ConfirmContext, { claim: id, reason }: ReaffirmInput): Promise<{ capability: Capability; question: ReaffirmQuestion }> {
  const { store, anchoring } = context;
  assertClaimId(id);
  const inGit = await context.nameInGit();
  const { found: { capability, claim }, recorded } = await readWithRecords(store, () => findClaim(context, id), (found) => [{ claims: [found.claim] }]);
  const name = whoCanAnswer(inGit, recorded);
  assertReason(reason);
  const { shown, nowOf } = await shownWithItsTies(claim, { anchors: [] }, recorded, anchoring);
  assertCanBeReaffirmed(claim, shown);
  assertAllItsCode(claim, shown, nowOf);
  assertEveryTie(claim, recorded);
  const lost = lostRecordsOf(claim, recorded);
  if (shown.status === 'in-doubt' && claim.anchors.length === 0) assertWasGoodWithNoCode(claim, recorded.byClaim.get(id), lost);

  const before = tiesBefore(claim, recorded);
  const beforeOf = (tie: Anchor | TestRef): TieBefore => {
    const its = before.find(({ target, kind, isTied }) => isTied && target === tie.target && kind === ('mode' in tie ? 'code' : 'test'));
    if (its === undefined) throw new Error('a tie has nothing of before');
    return its;
  };
  /** Of a target that is tied more than once, any of its ties. */
  const otherThanTied = (its: { target: string; change: ChangeSince }, ties: readonly (Anchor | TestRef)[]): { changedSinceTied?: true } =>
    its.change === 'same' && ties.some((tie) => tie.target === its.target && nowOf(tie).is === 'changed') ? { changedSinceTied: true } : {};
  const anchors = leftOnce(claim.anchors, 'code', ({ mode }) => (mode === 'signature' ? 0 : 1));
  const tests = testsOnce(claim);
  const text = textBefore(claim, recorded);
  const [codeNow, testsNow] = [
    await fileByFile(anchors.stay.map((anchor) => ({ target: anchor.target, ask: () => codeToReaffirm(anchoring, anchor, beforeOf(anchor)) }))),
    await fileByFile(tests.stay.map((test) => ({ target: test.target, ask: async () => ({ test, its: await testToReaffirm(anchoring, test, beforeOf(test)) }) }))),
  ];
  const question: ReaffirmQuestion = {
    ...{ capability: capability.id, claim, status: shown.status, why: linesOfWhy(shown) },
    code: codeNow.map((its) => ({ ...its, ...otherThanTied(its, claim.anchors) })),
    tests: testsNow.map(({ test, its }) => ({
      ...{ ...its, ...otherThanTied(its, claim.tests ?? []) },
      // It keeps the value that it had, so what is wrong with it now still is after a yes.
      ...(its.whyNotAccepted !== undefined && nowOf(test).is !== 'same' && { staysToReview: true as const }),
    })),
    letGo: await fileByFile(before.filter(({ isTied }) => !isTied).map((one) => ({ target: one.target, ask: () => letGoSince(anchoring, one) }))),
    ...(('because' in text || text.text !== claim.text) && { text }),
    twice: [...anchors.twice, ...tests.twice],
    putBack: whatGoesBack(claim, recorded.byClaim.get(id)),
    ...{ lost, reason, name, list: recorded.people.list },
  };
  assertEndsWell(question, recorded, timestampOf(context.clock));
  return { capability, question };
}

function assertCanBeReaffirmed({ status: stored }: Claim, shown: ShownClaim): void {
  const { id, status } = shown;
  if (stored === 'retired') throw new CommandError(`${id} is retired, so nobody has to say that it is still true. Nothing was saved`);
  if (stored === 'proposed') throw new CommandError(`${id} is proposed, and only a claim that is confirmed or in doubt can be reaffirmed. Nothing was saved`, linesOfWhy(shown));
  if (status === 'inferred') throw new CommandError(`${id} is inferred, and nobody has confirmed it yet: ctxdoc confirm ${id}. Nothing was saved`);
}

/** Whatever its status is: one that is in doubt for some of its code can have other code that is not there. */
function assertAllItsCode({ id, anchors }: Claim, { why }: ShownClaim, nowOf: (tie: Anchor) => TieNow): void {
  const those = (is: TieNow['is']): string[] => {
    const targets = new Set(anchors.filter((anchor) => nowOf(anchor).is === is).map(({ target }) => target));
    return [...new Set((why?.code ?? []).filter(({ target }) => targets.has(target)).map(({ target, problem }) => `${target}: ${problem}`))];
  };
  const [notRead, notThere] = [those('cannot-be-read'), those('not-there')];
  if (notRead.length + notThere.length === 0) return;
  throw new CommandError(`${id} cannot be reaffirmed, because some of its code is not there, or cannot be read or compared. Nothing was saved`, [
    // Until that is mended, unlink lets go of nothing else.
    ...(notRead.length === 0 ? [] : [...notRead, 'mend that first or, if the claim is not about that code, let go of it with ctxdoc unlink']),
    ...(notThere.length === 0 ? [] : [...notThere, 'tie the claim to where that code is now with ctxdoc link, and then let go of where it was with ctxdoc unlink']),
  ]);
}

/** A yes would leave the claim without a tie that it has to have, or that nobody knows whether it has to. */
function assertEveryTie(claim: Claim, recorded: Recorded): void {
  const its = recorded.byClaim.get(claim.id);
  const lines = [...whyNotTiedToAll(claim, its, tiesNotThereOf(claim, recorded)).map((why) => `it ${why}`), ...tiesNotKnown(claim, its).map(whyNotKnown)];
  if (lines.length > 0) throw new CommandError(`${claim.id} cannot be reaffirmed while it lacks something that it was tied to. Nothing was saved`, lines);
}

function whyNotKnown({ target, file, letGoIn, stops }: TieNotKnown): string {
  const isMissing =
    stops === undefined
      ? []
      : [
          stops.inRing
            ? 'Its answers come one after another in a ring, so nobody knows if one let go of it: put their records back from git as they were'
            : `Whoever answered in ${stops.change} may have let go of it, and the claim has no such answer among its records: put that record back, for example from git`,
        ];
  return [
    `it is not tied to ${target}, and ${file} has that tie`,
    ...(letGoIn === undefined ? [] : [`${letGoIn} let go of it, but the claim as it is does not come from that answer`]),
    ...isMissing,
    // While any answer on the way back is not there, also one behind the one that confirmed it, link takes only a value that a record has.
    `${isMissing.length > 0 ? 'If that cannot be done, tie' : 'Tie'} the claim to it again with ctxdoc link or, when link refuses it, put that tie back in the claim as it is there. If it has to go, let go of it then with ctxdoc unlink`,
  ].join('. ');
}

/** A claim that nobody can compare with any code is good only if it was so when it was last answered (ADR-0025). */
function assertWasGoodWithNoCode(claim: Claim, its: ClaimRecords | undefined, lost: readonly LostRecord[]): void {
  const { id, answeredIn, status } = claim;
  const notKnown = lost.find(({ change }) => change === answeredIn);
  // While any answer on the way back is not there, link takes only a value that a record has.
  const withLink = `with ctxdoc link${everyAnswerBack(claim, its).isWhole ? '' : ' or, when link refuses it and names the record that has that tie, put it back in the claim as it is there'}`;
  if (answeredIn !== undefined && lastAnswersOf(claim, its).length === 0) {
    throw new CommandError(`${id} is in doubt and is tied to no code, and its last answer, in ${answeredIn}, is not there: nobody knows what it left. Nothing was saved`, [
      `${notKnown?.putBack ?? 'put the claim back from git as it was'}, or tie the claim to its code ${withLink}`,
    ]);
  }
  // Only an answer leaves a claim in doubt, so somebody gave one, also when the claim does not name it.
  const last = answeredIn === undefined && status === 'in-doubt' ? lastByOrder(its?.answers ?? []) : undefined;
  const left = answeredIn !== undefined ? lastAnswersOf(claim, its).map(({ answer }) => answer) : last !== undefined ? [last.answer] : (its?.added ?? []).map((one) => one.claim);
  const wasGood = left.length === 0 ? status !== 'in-doubt' : left.every((one) => one.anchors.length === 0 && (one.status === 'inferred' || one.status === 'confirmed'));
  if (!wasGood) throw new CommandError(`${id} is in doubt and is tied to no code, so there is nothing to compare it with: tie it first to its code, ${withLink}. Nothing was saved`);
}

/** One tie to each target: the one that `worth` says is worth most and, of several, the first. */
function leftOnce<T extends Anchor | TestRef>(ties: readonly T[], kind: TiedTwice['kind'], worth: (tie: T) => number): { stay: T[]; twice: TiedTwice[] } {
  const those = [...new Set(ties.map(({ target }) => target))].map((target) => {
    const its = ties.filter((tie) => tie.target === target);
    const stays = its.reduce((best, tie) => (worth(tie) > worth(best) ? tie : best));
    return { target, kind, stays, goes: its.filter((tie) => tie !== stays) };
  });
  return { stay: those.map(({ stays }) => stays), twice: those.filter(({ goes }) => goes.length > 0) };
}

/** Of a test, the one that proves least. One that says nothing of it counts as that one. */
function testsOnce({ tests = [] }: Claim): ReturnType<typeof leftOnce<TestRef>> {
  return leftOnce(tests, 'test', ({ strength }) => (strength === undefined ? 1 : -testStrengths.indexOf(strength)));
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

/** What no answer changes, as the record that brought the claim has it. That one is found by the claim: the change that it names can be changed by hand. */
function whatGoesBack(claim: Claim, its: ClaimRecords | undefined): PutBack[] {
  const now = neverChanged(claim);
  const each = (its?.added ?? []).map(({ file, claim: brought }) => {
    const before = neverChanged(brought);
    const other = <F extends keyof NeverChanged>(field: F): { field: F; now: NeverChanged[F]; before: NeverChanged[F]; file: string }[] =>
      JSON.stringify(now[field]) === JSON.stringify(before[field]) ? [] : [{ field, now: now[field], before: before[field], file }];
    return [...other('kind'), ...other('audience'), ...other('alternatives'), ...other('sources'), ...other('recordedBy'), ...other('recordedAt'), ...other('changeId'), ...other('atCommit')];
  });
  // When that record is there several times, a claim that is what one of them says is good.
  return each.length === 0 ? [] : each.reduce((least, one) => (one.length < least.length ? one : least));
}

function neverChanged({ kind, audience, alternatives = [], sources, provenance: { recordedBy, recordedAt, changeId, atCommit } }: Claim): NeverChanged {
  const { type, name, model } = recordedBy;
  const withoutEmail: Actor = { type, name, ...(model !== undefined && { model }) };
  return { kind, audience, alternatives, sources, recordedBy: withoutEmail, recordedAt, changeId, atCommit };
}

/** The claim as a yes to that question leaves it, and what its record says. */
function asReaffirmed(question: ReaffirmQuestion, change: string, recordedAt: string): AnswerGiven & { claim: Claim } {
  const { capability, claim: before, code, tests: asked, putBack, lost, reason, name } = question;
  const { id, answeredIn, text } = before;
  const back = Object.fromEntries(putBack.map((one) => [one.field, one.before])) as Partial<NeverChanged>;
  const { kind = before.kind, audience = before.audience, alternatives = before.alternatives ?? [], sources = before.sources, ...provenance } = back;
  const anchors = code.map(({ target, mode, fingerprint }): Anchor => ({ target, mode, fingerprint }));
  const stored = testsOnce(before).stay;
  const tests = asked.map(({ target, fingerprint, whyNotAccepted }): TestRef => {
    const its = { ...stored.find((test) => test.target === target), target, fingerprint };
    delete its.acceptedIn;
    return whyNotAccepted === undefined ? { ...its, acceptedIn: change } : its;
  });
  const rest = { ...before };
  delete rest.alternatives;
  delete rest.tests;
  const claim: Claim = {
    ...{ ...rest, kind, audience, ...(alternatives.length > 0 && { alternatives }), status: 'confirmed', answeredIn: change, anchors, ...(tests.length > 0 && { tests }), sources },
    provenance: { ...before.provenance, ...provenance, confirmedBy: { type: 'human', name }, confirmedAt: recordedAt },
  };
  return {
    ...{ claim, change, name, intent: `Reaffirm ${id} of ${capability}.` },
    operation: {
      ...{ op: 'reaffirm', claim: id, recordedAt, ...(answeredIn !== undefined && { after: answeredIn }), status: 'confirmed', text, anchors, ...(tests.length > 0 && { tests }) },
      ...{ why: reason, ...storedAsLost(lost) },
    },
  };
}

/** Whether a yes would leave the claim as its records say, with its own among them. If not, it would be in doubt again, or check would still name it. */
function assertEndsWell(question: ReaffirmQuestion, recorded: Recorded, recordedAt: string): void {
  const { claim: before, putBack, tests } = question;
  const { id } = before;
  const kind = putBack.flatMap((one) => (one.field === 'kind' ? [one.before] : []))[0] ?? before.kind;
  if (tests.length > 0 && kind !== 'rule' && kind !== 'edge-case') {
    throw new CommandError(
      `${id} cannot be reaffirmed: its kind goes back to ${kind}, and only a rule or an edge case has tests. Nothing was saved`,
      tests.map(({ target }) => `${target}: let go of it first, with ctxdoc unlink ${id} --test`),
    );
  }
  // An id that no record has. The one of the answer is taken only when it is saved.
  const after = asReaffirmed(question, encodeId('chg', [0, 0, 0, 0, 0]), recordedAt);
  const record = { file: '', record: recordOfAnswer(after) };
  const records = [...recorded.records, record];
  const then: Recorded = { ...recorded, records, byClaim: recordsByClaim(records), changeFiles: new Map([...recorded.changeFiles, [after.change, record.file]]) };
  const left = [...whyNotWhatIsRecorded(after.claim, then), ...whatIsMissingOf(after.claim, then)];
  if (left.length === 0) return;
  // What to do is said of the claim as it is: of one that is confirmed again it could lead out of its doubt.
  const what = (reason: string): string => reason.split(': ', 1).join();
  const now = [...whyNotWhatIsRecorded(before, recorded), ...whatIsMissingOf(before, recorded)];
  throw new CommandError(`${id} cannot be reaffirmed until this is mended. Nothing was saved`, left.map((reason) => `it ${now.find((one) => what(one) === what(reason)) ?? reason}`));
}
