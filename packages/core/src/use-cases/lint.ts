import * as z from 'zod';
import { changeId, claimId, type Capability, type ChangeRecord, type Claim } from '../model/schemas.js';
import { parseDocument, parseYaml } from '../model/serialize.js';
import { newerFormat } from '../model/validate.js';
import { InvalidStoreIdError, SETTINGS_ID, assertStoreId, documentPath, storeLayout, type Store, type StoreFile } from '../ports/store.js';
import { recordsByClaim, whyNotAsRecorded, type KeptRecord } from './as-recorded.js';
import { CommandError } from './command-error.js';

export interface LintProblem {
  /** The document, as a path inside the store: capabilities/order-pricing.yaml. */
  file: string;
  problem: string;
}

/** A store as far as it can be read, for lint and for check, which name the same problems. */
export interface StoreReading {
  /** Each one with what to do. They come in file order, and a duplicate is reported where it appears the second time. */
  problems: LintProblem[];
  capabilities: Capability[];
  /** The files of the capabilities that could not be read, whose claims nobody can check. */
  notRead: string[];
}

export async function lintStore(store: Store): Promise<LintProblem[]> {
  return (await readWholeStore(store)).problems;
}

/**
 * Reads every document of a store, and says what is wrong in each one and what is missing between them
 * (ADR-0024, "What is missing, and what cannot be read"). It goes on past each problem and changes nothing.
 */
export async function readWholeStore(store: Store): Promise<StoreReading> {
  const first = await readOnce(store);
  if (first.problems.length === 0) return first;
  // Whoever only reads does not wait for a command that writes, and may look between its two writes: the
  // record is there and its claim is not yet. Only what a second look finds too is wrong.
  const again = await readOnce(store);
  const seen = new Set(first.problems.map(({ file, problem }) => `${file}\0${problem}`));
  return { ...again, problems: again.problems.filter(({ file, problem }) => seen.has(`${file}\0${problem}`)) };
}

type Report = (file: string, problem: string) => void;

// A file that fails its schema still counts for the checks across files, with what can be read of it.
async function readOnce(store: Store): Promise<StoreReading> {
  const problems: LintProblem[] = [];
  const report: Report = (file, problem) => {
    problems.push({ file, problem });
  };

  await checkSettings(store, report);
  const { records, changeFiles } = readRecords(await store.files('change'), report);
  const capabilities = readCapabilities(await store.files('capability'), report);

  const byId = new Map(records.map((kept) => [kept.record.id, kept]));
  const byClaim = recordsByClaim(records);
  const claimFiles = new Map<string, string>();
  for (const { file, claims } of capabilities) {
    for (const { id, sources, provenance, whole } of claims) {
      const first = claimFiles.get(id);
      if (first === undefined) claimFiles.set(id, file);
      else report(file, `claim id ${id} is also used in ${first}`);
      if (sources?.length === 0) {
        report(file, `claim ${id} has no source`);
      }
      if (provenance !== undefined && !changeFiles.has(provenance.changeId)) {
        report(file, `claim ${id} refers to change ${provenance.changeId}, which has no change record${howToPutBack(provenance)}`);
      }
      if (whole === undefined) continue;
      const its = byClaim.get(id);
      const why = whyNotBroughtBy(whole, byId.get(whole.provenance.changeId), its?.added?.claim.provenance.changeId);
      if (why !== undefined) report(file, `claim ${id} ${why}`);
      whyNotAsRecorded(whole, its).forEach((reason) => {
        report(file, `claim ${id} ${reason}`);
      });
    }
  }

  // A claim that is in no capability may be in one that cannot be read whole.
  const inDoubt = capabilities.filter(({ readWhole }) => !readWhole);
  const missing = [...byClaim].filter(([id]) => !claimFiles.has(id));
  if (missing.length > 0) {
    const ids = missing.map(([id]) => id).join(', ');
    inDoubt.forEach(({ file }) => {
      report(file, `may have these claims, which change records brought and are in no capability that can be read: ${ids}`);
    });
  }
  for (const [id, { added, linked }] of inDoubt.length > 0 ? [] : missing) {
    const files = linked.map(({ file }) => file);
    if (added !== undefined) {
      const ties = files.length === 0 ? '' : `, with the ties of ${files.join(' and ')}`;
      report(
        added.file,
        `brought claim ${id}, "${added.claim.text}", which is in no capability: put it back there from this record${ties}, or delete this record if the claim never was there`,
      );
      continue;
    }
    for (const file of files) {
      report(
        file,
        `ties claim ${id}, which is in no capability and which no change record brings: put both back from git, or delete this record if the claim never was there`,
      );
    }
  }

  return {
    problems,
    capabilities: capabilities.flatMap(({ capability }) => capability ?? []),
    notRead: capabilities.flatMap(({ file, capability }) => (capability === undefined ? [file] : [])),
  };
}

