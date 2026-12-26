import type { Actor, Anchor, AnchorMode, Capability, ChangeRecord, Claim, TestRef, TestStrength } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import type { Anchoring, CodeText, Passage } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { documentPath, type Store } from '../ports/store.js';
import { nameToAnswer } from './author.js';
import type { ClaimContext } from './claims.js';
import { CommandError } from './command-error.js';
import { afterItsRecord, assertClaimId, findClaim, splitTarget, whyItDoesNotRun } from './link.js';
import { assertNamesCanBeStored, readRecorded, type Recorded } from './lint.js';
import { together, whoCanChange } from './people.js';
import { fileByFile, lastConfirmed, linesOfWhy, namesNoTest, orCannotBeRead, rulesOf, shownClaims, testIsGone, type ShownClaim } from './shown.js';

// Confirming a claim, in two steps (ADR-0024, "How a person answers"): one gives the question as data, and the other takes
// the answer with what was shown. Here it is looked at that nothing changed in between. That a person is there and read
// it, only who calls can know: no tool for agents may offer either step.

export interface ConfirmContext extends ClaimContext {
  anchoring: Anchoring & CodeText;
  /** The name that git has at that moment, as it is. Nothing else says who answers. */
  nameInGit: () => Promise<string | undefined>;
}

/** All that a person has to see before answering. Nothing in it is cut, and it can go through JSON. */
export interface ConfirmQuestion {
  /** The id of its capability. */
  capability: string;
  /** As it is stored, with who wrote it. */
  claim: Claim;
  code: CodeInQuestion[];
  tests: TestInQuestion[];
  /** As whom the person answers. */
  name: string;
  /** Who can answer. If it is another one when the answer comes, nothing is saved. */
  list: readonly string[];
}

export interface CodeInQuestion {
  target: string;
  /** What counts of it. The passages have the whole piece, also when it is only the signature. */
  mode: AnchorMode;
  passages: readonly Passage[];
}

export interface TestInQuestion {
  target: string;
  /** How much it is said to prove. */
  strength?: TestStrength;
  /** The value that a yes stores: the one of now or, of a test that is not accepted, the one it had. */
  fingerprint: string;
  /** Whether it is another than when it was tied. */
  changed: boolean;
  /** All that counts of it as it is now. None when it cannot be read. */
  passages: readonly Passage[];
  /** Why a yes does not accept it, to be read after its target. It proves nothing as it is now. */
  whyNotAccepted?: string;
}

/** The first step. It takes nothing and changes nothing: the store is free while the question is open. */
export async function askToConfirm(context: ConfirmContext, id: string): Promise<ConfirmQuestion> {
  const { question } = await prepare(context, id);
  await context.store.assertFolders();
  return question;
}

/**
 * The second step, for a yes: with the store taken, everything is read again, and the claim is confirmed only if it is
 * all as it was shown. Another claim of its capability can have changed meanwhile, and stays as it is.
 */
export async function confirmClaim(context: ConfirmContext, shown: ConfirmQuestion): Promise<{ claim: Claim; changeRecord: ChangeRecord; changeFile: string }> {
  const { store } = context;
  return store.exclusively(async () => {
    const { capability, claim, question } = await prepareAgain(context, shown.claim.id);
    if (JSON.stringify(question) !== JSON.stringify(shown)) throw new CommandError(startAgain);
    const answer = answered(claim, question, { change: context.ids.next('chg'), recordedAt: timestampOf(context.clock) });
    return write(store, capability, claim, answer);
  });
}

const startAgain = 'Nothing was saved, because something is not as it was shown: start again';

async function prepareAgain(context: ConfirmContext, id: string): ReturnType<typeof prepare> {
  try {
    return await prepare(context, id);
  } catch (error) {
    // It was good when it was shown, so what refuses it now is what changed.
    if (error instanceof CommandError) throw new CommandError(startAgain, [error.message, ...error.problems]);
    throw error;
  }
}

/** Everything that a question has, or why nobody can answer it. Both steps come here, so what refuses one refuses the other. */
async function prepare(context: ConfirmContext, id: string): Promise<{ capability: Capability; claim: Claim; question: ConfirmQuestion }> {
  const { store, anchoring } = context;
  assertClaimId(id);
  const inGit = await context.nameInGit();
  // The claim is read before the records: see readRecorded.
  const { capability, claim } = await findClaim(context, id);
  const recorded = await readRecorded(store);
  const name = whoCanAnswer(inGit, recorded);
  const [shown] = await shownClaims([claim], recorded, anchoring);
  if (shown === undefined) throw new Error('what was read is not shown');
  assertInferred(shown);
  const code = await fileByFile(claim.anchors.map((anchor) => ({ target: anchor.target, ask: () => codeInQuestion(anchoring, anchor) })));
  const tests = await fileByFile((claim.tests ?? []).map((test) => ({ target: test.target, ask: () => testInQuestion(anchoring, test) })));
  return { capability, claim, question: { capability: capability.id, claim, code, tests, name, list: recorded.people.list } };
}

