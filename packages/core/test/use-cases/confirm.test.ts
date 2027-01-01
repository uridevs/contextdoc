import { beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  addCapability,
  addClaim,
  askToConfirm,
  checkClaims,
  confirmClaim,
  createMemoryStore,
  encodeId,
  initStore,
  isAccepted,
  linesOfWhy,
  linkClaim,
  lintStore,
  parseDocument,
  readCapability,
  renderCapabilityViews,
  serializeDocument,
  showCapability,
  type Anchoring,
  type Claim,
  type CodeText,
  type ConfirmContext,
  type ConfirmQuestion,
  type ShownClaim,
  type Store,
  type StoreFile,
  type TestResolution,
  type Unresolved,
} from '../../src/index.js';
import { asCheckNames, asLintNames, asShown, unmarked } from '../as-shown.js';
import { peopleRecord } from '../../src/testing/index.js';

// ADR-0024, "How a person answers", "What is kept of an answer" and "Every answer has its record"; ADR-0025, "What an answer does".

const agent = { type: 'agent', name: 'Claude Code', model: 'a-model' } as const;
const [price, signature, whole] = ['src/pricing.ts#priceOrder', 'src/notice.ts#sendNotice', 'src/limits.ts'];
const [bulkTest, taxTest] = ['test/pricing.test.ts#takes 10 % off', 'test/pricing.test.ts#adds the tax'];
const [bulk, choice] = ['clm-00000002', 'clm-00000004'];
const [added, linked, answered] = ['2026-12-17-chg-00000001', '2026-12-17-chg-00000005', '2026-12-26-chg-00000006'];
const answer = 'chg-00000006';
const answerFile = `changes/${answered}.yaml`;
const pricing = 'order-pricing';
const capabilityFile = `capabilities/${pricing}.yaml`;

let store: Store;
let context: ConfirmContext;
let now: string;
let name: string | undefined;
/** What each target has now: what counts of it, and the comments, which do not. Or why nothing can be said of it. */
let code: Map<string, { value: string; comment?: string; stoppedBy?: { word: string; line: number } } | Unresolved | Error>;
/** What files() gives in place of the documents of the store. Undefined takes the file away. */
let instead: Map<string, StoreFile | undefined>;

const notThere: Unresolved = { ok: false, reason: 'not-there', problem: 'write it well' };
function at(target: string): Promise<Exclude<ReturnType<typeof code.get>, Error | undefined>> {
  const found = code.get(target) ?? notThere;
  return found instanceof Error ? Promise.reject(found) : Promise.resolve(found);
}
async function valueOf(target: string): Promise<Extract<TestResolution, { ok: true }> | Unresolved> {
  const found = await at(target);
  if ('ok' in found) return found;
  return { ok: true, fingerprint: `v1:${found.value}`, pieces: [], ...(found.stoppedBy && { stoppedBy: found.stoppedBy }) };
}
async function textOf(target: string): ReturnType<CodeText['textOf']> {
  const found = await at(target);
  return 'ok' in found ? found : { ok: true, passages: [{ line: 3, text: `${found.value}\n// ${found.comment ?? ''}` }] };
}
const anchoring: Anchoring & CodeText = {
  resolve: ({ path, symbol }) => valueOf(`${path}#${symbol}`),
  resolveSignature: async ({ path, symbol }) => {
    const found = await valueOf(`${path}#${symbol}`);
    return found.ok ? { ...found, leavesOut: true, returnsNotWritten: [] } : found;
  },
  resolveFile: valueOf,
  resolveTest: ({ path, title }) => valueOf(`${path}#${title}`),
  textOf: (path, symbol) => textOf(symbol === undefined ? path : `${path}#${symbol}`),
  textOfTest: (path, title) => textOf(`${path}#${title}`),
};

beforeEach(async () => {
  let next = 0;
  now = '2026-12-17T10:00:00Z';
  name = 'Pedro Example';
  instead = new Map();
  code = new Map([[price, { value: 'sum' }], [signature, { value: 'twice' }], [whole, { value: '5' }], [bulkTest, { value: '9000' }], [taxTest, { value: '9360' }]]);
  const memory = createMemoryStore();
  store = {
    ...memory,
    async files(kind) {
      const files = new Map((await memory.files(kind)).map((file) => [file.name, file]));
      for (const [key, file] of instead) {
        const [ofKind, fileName = ''] = key.split('/');
        if (ofKind !== kind) continue;
        if (file === undefined) files.delete(fileName);
        else files.set(fileName, file);
      }
      return [...files.values()];
    },
  };
  context = {
    store,
    anchoring,
    clock: { now: () => new Date(now) },
    ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, (next += 1)]) },
    nameInGit: () => Promise.resolve(name),
  };
  await initStore(store, { project: 'sample-app' });
  const people = peopleRecord({ id: 'a1', list: ['Pedro Example'] });
  await store.write('change', people.name, people.text);
  await addCapability(store, { id: pricing, title: 'Order price', summary: 'The price.', owners: [], paths: [] });
  await add('rule', 'Five or more copies get 10% off.');
  await add('decision', 'Prices are kept in cents.', ['Decimals: they lose cents']);
  await linkClaim(context, {
    claim: bulk,
    targets: [price, whole],
    tests: [{ target: bulkTest, strength: 'asserts-real' }, { target: taxTest, strength: 'runs-only' }],
    actor: agent,
  });
  now = '2026-12-26T09:30:00Z';
});

async function add(kind: Claim['kind'], text: string, alternatives: string[] = []): Promise<string> {
  const { claim } = await addClaim(context, {
    ...{ capability: pricing, kind, audience: 'both', text, alternatives, actor: agent },
    ...{ sources: [{ type: 'ticket', ref: 'SHOP-12' }], atCommit: '0123456789abcdef0123456789abcdef01234567' },
  });
  return claim.id;
}

const read = async (kind: 'capability' | 'change', id: string): Promise<string> => (await store.read(kind, id)) ?? '';