async function checkSettings(store: Store, report: Report): Promise<void> {
  const file = documentPath('settings', SETTINGS_ID);
  let text: string | undefined;
  try {
    text = await store.read('settings', SETTINGS_ID);
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    (error.problems.length > 0 ? error.problems : [error.message]).forEach((problem) => { report(file, problem); });
    return;
  }
  if (text === undefined) {
    report(file, 'missing');
    return;
  }
  const read = parseDocument('settings', text);
  if (!read.ok) read.problems.forEach((problem) => { report(file, problem); });
}

/**
 * The records that count, each once, and the file of every change, also of one whose record cannot be read.
 * One with another name counts too, unless the one with the right name is there (ADR-0024).
 */
function readRecords(files: readonly StoreFile[], report: Report): { records: KeptRecord[]; changeFiles: Map<string, string> } {
  const pathOf = (name: string): string => `${storeLayout.change.folder}/${name}`;
  const putBack = `put it back from git as it was, or take it out of ${storeLayout.change.folder}/ if it never was one`;
  const read: { name: string; record: ChangeRecord }[] = [];
  const changeFiles = new Map<string, string>();
  for (const file of files) {
    const path = pathOf(file.name);
    const parsed = file.ok ? parseDocument('changeRecord', file.text) : undefined;
    if (parsed?.ok === true) {
      read.push({ name: file.name, record: parsed.value });
      continue;
    }
    if (!file.ok) {
      report(path, file.problem);
    } else if (file.text.trim() === '') {
      report(path, `is empty: ${putBack}`);
    } else {
      parsed?.problems.forEach((problem) => { report(path, problem); });
      if (!isNewer(file.text)) report(path, `cannot be read as a change record: ${putBack}`);
    }
    const idInName = changeId.safeParse(/chg-[0-9a-z]{8}/.exec(file.name)?.[0]);
    if (idInName.success) changeFiles.set(idInName.data, path);
  }

  const names = new Set(files.map(({ name }) => name));
  const sameChange = new Map<string, typeof read>();
  for (const one of read) sameChange.set(one.record.id, [...(sameChange.get(one.record.id) ?? []), one]);
  const records: KeptRecord[] = [];
  for (const one of read) {
    const { name, record } = one;
    const group = sameChange.get(record.id) ?? [one];
    const good = group.find((other) => hasRightName(other.name, other.record));
    if (one === (good ?? group[0])) {
      records.push({ file: pathOf(name), record });
      changeFiles.set(record.id, pathOf(name));
    }
    if (one === good) continue;
    if (good !== undefined) {
      report(pathOf(name), `change id ${record.id} is also used in ${pathOf(good.name)}, which has the right name and counts: compare them and keep one`);
      continue;
    }
    const day = dayOf(record);
    const rightName = `${day ?? '2026-12-17'}-${record.id}${storeLayout.change.extension}`;
    const others = new Set(group.filter((other) => other !== one).map((other) => pathOf(other.name)));
    if (day !== undefined && names.has(rightName)) others.add(pathOf(rightName));
    report(pathOf(name), mustBeCalled(day === undefined ? `by its day and its id, as in ${rightName}` : rightName, [...others]));
  }
  return { records, changeFiles };
}

/** Change records are kept as <date>-<id>, the layout of docs/architecture.md. */
function hasRightName(name: string, record: ChangeRecord): boolean {
  const day = dayOf(record);
  const rest = `-${record.id}${storeLayout.change.extension}`;
  return day === undefined ? name.endsWith(rest) && /^\d{4}-\d\d-\d\d$/.test(name.slice(0, -rest.length)) : name === `${day}${rest}`;
}

/** The day of a record is in what it did. One that did nothing has none. */
function dayOf({ delta: [first] }: ChangeRecord): string | undefined {
  if (first === undefined) return undefined;
  return (first.op === 'add' ? first.claim.provenance.recordedAt : first.recordedAt).slice(0, 10);
}

/** Never tells to give a file the name of another one, which would be lost. */
function mustBeCalled(name: string, others: readonly string[]): string {
  if (others.length === 0) return `must be called ${name}`;
  return `must be called ${name}, and ${others.join(' and ')} ${others.length === 1 ? 'is' : 'are'} there too: compare them and keep one, with that name`;
}

