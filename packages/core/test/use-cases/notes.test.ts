import { expect, it } from 'vitest';
import { addCapability, CommandError, createMemoryStore, initStore, writeNote } from '../../src/index.js';

it('counts all discarded alternatives in the write limit without touching the previous note', async () => {
  const store = createMemoryStore();
  await initStore(store, { project: 'Shop' });
  await addCapability(store, { id: 'order-pricing', title: 'Order pricing', summary: 'Prices.', owners: [], paths: [] });
  let next = 0;
  const context = {
    store,
    clock: { now: () => new Date('2027-01-12T17:41:09Z') },
    ids: { next: () => `chg-0000000${String(++next)}` },
  };
  const actor = { type: 'human', name: 'Pedro Example' } as const;
  const input = {
    kind: 'decision', capability: 'order-pricing', text: 'a'.repeat(1997), why: 'ñ', alternatives: ['x', '🙂'],
  } as const;
  const decision = { ...input, alternatives: [...input.alternatives] };
  await expect(writeNote(context, decision, actor)).resolves.toMatchObject({ id: 'chg-00000001' });
  const before = await store.files('change');
  const refusal: unknown = await writeNote(context, { ...decision, text: `${decision.text}a` }, actor)
    .then(() => undefined, (error: unknown) => error);
  expect(refusal).toBeInstanceOf(CommandError);
  if (refusal instanceof CommandError) expect(refusal.message).toContain('2,001 characters together, and a note can have 2,000');
  expect(await store.files('change')).toEqual(before);
});

it('waits to write a note until the other store operation releases the lock', async () => {
  const store = createMemoryStore();
  await initStore(store, { project: 'Shop' });
  await addCapability(store, { id: 'order-pricing', title: 'Order pricing', summary: 'Prices.', owners: [], paths: [] });
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const other = store.exclusively(async () => {
    entered.resolve(undefined);
    await release.promise;
  });
  await entered.promise;
  const first = Promise.withResolvers<'queued' | 'reading'>();
  const watched = {
    ...store,
    exclusively: ((change) => {
      first.resolve('queued');
      return store.exclusively(change);
    }) satisfies typeof store.exclusively,
    list: ((kind) => {
      first.resolve('reading');
      return store.list(kind);
    }) satisfies typeof store.list,
  };
  const note = writeNote({
    store: watched,
    clock: { now: () => new Date('2027-01-12T17:41:09Z') },
    ids: { next: () => 'chg-00000001' },
  }, { kind: 'change', capability: 'order-pricing', text: 'Prices include tax' }, { type: 'human', name: 'Pedro Example' });
  try {
    expect(await first.promise).toBe('queued');
    expect(await store.files('change')).toEqual([]);
  } finally {
    release.resolve(undefined);
    await Promise.all([other, note]);
  }
  expect(await store.files('change')).toHaveLength(1);
});
