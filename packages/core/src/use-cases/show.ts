import type { Capability } from '../model/schemas.js';
import type { Anchoring } from '../ports/anchoring.js';
import type { Store } from '../ports/store.js';
import { readCapability, readListedCapability } from './capabilities.js';
import { retiredBy } from './as-recorded.js';
import { readWithRecords, type Recorded } from './lint.js';
import { notesOf, type ShownNote } from './notes.js';
import { isShownRetired, shownClaims, type ShownClaim, type ShownStatus } from './shown.js';

export interface ShowContext {
  store: Store;
  /** Without it the code is not looked at, and no claim that is tied to code is checked. */
  anchoring?: Anchoring;
}

/** A capability with what is shown of each of its claims. */
export interface ShownCapability extends Omit<Capability, 'claims'> {
  claims: ShownClaim[];
  retiredCount?: number;
  notes?: ShownNote[];
}

export interface CapabilitySummary {
  id: string;
  title: string;
  /** How many are shown with each status. */
  claims: Record<ShownStatus, number>;
}

export async function showCapability(context: ShowContext, id: string): Promise<ShownCapability> {
  const [shown] = await shownIn(context, async () => [await readCapability(context.store, id)], true);
  if (shown === undefined) throw new Error('what was read is not shown');
  const claims = shown.claims.filter(({ status }) => status !== 'retired');
  const retiredCount = shown.claims.length - claims.length;
  return { ...shown, claims, ...(retiredCount > 0 && { retiredCount }) };
}

export async function showRetired({ store }: ShowContext, id: string): Promise<{ id: string; title: string; claims: RetiredClaim[] }> {
  const { found, recorded } = await readWithRecords(store, () => readCapability(store, id), (capability) => [capability]);
  const claims = found.claims.filter((claim) => isShownRetired(claim, recorded)).map((claim): RetiredClaim => {
    const retired = retiredBy(claim, recorded.byClaim.get(claim.id), recorded.people);
    if (retired === undefined) return { id: claim.id, text: claim.text };
    const { actor, answer } = retired;
    return {
      id: claim.id, text: claim.text, retiredBy: actor.name, recordedAt: answer.recordedAt, why: answer.why,
      ...(answer.text !== claim.text && { retiredText: answer.text }),
    };
  });
  return { id: found.id, title: found.title, claims };
}

interface RetiredClaim {
  id: string;
  text: string;
  /** Absent when no retirement record counts. */
  retiredBy?: string;
  recordedAt?: string;
  why?: string;
  retiredText?: string;
}

export async function listCapabilities(context: ShowContext): Promise<CapabilitySummary[]> {
  return (await shownIn(context, () => everyCapability(context.store))).map(({ id, title, claims }) => {
    const counts: CapabilitySummary['claims'] = { proposed: 0, inferred: 0, confirmed: 0, 'in-doubt': 0, 'not-checked': 0, retired: 0 };
    for (const { status } of claims) counts[status] += 1;
    return { id, title, claims: counts };
  });
}

export async function everyCapability(store: Store): Promise<Capability[]> {
  const capabilities: Capability[] = [];
  for (const id of await store.list('capability')) capabilities.push(await readListedCapability(store, id));
  return capabilities;
}

/** What is shown of the capabilities that `read` gives. It may be called twice: see readWithRecords. */
export async function shownIn({ store, anchoring }: ShowContext, read: () => Promise<Capability[]>, includeNotes = false, select?: (capabilities: Capability[], recorded: Recorded) => Promise<Capability[]>): Promise<ShownCapability[]> {
  const { found, recorded } = await readWithRecords(store, read, (capabilities) => capabilities);
  const capabilities = select === undefined ? found : await select(found, recorded);
  const shown = await shownClaims(capabilities.flatMap(({ id, claims }) => claims.map((claim) => ({ claim, capability: id }))), recorded, anchoring);
  let next = 0;
  const notes = includeNotes ? notesOf(recorded.records) : [];
  return capabilities.map((capability) => {
    const itsNotes = notes.filter((note) => note.capability === capability.id);
    return { ...capability, claims: shown.slice(next, (next += capability.claims.length)), ...(itsNotes.length > 0 && { notes: itsNotes }) };
  });
}