async function edit(kind: 'capability' | 'change', id: string, from: string, to: string): Promise<void> {
  const before = await read(kind, id);
  expect(before).toContain(from);
  await store.write(kind, id, before.replace(from, to));
}

/** Every document of the store, byte by byte. */
async function stored(): Promise<string> {
  const all: unknown[] = [];
  for (const kind of ['settings', 'capability', 'change', 'view'] as const) {
    for (const id of await store.list(kind)) all.push([kind, id, await store.read(kind, id)]);
  }
  return JSON.stringify(all);
}

const confirm = async (id = bulk): Promise<Awaited<ReturnType<typeof confirmClaim>>> => confirmClaim(context, await askToConfirm(context, id));

async function claimNow(id = bulk): Promise<Claim> {
  const claim = (await readCapability(store, pricing)).claims.find((one) => one.id === id);
  if (claim === undefined) throw new Error(`${id} is not there`);
  return claim;
}

async function shown(id = bulk): Promise<ShownClaim> {
  const claim = (await showCapability({ store, anchoring }, pricing)).claims.find((one) => one.id === id);
  if (claim === undefined) throw new Error(`${id} is not there`);
  return asShown(claim);
}

/** Why it was refused, all in one text, once it is sure that the store is the same byte by byte. */
async function refused(asked: () => Promise<unknown>): Promise<string> {
  const before = await stored();
  const error: unknown = await asked().then(() => undefined, (why: unknown) => why);
  if (!(error instanceof CommandError)) throw new Error(`it was not refused: ${String(error)}`);
  expect(await stored()).toBe(before);
  return [error.message, ...error.problems].map(unmarked).join('\n');
}

describe('the question', () => {
  it('has the claim as it is stored, its code, its tests with what each one is said to prove, and as whom one answers', async () => {
    const before = await stored();
    expect(await askToConfirm(context, bulk)).toEqual({
      capability: pricing,
      claim: await claimNow(),
      code: [
        { target: price, mode: 'body', passages: [{ line: 3, text: 'sum\n// ' }] },
        { target: whole, mode: 'file', passages: [{ line: 3, text: '5\n// ' }] },
      ],
      tests: [
        { target: bulkTest, strength: 'asserts-real', fingerprint: 'v1:9000', changed: false, passages: [{ line: 3, text: '9000\n// ' }] },
        { target: taxTest, strength: 'runs-only', fingerprint: 'v1:9360', changed: false, passages: [{ line: 3, text: '9360\n// ' }] },
      ],
      lost: [],
      name: 'Pedro Example',
      list: ['Pedro Example'],
    } satisfies ConfirmQuestion);
    expect((await claimNow()).provenance.recordedBy).toEqual(agent);
    expect(await stored()).toBe(before);
  });

  it('has the alternatives of a decision, and no code when there is none', async () => {
    expect(await askToConfirm(context, choice)).toMatchObject({ claim: { kind: 'decision', alternatives: ['Decimals: they lose cents'] }, code: [], tests: [] });
  });

  // One after another, a file with many ties is read again for each one. Files go one by one, because the system lets only so many be open.
  it('asks at once for the code of all the ties of one file, and file by file, and has them in the order of the claim', async () => {
    const other = 'src/pricing.ts#percentOf';
    code.set(other, { value: 'percent' });
    await linkClaim(context, { claim: bulk, targets: [other], actor: agent });
    const waiting = new Map<string, number>();
    const seen: Record<string, number>[] = [];
    const watched = async <T>(path: string, ask: () => Promise<T>): Promise<T> => {
      waiting.set(path, (waiting.get(path) ?? 0) + 1);
      seen.push(Object.fromEntries(waiting));
      const answer = await ask();
      // Those asked for at once are all waiting by now.
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      const left = (waiting.get(path) ?? 0) - 1;
      if (left === 0) waiting.delete(path);
      else waiting.set(path, left);
      return answer;
    };
    const question = await askToConfirm(
      {
        ...context,
        anchoring: {
          ...anchoring,
          textOf: (path, symbol) => watched(path, () => anchoring.textOf(path, symbol)),
          textOfTest: (path, title) => watched(path, () => anchoring.textOfTest(path, title)),
        },
      },
      bulk,
    );
    expect(seen).toEqual([{ 'src/pricing.ts': 1 }, { 'src/pricing.ts': 2 }, { [whole]: 1 }, { 'test/pricing.test.ts': 1 }, { 'test/pricing.test.ts': 2 }]);
    expect(question.code.map(({ target }) => target)).toEqual([price, whole, other]);
    expect(question.tests.map(({ target }) => target)).toEqual([bulkTest, taxTest]);
  });

  it('can go through JSON and come back, as a page would send it', async () => {
    const question = JSON.parse(JSON.stringify(await askToConfirm(context, bulk))) as ConfirmQuestion;
    await confirmClaim(context, question);
    expect((await shown()).status).toBe('confirmed');
  });
});

