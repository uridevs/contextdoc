import type { Actor, Anchor, AnswerOp, ChangeRecord, Claim, TestRef } from '../model/schemas.js';
import { inlineCommand, asCommand } from '../model/texts.js';
import { unlinkIt } from './answer-commands.js';
import { lostIn } from './lost.js';
import { wasEverAdded, type People } from './people.js';

/** A change record that counts, with the file that it is in. */
export interface KeptRecord {
  file: string;
  record: ChangeRecord;
}

/** The ties that a record gives to a claim. */
interface RecordedTies {
  file: string;
  anchors: readonly Anchor[];
  tests: readonly TestRef[];
}

/** What a person answered about a claim, with the record that says it. */
export interface RecordedAnswer {
  file: string;
  change: string;
  actor: Actor;
  answer: AnswerOp;
}

/** Whether an answer says that the claim is true, with the values that it has. Unlink and retire do not. */
export function confirms({ answer: { op } }: Pick<RecordedAnswer, 'answer'>): boolean {
  return op === 'confirm' || op === 'reaffirm' || op === 'correct';
}

/** What the change records say of one claim. */
export interface ClaimRecords {
  /**
   * The claim as it was when a record brought it. None when that record is not there, and more than one
   * only when the record is in several files with wrong names, and nobody knows which one is good.
   */
  added: { file: string; change: string; claim: Claim }[];
  /** The ties that each record of link made, in the order of the files. */
  linked: (RecordedTies & { recordedAt: string })[];
  /** In the order of the files. Two of one change only when that record is in several files with wrong names. */
  answers: RecordedAnswer[];
}

/** What the records say, claim by claim. A record that was discarded brings nothing. */
export function recordsByClaim(records: readonly KeptRecord[]): Map<string, ClaimRecords> {
  const byClaim = new Map<string, ClaimRecords>();
  const of = (claim: string): ClaimRecords => {
    const its = byClaim.get(claim) ?? { added: [], linked: [], answers: [] };
    byClaim.set(claim, its);
    return its;
  };
  for (const { file, record } of records) {
    if (!('status' in record) || record.status === 'discarded') continue;
    for (const operation of record.delta) {
      switch (operation.op) {
        case 'add': {
          const { added } = of(operation.claim.id);
          if (added.every(({ change }) => change === record.id)) added.push({ file, change: record.id, claim: operation.claim });
          break;
        }
        case 'link':
          of(operation.claim).linked.push({ file, recordedAt: operation.recordedAt, anchors: operation.anchors ?? [], tests: operation.tests ?? [] });
          break;
        case 'confirm':
        case 'reaffirm':
        case 'correct':
        case 'unlink':
        case 'retire':
          of(operation.claim).answers.push({ file, change: record.id, actor: record.actor, answer: operation });
          break;
        case 'people':
          // It is about no claim: see people.ts.
          break;
      }
    }
  }
  return byClaim;
}

/** The last answer about a claim, which the claim names. More than one only as said in ClaimRecords. */
export function lastAnswersOf({ answeredIn }: Claim, its: ClaimRecords | undefined): RecordedAnswer[] {
  return answeredIn === undefined ? [] : (its?.answers ?? []).filter(({ change }) => change === answeredIn);
}

type Retirement = RecordedAnswer & { answer: Extract<AnswerOp, { op: 'retire' }> };

/** recordsByClaim has already left discarded records out. An older author still counts if ever added. */
export function retiredBy(claim: Pick<Claim, 'answeredIn'>, its: ClaimRecords | undefined, people: People): Retirement | undefined {
  const retirements = (its?.answers ?? []).filter((one): one is Retirement =>
    one.answer.op === 'retire' && wasEverAdded(people, one.actor.name));
  const named = retirements.find(({ change }) => change === claim.answeredIn);
  if (named !== undefined) return named;
  const last = lastByOrder(retirements);
  return retirements.find(({ change }) => change === last?.change);
}

/** The answers of a claim, from its last one back by `after`. An answer that only lets go of ties does not say who confirmed it. */
export interface AnswersBack {
  /** Those of each change, back to the one that confirmed the claim or, when none did, as far as there are. */
  answers: RecordedAnswer[][];
  /** Whether the last of those confirmed it. */
  confirmed: boolean;
  /** Where the way stops before the first answer: the change that comes next, and the file that says so. */
  stops?: { change: string; file: string; inRing: boolean };
}

export function answersBack(claim: Claim, its: ClaimRecords | undefined): AnswersBack {
  const { answers, stops } = everyAnswerBack(claim, its);
  const confirming = answers.findIndex((group) => group.some(confirms));
  const confirmed = confirming !== -1;
  return { answers: confirmed ? answers.slice(0, confirming + 1) : answers, confirmed, ...(stops !== undefined && { stops }) };
}

/** The same, past the one that confirmed the claim: every answer that there is on the way back, and whether they are all. */
export function everyAnswerBack(claim: Claim, its: ClaimRecords | undefined): Pick<AnswersBack, 'answers' | 'stops'> & { isWhole: boolean } {
  const answers: RecordedAnswer[][] = [];
  const seen = new Set<string>();
  let group = lastAnswersOf(claim, its);
  while (group.length > 0) {
    answers.push(group);
    const next = group.find(({ answer }) => answer.after !== undefined);
    const change = next?.answer.after;
    if (next === undefined || change === undefined) break;
    group.forEach((one) => { seen.add(one.change); });
    group = (its?.answers ?? []).filter((one) => one.change === change);
    const inRing = seen.has(change);
    if (inRing || group.length === 0) return { answers, stops: { change, file: next.file, inRing }, isWhole: false };
  }
  return { answers, isWhole: claim.answeredIn === undefined || answers.length > 0 };
}

