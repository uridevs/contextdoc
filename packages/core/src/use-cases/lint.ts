import type { Capability, ChangeRecord } from '../model/schemas.js';
import { parseDocument } from '../model/serialize.js';
import { SETTINGS_ID, documentPath, type Store } from '../ports/store.js';

export interface LintProblem {
  /** The document, as a path inside the store: capabilities/order-pricing.yaml. */
  file: string;
  problem: string;
}

// Checks every document against its schema, then what no single schema can see.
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

  const changes: { file: string; record: ChangeRecord }[] = [];
  for (const id of await store.list('change')) {
    const file = documentPath('change', id);
    const read = parseDocument('changeRecord', (await store.read('change', id)) ?? '');
    if (read.ok) changes.push({ file, record: read.value });
    else read.problems.forEach((problem) => { report(file, problem); });
  }

  const capabilities: { id: string; file: string; capability: Capability }[] = [];
  for (const id of await store.list('capability')) {
    const file = documentPath('capability', id);
    const read = parseDocument('capability', (await store.read('capability', id)) ?? '');
    if (read.ok) capabilities.push({ id, file, capability: read.value });
    else read.problems.forEach((problem) => { report(file, problem); });
  }

  const changeFiles = new Map<string, string>();
  for (const { file, record } of changes) {
    const first = changeFiles.get(record.id);
    if (first === undefined) changeFiles.set(record.id, file);
    else report(file, `change id ${record.id} is also used in ${first}`);
  }

  const claimFiles = new Map<string, string>();
  for (const { id, file, capability } of capabilities) {
    if (capability.id !== id) {
      report(file, `id ${capability.id} is not the file name ${id}`);
    }
    for (const claim of capability.claims) {
      const first = claimFiles.get(claim.id);
      if (first === undefined) claimFiles.set(claim.id, file);
      else report(file, `claim id ${claim.id} is also used in ${first}`);
      if (claim.sources.length === 0) {
        report(file, `claim ${claim.id} has no source`);
      }
      if (!changeFiles.has(claim.provenance.changeId)) {
        report(file, `claim ${claim.id} refers to change ${claim.provenance.changeId}, which has no change record`);
      }
    }
  }
  return problems;
}
