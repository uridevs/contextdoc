import * as z from 'zod';
import { changeId, claimId, isAnswerOp, type Capability, type ChangeRecord, type Claim } from '../model/schemas.js';
import { parseDocument, parseYaml } from '../model/serialize.js';
import { inlineCommand, asCommand } from '../model/texts.js';
import { newerFormat } from '../model/validate.js';
import type { Anchoring } from '../ports/anchoring.js';
import { InvalidStoreIdError, SETTINGS_ID, assertStoreId, documentPath, storeLayout, type Store, type StoreFile } from '../ports/store.js';
import { answersBack, correctionsLeftBehind, correctionWasLeftBehind, everyAnswerBack, isLeftInDoubt, lastAnswersOf, lastByOrder, recordsByClaim, retiredBy, saidToBeLost, saysInDoubt, staysInDoubt, tiesNotThere, untilAnswered, whyNotAsRecorded, type AnswersBack, type LetGoNow, type ClaimRecords, type KeptRecord, type TieNotThere, type WayBack } from './as-recorded.js';
import { addToList, retireIt } from './answer-commands.js';
import { CommandError, StoreToMendError } from './command-error.js';
import { ifNobodyHasTheRecord, letGoNow, wayBackOfATie, whatToDoAbout } from './reaffirmable.js';
import { peopleOf, wasEverAdded, whereToSeeWhoAnswers, type People } from './people.js';
import { shownWithItsTies } from './shown.js';
import { dayOf, everythingOfThem, nameMeantBy, nameOfCapability, nameOfRecord, namesOf, type NamedFile, type Names } from './names.js';

export interface LintProblem {
  /** The document, as a path inside the store: capabilities/order-pricing.yaml. */
  file: string;
  problem: string;
  /** Whom it is about, when the problem ends by introducing them: each one is read in a line of its own. */
  names?: readonly string[];
  /** A difference that does not affect a retired claim. */
  note?: true;
}

/** A store as far as it can be read, for lint and for check, which name the same problems. */
export interface StoreReading {
  /** Each one with what to do. They come in file order, and a duplicate is reported where it appears the second time. */
  problems: LintProblem[];
  capabilities: Capability[];
  /** The files of the capabilities that could not be read, whose claims nobody can check. */
  notRead: string[];
  recorded: Recorded;
}

/** What the change records of a store say. */
export interface Recorded {
  /** The ones that count. */
  records: KeptRecord[];
  byClaim: Map<string, ClaimRecords>;
  /** The file of every change, also of one whose record cannot be read. */
  changeFiles: Map<string, string>;
  /** What is wrong in each one that cannot be read. What it says nobody knows, so nobody can answer (ADR-0024). */
  notRead: NotRead[];
  names: Names;
  /** Who can answer. */
  people: People;
  /** Only in a second reading: the ties that the first one did not find in their claims either, as `keyOfTie` gives them. */
  notThereBefore?: ReadonlySet<string>;
}

export interface NotRead extends LintProblem {
  /** When the file itself may be good: a newer version wrote it, or the system does not let it be opened. */
  because?: 'newer' | 'not-opened';
}

export async function lintStore(store: Store): Promise<LintProblem[]> {
  // views/ is never read here, and one that leads nowhere would go unsaid.
  await store.assertFolders();
  return (await readWholeStore(store, { sendsToCheck: true })).problems;
}

/**
 * Reads every document of a store, and says what is wrong in each one and what is missing between them
 * (ADR-0024, "What is missing, and what cannot be read"). It goes on past each problem and changes nothing.
 */
export async function readWholeStore(store: Store, asked: Asked = {}): Promise<StoreReading> {
  const first = await readOnce(store, asked);
  if (first.problems.length === 0) return first;
  // Whoever only reads does not wait for a command that writes, and may look between its two writes: the
  // record is there and its claim is not yet. Only what a second look finds too is wrong.
  const again = await readOnce(store, asked);
  const seen = new Set(first.problems.map(({ file, problem }) => `${file}\0${problem}`));
  const notThereBefore = keysOfNotThere(first.capabilities, first.recorded);
  return { ...again, recorded: { ...again.recorded, notThereBefore }, problems: again.problems.filter(({ file, problem }) => seen.has(`${file}\0${problem}`)) };
}

/**
 * Reads claims, and then what the records say of them, for whoever does not read the whole store. As there, the claims go
 * first (see readRecorded), and a tie is said not to be in its claim only if a second reading of both finds it too.
 */
export async function readWithRecords<T>(store: Store, read: () => Promise<T>, claimsIn: (found: T) => readonly Pick<Capability, 'claims'>[]): Promise<{ found: T; recorded: Recorded }> {
  const once = async (): Promise<{ found: T; recorded: Recorded }> => {
    const found = await read();
    return { found, recorded: await readRecorded(store) };
  };
  const first = await once();
  const notThereBefore = keysOfNotThere(claimsIn(first.found), first.recorded);
  if (notThereBefore.size === 0) return first;
  const again = await once();
  return { ...again, recorded: { ...again.recorded, notThereBefore } };
}

const keyOfTie = (claim: string, target: string): string => `${claim} ${target}`;

function keysOfNotThere(capabilities: readonly Pick<Capability, 'claims'>[], recorded: Recorded): Set<string> {
  return new Set(capabilities.flatMap(({ claims }) => claims.flatMap((claim) => tiesNotThereOf(claim, recorded).map(({ target }) => keyOfTie(claim.id, target)))));
}

/** The ties that a claim has to have and does not, as far as these readings can tell. */
export function tiesNotThereOf(claim: Claim, { byClaim, changeFiles, notRead, notThereBefore }: Recorded): TieNotThere[] {
  return tiesNotThere(claim, byClaim.get(claim.id), changeFiles, notRead.length === 0).filter(({ target }) => notThereBefore?.has(keyOfTie(claim.id, target)) !== false);
}