/**
 * The records that an answer on the way back says that were lost: whoever gave it was told, so nobody is told again. An answer
 * that was saved by half, or left out in a conflict, is not on that way and hides none.
 */
export function saidToBeLost(claim: Claim, its: ClaimRecords | undefined): Set<string> {
  // Of an answer that is there several times, nobody knows which one is good.
  return new Set(everyAnswerBack(claim, its).answers.flatMap((group) => group.flatMap(({ answer }) => lostIn(answer)).filter((change) => group.every(({ answer }) => lostIn(answer).includes(change)))));
}

/** A tie that the records of a claim have and the claim does not. */
export interface TieNotThere {
  target: string;
  kind: KindOfTie;
  /** The record that has it: the first answer back from the last one that does or, when none does, the last of link. */
  file: string;
  /** Which one that is. 'untold' is any of them, for a tie that tiesNotTold or tiesNotKnown gives. */
  in: 'last-answer' | 'answer' | 'link' | 'untold';
  /** As it can be put back: as that answer has it or, when none does, as any record of link. The one of `file` is the first. */
  ties: readonly { file: string; tie: Anchor | TestRef }[];
  /** The last record that let go of it and is not on the way back from the last answer, so it does not count. */
  letGoIn?: string;
  /** Where the way back from its last answer stops before one that confirms: what was answered there can have let go of it. */
  stops?: Pick<NonNullable<AnswersBack['stops']>, 'change' | 'inRing'>;
}

/**
 * Whether an answer says that the record where the way back stops is lost (ADR-0024): nobody will ever tell what was answered
 * there. One that is there and says another thing is not lost.
 */
function isSaidToBeLost(claim: Claim, its: ClaimRecords, changeFiles: ReadonlyMap<string, unknown>): boolean {
  const { stops } = everyAnswerBack(claim, its);
  // A ring stops at a record that is there.
  return stops !== undefined && !changeFiles.has(stops.change) && saidToBeLost(claim, its).has(stops.change);
}

/** Where the way back stops before an answer that confirms the claim: what was answered there can have let go of a tie. */
function stopsUnconfirmed(claim: Claim, its: ClaimRecords): TieNotThere['stops'] {
  const { answers, confirmed, stops } = answersBack(claim, its);
  if (confirmed) return undefined;
  if (answers.length === 0 && claim.answeredIn !== undefined) return { change: claim.answeredIn, inRing: false };
  return stops && { change: stops.change, inRing: stops.inRing };
}

/**
 * The ties that a claim has to have and does not (ADR-0024). Going back from its last answer, the first that has one or let
 * go of it counts. When none does, it has to be there if a record of link, or the one that brought the claim, has it, also
 * when an answer that is not on that way let go of it: one left out in a conflict, or saved by half. It cannot be told while
 * an answer on that way is not there, unless an answer says that it is lost, or while any record cannot be read.
 */
export function tiesNotThere(claim: Claim, its: ClaimRecords | undefined, changeFiles: ReadonlyMap<string, unknown>, everyRecordIsRead: boolean): TieNotThere[] {
  // What a retired claim is tied to counts for nothing any more (ADR-0026).
  if (its === undefined || claim.status === 'retired') return [];
  const { answers, isWhole } = everyAnswerBack(claim, its);
  const others = tiesBesidesAnswers(its);
  const offTheWay = its.answers.filter((one) => !answers.flat().includes(one));
  const isTold = isWhole || isSaidToBeLost(claim, its, changeFiles);
  const stops = isWhole ? undefined : stopsUnconfirmed(claim, its);
  const letGoBy = (target: string, kind: KindOfTie): string | undefined => offTheWay.filter(({ answer }) => letsGoOf(target, kind, answer)).at(-1)?.file;
  return (['anchors', 'tests'] as const).flatMap((kind) => {
    const recorded = [...answers.flat().map(({ answer }) => answer), ...others].flatMap((one) => (one[kind] ?? []).map(({ target }) => target));
    return [...new Set(recorded)].flatMap((target): TieNotThere[] => {
      if (isTo(target, claim[kind])) return [];
      const said = lastSaid(target, kind, answers);
      if (said === 'let-go') return [];
      // While one on the way is not there, nobody knows which are behind it.
      const letGoIn = said === undefined || isWhole ? letGoBy(target, kind) : undefined;
      const its = { target, kind, ...(letGoIn !== undefined && { letGoIn }) };
      if (said !== undefined) return [{ ...its, file: said.file, in: said.isLast ? 'last-answer' : 'answer', ties: said.ties }];
      const linked = tiesTo(target, kind, others);
      const [last] = linked;
      if (last === undefined || !isTold || !everyRecordIsRead) return [];
      return [{ ...its, file: last.file, in: 'link', ties: linked, ...(stops !== undefined && { stops }) }];
    });
  });
}

export function doubtsLeftOut(claim: Claim, its: ClaimRecords | undefined): { target: string; kind: KindOfTie; file: string }[] {
  if (its === undefined || claim.status === 'retired' || !its.answers.some(({ answer }) => answer.status === 'in-doubt')) return [];
  const { answers, isWhole } = everyAnswerBack(claim, its);
  if (!isWhole) return [];
  const onTheWay = new Set(answers.flat());
  const resolved = beforeConfirmation(its.answers);
  const open = its.answers.filter((one) => one.answer.status === 'in-doubt' && !onTheWay.has(one) && !resolved.has(one.change));
  if (open.length === 0) return [];
  return (['anchors', 'tests'] as const).flatMap((kind) =>
    [...new Set((claim[kind] ?? []).map(({ target }) => target))].flatMap((target) => {
      const said = lastSaid(target, kind, answers);
      if (said !== undefined && said !== 'let-go') return [];
      const confirmedWith = answers.flat().filter((one) => confirms(one) && isTo(target, one.answer[kind]));
      return open.filter((one) => (isTo(target, one.answer[kind]) || letsGoOf(target, kind, one.answer)) && !isSettled(one, confirmedWith, its.answers)).map(({ file }) => ({ target, kind, file }));
    }),
  );
}

