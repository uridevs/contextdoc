import { claimId, repositoryTarget, type Actor, type Anchor, type Capability, type ChangeRecord, type Claim } from '../model/schemas.js';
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
  actor: Actor;
}

/** What a target stands for. It is told to the person and not stored: nothing would read it. */
export interface Link {
  target: string;
  pieces: readonly AnchorPiece[];
}

/**
 * Ties a claim to the code that fulfils it, through a change record of origin manual (ADR-0017).
 * Every target is found before anything is written, so one wrong name leaves the store as it was.
 */
export async function linkClaim(
  context: LinkContext,
  input: LinkClaimInput,
): Promise<{ capability: string; changeRecord: ChangeRecord; changeFile: string; links: Link[] }> {
  assertClaimId(input.claim);
  if (input.targets.length === 0) {
    throw new CommandError('a link needs at least one target');
  }
  const { capability, claim } = await findClaim(context, input.claim);
  const { anchors, links } = await anchorsFor(context.anchoring, claim, input.targets);

  const changeId = context.ids.next('chg');
  const recordedAt = timestampOf(context.clock);
  const changeRecord: ChangeRecord = {
    contextdoc: 1,
    id: changeId,
    origin: 'manual',
    actor: input.actor,
    intent: `Link ${claim.id} of ${capability.id} to its code by hand.`,
    decisions: [],
    rules: [],
    refs: { commits: [] },
    files: [],
    delta: [{ op: 'link', claim: claim.id, anchors, recordedAt }],
    status: 'applied',
  };
  const linked = { ...claim, anchors: [...claim.anchors, ...anchors] };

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
  return { capability: capability.id, changeRecord, changeFile: documentPath('change', changeName), links };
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

async function anchorsFor(
  anchoring: Anchoring,
  claim: Claim,
  targets: readonly string[],
): Promise<{ anchors: Anchor[]; links: Link[] }> {
  const anchors: Anchor[] = [];
  const links: Link[] = [];
  const problems: string[] = [];
  for (const [index, target] of targets.entries()) {
    const hash = target.indexOf('#');
    if (hash <= 0 || hash === target.length - 1) {
      problems.push(`${target}: must be <path>#<symbol>, for example src/pricing.ts#priceOrder`);
      continue;
    }
    const checked = repositoryTarget.safeParse(target);
    if (!checked.success) {
      problems.push(...checked.error.issues.map((issue) => `${target}: ${issue.message}`));
      continue;
    }
    if (targets.indexOf(target) < index) {
      problems.push(`${target}: is given twice`);
      continue;
    }
    // Linking again would take a new fingerprint, and hide that the code changed under the claim.
    if (claim.anchors.some((anchor) => anchor.target === target)) {
      problems.push(`${target}: the claim is already linked to it`);
      continue;
    }
    const resolved = await anchoring.resolve({ path: target.slice(0, hash), symbol: target.slice(hash + 1) });
    if (resolved.ok) {
      anchors.push({ target, mode: 'body', fingerprint: resolved.fingerprint, lang: resolved.lang });
      links.push({ target, pieces: resolved.pieces });
    } else {
      problems.push(resolved.problem);
    }
  }
  if (problems.length > 0) {
    throw new CommandError(`${claim.id} was not linked`, problems);
  }
  return { anchors, links };
}
