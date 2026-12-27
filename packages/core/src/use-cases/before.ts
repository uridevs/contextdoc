import type { Anchor, Claim, TestRef } from '../model/schemas.js';
import type { Anchoring, CodeText, Passage, TextResolution, Unresolved } from '../ports/anchoring.js';
import type { Gap, PastFiles, SearchLimit } from '../ports/past-files.js';
import { answersBack, everyAnswerBack, type ClaimRecords, type RecordedAnswer } from './as-recorded.js';
import { CommandError } from './command-error.js';
import { resolveAnchor, splitTarget } from './link.js';
import type { Recorded } from './lint.js';
import { rulesOf } from './shown.js';

// "Before" is what the last answer that confirms left (ADR-0025, "The code of before"). Its value is in the records. The code
// is not, so it is looked for in what git has, and it is good only when it gives that value.

/** What a claim is tied to, or was when somebody let go of it since the last answer that confirms, as it was before. */
export interface TieBefore {
  target: string;
  kind: 'code' | 'test';
  /** Whether the claim is tied to it now. */
  isTied: boolean;
  /** As that answer left it or, when it does not have it, as it was first tied. It is never taken from the claim, which can have another value. */
  tie: Anchor | TestRef | { because: WhyNoValue };
  /** Who confirmed it so, also when nobody ever added them to the list. When it is not there, nobody is known to have confirmed it. */
  confirmed?: { name: string; recordedAt: string; file: string };
  /** Each time that somebody let go of it since, the last one first. */
  letGo: LetGo[];
}

export interface LetGo {
  name: string;
  recordedAt: string;
  why: string;
  file: string;
}

export type WhyNoValue =
  /** The record of an answer is not there or cannot be read, back to the one that confirmed the claim. So nobody knows what that one left. */
  | 'record-not-there'
  /** The answers come one after another in a ring, and none of them confirms. */
  | 'records-in-a-ring'
  /** The record that confirmed the claim is in several files, which do not say the same of it. */
  | 'records-differ'
  /** The claim says that somebody confirmed it, and not in which record: that was taken out by hand. */
  | 'answer-not-named'
  /** It was tied, let go and tied again, and neither the values nor the clocks say which of the links came last. */
  | 'order-not-known'
  /** No record that can be read made the tie. */
  | 'no-record-of-tie';

/** The value of before of everything that a claim is tied to, and then of what was let go since: first the code and then the tests. */
export function tiesBefore(claim: Claim, { byClaim }: Pick<Recorded, 'byClaim'>): TieBefore[] {
  const its: ClaimRecords = byClaim.get(claim.id) ?? { added: [], linked: [], answers: [] };
  const { answers, confirmed, stops } = answersBack(claim, its);
  const older = everyAnswerBack(claim, its).answers.slice(answers.length).flat();
  const confirming = confirmed ? (answers.at(-1) ?? []).filter(({ answer }) => answer.op === 'confirm') : [];
  const since = confirmed ? answers.slice(0, -1) : answers;

  function whyNobodyKnows(): WhyNoValue | undefined {
    if (confirmed) return undefined;
    // Only an answer leaves any of these.
    const { status, provenance: { confirmedBy, confirmedAt } } = claim;
    if (claim.answeredIn === undefined) return status === 'confirmed' || confirmedBy !== undefined || confirmedAt !== undefined ? 'answer-not-named' : undefined;
    if (stops?.inRing === true) return 'records-in-a-ring';
    return stops !== undefined || answers.length === 0 ? 'record-not-there' : undefined;
  }

  function valueOf(target: string, kind: KindOfTie): Pick<TieBefore, 'tie' | 'confirmed'> {
    const nobodyKnows = whyNobodyKnows();
    if (nobodyKnows !== undefined) return { tie: { because: nobodyKnows } };
    const said = confirming.map((one) => ({ one, ties: tiesTo(target, one.answer[kind]) }));
    if (said.every(({ ties }) => ties.length === 0)) return { tie: firstTied(target, kind, its, older, since) };
    const [first] = said;
    const [tie] = first?.ties ?? [];
    const different = new Set(said.flatMap(({ one: { actor, answer }, ties }) => (ties.length === 0 ? [''] : ties.map((its) => JSON.stringify([actor.name, answer.recordedAt, its])))));
    if (first === undefined || tie === undefined || different.size > 1) return { tie: { because: 'records-differ' } };
    const { file, actor, answer } = first.one;
    return { tie, confirmed: { name: actor.name, recordedAt: answer.recordedAt, file } };
  }

  return (['anchors', 'tests'] as const).flatMap((kind) => {
    const tied = new Set((claim[kind] ?? []).map(({ target }) => target));
    const gone = since.flat().flatMap(({ answer }) => (answer.op === 'unlink' ? (answer.from[kind] ?? []) : []).map(({ target }) => target));
    return [...new Set([...tied, ...gone])].map((target) => ({
      ...{ target, kind: kind === 'anchors' ? ('code' as const) : ('test' as const), isTied: tied.has(target) },
      ...valueOf(target, kind),
      // One that is in several files is one answer.
      letGo: since.flatMap((group) => group.flatMap((one) => letGoOf(target, kind, one)).slice(0, 1)),
    }));
  });
}