type RecordedCorrection = RecordedAnswer & { answer: Extract<AnswerOp, { op: 'correct' }> };

/** Corrections outside the claim's history that come after its last answer, looking through answers that only carried a doubt forward. */
export function correctionsLeftBehind(claim: Claim, its: ClaimRecords | undefined): RecordedCorrection[] {
  if (its === undefined || claim.status === 'retired' || !its.answers.some(({ answer }) => answer.op === 'correct')) return [];
  const { answers } = everyAnswerBack(claim, its);
  const onTheWay = new Set(answers.flat());
  const from = new Set([claim.answeredIn]);
  for (const group of answers) {
    if (!group.every((one) => !confirms(one) && one.answer.status === 'in-doubt')) break;
    group.forEach(({ answer }) => from.add(answer.after));
  }
  const comesAfterTheLast = (one: RecordedAnswer): boolean => {
    if (from.has(undefined)) return true;
    const seen = new Set<string>();
    const queue = comesAfter(one);
    for (const change of queue) {
      if (from.has(change)) return true;
      if (seen.has(change)) continue;
      seen.add(change);
      queue.push(...its.answers.filter((other) => other.change === change).flatMap(comesAfter));
    }
    return false;
  };
  return its.answers.filter((one): one is RecordedCorrection => one.answer.op === 'correct' && !onTheWay.has(one) && comesAfterTheLast(one));
}

export const correctionWasLeftBehind = (file: string): string => `does not have the correction recorded in ${file}`;
export const lostCorrectionTextAdvice = '. Do not put the old text back: a correction was lost too, and what to do about it is said below';

/**
 * The ties that a record of a claim has, the claim does not, and nobody can tell whether somebody let go of them. What an answer
 * on the way back says of a tie is known and, when all of those are there, tiesNotThere gives each one that a record of link
 * has. When one is not there, those are given here too, and tiesNotThere names them once an answer says that it is lost.
 */
export function tiesNotKnown(claim: Claim, its: ClaimRecords | undefined): TieNotThere[] {
  if (its === undefined) return [];
  const { answers, isWhole } = everyAnswerBack(claim, its);
  const lost = stopsUnconfirmed(claim, its);
  const others = tiesBesidesAnswers(its);
  const those = [...its.answers.map(({ file, answer: { anchors, tests = [] } }) => ({ file, anchors, tests })), ...others];
  return (['anchors', 'tests'] as const).flatMap((kind) =>
    [...new Set(those.flatMap((one) => one[kind].map(({ target }) => target)))].flatMap((target): TieNotThere[] => {
      if (isTo(target, claim[kind]) || lastSaid(target, kind, answers) !== undefined) return [];
      const isLinked = others.some((one) => isTo(target, one[kind]));
      if (isWhole && isLinked) return [];
      const letGo = its.answers.filter(({ answer }) => letsGoOf(target, kind, answer)).at(-1);
      const ties = tiesTo(target, kind, those);
      const [last] = ties;
      if (last === undefined || (letGo === undefined && lost === undefined && !isLinked)) return [];
      return [{ target, kind, file: last.file, in: 'untold', ties, ...(letGo !== undefined && { letGoIn: letGo.file }), ...(lost !== undefined && { stops: lost }) }];
    }),
  );
}

/**
 * While an answer on the way back from the last one is not there, the ties that any record of the claim has, and neither the
 * claim nor the answers that are there say anything of: nobody can tell whether that one let go of them.
 */
export function tiesNotTold(claim: Claim, its: ClaimRecords | undefined): TieNotThere[] {
  if (its === undefined) return [];
  const { answers, isWhole } = everyAnswerBack(claim, its);
  if (isWhole) return [];
  const records = [
    ...its.answers.flatMap(({ file, answer }) => [...(answer.op === 'unlink' ? [answer.from] : []), answer].map(({ anchors = [], tests = [] }) => ({ file, anchors, tests }))),
    ...tiesBesidesAnswers(its),
  ];
  return (['anchors', 'tests'] as const).flatMap((kind) =>
    [...new Set(records.flatMap((one) => one[kind].map(({ target }) => target)))].flatMap((target): TieNotThere[] => {
      const ties = tiesTo(target, kind, records);
      const [last] = ties;
      if (last === undefined || isTo(target, claim[kind]) || lastSaid(target, kind, answers) !== undefined) return [];
      return [{ target, kind, file: last.file, in: 'untold', ties }];
    }),
  );
}

/** The ones that those records have, from the last record. */
function tiesTo(target: string, kind: KindOfTie, records: readonly RecordedTies[]): { file: string; tie: Anchor | TestRef }[] {
  return records.flatMap((one) => one[kind].filter((tie) => tie.target === target).map((tie) => ({ file: one.file, tie }))).reverse();
}

export type KindOfTie = 'anchors' | 'tests';

function letsGoOf(target: string, kind: KindOfTie, answer: RecordedAnswer['answer']): boolean {
  return answer.op === 'unlink' && isTo(target, answer.from[kind]);
}

/** What the first of the answers that speaks of a tie says of it. Of an answer that is there several times, nobody knows which one is good. */
function lastSaid(target: string, kind: KindOfTie, answers: AnswersBack['answers']): 'let-go' | { file: string; isLast: boolean; ties: TieNotThere['ties'] } | undefined {
  for (const [index, group] of answers.entries()) {
    if (group.some(({ answer }) => letsGoOf(target, kind, answer))) return 'let-go';
    const [first] = group;
    if (first === undefined || !group.every(({ answer }) => isTo(target, answer[kind]))) continue;
    return { file: first.file, isLast: index === 0, ties: group.flatMap(({ file, answer }) => (answer[kind] ?? []).filter((tie) => tie.target === target).map((tie) => ({ file, tie }))) };
  }
  return undefined;
}

