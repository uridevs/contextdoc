import { claimId, repositoryTarget, type Actor, type Anchor, type AnchorMode, type Capability, type ChangeRecord, type Claim, type TestRef, type TestStrength } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import { inlineCommand, asCommand, whyNotOneLine } from '../model/texts.js';
import type { AnchorPiece, AnchorResolution, Anchoring, FileResolution, SignatureResolution, TestResolution } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { documentPath } from '../ports/store.js';
import { reaffirmIt, unlinkIt } from './answer-commands.js';
import { tiesNotTold, type TieNotThere } from './as-recorded.js';
import { authorToStore } from './author.js';
import { readListedCapability } from './capabilities.js';
import type { ClaimContext } from './claims.js';
import { CommandError } from './command-error.js';
import { assertNamesCanBeStored, assertRetirementAllows, readRecorded, tiesNotThereOf, whyNotEveryAnswer } from './lint.js';

export interface LinkContext extends ClaimContext {
  anchoring: Anchoring;
}

export interface LinkClaimInput {
  claim: string;
  /** Each one "<path>#<symbol>", or "<path>" for a whole file, with the path relative to the repository root. */
  targets: readonly string[];
  /** Only the signature of every target counts, and not the whole piece (ADR-0022). */
  signature?: boolean;
  tests?: readonly TestToLink[];
  actor: Actor;
}

export interface TestToLink {
  /** "<path>#<title>", with the title as it is written in the file (ADR-0021). */
  target: string;
  /** What the person says that the test proves. The tool never works it out. */
  strength: TestStrength;
}

/** What a target stands for. It is told to the person and not stored: nothing would read it. */
export interface Link {
  target: string;
  /** Empty for a whole file. */
  pieces: readonly AnchorPiece[];
}

/** The same for code, with what counts of it and what a signature does not see. */
export interface CodeLink extends Link, Partial<Pick<Extract<SignatureResolution, { ok: true }>, 'leavesOut' | 'returnsNotWritten'>> {
  mode: AnchorMode;
}

/**
 * Ties a claim to the code that fulfils it and to the tests that are about it, through a change
 * record of origin manual (ADR-0017).
 * Every target is found before anything is written, so one wrong name leaves the store as it was.
 */
export async function linkClaim(
  context: LinkContext,
  input: LinkClaimInput,
): Promise<{ capability: string; changeRecord: ChangeRecord; changeFile: string; links: CodeLink[]; tests: Link[] }> {
  assertClaimId(input.claim);
  const testsToLink = input.tests ?? [];
  if (input.targets.length === 0 && testsToLink.length === 0) {
    throw new CommandError('a link needs at least one target');
  }
  if (input.signature === true && input.targets.length === 0) {
    throw new CommandError('a signature needs at least one target in the code');
  }
  const author = authorToStore(input.actor);
  // The code is read before the store is taken, because it takes much longer than the rest, and the claim
  // before the code, to say first what is wrong with it.
  const { claim } = await findClaimToLink(context, input.claim, testsToLink);
  const code = await anchorsFor(context.anchoring, claim, input.targets, input.signature === true);
  const tests = await testRefsFor(context.anchoring, claim, testsToLink);
  assertCanLink(claim, [...code.problems, ...tests.problems]);
  const written = await context.store.exclusively(() => tie(author, context, input, code.made, tests.made));
  return { ...written, links: code.links, tests: tests.links };
}