/** How a claim that is in several capabilities has to be left. The record that brought it has no doubt. */
function whichToLeave(copies: readonly CheckedClaim[], its: ClaimRecords | undefined): string {
  const inDoubt = copies.some(({ status, whole }) => status === 'in-doubt' || (whole !== undefined && saysInDoubt(whole, its)));
  if (!inDoubt && !isLeftInDoubt(its)) return 'as its change record says';
  const isAnswered = (its?.answers ?? []).length > 0 || copies.some(({ whole }) => whole?.answeredIn !== undefined);
  return [...(inDoubt ? ['in doubt'] : []), ...(isAnswered ? ['as its last answer left it'] : [])].join(', ');
}

/**
 * `sendsToCheck`: for lint, which does not say what to do about a claim in doubt: check does, and of some it has nothing to say.
 * `anchoring`: the code, of whoever reads it too.
 */
interface Asked {
  sendsToCheck?: boolean;
  anchoring?: Anchoring;
}

type Report = (file: string, problem: string, names?: readonly string[]) => void;

// A file that fails its schema still counts for the checks across files, with what can be read of it.
async function readOnce(store: Store, asked: Asked): Promise<StoreReading> {
  const { sendsToCheck = false } = asked;
  const problems: LintProblem[] = [];
  const report: Report = (file, problem, names) => {
    problems.push({ file, problem, ...(names !== undefined && { names }) });
  };

  await checkSettings(store, report);
  // First the capabilities, for what readRecorded says, though what is wrong in them is said after.
  const capabilityFiles = await store.files('capability');
  const recorded = await readRecorded(store, report);
  const { changeFiles, byClaim, names } = recorded;
  const capabilities = readCapabilities(capabilityFiles, report);

  const capabilityNames = new Set([...capabilities.map(({ rightName }) => rightName), ...capabilityFiles.map(({ name }) => name)]);
  for (const { file, record } of recorded.records) {
    if ('status' in record) continue;
    const [operation] = record.delta;
    if (operation.op !== 'note') continue;
    const { capability } = operation;
    if (!capabilityNames.has(`${capability}${storeLayout.capability.extension}`)) {
      report(file, `notes something in capability ${capability}, which is not there: put back the capability or create it with ${inlineCommand('ctxdoc capability add')}`);
    }
  }

  const claimFiles = new Map<string, CapabilityFile>();
  for (const capability of capabilities) {
    const { file, claims } = capability;
    for (const { id, status, sources, provenance, whole } of claims) {
      const its = byClaim.get(id);
      const first = claimFiles.get(id);
      if (first === undefined) claimFiles.set(id, capability);
      // Two files that would take one name are said to be so, and not claim by claim.
      else if (first === capability || first.rightName !== capability.rightName) {
        // To leave it only in a file that is then put back or taken out would lose it.
        const notRead = [...new Set([first, capability])].filter((one) => one.capability === undefined).map((one) => one.file);
        const mend = notRead.length === 0 ? '' : `mend first ${notRead.join(' and ')}, which cannot be read whole, and then `;
        const which = whichToLeave(capabilities.flatMap((one) => one.claims.filter((claim) => claim.id === id)), its);
        report(file, `claim id ${id} is also used in ${first.file}: ${mend}leave it only once, ${which}, with every tie that any of them has`);
      }
      if (whole?.status === 'retired') {
        const retirement = retirementProblem(whole, recorded, 'display', file);
        if (retirement !== undefined) report(file, `claim ${id} ${retirement}`);
        if (sendsToCheck) {
          for (const note of retiredNotes(whole, recorded, retirement !== undefined)) problems.push({ file, problem: `claim ${id} ${note}`, note: true });
        }
        continue;
      }
      if (sources?.length === 0) {
        report(file, `claim ${id} has no source: put back the one of its change record`);
      }
      const retirement = whole === undefined ? undefined : retirementProblem(whole, recorded);
      if (retirement !== undefined) {
        report(file, `claim ${id} ${retirement}`);
        continue;
      }
      const say = whole === undefined ? undefined : await waysToSay(whole, recorded, asked);
      const why = whole === undefined ? whyNoRecord({ provenance, status }, changeFiles, names, { isKept: status === 'in-doubt' || isLeftInDoubt(its), saysSo: status === 'in-doubt', ...(status !== 'retired' && status !== 'proposed' && { ifNobodyHasIt: `${inlineCommand('ctxdoc check')} says what to do once this file can be read` }) }) : [...whyNotWhatIsRecorded(whole, recorded, say), ...whatIsMissingOf(whole, recorded, say?.ifNobodyHasIt)];
      const checkSays = sendsToCheck && whole !== undefined && whatToDoAbout(whole, recorded, undefined) !== undefined;
      const correction = sendsToCheck && whole !== undefined ? correctionsLeftBehind(whole, its).at(-1) : undefined;
      why.forEach((reason) => {
        const next = correction === undefined || reason !== correctionWasLeftBehind(correction.file) || whole === undefined ? undefined : whatToDoAbout(whole, recorded, []);
        const advice = next !== undefined ? `. To see whether its code needs mending first, run: ${asCommand('ctxdoc check', true)}. ${next}` : checkSays && reason.endsWith(untilAnswered) ? `, and ${inlineCommand('ctxdoc check')} says what to do` : '';
        report(file, `claim ${id} ${reason}${advice}`);
      });
    }
  }

  // A claim that is in no capability may be in one that cannot be read whole.
  const inDoubt = capabilities.filter(({ readWhole }) => !readWhole);
  const missing = [...byClaim].filter(([id]) => !claimFiles.has(id));
  if (missing.length > 0) {
    const ids = missing.map(([id]) => id).join(', ');
    inDoubt.forEach(({ file }) => {
      report(file, `may have these claims, which change records brought and are in no capability that can be read: ${ids}. Mend this file first`);
    });
  }
  for (const [id, { added: [added], linked, answers }] of inDoubt.length > 0 ? [] : missing) {
    const files = linked.map(({ file }) => file);
    const last = lastByOrder(answers);
    if (added !== undefined) {
      const ties = files.length === 0 ? '' : `, with the ties of ${files.join(' and ')}`;
      // What was answered is in several fields of the claim, and git has them all.
      const putBack = last === undefined ? `from this record${ties}, or delete this record` : `from git, as ${last.file} left it, or delete these records`;
      report(added.file, `brought claim ${id}, "${added.claim.text}", which is in no capability: put it back there ${putBack} if the claim never was there`);
      continue;
    }
    for (const [file, what] of [...files.map((one) => [one, 'ties'] as const), ...answers.map((one) => [one.file, 'answers for'] as const)]) {
      report(
        file,
        `${what} claim ${id}, which is in no capability and which no change record brings: put both back from git, but not over another file, or delete this record if the claim never was there`,
      );
    }
  }

  return {
    problems,
    capabilities: eachClaimOnce(capabilities),
    notRead: capabilities.flatMap(({ file, capability }) => (capability === undefined ? [file] : [])),
    recorded,
  };
}

