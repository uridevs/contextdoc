import type { Actor, Anchor, ChangeRecord, Claim, DeltaOp, TestRef } from '../model/schemas.js';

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
  answer: Extract<DeltaOp, { op: 'confirm' }>;
}

/** What the change records say of one claim. */
export interface ClaimRecords {
  /**
   * The claim as it was when a record brought it. None when that record is not there, and more than one
   * only when the record is in several files with wrong names, and nobody knows which one is good.
   */
  added: { file: string; change: string; claim: Claim }[];
  /** The ties that each record of link made, in the order of the files. */
  linked: RecordedTies[];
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
    if (record.status === 'discarded') continue;
    for (const operation of record.delta) {
      switch (operation.op) {
        case 'add': {
          const { added } = of(operation.claim.id);
          if (added.every(({ change }) => change === record.id)) added.push({ file, change: record.id, claim: operation.claim });
          break;
        }
        case 'link':
          of(operation.claim).linked.push({ file, anchors: operation.anchors ?? [], tests: operation.tests ?? [] });
          break;
        case 'confirm':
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

/**
 * Why a claim is not what its records say (ADR-0024, "Every answer has its record"), each reason with
 * what to do, to be read after the id of the claim. None when it is, as far as the records that are
 * there can tell: one that is missing is said apart. This is the only place that decides it.
 * A claim is what its last answer left or, when nobody has answered, what the record that brought it did, with the
 * ties that link added. What no answer changes is always the one of the record that brought it.
 */
export function whyNotAsRecorded(claim: Claim, its: ClaimRecords = { added: [], linked: [], answers: [] }): string[] {
  const { added, linked } = its;
  // The ties count of all of them: when they are made one, that one has the ties of each.
  const ties = [...added.map(({ file, claim: { anchors, tests = [] } }) => ({ file, anchors, tests })), ...linked];
  if (claim.answeredIn === undefined) {
    return [
      ...fewestOf(added.map((one) => [...whyNotTheSame(claim, one, ['text', 'kind', 'audience', 'status']), ...whyNotTheSameLists(claim, one), ...whyAnotherWroteIt(claim, one)])),
      ...whyConfirmedByNobody(claim, added),
      ...whyNotTiedAsRecorded(claim, ties),
    ];
  }
  const brought = fewestOf(added.map((one) => [...whyNotTheSame(claim, one, ['kind', 'audience']), ...whyNotTheSameLists(claim, one), ...whyAnotherWroteIt(claim, one)]));
  // With no answer to compare with, the rest nobody knows, and why there is none is said apart.
  return [...fewestOf(lastAnswersOf(claim, its).map((last) => whyNotAsAnswered(claim, last, ties))), ...brought];
}

/** When a record is there several times, a claim that is what one of them says is good. */
function fewestOf([first = [], ...others]: readonly string[][]): string[] {
  return others.reduce((least, reasons) => (reasons.length < least.length ? reasons : least), first);
}

type Brought = ClaimRecords['added'][number];

function whyNotTheSame(claim: Claim, { file, claim: before }: Brought, fields: readonly ('text' | 'kind' | 'audience' | 'status')[]): string[] {
  return fields
    .filter((field) => claim[field] !== before[field])
    .map((field) => `has another ${field} than ${file}, which brought it: put back "${before[field]}"`);
}

function whyNotTheSameLists(claim: Claim, { file, claim: before }: Brought): string[] {
  return (['alternatives', 'sources'] as const)
    .filter((field) => !same(claim[field] ?? [], before[field] ?? []))
    .map((field) => `has other ${field} than ${file}, which brought it: put back those of that record`);
}

/** Who wrote it is not repeated. An e-mail, which only an older version stored, does not count: it may be taken out by hand of either. */
function whyAnotherWroteIt({ provenance: { recordedBy, recordedAt } }: Claim, { file, claim: { provenance: before } }: Brought): string[] {
  const { type, name, model } = before.recordedBy;
  const isTheSame = recordedBy.type === type && recordedBy.name === name && recordedBy.model === model;
  return [
    ...(isTheSame ? [] : [`has another recordedBy than ${file}, which brought it: put back the type, the name and the model of that record`]),
    ...(recordedAt === before.recordedAt ? [] : [`has another recordedAt than ${file}, which brought it: put back "${before.recordedAt}"`]),
  ];
}

/** Only an answer confirms a claim, whatever is written in the claim or in the record that brought it. */
function whyConfirmedByNobody({ status, provenance: { confirmedBy, confirmedAt } }: Claim, added: readonly Brought[]): string[] {
  const reasons: string[] = [];
  // If not, it is already said that it has another status than the one it was brought with.
  if (status === 'confirmed' && added.every(({ claim }) => claim.status === 'confirmed')) {
    reasons.push('is confirmed, and names no answer: put back "inferred" as its status');
  }
  if (confirmedBy !== undefined || confirmedAt !== undefined) {
    reasons.push('says who confirmed it or when, and names no answer: take confirmedBy and confirmedAt out');
  }
  return reasons;
}

function whyNotAsAnswered(claim: Claim, { file, actor, answer }: RecordedAnswer, others: readonly RecordedTies[]): string[] {
  const { confirmedBy, confirmedAt } = claim.provenance;
  const its = { file, anchors: answer.anchors, tests: answer.tests ?? [] };
  const isNotIn = (ties: readonly { target: string }[]) => ({ target }: { target: string }): boolean => ties.every((tie) => tie.target !== target);
  const letGo = [...its.anchors.filter(isNotIn(claim.anchors)), ...its.tests.filter(isNotIn(claim.tests ?? []))];
  // An older record has the value of before, which is not good any more for what the answer has.
  const later = others.map((one) => ({ file: one.file, anchors: one.anchors.filter(isNotIn(its.anchors)), tests: one.tests.filter(isNotIn(its.tests)) }));
  const another = (field: string, value: string): string => `has another ${field} than ${file}, its last answer: put back "${value}"`;
  return [
    ...(claim.text === answer.text ? [] : [another('text', answer.text)]),
    ...(claim.status === answer.status ? [] : [another('status', answer.status)]),
    ...(confirmedBy?.name === actor.name ? [] : [another('confirmedBy', actor.name)]),
    ...whyNotTheSameEmail(confirmedBy, actor, file),
    ...(confirmedAt === answer.recordedAt ? [] : [another('confirmedAt', answer.recordedAt)]),
    ...letGo.map(({ target }) => `is not tied to ${target}, and ${file}, its last answer, has that tie: put it back as it is there`),
    ...whyNotTiedAsRecorded(claim, [its, ...later]),
  ];
}

/** No answer stores an e-mail, so one that is only in the claim or only in the record was put there by hand. It is not repeated. */
function whyNotTheSameEmail(confirmedBy: Actor | undefined, { email }: Actor, file: string): string[] {
  if (confirmedBy === undefined || confirmedBy.email === email) return [];
  return confirmedBy.email === undefined
    ? [`has its last answer in ${file}, whose actor has an email, and only names are stored: take that email out of that file`]
    : ['has an email in its confirmedBy, and only names are stored: take that email out'];
}

function whyNotTiedAsRecorded(claim: Claim, records: readonly RecordedTies[]): string[] {
  const reasons: string[] = [];
  const code = whyNotTiedSo(claim.anchors, records.flatMap(({ file, anchors }) => anchors.map((tie) => ({ file, tie }))));
  const tests = whyNotTiedSo(claim.tests ?? [], records.flatMap(({ file, tests: ties }) => ties.map((tie) => ({ file, tie }))));
  reasons.push(...code.reasons, ...tests.reasons);
  const inNone = [...code.inNone, ...tests.inNone];
  if (inNone.length > 0) {
    reasons.push(
      `is tied to ${inNone.join('; ')}, and no change record that can be read says so: ` +
        'put back the one that is missing, for example from git but not over another file, or take those ties out and make them again with ctxdoc link',
    );
  }
  return reasons;
}

/** The same for its ties of one kind. Those whose target is in no record are given apart, to be said all at once. */
function whyNotTiedSo<T extends { target: string }>(
  ties: readonly T[],
  recorded: readonly { file: string; tie: T }[],
): { reasons: string[]; inNone: string[] } {
  const reasons: string[] = [];
  const inNone: string[] = [];
  const targets = ties.map(({ target }) => target);
  for (const target of new Set(targets)) {
    if (targets.indexOf(target) !== targets.lastIndexOf(target)) {
      reasons.push(`is tied more than once to ${target}: leave only one of those ties`);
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
        reasons.push(
          `is tied to ${target} with another ${field} than ${last.file}: ${value === undefined ? `take its ${field} out` : `put back "${value}"`}`,
        );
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
