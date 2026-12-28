import type { Actor, ChangeRecord, Claim, SourceRef } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import { problemsOfNewTexts } from '../model/texts.js';
import { validateModel } from '../model/validate.js';
import { timestampOf, type Clock } from '../ports/clock.js';
import type { IdSource } from '../ports/id-source.js';
import type { Store } from '../ports/store.js';
import { authorToStore } from './author.js';
import { readCapability } from './capabilities.js';
import { CommandError } from './command-error.js';
import { assertNamesCanBeStored, readRecorded } from './lint.js';

export interface ClaimContext {
  store: Store;
  clock: Clock;
  ids: IdSource;
}

export interface AddClaimInput {
  capability: string;
  kind: Claim['kind'];
  audience: Claim['audience'];
  text: string;
  sources: SourceRef[];
  alternatives: string[];
  actor: Actor;
  atCommit: string;
}

// ADR-0017: a claim typed by a person still enters through a change record, of origin
// manual, applied at once. The record is written first: if the second write fails, check and
// lint name a record without its claim, which has all that is needed to put the claim back.
export async function addClaim(
  context: ClaimContext,
  input: AddClaimInput,
): Promise<{ claim: Claim; changeRecord: ChangeRecord }> {
  if (input.sources.length === 0) {
    throw new CommandError('a claim needs at least one source');
  }
  if (input.alternatives.length > 0 && input.kind !== 'decision') {
    throw new CommandError('alternatives are accepted only for a decision');
  }
  const author = authorToStore(input.actor);
  return context.store.exclusively(() => addClaimBy(author, context, input));
}

async function addClaimBy(
  author: Actor,
  context: ClaimContext,
  input: AddClaimInput,
): Promise<{ claim: Claim; changeRecord: ChangeRecord }> {
  const capability = await readCapability(context.store, input.capability);
  assertNamesCanBeStored(await readRecorded(context.store));

  const changeId = context.ids.next('chg');
  const recordedAt = timestampOf(context.clock);
  const checkedClaim = validateModel('claim', {
    id: context.ids.next('clm'),
    kind: input.kind,
    audience: input.audience,
    text: input.text,
    ...(input.alternatives.length > 0 ? { alternatives: input.alternatives } : {}),
    status: 'inferred',
    anchors: [],
    sources: input.sources,
    provenance: { recordedBy: author, recordedAt, changeId, atCommit: input.atCommit },
  });
  const { text, alternatives, sources } = input;
  const problems = checkedClaim.ok ? problemsOfNewTexts({ text, alternatives, sources }) : checkedClaim.problems;
  if (!checkedClaim.ok || problems.length > 0) {
    throw new CommandError('the claim is not valid', problems);
  }
  const claim = checkedClaim.value;

  const changeRecord: ChangeRecord = {
    contextdoc: 1,
    id: changeId,
    origin: 'manual',
    actor: author,
    intent: `Add ${article(claim.kind)} ${claim.kind} to ${capability.id} by hand.`,
    decisions: [],
    rules: [],
    refs: { commits: [] },
    files: [],
    delta: [{ op: 'add', claim }],
    status: 'applied',
  };

  // Change records are kept as <date>-<id>, the layout of docs/architecture.md.
  await context.store.write('change', `${recordedAt.slice(0, 10)}-${changeId}`, serializeDocument('changeRecord', changeRecord));
  await context.store.write(
    'capability',
    capability.id,
    serializeDocument('capability', { ...capability, claims: [...capability.claims, claim] }),
  );
  return { claim, changeRecord };
}

function article(word: string): string {
  return /^[aeiou]/.test(word) ? 'an' : 'a';
}
