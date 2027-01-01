import type { AnswerOp, Capability, ChangeRecord, Claim } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import { documentPath, type Store } from '../ports/store.js';
import { afterItsRecord } from './link.js';

// What every answer about a claim stores: its record, and the claim as the answer leaves it (ADR-0024, "What is kept of an answer").

export interface SavedAnswer {
  claim: Claim;
  changeRecord: ChangeRecord;
  changeFile: string;
}

export interface AnswerToSave extends AnswerGiven {
  capability: Capability;
  /** The claim as it is in that capability. */
  before: Claim;
  /** As the answer leaves it. */
  claim: Claim;
}

export interface AnswerGiven {
  /** The id of the change. */
  change: string;
  /** As whom the person answered. */
  name: string;
  intent: string;
  operation: AnswerOp;
}

export function recordOfAnswer({ change, name, intent, operation }: AnswerGiven): ChangeRecord {
  return {
    contextdoc: 1,
    id: change,
    origin: 'manual',
    actor: { type: 'human', name },
    intent,
    decisions: [],
    rules: [],
    refs: { commits: [] },
    files: [],
    delta: [operation],
    status: 'applied',
  };
}

/** Both texts are ready before the first write, and the record goes first: if the second write fails, it is there to say it. */
export async function saveAnswer(store: Store, { capability, before, claim, ...given }: AnswerToSave): Promise<SavedAnswer> {
  const { change, operation } = given;
  const changeRecord = recordOfAnswer(given);
  const changeText = serializeDocument('changeRecord', changeRecord);
  const capabilityText = serializeDocument('capability', { ...capability, claims: capability.claims.map((one) => (one === before ? claim : one)) });
  // Change records are kept as <date>-<id>, the layout of docs/architecture.md.
  const changeName = `${operation.recordedAt.slice(0, 10)}-${change}`;
  await store.write('change', changeName, changeText);
  const changeFile = documentPath('change', changeName);
  await afterItsRecord(store.write('capability', capability.id, capabilityText), { claim: before.id, what: 'answer', changeFile, needsReview: claim.status === 'in-doubt' || operation.op === 'correct' });
  return { claim, changeRecord, changeFile };
}