type KindOfTie = 'anchors' | 'tests';

function tiesTo(target: string, ties: readonly (Anchor | TestRef)[] = []): (Anchor | TestRef)[] {
  return ties.filter((tie) => tie.target === target);
}

function letGoOf(target: string, kind: KindOfTie, { file, actor, answer }: RecordedAnswer): LetGo[] {
  if (answer.op !== 'unlink' || tiesTo(target, answer.from[kind]).length === 0) return [];
  return [{ name: actor.name, recordedAt: answer.recordedAt, why: answer.why, file }];
}

/**
 * As a target that the last answer that confirms does not have was first tied. A record of link does not say which answer it comes
 * after, so what was let go says it as far as it can, and the clocks say the rest. A clock can be wrong, and the value of a tie that was
 * let go would hide a change: when several can be the one, it says that nobody knows. If nobody ever let go of it, it is the oldest.
 * `older`: the answers before the one that confirms. What was let go in them was another tie.
 * `since`: the ones after it.
 */
function firstTied(target: string, kind: KindOfTie, { added, linked }: ClaimRecords, older: readonly RecordedAnswer[], since: readonly RecordedAnswer[][]): TieBefore['tie'] {
  const letGoIn = (answers: readonly RecordedAnswer[]): { at: number; tie: Anchor | TestRef }[] =>
    answers.flatMap(({ answer }) => (answer.op === 'unlink' ? tiesTo(target, answer.from[kind]).map((tie) => ({ at: Date.parse(answer.recordedAt), tie })) : []));
  // By its value: an answer can change what a test proves, and whether it is accepted.
  const isAmong = (ties: readonly { tie: Anchor | TestRef }[]) => ({ tie }: { tie: Anchor | TestRef }): boolean => ties.some((one) => one.tie.fingerprint === tie.fingerprint);

  const made = [...added.map(({ claim }) => ({ recordedAt: claim.provenance.recordedAt, ties: claim[kind] })), ...linked.map((one) => ({ recordedAt: one.recordedAt, ties: one[kind] }))]
    .flatMap(({ recordedAt, ties }) => tiesTo(target, ties).map((tie) => ({ at: Date.parse(recordedAt), tie })))
    .sort((one, other) => one.at - other.at);
  const [first, last] = [made[0], made.at(-1)];
  if (first === undefined || last === undefined) return { because: 'no-record-of-tie' };

  // The first that was let go since is the first that was tied. It has the value that the claim had, so it counts only when a record made it.
  const firstLetGo = made.find(isAmong(since.map(letGoIn).findLast((ties) => ties.length > 0) ?? []));
  if (firstLetGo !== undefined) return firstLetGo.tie;

  const before = letGoIn(older);
  if (before.length === 0) return first.tie;
  const lastLetGo = Math.max(...before.map(({ at }) => at));
  // The clocks have only seconds: one made in that same second can be the one that was let go.
  const later = made.filter(({ at }) => at > lastLetGo);
  // With none after it, the clock of the link that came later was behind.
  const canBe = later.length > 0 ? later : made;
  const others = canBe.filter((one) => !isAmong(before)(one));
  return (others.length > 0 ? others : canBe).every(isAmong([last])) ? last.tie : { because: 'order-not-known' };
}

/** The code that gives the value of before, or every reason why nobody can say which it was. */
export type CodeOfBefore =
  /** The whole piece, also when only its signature counted: then the rest can be another, and comments and layout always can. */
  | { found: true; passages: readonly Passage[] }
  | { found: false; because: readonly WhyNoCode[] };

