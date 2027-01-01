import { testStrengths, type Actor, type Anchor, type Claim, type TestRef } from '../model/schemas.js';
import { inlineCommand, asCommand } from '../model/texts.js';
import { encodeId } from '../ports/id-source.js';
import { correctIt, reaffirmIt, retireIt, unlinkIt, why } from './answer-commands.js';
import { answersBack, correctionsLeftBehind, doubtsLeftOut, everyAnswerBack, lastAnswersOf, lastByOrder, recordsByClaim, saidToBeLost, tiesNotKnown, type ClaimRecords, type LetGoNow, type TieNotThere, type WayBack } from './as-recorded.js';
import { lostRecordsOf, tiesNotThereOf, toMendFirst, whatIsMissingOf, whyNotWhatIsRecorded, type LostRecord, type Recorded } from './lint.js';
import { storedAsLost } from './lost.js';
import { whereToSeeWhoAnswers } from './people.js';
import { recordOfAnswer, type AnswerGiven } from './save-answer.js';

// Whether a claim can be reaffirmed as it is now and, when it cannot, what comes first (ADR-0025, "What an answer does"). Reaffirm refuses what
// is said here. Nothing is read here: it is known with the claim, its records, and what whoever asks has already seen of its code.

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

/** Code that a claim is tied to, and that a yes cannot take. */
export interface CodeToMend {
  target: string;
  problem: string;
  is: 'not-there' | 'cannot-be-read';
}

/** Why a claim cannot be reaffirmed yet, as the refusal says it, and what to do in one line, unless the reasons of its doubt already say it. */
export interface ComesFirst {
  message: string;
  lines: string[];
  whatToDo?: string;
}

/**
 * What to do about a claim that is shown in doubt, in one line. None when each reason of its doubt says it. With no `toMend`, nobody
 * has looked at its code.
 */
export function whatToDoAbout(claim: Claim, recorded: Recorded, toMend: readonly CodeToMend[] | undefined): string | undefined {
  // Only its reasons say how to end it: no answer takes one.
  if (claim.status === 'proposed' || claim.status === 'retired') return undefined;
  const files = [...new Set(toMendFirst(recorded).map(({ file }) => file))];
  if (files.length > 0) return `mend first ${files.join(' and ')}: until then nobody can answer`;
  if (recorded.people.list.length === 0) return `somebody has to be able to answer first. ${whereToSeeWhoAnswers(recorded.people)}`;
  const first = whatComesFirst(claim, recorded, toMend ?? []);
  if (first !== undefined) return first.whatToDo;
  if (toMend === undefined && withItsTies(claim, recorded).anchors.length > 0) return `its code was not looked at. In the git repository of that code, ${inlineCommand('ctxdoc check')} says what to do`;
  // One that an answer already said is lost is not named as missing any more.
  const stored = saidToBeLost(claim, recorded.byClaim.get(claim.id));
  const missing = lostRecordsOf(claim, recorded).filter(({ change }) => !stored.has(change));
  const isLost = missing.length > 0 ? 'what is missing cannot be put back and ' : '';
  const addIsLost = missing.some(({ is }) => is === 'add');
  const reaffirm = `if ${isLost}it is still true, a person on the list of who can answer can say so: ${reaffirmIt(claim.id, !addIsLost || inReview(claim, recorded))}`;
  // The missing claim-add record has its own instructions, which name only confirm or reaffirm.
  return addIsLost ? reaffirm : `${reaffirm}. If the text needs to change: ${correctIt(claim.id, true)}`;
}

/** Retirement is the last option, not a way to hide a record problem. */
export function withRetirementAdvice(next: string | undefined, claim: Claim, recorded: Recorded, codeChangedOrGone: boolean): string | undefined {
  if (next === undefined || !codeChangedOrGone || recorded.people.list.length === 0 || toMendFirst(recorded).length > 0) return next;
  if (whyNotWhatIsRecorded(claim, recorded).length > 0 || whatIsMissingOf(claim, recorded).length > 0) return next;
  return `${next}. Only if the application no longer does this, a person on the list can retire it. Retiring cannot be undone: ${retireIt(claim.id, true)}`;
}

