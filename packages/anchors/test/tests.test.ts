import type { TestResolution } from '@contextdoc/core';
import { describe, expect, it } from 'vitest';
import { createAnchoring } from '../src/index.js';
import { repository, resolveTestIn } from './repository.js';

// ADR-0021: a test is its file without the other tests. The code here is never run.
const path = 'test/code.test.ts';

type Found = Extract<TestResolution, { ok: true }>;

async function found(code: string, title = 'a', file = path): Promise<Found> {
  const resolved = await resolveTestIn(file, code, title);
  if (!resolved.ok) throw new Error(resolved.problem);
  return resolved;
}

async function problem(code: string, title = 'a', file = path): Promise<string> {
  const resolved = await resolveTestIn(file, code, title);
  if (resolved.ok) throw new Error(`${file}#${title} was found`);
  return resolved.problem;
}

const fingerprint = async (code: string, title?: string, file?: string): Promise<string> =>
  (await found(code, title, file)).fingerprint;

const b = "  it('b', () => { check(2); });";
const file = [
  "import { price } from '../src/price.js';",
  'const LIMIT = 5;',
  'function check(n) { expect(price(n)).toBe(LIMIT); }',
  "describe('prices', () => {",
  '  beforeEach(() => { reset(); });',
  "  it('a', () => { check(1); });",
  b,
  '});',
  '',
].join('\n');

/** The file with one text in place of another, which has to be there. */
function edited(from: string, to: string): string {
  if (!file.includes(from)) throw new Error(`${from} is not in the file`);
  return file.replace(from, to);
}

describe('the fingerprint of a test stays the same', () => {
  it.each([
    ['another test is edited', edited('check(2)', 'expect(1).toBe(2)')],
    ['another test gets another title', edited("it('b'", "it('c'")],
    ['another test is added', edited(b, `${b}\n  it('c', () => {});`)],
    ['another test is added without a semicolon', edited(b, `  it('c', f)\n${b}`)],
    ['another test is removed', edited(`${b}\n`, '')],
    ['another test is moved in its group', edited(`  it('a', () => { check(1); });\n${b}`, `${b}\n  it('a', () => { check(1); });`)],
    ['another test is moved out of its group', edited(`${b}\n});`, `});\n${b}`)],
    ['another test gets skip', edited("it('b'", "it.skip('b'")],
    ['a group is added', `${file}describe('more', () => {\n  const x = 1;\n  it('c', () => {});\n});\n`],
    ['a group with only a function is added', `${file}describe(() => { it('c', f); });\n`],
    ['a test from a table is added', `${file}it.each([1, 2])('c %i', (n) => { check(n); });\n`],
    ['a test whose title is worked out is added', `${file}it('c' + LIMIT, () => {});\n`],
    ['a semicolon too many is left after another test', edited(b, `${b};`)],
    ['a semicolon too many is left at the top of the file', file.replace('const LIMIT', ';const LIMIT')],
    ['there are comments and another layout', `// Prices.\n${file.replaceAll("'", '"').replaceAll(';', '').replaceAll('  ', '\t')}`],
    ['the lines end as on Windows', file.replaceAll('\n', '\r\n')],
  ])('when %s', async (_, code) => {
    expect(code).not.toBe(file);
    expect(await fingerprint(code)).toBe(await fingerprint(file));
  });

  it.each([
    ['a loop', 'for (const n of [1]) {', '}'],
    ['a condition', 'if (LIMIT) {', '}'],
    ['a function', 'function more() {', '}'],
    ['a case', 'switch (LIMIT) { case 5:', '}'],
  ])('when another test is edited inside %s', async (_, before, after) => {
    const withTest = (test: string): string => `${file}${before} ${test} ${after}\n`;
    expect(await fingerprint(withTest("it('c', () => { check(3); });"))).toBe(await fingerprint(withTest("it('d', () => {});")));
  });
});

