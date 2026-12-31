import type { Capability } from '../model/schemas.js';
import type { Anchoring } from '../ports/anchoring.js';
import type { Store } from '../ports/store.js';
import { readCapability, readListedCapability } from './capabilities.js';
import { readWithRecords } from './lint.js';
import { notesOf, type ShownNote } from './notes.js';
import { shownClaims, type ShownClaim, type ShownStatus } from './shown.js';

export interface ShowContext {
  store: Store;
  /** Without it the code is not looked at, and no claim that is tied to code is checked. */
  anchoring?: Anchoring;
}

/** A capability with what is shown of each of its claims. */
export interface ShownCapability extends Omit<Capability, 'claims'> {
  claims: ShownClaim[];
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
  return shown;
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
export async function shownIn({ store, anchoring }: ShowContext, read: () => Promise<Capability[]>, includeNotes = false): Promise<ShownCapability[]> {
  const { found: capabilities, recorded } = await readWithRecords(store, read, (found) => found);
  const shown = await shownClaims(capabilities.flatMap(({ claims }) => claims), recorded, anchoring);
  let next = 0;
  const notes = includeNotes ? notesOf(recorded.records) : [];
  return capabilities.map((capability) => {
    const itsNotes = notes.filter((note) => note.capability === capability.id);
    return { ...capability, claims: shown.slice(next, (next += capability.claims.length)), ...(itsNotes.length > 0 && { notes: itsNotes }) };
  });
}