/**
 * Reads the change records, to compare claims with them. The claims have to be read before: every command writes
 * the record first, so then the record of each claim that was read is there, also if another command is writing.
 */
export async function readRecorded(store: Store, report: Report = () => undefined): Promise<Recorded> {
  const { records, ...others } = readRecords(await store.files('change'), report);
  const people = peopleOf(records);
  people.wrong.forEach(({ file, problem }) => { report(file, problem); });
  const recorded: Recorded = { records, byClaim: recordsByClaim(records), ...others, people };
  for (const { file, change } of people.missing) {
    // Of one that is there and cannot be read, its own file says what is wrong.
    if (others.changeFiles.has(change)) continue;
    const { what, names } = whenItIsLost(recorded);
    report(file, `comes after change ${change}, which has no change record${howToPutBack({ changeId: change }, others.names, what)}`, names);
  }
  // While something else is wrong nobody can answer, whatever the last ones say.
  if (people.differ !== undefined && toMendFirst(recorded).length === 0) report(people.differ.file, people.differ.problem, people.differ.names);
  return recorded;
}

/** What to do when nobody has a record of the list any more, and who can do it, who are the ones that can answer now. */
function whenItIsLost(recorded: Recorded): { what: string; names?: readonly string[] } {
  const leaveIt = 'leave this file as it is';
  const first = [...new Set(toMendFirst(recorded).map(({ file }) => file))];
  if (first.length > 0) return { what: `${leaveIt}, and mend first ${first.join(' and ')}: until then nobody can answer nor change the list` };
  const { list, inSome } = recorded.people;
  if (list.length === 0) {
    return { what: `${leaveIt}: starting the list again stores that it is lost. Nobody can answer now, and any of these can start it again with ${inlineCommand('ctxdoc people start')}:`, names: inSome };
  }
  return { what: `${leaveIt}: any change of the list stores that it is lost, also ${inlineCommand('ctxdoc people add')} with a name that is already on it. Name there too whoever would stay out and has to stay on the list. Only these can answer now, and change the list:`, names: list };
}

/** What stops every command that stores a name, an owner or an answer: any of these can be what says who is on the list (ADR-0024). */
export function toMendFirst({ notRead, people }: Recorded): LintProblem[] {
  return [...notRead, ...people.wrong];
}

/** To be asked with the store taken, before the first write, by every command that stores a name, an owner or an answer. */
export function assertNamesCanBeStored(recorded: Recorded): void {
  const problems = toMendFirst(recorded);
  if (problems.length === 0) return;
  throw new StoreToMendError(
    'no name, owner or answer can be stored until this is mended. Nothing was saved',
    problems.map(({ file, problem }) => `${file}: ${problem}`),
  );
}

/** A disagreement about whether the claim was retired, as read by lint, check and the commands that change it. */
export function retirementProblem(claim: Claim, recorded: Recorded, mode: 'display' | 'refusal' | 'cause' = 'display', claimFile?: string): string | undefined {
  const { byClaim, people, changeFiles, records, names } = recorded;
  const its = byClaim.get(claim.id);
  const retired = retiredBy(claim, its, people);
  if (claim.status !== 'retired') {
    if (retired === undefined) return undefined;
    const cause = `is not retired, but ${retired.file} retired it`;
    if (mode === 'cause') return cause;
    return `${cause}.${mode === 'refusal' ? ' Nothing was saved.' : ''} To repair the claim, run: ${retireIt(claim.id, true)}. If nobody retired it, do not run it: put that record back from git as it was, or take it out if it never was one.`;
  }
  if (retired !== undefined) return undefined;
  const why = 'says retired, but no record that counts says who retired it';
  const inClaim = `in ${claimFile ?? 'its capability file'}`;
  const { answeredIn } = claim;
  const discarded = records.find(({ record }) => record.id === answeredIn && 'status' in record && record.status === 'discarded' &&
    record.delta.some((op) => op.op === 'retire' && op.claim === claim.id));
  if (answeredIn !== undefined) {
    const file = changeFiles.get(answeredIn);
    if (file === undefined) {
      return `${why}: its last answer, ${answeredIn}, has no change record${howToPutBack({ changeId: answeredIn }, names)}. If nobody has that record, put back by hand the status the claim had before retirement ${inClaim}. If it was meant to be retired, retire it: ${retireIt(claim.id, true)}`;
    }
    if (!records.some(({ record }) => record.id === answeredIn)) return `${why}: mend ${file}, its last answer, which cannot be read`;
    if (discarded === undefined && lastAnswersOf(claim, its).length === 0) {
      return `${why}: its last answer, ${answeredIn}, is in ${file}, which is not an answer about this claim: put that record back from git as it was; if it was never about this claim, put the claim back`;
    }
  }
  const retirement = lastByOrder((its?.answers ?? []).filter(({ answer }) => answer.op === 'retire'));
  if (retirement !== undefined) {
    const how = people.list.length > 0 && toMendFirst(recorded).length === 0 ? addToList(retirement.actor.name) : undefined;
    return `${why}: in ${retirement.file} it ${answerNotFromList(retirement.actor.name, recorded)}.${how === undefined ? '' : ` If that person should be on the list, add them with: ${how}`}`;
  }
  const previous = discarded?.record.delta.find((op) => op.op === 'retire');
  const before = previous?.op === 'retire' ? previous.after : answeredIn;
  const last = lastByOrder((its?.answers ?? []).filter(({ change }) => change === before));
  const discardedAdvice = discarded === undefined ? '' : `. ${discarded.file} was discarded. If that was a mistake, restore that record instead`;
  if (last !== undefined) {
    const pointer = discarded === undefined ? '' : ` and set answeredIn to ${last.change}`;
    return `${why}: put back "${last.answer.status}" ${inClaim}, the status left by ${last.file}${pointer}${discardedAdvice}`;
  }
  if (discarded !== undefined && before !== undefined) {
    return `${why}: put back or mend ${before}, the answer before the one that was discarded${discardedAdvice}`;
  }
  const [added] = its?.added ?? [];
  if (added?.claim.status === 'retired') return `${why}: ${added.file} says claim add wrote it as retired; put that record back from git as it was`;
  const pointer = discarded === undefined ? '' : ' and remove answeredIn';
  return added === undefined
    ? `${why}: put back the status that claim add originally wrote ${inClaim}${pointer}, or restore its change record to see the status${discardedAdvice}`
    : `${why}: put back "${added.claim.status}" ${inClaim}, the status written by claim add in ${added.file}${pointer}${discardedAdvice}`;
}

