import { beforeEach, expect, it } from 'vitest';
import {
  addCapability, addClaim, askToConfirm, askToReaffirm, askToRetire, askToUnlink, checkClaims, confirmClaim, createMemoryStore,
  encodeId, initStore, linkClaim, lintStore, parseDocument, readCapability, reaffirmClaim, retireClaim, serializeDocument, showCapability, showRetired, textBefore,
  readRecorded, renderStoreViews, type Anchoring, type Claim, type ConfirmContext, type Unresolved,
} from '../../src/index.js';
import { peopleRecord } from '../../src/testing/index.js';

const name = 'Ada Example';
const capability = 'order-pricing';
const text = 'Five copies get a discount.';
const reason = 'The discount is no longer offered.';
const [target, testTarget] = ['src/price.ts#price', 'test/price.ts#discount'];
let context: ConfirmContext;
let claim: string;
let current: string | Unresolved;

beforeEach(async () => {
  current = 'v1:original';
  const store = createMemoryStore();
  let next = 0;
  const resolve = (): ReturnType<Anchoring['resolve']> => Promise.resolve(typeof current === 'string' ? { ok: true, fingerprint: current, pieces: [] } : current);
  context = {
    store,
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, ++next]) },
    clock: { now: () => new Date('2026-12-17T10:00:00Z') },
    nameInGit: () => Promise.resolve(name),
    anchoring: {
      resolve, resolveFile: resolve, resolveTest: resolve,
      resolveSignature: async () => ({ ...await resolve(), leavesOut: true, returnsNotWritten: [] }),
      textOf: () => Promise.resolve({ ok: true, passages: [{ line: 1, text: 'const discount = 10;' }] }),
      textOfTest: () => Promise.resolve({ ok: true, passages: [{ line: 1, text: 'expect(discount).toBe(10);' }] }),
    },
  };
  await initStore(store, { project: 'sample-app' });
  const people = peopleRecord({ id: 'a1', list: [name] });
  await store.write('change', people.name, people.text);
  await addCapability(store, { id: capability, title: 'Order price', summary: 'The price.', owners: [], paths: [] });
  const added = await addClaim(context, {
    capability, kind: 'rule', audience: 'both', text, alternatives: [], sources: [{ type: 'ticket', ref: 'SHOP-12' }],
    actor: { type: 'agent', name: 'Example assistant', model: 'example-model' }, atCommit: '0123456789abcdef0123456789abcdef01234567',
  });
  claim = added.claim.id;
  await linkClaim(context, { claim, targets: [target], tests: [{ target: testTarget, strength: 'asserts-real' }], actor: { type: 'human', name } });
});

it('retires an inferred claim with no repository without changing its text or ties', async () => {
  const { store, ids, clock, nameInGit } = context;
  const withoutCode = { store, ids, clock, nameInGit };
  const before = (await readCapability(context.store, capability)).claims[0];
  const question = await askToRetire(withoutCode, { claim, reason });
  expect(question).toMatchObject({ status: 'not-checked', code: [{ target, is: 'not-looked-at' }], tests: [{ target: testTarget, is: 'not-looked-at' }] });
  const saved = await retireClaim(withoutCode, question);
  expect((await readCapability(context.store, capability)).claims).toEqual([{ ...before, status: 'retired', answeredIn: saved.changeRecord.id }]);
  expect(saved.changeRecord).toMatchObject({ actor: { type: 'human', name }, origin: 'manual' });
  expect(saved.changeRecord.delta).toEqual([{ op: 'retire', claim, status: 'retired', text, why: reason, recordedAt: '2026-12-17T10:00:00Z', anchors: before?.anchors, tests: before?.tests }]);
  const record = (await context.store.files('change')).find((file) => file.ok && saved.changeFile.endsWith(file.name));
  expect(record?.ok && parseDocument('changeRecord', record.text)).toMatchObject({ ok: true, value: saved.changeRecord });
  expect(textBefore(saved.claim, await readRecorded(context.store))).toMatchObject({ text });
});

it('records retirement after the last answer without becoming the confirmation', async () => {
  const confirmed = await confirmClaim(context, await askToConfirm(context, claim));
  current = { ok: false, reason: 'not-there', problem: 'File is gone' };
  const question = await askToRetire(context, { claim, reason });
  expect(question).toMatchObject({ status: 'in-doubt', code: [{ target, is: 'not-there' }] });
  const saved = await retireClaim(context, question);
  expect(saved.claim).toEqual({ ...confirmed.claim, status: 'retired', answeredIn: saved.changeRecord.id });
  expect(saved.changeRecord.delta[0]).toMatchObject({ op: 'retire', after: confirmed.changeRecord.id });
  expect(textBefore(saved.claim, await readRecorded(context.store))).toMatchObject({ text, file: confirmed.changeFile });
});

