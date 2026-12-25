import * as z from 'zod';
import { changeId, claimId, type Capability } from '../model/schemas.js';
import { parseDocument, parseYaml } from '../model/serialize.js';
import { newerFormat } from '../model/validate.js';
import { SETTINGS_ID, documentPath, type Store } from '../ports/store.js';

export interface LintProblem {
  /** The document, as a path inside the store: capabilities/order-pricing.yaml. */
  file: string;
  problem: string;
}

// Checks every document against its schema, then what no single schema can see.
// A file that fails its schema still counts for the checks across files, with what can be read of it.
// Problems come in file order, and a duplicate is reported where it appears the second time.
export async function lintStore(store: Store): Promise<LintProblem[]> {
  const problems: LintProblem[] = [];
  const report = (file: string, problem: string): void => {
    problems.push({ file, problem });
  };

  const settingsFile = documentPath('settings', SETTINGS_ID);
  const settings = await store.read('settings', SETTINGS_ID);
  if (settings === undefined) {
    report(settingsFile, 'missing');
  } else {
    const read = parseDocument('settings', settings);
    if (!read.ok) read.problems.forEach((problem) => { report(settingsFile, problem); });
  }

  const changes: { file: string; id: string }[] = [];
  for (const id of await store.list('change')) {
    const file = documentPath('change', id);
    const read = parseDocument('changeRecord', (await store.read('change', id)) ?? '');
    if (read.ok) {
      changes.push({ file, id: read.value.id });
    } else {
      read.problems.forEach((problem) => { report(file, problem); });
      const idInName = changeId.safeParse(id.slice('YYYY-MM-DD-'.length));
      if (idInName.success) changes.push({ file, id: idInName.data });
    }
  }

  const capabilities: { id: string; file: string; capability?: Capability; claims: CheckedClaim[] }[] = [];
  for (const id of await store.list('capability')) {
    const file = documentPath('capability', id);
    const text = (await store.read('capability', id)) ?? '';
    const read = parseDocument('capability', text);
    if (read.ok) {
      capabilities.push({ id, file, capability: read.value, claims: read.value.claims });
    } else {
      read.problems.forEach((problem) => { report(file, problem); });
      capabilities.push({ id, file, claims: readableClaims(text) });
    }
  }

  const changeFiles = new Map<string, string>();
  for (const { file, id } of changes) {
    const first = changeFiles.get(id);
    if (first === undefined) changeFiles.set(id, file);
    else report(file, `change id ${id} is also used in ${first}`);
  }

  const claimFiles = new Map<string, string>();
  for (const { id, file, capability, claims } of capabilities) {
    if (capability !== undefined && capability.id !== id) {
      report(file, `id ${capability.id} is not the file name ${id}`);
    }
    for (const claim of claims) {
      const first = claimFiles.get(claim.id);
      if (first === undefined) claimFiles.set(claim.id, file);
      else report(file, `claim id ${claim.id} is also used in ${first}`);
      if (claim.sources?.length === 0) {
        report(file, `claim ${claim.id} has no source`);
      }
      if (claim.provenance !== undefined && !changeFiles.has(claim.provenance.changeId)) {
        report(file, `claim ${claim.id} refers to change ${claim.provenance.changeId}, which has no change record`);
      }
    }
  }
  return problems;
}

/** What the checks need of a claim. Only its id is sure to be there when its file fails the schema. */
interface CheckedClaim {
  id: string;
  sources?: readonly unknown[] | undefined;
  provenance?: { changeId: string } | undefined;
}

const readableClaim = z.object({
  id: claimId,
  sources: z.array(z.unknown()).optional().catch(undefined),
  provenance: z.object({ changeId }).optional().catch(undefined),
});

// The claims that can still be told apart in a capability that fails its schema. None are read
// from a newer format: its fields may mean other things.
function readableClaims(text: string): CheckedClaim[] {
  const yaml = parseYaml(text);
  if (!yaml.ok || newerFormat(yaml.value) !== undefined) return [];
  const capability = z.object({ claims: z.array(z.unknown()) }).safeParse(yaml.value);
  if (!capability.success) return [];
  return capability.data.claims.flatMap((claim) => {
    const read = readableClaim.safeParse(claim);
    return read.success ? [read.data] : [];
  });
}