describe('a yes', () => {
  it('leaves the claim confirmed by who answered, with the date and its tests accepted, and one record that says it', async () => {
    const before = await claimNow();
    const { changeFile, claim } = await confirm();
    const acceptedTests = before.tests?.map((test) => ({ ...test, acceptedIn: answer }));
    const pedro = { type: 'human', name: 'Pedro Example' };
    const confirmed = {
      ...before,
      status: 'confirmed',
      answeredIn: answer,
      tests: acceptedTests,
      provenance: { ...before.provenance, confirmedBy: pedro, confirmedAt: now },
    };
    expect(await claimNow()).toEqual(confirmed);
    expect(claim).toEqual(confirmed);
    expect(changeFile).toBe(answerFile);
    expect(parseDocument('changeRecord', await read('change', answered))).toEqual({
      ok: true,
      value: {
        ...{ contextdoc: 1, id: answer, origin: 'manual', actor: pedro, intent: `Confirm ${bulk} of ${pricing}.` },
        ...{ decisions: [], rules: [], refs: { commits: [] }, files: [], status: 'applied' },
        delta: [{ op: 'confirm', claim: bulk, recordedAt: now, status: 'confirmed', text: before.text, anchors: before.anchors, tests: acceptedTests }],
      },
    });
    expect(await lintStore(store)).toEqual([]);
    expect(await shown()).toEqual(confirmed);
    expect(await checkClaims({ store, anchoring })).toMatchObject({ problems: [], toReview: [] });
  });

  it('writes the new lines where two branches collide in them: the last answer after the status, and the acceptance at the end of its test', async () => {
    await confirm();
    const text = await read('capability', pricing);
    expect(text).toContain(`    status: confirmed\n    answeredIn: ${answer}\n    anchors:\n`);
    expect(text).toContain(`        strength: asserts-real\n        acceptedIn: ${answer}\n`);
  });

  // Before ADR-0025, link wrote it in every test.
  it('is good for a claim whose tests were stored with strengthSource, which stays', async () => {
    for (const [kind, id] of [['capability', pricing], ['change', linked]] as const) {
      const before = await read(kind, id);
      expect(before).not.toContain('strengthSource');
      await store.write(kind, id, before.replace(/^( +)strength: .*$/gm, '$&\n$1strengthSource: person'));
    }
    const clean = async (): Promise<void> => {
      expect((await claimNow()).tests).toMatchObject([{ strengthSource: 'person' }, { strengthSource: 'person' }]);
      expect(await lintStore(store)).toEqual([]);
      expect(await checkClaims({ store, anchoring })).toMatchObject({ problems: [], toReview: [] });
    };
    await clean();
    expect((await shown()).status).toBe('inferred');
    await confirm();
    await clean();
    expect((await shown()).status).toBe('confirmed');
  });

  it('is good for a claim with no code', async () => {
    await confirm(choice);
    expect(await shown(choice)).toMatchObject({ status: 'confirmed', anchors: [] });
    expect((await shown()).status).toBe('inferred');
    expect(await lintStore(store)).toEqual([]);
  });

  it('is said in what every command shows, with who and when', async () => {
    await confirm();
    const capability = await showCapability({ store, anchoring }, pricing);
    for (const { text } of renderCapabilityViews(capability)) {
      const [, its = ''] = text.split('- Five or more copies get 10% off. ');
      expect(its).toMatch(new RegExp(`^_\\(confirmed, ${bulk}\\)_\\n(  - Source: .*\\n)?  - Confirmed by Pedro Example on 2026-12-26\\n`));
    }
  });

  it('copies a text of several lines that was already stored, and it is the same', async () => {
    const several = 'Five or more\ncopies\tget 10% off.\n';
    for (const [kind, id] of [['capability', pricing], ['change', added]] as const) {
      const document = parseDocument(kind === 'change' ? 'changeRecord' : kind, await read(kind, id));
      if (!document.ok) throw new Error(document.problems.join());
      const changed = JSON.parse(JSON.stringify(document.value).replace(JSON.stringify('Five or more copies get 10% off.'), JSON.stringify(several))) as never;
      await store.write(kind, id, serializeDocument(kind === 'change' ? 'changeRecord' : kind, changed));
    }
    await confirm();
    expect((await claimNow()).text).toBe(several);
    expect(await lintStore(store)).toEqual([]);
  });

  it('leaves the claim good when it is tied to more afterwards, and in doubt when that tie has no record', async () => {
    await confirm();
    await linkClaim(context, { claim: bulk, targets: [signature], signature: true, actor: agent });
    expect((await shown()).status).toBe('confirmed');
    expect(await lintStore(store)).toEqual([]);
    instead.set('change/2026-12-26-chg-00000007.yaml', undefined);
    expect((await shown()).status).toBe('in-doubt');
  });

  // Check 10.
  it('is in doubt when the code changes after it, and it says who confirmed it, and it is good again with the code as it was', async () => {
    await confirm();
    code.set(price, { value: 'another sum' });
    const claim = await shown();
    expect(claim.status).toBe('in-doubt');
    const last = 'Last confirmed by Pedro Example on 2026-12-26, which says nothing of its code as it is now';
    expect((await checkClaims({ store, anchoring })).toReview).toMatchObject([{ claim: bulk, status: 'in-doubt', lastConfirmed: last }]);
    code.set(price, { value: 'sum' });
    expect((await shown()).status).toBe('confirmed');
  });
});

describe('a confirmed claim whose code cannot be read', () => {
  it('is not checked, also without the repository, and says who confirmed it last, and is good again with the code as it was', async () => {
    await confirm();
    const last = 'Last confirmed by Pedro Example on 2026-12-26, which says nothing of its code as it is now';
    code.set(price, new CommandError('EACCES: permission denied'));
    expect((await shown()).status).toBe('not-checked');
    expect(linesOfWhy(await shown())).toEqual([`Not checked: ${price}: EACCES: permission denied`, last]);
    expect((await checkClaims({ store, anchoring })).toReview).toMatchObject([{ claim: bulk, status: 'not-checked', lastConfirmed: last }]);
    const [alone] = (await showCapability({ store }, pricing)).claims;
    expect(alone?.status).toBe('not-checked');
    expect(alone && linesOfWhy(alone)).toEqual([last]);
    code.set(price, { value: 'sum' });
    expect(linesOfWhy(await shown())).toEqual(['Confirmed by Pedro Example on 2026-12-26']);
  });

  it('does not say who confirmed it when nobody has', async () => {
    code.set(price, new CommandError('EACCES: permission denied'));
    expect(linesOfWhy(await shown())).toEqual([`Not checked: ${price}: EACCES: permission denied`]);
    expect((await checkClaims({ store, anchoring })).toReview[0]).not.toHaveProperty('lastConfirmed');
  });
});