describe('the fingerprint of a test changes', () => {
  it.each([
    ['the test', edited('check(1)', 'check(3)')],
    ['a helper', edited('toBe(LIMIT)', 'toBeDefined()')],
    ['a constant', edited('LIMIT = 5', 'LIMIT = 6')],
    ['the setup of its group', edited('reset();', '')],
    ['where an import comes from', edited('../src/price.js', './fake-price.js')],
    ['the title of its group', edited("'prices'", "'other prices'")],
    ['the setup of the runner, at the top', `vi.mock('../src/price.js');\n${file}`],
    ['its group, that is skipped', edited('describe(', 'describe.skip(')],
    ['another test, that gets only', edited("it('b'", "it.only('b'")],
    ['another test, that gets only among other forms', edited("it('b'", "it.concurrent.only.each([1])('b'")],
    ['another test, that is now fit', edited("it('b'", "fit('b'")],
    ['a group that is added with only', `${file}describe.only('more', () => {});\n`],
    ['a group that is added as fdescribe', `${file}fdescribe('more', () => {});\n`],
    ['a group that is added with only inside', `${file}describe('more', () => { test.only('c', () => {}); });\n`],
    ['a second test with its title', `${file}it('a', () => {});\n`],
    ['a condition that turns off its group', edited('  beforeEach', "  test.skip(LIMIT > 4, 'too slow');\n  beforeEach")],
    ['a setup with a title', edited('  beforeEach', "  test.beforeEach('start', () => {});\n  beforeEach")],
    ['a directive', `'use strict';\n${file}`],
    ['another test that is not a statement of its own', `${file}const done = it('c', () => {});\n`],
    ['a test with a name of its own', `${file}checkThat('c', () => {});\n`],
    // Only a statement that is nothing but the call goes out: here something uses what it gives back.
    ['another test, with something after it in its statement', `${file}it('c', () => {}), reset(1);\n`],
    ['another test, with a call on what it gives back', `${file}it('c', () => {}).timeout(5);\n`],
    ['another test, that decides something', `${file}w && it('c', () => {});\n`],
    ['a test that extend gives', `${file}test.extend({})('c', () => {});\n`],
  ])('with %s', async (_, code) => {
    expect(code).not.toBe(file);
    expect(await fingerprint(code)).not.toBe(await fingerprint(file));
  });

  it('with only in another test, once, however many have it', async () => {
    const one = edited("it('b'", "it.only('b'");
    expect(await fingerprint(`${one}fit('c', f);\n`)).toBe(await fingerprint(one));
  });

  it('for each of two tests of a file, which are not the same', async () => {
    expect(await fingerprint(file, 'a')).not.toBe(await fingerprint(file, 'b'));
  });

  it.each(["test.skip(LIMIT > 4, 'why');", "test.beforeEach('start', () => { reset(1); });", "test.step('start', () => { reset(1); });"])(
    'with what is around and only looks like a test: %s',
    async (around) => {
      const changed = around.replace('4', '6').replace('reset(1)', 'reset(2)');
      expect(changed).not.toBe(around);
      expect(await fingerprint(file + changed)).not.toBe(await fingerprint(file + around));
    },
  );
});

describe('a test is found', () => {
  const forms = [
    'only', 'skip', 'todo', 'fixme', 'concurrent', 'sequential', 'serial', 'parallel', 'shuffle', 'fail', 'fails', 'failing',
  ];
  it.each([
    ...['it', 'test', 'specify', 'fit', 'xit', 'xtest', 'xspecify'].map((name) => `${name}('a', () => {});`),
    ...forms.map((form) => `it.${form}('a', () => {});`),
    "it('a');",
    "it('a', f);",
    "it('a', { timeout: 5 }, f);",
    "it.each([1])('a', f);",
    "it.each<number>([1])('a', f);",
    "it.each`n\n${1}`('a', f);",
    "it.for([1])('a', f);",
    "it.each<Row>`n\n${1}`('a', f);",
    "it.if(w)('a', f);",
    "it.skipIf(w)('a', f);",
    "it.runIf(w)('a', f);",
    "it.todoIf(w)('a', f);",
    "it.skipIf(w).concurrent.each([1])('a', f);",
    "it.only.each([1])('a', f);",
    "it(/* the first */ 'a', f);",
    "for (const n of [1]) { it('a', f); }",
    "for (const n of [1]) it('a', f);",
    "[1].forEach((n) => it('a', f));",
    "if (w) { it('a', f); }",
    "test.describe('g', () => { test('a', f); });",
    "test.describe.serial('g', () => { test('a', f); });",
    "test.suite('g', () => { test('a', f); });",
    "suite('g', () => { it('a', f); });",
    "context('g', () => { it('a', f); });",
    "describe.each([1])('g', () => { it('a', f); });",
    "await it('a', f);",
  ])('in %s', async (code) => {
    expect((await found(code)).pieces).toEqual([{ kind: 'test', line: code.includes('\n') ? 2 : 1 }]);
  });

  it.each(['code.test.ts', 'code.test.tsx', 'code.test.js', 'code.spec.jsx', 'code.test.mts'])('in %s', async (name) => {
    expect((await found("it('a', f);", 'a', name)).ok).toBe(true);
  });

  it.each([
    [String.raw`it('it\'s', f);`, "it's"],
    ['it("it\'s", f);', "it's"],
    ['it(`it\'s`, f);', "it's"],
    [String.raw`it('\x41 \u0042 \u{43}\t\\d', f);`, 'A B C\t\\d'],
    ['it(\'one \\\nline\', f);', 'one line'],
    ["it('takes #1, 10 % off: src/a.ts', f);", 'takes #1, 10 % off: src/a.ts'],
    ["it.each([1])('adds %i and %i', f);", 'adds %i and %i'],
    ['it(`adds ${n} and\\t${m}`, f);', 'adds ${n} and\\t${m}'],
  ])('by its title as it is written: %s', async (code, title) => {
    expect((await found(code, title)).ok).toBe(true);
  });

  it('and so are all the ones with that title, with the line of each', async () => {
    const code = "describe('g', () => {\n  it('a', f);\n});\nit('b', f);\ntest('a', g);\n";
    const both = await found(code);
    expect(both.pieces).toEqual([{ kind: 'test', line: 2 }, { kind: 'test', line: 5 }]);
    expect(await fingerprint(code.replace("'a', g", "'a', h"))).not.toBe(both.fingerprint);
    expect(await fingerprint(code.replace("'a', f", "'a', h"))).not.toBe(both.fingerprint);
  });
});