it.each(['cannot-be-read', 'cannot-be-compared'] as const)('retires a claim even if its code and test %s', async (unresolved) => {
  current = { ok: false, reason: unresolved, problem: 'The current value cannot be checked' };
  const question = await askToRetire(context, { claim, reason });
  expect(question).toMatchObject({ status: 'not-checked', code: [{ target, is: 'cannot-be-read' }], tests: [{ target: testTarget, is: 'cannot-be-read' }] });
  const saved = await retireClaim(context, question);
  expect(saved.claim).toEqual({ ...question.claim, status: 'retired', answeredIn: saved.changeRecord.id });
  expect(await lintStore(context.store)).toEqual([]);
  expect(await checkClaims(context)).toMatchObject({ checked: 0, toReview: [], problems: [] });
});

it('retires a claim with no ties, but refuses a proposal without writing anything', async () => {
  await editClaim({ status: 'proposed', anchors: [], tests: [] });
  const before = await Promise.all((['change', 'capability'] as const).map((kind) => context.store.files(kind)));
  await expect(askToRetire(context, { claim, reason })).rejects.toThrow('is proposed');
  expect([await context.store.files('change'), await context.store.files('capability')]).toEqual(before);
  await editClaim({ status: 'inferred' });
  const question = await askToRetire(context, { claim, reason });
  expect(question).toMatchObject({ code: [], tests: [] });
  expect((await retireClaim(context, question)).claim.status).toBe('retired');
});

it('refuses a change in tie state, but not a second change to code already shown as changed', async () => {
  const same = await askToRetire(context, { claim, reason });
  const before = await Promise.all((['change', 'capability'] as const).map((kind) => context.store.files(kind)));
  current = 'v1:changed';
  await expect(retireClaim(context, same)).rejects.toThrow('start again');
  expect([await context.store.files('change'), await context.store.files('capability')]).toEqual(before);
  const changed = await askToRetire(context, { claim, reason });
  current = 'v1:changed-again';
  expect((await retireClaim(context, changed)).claim.status).toBe('retired');
});

it.each(['claim', 'record', 'list', 'name', 'code comes back'] as const)('saves nothing when %s changes after the question', async (part) => {
  let inGit = name;
  const answering = { ...context, nameInGit: () => Promise.resolve(inGit) };
  if (part === 'code comes back') current = { ok: false, reason: 'not-there', problem: 'File is gone' };
  const question = await askToRetire(answering, { claim, reason });
  if (part === 'claim') await editClaim({ text: 'Edited while asking.' });
  if (part === 'record') {
    const file = (await context.store.files('change')).find((file) => file.ok && file.text.includes('op: add'));
    if (file?.ok !== true) throw new Error('test claim has no add record');
    await context.store.write('change', file.name.slice(0, -'.yaml'.length), file.text.replace(/^intent:.+/m, 'intent: Edited while asking.'));
  }
  if (part === 'list' || part === 'name') {
    const change = peopleRecord({ id: 'a2', list: [name, 'Marta Example'], add: ['Marta Example'], after: ['a1'], by: name });
    if (part === 'list') await context.store.write('change', change.name, change.text);
    else inGit = 'Marta Example';
  }
  if (part === 'code comes back') current = 'v1:original';
  const before = await Promise.all((['change', 'capability'] as const).map((kind) => context.store.files(kind)));
  await expect(retireClaim(answering, question)).rejects.toThrow('start again');
  expect([await context.store.files('change'), await context.store.files('capability')]).toEqual(before);
});

async function editClaim(change: Partial<Claim>): Promise<void> {
  const saved = await readCapability(context.store, capability);
  const [before] = saved.claims;
  if (before === undefined) throw new Error('missing test claim');
  await context.store.write('capability', capability, serializeDocument('capability', { ...saved, claims: [{ ...before, ...change }] }));
}

it('reports a retired status with no retirement record and directs the reader to restore the previous status', async () => {
  const confirmed = await confirmClaim(context, await askToConfirm(context, claim));
  await editClaim({ status: 'retired' });
  const lint = await lintStore(context.store);
  const checked = await checkClaims(context);
  expect(lint).toHaveLength(1);
  expect(lint[0]?.problem).toContain(`claim ${claim} says retired, but no record that counts says who retired it`);
  expect(lint[0]?.problem).toContain(confirmed.changeFile);
  expect(lint[0]?.problem).toContain('put back "confirmed"');
  expect(checked).toMatchObject({ checked: 1, toReview: [{ claim, status: 'in-doubt' }], problems: lint });
});