/** Whether the claim is still being reviewed for an answer left out, even after letting a tie go. */
function inReview(claim: Claim, recorded: Recorded): boolean {
  const its = recorded.byClaim.get(claim.id);
  if (doubtsLeftOut(claim, its).length > 0 || correctionsLeftBehind(claim, its).length > 0) return true;
  if (claim.status !== 'in-doubt' || its === undefined) return false;
  const { answers } = answersBack(claim, its);
  const later = new Set<string>();
  for (const group of answers) {
    group.forEach(({ change }) => { later.add(change); });
    for (const { answer } of group) {
      if (answer.op !== 'unlink' || answer.status !== 'in-doubt') continue;
      const before = { ...claim, anchors: [...answer.anchors, ...(answer.from.anchors ?? [])], tests: [...(answer.tests ?? []), ...(answer.from.tests ?? [])] };
      if (answer.after === undefined) delete before.answeredIn;
      else before.answeredIn = answer.after;
      if (doubtsLeftOut(before, { ...its, answers: its.answers.filter(({ change }) => !later.has(change)) }).length > 0) return true;
    }
  }
  return false;
}

/**
 * What to do when nobody has the record that brought a claim: a yes to confirm or to reaffirm stores that it is lost (ADR-0024).
 * Undefined when neither ever can, so that only adding the claim again is left. With no `toMend`, nobody has looked at its code.
 */
export function ifNobodyHasTheRecord(claim: Claim, recorded: Recorded, toMend: readonly CodeToMend[] | undefined, isInDoubt: boolean): string | undefined {
  // No answer takes one of these.
  if (claim.status === 'proposed' || claim.status === 'retired') return undefined;
  if (toMend === undefined) return `${inlineCommand('ctxdoc check')} says what to do`;
  // Until those are mended, nobody knows which command takes the claim.
  const files = [...new Set(toMendFirst(recorded).map(({ file }) => file))];
  if (files.length > 0) return `once ${files.join(' and ')} ${files.length === 1 ? 'is' : 'are'} mended, ${inlineCommand('ctxdoc check')} says what to do`;
  if (recorded.people.list.length === 0) return `once somebody can answer, ${inlineCommand('ctxdoc check')} says what to do`;
  const isForConfirm = claim.status === 'inferred' && !isInDoubt;
  // The command goes last: in a terminal it has a line of its own.
  const yes = `a yes stores that it is lost: ${isForConfirm ? asCommand(`ctxdoc confirm ${claim.id}`) : reaffirmIt(claim.id)}`;
  if (toMend.length > 0) {
    // With nothing else in doubt, how the code comes back says which of the two takes the claim.
    const isForEither = claim.status === 'inferred' && whyNotWhatIsRecorded(claim, recorded).length === 0;
    return `once all of its code is there and can be read, ${isForEither ? `${inlineCommand('ctxdoc check')} says what to do` : yes}`;
  }
  if (isForConfirm) return yes;
  const first = whatComesFirst(claim, recorded, []);
  if (first === undefined) return yes;
  // With nothing to do about it, something else is wrong that no answer changes.
  return first.whatToDo === undefined ? undefined : `once it is tied to its code, ${yes}`;
}

/** Whether unlink can let go of a tie that no record has: with code that cannot be read, it lets go only of that code. */
export function letGoNow(toMend: readonly CodeToMend[] | undefined): LetGoNow {
  // What a claim is tied to is only told apart from its records when it is looked at.
  if (toMend === undefined) return 'check-says';
  return toMend.some(({ is }) => is === 'cannot-be-read') ? 'once-code-is-read' : 'can';
}