describe('a test is not found', () => {
  const absent = (title: string): string =>
    `${path} has no test titled "${title}" (write the title as it is in the file, with the same capital letters and spaces)`;

  it.each([
    ["it('b', f);", 'a'],
    ["describe('a', () => { it('b', f); });", 'a'],
    ["test.describe('a', () => { it('b', f); });", 'a'],
    ["test // the shop\n  .describe('a', () => { it('b', f); });", 'a'],
    ["it.describe('a', f);", 'a'],
    ["it.suite('a', f);", 'a'],
    ["context('a', () => { it('b', f); });", 'a'],
    ["test.suite('a', () => { test('b', f); });", 'a'],
    ["test.describe('g', f)('a', f);", 'a'],
    ["it('a' + b, f);", 'a'],
    ['it(a, f);', 'a'],
    ["it('A', f);", 'a'],
    ["it('a ', f);", 'a'],
    ["describe('g', () => { it('a', f); });", 'g a'],
    ["it.each([1])('adds %i', f);", 'adds 1'],
    ["x.it('a', f);", 'a'],
    ["it.each('a');", 'a'],
    ["it.extend('a', f);", 'a'],
    ["it.skip(a, 'a');", 'a'],
    ["test.step('a', f);", 'a'],
    ["check('a', f);", 'a'],
    ["it.concurrent()('a', f);", 'a'],
  ])('in %s, and the title is named: %s', async (code, title) => {
    expect(await problem(code, title)).toBe(absent(title));
    expect(await resolveTestIn(path, code, title)).toMatchObject({ ok: false, reason: 'not-there' });
  });

  it('in a file that is not there, or that is not code', async () => {
    expect(await problem("it('a', f);", 'a', 'test/notes.md')).toBe('test/notes.md is not TypeScript, TSX or JavaScript');
  });

  it.each([
    ['in the test', "it('a', () => {\n  const x = ;\n});", 2, 'Expression expected.'],
    ['in another test', "it('a', f);\nit('b', () => {\n  const x = ;\n});", 3, 'Expression expected.'],
    ['around', "it('a', f);\nimport { g from 'g';", 2, "',' expected."],
  ])('when there is a syntax error %s, found or not', async (_, code, line, words) => {
    for (const title of ['a', 'gone']) {
      expect(await problem(code, title)).toBe(`"${title}" in ${path} cannot be read: line ${String(line)}: ${words}`);
    }
  });

  it('when its value was made with other rules', async () => {
    await resolveTestIn(path, "it('a', f);", 'a');
    expect(await createAnchoring(repository).resolveTest({ path, title: 'a' }, 'ts9')).toEqual({
      ok: false,
      reason: 'cannot-be-compared',
      problem: expect.stringMatching(/^cannot be compared with how it was linked: it was made with rules \(ts9\)/) as string,
    });
  });
});

