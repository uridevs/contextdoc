import type { Anchor, AnchorMode, Claim, TestRef } from '../model/schemas.js';
import type { Anchoring, Unresolved, UnresolvedReason } from '../ports/anchoring.js';
import { documentPath } from '../ports/store.js';
import { CommandError } from './command-error.js';
import { resolveAnchor, splitTarget } from './link.js';
import { inDoubtSince, isAsConfirmed, retiredBy, type WayBack } from './as-recorded.js';
import { retirementProblem, whyNotWhatIsRecorded, type Recorded } from './lint.js';
import { tiesPutBack, wayBackOfATie, whatToDoAbout, withItsTies, type CodeToMend, ifNobodyHasTheRecord, letGoNow, whatComesFirst, withRetirementAdvice } from './reaffirmable.js';

/** Something that a claim is tied to and is not as it was, or cannot be read or compared. */
export interface Reason {
  target: string;
  problem: string;
}

export interface CodeReason extends Reason {
  /** False when it cannot be read or compared, and so nobody can know whether it changed. */
  inDoubt: boolean;
}

/** What there is to say of a claim: what puts it in doubt or leaves it not checked, and what has to be looked at all the same. */
export interface Why {
  /** Why it is not what its change records say, each to be read after its id. Any of them puts it in doubt. */
  records: string[];
  /** Why the doubt that is stored does not end with the code as it was: a tie was let go meanwhile (ADR-0025). */
  letGo?: string;
  code: CodeReason[];
  /** None of them changes what is shown of it (ADR-0025). */
  tests: Reason[];
  /** What to do about a claim in doubt, to be read by itself. Not there when its reasons already say it. */
  whatToDo?: string;
}

/** `not-checked` is never stored: it is a claim with code that could not be read or compared, or was not looked at. */
export type ShownStatus = Claim['status'] | 'not-checked';

/** A claim as every command shows it: its status is the one that is shown, and not always the one that is stored. */
export interface ShownClaim extends Omit<Claim, 'status'> {
  status: ShownStatus;
  /** Only in a claim that has no code and could have some: it informs, and takes no place of its status (ADR-0025). */
  notTied?: true;
  /** Only when there is something to say. */
  why?: Why;
}

/** ADR-0025: only a claim with both the stored status and a counted retirement is shown as retired. */
export function isShownRetired(claim: Claim, { byClaim, people }: Pick<Recorded, 'byClaim' | 'people'>): boolean {
  return claim.status === 'retired' && retiredBy(claim, byClaim.get(claim.id), people) !== undefined;
}

/** The status as a person reads it, with the mark of a claim that is tied to no code. */
export function statusInWords({ status, notTied }: Pick<ShownClaim, 'status' | 'notTied'>): string {
  return notTied === true ? `${status}, not tied` : status;
}

/** Whether a claim has that mark. What a capability is for is not in one piece of code. A test is not code. */
export function isNotTied({ kind, anchors }: Claim): boolean {
  return anchors.length === 0 && kind !== 'purpose';
}

/** The reasons as a person reads them, one for each line, in the order in which every command gives them, and what to do. */
export function linesOfWhy(claim: ShownClaim): string[] {
  const whatToDo = claim.why?.whatToDo;
  return [...linesOfReasons(claim), ...(whatToDo === undefined ? [] : [`What to do: ${whatToDo}`])];
}

/** Without what to do, for a question: whoever answers it is already doing something. */
export function linesOfReasons(claim: ShownClaim): string[] {
  const last = lastConfirmed(claim);
  const { records, letGo, code, tests }: Why = claim.why ?? { records: [], code: [], tests: [] };
  return [
    ...records.map((reason) => `In doubt: it ${reason}`),
    ...(letGo === undefined ? [] : [`In doubt: ${letGo}`]),
    ...code.map(({ target, problem, inDoubt }) => `${inDoubt ? 'In doubt' : 'Not checked'}: ${target}: ${problem}`),
    ...(last === undefined ? [] : [last]),
    ...tests.map(({ target, problem }) => `To review: ${target}: ${problem}`),
  ];
}

/** Who confirmed a claim, or who did it last when it is in doubt or not checked: then it does not say that the claim is good. */
export function lastConfirmed({ status, provenance: { confirmedBy, confirmedAt } }: ShownClaim): string | undefined {
  if (confirmedBy === undefined) return undefined;
  const who = `${confirmedBy.name}${confirmedAt === undefined ? '' : ` on ${confirmedAt.slice(0, 10)}`}`;
  if (status === 'confirmed') return `Confirmed by ${who}`;
  return status === 'in-doubt' || status === 'not-checked' ? `Last confirmed by ${who}, which says nothing of its code as it is now` : undefined;
}

