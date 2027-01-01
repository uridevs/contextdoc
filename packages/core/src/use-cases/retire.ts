import type { AnchorMode, Capability, Claim } from '../model/schemas.js';
import type { Anchoring } from '../ports/anchoring.js';
import { timestampOf } from '../ports/clock.js';
import { textBefore, type TextBefore } from './before.js';
import { CommandError } from './command-error.js';
import { correctionsBefore } from './correction-before.js';
import { assertClaimId, findClaim } from './link.js';
import { assertRetirementAllows, readWithRecords, type Recorded } from './lint.js';
import { saveAnswer, type SavedAnswer } from './save-answer.js';
import { shownClaims, shownWithItsTies, statusInWords, type TieNow } from './shown.js';
import { questionOf, saveAsShown, whoCanAnswer, type AnswerContext } from './two-steps.js';
import { assertReason } from './unlink.js';

export interface RetireContext extends AnswerContext {
  anchoring?: Anchoring | (() => Promise<Anchoring | undefined>);
}

export interface RetireInput {
  claim: string;
  reason: string;
}

interface RetireTie {
  target: string;
  is: TieNow['is'] | 'not-looked-at';
}

export interface RetireQuestion extends Pick<ReturnType<typeof correctionsBefore>, 'corrections'> {
  capability: string;
  claim: Claim;
  status: Claim['status'] | 'not-checked';
  statusWords: string;
  why: readonly string[];
  code: readonly (RetireTie & { mode: AnchorMode })[];
  tests: readonly RetireTie[];
  confirmed?: { name: string; date?: string };
  textBefore?: Extract<TextBefore, { text: string }>;
  reason: string;
  name: string;
  list: readonly string[];
  /** Records that must still be the same at the second step, even if an edit did not change the words of the question. */
  records: Recorded['records'];
}

export function askToRetire(context: RetireContext, input: RetireInput): Promise<RetireQuestion> {
  return questionOf(context.store, () => prepare(context, input));
}

export function retireClaim(context: RetireContext, shown: RetireQuestion): Promise<SavedAnswer> {
  const input = { claim: shown.claim.id, reason: shown.reason };
  return saveAsShown(context.store, shown, () => prepare(context, input), ({ capability, question }) => {
    const { claim: before, reason, name } = question;
    const { id, answeredIn, text, anchors, tests } = before;
    const change = context.ids.next('chg');
    const status = 'retired';
    const claim: Claim = { ...before, status, answeredIn: change };
    return saveAnswer(context.store, {
      capability, before, claim, change, name,
      intent: `Retire ${id} of ${capability.id}.`,
      operation: {
        op: 'retire', claim: id, recordedAt: timestampOf(context.clock), status, text, anchors, why: reason,
        ...(answeredIn !== undefined && { after: answeredIn }),
        ...(tests !== undefined && { tests }),
      },
    });
  });
}

async function prepare(context: RetireContext, { claim: id, reason }: RetireInput): Promise<{ capability: Capability; question: RetireQuestion }> {
  const { store } = context;
  assertClaimId(id);
  const inGit = await context.nameInGit();
  const { found: { capability, claim }, recorded } = await readWithRecords(store, () => findClaim(context, id), (found) => [{ claims: [found.claim] }]);
  const name = whoCanAnswer(inGit, recorded);
  assertRetirementAllows(claim, recorded, capability.id, true);
  if (claim.status === 'proposed') throw new CommandError(`${id} is proposed and cannot be retired. Nothing was saved`);
  assertReason(reason);

  const anchoring = typeof context.anchoring === 'function' ? await context.anchoring() : context.anchoring;
  const asking = { retiring: true } as const;
  const ties = anchoring === undefined ? undefined : await shownWithItsTies(claim, { anchors: [] }, recorded, anchoring, asking);
  const shown = ties?.shown ?? (await shownClaims([{ claim, capability: capability.id }], recorded, undefined, asking))[0];
  if (shown === undefined) throw new Error('the claim was not shown');
  const state = (tie: Claim['anchors'][number] | NonNullable<Claim['tests']>[number]): RetireTie['is'] => ties?.nowOf(tie).is ?? 'not-looked-at';
  const { confirmedBy, confirmedAt } = shown.provenance;
  const why = (shown.why?.records ?? []).map((cause) => `In doubt: it ${cause}`);
  if (shown.why?.letGo !== undefined) why.push(`In doubt: ${shown.why.letGo}`);
  const before = textBefore(claim, recorded);
  const { corrections } = correctionsBefore(claim, recorded);
  const records = recorded.records.filter(({ record }) => record.delta.some((op) =>
    op.op === 'people' || (op.op === 'add' ? op.claim.id === id : 'claim' in op && op.claim === id),
  ));
  return {
    capability,
    question: {
      capability: capability.id, claim, status: shown.status, statusWords: statusInWords(shown), reason,
      why,
      code: claim.anchors.map((tie) => ({ target: tie.target, mode: tie.mode, is: state(tie) })),
      tests: (claim.tests ?? []).map((tie) => ({ target: tie.target, is: state(tie) })),
      ...(confirmedBy !== undefined && { confirmed: { name: confirmedBy.name, ...(confirmedAt !== undefined && { date: confirmedAt.slice(0, 10) }) } }),
      ...('text' in before && before.confirmed !== undefined && before.text !== claim.text && { textBefore: before }),
      name, list: recorded.people.list, records,
      ...(corrections !== undefined && { corrections }),
    },
  };
}