// Check 2b.
describe('a test that proves nothing now', () => {
  it.each<[string, Unresolved | Error | { value: string; stoppedBy: { word: string; line: number } }, string, number]>([
    ['is not there', notThere, 'the test is no longer there', 0],
    ['cannot be read', { ok: false, reason: 'cannot-be-read', problem: 'line 2' }, 'line 2', 0],
    ['is in a file that the system does not let read', new CommandError('EACCES: permission denied'), 'EACCES: permission denied', 0],
    ['was tied by a newer version', { ok: false, reason: 'cannot-be-compared', problem: 'Update ContextDoc' }, 'Update ContextDoc', 0],
    ['is written not to run', { value: '9000', stoppedBy: { word: 'skip', line: 7 } }, 'does not run, because of the "skip" in line 7', 1],
  ])('is not accepted when it %s: the question says so, its tie stays as it was, and the others are accepted', async (_, there, why, passages) => {
    code.set(bulkTest, there);
    const question = await askToConfirm(context, bulk);
    expect(question.tests).toMatchObject([{ target: bulkTest, fingerprint: 'v1:9000', whyNotAccepted: why }, { target: taxTest }]);
    expect(question.tests[0]?.passages).toHaveLength(passages);
    expect(question.tests[1]).not.toHaveProperty('whyNotAccepted');
    const before = await claimNow();
    await confirmClaim(context, question);
    expect((await claimNow()).tests).toEqual([before.tests?.[0], { ...before.tests?.[1], acceptedIn: answer }]);
    expect((await shown()).status).toBe('confirmed');
    expect(await lintStore(store)).toEqual([]);
  });

  it('is accepted as it is now when it changed since it was tied, and what is shown is its code of now', async () => {
    code.set(bulkTest, { value: '8000' });
    const question = await askToConfirm(context, bulk);
    expect(question.tests[0]).toEqual({ target: bulkTest, strength: 'asserts-real', fingerprint: 'v1:8000', changed: true, passages: [{ line: 3, text: '8000\n// ' }] });
    await confirmClaim(context, question);
    expect((await claimNow()).tests?.[0]).toMatchObject({ fingerprint: 'v1:8000', acceptedIn: answer });
    expect(await lintStore(store)).toEqual([]);
    expect(await shown()).not.toHaveProperty('why');
  });

  it('does not take a bug for a test that cannot be read', async () => {
    code.set(bulkTest, new TypeError('a bug'));
    await expect(askToConfirm(context, bulk)).rejects.toThrow(TypeError);
  });
});

// Check 6.
describe('something that changes while the question is open', () => {
  const startAgain = 'Nothing was saved, because something is not as it was shown: start again';

  it.each<[string, () => unknown]>([
    ['the text of the claim', () => edit('capability', pricing, 'Five or more', 'Six or more')],
    ['the text of the claim, and its record', async () => {
      await edit('capability', pricing, 'Five or more', 'Six or more');
      await edit('change', added, 'Five or more', 'Six or more');
    }],
    ['its source, and its record', async () => {
      await edit('capability', pricing, 'SHOP-12', 'SHOP-13');
      await edit('change', added, 'SHOP-12', 'SHOP-13');
    }],
    ['its source', () => edit('capability', pricing, 'SHOP-12', 'SHOP-13')],
    ['the code', () => code.set(price, { value: 'another sum' })],
    ['a comment in the code', () => code.set(price, { value: 'sum', comment: 'by hand' })],
    ['a test', () => code.set(bulkTest, { value: '8000' })],
    ['a comment in a test', () => code.set(bulkTest, { value: '9000', comment: 'by hand' })],
    ['a test that is not to run now', () => code.set(bulkTest, { value: '9000', stoppedBy: { word: 'skip', line: 1 } })],
    ['a test that is gone', () => code.delete(bulkTest)],
    ['the name in git', () => { name = 'Marta Example'; }],
    ['the name in git, which is not set any more', () => { name = undefined; }],
    ['the record that brought it, deleted', () => instead.set(`change/${added}.yaml`, undefined)],
    ['the record of its ties, deleted', () => instead.set(`change/${linked}.yaml`, undefined)],
    ['a record that cannot be read', () => instead.set('change/2026-12-18-chg-0000000z.yaml', { name: '2026-12-18-chg-0000000z.yaml', ok: true, text: '' })],
    ['somebody else who confirms it', () => confirm()],
    // Check 9.
    ['a tie made with link', () => linkClaim(context, { claim: bulk, targets: [signature], actor: agent })],
  ])('stops the answer, and it says to start again: %s', async (_, change) => {
    const question = await askToConfirm(context, bulk);
    await change();
    expect(await refused(() => confirmClaim(context, question))).toMatch(startAgain);
  });

  it('stops it when what changed is inside a tie by signature', async () => {
    await linkClaim(context, { claim: choice, targets: [signature], signature: true, actor: agent });
    const question = await askToConfirm(context, choice);
    expect(question.code).toEqual([{ target: signature, mode: 'signature', passages: [{ line: 3, text: 'twice\n// ' }] }]);
    code.set(signature, { value: 'twice', comment: 'what is inside is another' });
    expect(await refused(() => confirmClaim(context, question))).toBe(startAgain);
  });

  it('stops it when what is sent back is not what was asked, whatever it is', async () => {
    const question = await askToConfirm(context, bulk);
    for (const sent of [
      { ...question, name: 'Marta Example' },
      { ...question, claim: { ...question.claim, text: 'Another.' } },
      { ...question, tests: question.tests.slice(1) },
      { ...question, code: [] },
    ]) {
      expect(await refused(() => confirmClaim(context, sent))).toBe(startAgain);
    }
  });

  // Check 6b.
  it('does not stop it when it is another claim, which stays', async () => {
    const question = await askToConfirm(context, bulk);
    const other = await add('rule', 'The tax goes after the discount.');
    await edit('capability', pricing, 'summary: The price.', 'summary: What an order costs.');
    await confirmClaim(context, question);
    expect((await readCapability(store, pricing)).claims.map(({ id, status }) => [id, status])).toEqual([[bulk, 'confirmed'], [choice, 'inferred'], [other, 'inferred']]);
    expect((await readCapability(store, pricing)).summary).toBe('What an order costs.');
    expect(await lintStore(store)).toEqual([]);
  });

  it('is read and compared with the store taken, which is free while the question is open', async () => {
    const took: string[] = [];
    let inside = false;
    const watched: Store = {
      ...store,
      exclusively: (change) => store.exclusively(async () => {
        took.push('taken');
        inside = true;
        try {
          return await change();
        } finally {
          inside = false;
        }
      }),
      write: async (...given) => {
        expect(inside).toBe(true);
        took.push(given[0]);
        await store.write(...given);
      },
    };
    const reading = { ...context, store: watched };
    const question = await askToConfirm(reading, bulk);
    expect(took).toEqual([]);
    const namedInside: boolean[] = [];
    await confirmClaim({ ...reading, nameInGit: () => { namedInside.push(inside); return Promise.resolve(name); } }, question);
    // The record goes first: if the second write fails, it is there to say it.
    expect(took).toEqual(['taken', 'change', 'capability']);
    expect(namedInside).toEqual([true]);
  });
});