it('reports a retirement left out of the claim as the only reason for doubt and lets retire repair it', async () => {
  const saved = await retireClaim(context, await askToRetire(context, { claim, reason }));
  await editClaim({ status: 'inferred' });
  current = { ok: false, reason: 'not-there', problem: 'File is gone' };
  const lint = await lintStore(context.store);
  expect(lint).toHaveLength(1);
  expect(lint[0]?.problem).toContain(saved.changeFile);
  expect(lint[0]?.problem).toContain(`ctxdoc retire ${claim}`);
  expect((await showCapability(context, capability)).claims[0]).toMatchObject({ status: 'in-doubt', why: { records: [expect.stringContaining(saved.changeFile)], code: [], tests: [] } });
  for (const ask of [
    () => askToConfirm(context, claim),
    () => askToReaffirm(context, { claim, reason }),
    () => askToReaffirm(context, { claim, reason, newText: 'A new price applies.' }),
    () => askToUnlink(context, { claim, reason, targets: [target], tests: [] }),
    () => linkClaim(context, { claim, targets: ['src/new.ts#newPrice'], actor: { type: 'human', name } }),
  ]) await expect(ask()).rejects.toThrow(saved.changeFile);
  await retireClaim(context, await askToRetire(context, { claim, reason }));
  expect(await lintStore(context.store)).toEqual([]);
  expect(await checkClaims(context)).toMatchObject({ checked: 0, toReview: [], problems: [] });
});

it('treats a changed text or tie on a properly retired claim as a lint note, not a check error', async () => {
  await retireClaim(context, await askToRetire(context, { claim, reason }));
  await editClaim({ text: 'Edited after retirement.', anchors: [] });
  const lint = await lintStore(context.store);
  expect(lint).toHaveLength(2);
  const notes = lint.filter(({ note }) => note === true).map(({ problem }) => problem).join('\n');
  expect(notes).toContain('has different text');
  expect(notes).toContain(target);
  expect(await checkClaims(context)).toMatchObject({ checked: 0, problems: [], toReview: [] });
  expect((await showRetired(context, capability)).claims).toEqual([
    { id: claim, text: 'Edited after retirement.', retiredText: text, retiredBy: name, recordedAt: '2026-12-17T10:00:00Z', why: reason },
  ]);
});

it('turns the loss of claim add behind a reaffirm and retirement into a note', async () => {
  await confirmClaim(context, await askToConfirm(context, claim));
  await reaffirmClaim(context, await askToReaffirm(context, { claim, reason: 'The discount still applies.' }));
  const saved = await retireClaim(context, await askToRetire(context, { claim, reason }));
  const added = saved.claim.provenance.changeId;
  const source = context.store;
  const store = { ...source, files: async (kind: Parameters<typeof source.files>[0]) =>
    (await source.files(kind)).filter(({ name }) => kind !== 'change' || !name.endsWith(`-${added}.yaml`)) };
  const problems = await lintStore(store);
  expect(problems).toHaveLength(1);
  expect(problems[0]).toMatchObject({ note: true });
  expect(problems[0]?.problem).toContain(`change ${added}, which has no change record`);
  expect(await checkClaims({ ...context, store })).toMatchObject({ checked: 0, problems: [], toReview: [] });
});

it.each(['missing', 'discarded', 'off-list'] as const)('reports a %s retirement record without treating it as confirmation', async (kind) => {
  if (kind === 'discarded') await confirmClaim(context, await askToConfirm(context, claim));
  const saved = await retireClaim(context, await askToRetire(context, { claim, reason }));
  const file = saved.changeFile.slice('changes/'.length);
  let store = context.store;
  if (kind === 'missing') {
    const source = store;
    store = { ...source, files: async (kind) => (await source.files(kind)).filter(({ name }) => kind !== 'change' || name !== file) };
  } else {
    const changed = kind === 'discarded' ? { ...saved.changeRecord, status: 'discarded' as const }
      : { ...saved.changeRecord, actor: { type: 'human' as const, name: 'Marta Example' } };
    await store.write('change', file.slice(0, -'.yaml'.length), serializeDocument('changeRecord', changed));
  }
  const problems = await lintStore(store);
  expect(problems).toHaveLength(1);
  const [problem] = problems;
  expect(problem?.note).toBeUndefined();
  expect(problem?.problem).toContain('no record that counts says who retired it');
  expect(problem?.problem).toContain(kind === 'missing' ? saved.changeRecord.id : kind === 'discarded' ? 'put back "confirmed"' : 'Marta Example');
  expect((await checkClaims({ ...context, store })).problems).toEqual(problems);
  if (kind === 'off-list') {
    expect(problem?.problem).toContain('ctxdoc people add');
    const change = peopleRecord({ id: 'a2', list: [name, 'Marta Example'], add: ['Marta Example'], after: ['a1'], by: name });
    await store.write('change', change.name, change.text);
    expect(await lintStore(store)).toEqual([]);
  }
});