interface CapabilityFile {
  file: string;
  /** Only when the whole file passes its schema. */
  capability?: Capability;
  claims: CheckedClaim[];
  /** False when it may have more claims than those. */
  readWhole: boolean;
}

/** The capabilities, with what can be read of each one. One with another name counts unless the one with the good name is there. */
function readCapabilities(files: readonly StoreFile[], report: Report): CapabilityFile[] {
  const { folder, extension } = storeLayout.capability;
  const names = new Set(files.map(({ name }) => name));
  const misnamed = new Set<string>();
  return files.flatMap((file): CapabilityFile[] => {
    const path = `${folder}/${file.name}`;
    if (!file.ok || file.text.trim() === '') {
      report(path, file.ok ? 'is empty: put it back from git' : file.problem);
      return [{ file: path, claims: [], readWhole: false }];
    }
    const read = parseDocument('capability', file.text);
    if (!read.ok) {
      read.problems.forEach((problem) => { report(path, problem); });
      return [{ file: path, ...readableClaims(file.text) }];
    }
    const capability = read.value;
    const listed = isListed(file.name);
    const rightName = `${capability.id}${extension}`;
    if (listed && file.name !== rightName) {
      report(path, `id ${capability.id} is not the file name ${file.name.slice(0, -extension.length)}: change one of the two`);
    }
    if (!listed) {
      const other = names.has(rightName);
      report(path, mustBeCalled(rightName, other ? [`${folder}/${rightName}`] : []));
      if (other || misnamed.has(capability.id)) return [];
      misnamed.add(capability.id);
    }
    const claims = capability.claims.map((claim) => ({ ...claim, whole: claim }));
    return [{ file: path, capability, claims, readWhole: true }];
  });
}

/** Whether the rest of the commands read a capability by that name. */
function isListed(name: string): boolean {
  const { extension } = storeLayout.capability;
  if (!name.endsWith(extension)) return false;
  try {
    assertStoreId('capability', name.slice(0, -extension.length));
    return true;
  } catch (error) {
    if (error instanceof InvalidStoreIdError) return false;
    throw error;
  }
}

/** To be read after the id of a change that has no record. */
function howToPutBack({ changeId: id, recordedAt }: { changeId: string; recordedAt?: string | undefined }): string {
  if (recordedAt === undefined) return ': put it back, for example from git';
  return `: put back ${documentPath('change', `${recordedAt.slice(0, 10)}-${id}`)}, for example from git`;
}

/** Why the change that a claim names did not bring it. When the record of that change cannot be read, nobody knows. */
function whyNotBroughtBy(claim: Claim, named: KeptRecord | undefined, broughtBy: string | undefined): string | undefined {
  if (named === undefined) return undefined;
  const { file, record } = named;
  if (!record.delta.some((operation) => operation.op === 'add' && operation.claim.id === claim.id)) {
    return `refers to change ${record.id}, and ${file} did not bring it: put back ${broughtBy ?? 'the id of the change that did'}`;
  }
  return record.status === 'discarded'
    ? `refers to change ${record.id}, and ${file} was discarded: take the claim out, or put that record back from git as it was`
    : undefined;
}

/** What the checks need of a claim. Only its id is sure to be there when its file fails the schema. */
interface CheckedClaim {
  id: string;
  sources?: readonly unknown[] | undefined;
  provenance?: { changeId: string; recordedAt?: string | undefined } | undefined;
  /** The claim itself, when its file passes the schema. */
  whole?: Claim;
}

const readableClaim = z.object({
  id: claimId,
  sources: z.array(z.unknown()).optional().catch(undefined),
  provenance: z.object({ changeId, recordedAt: z.string().optional().catch(undefined) }).optional().catch(undefined),
});

// The claims that can still be told apart in a capability that fails its schema. None are read
// from a newer format: its fields may mean other things.
function readableClaims(text: string): Pick<CapabilityFile, 'claims' | 'readWhole'> {
  const yaml = parseYaml(text);
  const capability = z.object({ claims: z.array(z.unknown()) }).safeParse(yaml.ok ? yaml.value : undefined);
  if (!capability.success || isNewer(text)) return { claims: [], readWhole: false };
  const read = capability.data.claims.map((claim) => readableClaim.safeParse(claim));
  return { claims: read.flatMap((claim) => (claim.success ? [claim.data] : [])), readWhole: read.every(({ success }) => success) };
}

function isNewer(text: string): boolean {
  const yaml = parseYaml(text);
  return yaml.ok && newerFormat(yaml.value) !== undefined;
}