// Check 7.
describe('a claim that is not shown as inferred', () => {
  it('is refused in doubt, with why and the command that ends it, and names none that is not there', async () => {
    code.set(price, { value: 'another sum' });
    const why = await refused(() => askToConfirm(context, bulk));
    expect(why).toContain(`${bulk} is in doubt, so it cannot be confirmed. Nothing was saved`);
    expect(why).toContain(`In doubt: ${price}: has changed since it was linked`);
    expect(why).toContain(`What to do: if it is still true, a person on the list of who can answer can say so: ctxdoc reaffirm ${bulk} --reason '<why>'`);
    expect(why).toContain(`If the text needs to change: ctxdoc correct ${bulk} --text '<new text>' --reason '<why>'`);
    expect(why).toContain(`ctxdoc retire ${bulk} --reason '<why>'`);
    expect(why).not.toContain('stays in doubt');
  });

  it('is refused not checked, with the code and why', async () => {
    code.set(price, { ok: false, reason: 'cannot-be-read', problem: 'line 2: something is missing' });
    const why = await refused(() => askToConfirm(context, bulk));
    expect(why).toContain(`${bulk} cannot be confirmed, because some of its code cannot be read or compared`);
    expect(why).toContain(`Not checked: ${price}: line 2: something is missing`);
  });

  it('is refused confirmed, with who did it, and retired or proposed', async () => {
    await confirm();
    expect(await refused(() => askToConfirm(context, bulk))).toBe(`${bulk} is already confirmed. Nothing was saved\nConfirmed by Pedro Example on 2026-12-26`);
    for (const status of ['retired', 'proposed']) {
      await edit('capability', pricing, 'status: inferred', `status: ${status}`);
      await edit('change', '2026-12-17-chg-00000003', 'status: inferred', `status: ${status}`);
      expect(await refused(() => askToConfirm(context, choice))).toContain(status === 'retired'
        ? `${choice} says retired, but no record that counts says who retired it`
        : `${choice} is proposed, and only a claim that is inferred can be confirmed`);
      await edit('capability', pricing, `status: ${status}`, 'status: inferred');
      await edit('change', '2026-12-17-chg-00000003', `status: ${status}`, 'status: inferred');
    }
  });

  it.each([['of link', linked], ['of claim add', added]])('is refused when its record %s is deleted, with the file and how to get it back', async (_, record) => {
    instead.set(`change/${record}.yaml`, undefined);
    const why = await refused(() => askToConfirm(context, bulk));
    expect(why).toContain('is in doubt');
    expect(why).toMatch(record === added ? `put back changes/${added}.yaml, for example from git` : /no change record that can be read says so: put back the one that is missing, for example from git/);
  });

  it.each<[string, StoreFile, string]>([
    ['is empty', { name: 'x.yaml', ok: true, text: ' \n' }, 'is empty: put it back from git'],
    ['cannot be opened', { name: 'x.yaml', ok: false, problem: 'cannot be opened' }, 'cannot be opened'],
    ['is not valid', { name: 'x.yaml', ok: true, text: 'contextdoc: 1\nid: chg-1\n' }, 'cannot be read as a change record'],
    ['is of a newer version', { name: 'x.yaml', ok: true, text: 'contextdoc: 2\n' }, 'contextdoc: written by a newer ContextDoc'],
  ])('and any claim is refused while a change record %s, with the file', async (_, file, words) => {
    instead.set('change/x.yaml', file);
    const why = await refused(() => askToConfirm(context, bulk));
    expect(why).toMatch(/^no name, owner or answer can be stored until this is mended\. Nothing was saved\n/);
    expect(why).toContain(`changes/x.yaml: ${words}`);
  });

  it('is not refused because a record has another name, which counts', async () => {
    instead.set(`change/${linked}.yaml`, undefined);
    instead.set('change/other.yaml', { name: 'other.yaml', ok: true, text: await read('change', linked) });
    expect((await askToConfirm(context, bulk)).name).toBe('Pedro Example');
  });

  it('is refused when it is in no capability, or its id is not one', async () => {
    expect(await refused(() => askToConfirm(context, 'clm-0000000z'))).toBe('claim clm-0000000z does not exist in any capability');
    expect(await refused(() => askToConfirm(context, 'R1'))).toContain('R1 is not a claim id');
  });
});

// Check 13.
describe('the name of who answers', () => {
  it.each([
    [undefined, 'git has no name for you'],
    ['  ', 'git has no name for you'],
    ['Pedro pedro@example.com', 'holds an e-mail'],
    ['Pedro\nMarta', 'has a line break (U+000A)'],
    ['Pedro\u001b[2K', 'has a control character (U+001B)'],
  ])('is refused when it is %j, and is not repeated', async (given, words) => {
    name = given;
    const why = await refused(() => askToConfirm(context, bulk));
    expect(why).toContain(words);
    expect(why).toContain('git config user.name');
    expect(why).toContain('Nothing was saved');
    expect(why).not.toMatch(/pedro/i);
  });

  it('is taken without the spaces around it, and with an invisible character', async () => {
    name = ' Pedro\u200b Example ';
    const people = peopleRecord({ id: 'a1', list: ['Pedro\u200b Example'] });
    await store.write('change', people.name, people.text);
    expect((await askToConfirm(context, bulk)).name).toBe('Pedro\u200b Example');
  });
});