/** As whom the person answers. Whether that name can answer is asked here, and nowhere else: only who is on the list (ADR-0024). */
function whoCanAnswer(inGit: string | undefined, recorded: Recorded): string {
  const name = nameToAnswer(inGit);
  assertNamesCanBeStored(recorded);
  const { people } = recorded;
  if (people.list.includes(name)) return name;
  throw new CommandError(`${name}, the name in git config user.name, is not on the list of who can answer. Nothing was saved`, [
    people.list.length > 0 ? `who can answer: ${together(people.list)}` : whoCanChange(people),
  ]);
}

function assertInferred(shown: ShownClaim): void {
  const { id, status } = shown;
  switch (status) {
    case 'inferred':
      return;
    case 'in-doubt':
      throw new CommandError(`${id} is in doubt, so it cannot be confirmed: a person has to reaffirm, correct or retire it. Nothing was saved`, linesOfWhy(shown));
    case 'not-checked':
      throw new CommandError(`${id} cannot be confirmed, because some of its code cannot be read or compared: mend that first. Nothing was saved`, linesOfWhy(shown));
    case 'confirmed':
      throw new CommandError(`${id} is already confirmed. Nothing was saved`, [lastConfirmed(shown) ?? []].flat());
    case 'proposed':
    case 'retired':
      throw new CommandError(`${id} is ${status}, and only a claim that is inferred can be confirmed. Nothing was saved`);
  }
}

async function codeInQuestion(anchoring: CodeText, { target, mode }: Anchor): Promise<CodeInQuestion> {
  const [path, symbol] = splitTarget(target);
  const text = await (mode === 'file' ? anchoring.textOf(path) : anchoring.textOf(path, symbol));
  // Its value was the same a moment ago, so something is changing it.
  if (!text.ok) throw new CommandError(`${target} cannot be shown: ${text.problem}. Nothing was saved`);
  return { target, mode, passages: text.passages };
}

async function testInQuestion(anchoring: Anchoring & CodeText, { target, strength, fingerprint }: TestRef): Promise<TestInQuestion> {
  const [path, title] = splitTarget(target);
  const its = { target, ...(strength !== undefined && { strength }), fingerprint };
  const notAccepted = (why: string, passages: readonly Passage[] = []): TestInQuestion => ({ ...its, changed: false, passages, whyNotAccepted: why });
  if (title === '') return notAccepted(namesNoTest);
  // Under the rules of its value: with others, nobody could say whether it changed.
  const now = await orCannotBeRead(anchoring.resolveTest({ path, title }, rulesOf(fingerprint)));
  const text = now.ok ? await orCannotBeRead(anchoring.textOfTest(path, title)) : now;
  if (!now.ok || !text.ok) {
    const { reason, problem } = now.ok ? (text as Extract<typeof text, { ok: false }>) : now;
    return notAccepted(reason === 'not-there' ? testIsGone : problem);
  }
  if (now.stoppedBy !== undefined) return notAccepted(whyItDoesNotRun(now.stoppedBy), text.passages);
  return { ...its, fingerprint: now.fingerprint, changed: now.fingerprint !== fingerprint, passages: text.passages };
}

/** The claim as a yes leaves it, and its record, which says the same. */
function answered(before: Claim, { capability, name, tests: inQuestion }: ConfirmQuestion, { change, recordedAt }: { change: string; recordedAt: string }): { claim: Claim; changeRecord: ChangeRecord } {
  const actor: Actor = { type: 'human', name };
  const { id, text, anchors, tests: testsBefore } = before;
  const tests = testsBefore?.map((test, index): TestRef => {
    const shown = inQuestion[index];
    if (shown === undefined) throw new Error('a test is not in the question');
    return shown.whyNotAccepted === undefined ? { ...test, fingerprint: shown.fingerprint, acceptedIn: change } : test;
  });
  const claim: Claim = {
    ...before,
    status: 'confirmed',
    answeredIn: change,
    ...(tests !== undefined && { tests }),
    provenance: { ...before.provenance, confirmedBy: actor, confirmedAt: recordedAt },
  };
  const changeRecord: ChangeRecord = {
    contextdoc: 1,
    id: change,
    origin: 'manual',
    actor,
    intent: `Confirm ${id} of ${capability}.`,
    decisions: [],
    rules: [],
    refs: { commits: [] },
    files: [],
    delta: [{ op: 'confirm', claim: id, recordedAt, status: 'confirmed', text, anchors, ...(tests !== undefined && { tests }) }],
    status: 'applied',
  };
  return { claim, changeRecord };
}

/** Both texts are ready before the first write, and the record goes first: if the second write fails, it is there to say it. */
async function write(
  store: Store,
  capability: Capability,
  before: Claim,
  { claim, changeRecord }: ReturnType<typeof answered>,
): Promise<{ claim: Claim; changeRecord: ChangeRecord; changeFile: string }> {
  const changeText = serializeDocument('changeRecord', changeRecord);
  const capabilityText = serializeDocument('capability', { ...capability, claims: capability.claims.map((one) => (one === before ? claim : one)) });
  // Change records are kept as <date>-<id>, the layout of docs/architecture.md.
  const changeName = `${(claim.provenance.confirmedAt ?? '').slice(0, 10)}-${changeRecord.id}`;
  await store.write('change', changeName, changeText);
  const changeFile = documentPath('change', changeName);
  await afterItsRecord(store.write('capability', capability.id, capabilityText), { claim: before.id, what: 'answer', changeFile });
  return { claim, changeRecord, changeFile };
}
