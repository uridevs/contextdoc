import { testStrengths, type Actor, type Anchor, type Claim, type TestRef } from '../model/schemas.js';
import { asCommand, visible } from '../model/texts.js';
import { encodeId } from '../ports/id-source.js';
import { everyAnswerBack, lastAnswersOf, lastByOrder, recordsByClaim, tiesNotKnown, whyNotTiedToAll, type ClaimRecords, type TieNotKnown } from './as-recorded.js';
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
  if (toMend === undefined && claim.anchors.length > 0) return 'its code was not looked at. In the git repository of that code, ctxdoc check says what to do';
  const isLost = lostRecordsOf(claim, recorded).length > 0 ? 'what is missing cannot be put back and ' : '';
  return `if ${isLost}it is still true, a person on the list of who can answer can say so: ${reaffirmIt(claim.id)}`;
}

/** What comes before a reaffirm of a claim that is confirmed or in doubt, or undefined when it can be done. Who asks is not looked at. */
export function whatComesFirst(claim: Claim, recorded: Recorded, toMend: readonly CodeToMend[]): ComesFirst | undefined {
  return codeFirst(claim, toMend) ?? tiesFirst(claim, recorded) ?? codeOfNoneFirst(claim, recorded) ?? recordsFirst(claim, recorded);
}

const why = "--reason '<why>'";
const reaffirmIt = (id: string): string => asCommand(`ctxdoc reaffirm ${id} ${why}`);

/**
 * The command that lets go of those, to be copied. Between single quotes a shell reads nothing but a single quote, so what cannot
 * be seen is all that is left for the person to write. A target that starts with a hyphen would be read as an option, so it goes after --.
 */