export function assertRetirementAllows(claim: Claim, recorded: Recorded, capability: string, retiring = false): void {
  const problem = retirementProblem(claim, recorded, 'refusal', documentPath('capability', capability));
  if (claim.status === 'retired') {
    if (problem !== undefined) throw new CommandError(`${claim.id} ${problem}${problem.endsWith('.') ? '' : '.'} Nothing was saved`);
    throw new CommandError(`${claim.id} is retired. To bring back what it said, write a new claim. Nothing was saved`);
  }
  if (!retiring && problem !== undefined) throw new CommandError(`${claim.id} ${problem}`);
}

function retiredNotes(claim: Claim, recorded: Recorded, hasRetirementError: boolean): string[] {
  const its = recorded.byClaim.get(claim.id);
  const retired = retiredBy(claim, its, recorded.people);
  const withRetirement = retired === undefined ? claim : { ...claim, answeredIn: retired.change };
  const difference = (kind: 'anchors' | 'tests'): string[] => {
    if (retired === undefined) return [];
    const before = retired.answer[kind] ?? [];
    const now = claim[kind] ?? [];
    const targets = new Set([...before, ...now].map(({ target }) => target));
    return [...targets].flatMap((target) => JSON.stringify(before.filter((tie) => tie.target === target)) === JSON.stringify(now.filter((tie) => tie.target === target))
      ? [] : [`has a different tie to ${target} than ${retired.file}`]);
  };
  const named = (id: string | undefined): string[] => {
    if (hasRetirementError || id === undefined || lastAnswersOf(claim, its).length > 0) return [];
    return whyNoAnswer(claim, recorded, false, true);
  };
  const lost = saidToBeLost(withRetirement, its);
  return [...new Set([
    ...(claim.sources.length === 0 ? ['has no source'] : []),
    ...(retired !== undefined && claim.text !== retired.answer.text ? [`has different text than ${retired.file}, which retired it`] : []),
    ...difference('anchors'), ...difference('tests'),
    ...whyNotAsRecorded(withRetirement, its, [], 'by-hand', 'can', false, true).filter((note) =>
      !note.startsWith('has another status than ') && !(claim.sources.length === 0 && note.startsWith('has other sources ')) &&
      !(retired !== undefined && /^(?:has another text |is tied )/.test(note))),
    ...whyNotFromTheList(withRetirement, recorded, true, true),
    ...named(claim.answeredIn),
    ...lostRecordsOf(withRetirement, recorded).filter(({ change }) => !lost.has(change) && change !== claim.answeredIn).map(({ change }) => `refers to change ${change}, which has no change record`),
  ])];
}

/**
 * Every reason why a claim is not what the change records say (ADR-0024), each to be read after its id, or why nobody
 * can tell. Any of them puts it in doubt. What a record that is there and cannot be read says of the claim nobody
 * knows, so for this it counts as one that is missing.
 */
export function whyNotWhatIsRecorded(claim: Claim, recorded: Recorded, { wayBack, ifNobodyHasIt, letGo, correcting = false, causesOnly = false }: { wayBack?: WayBack; ifNobodyHasIt?: string; letGo?: LetGoNow; correcting?: boolean; causesOnly?: boolean } = {}): string[] {
  const { records, byClaim, changeFiles, names } = recorded;
  const its = byClaim.get(claim.id);
  const named = records.filter(({ record }) => record.id === claim.provenance.changeId);
  return [
    ...(isAnswered(claim, recorded) ? [] : [...whyNoRecord(claim, changeFiles, names, { isKept: isKeptInDoubt(claim, recorded), saysSo: true, correcting, causesOnly, ...(ifNobodyHasIt !== undefined && { ifNobodyHasIt }) }), ...(named.length > 0 ? [] : whyRecordNotRead(claim.provenance, changeFiles, causesOnly))]),
    ...whyNoAnswer(claim, recorded, correcting, causesOnly),
    ...whyNoAnswerBefore(claim, recorded, correcting, causesOnly),
    ...whyNotFromTheList(claim, recorded, causesOnly),
    ...whyNotBroughtBy(claim, named, its, causesOnly),
    ...whyNotAsRecorded(claim, its, tiesNotThereOf(claim, recorded), wayBack, letGo, correcting, causesOnly),
  ];
}