export type WhyNoCode =
  | { is: WhyNoValue | Gap }
  /** Git has no version of this file that gives that value. That it was never committed, nobody can know. */
  | { is: 'in-no-version' }
  /** This version does not have the rules of that value. */
  | { is: 'cannot-be-compared' }
  /** Also when there is no git, or no repository. The problem says which. */
  | { is: 'git-cannot-be-read'; problem: string };

export type TieWithCode = TieBefore & { code: CodeOfBefore };

/**
 * How long a person waits at the most before the question, and how many versions of a file are read. To read one takes from 3
 * thousandths of a second, with 200 lines, to about 100, with 10,000.
 */
export const searchLimit: SearchLimit = { milliseconds: 10_000, versions: 2_000 };

/**
 * Looks for the code of before of each tie, in the order that they are given. Never do it with the store taken: it can last as long as the limit,
 * and another command waits less. To know whether something changed since, the value is enough: the same value is the same code.
 */
export async function codeOfBefore(past: PastFiles, ties: readonly TieBefore[], limit = searchLimit): Promise<TieWithCode[]> {
  const found = new Map<TieBefore, CodeOfBefore>();
  const byFile = new Map<string, Search[]>();
  for (const one of ties) {
    const { target, tie } = one;
    if ('because' in tie) {
      found.set(one, { found: false, because: [{ is: tie.because }] });
      continue;
    }
    const [path] = splitTarget(target);
    byFile.set(path, [...(byFile.get(path) ?? []), { tie, tell: (code) => found.set(one, code) }]);
  }
  // Each file has its part of the time, so that one with a long history does not take that of the others.
  const part = limit.milliseconds / Math.max(1, byFile.size);
  // To start and to stop takes some time too, so with many files the parts add up to more than the whole.
  const end = past.now() + limit.milliseconds;
  for (const [path, searches] of byFile) {
    const left = end - past.now();
    if (left > 0) await searchIn(past, path, searches, { ...limit, milliseconds: Math.min(part, left) });
    else for (const { tell } of searches) tell({ found: false, because: [{ is: 'stopped' }] });
  }
  return ties.map((one) => {
    const code = found.get(one);
    if (code === undefined) throw new Error('the code of a tie was not looked for');
    return { ...one, code };
  });
}

interface Search {
  tie: Anchor | TestRef;
  tell: (code: CodeOfBefore) => void;
}

/** One reading of the versions of a file for all that is looked for in it, until everything is found. */
async function searchIn(past: PastFiles, path: string, searches: readonly Search[], limit: SearchLimit): Promise<void> {
  let left = [...searches];
  const gaps = new Set<Gap>();
  let problem: string | undefined;
  try {
    for await (const version of past.versionsOf(path, limit)) {
      if ('gap' in version) {
        gaps.add(version.gap);
        continue;
      }
      const stillLeft: Search[] = [];
      for (const search of left) {
        const code = await codeIn(version.code, search.tie);
        if (code === undefined) stillLeft.push(search);
        else search.tell(code);
      }
      left = stillLeft;
      if (left.length === 0) return;
    }
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    problem = error.message;
  }
  const because: WhyNoCode[] = [...[...gaps].map((is) => ({ is })), ...(problem === undefined ? [] : [{ is: 'git-cannot-be-read' as const, problem }])];
  for (const { tell } of left) tell({ found: false, because: because.length > 0 ? because : [{ is: 'in-no-version' }] });
}

/** The code of a tie in one version, when it gives the value of the tie, under the rules of that value. */
async function codeIn(code: Anchoring & CodeText, tie: Anchor | TestRef): Promise<CodeOfBefore | undefined> {
  const { value, text } = askFor(code, tie);
  const resolved = await value();
  if (!resolved.ok) return resolved.reason === 'cannot-be-compared' ? { found: false, because: [{ is: 'cannot-be-compared' }] } : undefined;
  if (resolved.fingerprint !== tie.fingerprint) return undefined;
  const its = await text();
  return its.ok ? { found: true, passages: its.passages } : undefined;
}

function askFor(code: Anchoring & CodeText, tie: Anchor | TestRef): { value: () => Promise<{ ok: true; fingerprint: string } | Unresolved>; text: () => Promise<TextResolution> } {
  const [path, name] = splitTarget(tie.target);
  const rules = rulesOf(tie.fingerprint);
  if (!('mode' in tie)) return { value: () => code.resolveTest({ path, title: name }, rules), text: () => code.textOfTest(path, name) };
  const { target, mode } = tie;
  return { value: () => resolveAnchor(code, target, mode, rules), text: () => (mode === 'file' ? code.textOf(path) : code.textOf(path, name)) };
}