function unlinkIt(id: string, { code = [], tests = [] }: { code?: readonly string[]; tests?: readonly string[] }): string {
  const quoted = (its: string): string => `'${its.replaceAll("'", String.raw`'\''`)}'`;
  const named = (target: string, inWords: string): string => {
    if (visible(target) !== target) return quoted(inWords);
    return /^[\w./@+][\w./@+#-]*$/.test(target) ? target : quoted(target);
  };
  const last = code.filter((target) => target.startsWith('-')).map((target) => quoted(visible(target) === target ? target : '<that code>'));
  const those = [...code.filter((target) => !target.startsWith('-')).map((target) => named(target, '<that code>')), ...tests.map((target) => `--test ${named(target, '<that test>')}`)];
  return asCommand(['ctxdoc unlink', id, ...those, why, ...(last.length === 0 ? [] : ['--', ...last])].join(' '));
}

/** Whatever its status is: one that is in doubt for some of its code can have other code that is not there. */
function codeFirst({ id }: Claim, toMend: readonly CodeToMend[]): ComesFirst | undefined {
  if (toMend.length === 0) return undefined;
  const those = (which: CodeToMend['is']): CodeToMend[] => toMend.filter(({ is, target }, index) => is === which && toMend.findIndex((one) => one.target === target) === index);
  const said = (its: readonly CodeToMend[]): string[] => its.map(({ target, problem }) => `${target}: ${problem}`);
  const [notRead, notThere] = [those('cannot-be-read'), those('not-there')];
  const letGo = (its: readonly CodeToMend[]): string => unlinkIt(id, { code: its.map(({ target }) => target) });
  const steps = [
    // Until that is mended, unlink lets go of nothing else.
    ...(notRead.length === 0 ? [] : [{ its: notRead, step: `mend first what cannot be read or compared or, if the claim is not about that code, let go of it: ${letGo(notRead)}` }]),
    ...(notThere.length === 0 ? [] : [{ its: notThere, step: `tie the claim to where the code that is not there is now, with ctxdoc link ${id} and that code, and then let go of where it was: ${letGo(notThere)}` }]),
  ];
  return {
    message: `${id} cannot be reaffirmed, because some of its code is not there, or cannot be read or compared. Nothing was saved`,
    lines: steps.flatMap(({ its, step }) => [...said(its), step]),
    whatToDo: steps.map(({ step }) => step).join('. Then '),
  };
}

/** A yes would leave the claim without a tie that it has to have, or that nobody knows whether it has to. */
function tiesFirst(claim: Claim, recorded: Recorded): ComesFirst | undefined {
  const its = recorded.byClaim.get(claim.id);
  const named = whyNotTiedToAll(claim, its, tiesNotThereOf(claim, recorded)).map((reason) => `it ${reason}`);
  const notKnown = whyNotKnown(tiesNotKnown(claim, its));
  if (named.length + notKnown.length === 0) return undefined;
  return {
    message: `${claim.id} cannot be reaffirmed while it lacks something that it was tied to. Nothing was saved`,
    lines: [...named, ...notKnown],
    // Of the others no reason of its doubt says anything.
    ...(notKnown.length > 0 && { whatToDo: notKnown.join('. ') }),
  };
}

/** What is known of each of those ties and, one time, what to do. All in one line when there is only one. */
function whyNotKnown(ties: readonly TieNotKnown[]): string[] {
  if (ties.length === 0) return [];
  const facts = ties.map(({ target, file, letGoIn }) =>
    [`it is not tied to ${target}, and ${file} has that tie`, ...(letGoIn === undefined ? [] : [`${letGoIn} let go of it, but the claim as it is does not come from that answer`])].join('. '),
  );
  const isMissing = [
    ...new Set(
      ties.flatMap(({ stops }) => {
        if (stops === undefined) return [];
        return stops.inRing
          ? ['Its answers come one after another in a ring, so nobody knows if one let go of it: put their records back from git as they were']
          : [`Whoever answered in ${stops.change} may have let go of it, and the claim has no such answer among its records: put that record back, for example from git`];
      }),
    ),
  ];
  const [them, one] = ties.length === 1 ? ['it', 'it'] : ['each of them', 'one'];
  // While any answer on the way back is not there, also one behind the one that confirmed it, link takes only a value that a record has.
  const todo = `${isMissing.length > 0 ? 'If that cannot be done, tie' : 'Tie'} the claim to ${them} again with ctxdoc link or, when link refuses ${one}, put that tie back in the claim as it is there. If ${one} has to go, let go of it then with ctxdoc unlink`;
  const all = [...facts, ...isMissing, todo];
  return ties.length === 1 ? [all.join('. ')] : all;
}

/** A claim that nobody can compare with any code is good only if it was so when it was last answered (ADR-0025). */
function codeOfNoneFirst(claim: Claim, recorded: Recorded): ComesFirst | undefined {
  const { id, answeredIn, status, anchors } = claim;
  const its = recorded.byClaim.get(id);
  const isInDoubt = status === 'in-doubt' || whyNotWhatIsRecorded(claim, recorded).length > 0;
  if (anchors.length > 0 || !isInDoubt) return undefined;
  // While any answer on the way back is not there, link takes only a value that a record has.
  const withLink = `with ctxdoc link ${id} and that code${everyAnswerBack(claim, its).isWhole ? '' : ' or, when link refuses it and names the record that has that tie, put it back in the claim as it is there'}`;
  // A claim that is about no code has to have some to be compared with, until somebody has answered.
  const andThen = `Then, if it is still true: ${reaffirmIt(id)}. If the claim is about no code, let go of that code after that, with ctxdoc unlink ${id}, that code and ${why}`;
  if (answeredIn !== undefined && lastAnswersOf(claim, its).length === 0) {
    const notKnown = lostRecordsOf(claim, recorded).find(({ change }) => change === answeredIn);
    const step = `${notKnown?.putBack ?? 'put the claim back from git as it was'}, or tie the claim to its code ${withLink}. ${andThen}`;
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

/** Whether a yes would leave the claim as its records say, with its own among them. If not, it would be in doubt again, or check would still name it. */
function recordsFirst(claim: Claim, recorded: Recorded): ComesFirst | undefined {
  const { id, tests = [], provenance: { recordedAt } } = claim;
  const putBack = whatGoesBack(claim, recorded.byClaim.get(id));
  const kind = putBack.flatMap((one) => (one.field === 'kind' ? [one.before] : []))[0] ?? claim.kind;
  if (tests.length > 0 && kind !== 'rule' && kind !== 'edge-case') {
    const its = [...new Set(tests.map(({ target }) => target))];
    const step = `let go first of ${its.length === 1 ? 'its test' : 'its tests'}: ${unlinkIt(id, { tests: its })}`;
    return { message: `${id} cannot be reaffirmed: its kind goes back to ${kind}, and only a rule or an edge case has tests. Nothing was saved`, lines: [...its, step], whatToDo: step };
  }
  // The values of now do not count here: the claim and its record would have the same ones.
  const code = leftOnce(claim.anchors, 'code', worthOfCode).stay;
  const [name = ''] = recorded.people.list;
  const after = asReaffirmed({ capability: '', claim, code, tests: testsOnce(claim).stay, putBack, lost: lostRecordsOf(claim, recorded), reason: '', name }, idOfNone, recordedAt);
  const then = recordedWith(recorded, after);
  const left = [...whyNotWhatIsRecorded(after.claim, then), ...whatIsMissingOf(after.claim, then)];
  if (left.length === 0) return undefined;
  // What to do is said of the claim as it is: of one that is confirmed again it could lead out of its doubt.
  const what = (reason: string): string => reason.split(': ', 1).join();
  const now = [...whyNotWhatIsRecorded(claim, recorded), ...whatIsMissingOf(claim, recorded)];
  return { message: `${id} cannot be reaffirmed until this is mended. Nothing was saved`, lines: left.map((reason) => `it ${now.find((one) => what(one) === what(reason)) ?? reason}`) };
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
export function testsOnce({ tests = [] }: Claim): ReturnType<typeof leftOnce<TestRef>> {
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
  code: readonly Anchor[];
  tests: readonly { target: string; fingerprint: string; whyNotAccepted?: string }[];
  putBack: readonly PutBack[];
  lost: readonly LostRecord[];
  reason: string;
  name: string;
}

/** The claim as a yes to that question leaves it, and what its record says. */
export function asReaffirmed(question: TakenByAYes, change: string, recordedAt: string): AnswerGiven & { claim: Claim } {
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