/** How a tie that a claim lacks comes back. With no `toMend`, nobody has looked at its code. */
export function wayBackOfATie(claim: Claim, recorded: Recorded, toMend: readonly CodeToMend[] | undefined): WayBack {
  // When there is nothing to say of what to do, no answer can be counted on.
  if (whatToDoAbout(claim, recorded, toMend) === undefined) return 'by-hand';
  if (toMend === undefined) return 'check-says';
  const canAnswer = toMendFirst(recorded).length === 0 && recorded.people.list.length > 0;
  return canAnswer && whatComesFirst(claim, recorded, toMend) === undefined ? 'a-yes' : 'what-to-do';
}

/** What comes before a reaffirm of a claim that is confirmed or in doubt, or undefined when it can be done. Who asks is not looked at. */
export function whatComesFirst(claim: Claim, recorded: Recorded, toMend: readonly CodeToMend[], correcting = false): ComesFirst | undefined {
  const whole = withItsTies(claim, recorded);
  const action = correcting ? 'corrected' : 'reaffirmed';
  return codeFirst(claim, toMend, correcting || (toMend.length > 0 && inReview(claim, recorded)), correcting) ?? codeOfNoneFirst(claim, whole, recorded, correcting) ?? recordsFirst(claim, whole, recorded, action);
}

/**
 * The ties that the records of a claim have and it does not, which a yes to reaffirm puts back and unlink lets go of: those that
 * check names, and those that nobody can tell whether somebody let go of.
 */
export function tiesLacking(claim: Claim, recorded: Recorded): TieNotThere[] {
  return joined(tiesNotThereOf(claim, recorded), tiesNotKnown(claim, recorded.byClaim.get(claim.id)));
}

/** Those, and of the others the ones that are not among them. */
export function joined(those: readonly TieNotThere[], others: readonly TieNotThere[]): TieNotThere[] {
  return [...those, ...others.filter((one) => !those.some(({ target, kind }) => target === one.target && kind === one.kind))];
}

/** Of each of those, the tie that goes back: of several ways in which the records have it, as of a tie that is there twice. */
export function tiesPutBack(claim: Claim, recorded: Recorded): { anchors: Anchor[]; tests: TestRef[] } {
  const lacking = tiesLacking(claim, recorded);
  const each = <T extends Anchor | TestRef>(kind: TieNotThere['kind'], once: (ties: T[]) => readonly T[]): T[] =>
    lacking.flatMap((one) => (one.kind === kind ? once(one.ties.map(({ tie }) => tie as T)) : []));
  return {
    anchors: each<Anchor>('anchors', (ties) => leftOnce(ties, 'code', worthOfCode).stay),
    tests: each<TestRef>('tests', (tests) => testsOnce({ tests }).stay),
  };
}

/** The claim with those ties, after its own: what it is tied to once they are put back. */
export function withItsTies(claim: Claim, recorded: Recorded): Claim {
  const { anchors, tests } = tiesPutBack(claim, recorded);
  return { ...claim, anchors: [...claim.anchors, ...anchors], ...(tests.length > 0 && { tests: [...(claim.tests ?? []), ...tests] }) };
}