/**
 * The records that are missing of a claim that is good without them: its last answer has all that the one that brought
 * it says, and the one that confirmed it, all that those before it do. The claim is shown as it is, and only check and
 * lint name them, until an answer says that they were lost.
 */
export function whatIsMissingOf(claim: Claim, recorded: Recorded, ifNobodyHasIt: string = addAgain): string[] {
  if (!isAnswered(claim, recorded)) return [];
  const { byClaim, changeFiles, names } = recorded;
  const { confirmed, stops } = answersBack(claim, byClaim.get(claim.id));
  const lost = saidToBeLost(claim, byClaim.get(claim.id));
  return [
    // One that is good is not in doubt without that record.
    ...(lost.has(claim.provenance.changeId) ? [] : whyNoRecord(claim, changeFiles, names, { isKept: isKeptInDoubt(claim, recorded), saysSo: saysInDoubt(claim, byClaim.get(claim.id)), ifNobodyHasIt })),
    ...(confirmed && stops !== undefined && !stops.inRing && !changeFiles.has(stops.change) && !lost.has(stops.change) ? [answerIsMissing(stops.change, names)] : []),
  ];
}

/** A record about a claim that is not there. */
export interface LostRecord {
  change: string;
  /** Whether it is the one that brought the claim, or an answer. */
  is: 'add' | 'answer';
  /** What to do to have it back. */
  putBack: string;
}

/**
 * What can be said to do about a claim, which depends on its code. It is looked at only when there is something to say, by whoever
 * can read it: lint does not, and sends to check (ADR-0024).
 */
async function waysToSay(claim: Claim, recorded: Recorded, { anchoring }: Asked): Promise<{ wayBack?: WayBack; ifNobodyHasIt: string; letGo?: LetGoNow }> {
  const isLost = !recorded.changeFiles.has(claim.provenance.changeId);
  const lacks = tiesNotThereOf(claim, recorded).length > 0;
  // What a retired claim is tied to counts for nothing (ADR-0026).
  if (claim.status === 'retired' || (!isLost && !lacks && whyNotWhatIsRecorded(claim, recorded).length === 0)) return { ifNobodyHasIt: addAgain };
  const found = anchoring === undefined ? undefined : await shownWithItsTies(claim, { anchors: [], tests: [] }, recorded, anchoring);
  return {
    wayBack: wayBackOfATie(claim, recorded, found?.toMend),
    ifNobodyHasIt: ifNobodyHasTheRecord(claim, recorded, found?.toMend, found?.shown.status === 'in-doubt') ?? addAgain,
    letGo: letGoNow(found?.toMend),
  };
}

/**
 * Every record about a claim that is not there, also those that an earlier answer named: that answer can be lost too. One that
 * is there and says another thing is not lost. When a record brought the claim, that is the one, whatever change the claim names.
 */
export function lostRecordsOf(claim: Claim, { byClaim, changeFiles, names }: Recorded): LostRecord[] {
  const its = byClaim.get(claim.id);
  const { answeredIn, provenance: { changeId: brought, recordedAt } } = claim;
  const { stops } = everyAnswerBack(claim, its);
  const isLost = (change: string | undefined): change is string => change !== undefined && !changeFiles.has(change);
  const putBack = (lost: Parameters<typeof howToPutBack>[0]): string => howToPutBack(lost, names).slice(': '.length);
  const isAddLost = (its?.added ?? []).length === 0 && isLost(brought);
  const answers = new Set([answeredIn, stops?.change, ...saidToBeLost(claim, its)].filter(isLost).filter((change) => !isAddLost || change !== brought));
  return [
    ...(isAddLost ? [{ change: brought, is: 'add' as const, putBack: putBack({ changeId: brought, recordedAt }) }] : []),
    ...[...answers].map((change) => ({ change, is: 'answer' as const, putBack: putBack({ changeId: change, recordedAt: change === answeredIn ? whenItWasAnswered(claim) : undefined }) })),
  ];
}

function answerIsMissing(change: string, names: Names): string {
  return `has an answer in ${change}, before its last one, which has no change record${howToPutBack({ changeId: change }, names)}`;
}

/** Whether a claim has a doubt that no answer has resolved, stored in it or only in its records. No message leads out of it, but for the answer that does. */
function isKeptInDoubt({ id, status }: Claim, { byClaim }: Recorded): boolean {
  return status === 'in-doubt' || isLeftInDoubt(byClaim.get(id));
}

/** Whether the last answer that it names is there. */
function isAnswered(claim: Claim, { byClaim }: Recorded): boolean {
  return lastAnswersOf(claim, byClaim.get(claim.id)).length > 0;
}

/** Why the last answer that a claim names cannot be compared with it. */
function whyNoAnswer(claim: Claim, recorded: Recorded, correcting = false, causesOnly = false): string[] {
  const { answeredIn } = claim;
  if (answeredIn === undefined || isAnswered(claim, recorded)) return [];
  const file = recorded.changeFiles.get(answeredIn);
  if (file === undefined) {
    const why = `has its last answer in ${answeredIn}, which has no change record`;
    if (causesOnly) return [why];
    if (correcting) return [`${why}. A yes records the missing answer as lost`];
    const putBack = howToPutBack({ changeId: answeredIn, recordedAt: whenItWasAnswered(claim) }, recorded.names);
    return [`${why}${putBack}. Without it the claim ${staysInDoubt(claim)}`];
  }
  return recorded.records.some(({ record }) => record.id === answeredIn)
    ? [`has its last answer in ${answeredIn}, and ${file} is not an answer about it${causesOnly ? '' : ': put the claim back from git as it was'}`]
    : [`has its last answer in ${file}, which cannot be read${causesOnly ? '' : ': mend that file first'}`];
}