/**
 * Whether a claim is as the answer that confirmed it left it, but for the ties let go since and those that link made. If
 * not, nobody confirmed what it says: an answer that only lets go of ties takes the rest as it is, also what was changed by hand.
 */
export function isAsConfirmed(claim: Claim, its: ClaimRecords | undefined): boolean {
  const { answers, confirmed } = answersBack(claim, its);
  if (its === undefined || !confirmed) return false;
  const since = answers.slice(0, -1).flat().flatMap(({ file, answer }) => (answer.op === 'unlink' ? [{ file, answer }] : []));
  const wasLetGo = ({ target }: { target: string }): boolean => since.some(({ answer: { from } }) => isTo(target, from.anchors) || isTo(target, from.tests));
  const others = [
    ...tiesBesidesAnswers(its),
    // Of a claim that was good then, every tie was in a record, also in one that is lost now.
    ...since.filter(({ answer }) => answer.status !== 'in-doubt').map(({ file, answer: { anchors, tests = [] } }) => ({ file, anchors, tests })),
  ];
  return (answers.at(-1) ?? []).filter(confirms).some(({ file, answer: { text, anchors, tests = [] } }) => {
    if (claim.text !== text) return false;
    const isLater = (tie: { target: string }): boolean => wasLetGo(tie) || !isTo(tie.target, [...anchors, ...tests]);
    const later = others.map((one) => ({ file: one.file, anchors: one.anchors.filter(isLater), tests: one.tests.filter(isLater) }));
    const isKept = (ties: readonly { target: string }[]) => (tie: { target: string }): boolean => isTo(tie.target, ties) || wasLetGo(tie);
    return anchors.every(isKept(claim.anchors)) && tests.every(isKept(claim.tests ?? [])) && whyNotTiedAsRecorded(claim, [{ file, anchors, tests }, ...later]).length === 0;
  });
}

function isTo(target: string, ties: readonly { target: string }[] = []): boolean {
  return ties.some((tie) => tie.target === target);
}

/** The ties of the record that brought a claim and of those of link. They count of all of them: when they are made one, that one has the ties of each. */
function tiesBesidesAnswers({ added, linked }: ClaimRecords): RecordedTies[] {
  return [...added.map(({ file, claim: { anchors, tests = [] } }) => ({ file, anchors, tests })), ...linked];
}

/** The answer that no other comes after, whatever the clocks said. In a ring, the last one of the files. */
export function lastByOrder(answers: readonly RecordedAnswer[]): RecordedAnswer | undefined {
  const comesBefore = new Set(answers.flatMap(comesAfter));
  return answers.filter(({ change }) => !comesBefore.has(change)).at(-1) ?? answers.at(-1);
}

/** The record where the doubt that a claim has stored began: the first that let go of a tie while it was in doubt, with only others like it since. */
export function inDoubtSince(claim: Claim, its: ClaimRecords | undefined): string | undefined {
  if (claim.status !== 'in-doubt') return undefined;
  let since: string | undefined;
  for (const [one] of answersBack(claim, its).answers) {
    if (one?.answer.op !== 'unlink' || one.answer.status !== 'in-doubt') break;
    since = one.file;
  }
  return since;
}

/** The records that an answer says that it comes after: the answer before it, and those that were lost and it was given without them. */
function comesAfter({ answer }: RecordedAnswer): string[] {
  return [...(answer.after === undefined ? [] : [answer.after]), ...lostIn(answer)];
}

/** Whether a record says that a claim was left in doubt, and no answer that confirms comes after it: the doubt is there also when somebody wrote another status over it. */
export function isLeftInDoubt(its: ClaimRecords | undefined): boolean {
  const answers = its?.answers ?? [];
  const before = beforeConfirmation(answers);
  return answers.some(({ change, answer: { op, status } }) => op === 'unlink' && status === 'in-doubt' && !before.has(change));
}

/** A confirming answer with the tie counts unless the doubt comes after it or its history is incomplete. */
function isSettled(doubt: RecordedAnswer, confirmedWith: readonly RecordedAnswer[], all: readonly RecordedAnswer[]): boolean {
  if (confirmedWith.length === 0) return false;
  const behind = new Set<string>();
  const queue = [doubt];
  for (const one of queue) {
    for (const change of comesAfter(one)) {
      if (behind.has(change)) continue;
      behind.add(change);
      const those = all.filter((other) => other.change === change);
      if (those.length === 0 && !lostIn(one.answer).includes(change)) return false;
      queue.push(...those);
    }
  }
  return confirmedWith.some(({ change }) => !behind.has(change));
}

function beforeConfirmation(answers: readonly RecordedAnswer[]): Set<string> {
  const before = new Set<string>();
  const queue = answers.filter(confirms);
  for (const answer of queue) {
    for (const one of comesAfter(answer)) {
      if (before.has(one)) continue;
      before.add(one);
      queue.push(...answers.filter(({ change }) => change === one));
    }
  }
  return before;
}

/** Whether the claim or its last answer says that it is in doubt. If not, it can be a side of a join that was kept whole, which is good. */
export function saysInDoubt(claim: Claim, its: ClaimRecords | undefined): boolean {
  return claim.status === 'in-doubt' || lastAnswersOf(claim, its).some(({ answer }) => answer.status === 'in-doubt');
}

/** Something in which a claim is not what its records say, and what to do about it. */
interface Difference {
  is: string;
  mend: string;
  correction?: 'text' | 'doubt';
  /** When what to do takes something out of the claim. */
  takesOut?: true;
  /** What to do in its place when it would lead out of a doubt. If not given, to put the claim back from git. */
  inDoubt?: string;
  /** When putting the claim back from git may not mend it. */
  notByGit?: true;
}