/** Whatever its status is: one that is in doubt for some of its code can have other code that is not there. */
function codeFirst({ id, status }: Claim, toMend: readonly CodeToMend[], inStore: boolean, correcting: boolean): ComesFirst | undefined {
  if (toMend.length === 0) return undefined;
  const those = (which: CodeToMend['is']): CodeToMend[] => toMend.filter(({ is, target }, index) => is === which && toMend.findIndex((one) => one.target === target) === index);
  const said = (its: readonly CodeToMend[]): string[] => its.map(({ target, problem }) => `${target}: ${problem}`);
  const [notRead, notThere] = [those('cannot-be-read'), those('not-there')];
  const letGo = (its: readonly CodeToMend[]): string => unlinkIt(id, { code: its.map(({ target }) => target) }, inStore);
  const link = linkForReview(id, correcting, inStore);
  const steps = [
    // Until that is mended, unlink lets go of nothing else.
    ...(notRead.length === 0 ? [] : [{ its: notRead, step: correcting ? 'mend what cannot be read and use a version of ContextDoc that can compare the code' : `mend first what cannot be read or compared or, if the claim is not about that code, let go of it: ${letGo(notRead)}` }]),
    ...(notThere.length === 0 ? [] : [{ its: notThere, step: `${correcting ? 'restore the missing code or ' : ''}tie the claim to where the code that is not there is now, with ${link}${correcting ? '. Then let go' : ', and then let go'} of where it was: ${letGo(notThere)}` }]),
  ];
  const after = !correcting && status === 'inferred' && notRead.length > 0
    ? [
      `After that, see what check says about ${id}: ${asCommand('ctxdoc check', true)}`,
      'If it says that the claim is in doubt, do what it says there.',
      `If it does not, and the claim is true, confirm it: ${asCommand(`ctxdoc confirm ${id}`, true)}`,
    ]
    : [`After that, ${reviewNext(id, correcting, inStore)}`];
  return {
    message: `${id} cannot be ${correcting ? 'corrected' : 'reaffirmed'}, because some of its code is not there, or cannot be read or compared. Nothing was saved`,
    lines: [...steps.flatMap(({ its, step }, index) => [...said(its), `${index === 0 ? 'What to do:' : 'Then'} ${step}`]), ...after],
    whatToDo: steps.map(({ step }) => step).join('. Then '),
  };
}

/** A claim that nobody can compare with any code is good only if it was so when it was last answered (ADR-0025). */
function codeOfNoneFirst(claim: Claim, { anchors }: Claim, recorded: Recorded, correcting: boolean): ComesFirst | undefined {
  const { id, answeredIn, status } = claim;
  const its = recorded.byClaim.get(id);
  const isInDoubt = status === 'in-doubt' || whyNotWhatIsRecorded(claim, recorded).length > 0;
  if (anchors.length > 0 || !isInDoubt) return undefined;
  const correctionLost = correctionsLeftBehind(claim, its).length > 0;
  // While any answer on the way back is not there, link takes only a value that a record has.
  const withLink = `with ${linkForReview(id, correcting || correctionLost)}${everyAnswerBack(claim, its).isWhole ? '' : ' or, when link refuses it and names the record that has that tie, put it back in the claim as it is there'}`;
  // A claim that is about no code has to have some to be compared with, until somebody has answered.
  const unlink = correcting || correctionLost ? asCommand(`ctxdoc unlink ${id} '<that code>' ${why}`, true) : `${inlineCommand(`ctxdoc unlink ${id}`)}, that code and ${why}`;
  const andThen = `Then, ${reviewNext(id, correcting, correctionLost)}. If the claim is about no code, let go of that code after that, with ${unlink}`;
  if (answeredIn !== undefined && lastAnswersOf(claim, its).length === 0) {
    const notKnown = lostRecordsOf(claim, recorded).find(({ change }) => change === answeredIn);
    const putBack = notKnown?.putBack ?? 'put the claim back from git as it was';
    const step = correcting
      ? `${putBack}. If that does not make the correction possible, tie the claim to its code ${withLink}. ${andThen}`
      : `${putBack}, or tie the claim to its code ${withLink}. ${andThen}`;
    return { message: `${id} is in doubt and is tied to no code, and its last answer, in ${answeredIn}, is not there: nobody knows what it left. Nothing was saved`, lines: [step], whatToDo: step };
  }
  // Only an answer leaves a claim in doubt, so somebody gave one, also when the claim does not name it.
  const last = answeredIn === undefined && status === 'in-doubt' ? lastByOrder(its?.answers ?? []) : undefined;
  const left = answeredIn !== undefined ? lastAnswersOf(claim, its).map(({ answer }) => answer) : last !== undefined ? [last.answer] : (its?.added ?? []).map((one) => one.claim);
  const wasGood = left.length === 0 ? status !== 'in-doubt' : left.every((one) => one.anchors.length === 0 && (one.status === 'inferred' || one.status === 'confirmed'));
  if (wasGood) return undefined;
  const step = `tie it first to its code, ${withLink}`;
  return { message: `${id} is in doubt and is tied to no code, so there is nothing to compare it with: ${step}. Nothing was saved`, lines: [andThen], whatToDo: `${step}. ${andThen}` };
}