/** When the last answer, whose record is missing, was given, if that is known: when it accepted a test, it is the one that confirmed the claim. */
function whenItWasAnswered({ answeredIn, tests = [], provenance: { confirmedAt } }: Claim): string | undefined {
  return tests.some(({ acceptedIn }) => acceptedIn === answeredIn) ? confirmedAt : undefined;
}

/** Why nobody can tell who confirmed a claim, or if somebody did: an answer before its last one cannot be read as one. */
function whyNoAnswerBefore(claim: Claim, recorded: Recorded, correcting = false, causesOnly = false): string[] {
  const back = answersBack(claim, recorded.byClaim.get(claim.id));
  if (back.confirmed || back.stops === undefined) return [];
  const isMissing = !back.stops.inRing && !recorded.changeFiles.has(back.stops.change);
  if (causesOnly) return [whyTheyStop(back.answers, back.stops, recorded, true)];
  if (correcting && isMissing) return [`has an answer in ${back.stops.change}, before its last one, which has no change record. A yes records the missing answer as lost`];
  return [`${whyTheyStop(back.answers, back.stops, recorded)}${isMissing ? `. Without it the claim ${staysInDoubt(claim)}` : ''}`];
}

function whyTheyStop([last = []]: AnswersBack['answers'], { change, file: from, inRing }: NonNullable<AnswersBack['stops']>, { records, changeFiles, names }: Recorded, causesOnly = false): string {
  if (inRing) return `has answers that come one after another in a ring${causesOnly ? '' : ': put their records back from git as they were'}`;
  const file = changeFiles.get(change);
  if (file === undefined) return causesOnly ? `has an answer in ${change}, before its last one, which has no change record` : answerIsMissing(change, names);
  if (!records.some(({ record }) => record.id === change)) return `has an answer in ${file}, before its last one, which cannot be read${causesOnly ? '' : ': mend that file first'}`;
  const which = last.some((one) => one.file === from) ? 'its last answer' : 'an answer';
  return `has ${which} in ${from}, which comes after ${change}, and ${file} is not an answer about it${causesOnly ? '' : ': put that record back from git as it was'}`;
}

/** Why the answers of a claim cannot all be read back from its last one, also when one that is there confirmed it. Each to be read after its id. */
export function whyNotEveryAnswer(claim: Claim, recorded: Recorded): string[] {
  const { answers, stops } = answersBack(claim, recorded.byClaim.get(claim.id));
  return stops === undefined ? whyNoAnswer(claim, recorded) : [whyTheyStop(answers, stops, recorded)];
}

/**
 * Why its last answer does not count, or one before it back to the one that confirmed the claim: nobody ever added its
 * author to the list, also if it is from before there was one.
 */
function whyNotFromTheList(claim: Claim, recorded: Recorded, causesOnly = false, skipRetire = false): string[] {
  const { byClaim, people } = recorded;
  const { answers } = answersBack(claim, byClaim.get(claim.id));
  const neverAdded = new Set(answers.flatMap((group) => {
    const its = skipRetire ? group.filter(({ answer }) => answer.op !== 'retire') : group;
    return its.some(({ actor }) => wasEverAdded(people, actor.name)) ? [] : its.slice(0, 1).map(({ actor }) => actor.name);
  }));
  if (neverAdded.size === 0) return [];
  return [...neverAdded].map((name) => answerNotFromList(name, recorded, causesOnly));
}

function answerNotFromList(name: string, recorded: Recorded, causesOnly = false): string {
  const cause = `was answered by ${name}, whom no change record ever added to the list of who can answer`;
  if (causesOnly) return cause;
  const { people } = recorded;
  const files = [...new Set(toMendFirst(recorded).map(({ file }) => file))];
  const what =
    files.length > 0
      ? `Nobody can tell until this is mended: ${files.join(' and ')}`
      : `${people.inSome.length > 0 ? 'If one did, put it back from git. ' : ''}${whereToSeeWhoAnswers(people)}`;
  return `${cause}. ${what}`;
}

/** `isKept`: whether it has a doubt that no answer has resolved. `saysSo`: whether it is shown in doubt while that record is not there. */
function whyNoRecord(
  { provenance, status }: Pick<CheckedClaim, 'provenance' | 'status'>,
  changeFiles: Recorded['changeFiles'],
  names: Names,
  { isKept, saysSo, ifNobodyHasIt = addAgain, correcting = false, causesOnly = false }: { isKept: boolean; saysSo: boolean; ifNobodyHasIt?: string; correcting?: boolean; causesOnly?: boolean },
): string[] {
  if (provenance === undefined || changeFiles.has(provenance.changeId)) return [];
  const isMissing = `refers to change ${provenance.changeId}, which has no change record`;
  if (causesOnly) return [isMissing];
  if (correcting) return [`${isMissing}. A yes records it as lost`];
  // To add it again would clear a doubt that nobody resolved.
  if (isKept) return [`${isMissing}${howToPutBack(provenance, names)}${saysSo ? `. Without it the claim ${staysInDoubt({ status })}` : ''}`];
  return [`${isMissing}${howToPutBack(provenance, names, ifNobodyHasIt)}`];
}

/** The same when it is there and cannot be read. Its file is named apart, with what is wrong in it. */
function whyRecordNotRead({ changeId: id }: Claim['provenance'], changeFiles: Recorded['changeFiles'], causesOnly = false): string[] {
  const file = changeFiles.get(id);
  return file === undefined ? [] : [`refers to change ${id}, and ${file} cannot be read${causesOnly ? '' : ': mend that file first'}`];
}