it('treats a retired claim with no source as a single note and does not look at its code', async () => {
  await retireClaim(context, await askToRetire(context, { claim, reason }));
  await editClaim({ sources: [] });
  const problems = await lintStore(context.store);
  expect(problems).toHaveLength(1);
  expect(problems[0]).toMatchObject({ note: true, problem: `claim ${claim} has no source` });
  const never = (): never => { throw new Error('looked at code of retired claim'); };
  const anchoring = { resolve: never, resolveFile: never, resolveTest: never, resolveSignature: never };
  expect(await checkClaims({ ...context, anchoring })).toMatchObject({ checked: 0, problems: [], toReview: [] });
  expect((await showCapability({ ...context, anchoring }, capability)).claims).toEqual([]);
  expect(await renderStoreViews({ ...context, anchoring }, capability)).toMatchObject({ claims: 0 });
});

it('still counts the retirement of a person who has since left the list', async () => {
  await retireClaim(context, await askToRetire(context, { claim, reason }));
  const change = peopleRecord({ id: 'a2', list: ['Marta Example'], add: ['Marta Example'], remove: [name], after: ['a1'], by: name });
  await context.store.write('change', change.name, change.text);
  expect(await lintStore(context.store)).toEqual([]);
  expect((await showRetired(context, capability)).claims[0]?.retiredBy).toBe(name);
});

it('names an unreadable last retirement answer without adding a contradictory note', async () => {
  const saved = await retireClaim(context, await askToRetire(context, { claim, reason }));
  await context.store.write('change', saved.changeFile.slice('changes/'.length, -'.yaml'.length), '[');
  const problems = (await lintStore(context.store)).filter(({ file }) => file === `capabilities/${capability}.yaml`);
  expect(problems).toHaveLength(1);
  expect(problems[0]?.problem).toContain(`mend ${saved.changeFile}, its last answer, which cannot be read`);
});

it('tells the reader to restore the retirement record when its last answer is about something else', async () => {
  await editClaim({ status: 'retired', answeredIn: 'chg-000000a1' });
  const problems = await lintStore(context.store);
  expect(problems[0]?.problem).toContain('is not an answer about this claim: put that record back from git as it was; if it was never about this claim, put the claim back');
  expect(problems[0]?.problem).not.toContain('put back "inferred"');
});

it('tells the reader to restore the add record when it wrongly brought a retired claim', async () => {
  const [original] = (await readCapability(context.store, capability)).claims;
  const files = await context.store.files('change');
  const add = files.find(({ name }) => name.endsWith(`-${original?.provenance.changeId ?? ''}.yaml`));
  if (add?.ok !== true) throw new Error('missing add record');
  await context.store.write('change', add.name.slice(0, -'.yaml'.length), add.text.replace('status: inferred', 'status: retired'));
  await editClaim({ status: 'retired' });
  const problems = await lintStore(context.store);
  expect(problems[0]?.problem).toContain('put that record back from git as it was');
  expect(problems[0]?.problem).not.toContain('put back "retired"');
});

it('does not offer retirement as code advice before an unreadable record is mended', async () => {
  current = 'v1:changed';
  await context.store.write('change', '2026-12-17-chg-000000zz', '[');
  const [shown] = (await showCapability(context, capability)).claims;
  expect(shown?.why?.whatToDo).toContain('mend first');
  expect(shown?.why?.whatToDo).not.toContain('ctxdoc retire');
});

it.each(['changed', 'not-there'] as const)('offers retirement last for code that is %s, but not after losing a record', async (state) => {
  await confirmClaim(context, await askToConfirm(context, claim));
  current = state === 'changed' ? 'v1:changed' : { ok: false, reason: 'not-there', problem: 'File is gone' };
  const command = `ctxdoc retire ${claim} --reason '<why>'`;
  const [shown] = (await showCapability(context, capability)).claims;
  expect(shown?.why?.whatToDo).toContain('Only if the application no longer does this, a person on the list can retire it. Retiring cannot be undone:');
  expect(shown?.why?.whatToDo?.includes(command)).toBe(true);
  expect(shown?.why?.whatToDo?.indexOf(command)).toBeGreaterThan(shown?.why?.whatToDo?.indexOf(state === 'changed' ? 'ctxdoc correct' : 'ctxdoc unlink') ?? Infinity);
  const add = (await readCapability(context.store, capability)).claims[0]?.provenance.changeId;
  const store = { ...context.store, files: async (kind: Parameters<typeof context.store.files>[0]) =>
    (await context.store.files(kind)).filter((file) => !file.name.includes(add ?? 'no-record')) };
  const [noRecord] = (await showCapability({ ...context, store }, capability)).claims;
  expect(noRecord?.why?.whatToDo).not.toContain(command);
});