/** Ties a claim to what was found in the code. The claim is read again: another command may have changed it since. */
async function tie(
  author: Actor,
  context: LinkContext,
  input: LinkClaimInput,
  anchors: Anchor[],
  testRefs: TestRef[],
): Promise<{ capability: string; changeRecord: ChangeRecord; changeFile: string }> {
  const { capability, claim, notThere, whyUntold } = await findClaimToLink(context, input.claim, input.tests ?? []);
  // Only here: before the store was taken, another link could be between its two writes.
  const code = anchors.map((tie) => putBack(claim, tie, notThere));
  const tests = testRefs.map((tie) => putBack(claim, tie, notThere));
  const isUntold = [...code, ...tests].some(({ tie, problem }) => problem !== undefined && itsIn(notThere, tie)?.in === 'untold');
  assertCanLink(claim, [
    ...(isUntold ? whyUntold.map((why) => `${claim.id} ${why}`) : []),
    ...anchors.flatMap(({ target }) => problemOfLinkedCode(claim, target) ?? []),
    ...testRefs.flatMap(({ target }) => problemOfLinkedTest(claim, target) ?? []),
    ...[...code, ...tests].flatMap(({ problem }) => problem ?? []),
  ]);

  const changeId = context.ids.next('chg');
  const recordedAt = timestampOf(context.clock);
  const changeRecord: ChangeRecord = {
    contextdoc: 1,
    id: changeId,
    origin: 'manual',
    actor: author,
    intent: `Link ${claim.id} of ${capability.id} to ${whatIsLinked(anchors, testRefs)} by hand.`,
    decisions: [],
    rules: [],
    refs: { commits: [] },
    files: [],
    delta: [
      {
        op: 'link',
        claim: claim.id,
        ...(anchors.length > 0 ? { anchors } : {}),
        ...(testRefs.length > 0 ? { tests: testRefs } : {}),
        recordedAt,
      },
    ],
    status: 'applied',
  };
  const linked = {
    ...claim,
    anchors: [...claim.anchors, ...code.map(({ tie }) => tie)],
    ...(testRefs.length > 0 ? { tests: [...(claim.tests ?? []), ...tests.map(({ tie }) => tie)] } : {}),
  };

  // Both texts are ready before the first write, and the record goes first: if the second write
  // fails there is a record of a link that is not there, never a link that nobody made.
  const changeText = serializeDocument('changeRecord', changeRecord);
  const capabilityText = serializeDocument('capability', {
    ...capability,
    claims: capability.claims.map((item) => (item === claim ? linked : item)),
  });
  // Change records are kept as <date>-<id>, the layout of docs/architecture.md.
  const changeName = `${recordedAt.slice(0, 10)}-${changeId}`;
  await context.store.write('change', changeName, changeText);
  const changeFile = documentPath('change', changeName);
  await afterItsRecord(context.store.write('capability', capability.id, capabilityText), { claim: claim.id, what: 'link', changeFile });
  return { capability: capability.id, changeRecord, changeFile };
}

/**
 * How a tie goes in the claim, or why it cannot. One that the records have and the claim does not is only put back, with a
 * value that they have: a new one would hide that what it is tied to changed. For a new one, a person lets go of it first.
 */
function putBack<T extends Anchor | TestRef>(claim: Claim, made: T, notThere: readonly TieNotThere[]): { tie: T; problem?: string } {
  const its = itsIn(notThere, made);
  if (its === undefined) return { tie: made };
  const those = its.ties as readonly { file: string; tie: T }[];
  const ties = those.map(({ tie }) => tie);
  const refused = (why: string, file = its.file): { tie: T; problem: string } => ({ tie: made, problem: `${made.target}: ${file} has that tie of the claim${why}` });
  // Each step to the end. A claim that lacks a tie is in doubt, and letting go of it does not clear that.
  const orLetGo = (): string => {
    const unlink = unlinkIt(claim.id, 'mode' in made ? { code: [made.target] } : { tests: [made.target] });
    const andThen = claim.status === 'proposed' ? '' : `, and then, if the claim is in doubt and it is still true, a person on the list of who can answer says so: ${reaffirmIt(claim.id)}`;
    return `, or let go of it: ${unlink}. Then run this link again${andThen}`;
  };
  if ('mode' in made && ties.every((tie) => 'mode' in tie && tie.mode !== made.mode)) {
    return refused(`, and what counts there is ${made.mode === 'body' ? `${linkedTo.signature}: give it with` : `${linkedTo.body}: give it without`} --signature${orLetGo()}`);
  }
  const same = those.filter(({ tie }) => tie.fingerprint === made.fingerprint);
  const [first] = same;
  if (first === undefined) {
    const another = ' with another value than the one of now, ';
    return refused(another + (its.in === 'untold' ? 'and until then nobody can tell whether it was let go, so a new link could hide a change' : 'so a new link could hide a change: put it back in the claim as it is there') + orLetGo());
  }
  // To change how much a test proves is not to link it (ADR-0025).
  const strengthOf = (tie: T): TestStrength | undefined => ('strength' in tie ? tie.strength : undefined);
  const found = same.find(({ tie }) => strengthOf(tie) === strengthOf(made));
  // Only an answer that counts says whether somebody accepted it.
  if (found !== undefined) return { tie: its.in === 'answer' || its.in === 'last-answer' ? found.tie : made };
  const strength = strengthOf(first.tie);
  return refused((strength === undefined ? ' with no strength: put it back in the claim as it is there' : ` with strength ${strength}: give that one`) + orLetGo(), first.file);
}

function itsIn(notThere: readonly TieNotThere[], tie: Anchor | TestRef): TieNotThere | undefined {
  const its: TieNotThere['kind'] = 'mode' in tie ? 'anchors' : 'tests';
  return notThere.find(({ target, kind }) => target === tie.target && kind === its);
}

