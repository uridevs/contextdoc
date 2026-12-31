import { parseDocument, serializeDocument, type Anchor, type ChangeRecord, type Claim, type Store, type TestRef } from '../../src/index.js';

/** An answer that reaffirms a claim, as nobody asked for it: only what the records say of one is looked at. */
export interface ReaffirmByHand {
  capability: string;
  claim: string;
  /** The id of its change. */
  change: string;
  name: string;
  recordedAt: string;
  /** The value of a tie now. */
  valueOf: (tie: Anchor | TestRef) => string;
  /** The records that were not there. */
  lost?: readonly string[];
  /** Only the record is written, and not the claim. */
  half?: boolean;
}

/** Writes its record and the claim as it leaves it, and gives the file of the record. */
export async function reaffirmByHand(store: Store, { capability: id, claim: ofClaim, change, name, recordedAt, valueOf, lost, half }: ReaffirmByHand): Promise<string> {
  const read = parseDocument('capability', (await store.read('capability', id)) ?? '');
  const before = read.ok ? read.value.claims.find((one) => one.id === ofClaim) : undefined;
  if (!read.ok || before === undefined) throw new Error('there is no such claim');
  const anchors = before.anchors.map((tie) => ({ ...tie, fingerprint: valueOf(tie) }));
  const tests = before.tests?.map((tie) => ({ ...tie, fingerprint: valueOf(tie), acceptedIn: change }));
  const left = { status: 'confirmed', text: before.text, anchors, ...(tests !== undefined && { tests }) } as const;
  const record: ChangeRecord = {
    ...{ contextdoc: 1, id: change, origin: 'manual', actor: { type: 'human', name }, intent: `Reaffirm ${ofClaim} of ${id}.` },
    ...{ decisions: [], rules: [], refs: { commits: [] }, files: [], status: 'applied' },
    delta: [
      {
        ...{ op: 'reaffirm', claim: ofClaim, recordedAt },
        ...(before.answeredIn !== undefined && { after: before.answeredIn }),
        ...{ ...left, why: 'It is still the same.' },
        ...(lost !== undefined && { lost: [...lost] }),
      },
    ],
  };
  const file = `${recordedAt.slice(0, 10)}-${change}`;
  await store.write('change', file, serializeDocument('changeRecord', record));
  if (half !== true) {
    const claim: Claim = { ...before, ...left, answeredIn: change, provenance: { ...before.provenance, confirmedBy: { type: 'human', name }, confirmedAt: recordedAt } };
    await store.write('capability', id, serializeDocument('capability', { ...read.value, claims: read.value.claims.map((one) => (one === before ? claim : one)) }));
  }
  return `changes/${file}.yaml`;
}