// Checks 8 and 8b.
describe('what somebody writes by hand', () => {
  /** The claim is an error in lint and in check, with those words, and nobody shows it as confirmed. */
  async function isWrong(...words: (string | RegExp)[]): Promise<void> {
    const problems = await lintStore(store);
    expect(asLintNames((await checkClaims({ store, anchoring })).problems)).toEqual(asCheckNames(problems));
    const text = problems.map(({ file, problem }) => `${file}: ${unmarked(problem)}`).join('\n');
    for (const word of words) expect(text).toMatch(word);
    const claim = await shown();
    expect(claim.status).toBe('in-doubt');
    // Nor does it say who confirmed it: that may be what was written by hand.
    expect(linesOfWhy(claim).join('\n')).not.toMatch(/confirmed by/i);
    expect((claim.tests ?? []).filter((test) => isAccepted(test))).toEqual([]);
    expect((await showCapability({ store }, pricing)).claims[0]?.status).toBe('in-doubt');
  }
  const start = `${capabilityFile}: claim ${bulk} `;

  it('is an error when nobody has answered: the status', async () => {
    await edit('capability', pricing, 'status: inferred', 'status: confirmed');
    await isWrong(`${start}has another status than changes/${added}.yaml, which brought it: put back "inferred"`);
  });

  it('is an error when nobody has answered: the status, also when the record that brought it says so or cannot be read', async () => {
    await edit('capability', pricing, 'status: inferred', 'status: confirmed');
    const before = await read('change', added);
    const nobody = `${start}is confirmed, and names no answer: put back "inferred" as its status`;
    await edit('change', added, 'status: inferred', 'status: confirmed');
    await isWrong(nobody);
    await store.write('change', added, '');
    await isWrong(nobody);
    await store.write('change', added, before);
  });

  it('is an error when nobody has answered: who confirmed it', async () => {
    const line = '      changeId: chg-00000001\n';
    await edit('capability', pricing, line, `${line}      confirmedBy:\n        type: human\n        name: Marta Example\n      confirmedAt: 2026-12-20T09:00:00Z\n`);
    await isWrong(`${start}says who confirmed it or when, and names no answer: take confirmedBy and confirmedAt out`);
  });

  it('is an error when nobody has answered: an answer that is not there', async () => {
    await edit('capability', pricing, 'status: inferred', 'status: confirmed\n    answeredIn: chg-0000000z');
    await isWrong(`${start}has its last answer in chg-0000000z, which has no change record: put it back`);
  });

  it('is an error when nobody has answered: an answer that is another record, or one that was discarded', async () => {
    await edit('capability', pricing, 'status: inferred', `status: confirmed\n    answeredIn: chg-00000005`);
    await isWrong(`${start}has its last answer in chg-00000005, and changes/${linked}.yaml is not an answer about it: put the claim back from git as it was`);
    await edit('capability', pricing, '    answeredIn: chg-00000005\n', '');
    await edit('capability', pricing, 'status: confirmed', 'status: inferred');
    await confirm();
    await edit('change', answered, 'status: applied', 'status: discarded');
    await isWrong(`${start}has its last answer in ${answer}, and ${answerFile} is not an answer about it`);
  });

  it('is an error: an answer about another claim', async () => {
    await confirm(choice);
    await edit('capability', pricing, 'status: inferred', `status: confirmed\n    answeredIn: ${answer}`);
    await isWrong(`${start}has its last answer in ${answer}, and ${answerFile} is not an answer about it`);
  });

  it('is an error: an agent as who answered', async () => {
    await confirm();
    await edit('change', answered, 'type: human', 'type: agent');
    await isWrong(`${answerFile}: actor.type: only a person answers for a claim`, `${start}has its last answer in ${answerFile}, which cannot be read: mend that file first`);
  });

  it('is an error: the record of the answer, deleted, and it says its name', async () => {
    await confirm();
    instead.set(`change/${answered}.yaml`, undefined);
    await isWrong(`${start}has its last answer in ${answer}, which has no change record: put back ${answerFile}, for example from git. Without it the claim stays in doubt until a person on the list of who can answer says that it is still true`);
  });

  const than = `than ${answerFile}, its last answer`;
  it.each<[string, string, string, string]>([
    ['its text', 'text: Five or more', 'text: Six or more', `has another text ${than}: put back "Five or more copies get 10% off."`],
    ['its status', 'status: confirmed', 'status: inferred', `has another status ${than}: put back "confirmed"`],
    ['its kind', 'kind: rule', 'kind: edge-case', `has another kind than changes/${added}.yaml, which brought it: put back "rule"`],
    ['its audience', 'audience: both', 'audience: product', `has another audience than changes/${added}.yaml, which brought it: put back "both"`],
    ['a source', 'SHOP-12', 'SHOP-13', `has other sources than changes/${added}.yaml, which brought it`],
    ['who confirmed it', 'name: Pedro Example', 'name: Marta Example', `has another confirmedBy ${than}: put back "Pedro Example"`],
    ['the date', 'confirmedAt: 2026-12-26', 'confirmedAt: 2026-12-25', `has another confirmedAt ${than}: put back "2026-12-26T09:30:00Z"`],
    ['how much a test proves', 'strength: runs-only', 'strength: asserts-real', `is tied to ${taxTest} with another strength than ${answerFile}: put back "runs-only"`],
    ['that a test was accepted', `        acceptedIn: ${answer}\n`, '', `is tied to ${bulkTest} with another acceptedIn than ${answerFile}: put back "${answer}"`],
  ])('is an error on a confirmed claim: %s', async (_, from, to, words) => {
    await confirm();
    await edit('capability', pricing, from, to);
    await isWrong(`${start}${words}`);
  });

  // Who wrote a claim and when, which no answer changes. Its first lines in the capability are those of this claim.
  describe.each([['that nobody confirmed', false], ['that is confirmed', true]])('in a claim %s', (_, isConfirmed) => {
    const [who, when] = ['        name: Claude Code\n        model: a-model\n', 'recordedAt: 2026-12-17T10:00:00Z'];
    const its = `than changes/${added}.yaml, which brought it`;
    const another = `${start}has another recordedBy ${its}: put back the type, the name and the model of that record`;
    /** The same change in the claim that the record brought, which is written further in. */
    const editRecord = (from: string, to: string): Promise<void> => edit('change', added, from.replace(/^(?=.)/gm, '  '), to.replace(/^(?=.)/gm, '  '));
    beforeEach(async () => {
      if (isConfirmed) await confirm();
    });
    async function isRefused(): Promise<void> {
      expect(await refused(() => askToConfirm(context, bulk))).toContain(`${bulk} is in doubt, so it cannot be confirmed`);
    }

    it.each([
      ['another name', who, who.replace('Claude Code', 'Marta Example')],
      ['another model', who, who.replace('a-model', 'other-model')],
      ['no model', who, who.replace(/ +model.*\n/, '')],
    ])('is an error: %s in who wrote it, and neither name is repeated', async (_what, from, to) => {
      await edit('capability', pricing, from, to);
      await isWrong(another);
      expect(JSON.stringify(await lintStore(store))).not.toMatch(/Marta|Claude|-model/);
      await isRefused();
    });

    it('is an error: another type in who wrote it', async () => {
      const [an, a] = ['        type: agent\n        name: Claude Code\n', '        type: human\n        name: Claude Code\n'];
      await edit('capability', pricing, `${an}        model: a-model\n`, an);
      await editRecord(`${an}        model: a-model\n`, an);
      expect(await lintStore(store)).toEqual([]);
      await edit('capability', pricing, an, a);
      await isWrong(another);
      await isRefused();
    });

    it('is an error: another date in when it was written', async () => {
      await edit('capability', pricing, when, 'recordedAt: 2026-12-16T10:00:00Z');
      await isWrong(`${start}has another recordedAt ${its}: put back "2026-12-17T10:00:00Z"`);
      await isRefused();
    });

    it('is no error: the e-mail of an older version in who wrote it, only in the claim, only in the record, or another in each', async () => {
      const withEmail = (email: string): string => who.replace(/(?= +model)/, `        email: ${email}\n`);
      const status = isConfirmed ? 'confirmed' : 'inferred';
      const isGood = async (): Promise<void> => {
        expect(await lintStore(store)).toEqual([]);
        expect((await checkClaims({ store, anchoring })).problems).toEqual([]);
        expect((await shown()).status).toBe(status);
      };
      await edit('capability', pricing, who, withEmail('old@example.com'));
      await isGood();
      await editRecord(who, withEmail('other@example.com'));
      await isGood();
      await edit('capability', pricing, withEmail('old@example.com'), who);
      await isGood();

      // Nor is it said when something else of who wrote it is wrong.
      await edit('capability', pricing, who, who.replace('Claude Code', 'Marta Example'));
      await isWrong(another);
      expect(JSON.stringify(await lintStore(store))).not.toContain('@');
    });
  });

  it('is an error on a confirmed claim: an e-mail of who confirmed it, which is not repeated, and what it says to do ends well', async () => {
    await confirm();
    const [before, email] = [await read('capability', pricing), 'email: pedro@example.com\n'];
    await edit('capability', pricing, '        name: Pedro Example\n', `        name: Pedro Example\n        ${email}`);
    await isWrong(`${start}has an email in its confirmedBy, and only names are stored: take that email out`);
    expect(JSON.stringify(await lintStore(store))).not.toContain('@');
    await store.write('capability', pricing, before);
    expect(await lintStore(store)).toEqual([]);

    // In the record too, or only there.
    await edit('change', answered, '  name: Pedro Example\n', `  name: Pedro Example\n  ${email}`);
    await isWrong(`${start}has its last answer in ${answerFile}, whose actor has an email, and only names are stored: take that email out of that file`);
    expect(JSON.stringify(await lintStore(store))).not.toContain('@');
  });

  it('is an error on a confirmed claim: the value of a tie, put to the one of the new code', async () => {
    await confirm();
    code.set(price, { value: 'another sum' });
    await edit('capability', pricing, 'fingerprint: v1:sum', 'fingerprint: v1:another sum');
    await isWrong(`${start}is tied to ${price} with another fingerprint than ${answerFile}: put back "v1:sum"`);
  });

  it('is an error on a confirmed claim: a value that an older record has, and the last answer has not', async () => {
    code.set(bulkTest, { value: '8000' });
    await confirm();
    await edit('capability', pricing, 'fingerprint: v1:8000', 'fingerprint: v1:9000');
    await isWrong(`${start}is tied to ${bulkTest} with another fingerprint than ${answerFile}: put back "v1:8000"`);
  });

  it('is an error on a confirmed claim: the tie to the code that changed, taken out', async () => {
    await confirm();
    code.set(price, { value: 'another sum' });
    await edit('capability', pricing, `      - target: ${price}\n        mode: body\n        fingerprint: v1:sum\n`, '');
    await isWrong(`${start}is not tied to ${price}, and ${answerFile}, its last answer, has that tie: ctxdoc check says what to do`);
  });

  it('is an error on a confirmed claim: the tie to a test, taken out', async () => {
    await confirm();
    await edit('capability', pricing, `      - target: ${taxTest}\n        fingerprint: v1:9360\n        strength: runs-only\n        acceptedIn: ${answer}\n`, '');
    await isWrong(`${start}is not tied to ${taxTest}, and ${answerFile}, its last answer, has that tie: ctxdoc check says what to do`);
  });

  it('is an error on a confirmed claim: the acceptance of a test that was not accepted, and of one tied later', async () => {
    code.set(taxTest, notThere);
    await confirm();
    await edit('capability', pricing, 'strength: runs-only\n', `strength: runs-only\n        acceptedIn: ${answer}\n`);
    await isWrong(`${start}is tied to ${taxTest} with another acceptedIn than ${answerFile}: take its acceptedIn out`);
    await edit('capability', pricing, `strength: runs-only\n        acceptedIn: ${answer}\n`, 'strength: runs-only\n');
    code.set('test/new.test.ts#is new', { value: '1' });
    await linkClaim(context, { claim: bulk, targets: [], tests: [{ target: 'test/new.test.ts#is new', strength: 'none' }], actor: agent });
    expect((await shown()).status).toBe('confirmed');
    await edit('capability', pricing, 'strength: none\n', `strength: none\n        acceptedIn: ${answer}\n`);
    await isWrong(/is tied to test\/new\.test\.ts#is new with another acceptedIn than changes\/\S+: take its acceptedIn out/);
  });
});

describe('a record that is not there', () => {
  it('leaves a confirmed claim as it is when it is an older one that brought it, and check and lint name it', async () => {
    await confirm();
    instead.set(`change/${added}.yaml`, undefined);
    expect((await shown()).status).toBe('confirmed');
    const problem = `claim ${bulk} refers to change chg-00000001, which has no change record: put back changes/${added}.yaml, for example from git. If nobody has that record, ctxdoc check says what to do`;
    expect(asShown(await lintStore(store))).toEqual([{ file: capabilityFile, problem }]);
    const byItsCheck = problem.replace('ctxdoc check says what to do', `a yes stores that it is lost: ctxdoc reaffirm ${bulk} --reason '<why>'`);
    expect(asShown(await checkClaims({ store, anchoring })).problems).toEqual([{ file: capabilityFile, problem: byItsCheck }]);
  });

  it('counts as one that is there and cannot be read: the claim is good without the one that brought it, and not without the one of its answer', async () => {
    await confirm();
    const unreadable = (id: string): StoreFile => ({ name: `${id}.yaml`, ok: false, problem: 'cannot be opened' });
    instead.set(`change/${added}.yaml`, unreadable(added));
    expect((await shown()).status).toBe('confirmed');
    expect(await lintStore(store)).toEqual([{ file: `changes/${added}.yaml`, problem: 'cannot be opened' }]);
    instead.set(`change/${answered}.yaml`, unreadable(answered));
    await edit('capability', pricing, 'Five or more', 'Six or more');
    expect((await shown()).status).toBe('in-doubt');
    expect(linesOfWhy(await shown())).toEqual([
      `In doubt: it refers to change chg-00000001, and changes/${added}.yaml cannot be read: mend that file first`,
      `In doubt: it has its last answer in ${answerFile}, which cannot be read: mend that file first`,
      `What to do: mend first changes/${added}.yaml and ${answerFile}: until then nobody can answer`,
    ]);
  });

  it('is not needed when it is the one of a tie that the last answer has', async () => {
    await confirm();
    instead.set(`change/${linked}.yaml`, undefined);
    expect((await shown()).status).toBe('confirmed');
    expect(await lintStore(store)).toEqual([]);
  });
});

describe('the record of an answer that is in two files', () => {
  it('counts the one with the right name, and when none has it, the one that says what the claim is', async () => {
    await confirm();
    const other = (await read('change', answered)).replace('v1:sum', 'v1:another sum');
    instead.set('change/a.yaml', { name: 'a.yaml', ok: true, text: other });
    expect((await shown()).status).toBe('confirmed');
    code.set(price, { value: 'another sum' });
    await edit('capability', pricing, 'v1:sum', 'v1:another sum');
    expect((await shown()).status).toBe('in-doubt');
    instead.set(`change/${answered}.yaml`, undefined);
    instead.set('change/b.yaml', { name: 'b.yaml', ok: true, text: await read('change', answered) });
    expect((await shown()).status).toBe('confirmed');
    expect((await lintStore(store)).map(({ file }) => file)).toEqual(['changes/a.yaml', 'changes/b.yaml']);
  });

  it('takes no tie of a copy that has more than the good one', async () => {
    await confirm();
    const tie = `      - target: ${signature}\n        mode: body\n        fingerprint: v1:twice\n`;
    const more = (all: string): string => all.replace('    anchors:\n', `    anchors:\n${tie}`);
    instead.set('change/a.yaml', { name: 'a.yaml', ok: true, text: more(await read('change', answered)) });
    await store.write('capability', pricing, more(await read('capability', pricing)));
    expect((await shown()).why?.records).toEqual([expect.stringContaining(`is tied to ${signature}, and no change record that can be read says so`)]);
  });
});

describe('a claim that was answered and is in no capability', () => {
  it('is to be put back as its last answer left it, and not as it was brought', async () => {
    await confirm();
    const all = await read('capability', pricing);
    const from = all.indexOf(`  - id: ${bulk}`);
    await store.write('capability', pricing, all.slice(0, from) + all.slice(all.indexOf(`  - id: ${choice}`)));
    expect(await lintStore(store)).toEqual([
      {
        file: `changes/${added}.yaml`,
        problem: `brought claim ${bulk}, "Five or more copies get 10% off.", which is in no capability: put it back there from git, as ${answerFile} left it, or delete these records if the claim never was there`,
      },
    ]);
    instead.set(`change/${added}.yaml`, undefined);
    instead.set(`change/${linked}.yaml`, undefined);
    expect(await lintStore(store)).toEqual([
      {
        file: answerFile,
        problem: `answers for claim ${bulk}, which is in no capability and which no change record brings: put both back from git, but not over another file, or delete this record if the claim never was there`,
      },
    ]);
  });
});