/**
 * Why a claim is not what its records say (ADR-0024, "Every answer has its record"), each reason with
 * what to do, to be read after the id of the claim. None when it is, as far as the records that are
 * there can tell: one that is missing is said apart. This is the only place that decides it.
 * A claim is what its last answer left or, when nobody has answered, what the record that brought it did, with the
 * ties that link added. What no answer changes is always the one of the record that brought it.
 * `notThere`: the ties that are said not to be there, of those that tiesNotThere gives. `wayBack`: what to say of having one back.
 */
export function whyNotAsRecorded(claim: Claim, its: ClaimRecords = { added: [], linked: [], answers: [] }, notThere: readonly TieNotThere[] = [], wayBack: WayBack = 'by-hand', letGo: LetGoNow = 'can', correcting = false, causesOnly = false): string[] {
  const reasons = differences(claim, its, letGo);
  const corrections = correctionsLeftBehind(claim, its).map(({ file }) => correctionWasLeftBehind(file));
  if (causesOnly) return [
    ...reasons.map(({ is }) => is),
    ...notThere.map((tie) => isNotThere(tie, wayBack).is),
    ...doubtsLeftOut(claim, its).map(({ target, file }) => `is tied to ${target}, and ${file} left the claim in doubt and names that tie`),
    ...corrections,
  ];
  const leftOut = doubtsLeftOut(claim, its).map(({ target, kind, file }) => {
    const why = `is tied to ${target}, and ${file} left the claim in doubt and names that tie`;
    if (wayBack === 'check-says' || letGo === 'check-says') return `${why}. To see what to do, run: ${asCommand('ctxdoc check', true)}`;
    if (wayBack !== 'a-yes') return why;
    const unlink = unlinkIt(claim.id, kind === 'anchors' ? { code: [target] } : { tests: [target] }, true);
    return `${why}. If the claim should not have that tie, let it go: ${unlink}`;
  });
  const textAdvice = corrections.length === 0 || correcting ? undefined : lostCorrectionTextAdvice;
  return [...inWords(claim, its, reasons, correcting, textAdvice), ...whyNotTiedToAll(claim, its, notThere, wayBack), ...leftOut, ...corrections];
}

/**
 * How a tie that is not there comes back, as far as whoever says it knows: a yes to reaffirm puts it back; reaffirm is refused,
 * and what to do with the claim says what comes first; the code was not looked at, and check does; or no answer takes the claim.
 * The last two are of a reaffirm that is refused now, as unlink says it: whether its yes lets go of all that stops it.
 */
export type WayBack = 'a-yes' | 'correct-yes' | 'what-to-do' | 'check-says' | 'by-hand' | 'after-this-yes' | 'not-after-this-yes';

/**
 * Whether unlink can let go of a tie, as far as whoever says it knows. While some code of the claim cannot be read or compared,
 * it lets go only of that code; `check-says`: the code was not looked at.
 */
export type LetGoNow = 'can' | 'once-code-is-read' | 'check-says';

/** The part of it that is about the ties that are not there. */
export function whyNotTiedToAll(claim: Claim, its: ClaimRecords | undefined, notThere: readonly TieNotThere[], wayBack: WayBack = 'by-hand'): string[] {
  return inWords(claim, its, notThere.map((one) => isNotThere(one, wayBack)));
}

function inWords(claim: Claim, its: ClaimRecords | undefined, reasons: readonly Difference[], correcting = false, textAdvice?: string): string[] {
  const [inDoubt, saysSo] = [claim.status === 'in-doubt' || isLeftInDoubt(its), saysInDoubt(claim, its)];
  // To mend the claim piece by piece would lead out of a doubt that it no longer says, and so would taking out what an answer left.
  const leadsOut = ({ takesOut, notByGit }: Difference): boolean => inDoubt && notByGit !== true && (!saysSo || takesOut === true);
  return reasons.map((one) => {
    if (correcting && one.correction === 'text') return `${one.is}. A yes replaces the text in the claim`;
    if (correcting && one.correction === 'doubt') return `${one.is}. A yes ends that doubt`;
    if (textAdvice !== undefined && one.correction === 'text') return `${one.is}${textAdvice}`;
    return `${one.is}: ${leadsOut(one) ? (one.inDoubt ?? putBackTheClaim(claim)) : one.mend}`;
  });
}

function isNotThere({ target, file, in: where, letGoIn, ties }: TieNotThere, wayBack: WayBack): Difference {
  const files = filesOfTie(ties);
  const [areSeveral, isLast] = [files.length > 1, where === 'last-answer' ? ', its last answer,' : ''];
  const doesNotCount = letGoIn === undefined ? '' : `. ${letGoIn} let it go, and is not among the answers that the claim goes back to`;
  return {
    is: `is not tied to ${target}, and ${areSeveral ? `${files.join(' and ')}${isLast} have that tie, not with the same values` : `${file}${isLast} has that tie`}${doesNotCount}`,
    // Where a yes to reaffirm puts the tie back, nobody has to do it by hand.
    mend: {
      'a-yes': `a yes to ${inlineCommand('ctxdoc reaffirm')} puts that tie back. If the claim should not have it, let it go with ${inlineCommand('ctxdoc unlink')}`,
      'correct-yes': 'a yes puts that tie back',
      // eslint-disable-next-line no-restricted-syntax -- A refusal, not advice to run reaffirm.
      'what-to-do': 'ctxdoc reaffirm cannot be done yet, and what to do with this claim says what comes first',
      'check-says': `${inlineCommand('ctxdoc check')} says what to do`,
      // Said by unlink, whose screen has nothing of what to do with the claim.
      'after-this-yes': `after this yes, ${inlineCommand('ctxdoc reaffirm')} can be done`,
      // eslint-disable-next-line no-restricted-syntax -- A refusal, not advice to run reaffirm.
      'not-after-this-yes': 'ctxdoc reaffirm cannot be done yet',
      'by-hand': `put it back as ${areSeveral ? 'one of them has it' : 'it is there'}, or let it go with ${inlineCommand('ctxdoc unlink')}`,
    }[wayBack],
    // Where an answer can be given, the same thing is said of a doubt that only a record has: the claim of a side that was kept whole
    // never had the tie, so git has nothing to put back.
    ...(wayBack === 'by-hand' && { inDoubt: `let it go with ${inlineCommand('ctxdoc unlink')}, which leaves the claim in doubt, or put the claim back from git as it was` }),
    ...(wayBack !== 'by-hand' && { notByGit: true }),
  };
}