function reviewNext(id: string, correcting: boolean, inStore = false): string {
  return correcting ? `correct the claim: ${correctIt(id, true)}` : `if it is still true: ${reaffirmIt(id, inStore)}`;
}

function linkForReview(id: string, correcting: boolean, inStore = false): string {
  if (correcting) return asCommand(`ctxdoc link ${id} '<that code>'`, true);
  const link = inStore ? asCommand(`ctxdoc link ${id}`, true) : inlineCommand(`ctxdoc link ${id}`);
  return `${link} and that code`;
}

/** Whether a yes would leave the claim as its records say, with its own among them. If not, it would be in doubt again, or check would still name it. */
function recordsFirst(claim: Claim, whole: Claim, recorded: Recorded, action: string): ComesFirst | undefined {
  const { id, provenance: { recordedAt } } = claim;
  const { tests = [] } = whole;
  const putBack = whatGoesBack(claim, recorded.byClaim.get(id));
  const kind = putBack.flatMap((one) => (one.field === 'kind' ? [one.before] : []))[0] ?? claim.kind;
  if (tests.length > 0 && kind !== 'rule' && kind !== 'edge-case') {
    const its = [...new Set(tests.map(({ target }) => target))];
    const step = `let go first of ${its.length === 1 ? 'its test' : 'its tests'}: ${unlinkIt(id, { tests: its })}`;
    return { message: `${id} cannot be ${action}: its kind goes back to ${kind}, and only a rule or an edge case has tests. Nothing was saved`, lines: [...its, step], whatToDo: step };
  }
  // The values of now do not count here: the claim and its record would have the same ones.
  const code = leftOnce(whole.anchors, 'code', worthOfCode).stay;
  const [name = ''] = recorded.people.list;
  const kept = testsOnce(whole).stay;
  const after = asReviewed({ capability: '', claim, code, tests: kept, putBack, lost: lostRecordsOf(claim, recorded), reason: '', name }, kept, idOfNone, recordedAt);
  const then = recordedWith(recorded, after);
  const left = [...whyNotWhatIsRecorded(after.claim, then), ...whatIsMissingOf(after.claim, then)];
  if (left.length === 0) return undefined;
  // What to do is said of the claim as it is: of one that is confirmed again it could lead out of its doubt.
  const what = (reason: string): string => reason.split(': ', 1).join();
  const now = [...whyNotWhatIsRecorded(claim, recorded), ...whatIsMissingOf(claim, recorded)];
  return { message: `${id} cannot be ${action} until this is mended. Nothing was saved`, lines: left.map((reason) => `it ${now.find((one) => what(one) === what(reason)) ?? reason}`) };
}

/** An id that no record has, for an answer that is not saved: its own is taken only when it is. */
export const idOfNone = encodeId('chg', [0, 0, 0, 0, 0]);
/** Another one, for an answer that comes before that one when neither is saved: with the same id they would make a ring. */
export const idOfNoneBefore = encodeId('chg', [255, 255, 255, 255, 255]);

/** What the records of that claim would say with one more answer about it, which is not saved. Only for that claim. */
export function recordedWith(recorded: Recorded, answer: AnswerGiven): Recorded {
  const one = { file: '', record: recordOfAnswer(answer) };
  const { claim } = answer.operation;
  const { added = [], linked = [], answers = [] } = recorded.byClaim.get(claim) ?? {};
  const its: ClaimRecords = { added, linked, answers: [...answers, ...(recordsByClaim([one]).get(claim)?.answers ?? [])] };
  return { ...recorded, records: [...recorded.records, one], byClaim: new Map([[claim, its]]), changeFiles: new Map([...recorded.changeFiles, [answer.change, one.file]]) };
}

