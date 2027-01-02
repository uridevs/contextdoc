import * as z from 'zod';
import { hasNameIn, intentOfPeople, personNames } from './person-names.js';

// The model of docs/architecture.md, as it stands in milestone 1. Behaviors and derived sections
// arrive in milestone 5 as optional fields. Object keys are listed in the order files are written.

export const FORMAT_VERSION = 1;

// Lowercase Crockford base32: digits and letters without i, l, o and u (ADR-0016).
const crockford = '[0-9a-hjkmnp-tv-z]{8}';
const claimIdPattern = new RegExp(`^clm-${crockford}$`);
const changeIdPattern = new RegExp(`^chg-${crockford}$`);
const capabilityIdPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const commitPattern = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

const text = z.string().min(1);

export const claimId = z.string().regex(claimIdPattern, 'must be clm- and 8 characters of lowercase Crockford base32');
export const changeId = z.string().regex(changeIdPattern, 'must be chg- and 8 characters of lowercase Crockford base32');
// One message for every way an id can be wrong, so a person reads the rule and not a regex.
export const capabilityId = z
  .string()
  .refine(
    (id) => id.length <= 64 && capabilityIdPattern.test(id),
    'must be a kebab-case slug of at most 64 characters',
  );

const timestamp = z.iso.datetime({
  precision: 0,
  error: 'must be an ISO 8601 time in UTC with seconds, like 2026-12-17T10:00:00Z',
});

const commit = z.string().regex(commitPattern, 'must be a full commit hash');

// A path relative to the repository root, with forward slashes on every operating system.
function isRepositoryPath(path: string): boolean {
  return (
    path.length > 0 &&
    !path.includes('\\') &&
    !path.startsWith('/') &&
    !/^[A-Za-z]:/.test(path) &&
    !path.split('/').includes('..')
  );
}

const repositoryPathMessage = 'must be relative to the repository root and use forward slashes';
const repositoryPath = z.string().refine(isRepositoryPath, repositoryPathMessage);

// "<path>#<name>": only the path part follows the path rules; a test name may hold slashes.
export const repositoryTarget = z
  .string()
  .refine((target) => isRepositoryPath(target.split('#', 1)[0] ?? ''), repositoryPathMessage);

export const actor = z
  .strictObject({
    type: z.enum(['human', 'agent']),
    name: text,
    // Only in files of earlier versions, which are still read. No command stores one: see authorToStore.
    email: text.exactOptional(),
    model: text.exactOptional(),
  })
  .refine((value) => value.type === 'agent' || value.model === undefined, {
    error: 'only an agent has a model',
    path: ['model'],
  });

export const sourceRef = z.strictObject({
  type: z.enum(['change', 'commit', 'pr', 'ticket', 'page', 'interview']),
  ref: text,
  note: text.exactOptional(),
});

/** Which part of the code counts: the whole piece, what is seen of it from outside, or the whole file (ADR-0022). */
export const anchorModes = ['body', 'signature', 'file'] as const;

export const anchor = z
  .strictObject({
    target: repositoryTarget,
    mode: z.enum(anchorModes),
    fingerprint: text,
  })
  .refine(({ target, mode }) => mode !== 'file' || !target.includes('#'), {
    error: 'a whole file is a path without #',
    path: ['target'],
  })
  .refine(({ target, mode }) => mode === 'file' || /#[^]/.test(target), {
    error: ({ input }) => `must be <path>#<symbol> when its mode is ${(input as { mode: AnchorMode }).mode}`,
    path: ['target'],
  });

/** How much a test proves about a claim (ADR-0012). */
export const testStrengths = ['none', 'runs-only', 'asserts-with-fakes', 'asserts-real'] as const;

export const testRef = z.strictObject({
  target: repositoryTarget,
  fingerprint: text,
  strength: z.enum(testStrengths).exactOptional(),
  strengthSource: z.enum(['person', 'import', 'probe']).exactOptional(),
  /** The change record of the answer in which a person accepted it as it is here (ADR-0025). */
  acceptedIn: changeId.exactOptional(),
});

const provenance = z
  .strictObject({
    recordedBy: actor,
    recordedAt: timestamp,
    changeId,
    confirmedBy: actor.exactOptional(),
    confirmedAt: timestamp.exactOptional(),
    atCommit: commit,
  })
  .refine((value) => value.confirmedBy === undefined || value.confirmedBy.type === 'human', {
    error: 'only a person confirms a claim',
    path: ['confirmedBy'],
  });

export const claim = z
  .strictObject({
    id: claimId,
    kind: z.enum(['purpose', 'rule', 'edge-case', 'decision', 'constraint']),
    audience: z.enum(['product', 'technical', 'both']),
    text,
    alternatives: z.array(text).exactOptional(),
    status: z.enum(['proposed', 'inferred', 'confirmed', 'in-doubt', 'retired']),
    /** The change record of the last answer of a person about it (ADR-0024). */
    answeredIn: changeId.exactOptional(),
    anchors: z.array(anchor),
    tests: z.array(testRef).exactOptional(),
    sources: z.array(sourceRef),
    provenance,
  })
  .refine((value) => value.kind === 'decision' || value.alternatives === undefined, {
    error: 'only a decision has alternatives',
    path: ['alternatives'],
  })
  .refine((value) => value.kind === 'rule' || value.kind === 'edge-case' || value.tests === undefined, {
    error: 'only a rule or an edge case has tests',
    path: ['tests'],
  });