/** Whether a person accepted a test of a claim as it is shown (ADR-0025). If the test has changed since, that is among the reasons. */
export function isAccepted({ acceptedIn }: TestRef): boolean {
  return acceptedIn !== undefined;
}

/**
 * A claim without who confirmed it nor which of its tests were accepted, for when it is not what its records say or not as it
 * was confirmed: then a name would stand next to what that person never saw, or be what somebody wrote by hand.
 */
function withoutWhoConfirmed(claim: Claim): Claim {
  const without = { ...claim, provenance: { ...claim.provenance } };
  delete without.provenance.confirmedBy;
  delete without.provenance.confirmedAt;
  if (claim.tests === undefined) return without;
  return { ...without, tests: claim.tests.map((test) => { const its = { ...test }; delete its.acceptedIn; return its; }) };
}

/**
 * What is shown of each claim, and why (ADR-0025, "What is shown"). It is worked out each time and never
 * stored, and this is the only place that does it: every command that prints a status asks here.
 * With no anchoring the code is not looked at: a claim that is tied to code is not checked, and only the records can
 * put one in doubt.
 */
export async function shownClaims(claims: readonly { claim: Claim; capability: string }[], recorded: Recorded, anchoring?: Anchoring, asking: Asking = {}): Promise<ShownClaim[]> {
  // What a retired claim is tied to counts for nothing any more (ADR-0026).
  const looked = claims.map(({ claim }) => claim).filter((claim) => !isShownRetired(claim, recorded) && retirementProblem(claim, recorded) === undefined);
  // Also at the code of the ties that they lack: what to do depends on it.
  const found = anchoring === undefined ? undefined : await lookAt([...looked, ...looked.map((claim) => tiesPutBack(claim, recorded))], anchoring);
  return claims.map(({ claim, capability }) => shownAs(claim, recorded, found, asking, documentPath('capability', capability)));
}

/** How a tie is now, in the few words that a question needs. Code that a claim cannot be tied to counts as not there, and what cannot be compared, as what cannot be read. */
export interface TieNow {
  is: 'same' | 'changed' | 'not-there' | 'cannot-be-read';
  /** The value that it has now, when it has one. */
  now?: string;
}

type Ties = Pick<Claim, 'anchors' | 'tests'>;

/** What is shown of one claim and how each of its ties is now, by one look at the code. The others are ties that it does not have. */
export async function shownWithItsTies(claim: Claim, others: Ties, recorded: Recorded, anchoring: Anchoring, asking: Asking = {}): Promise<{ shown: ShownClaim; nowOf: (tie: Anchor | TestRef) => TieNow; toMend: CodeToMend[] }> {
  const found = await lookAt([claim, others, tiesPutBack(claim, recorded)], anchoring);
  const nowOf = (tie: Anchor | TestRef): TieNow => {
    const its = found.get(tie);
    if (its === undefined) throw new Error('a tie was not looked at');
    switch (its.is) {
      case 'same':
      case 'changed':
        return { is: its.is, now: its.now };
      case 'not-there':
      case 'cannot-be-tied':
        return { is: 'not-there' };
      case 'cannot-be-read':
      case 'cannot-be-compared':
      case 'without-title':
        return { is: 'cannot-be-read' };
    }
  };
  return { shown: shownAs(claim, recorded, found, asking), nowOf, toMend: toMendIn(withItsTies(claim, recorded), found) };
}

/** The code of a claim that nobody can take as it is now: it is not there, or cannot be read or compared. */
function toMendIn({ anchors }: Claim, found: ReadonlyMap<Anchor | TestRef, Found>): CodeToMend[] {
  return anchors.flatMap((anchor): CodeToMend[] => {
    const its = found.get(anchor);
    const reason = problemOf(anchor, its);
    if (its === undefined || reason === undefined || its.is === 'changed') return [];
    return [{ target: anchor.target, problem: reason.problem, is: reason.inDoubt ? 'not-there' : 'cannot-be-read' }];
  });
}

/** With nothing found the code was not looked at. */
/** Which question asks, when one does. `lettingGo`: of unlink, the code that its yes lets go of. */
interface Asking {
  reviewing?: 'reaffirm' | 'correct';
  lettingGo?: readonly string[];
  retiring?: true;
}

/** How a tie that is lacking comes back, as that question can say it. */
function wayBackAsAsked(claim: Claim, recorded: Recorded, toMend: readonly CodeToMend[] | undefined, { lettingGo, reviewing }: Asking): WayBack {
  const wayBack = wayBackOfATie(claim, recorded, toMend);
  if (wayBack === 'a-yes' && reviewing === 'correct') return 'correct-yes';
  if (wayBack !== 'what-to-do' || lettingGo === undefined || toMend === undefined) return wayBack;
  const isAllLetGo = toMend.length > 0 && toMend.every(({ target }) => lettingGo.includes(target)) && whatComesFirst(claim, recorded, []) === undefined;
  return isAllLetGo ? 'after-this-yes' : 'not-after-this-yes';
}

