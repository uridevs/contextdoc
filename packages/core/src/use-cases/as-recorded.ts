import type { Anchor, ChangeRecord, Claim, TestRef } from '../model/schemas.js';

/** A change record that counts, with the file that it is in. */
export interface KeptRecord {
  file: string;
  record: ChangeRecord;
}

/** What the change records say of one claim. */
export interface ClaimRecords {
  /**
   * The claim as it was when a record brought it. None when that record is not there, and more than one
   * only when the record is in several files with wrong names, and nobody knows which one is good.
   */
  added: { file: string; change: string; claim: Claim }[];
  /** The ties that each record of link made, in the order of the files. */
  linked: { file: string; anchors: readonly Anchor[]; tests: readonly TestRef[] }[];
}

/** What the records say, claim by claim. A record that was discarded brings nothing. */
export function recordsByClaim(records: readonly KeptRecord[]): Map<string, ClaimRecords> {
  const byClaim = new Map<string, ClaimRecords>();
  const of = (claim: string): ClaimRecords => {
    const its = byClaim.get(claim) ?? { added: [], linked: [] };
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
      }
    }
  }
  return byClaim;
}

/**
 * Why a claim is not what its records say (ADR-0024, "Every answer has its record"), each reason with
 * what to do, to be read after the id of the claim. None when it is, as far as the records that are
 * there can tell: one that is missing is said apart. This is the only place that decides it.
 */
export function whyNotAsRecorded(claim: Claim, { added, linked }: ClaimRecords = { added: [], linked: [] }): string[] {
  const [first = [], ...others] = added.map((one) => whyNotBroughtSo(claim, one));
  const fewest = others.reduce((least, reasons) => (reasons.length < least.length ? reasons : least), first);
  // The ties count of all of them: when they are made one, that one has the ties of each.
  const ties = added.map(({ file, claim: { anchors, tests = [] } }) => ({ file, anchors, tests }));
  return [...fewest, ...whyNotTiedAsRecorded(claim, [...ties, ...linked])];
}

function whyNotBroughtSo(claim: Claim, { file, claim: before }: ClaimRecords['added'][number]): string[] {
  const reasons: string[] = [];
  for (const field of ['text', 'kind', 'audience', 'status'] as const) {
    if (claim[field] !== before[field]) reasons.push(`has another ${field} than ${file}, which brought it: put back "${before[field]}"`);
  }
  for (const field of ['alternatives', 'sources'] as const) {
    if (!same(claim[field] ?? [], before[field] ?? [])) {
      reasons.push(`has other ${field} than ${file}, which brought it: put back those of that record`);
    }
  }
  return reasons;
}

function whyNotTiedAsRecorded(claim: Claim, records: ClaimRecords['linked']): string[] {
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