/** Of code, the tie that covers more. */
export const worthOfCode = ({ mode }: Anchor): number => (mode === 'signature' ? 0 : 1);

/** One tie to each target: the one that `worth` says is worth most and, of several, the first. */
export function leftOnce<T extends Anchor | TestRef>(ties: readonly T[], kind: TiedTwice['kind'], worth: (tie: T) => number): { stay: T[]; twice: TiedTwice[] } {
  const those = [...new Set(ties.map(({ target }) => target))].map((target) => {
    const its = ties.filter((tie) => tie.target === target);
    const stays = its.reduce((best, tie) => (worth(tie) > worth(best) ? tie : best));
    return { target, kind, stays, goes: its.filter((tie) => tie !== stays) };
  });
  return { stay: those.map(({ stays }) => stays), twice: those.filter(({ goes }) => goes.length > 0) };
}

/** Of a test, the one that proves least. One that says nothing of it counts as that one. */
export function testsOnce({ tests = [] }: Pick<Claim, 'tests'>): ReturnType<typeof leftOnce<TestRef>> {
  return leftOnce(tests, 'test', ({ strength }) => (strength === undefined ? 1 : -testStrengths.indexOf(strength)));
}

/** What no answer changes, as the record that brought the claim has it. That one is found by the claim: the change that it names can be changed by hand. */
export function whatGoesBack(claim: Claim, its: ClaimRecords | undefined): PutBack[] {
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

/** What a yes takes: the values are the ones that it stores. */
export interface TakenByAYes {
  capability: string;
  claim: Claim;
  newText?: string;
  code: readonly Anchor[];
  tests: readonly { target: string; fingerprint: string; whyNotAccepted?: string }[];
  putBack: readonly PutBack[];
  lost: readonly LostRecord[];
  reason: string;
  name: string;
}

/** The claim as a yes to that question leaves it, and what its record says. `ties`: the tests as the claim and, of those that are put back, its records have them. */
export function asReviewed(question: TakenByAYes, ties: readonly TestRef[], change: string, recordedAt: string): AnswerGiven & { claim: Claim } {
  const { capability, claim: before, newText, code, tests: asked, putBack, lost, reason, name } = question;
  const { id, answeredIn } = before;
  const text = newText ?? before.text;
  const back = Object.fromEntries(putBack.map((one) => [one.field, one.before])) as Partial<NeverChanged>;
  const { kind = before.kind, audience = before.audience, alternatives = before.alternatives ?? [], sources = before.sources, ...provenance } = back;
  const anchors = code.map(({ target, mode, fingerprint }): Anchor => ({ target, mode, fingerprint }));
  const tests = asked.map(({ target, fingerprint, whyNotAccepted }): TestRef => {
    const its = { ...ties.find((test) => test.target === target), target, fingerprint };
    delete its.acceptedIn;
    return whyNotAccepted === undefined ? { ...its, acceptedIn: change } : its;
  });
  const rest = { ...before };
  delete rest.alternatives;
  delete rest.tests;
  const claim: Claim = {
    ...{ ...rest, text, kind, audience, ...(alternatives.length > 0 && { alternatives }), status: 'confirmed', answeredIn: change, anchors, ...(tests.length > 0 && { tests }), sources },
    provenance: { ...before.provenance, ...provenance, confirmedBy: { type: 'human', name }, confirmedAt: recordedAt },
  };
  return {
    ...{ claim, change, name, intent: `${newText === undefined ? 'Reaffirm' : 'Correct'} ${id} of ${capability}.` },
    operation: {
      ...{ claim: id, recordedAt, ...(answeredIn !== undefined && { after: answeredIn }), status: 'confirmed', text, anchors, ...(tests.length > 0 && { tests }) },
      ...(newText === undefined ? { op: 'reaffirm' } as const : { op: 'correct', from: before.text } as const),
      ...{ why: reason, ...storedAsLost(lost) },
    },
  };
}