/** The records that have a tie, one for each way in which they have it: the first is the one that counts for what is let go. */
export function filesOfTie(ties: TieNotThere['ties']): string[] {
  return [...new Set(ties.filter(({ tie }, index) => ties.findIndex((one) => same(one.tie, tie)) === index).map(({ file }) => file))];
}

function differences(claim: Claim, its: ClaimRecords, letGo: LetGoNow): Difference[] {
  const { added } = its;
  const ties = tiesBesidesAnswers(its);
  if (claim.answeredIn === undefined) {
    // Only an answer stores that. Which one, nobody knows, so nothing else of the claim can be compared.
    if (claim.status === 'in-doubt' && added.every((one) => one.claim.status !== 'in-doubt')) {
      return [{ is: 'is in doubt and names no answer, and only an answer leaves a claim so', mend: putBackTheClaim(claim), correction: 'doubt' }];
    }
    return [
      ...fewestOf(added.map((one) => [...whyNotTheSame(claim, one, ['text', 'kind', 'audience', 'status']), ...whyNotTheSameLists(claim, one), ...whyAnotherWroteIt(claim, one)])),
      ...whyConfirmedByNobody(claim, added),
      ...whyNotTiedAsRecorded(claim, ties, letGo),
    ];
  }
  const brought = fewestOf(added.map((one) => [...whyNotTheSame(claim, one, ['kind', 'audience']), ...whyNotTheSameLists(claim, one), ...whyAnotherWroteIt(claim, one)]));
  // With no answer to compare with, the rest nobody knows, and why there is none is said apart.
  const before = tiesOfAnswersBefore(claim, its);
  return [...fewestOf(lastAnswersOf(claim, its).map((last) => whyNotAsAnswered(claim, last, ties, answersBack(claim, its), added, before, letGo))), ...brought];
}

/** The ties of a claim that its last answer does not speak of, as the first one before it that does has them: they were put back. */
function tiesOfAnswersBefore(claim: Claim, its: ClaimRecords): RecordedTies[] {
  const { answers } = everyAnswerBack(claim, its);
  const before = <T extends Anchor | TestRef>(kind: KindOfTie, ties: readonly T[]): { file: string; ties: T[] }[] =>
    ties.flatMap(({ target }) => {
      const said = lastSaid(target, kind, answers);
      return said === undefined || said === 'let-go' || said.isLast ? [] : [{ file: said.file, ties: said.ties.map(({ tie }) => tie as T) }];
    });
  return [
    ...before('anchors', claim.anchors).map(({ file, ties }) => ({ file, anchors: ties, tests: [] })),
    ...before('tests', claim.tests ?? []).map(({ file, ties }) => ({ file, anchors: [], tests: ties })),
  ];
}

/** Any other thing to do about the status of a claim that has a doubt stored would lead out of it. */
const putBackTheClaim = (claim: Claim): string => `put the claim back from git as it was. Without that it ${staysInDoubt(claim)}`;

export const untilAnswered = ' until a person on the list of who can answer says that it is still true';

/** Until when. Of one that is proposed no answer says so. */
export const staysInDoubt = ({ status }: { status?: string | undefined }): string => `stays in doubt${status === 'proposed' ? '' : untilAnswered}`;

/** When a record is there several times, a claim that is what one of them says is good. */
function fewestOf([first = [], ...others]: readonly Difference[][]): Difference[] {
  return others.reduce((least, reasons) => (reasons.length < least.length ? reasons : least), first);
}

type Brought = ClaimRecords['added'][number];

function whyNotTheSame(claim: Claim, { file, claim: before }: Brought, fields: readonly ('text' | 'kind' | 'audience' | 'status')[]): Difference[] {
  return fields
    .filter((field) => claim[field] !== before[field])
    .map((field) => ({ is: `has another ${field} than ${file}, which brought it`, mend: `put back "${before[field]}"`, ...(field === 'text' && { correction: 'text' as const }) }));
}

function whyNotTheSameLists(claim: Claim, { file, claim: before }: Brought): Difference[] {
  return (['alternatives', 'sources'] as const)
    .filter((field) => !same(claim[field] ?? [], before[field] ?? []))
    .map((field) => ({ is: `has other ${field} than ${file}, which brought it`, mend: 'put back those of that record' }));
}

/** Who wrote it is not repeated. An e-mail, which only an older version stored, does not count: it may be taken out by hand of either. */
function whyAnotherWroteIt({ provenance: { recordedBy, recordedAt } }: Claim, { file, claim: { provenance: before } }: Brought): Difference[] {
  const { type, name, model } = before.recordedBy;
  const isTheSame = recordedBy.type === type && recordedBy.name === name && recordedBy.model === model;
  return [
    ...(isTheSame ? [] : [{ is: `has another recordedBy than ${file}, which brought it`, mend: 'put back the type, the name and the model of that record' }]),
    ...(recordedAt === before.recordedAt ? [] : [{ is: `has another recordedAt than ${file}, which brought it`, mend: `put back "${before.recordedAt}"` }]),
  ];
}