/** The capabilities that can be read. Of two files that would take one name, a claim that is in both is given once. */
function eachClaimOnce(files: readonly CapabilityFile[]): Capability[] {
  const given = new Map<string, Set<string>>();
  const hasItsName = ({ file, rightName }: CapabilityFile): boolean => file.endsWith(`/${rightName}`);
  return [...files.filter(hasItsName), ...files.filter((file) => !hasItsName(file))].flatMap(({ capability, rightName }) => {
    if (capability === undefined) return [];
    const before = given.get(rightName) ?? new Set<string>();
    given.set(rightName, new Set([...before, ...capability.claims.map(({ id }) => id)]));
    return [{ ...capability, claims: capability.claims.filter(({ id }) => !before.has(id)) }];
  });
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
    report(file, 'missing: put it back from git');
    return;
  }
  const read = parseDocument('settings', text);
  if (read.ok) return;
  read.problems.forEach((problem) => { report(file, problem); });
  if (!isNewer(text)) report(file, 'cannot be read as the settings of the store: correct that, or put it back from git as it was');
}

/**
 * The records that count, each once, and the file of every change, also of one whose record cannot be read.
 * One with another name counts too. When the one with the right name is there, only what that one does not
 * have counts of the others, and when it is not, all of them do: nobody knows which one is good (ADR-0024).
 */
function readRecords(files: readonly StoreFile[], report: Report): Omit<Recorded, 'byClaim' | 'people'> {
  const pathOf = (name: string): string => `${storeLayout.change.folder}/${name}`;
  const putBack = `put it back from git as it was, or take it out of ${storeLayout.change.folder}/ if it never was one`;
  const read: { name: string; record: ChangeRecord }[] = [];
  const changeFiles = new Map<string, string>();
  const notRead: NotRead[] = [];
  const cannotBeRead = (file: string, problem: string, because?: NotRead['because']): void => {
    notRead.push({ file, problem, ...(because !== undefined && { because }) });
    report(file, problem);
  };
  const named: NamedFile[] = [];
  for (const file of files) {
    const path = pathOf(file.name);
    const parsed = file.ok ? parseDocument('changeRecord', file.text) : undefined;
    if (parsed?.ok === true) {
      const record = parsed.value;
      read.push({ name: file.name, record });
      named.push({ name: file.name, rightName: nameOfRecord(record), id: record.id, good: hasRightName(file.name, record) });
      continue;
    }
    named.push({ name: file.name, rightName: nameMeantBy(file.name, storeLayout.change.extension), good: false });
    if (!file.ok) {
      cannotBeRead(path, file.problem, file.notOpened === true ? 'not-opened' : undefined);
    } else if (file.text.trim() === '') {
      cannotBeRead(path, `is empty: ${putBack}`);
    } else {
      const because = isOfNewerVersion(file.text) ? 'newer' : undefined;
      parsed?.problems.forEach((problem) => { cannotBeRead(path, problem, because); });
      if (parsed?.ok === false && parsed.onlyUnknown === true) cannotBeRead(path, 'has a field or an operation that this version does not know: update ContextDoc to read it', because);
      else if (because === undefined) cannotBeRead(path, `cannot be read as a change record: ${putBack}`);
    }
    const idInName = changeId.safeParse(/chg-[0-9a-z]{8}/.exec(file.name)?.[0]);
    if (idInName.success) changeFiles.set(idInName.data, path);
  }

  const names = namesOf('change', named);
  for (const file of named) {
    const problem = file.id === undefined ? names.sameNameAs(file) : undefined;
    if (problem !== undefined) report(pathOf(file.name), problem);
  }

  const sameChange = new Map<string, typeof read>();
  for (const one of read) sameChange.set(one.record.id, [...(sameChange.get(one.record.id) ?? []), one]);
  const records: KeptRecord[] = [];
  for (const one of read) {
    const { name, record } = one;
    const group = sameChange.get(record.id) ?? [one];
    const good = group.find((other) => hasRightName(other.name, other.record));
    records.push({ file: pathOf(name), record: good === undefined || one === good ? record : withoutClaimsOf(good.record, record) });
    changeFiles.set(record.id, pathOf(good?.name ?? name));
    if (one === good) continue;
    if (good !== undefined) {
      report(pathOf(name), `change id ${record.id} is also used in ${pathOf(good.name)}, which has the right name and counts: compare them and keep one, with that name and ${everythingOfThem}`);
      continue;
    }
    const file = named.find((other) => other.name === name);
    if (file !== undefined) report(pathOf(name), names.mustBeCalled(file, dayOf(record) === undefined ? 'by its day and its id, as in ' : undefined));
  }
  return { records, changeFiles, notRead, names };
}

/** What a record says that another one of the same change does not: of a claim that both speak of, the ties to other targets. */
function withoutClaimsOf(other: ChangeRecord, record: ChangeRecord): ChangeRecord {
  if (!('status' in record)) return record;
  type Operation = Exclude<ChangeRecord['delta'][number], { op: 'people' | 'note' | 'reason' }>;
  // The list is whole in one record, so nothing of the other one counts.
  const isOfClaim = (operation: ChangeRecord['delta'][number]): operation is Operation => operation.op !== 'people' && operation.op !== 'note' && operation.op !== 'reason';
  const before = other.delta.filter(isOfClaim);
  const claimOf = (operation: Operation): string => (operation.op === 'add' ? operation.claim.id : operation.claim);
  const tiesOf = (operation: Operation): Pick<Claim, 'anchors' | 'tests'> => (operation.op === 'add' ? operation.claim : { ...operation, anchors: operation.anchors ?? [] });
  const keyOf = (operation: Operation): string => `${operation.op} ${claimOf(operation)}`;
  const said = new Set(before.map(keyOf));
  const tied = new Set(
    before.flatMap((operation) => {
      const { anchors, tests = [] } = tiesOf(operation);
      return [...anchors, ...tests].map(({ target }) => `${claimOf(operation)} ${target}`);
    }),
  );
  const delta = record.delta.filter(isOfClaim).flatMap((operation): Operation[] => {
    if (!said.has(keyOf(operation))) return [operation];
    // An answer is whole, with every tie of the claim, so nothing of the other one counts.
    if (isAnswerOp(operation)) return [];
    const claim = claimOf(operation);
    const isNew = ({ target }: { target: string }): boolean => !tied.has(`${claim} ${target}`);
    const { anchors, tests = [] } = tiesOf(operation);
    const recordedAt = operation.op === 'add' ? operation.claim.provenance.recordedAt : operation.recordedAt;
    return [{ op: 'link', claim, anchors: anchors.filter(isNew), tests: tests.filter(isNew), recordedAt }];
  });
  return { ...record, delta };
}