function shownAs(claim: Claim, recorded: Recorded, found: ReadonlyMap<Anchor | TestRef, Found> | undefined, asking: Asking = {}, claimFile?: string): ShownClaim {
  if (isShownRetired(claim, recorded)) return claim;
  const retirement = retirementProblem(claim, recorded, asking.retiring === true ? 'cause' : 'display', claimFile);
  if (retirement !== undefined) {
    return { ...withoutWhoConfirmed(claim), status: 'in-doubt', why: { records: [retirement], code: [], tests: [] } };
  }
  const toMend = found === undefined ? undefined : toMendIn(withItsTies(claim, recorded), found);
  // Its question says itself what its yes does with a record that is not there, and sends to do nothing by hand.
  const ifNobody = asking.reviewing === undefined ? ifNobodyHasTheRecord(claim, recorded, toMend, true) : '';
  const correcting = asking.reviewing === 'correct' && claim.status !== 'proposed';
  const records = whyNotWhatIsRecorded(claim, recorded, { wayBack: wayBackAsAsked(claim, recorded, toMend, asking), ...(ifNobody !== undefined && { ifNobodyHasIt: ifNobody }), letGo: letGoNow(toMend), correcting, causesOnly: asking.retiring === true });
  const its = recorded.byClaim.get(claim.id);
  const since = inDoubtSince(claim, its);
  const tied = claim.anchors.flatMap((anchor) => problemOf(anchor, found?.get(anchor)) ?? []);
  // Of a tie that is lacking, only that its code cannot be taken: what to do with the claim speaks of it.
  const lacking = tiesPutBack(claim, recorded).anchors.flatMap((anchor) => (found?.get(anchor)?.is === 'changed' ? [] : (problemOf(anchor, found?.get(anchor)) ?? [])));
  const code = [...tied, ...lacking];
  const same = tied.length === 0 ? whatIsTheSame(claim.anchors) : undefined;
  const tests = (claim.tests ?? []).flatMap((test) => problemOfTest(test, found?.get(test), same) ?? []);
  const inDoubt = claim.status === 'in-doubt' || records.length > 0 || code.some((reason) => reason.inDoubt);
  // The first that is true counts: one that changed is enough, whatever cannot be read (ADR-0025).
  const notChecked = found === undefined ? claim.anchors.length > 0 : code.length > 0;
  const next = inDoubt ? whatToDoAbout(claim, recorded, toMend) : undefined;
  const whatToDo = withRetirementAdvice(next, claim, recorded, tied.some(({ inDoubt }) => inDoubt));
  return {
    ...(records.length === 0 && isAsConfirmed(claim, its) ? claim : withoutWhoConfirmed(claim)),
    status: inDoubt ? 'in-doubt' : notChecked ? 'not-checked' : claim.status,
    ...(isNotTied(claim) && { notTied: true as const }),
    ...((since !== undefined || whatToDo !== undefined || records.length + code.length + tests.length > 0) && {
      why: { records, ...(since !== undefined && { letGo: letGoInDoubt(since, asking.reviewing === 'correct', asking.retiring === true) }), code, tests, ...(whatToDo !== undefined && { whatToDo }) },
    }),
  };
}

function letGoInDoubt(file: string, correcting = false, causesOnly = false): string {
  const why = `a tie was let go in ${file} while the claim was in doubt, or while some of its code could not be read or compared`;
  if (causesOnly) return why;
  return correcting
    ? `${why}: it stays in doubt also if everything goes back to what it was. A yes ends that doubt`
    : `${why}: it stays in doubt until a person on the list of who can answer says that it is still true, also if everything goes back to what it was`;
}

/** What there is now where a claim is tied. The words are not chosen here. */
type Found = { is: 'same' | 'changed'; now: string } | { is: UnresolvedReason; problem: string } | { is: 'without-title' };

type Looked = [tie: Anchor | TestRef, found: Found];

/** Looks at everything that the claims are tied to. */
async function lookAt(claims: readonly Ties[], anchoring: Anchoring): Promise<Map<Anchor | TestRef, Found>> {
  const asks = claims.flatMap(({ anchors, tests = [] }) => [
    ...anchors.map((tie) => ({ target: tie.target, ask: async (): Promise<Looked> => [tie, await lookAtCode(anchoring, tie)] })),
    ...tests.map((tie) => ({ target: tie.target, ask: async (): Promise<Looked> => [tie, await lookAtTest(anchoring, tie)] })),
  ]);
  return new Map(await fileByFile(asks));
}