/** Only an answer confirms a claim, whatever is written in the claim or in the record that brought it. */
function whyConfirmedByNobody({ status, provenance: { confirmedBy, confirmedAt } }: Claim, added: readonly Brought[]): Difference[] {
  const reasons: Difference[] = [];
  // If not, it is already said that it has another status than the one it was brought with.
  if (status === 'confirmed' && added.every(({ claim }) => claim.status === 'confirmed')) {
    reasons.push({ is: 'is confirmed, and names no answer', mend: 'put back "inferred" as its status' });
  }
  if (confirmedBy !== undefined || confirmedAt !== undefined) {
    reasons.push({ is: 'says who confirmed it or when, and names no answer', mend: 'take confirmedBy and confirmedAt out', takesOut: true });
  }
  return reasons;
}

function whyNotAsAnswered(claim: Claim, last: RecordedAnswer, others: readonly RecordedTies[], back: AnswersBack, added: readonly Brought[], before: readonly RecordedTies[], letGo: LetGoNow): Difference[] {
  const { file, answer } = last;
  const its = { file, anchors: answer.anchors, tests: answer.tests ?? [] };
  const isNotIn = (ties: readonly { target: string }[]) => ({ target }: { target: string }): boolean => !isTo(target, ties);
  // An older record has the value of before, which is not good any more for what the answer has.
  const later = others.map((one) => ({ file: one.file, anchors: one.anchors.filter(isNotIn(its.anchors)), tests: one.tests.filter(isNotIn(its.tests)) }));
  return [
    ...whyAnotherText(claim, last, back, added),
    ...whyAnotherStatus(claim, last),
    ...whyNotConfirmedSo(claim, last, back),
    ...whyAnEmailInWhatLetGo(last, back),
    ...whyNotTiedAsRecorded(claim, [...tiesConfirmed(last, back), ...before, its, ...tiesFromBefore(last, back, others), ...later], letGo),
  ];
}

/** Every tie as it was confirmed is good too when the last answer left the claim in doubt, also one that was let go since. */
function tiesConfirmed({ answer: { op, status } }: RecordedAnswer, { answers, confirmed }: AnswersBack): RecordedTies[] {
  if (!confirmed || op !== 'unlink' || status !== 'in-doubt') return [];
  return (answers.at(-1) ?? []).map(({ file, answer: { anchors, tests = [] } }) => ({ file, anchors, tests }));
}

/**
 * An answer that only lets go of ties takes the others as they are, so one that was changed by hand is not the one to put
 * back. The one of before is, and it is good too: as it was confirmed or, of a tie that was not or that was let go since,
 * as the other records have it. Of a claim that it left good, there is no other than its own.
 */
function tiesFromBefore({ answer }: RecordedAnswer, { answers, confirmed }: AnswersBack, others: readonly RecordedTies[]): RecordedTies[] {
  if (answer.op !== 'unlink' || answer.status !== 'in-doubt') return [];
  const those = confirmed ? (answers.at(-1) ?? []) : [];
  const since = answers.slice(0, confirmed ? -1 : undefined).flat();
  const only = <T extends Anchor | TestRef>(kind: KindOfTie, ties: readonly T[] = [], areConfirmed: boolean): T[] =>
    ties.filter(({ target }) => {
      const isConfirmed = those.some((one) => isTo(target, one.answer[kind])) && !since.some((one) => letsGoOf(target, kind, one.answer));
      return isTo(target, answer[kind]) && isConfirmed === areConfirmed;
    });
  return [
    ...others.map(({ file, anchors, tests }) => ({ file, anchors: only('anchors', anchors, false), tests: only('tests', tests, false) })),
    ...those.map(({ file, answer: { anchors, tests } }) => ({ file, anchors: only('anchors', anchors, true), tests: only('tests', tests, true) })),
  ];
}

/** The same of the text. */
function whyAnotherText({ text }: Claim, { file, answer }: RecordedAnswer, { answers, confirmed }: AnswersBack, added: readonly Brought[]): Difference[] {
  if (text === answer.text) return [];
  const good = confirmed
    ? (answers.at(-1) ?? []).map((one) => ({ file: one.file, text: one.answer.text, what: 'which confirmed it' }))
    : added.map((one) => ({ file: one.file, text: one.claim.text, what: 'which brought it' }));
  if (good.some((one) => one.text === text)) return [];
  const last = `has another text than ${file}, its last answer`;
  if (confirms({ answer }) || good.some((one) => one.text === answer.text)) return [{ is: last, mend: `put back "${answer.text}"`, correction: 'text' }];
  const [first] = good;
  return [
    first === undefined
      ? { is: last, mend: 'put the claim back from git as it was', correction: 'text' }
      : { is: `has another text than ${first.file}, ${first.what}`, mend: `put back "${first.text}"`, correction: 'text' },
  ];
}

function whyAnotherStatus(claim: Claim, { file, answer }: RecordedAnswer): Difference[] {
  const { status } = claim;
  if (status === answer.status) return [];
  if (status === 'in-doubt') return [{ is: `is in doubt, and ${file}, its last answer, did not leave it so`, mend: putBackTheClaim(claim), correction: 'doubt' }];
  return [{ is: `has another status than ${file}, its last answer`, mend: `put back "${answer.status}"` }];
}