/** Change records are kept as <date>-<id>, the layout of docs/architecture.md. */
function hasRightName(name: string, record: ChangeRecord): boolean {
  const day = dayOf(record);
  const rest = `-${record.id}${storeLayout.change.extension}`;
  return day === undefined ? name.endsWith(rest) && /^\d{4}-\d\d-\d\d$/.test(name.slice(0, -rest.length)) : name === `${day}${rest}`;
}

interface CapabilityFile {
  file: string;
  /** The one of its id or, when it cannot be read, the one that its name is meant to be. */
  rightName: string;
  /** Only when the whole file passes its schema. */
  capability?: Capability;
  claims: CheckedClaim[];
  /** False when it may have more claims than those. */
  readWhole: boolean;
}

/** The capabilities, with what can be read of each one, whatever its name. */
function readCapabilities(files: readonly StoreFile[], report: Report): CapabilityFile[] {
  const { folder, extension } = storeLayout.capability;
  const all = files.map((file) => {
    const read = file.ok ? parseDocument('capability', file.text) : undefined;
    const rightName = read?.ok === true ? nameOfCapability(read.value) : nameMeantBy(file.name, extension);
    const named: NamedFile = { name: file.name, rightName, ...(read?.ok === true && { id: read.value.id }), good: file.name === rightName };
    return { file, read, named };
  });
  const names = namesOf('capability', all.map(({ named }) => named));
  return all.map(({ file, read, named }): CapabilityFile => {
    const path = `${folder}/${file.name}`;
    const { rightName } = named;
    const reportSameName = (): void => {
      const problem = names.sameNameAs(named);
      if (problem !== undefined) report(path, problem);
    };
    if (!file.ok || file.text.trim() === '') {
      report(path, file.ok ? 'is empty: put it back from git' : file.problem);
      reportSameName();
      return { file: path, rightName, claims: [], readWhole: false };
    }
    if (read?.ok !== true) {
      read?.problems.forEach((problem) => { report(path, problem); });
      if (!isNewer(file.text)) {
        report(path, `cannot be read as a capability: correct that, or put it back from git as it was, or take it out of ${folder}/ if it never was one`);
      }
      reportSameName();
      return { file: path, rightName, ...readableClaims(file.text) };
    }
    const capability = read.value;
    if (!named.good) report(path, isListed(file.name) ? names.isNotItsId(named, capability.id) : names.mustBeCalled(named));
    const claims = capability.claims.map((claim) => ({ ...claim, whole: claim }));
    return { file: path, rightName, capability, claims, readWhole: true };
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

// What is left to do about a claim when nobody has a record of it any more.
const addAgain = `take the claim out and add it again, and delete the records that ${inlineCommand('ctxdoc lint')} then names for it`;

/** To be read after the id of a change that has no record, with what to do when it cannot be put back. */
function howToPutBack({ changeId: id, recordedAt }: { changeId: string; recordedAt?: string | undefined }, names: Names, ifNobodyHasIt?: string): string {
  const end = ifNobodyHasIt === undefined || ifNobodyHasIt === '' ? '' : `. If nobody has that record, ${ifNobodyHasIt}`;
  if (recordedAt === undefined) return `: put it back, for example from git but not over another file${end}`;
  const name = `${recordedAt.slice(0, 10)}-${id}`;
  return `: put back ${documentPath('change', name)}, for example from git${names.ifTaken(`${name}${storeLayout.change.extension}`)}${end}`;
}

/** Why the change that a claim names did not bring it. When the record of that change cannot be read, nobody knows. */
function whyNotBroughtBy(claim: Claim, named: readonly KeptRecord[], its: ClaimRecords | undefined, causesOnly = false): string[] {
  const [first] = named;
  if (first === undefined) return [];
  const those = named.filter(({ record }) => record.delta.some((operation) => operation.op === 'add' && operation.claim.id === claim.id));
  const [one] = those;
  if (one === undefined) {
    return [`refers to change ${first.record.id}, and ${first.file} did not bring it${causesOnly ? '' : `: put back ${its?.added[0]?.claim.provenance.changeId ?? 'the id of the change that did'}`}`];
  }
  if (those.some(({ record }) => 'status' in record && record.status !== 'discarded')) return [];
  const wasDiscarded = `refers to change ${one.record.id}, and ${one.file} was discarded`;
  if (causesOnly) return [wasDiscarded];
  const putBack = 'put that record back from git as it was';
  return [claim.status === 'in-doubt' || isLeftInDoubt(its) ? `${wasDiscarded}: ${putBack}. Without it the claim stays in doubt` : `${wasDiscarded}: take the claim out, or ${putBack}`];
}

/** What the checks need of a claim. Only its id is sure to be there when its file fails the schema. */
interface CheckedClaim {
  id: string;
  status?: string | undefined;
  sources?: readonly unknown[] | undefined;
  provenance?: { changeId: string; recordedAt?: string | undefined } | undefined;
  /** The claim itself, when its file passes the schema. */
  whole?: Claim;
}

const readableClaim = z.object({
  id: claimId,
  status: z.string().optional().catch(undefined),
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

/** Whether all that is wrong in a change record can be that a newer version wrote it. */
function isOfNewerVersion(text: string): boolean {
  const parsed = parseDocument('changeRecord', text);
  return !parsed.ok && (parsed.onlyUnknown === true || isNewer(text));
}

function isNewer(text: string): boolean {
  const yaml = parseYaml(text);
  return yaml.ok && newerFormat(yaml.value) !== undefined;
}
