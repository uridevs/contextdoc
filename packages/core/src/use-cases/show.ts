import type { Capability } from '../model/schemas.js';
import type { Anchoring } from '../ports/anchoring.js';
import type { Store } from '../ports/store.js';
import { readCapability, readListedCapability } from './capabilities.js';
import { readRecorded } from './lint.js';
import { shownClaims, type ShownClaim, type ShownStatus } from './shown.js';

export interface ShowContext {
  store: Store;
  /** Without it the code is not looked at, and no claim that is tied to code is checked. */
  anchoring?: Anchoring;
}

/** A capability with what is shown of each of its claims. */
export interface ShownCapability extends Omit<Capability, 'claims'> {
  claims: ShownClaim[];
}

export interface CapabilitySummary {
  id: string;
  title: string;
  /** How many are shown with each status. */
  claims: Record<ShownStatus, number>;
}

export async function showCapability(context: ShowContext, id: string): Promise<ShownCapability> {
  const [shown] = await shownIn(context, [await readCapability(context.store, id)]);
  if (shown === undefined) throw new Error('what was read is not shown');
  return shown;
}

export async function listCapabilities(context: ShowContext): Promise<CapabilitySummary[]> {
  const capabilities: Capability[] = [];
  for (const id of await context.store.list('capability')) capabilities.push(await readListedCapability(context.store, id));
  return (await shownIn(context, capabilities)).map(({ id, title, claims }) => {
    const counts: CapabilitySummary['claims'] = { proposed: 0, inferred: 0, confirmed: 0, 'in-doubt': 0, 'not-checked': 0, retired: 0 };
    for (const { status } of claims) counts[status] += 1;
    return { id, title, claims: counts };
  });
}

/** The capabilities are read before this is called, and so before their records: see readRecorded. */
export async function shownIn({ store, anchoring }: ShowContext, capabilities: readonly Capability[]): Promise<ShownCapability[]> {
  const recorded = await readRecorded(store);
  const shown = await shownClaims(capabilities.flatMap(({ claims }) => claims), recorded, anchoring);
  let next = 0;
  return capabilities.map((capability) => ({ ...capability, claims: shown.slice(next, (next += capability.claims.length)) }));
}
