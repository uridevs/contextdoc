import type { Claim } from '../model/schemas.js';
import { correctionsLeftBehind, type KeptRecord } from './as-recorded.js';
import type { Recorded } from './lint.js';
import { wasEverAdded } from './people.js';

export interface CorrectionBefore {
  file: string;
  name: string;
  recordedAt: string;
  text: string;
  everAdded: boolean;
}

/** What a question shows, and the full records it checks again after a yes. In the order of after, not of the clocks or files. */
export function correctionsBefore(claim: Claim, { byClaim, people, records }: Recorded): { corrections?: CorrectionBefore[]; correctionRecords?: KeptRecord[] } {
  const its = byClaim.get(claim.id);
  const left = correctionsLeftBehind(claim, its);
  if (left.length === 0 || its === undefined) return {};
  const pending = new Map(left.map((one) => [one.file, one]));
  const answers = new Map(its.answers.map((one) => [one.change, one]));
  const seen = new Set<string>();
  const ordered = left.flatMap((first) => {
    const path = [];
    for (let one = answers.get(first.answer.after ?? ''); one !== undefined && !seen.has(one.change); one = answers.get(one.answer.after ?? '')) {
      seen.add(one.change);
      path.push(one);
    }
    return [...path.reverse(), first].flatMap(({ file }) => {
      const one = pending.get(file);
      if (one === undefined) return [];
      pending.delete(file);
      return [one];
    });
  });
  const files = new Set(ordered.map(({ file }) => file));
  return {
    corrections: ordered.map(({ file, actor: { name }, answer: { recordedAt, text } }) => ({ file, name, recordedAt, text, everAdded: wasEverAdded(people, name) })),
    correctionRecords: records.filter(({ file }) => files.has(file)),
  };
}