/** The write of a claim whose record is already saved. When it fails, that is said too, with what to do. */
export async function afterItsRecord(write: Promise<void>, { claim, what, changeFile, needsReview = false }: { claim: string; what: 'link' | 'answer'; changeFile: string; needsReview?: boolean }): Promise<void> {
  try {
    await write;
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    throw new CommandError(`${error.message}. Claim ${claim} did not change, and only the record of the ${what} was saved, in ${changeFile}`, [
      ...error.problems,
      what === 'link'
        // eslint-disable-next-line no-restricted-syntax -- The advice is to retry link, not to run check.
        ? 'then run this again: until then the claim is not tied to what that record says, also when ctxdoc check names nothing'
        : needsReview
          ? `then run this again: the answer is saved with a new record. If you want to check the claim first, run: ${asCommand('ctxdoc check', true)}`
          : 'then run this again: the answer is saved with a new record, and the one of now does no harm',
    ]);
  }
}

function assertCanLink(claim: Claim, problems: readonly string[]): void {
  if (problems.length > 0) {
    throw new CommandError(`${claim.id} was not linked`, problems);
  }
}

function whatIsLinked(anchors: readonly Anchor[], tests: readonly TestRef[]): string {
  return [...(anchors.length > 0 ? ['its code'] : []), ...(tests.length > 0 ? ['its tests'] : [])].join(' and ');
}

export function assertClaimId(id: string): void {
  const checked = claimId.safeParse(id);
  if (!checked.success) {
    throw new CommandError(`${id} is not a claim id`, checked.error.issues.map((issue) => issue.message));
  }
}

async function findClaimToLink(
  context: LinkContext,
  id: string,
  tests: readonly TestToLink[],
): Promise<{ capability: Capability; claim: Claim; notThere: TieNotThere[]; whyUntold: string[] }> {
  const found = await findClaim(context, id);
  const { claim } = found;
  const recorded = await readRecorded(context.store);
  assertNamesCanBeStored(recorded);
  assertRetirementAllows(claim, recorded, found.capability.id);
  const { kind } = found.claim;
  // A test cannot say why (ADR-0012).
  if (tests.length > 0 && kind !== 'rule' && kind !== 'edge-case') {
    throw new CommandError(`${id} is a ${kind}: only a rule or an edge case can be tied to tests`);
  }
  const untold = tiesNotTold(claim, recorded.byClaim.get(id));
  return { ...found, notThere: [...tiesNotThereOf(claim, recorded), ...untold], whyUntold: whyNotEveryAnswer(claim, recorded) };
}

export async function findClaim({ store }: Pick<ClaimContext, 'store'>, id: string): Promise<{ capability: Capability; claim: Claim }> {
  const found: { capability: Capability; claim: Claim }[] = [];
  for (const listed of await store.list('capability')) {
    const capability = await readListedCapability(store, listed);
    found.push(...capability.claims.filter((claim) => claim.id === id).map((claim) => ({ capability, claim })));
  }
  const [first] = found;
  if (first === undefined) {
    throw new CommandError(`claim ${id} does not exist in any capability`);
  }
  if (found.length > 1) {
    const places = found.map(({ capability }) => capability.id).join(', ');
    throw new CommandError(`claim ${id} is in more than one place (${places}): run ${inlineCommand('ctxdoc lint')}`);
  }
  return first;
}

/** What the targets of one kind gave: what to store, what to tell, and why some cannot be tied. */
interface Found<T, L extends Link = Link> {
  made: T[];
  links: L[];
  problems: string[];
}

const example = 'src/pricing.ts#priceOrder';
const linkedTo: Readonly<Record<AnchorMode, string>> = { body: 'the whole piece', signature: 'its signature', file: 'the whole file' };

async function anchorsFor(
  anchoring: Anchoring,
  claim: Claim,
  targets: readonly string[],
  signature: boolean,
): Promise<Found<Anchor, CodeLink>> {
  const found: Found<Anchor, CodeLink> = { made: [], links: [], problems: [] };
  for (const [index, target] of targets.entries()) {
    const isFile = target !== '' && !target.includes('#');
    const form = `<path>#<symbol>, for example ${example}, or only the <path> of a whole file`;
    let problem = problemOfNewTarget(target) ?? problemOfTarget(target, isFile || hasPathAndName(target) ? undefined : form, targets.slice(0, index));
    problem ??= problemOfLinkedCode(claim, target);
    if (isFile && signature) problem ??= `${target}: a whole file has no signature: name something in it, for example ${example}`;
    if (problem !== undefined) {
      found.problems.push(problem);
      continue;
    }
    const mode = isFile ? 'file' : signature ? 'signature' : 'body';
    const resolved = await resolveAnchor(anchoring, target, mode);
    if (resolved.ok) {
      found.made.push({ target, mode, fingerprint: resolved.fingerprint });
      found.links.push({
        target,
        mode,
        pieces: 'pieces' in resolved ? resolved.pieces : [],
        ...('leavesOut' in resolved ? { leavesOut: resolved.leavesOut, returnsNotWritten: resolved.returnsNotWritten } : {}),
      });
    } else {
      found.problems.push(resolved.problem);
    }
  }
  return found;
}

