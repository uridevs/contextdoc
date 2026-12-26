import { capabilityId, type Capability, type Claim } from '../model/schemas.js';
import { parseDocument, serializeDocument } from '../model/serialize.js';
import { problemsOfNewTexts } from '../model/texts.js';
import { validateModel } from '../model/validate.js';
import { InvalidStoreIdError, SETTINGS_ID, assertStoreId, documentPath, type Store } from '../ports/store.js';
import { holdsEmail } from './author.js';
import { CommandError } from './command-error.js';

export async function initStore(store: Store, input: { project: string }): Promise<void> {
  // Before the store is asked for anything: a refused project leaves no new folder.
  const problems = problemsOfNewTexts({ project: input.project });
  if (problems.length > 0) {
    throw new CommandError('the store was not created, because its project takes the name of the folder', problems);
  }
  await store.exclusively(async () => {
    if ((await store.read('settings', SETTINGS_ID)) !== undefined) {
      throw new CommandError(`a ContextDoc store already exists here (${documentPath('settings', SETTINGS_ID)})`);
    }
    await store.write('settings', SETTINGS_ID, serializeDocument('settings', { contextdoc: 1, project: input.project }));
  });
}

export type NewCapability = Pick<Capability, 'id' | 'title' | 'summary' | 'owners' | 'paths'>;

export async function addCapability(store: Store, input: NewCapability): Promise<Capability> {
  const checked = validateModel('capability', { contextdoc: 1, ...input, claims: [] });
  if (!checked.ok) {
    throw notValid(checked.problems);
  }
  const capability = checked.value;
  assertCapabilityId(capability.id);
  // Only here, and not in the schema: a store that already has an e-mail or a text of several lines is still read.
  const withEmail = capability.owners.flatMap((owner, index) =>
    holdsEmail(owner) ? [`owners[${String(index)}]: must be a name or a team such as @acme/payments, and not an e-mail`] : [],
  );
  const { title, summary, owners, paths } = capability;
  const problems = [...problemsOfNewTexts({ title, summary, owners, paths }), ...withEmail];
  if (problems.length > 0) {
    throw notValid(problems);
  }
  await store.exclusively(async () => {
    await assertNoneLeftOut(store);
    if ((await store.read('capability', capability.id)) !== undefined) {
      throw new CommandError(
        `capability ${capability.id} already exists (${documentPath('capability', capability.id)})`,
      );
    }
    await store.write('capability', capability.id, serializeDocument('capability', capability));
  });
  return capability;
}

/** Reads the capability a person named. */
export async function readCapability(store: Store, id: string): Promise<Capability> {
  assertCapabilityId(id);
  await assertNoneLeftOut(store);
  return readListedCapability(store, id);
}

/**
 * Listing is what refuses a store with a capability that would be left out. Without it, a command
 * that names one capability could write a second file beside that one, or over a symbolic link.
 */
async function assertNoneLeftOut(store: Store): Promise<void> {
  await store.list('capability');
}

/** Reads a capability by an id the store listed, which is the name of a file whatever its form. */
export async function readListedCapability(store: Store, id: string): Promise<Capability> {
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

/** Every command refuses an invalid id with the same words, whichever rule it breaks. */
export function assertCapabilityId(id: string): void {
  const checked = capabilityId.safeParse(id);
  if (!checked.success) {
    throw notValid(checked.error.issues.map((issue) => `id: ${issue.message}`));
  }
  try {
    assertStoreId('capability', id);
  } catch (error) {
    // The store takes every kebab-case slug but con, nul and the like.
    if (error instanceof InvalidStoreIdError) {
      throw notValid(['id: must not be a name Windows reserves for a device']);
    }
    throw error;
  }
}

function notValid(problems: readonly string[]): CommandError {
  return new CommandError('the capability is not valid', problems);
}

export interface CapabilitySummary {
  id: string;
  title: string;
  claims: Record<Claim['status'], number>;
}

export async function listCapabilities(store: Store): Promise<CapabilitySummary[]> {
  const summaries: CapabilitySummary[] = [];
  for (const id of await store.list('capability')) {
    const capability = await readListedCapability(store, id);
    const claims: Record<Claim['status'], number> = { proposed: 0, inferred: 0, confirmed: 0, 'in-doubt': 0, retired: 0 };
    for (const claim of capability.claims) {
      claims[claim.status] += 1;
    }
    summaries.push({ id: capability.id, title: capability.title, claims });
  }
  return summaries;
}