/**
 * Asks for something of each target, file by file, whatever their order: many are of the same file, and who reads the
 * code keeps the last one. The answers are in the order of the targets.
 */
export async function fileByFile<T>(asks: readonly { target: string; ask: () => Promise<T> }[]): Promise<T[]> {
  const byFile = new Map<string, { index: number; ask: () => Promise<T> }[]>();
  for (const [index, { target, ask }] of asks.entries()) {
    const [path] = splitTarget(target);
    const its = byFile.get(path);
    if (its === undefined) byFile.set(path, [{ index, ask }]);
    else its.push({ index, ask });
  }
  const answers = new Array<T>(asks.length);
  for (const its of byFile.values()) {
    // Those of one file at once: it is read once for all of them, and one after another the waits add up.
    await Promise.all(its.map(async ({ index, ask }) => { answers[index] = await ask(); }));
  }
  return answers;
}

function lookAtCode(anchoring: Anchoring, { target, mode, fingerprint }: Anchor): Promise<Found> {
  return compared(resolveAnchor(anchoring, target, mode, rulesOf(fingerprint)), fingerprint);
}

async function lookAtTest(anchoring: Anchoring, { target, fingerprint }: TestRef): Promise<Found> {
  const [path, title] = splitTarget(target);
  if (title === '') return { is: 'without-title' };
  return compared(anchoring.resolveTest({ path, title }, rulesOf(fingerprint)), fingerprint);
}

async function compared(resolving: Promise<{ ok: true; fingerprint: string } | Unresolved>, fingerprint: string): Promise<Found> {
  const now = await orCannotBeRead(resolving);
  if (!now.ok) return { is: now.reason, problem: now.problem };
  return { is: now.fingerprint === fingerprint ? 'same' : 'changed', now: now.fingerprint };
}

/** With one more reason: the system does not let the file be read. The rest are looked at all the same. */
export async function orCannotBeRead<T>(resolving: Promise<T | Unresolved>): Promise<T | Unresolved> {
  try {
    return await resolving;
  } catch (error) {
    if (error instanceof CommandError) return { ok: false, reason: 'cannot-be-read', problem: error.message };
    throw error;
  }
}

/** The rules that a value was made with, which are written before it. What they are, only who reads the code knows (ADR-0023). */
export function rulesOf(fingerprint: string): string {
  return fingerprint.slice(0, Math.max(0, fingerprint.indexOf(':')));
}

const changedIn: Readonly<Record<AnchorMode, string>> = {
  body: 'has changed since it was linked (the whole piece counts)',
  signature: 'its signature has changed since it was linked',
  file: 'something in the file has changed since it was linked',
};

/** Said of a name that is there and cannot be tied to. Whether it is the same code, nobody knows. */
const nameIsLeft =
  'the file still has something with that name, but not something that a claim can be tied to: the code that was tied may be another thing now, or gone';

/** Why the code of an anchor has to be looked at, or undefined when what counts of it is as it was linked, or was not looked at. */
function problemOf({ target, mode }: Anchor, found: Found | undefined): CodeReason | undefined {
  const problem = wordsFor(found, { gone: 'the code is no longer there', changed: changedIn[mode] });
  // A name that is there for another thing counts as code that is not there.
  const inDoubt = found?.is === 'changed' || found?.is === 'not-there' || found?.is === 'cannot-be-tied';
  return problem === undefined ? undefined : { target, problem, inDoubt };
}

export const testIsGone = 'the test is no longer there';
export const namesNoTest = 'cannot be checked: it names no test';

/** The same for a test. One value covers its file without the other tests, so it cannot tell what changed in it (ADR-0021). */
function problemOfTest({ target }: TestRef, found: Found | undefined, same: string | undefined): Reason | undefined {
  const changed = 'the test, or something around it in its file, has changed since it was linked';
  const problem = wordsFor(found, { gone: testIsGone, changed: same === undefined ? changed : `${changed}, and not ${same}` });
  return problem === undefined ? undefined : { target, problem };
}

function wordsFor(found: Found | undefined, words: { gone: string; changed: string }): string | undefined {
  switch (found?.is) {
    case undefined:
    case 'same':
      return undefined;
    case 'changed':
      return words.changed;
    // For these two the problem is for who writes a target, and here nobody wrote one.
    case 'not-there':
      return words.gone;
    case 'cannot-be-tied':
      return nameIsLeft;
    case 'without-title':
      return namesNoTest;
    case 'cannot-be-read':
    case 'cannot-be-compared':
      return found.problem;
  }
}

/** What is known not to have changed when no anchor did: behind a signature, the code can be another. */
function whatIsTheSame(anchors: readonly Anchor[]): string | undefined {
  if (anchors.length === 0) return undefined;
  return anchors.some(({ mode }) => mode === 'signature') ? 'the signature of the code' : 'the code';
}