const formatVersion = z.literal(FORMAT_VERSION);

export const settings = z.strictObject({
  contextdoc: formatVersion,
  project: text,
});

export const capability = z.strictObject({
  contextdoc: formatVersion,
  id: capabilityId,
  title: text,
  summary: text,
  owners: z.array(text),
  paths: z.array(repositoryPath),
  claims: z.array(claim),
});

const addOp = z.strictObject({
  op: z.literal('add'),
  claim,
});

const someOrNone = 'must have at least one, or not be there';
const [oneAnchor, oneTest, someTie] = ['must have at least one anchor', 'must have at least one test', 'must have anchors, tests or both'];

// The anchors and the tests a claim gained. When it happened is here because the record itself has no time:
// an add keeps its own in the provenance of its claim.
const linkOp = z
  .strictObject({
    op: z.literal('link'),
    claim: claimId,
    anchors: z.array(anchor).min(1, oneAnchor).exactOptional(),
    tests: z.array(testRef).min(1, oneTest).exactOptional(),
    recordedAt: timestamp,
  })
  .refine((value) => value.anchors !== undefined || value.tests !== undefined, someTie);

/** The record of the answer before this one, if there was one: it gives the order without trusting the clocks (ADR-0024). */
const answerBefore = changeId.exactOptional();

/** The records that were not there, which the question named. If one comes back, nothing is wrong. */
const lostRecords = z.array(changeId).min(1, someOrNone).exactOptional();

// What a person answered about a claim: the claim as the answer left it, with the value of each tie (ADR-0024).
const confirmOp = z.strictObject({
  op: z.literal('confirm'),
  claim: claimId,
  recordedAt: timestamp,
  after: answerBefore,
  status: z.literal('confirmed', { error: 'must be confirmed' }),
  text,
  anchors: z.array(anchor),
  tests: z.array(testRef).exactOptional(),
  /** Those about the claim. */
  lost: lostRecords,
});

/** Says that a claim is still true, with the code of now (ADR-0025). */
const reaffirmOp = z.strictObject({
  ...confirmOp.shape,
  op: z.literal('reaffirm'),
  why: text,
});

const correctOp = z.strictObject({
  ...reaffirmOp.shape,
  op: z.literal('correct'),
  /** The text replaced in the claim file, not evidence of what was confirmed. */
  from: text,
});

// Retirement leaves the claim and its ties as they are, and confirms nothing (ADR-0026).
const retireOp = z.strictObject({
  op: z.literal('retire'),
  claim: claimId,
  recordedAt: timestamp,
  after: answerBefore,
  status: z.literal('retired'),
  text,
  anchors: z.array(anchor),
  tests: z.array(testRef).exactOptional(),
  why: text,
});

// The same for an answer that lets go of ties, with what was let go, as it was, and why. It confirms nothing (ADR-0025).
const unlinkOp = z.strictObject({
  op: z.literal('unlink'),
  claim: claimId,
  recordedAt: timestamp,
  after: answerBefore,
  status: claim.shape.status.exclude(['retired']),
  text,
  anchors: z.array(anchor),
  tests: z.array(testRef).exactOptional(),
  why: text,
  from: z
    .strictObject({
      anchors: z.array(anchor).min(1, oneAnchor).exactOptional(),
      tests: z.array(testRef).min(1, oneTest).exactOptional(),
    })
    .refine((value) => value.anchors !== undefined || value.tests !== undefined, someTie),
});

// A change of the list of who can answer, with the whole list as it leaves it (ADR-0024, "The list").
const peopleOp = z.strictObject({
  op: z.literal('people'),
  recordedAt: timestamp,
  /** The last records of the list that it comes after. None in the first one. */
  after: z.array(changeId).min(1, someOrNone).exactOptional(),
  list: personNames.min(1, 'must have at least one name'),
  add: personNames.min(1, someOrNone).exactOptional(),
  remove: personNames.min(1, someOrNone).exactOptional(),
  /** Those of the list. */
  lost: lostRecords,
});

export const deltaOp = z.discriminatedUnion('op', [addOp, linkOp, confirmOp, reaffirmOp, correctOp, unlinkOp, retireOp, peopleOp], { error: 'must be add, link, confirm, reaffirm, correct, unlink, retire, people, note, reason or no-effect' });

const changeRecordFields = z.strictObject({
  contextdoc: formatVersion,
  id: changeId,
  origin: z.enum(['session', 'manual', 'inferred']),
  actor,
  intent: text,
  decisions: z.array(z.strictObject({ what: text, why: text, alternatives: z.array(text) })),
  rules: z.array(z.strictObject({ text, kind: z.enum(['rule', 'edge-case']) })),
  refs: z.strictObject({
    branch: text.exactOptional(),
    commits: z.array(commit),
    pr: text.exactOptional(),
    ticket: text.exactOptional(),
  }),
  files: z.array(repositoryPath),
  delta: z.array(deltaOp),
  status: z.enum(['open', 'applied', 'discarded']),
});

