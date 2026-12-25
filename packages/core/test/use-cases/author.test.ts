import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  createMemoryStore,
  encodeId,
  holdsEmail,
  initStore,
  linkClaim,
  storeKinds,
  type Actor,
  type LinkContext,
  type Store,
} from '../../src/index.js';

describe('holdsEmail', () => {
  it.each([
    'pedro@example.com',
    'pedro.example+shop@mail.example.com',
    'pedro@localhost',
    'PEDRO@EXAMPLE.COM',
    'mailto:pedro@example.com',
    'Pedro Example <pedro@example.com>',
    'Pedro Example<pedro@example.com>',
    'Pedro Example (pedro@example.com)',
    'Pedro Example [pedro@example.com]',
    'pedro@example.com (Pedro Example)',
    'Pedro, pedro@example.com, Sales',
    '"Pedro Example"@example.com',
    '12345+pedro@users.noreply.example.com',
    'pedro＠example.com',
    'pedro﹫example.com',
    'josé@example.com',
    '李@example.com',
    'pedro@[192.0.2.1]',
  ])('finds one in %s', (name) => {
    expect(holdsEmail(name)).toBe(true);
  });

  it.each([
    'Pedro Example',
    'Pedro',
    "O'Brien, Seán",
    'José Mª Ruiz',
    'Jean-Luc Example',
    'María de los Ángeles Example y Example',
    'Dr. Ada Example, PhD',
    'Ada Example (Sales)',
    'Ada Example <Sales>',
    '李小龍',
    'Мария Пример',
    'محمد',
    'X Æ A-12',
    'example.com',
    'Pedro @ Acme',
    'Pedro @acme',
    '@pedro',
    '(@pedro)',
    '<@pedro>',
    '@acme/payments',
    'pedro@',
  ])('finds none in %s', (name) => {
    expect(holdsEmail(name)).toBe(false);
  });
});

describe('the author that is stored', () => {
  let store: Store;
  let context: LinkContext;

  beforeEach(async () => {
    let next = 0;
    store = createMemoryStore();
    context = {
      store,
      clock: { now: () => new Date('2026-12-17T10:00:00Z') },
      ids: {
        next(prefix) {
          next += 1;
          return encodeId(prefix, [0, 0, 0, 0, next]);
        },
      },
      anchoring: {
        resolve: () => Promise.reject(new Error('not used')),
        resolveSignature: () => Promise.reject(new Error('not used')),
        resolveFile: () => Promise.resolve({ ok: true, fingerprint: 'v1:all of it' }),
        resolveTest: () => Promise.reject(new Error('not used')),
      },
    };
    await initStore(store, { project: 'sample-app' });
    await addCapability(store, { id: 'order-pricing', title: 'Order pricing', summary: 'Prices.', owners: [], paths: [] });
  });

  const claimBy = (actor: Actor): ReturnType<typeof addClaim> =>
    addClaim(context, {
      capability: 'order-pricing',
      kind: 'rule',
      audience: 'both',
      text: 'The tax is applied after the discount.',
      sources: [{ type: 'ticket', ref: 'SHOP-12' }],
      alternatives: [],
      actor,
      atCommit: '0123456789abcdef0123456789abcdef01234567',
    });
  const linkBy = (actor: Actor, claim: string): ReturnType<typeof linkClaim> =>
    linkClaim(context, { claim, targets: ['src/pricing.ts'], actor });

  async function everything(): Promise<string> {
    const documents: string[] = [];
    for (const kind of storeKinds) {
      for (const id of await store.list(kind)) documents.push(`${kind} ${id}\n${(await store.read(kind, id)) ?? ''}`);
    }
    return documents.join('\n');
  }

  it('is the type, the name and the model, whatever else a caller gives', async () => {
    const pedro: Actor = { type: 'human', name: 'Pedro Example', email: 'pedro@example.com' };
    const agent: Actor = { type: 'agent', name: 'claude-code', model: 'claude-opus-5-5', email: 'agent@example.com' };

    const { claim, changeRecord } = await claimBy(pedro);
    expect(claim.provenance.recordedBy).toEqual({ type: 'human', name: 'Pedro Example' });
    expect(changeRecord.actor).toEqual({ type: 'human', name: 'Pedro Example' });
    expect((await linkBy(agent, claim.id)).changeRecord.actor).toEqual({
      type: 'agent',
      name: 'claude-code',
      model: 'claude-opus-5-5',
    });
    expect(await everything()).not.toContain('@');
  });

  it('is refused when its name holds an e-mail, which is not repeated, and nothing is written', async () => {
    const { claim } = await claimBy({ type: 'human', name: 'Ada Example' });
    const before = await everything();

    for (const name of ['pedro@example.com', 'Pedro Example <pedro@example.com>', 'pedro＠example.com']) {
      const actor: Actor = { type: 'human', name };
      for (const write of [() => claimBy(actor), () => linkBy(actor, claim.id)]) {
        const error: unknown = await write().catch((reason: unknown) => reason);
        expect(error).toEqual(
          new CommandError('the name of the author holds an e-mail. Nothing was saved: give a name and surname instead'),
        );
      }
    }
    expect(await everything()).toBe(before);
  });

  it('is one line, in its name and in its model, and nothing is written otherwise', async () => {
    const { claim } = await claimBy({ type: 'human', name: 'Ada Example' });
    const before = await everything();
    const why = 'has a line break (U+000A) at character 4, and must be one line with no control characters';
    const cases: [Actor, CommandError][] = [
      [{ type: 'human', name: 'Ada\nEve' }, new CommandError(`the name of the author ${why}. Nothing was saved`)],
      [{ type: 'agent', name: 'agent', model: 'one\ntwo' }, new CommandError('the author is not valid', [`model: ${why}`])],
    ];
    for (const [actor, refusal] of cases) {
      for (const write of [() => claimBy(actor), () => linkBy(actor, claim.id)]) {
        const error: unknown = await write().catch((reason: unknown) => reason);
        expect(error).toEqual(refusal);
        expect(error).toHaveProperty('problems', refusal.problems);
      }
    }
    expect(await everything()).toBe(before);
  });
});
