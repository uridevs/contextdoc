import type { DeltaOp } from '../model/schemas.js';
import { sortIds } from '../ports/store.js';

// The records that are lost for ever (ADR-0024): an answer about a claim and a change of the list store them in the same way.
// Which of those records count is not the same: a claim has one line of answers, and the list has all its branches.

/** As the operation keeps them. */
export function storedAsLost(lost: readonly { change: string }[]): { lost?: string[] } {
  return lost.length > 0 ? { lost: sortIds(new Set(lost.map(({ change }) => change))) } : {};
}

/** The ones that an operation says that are lost. */
export function lostIn(operation: DeltaOp): readonly string[] {
  return 'lost' in operation ? (operation.lost ?? []) : [];
}