describe('a test that is written not to run', () => {
  it.each<[string, string | undefined, number]>([
    ["it.skip('a', f);", 'skip', 1],
    ["it.todo('a');", 'todo', 1],
    ["test.fixme('a', f);", 'fixme', 1],
    ["it.skip.each([1])('a', f);", 'skip', 1],
    ["xit('a', f);", 'xit', 1],
    ["xtest('a', f);", 'xtest', 1],
    ["describe.skip('g', () => {\n  it('a', f);\n});", 'skip', 1],
    ["\nxdescribe('g', () => {\n  describe('h', () => {\n    it('a', f);\n  });\n});", 'xdescribe', 2],
    ["test.describe.fixme('g', () => {\n  test('a', f);\n});", 'fixme', 1],
    ["it('a', f);\nit.only('b', f);", 'only', 2],
    ["it('a', f);\nfit('b', f);", 'fit', 2],
    ["it('a', f);\ndescribe('g', () => {\n  it.only('b', f);\n});", 'only', 3],
    ["it('a', f);\nfdescribe('g', () => {});", 'fdescribe', 2],
    ["describe.only('g', () => {\n  it('a', f);\n  it.only('b', f);\n});", 'only', 3],
    ["it.only('a', f);\nit('a', f);", 'only', 1],
    ["it.skip('a', f);\nit('a', f);", 'skip', 1],
    ["it.only('b', f);\nit.only('a', f);\nit.skip('a', f);", 'skip', 3],
    ["xspecify('a', f);", 'xspecify', 1],
    ["xcontext('g', () => {\n  it('a', f);\n});", 'xcontext', 1],
    ["describe('g', () => {\n  it('a', {\n    skip: 'why',\n  }, f);\n});", 'skip', 3],
    ["it('a', f);\nit('b', { only }, f);", 'only', 2],
    ["it('a', { 'skip': true }, f);", 'skip', 1],
    ["it('a', {\n  \"todo\": 'why',\n} as const, f);", 'todo', 2],
    ["it('a', f);\nit('b', { 'only': true }, f);", 'only', 2],
    ["it\n  .skipIf(true)('a', f);", 'skipIf', 2],
    ["it('a', (t) => {\n  x();\n  return t.skip();\n});", 'skip', 3],
    // The title is there, and nothing to run: no word says it.
    ["\nit('a');", undefined, 2],
    ["it(\n  'a', { timeout: 5 });", undefined, 2],
  ])('says so, with the word and its line: %s', async (code, word, line) => {
    expect((await found(code)).stoppedBy).toEqual({ line, ...(word === undefined ? {} : { word }) });
  });

  it.each([
    "it('a', f);\nit.skip('b', f);",
    "it.only('a', f);\nit.only('b', f);",
    "fit('a', f);\nfdescribe('g', () => {});",
    "describe.only('g', () => {\n  it('a', f);\n});",
    "it.skipIf(w)('a', f);",
    "it.runIf(w)('a', f);",
    "it.fails('a', f);",
    "it('a', f);\ntest.skip(w, 'why');",
    "it('skip', f);\nit('a', f);",
  ])('is not one of these: %s', async (code) => {
    expect((await found(code)).stoppedBy).toBeUndefined();
  });
});

// Stored fingerprints must not change, so a difference here is never fixed by writing the new value (ADR-0023).
describe('the written-down fingerprints of tests stay the same', () => {
  it.each([
    ['a file with a group, a helper and another test', path, file, 'ts1:9f14835cebff11e51d3ee32ad0a290718f63f674ca0900aa16a3f71ae7f56519'],
    ['only in another test', path, edited("it('b'", "it.only('b'"), 'ts1:15e7d5edf728d97413bc1f26154b1540ec3b02dfa909fa561477cb9cfb203a92'],
    ['two tests with the title', path, `${file}test('a', f);\n`, 'ts1:57e45c20afa438ae758d33f6544957fe98ad0c330887d7478498dbe41506f725'],
    ['a table, a condition and what only looks like a test', path,
      ";describe.each([1])('g', () => { test.skip(w, 'why'); if (w) it('b', f); it.each`n\n${1}`('a', f); });", 'ts1:83aaafa5b50c6e784d02273fe418e26c7af89e2c9c819d5003fe1accf2ddbfb1'],
    ['another test whose table is made by a call, and a group that runs something', path,
      "it('a', f);\nit.each(load())('b', () => { x(1); });\ndescribe('g', () => { const z = add(1); it('c', f); });", 'ts1:d300bd061a687b3d4cba9591e74a661b67b41aa644986750351982a87012d9d1'],
    ['a file in JavaScript with markup', 'code.test.jsx', "it('a', () => { render(<p>\n  b\n</p>); });\nit('b', f);", 'ts1:c01d0f9033597e729ec6dc655e3bafbfcbf142378a474842d5eb9e250c4f6f77'],
  ])('of %s', async (_, name, code, value) => {
    expect(await fingerprint(code, 'a', name)).toBe(value);
  });
});
