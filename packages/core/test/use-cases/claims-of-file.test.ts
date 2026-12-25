import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  claimsOfFile,
  createMemoryStore,
  initStore,
  readCapability,
  serializeDocument,
  type Anchor,
  type Claim,
  type RepositoryFiles,
  type Store,
  type TestRef,
} from '../../src/index.js';

let store: Store;
/** The files that are there, each with the one it leads to: itself, unless it is a symbolic link. */
let there: Map<string, string>;

const files: RepositoryFiles = {
  find(path) {
    const file = there.get(path);
    return Promise.resolve(file === undefined ? { ok: false, problem: `there is no file ${path}` } : { ok: true, file });
  },
};

const body = (target: string): Anchor => ({ target, mode: 'body', fingerprint: 'v1:1', lang: 'typescript' });
const signature = (target: string): Anchor => ({ ...body(target), mode: 'signature' });
const wholeFile = (target: string): Anchor => ({ ...body(target), mode: 'file' });
const test = (target: string): TestRef => ({ target, fingerprint: 'v1:1', strength: 'asserts-real', strengthSource: 'person' });

function claim(number: number, anchors: Anchor[], tests?: TestRef[]): Claim {
  return {
    id: `clm-0000000${String(number)}`,
    kind: 'rule',
    audience: 'both',
    text: `Rule ${String(number)}.`,
    status: 'inferred',
    anchors,
    ...(tests === undefined ? {} : { tests }),
    sources: [{ type: 'ticket', ref: 'SHOP-12' }],
    provenance: {
      recordedBy: { type: 'human', name: 'Pedro Example' },
      recordedAt: '2026-12-18T09:30:00Z',
      changeId: 'chg-00000001',
      atCommit: '0123456789abcdef0123456789abcdef01234567',
    },
  };
}

async function capability(id: string, claims: Claim[]): Promise<void> {
  const added = await addCapability(store, { id, title: `Title of ${id}`, summary: 'One thing.', owners: [], paths: [] });
  await store.write('capability', id, serializeDocument('capability', { ...added, claims }));
}

/** What the claims of a file are, without the rest of each capability. */
async function found(path: string): Promise<object[]> {
  return (await claimsOfFile({ store, files }, path)).flatMap(({ id, claims }) =>
    claims.map(({ id: claimId, anchors, tests }) => ({
      capability: id,
      claim: claimId,
      code: anchors.map(({ target, mode }) => `${mode} ${target}`),
      tests: tests?.map(({ target }) => target),
    })),
  );
}

beforeEach(async () => {
  store = createMemoryStore();
  await initStore(store, { project: 'sample-app' });
  there = new Map(['src/a.ts', 'src/a.tsx', 'lib/src/a.ts', 'src/b.ts', 'test/a.test.ts'].map((path) => [path, path]));
});

