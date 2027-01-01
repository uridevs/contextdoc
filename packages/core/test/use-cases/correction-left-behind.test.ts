import { expect, it } from 'vitest';
import type { AnswerOp, Claim } from '../../src/model/schemas.js';
import { correctionsLeftBehind, type RecordedAnswer } from '../../src/use-cases/as-recorded.js';

const claim: Claim = {
  id: 'clm-00000001', kind: 'rule', audience: 'both', status: 'inferred', text: 'Five copies get a discount.',
  anchors: [], sources: [{ type: 'ticket', ref: 'SHOP-1' }],
  provenance: { recordedBy: { type: 'human', name: 'Ada Example' }, recordedAt: '2026-12-01T10:00:00Z', changeId: 'chg-00000001', atCommit: '0123456789abcdef0123456789abcdef01234567' },
};

function answer(op: AnswerOp['op'], change: string, previous: string | undefined, inDoubt = false, lost?: string[]): RecordedAnswer {
  const common = { claim: claim.id, recordedAt: claim.provenance.recordedAt, text: claim.text, anchors: [], ...(previous !== undefined && { after: previous }) };
  const given: AnswerOp = op === 'unlink'
    ? { ...common, op, status: inDoubt ? 'in-doubt' : 'confirmed', why: 'Not this code.', from: { anchors: [{ target: 'other.ts#some', mode: 'body', fingerprint: 'v1:value' }] } }
    : op === 'retire' ? { ...common, op, status: 'retired', why: 'No longer applies.' }
    : op === 'correct' ? { ...common, op, status: 'confirmed', why: 'The threshold changed.', from: claim.text, text: 'Six copies get a discount.', ...(lost !== undefined && { lost }) }
    : op === 'reaffirm' ? { ...common, op, status: 'confirmed', why: 'Still true.' } : { ...common, op, status: 'confirmed' };
  return { file: `changes/${change}.yaml`, change, actor: { type: 'human', name: 'Ada Example' }, answer: given };
}

function named(last: RecordedAnswer | undefined, answers: RecordedAnswer[]): string[] {
  const viewed = last === undefined ? claim : { ...claim, answeredIn: last.change, status: last.answer.status };
  return correctionsLeftBehind(viewed, { added: [], linked: [], answers }).map(({ change }) => change);
}

it('follows after and lost, but cannot follow a missing intermediate answer', () => {
  const first = answer('confirm', 'first', undefined);
  const middle = answer('reaffirm', 'middle', 'first');
  const correction = answer('correct', 'correction', 'unavailable', false, ['middle']);
  const unlink = answer('unlink', 'unlink', 'first', true);
  const anotherUnlink = answer('unlink', 'another-unlink', 'unlink', true);
  expect(named(anotherUnlink, [correction, middle, anotherUnlink, first, unlink])).toEqual(['correction']);
  expect(named(anotherUnlink, [correction, anotherUnlink, first, unlink])).toEqual([]);
  expect(named(correction, [correction, middle, first])).toEqual([]);
  const retirement = answer('retire', 'retirement', 'first');
  expect(named(retirement, [retirement, middle, correction, first])).toEqual([]);
});

it('does not inspect corrections of a claim that says retired, even with no answer', () => {
  const correction = answer('correct', 'correction', undefined);
  const records = { added: [], linked: [], answers: [correction] };
  expect(correctionsLeftBehind(claim, records)).toEqual([correction]);
  expect(correctionsLeftBehind({ ...claim, status: 'retired' }, records)).toEqual([]);
});

it('matches a record-free oracle in 2,000 seeded histories with joins', () => {
  // The oracle keeps the lineage and the already known corrections on each branch as it changes.
  // It answers by set membership, never by reading a change record or following one of its pointers.
  interface Branch {
    last?: RecordedAnswer;
    trail: readonly string[];
    pool: ReadonlySet<string>;
    beforeKnown: ReadonlySet<string>;
    barrier?: RecordedAnswer;
  }
  const empty: Branch = { trail: [], pool: new Set(), beforeKnown: new Set() };
  let joins = 0;
  let extras = 0;
  let looks = 0;
  for (let seed = 1; seed <= 2_000; seed++) {
    let random = seed;
    const next = (max: number): number => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random % max;
    };
    const branches = [empty, empty, empty];
    const answers = new Map<string, RecordedAnswer>();
    const ancestry = new Map<string, ReadonlySet<string>>();
    for (let step = 0; step < 36; step++) {
      const side = next(branches.length);
      const branch = branches[side] ?? empty;
      const action = next(7);
      let state: Branch;
      if (action < 2) {
        const other = branches[(side + 1 + next(branches.length - 1)) % branches.length] ?? empty;
        const chosen = action === 0 ? branch : other;
        state = { ...chosen, pool: new Set([...branch.pool, ...other.pool]) };
        joins++;
      } else {
        const op = action === 2 || action === 3 ? 'correct' : action === 4 ? 'reaffirm' : 'unlink';
        const inDoubt = action === 5 || branch.last?.answer.status === 'in-doubt';
        const id = String(step);
        const last = answer(op, id, branch.last?.change, inDoubt);
        answers.set(id, last);
        ancestry.set(id, new Set(branch.trail));
        const trail = [id, ...branch.trail];
        const pool = new Set([...branch.pool, id]);
        const carriesDoubt = op === 'unlink' && inDoubt;
        state = carriesDoubt
          ? { ...branch, last, trail, pool, beforeKnown: branch.pool }
          : { last, trail, pool, barrier: last, beforeKnown: pool };
      }
      branches[side] = state;
      const all = [...state.pool].flatMap((key) => answers.get(key) ?? []);
      const offTrail = all.filter(({ change, answer }) => answer.op === 'correct' && !state.trail.includes(change));
      const follows = (change: string, prior: RecordedAnswer | undefined): boolean => prior === undefined || ancestry.get(change)?.has(prior.change) === true;
      const live = offTrail.filter(({ change }) => follows(change, state.last) || (state.beforeKnown.has(change) && follows(change, state.barrier)));
      const actual = new Set(named(state.last, all));
      const why = `seed ${String(seed)}, step ${String(step)}, branch ${String(side)}`;
      for (const { change } of live) expect(actual.has(change), why).toBe(true);
      for (const change of actual) {
        if (live.some((one) => one.change === change)) continue;
        // A newly joined correction of a claim already in doubt at unlink: the records
        // are indistinguishable from an unlink performed after the correction was lost.
        expect(state.last?.answer, why).toMatchObject({ op: 'unlink', status: 'in-doubt' });
        expect(state.beforeKnown.has(change), why).toBe(false);
        expect(offTrail.some((one) => one.change === change) && follows(change, state.barrier), why).toBe(true);
        extras++;
      }
      looks++;
    }
  }
  expect(looks).toBe(72_000);
  expect(joins).toBeGreaterThan(10_000);
  expect(extras).toBeGreaterThan(0);
});