/** Who confirmed a claim and when are those of the last answer that did, and letting go of a tie changes neither. */
function whyNotConfirmedSo({ status, provenance: { confirmedBy, confirmedAt } }: Claim, last: RecordedAnswer, { answers, confirmed, stops }: AnswersBack): Difference[] {
  if (confirmed) {
    const those = confirms(last) ? [last] : (answers.at(-1) ?? []).filter(confirms);
    return fewestOf(
      those.map((one) => {
        const { file, actor, answer } = one;
        const another = (field: string, value: string): Difference => ({ is: `has another ${field} than ${file}, ${one === last ? 'its last answer' : 'which confirmed it'}`, mend: `put back "${value}"` });
        return [
          ...(confirmedBy?.name === actor.name ? [] : [another('confirmedBy', actor.name)]),
          ...whyNotTheSameEmail(confirmedBy, actor, `${one === last ? 'has its last answer' : 'was confirmed'} in ${file}`),
          ...(confirmedAt === answer.recordedAt ? [] : [another('confirmedAt', answer.recordedAt)]),
        ];
      }),
    );
  }
  // Nobody can tell who did it, and why is said apart.
  if (stops !== undefined) return [];
  return [
    // If not, it is already said that it has another status than its last answer.
    ...(status === 'confirmed' && last.answer.status === 'confirmed' ? [{ is: 'is confirmed, and none of its answers confirmed it', mend: 'put the claim and its records back from git as they were', notByGit: true as const }] : []),
    ...(confirmedBy === undefined && confirmedAt === undefined ? [] : [{ is: 'says who confirmed it or when, and none of its answers confirmed it', mend: 'take confirmedBy and confirmedAt out', takesOut: true as const }]),
  ];
}

/** No answer stores an e-mail, so one that is only in the claim or only in the record was put there by hand. It is not repeated. */
function whyNotTheSameEmail(confirmedBy: Actor | undefined, { email }: Actor, hasIt: string): Difference[] {
  if (confirmedBy === undefined || confirmedBy.email === email) return [];
  return confirmedBy.email === undefined
    ? [emailInRecord(hasIt)]
    : [{ is: 'has an email in its confirmedBy, and only names are stored', mend: 'take that email out', notByGit: true }];
}

/** The same for the answers that let go of ties, back to the one that confirmed the claim. Nothing in the claim has their author. */
function whyAnEmailInWhatLetGo(last: RecordedAnswer, { answers: [, ...before] }: AnswersBack): Difference[] {
  const hasIt = ({ actor, answer }: RecordedAnswer): boolean => answer.op === 'unlink' && actor.email !== undefined;
  return [
    ...(hasIt(last) ? [emailInRecord(`has its last answer in ${last.file}`)] : []),
    ...before.flatMap((its) => (its.every(hasIt) ? its.slice(0, 1).map(({ file }) => emailInRecord(`has an answer in ${file}`)) : [])),
  ];
}

function emailInRecord(hasIt: string): Difference {
  return { is: `${hasIt}, whose actor has an email, and only names are stored`, mend: 'take that email out of that file', notByGit: true };
}

function whyNotTiedAsRecorded(claim: Claim, records: readonly RecordedTies[], letGo: LetGoNow = 'can'): Difference[] {
  const reasons: Difference[] = [];
  const code = whyNotTiedSo(claim.anchors, records.flatMap(({ file, anchors }) => anchors.map((tie) => ({ file, tie }))));
  const tests = whyNotTiedSo(claim.tests ?? [], records.flatMap(({ file, tests: ties }) => ties.map((tie) => ({ file, tie }))));
  reasons.push(...code.reasons, ...tests.reasons);
  const inNone = [...code.inNone, ...tests.inNone];
  if (inNone.length > 0) {
    reasons.push({
      is: `is tied to ${inNone.join('; ')}, and no change record that can be read says so`,
      mend: `put back the one that is missing, for example from git but not over another file${{
        can: `, or let go of those ties with ${inlineCommand('ctxdoc unlink')}`,
        'once-code-is-read': `, or, once all of the code of the claim can be read, let go of those ties with ${inlineCommand('ctxdoc unlink')}`,
        'check-says': `. If it cannot be, ${inlineCommand('ctxdoc check')} says what to do`,
      }[letGo]}`,
      notByGit: true,
    });
  }
  return reasons;
}

/** The same for its ties of one kind. Those whose target is in no record are given apart, to be said all at once. */
function whyNotTiedSo<T extends { target: string }>(
  ties: readonly T[],
  recorded: readonly { file: string; tie: T }[],
): { reasons: Difference[]; inNone: string[] } {
  const reasons: Difference[] = [];
  const inNone: string[] = [];
  const targets = ties.map(({ target }) => target);
  for (const target of new Set(targets)) {
    if (targets.indexOf(target) !== targets.lastIndexOf(target)) {
      reasons.push({ is: `is tied more than once to ${target}`, mend: 'leave only one of those ties' });
    }
    const its = recorded.filter(({ tie }) => tie.target === target);
    const last = its.at(-1);
    if (last === undefined) {
      inNone.push(target);
      continue;
    }
    // Two branches can tie the same code, each with its value, so any of its records is good.
    for (const tie of ties) {
      if (tie.target !== target || its.some((one) => same(one.tie, tie))) continue;
      const [now, before] = [fieldsOf(tie), fieldsOf(last.tie)];
      for (const field of new Set([...before.keys(), ...now.keys()])) {
        if (now.get(field) === before.get(field)) continue;
        const value = before.get(field);
        const is = `is tied to ${target} with another ${field} than ${last.file}`;
        reasons.push(value === undefined ? { is, mend: `take its ${field} out`, takesOut: true } : { is, mend: `put back "${value}"` });
      }
    }
  }
  return { reasons, inNone };
}

function fieldsOf(tie: object): Map<string, string> {
  return new Map(Object.entries(tie).map(([field, value]) => [field, String(value)]));
}

/** Both were read with the schema, which leaves the fields of each object in one order. */
function same(one: unknown, other: unknown): boolean {
  return JSON.stringify(one) === JSON.stringify(other);
}
