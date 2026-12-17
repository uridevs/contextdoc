import type { Capability, Claim } from '../model/schemas.js';
import { parseDocument, serializeDocument } from '../model/serialize.js';
import { validateModel } from '../model/validate.js';
import { SETTINGS_ID, documentPath, type Store } from '../ports/store.js';
import { CommandError } from './command-error.js';

export async function initStore(store: Store, input: { project: string }): Promise<void> {
  if ((await store.read('settings', SETTINGS_ID)) !== undefined) {
    throw new CommandError(`a ContextDoc store already exists here (${documentPath('settings', SETTINGS_ID)})`);
  }
  await store.write('settings', SETTINGS_ID, serializeDocument('settings', { contextdoc: 1, project: input.project }));
}

export type NewCapability = Pick<Capability, 'id' | 'title' | 'summary' | 'owners' | 'paths'>;

export async function addCapability(store: Store, input: NewCapability): Promise<Capability> {
  const checked = validateModel('capability', { contextdoc: 1, ...input, claims: [] });
  if (!checked.ok) {
    throw new CommandError('the capability is not valid', checked.problems);
  }
  const capability = checked.value;
  if ((await store.read('capability', capability.id)) !== undefined) {
    throw new CommandError(
      `capability ${capability.id} already exists (${documentPath('capability', capability.id)})`,
    );
  }
  await store.write('capability', capability.id, serializeDocument('capability', capability));
  return capability;
}

export async function readCapability(store: Store, id: string): Promise<Capability> {
  const path = documentPath('capability', id);
  const text = await store.read('capability', id);
  if (text === undefined) {
    throw new CommandError(`capability ${id} does not exist (${path})`);
  }
  const read = parseDocument('capability', text);
  if (!read.ok) {
    throw new CommandError(`${path} cannot be read`, read.problems);
  }
  return read.value;
}

export interface CapabilitySummary {
  id: string;
  title: string;
  claims: Record<Claim['status'], number>;
}

export async function listCapabilities(store: Store): Promise<CapabilitySummary[]> {
  const summaries: CapabilitySummary[] = [];
  for (const id of await store.list('capability')) {
    const capability = await readCapability(store, id);
    const claims: Record<Claim['status'], number> = { proposed: 0, inferred: 0, confirmed: 0, 'in-doubt': 0, retired: 0 };
    for (const claim of capability.claims) {
      claims[claim.status] += 1;
    }
    summaries.push({ id: capability.id, title: capability.title, claims });
  }
  return summaries;
}