/** What a person answers about a claim. Each one has the whole claim, as the answer left it. */
export type AnswerOp = Extract<DeltaOp, { op: 'confirm' | 'reaffirm' | 'correct' | 'unlink' | 'retire' }>;

export function isAnswerOp(operation: DeltaOp): operation is AnswerOp {
  return operation.op === 'confirm' || operation.op === 'reaffirm' || operation.op === 'correct' || operation.op === 'unlink' || operation.op === 'retire';
}

type RecordFields = z.infer<typeof changeRecordFields>;
const isAnswer = ({ delta }: RecordFields): boolean => delta.some(isAnswerOp);
const isOfPeople = ({ delta }: RecordFields): boolean => delta.some(({ op }) => op === 'people');

/** The sentence of the tool is always good: somebody can be called as one of its words. */
function namesNobody({ actor: { name }, intent, delta }: RecordFields): boolean {
  if (intent === intentOfPeople) return true;
  return !hasNameIn(intent, [name, ...delta.flatMap((one) => (one.op === 'people' ? [...one.list, ...(one.add ?? []), ...(one.remove ?? [])] : []))]);
}

export const changeRecord = changeRecordFields
  .refine((record) => !isAnswer(record) || record.actor.type === 'human', { error: 'only a person answers for a claim', path: ['actor', 'type'] })
  .refine((record) => !isAnswer(record) || record.origin === 'manual', { error: 'must be manual in the record of an answer', path: ['origin'] })
  .refine((record) => !isAnswer(record) || record.delta.length === 1, { error: 'must have only the answer', path: ['delta'] })
  .refine((record) => record.status !== 'discarded' || !record.delta.some(({ op }) => op === 'correct'), { error: 'a correction cannot be discarded', path: ['status'] })
  .refine((record) => !isOfPeople(record) || record.actor.type === 'human', { error: 'only a person changes the list of who can answer', path: ['actor', 'type'] })
  .refine((record) => !isOfPeople(record) || record.origin === 'manual', { error: 'must be manual in a record of the list of who can answer', path: ['origin'] })
  .refine((record) => !isOfPeople(record) || record.delta.length === 1, { error: 'must have only the change of the list', path: ['delta'] })
  // One that was discarded by hand would bring back the list before it, and nobody would be told.
  .refine((record) => !isOfPeople(record) || record.status === 'applied', { error: 'must be applied in a record of the list of who can answer', path: ['status'] })
  .refine((record) => !isOfPeople(record) || namesNobody(record), { error: 'must not have a name in it', path: ['intent'] });

const noteOp = z.strictObject({
  op: z.literal('note'),
  kind: z.enum(['change', 'decision']),
  capability: capabilityId,
  recordedAt: timestamp,
  text,
  why: text.exactOptional(),
  alternatives: z.array(text).min(1, someOrNone).exactOptional(),
  replaces: changeId.exactOptional(),
}).refine(({ kind, alternatives }) => kind === 'decision' || alternatives === undefined, {
  error: 'only a decision has alternatives', path: ['alternatives'],
}).refine(({ kind, replaces }) => kind === 'decision' || replaces === undefined, {
  error: 'only a decision replaces another decision', path: ['replaces'],
});

export const noteRecord = z.strictObject({
  contextdoc: formatVersion,
  id: changeId,
  actor: z.strictObject({ type: actor.shape.type, name: actor.shape.name }),
  delta: z.tuple([noteOp]),
});

const reasonOp = z.strictObject({
  op: z.literal('reason'),
  note: changeId,
  recordedAt: timestamp,
  why: text,
});

export const reasonRecord = noteRecord.extend({ delta: z.tuple([reasonOp]) });

const noEffectOp = z.strictObject({
  op: z.literal('no-effect'),
  recordedAt: timestamp,
  text,
});

export const noEffectRecord = noteRecord.extend({ delta: z.tuple([noEffectOp]) });

export type Settings = z.infer<typeof settings>;
export type Capability = z.infer<typeof capability>;
export type Claim = z.infer<typeof claim>;
export type Anchor = z.infer<typeof anchor>;
export type AnchorMode = (typeof anchorModes)[number];
export type TestRef = z.infer<typeof testRef>;
export type TestStrength = (typeof testStrengths)[number];
export type SourceRef = z.infer<typeof sourceRef>;
export type Actor = z.infer<typeof actor>;
export type NoteOp = z.infer<typeof noteOp>;
export type NoteRecord = z.infer<typeof noteRecord>;
export type ReasonOp = z.infer<typeof reasonOp>;
export type ReasonRecord = z.infer<typeof reasonRecord>;
export type NoEffectOp = z.infer<typeof noEffectOp>;
export type NoEffectRecord = z.infer<typeof noEffectRecord>;
export type DeltaOp = z.infer<typeof deltaOp> | NoteOp | ReasonOp | NoEffectOp;
export type ChangeRecord = z.infer<typeof changeRecord> | NoteRecord | ReasonRecord | NoEffectRecord;