describe('claimsOfFile', () => {
  it.each([
    ['a whole piece', body('src/a.ts#price'), 'body src/a.ts#price'],
    ['its signature', signature('src/a.ts#price'), 'signature src/a.ts#price'],
    ['the whole file', wholeFile('src/a.ts'), 'file src/a.ts'],
  ])('finds a claim tied to %s', async (_, anchor, code) => {
    await capability('order-pricing', [claim(1, [anchor]), claim(2, [body('src/b.ts#price')])]);

    expect(await found('src/a.ts')).toEqual([{ capability: 'order-pricing', claim: 'clm-00000001', code: [code], tests: undefined }]);
  });

  it('gives every piece of that file that a claim depends on, and none of the others', async () => {
    await capability('order-pricing', [
      claim(
        1,
        [body('src/a.ts#price'), body('src/b.ts#price'), signature('src/a.ts#Cart.add'), wholeFile('src/a.ts')],
        [test('src/a.ts#is priced'), test('test/a.test.ts#is priced')],
      ),
    ]);

    expect(await found('src/a.ts')).toEqual([
      {
        capability: 'order-pricing',
        claim: 'clm-00000001',
        code: ['body src/a.ts#price', 'signature src/a.ts#Cart.add', 'file src/a.ts'],
        tests: ['src/a.ts#is priced'],
      },
    ]);
  });

  it('finds the rules tied to the tests of a file, whatever the title holds', async () => {
    await capability('order-pricing', [
      claim(1, [body('src/a.ts#price')], [test('test/a.test.ts#order #2 of src/b.ts#price')]),
      claim(2, [body('src/a.ts#price')]),
    ]);

    expect(await found('test/a.test.ts')).toEqual([
      { capability: 'order-pricing', claim: 'clm-00000001', code: [], tests: ['test/a.test.ts#order #2 of src/b.ts#price'] },
    ]);
    expect(await found('src/b.ts')).toEqual([]);
  });

  it('looks in every capability, and leaves out the ones with no claim on the file', async () => {
    await capability('customer-notice', [claim(1, [body('src/a.ts#notify')])]);
    await capability('order-placement', [claim(2, [body('src/b.ts#place')])]);
    await capability('order-pricing', [claim(3, [body('src/a.ts#price')])]);

    const capabilities = await claimsOfFile({ store, files }, 'src/a.ts');
    expect(capabilities.map(({ title, claims }) => [title, claims.map(({ text }) => text)])).toEqual([
      ['Title of customer-notice', ['Rule 1.']],
      ['Title of order-pricing', ['Rule 3.']],
    ]);
  });

  it('takes no path for another that starts or ends the same', async () => {
    await capability('order-pricing', [
      claim(1, [body('src/a.ts#price')]),
      claim(2, [body('src/a.tsx#price')]),
      claim(3, [wholeFile('lib/src/a.ts')]),
    ]);

    const ids = async (path: string): Promise<string[]> =>
      (await claimsOfFile({ store, files }, path)).flatMap(({ claims }) => claims.map(({ id }) => id));
    expect(await ids('src/a.ts')).toEqual(['clm-00000001']);
    expect(await ids('src/a.tsx')).toEqual(['clm-00000002']);
    expect(await ids('lib/src/a.ts')).toEqual(['clm-00000003']);
  });

  it('finds the claims tied to the same file by another path, and gives the path they were tied with', async () => {
    there.set('src/linked.ts', 'src/a.ts');
    await capability('order-pricing', [claim(1, [body('src/a.ts#price')]), claim(2, [body('src/linked.ts#price')])]);

    const both = [
      { capability: 'order-pricing', claim: 'clm-00000001', code: ['body src/a.ts#price'], tests: undefined },
      { capability: 'order-pricing', claim: 'clm-00000002', code: ['body src/linked.ts#price'], tests: undefined },
    ];
    expect(await found('src/a.ts')).toEqual(both);
    expect(await found('src/linked.ts')).toEqual(both);
  });

  it('answers for a file that is there when another tied one is gone', async () => {
    await capability('order-pricing', [claim(1, [body('src/gone.ts#price'), body('src/a.ts#price')])]);

    expect(await found('src/a.ts')).toMatchObject([{ code: ['body src/a.ts#price'] }]);
  });

  it('refuses a file that does not exist, also when a claim is tied to it', async () => {
    await capability('order-pricing', [claim(1, [body('src/gone.ts#price')])]);

    await expect(claimsOfFile({ store, files }, 'src/gone.ts')).rejects.toThrow(new CommandError('there is no file src/gone.ts'));
  });

  it.each([
    ['../a.ts', 'must be relative to the repository root and use forward slashes'],
    ['/src/a.ts', 'must be relative to the repository root and use forward slashes'],
    ['src\\a.ts', 'must be relative to the repository root and use forward slashes'],
    ['src/a.ts#price', 'must be the <path> of a file, without #, for example src/pricing.ts'],
    ['', 'must be the <path> of a file, without #, for example src/pricing.ts'],
  ])('refuses "%s" before it looks for it', async (path, problem) => {
    there.set(path, path);

    await expect(claimsOfFile({ store, files }, path)).rejects.toThrow(new CommandError(`${path}: ${problem}`));
  });

  it('refuses a store with a capability that cannot be read, even when another one has the answer', async () => {
    await capability('order-pricing', [claim(1, [body('src/a.ts#price')])]);
    await store.write('capability', 'returns', 'contextdoc: 1\n');

    await expect(claimsOfFile({ store, files }, 'src/a.ts')).rejects.toThrow('capabilities/returns.yaml cannot be read');
  });

  it('writes nothing', async () => {
    await capability('order-pricing', [claim(1, [body('src/a.ts#price'), body('src/b.ts#price')])]);
    const before = await readCapability(store, 'order-pricing');
    const readOnly: Store = { ...store, write: () => Promise.reject(new Error('something was written')) };

    await claimsOfFile({ store: readOnly, files }, 'src/a.ts');
    expect(await readCapability(store, 'order-pricing')).toEqual(before);
  });
});
