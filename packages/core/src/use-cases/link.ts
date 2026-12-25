import { claimId, repositoryTarget, type Actor, type Anchor, type Capability, type ChangeRecord, type Claim, type TestRef, type TestStrength } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import type { AnchorPiece, Anchoring } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { documentPath } from '../ports/store.js';
import { readListedCapability } from './capabilities.js';
import type { ClaimContext } from './claims.js';
import { CommandError } from './command-error.js';

export interface LinkContext extends ClaimContext {
  anchoring: Anchoring;
}

export interface LinkClaimInput {
  claim: string;
  /** Each one "<path>#<symbol>", with the path relative to the repository root. */
  targets: readonly string[];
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
  pieces: readonly AnchorPiece[];
}

/**
 * Ties a claim to the code that fulfils it and to the tests that are about it, through a change
 * record of origin manual (ADR-0017).
 * Every target is found before anything is written, so one wrong name leaves the store as it was.
 */
export async function linkClaim(
  context: LinkContext,
  input: LinkClaimInput,
): Promise<{ capability: string; changeRecord: ChangeRecord; changeFile: string; links: Link[]; tests: Link[] }> {
  assertClaimId(input.claim);
  const testsToLink = input.tests ?? [];
  if (input.targets.length === 0 && testsToLink.length === 0) {
    throw new CommandError('a link needs at least one target');
  }
  const { capability, claim } = await findClaim(context, input.claim);
  // A test cannot say why (ADR-0012).
  if (testsToLink.length > 0 && claim.kind !== 'rule' && claim.kind !== 'edge-case') {
    throw new CommandError(`${claim.id} is a ${claim.kind}: only a rule or an edge case can be tied to tests`);
  }
  const code = await anchorsFor(context.anchoring, claim, input.targets);
  const tests = await testRefsFor(context.anchoring, claim, testsToLink);
  const problems = [...code.problems, ...tests.problems];
  if (problems.length > 0) {
    throw new CommandError(`${claim.id} was not linked`, problems);
  }
  const { made: anchors } = code;
  const { made: testRefs } = tests;

  const changeId = context.ids.next('chg');
  const recordedAt = timestampOf(context.clock);
  const changeRecord: ChangeRecord = {
    contextdoc: 1,
    id: changeId,
    origin: 'manual',
    actor: input.actor,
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
    anchors: [...claim.anchors, ...anchors],
    ...(testRefs.length > 0 ? { tests: [...(claim.tests ?? []), ...testRefs] } : {}),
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
  await context.store.write('capability', capability.id, capabilityText);
  const changeFile = documentPath('change', changeName);
  return { capability: capability.id, changeRecord, changeFile, links: code.links, tests: tests.links };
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

async function findClaim({ store }: LinkContext, id: string): Promise<{ capability: Capability; claim: Claim }> {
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
    throw new CommandError(`claim ${id} is in more than one place (${places}): run ctxdoc lint`);
  }
  return first;
}

/** What the targets of one kind gave: what to store, what to tell, and why some cannot be tied. */
interface Found<T> {
  made: T[];
  links: Link[];
  problems: string[];
}

async function anchorsFor(anchoring: Anchoring, claim: Claim, targets: readonly string[]): Promise<Found<Anchor>> {
  const found: Found<Anchor> = { made: [], links: [], problems: [] };
  for (const [index, target] of targets.entries()) {
    const problem = problemOfTarget(target, '<path>#<symbol>, for example src/pricing.ts#priceOrder', targets.slice(0, index), claim.anchors);
    if (problem !== undefined) {
      found.problems.push(problem);
      continue;
    }
    const [path, symbol] = splitTarget(target);
    const resolved = await anchoring.resolve({ path, symbol });
    if (resolved.ok) {
      found.made.push({ target, mode: 'body', fingerprint: resolved.fingerprint, lang: resolved.lang });
      found.links.push({ target, pieces: resolved.pieces });
    } else {
      found.problems.push(resolved.problem);
    }
  }
  return found;
}

async function testRefsFor(anchoring: Anchoring, claim: Claim, tests: readonly TestToLink[]): Promise<Found<TestRef>> {
  const found: Found<TestRef> = { made: [], links: [], problems: [] };
  const targets = tests.map(({ target }) => target);
  for (const [index, { target, strength }] of tests.entries()) {
    const form = '<path>#<title of the test>, for example test/pricing.test.ts#rounds half a cent up';
    const problem = problemOfTarget(target, form, targets.slice(0, index), claim.tests ?? []);
    if (problem !== undefined) {
      found.problems.push(problem);
      continue;
    }
    const [path, title] = splitTarget(target);
    const resolved = await anchoring.resolveTest({ path, title });
    if (!resolved.ok) {
      found.problems.push(resolved.problem);
    } else if (resolved.stoppedBy !== undefined && strength !== 'none') {
      const { word, line } = resolved.stoppedBy;
      found.problems.push(
        `${target}: does not run, because of the "${word}" in line ${String(line)}, so it proves nothing: it can only be tied with strength none`,
      );
    } else {
      found.made.push({ target, fingerprint: resolved.fingerprint, strength, strengthSource: 'person' });
      found.links.push({ target, pieces: resolved.pieces });
    }
  }
  return found;
}

/** Why a target is refused before it is looked for. */
function problemOfTarget(
  target: string,
  form: string,
  before: readonly string[],
  linked: readonly { target: string }[],
): string | undefined {
  const [path, name] = splitTarget(target);
  if (path === '' || name === '') return `${target}: must be ${form}`;
  const checked = repositoryTarget.safeParse(target);
  if (!checked.success) return `${target}: ${checked.error.issues.map((issue) => issue.message).join('; ')}`;
  if (before.includes(target)) return `${target}: is given twice`;
  // Linking again would take a new fingerprint, and hide that the code changed under the claim.
  return linked.some((one) => one.target === target) ? `${target}: the claim is already linked to it` : undefined;
}

/** The path and the name. A name can have a # too: the title of a test, or a private method. */
export function splitTarget(target: string): [path: string, name: string] {
  const hash = target.indexOf('#');
  return hash === -1 ? [target, ''] : [target.slice(0, hash), target.slice(hash + 1)];
}