/** Reads the part of the code that counts for a target of that mode, under the rules of a stored value when they are given. */
export function resolveAnchor(
  anchoring: Anchoring,
  target: string,
  mode: AnchorMode,
  rules?: string,
): Promise<AnchorResolution | SignatureResolution | FileResolution> {
  const [path, symbol] = splitTarget(target);
  switch (mode) {
    case 'body':
      return anchoring.resolve({ path, symbol }, rules);
    case 'signature':
      return anchoring.resolveSignature({ path, symbol }, rules);
    case 'file':
      return anchoring.resolveFile(path, rules);
  }
}

async function testRefsFor(anchoring: Anchoring, claim: Claim, tests: readonly TestToLink[]): Promise<Found<TestRef>> {
  const found: Found<TestRef> = { made: [], links: [], problems: [] };
  const targets = tests.map(({ target }) => target);
  for (const [index, { target, strength }] of tests.entries()) {
    const form = '<path>#<title of the test>, for example test/pricing.test.ts#rounds half a cent up';
    const unseen = problemOfNewTarget(target);
    const inTitle = whyNotOneLine(splitTarget(target)[1]) !== undefined;
    const problem =
      (unseen !== undefined && inTitle ? `${unseen}: a test with such a title cannot be tied by its title` : unseen) ??
      problemOfTarget(target, hasPathAndName(target) ? undefined : form, targets.slice(0, index)) ??
      problemOfLinkedTest(claim, target);
    if (problem !== undefined) {
      found.problems.push(problem);
      continue;
    }
    const [path, title] = splitTarget(target);
    const resolved = await anchoring.resolveTest({ path, title });
    if (!resolved.ok) {
      found.problems.push(resolved.problem);
    } else if (resolved.stoppedBy !== undefined && strength !== 'none') {
      found.problems.push(`${target}: ${whyItDoesNotRun(resolved.stoppedBy)}, so it proves nothing: it can only be tied with strength none`);
    } else {
      found.made.push({ target, fingerprint: resolved.fingerprint, strength });
      found.links.push({ target, pieces: resolved.pieces });
    }
  }
  return found;
}

/** To be read after a test that is written not to run. */
export function whyItDoesNotRun({ word, line }: NonNullable<Extract<TestResolution, { ok: true }>['stoppedBy']>): string {
  return `does not run, because ${word === undefined ? 'it has no code to run' : `of the "${word}"`} in line ${String(line)}`;
}

/** Only for a target that is going to be stored: one that already is, or the file asked for in show, is read as it is. */
function problemOfNewTarget(target: string): string | undefined {
  const why = whyNotOneLine(target);
  return why === undefined ? undefined : `${target}: ${why}`;
}

/** Why a target is refused before it is looked for. The form is the one it should have, when it does not. */
export function problemOfTarget(target: string, form: string | undefined, before: readonly string[]): string | undefined {
  if (form !== undefined) return `${target}: must be ${form}`;
  const checked = repositoryTarget.safeParse(target);
  if (!checked.success) return `${target}: ${checked.error.issues.map((issue) => issue.message).join('; ')}`;
  return before.includes(target) ? `${target}: is given twice` : undefined;
}

/** One mode for each target: whatever changes a signature also changes the whole piece. */
function problemOfLinkedCode(claim: Claim, target: string): string | undefined {
  const linked = claim.anchors.find((anchor) => anchor.target === target);
  return linked === undefined ? undefined : `${alreadyLinked(target)}, and what counts is ${linkedTo[linked.mode]}`;
}

function problemOfLinkedTest(claim: Claim, target: string): string | undefined {
  return claim.tests?.some((test) => test.target === target) === true ? alreadyLinked(target) : undefined;
}

/** Linking again would take a new fingerprint, and hide that the code changed under the claim. */
function alreadyLinked(target: string): string {
  return `${target}: the claim is already linked to it`;
}

function hasPathAndName(target: string): boolean {
  return splitTarget(target).every((part) => part !== '');
}

/** The path and the name. A name can have a # too: the title of a test, or a private method. */
export function splitTarget(target: string): [path: string, name: string] {
  const hash = target.indexOf('#');
  return hash === -1 ? [target, ''] : [target.slice(0, hash), target.slice(hash + 1)];
}
