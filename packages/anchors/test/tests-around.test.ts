import { describe, expect, it } from 'vitest';
import { resolveTestIn } from './repository.js';

// ADR-0021, "What runs while the file loads" and "A test that does not run". In every case the tied
// test is the one titled "a". The code here is only read, never run.

const base = [
  "import { price } from '../src/p.js';",
  'const L = 5;',
  'function check(n) { expect(price(n)).toBe(L); }',
  "describe('prices', () => { beforeEach(() => { reset(); }); it('a', () => { check(1); }); it('b', () => { check(2); }); });",
  '',
].join('\n');
/** The tests of a helper, which two groups could call. */
const helper = [
  "function behaves(make) { it('a', () => { check(make()); }); it('b', () => { g(make()); }); }",
  "describe('real', () => { behaves(createReal); });",
  "describe('other', () => { it('c', () => { x(1); }); });",
  '',
].join('\n');

/** The code with one text in place of another, which has to be there. */
function edited(code: string, from: string, to: string): string {
  if (!code.includes(from)) throw new Error(`${from} is not in the code`);
  return code.replace(from, () => to);
}

const found = async (code: string): Promise<{ fingerprint: string; stoppedBy?: { word?: string; line: number } }> => {
  const resolved = await resolveTestIn('test/code.test.ts', code, 'a');
  if (!resolved.ok) throw new Error(resolved.problem);
  return resolved;
};
const isSame = async (before: string, after: string): Promise<boolean> => {
  expect(after).not.toBe(before);
  return (await found(before)).fingerprint === (await found(after)).fingerprint;
};

/** Another group, with something beside its test. */
const group = (inside: string): string => `describe('g', () => { ${inside} it('c', f); });`;

const runsSomething = [
  "class Z { static { process.env.TZ = 'x'; } }",
  'class Z { static x = (globalThis.X = 1); }',
  'class Z extends ((globalThis.X = 1), Object) {}',
  'class Z { [(globalThis.X = 1)]() {} }',
  '@dec class Z {}',
  'class Z { @dec m() {} }',
  'class Z extends mixin(B) {}',
  'beforeEach(((globalThis.X = 1), () => {}));',
  'const n = add(1);',
  'let n = add(1);',
  'var n = add(1);',
  'enum E { A = add(1) }',
  'const { n = add(1) } = o;',
  'const { [add(1)]: n } = o;',
  'const z = (X = 1);',
  'const z = X++;',
  'const z = delete o.x;',
  'const z = new Zone(1);',
  'const z = zone`x`;',
  'const t = vi.useFakeTimers();',
  "const s = vi.spyOn(console, 'log');",
  'const z = [f].map(run);',
  'const z = [real].at(0).start();',
  'const z = [f][0]();',
  'const z = import("./x");',
  'using z = open();',
  'const z = (() => { X = 1; })();',
  'const z = { a: add(1) };',
  'const z = `${add(1)}`;',
  'const z = o?.f();',
  "const z = t.replace('a', 'b');",
  'const t = [o].at(0); const z = t.start();',
  "const t = 'a'; const z = t.replace('a', f);",
  "let t = 'a'; const z = t.trim();",
  'const t = o.text; const z = t.trim();',
  "const z = [add(1)].join('');",
  "const r = test('x', 1);",
  'if (w) { it("d", f); }',
  '{ it("d", f); }',
  'export_(1);',
  "const P = 'a b'.split(' '); it.each([P.pop()])('d', f);",
  "const n = 'a'.split('');",
  "const n = 'a'.at(0);",
  "const n = 'a'.length.toFixed();",
  "const t = 'a'; o.forEach((t) => it.each([t.trim()])('d', f));",
  "const t = 'a'; const z = class t { static x = t.trim(); };",
  "const t = 'a' as const; const u = t.trim();",
  'const z = +add(1);',
  'namespace N { const z = 1; }',
];

const runsNothing = [
  'class Z { x = add(1); m() { X = 1; } static y = 2; }',
  "const z = ['a', 'b'].join('\\n');",
  "const z = 'x'.repeat(3);",
  'const z = (a) => add(a);',
  'const z = { a: [1, ...b], c: d.e[0], f() { X = 1; } };',
  'const { n = 1, ...m } = o;',
  'enum E { A = 1 }',
  'beforeAll(reset); afterEach(async () => { add(1); });',
  'let z;',
  'const z = w ? 1 : -n;',
  'interface I { a: 1 }',
  "const t = ['a', n].join('-'); const u = t.replace('a', 'b').trim(); it.each([t.slice(1)])('d', f);",
  'type T = 1;',
  'function* h() { yield add(1); }',
  'const z = class { static a = 1; };',
  "describe.each([1, 2])('i', () => { it('d', f); });",
  'const z = o as unknown as T;',
  ';',
  "const t = 'abc'; const u = t.slice(0, -1).padEnd(5, '.').toUpperCase();",
  'const h = make<string>;',
  'const z = import.meta.url;',
  "const t = 'a'; const u = (t).trim();",
];

describe('another group', () => {
  it.each(runsSomething)('is told when something of it runs while the file loads: %s', async (inside) => {
    expect(await isSame(base + group(''), base + group(inside))).toBe(false);
  });

  it.each(runsNothing)('is not told when nothing of it runs while the file loads: %s', async (inside) => {
    expect(await isSame(base + group(''), base + group(inside))).toBe(true);
    // Not only its edits: also when it is added.
    expect(await isSame(base, base + group(inside))).toBe(true);
  });
});

const told: [what: string, before: string, after: string][] = [
  ['beforeAll(mk(1)) to mk(2)', base + "describe('g', () => { beforeAll(mk(1)); it('c', f); });", base + "describe('g', () => { beforeAll(mk(2)); it('c', f); });"],
  ['the table of a group', base + "describe.each([1])('g', () => {  it('c', f); });", base + "describe.each([(globalThis.X = 1)])('g', () => {  it('c', f); });"],
  ['a table in a template', base + "describe.each`a\n${1}`('g', () => {  it('c', f); });", base + "describe.each`a\n${add(1)}`('g', () => {  it('c', f); });"],
  ['the title of a group', base + "describe(`g`, () => {  it('c', f); });", base + "describe(`g${add(1)}`, () => {  it('c', f); });"],
  ['the condition of a group', base + "describe.skipIf(w)('g', () => {  it('c', f); });", base + "describe.skipIf(add(1))('g', () => {  it('c', f); });"],
  ['the options of a group', base + "describe('g', { timeout: 1 }, () => {  it('c', f); });", base + "describe('g', { timeout: add(1) }, () => {  it('c', f); });"],
  ['a default value in the function of a group', base + "describe('g', (x) => { it('c', f); });", base + "describe('g', (x = add(1)) => { it('c', f); });"],
  ['the table of a test', base + "it.each([1])('c', () => { x(1); });", base + "it.each([(globalThis.X = 1)])('c', () => { x(1); });"],
  ['the table of a test, load(1) to load(2)', base + "it.each(load(1))('c', () => { x(1); });", base + "it.each(load(2))('c', () => { x(1); });"],
  ['the options of a test', base + "it('c', { timeout: 1 }, f);", base + "it('c', { timeout: add(1) }, f);"],
  ['a function made by a call', base + "it('c', withDb(1));", base + "it('c', withDb(2));"],
  [
    'a loop variable with the name of a text',
    base + `describe('g', () => { const t = "a"; for (const t of o) it.each([1])("d", f); it('c', f); });`,
    base + `describe('g', () => { const t = "a"; for (const t of o) it.each([t.go()])("d", f); it('c', f); });`,
  ],
  ['helper: its group becomes skip', helper, edited(helper, "describe('real", "describe.skip('real")],
  ['helper: called with a fake', helper, edited(helper, 'behaves(createReal', 'behaves(createFake')],
  ['helper: beforeEach added to the group', helper, edited(helper, '{ behaves', '{ beforeEach(f); behaves')],
  ['helper: describe.each', helper, edited(helper, "describe('real", "describe.each([1])('real")],
  ['helper: the group is removed', helper, edited(helper, "describe('real', () => { behaves(createReal); });\ndescribe('other", "describe('other")],
  ['helper: given by name to the group', "function b() { it('a', f); }\ndescribe('r', b);", "function b() { it('a', f); }\ndescribe.skip('r', b);"],
  [
    'helper: a method',
    "class S { run() { it('a', f); } }\ndescribe('r', () => { new S(1).run(); });",
    "class S { run() { it('a', f); } }\ndescribe('r', () => { new S(2).run(); });",
  ],
  [
    'helper: a constant that its group gives it',
    "function b(m) { it('a', () => m()); }\ndescribe('r', () => { const m = () => real(); b(m); });",
    "function b(m) { it('a', () => m()); }\ndescribe('r', () => { const m = () => fake(); b(m); });",
  ],
  [
    'a constant of another group that does something',
    base + "describe('g', () => { const z = 1; setZone(z); it('c', f); });",
    base + "describe('g', () => { const z = 2; setZone(z); it('c', f); });",
  ],
  ['a constant of the group around', base, edited(base, '> { beforeEach', '> { const z = 1; beforeEach')],
  [
    'a function given to a call',
    "const b = define((m) => { it('a', () => m()); });\ndescribe('r', () => { b(real); });",
    "const b = define((m) => { it('a', () => m()); });\ndescribe('r', () => { b(fake); });",
  ],
  [
    'the same, in a constant',
    "const b = define((m) => { it('a', () => m()); });\ndescribe('r', () => { const r = b(real); });",
    "const b = define((m) => { it('a', () => m()); });\ndescribe('r', () => { const r = b(fake); });",
  ],
  [
    'the same, a constant given',
    "const b = define((m) => { it('a', () => m()); });\ndescribe('r', () => { const m = real; b(m); });",
    "const b = define((m) => { it('a', () => m()); });\ndescribe('r', () => { const m = fake; b(m); });",
  ],
  ['a test inside a', "test('a', () => { test('d', () => { k(1); }); });", "test('a', () => { test('d', () => { k(2); }); });"],
  [
    'a group inside a',
    "test('a', () => { describe('d', () => { it('x', () => { k(1); }); }); });",
    "test('a', () => { describe('d', () => { it('x', () => { k(2); }); }); });",
  ],
  ['code added to another group', base + "describe('g', () => { it('c', f); });", base + "describe('g', () => { process.env.TZ = 'UTC'; it('c', f); });"],
  ['vi.mock added to another group', base + "describe('g', () => { it('c', f); });", base + "describe('g', () => { vi.mock('x'); it('c', f); });"],
  ['{ only: true } elsewhere', base, edited(base, "it('b', ", "it('b', { only: true }, ")],
  ['it.only elsewhere', base, edited(base, "; it('b", "; it.only('b")],
  [
    'an only in a second place stops a too',
    "describe.only('g', () => { it('a', f); it('b', f); });\ndescribe.only('h', () => { it('c', f); });",
    "describe.only('g', () => { it('a', f); it.only('b', f); });\ndescribe.only('h', () => { it('c', f); });",
  ],
  ['context.skip around', "context('g', () => { it('a', f); });", "context.skip('g', () => { it('a', f); });"],
  ['it().timeout edited: around', base + "it('c', () => { x(1); }).timeout(5);", base + "it('c', () => { x(2); }).timeout(5);"],
  ['the value of a call named test', base + "const r = test('x', 1);", base + "const r = test('x', 2);"],
  ['table with a type, its row, tied', "it.each<{ n: number }>`n\n${1}`('a', f);", "it.each<{ n: number }>`n\n${2}`('a', f);"],
  ['the shared helper edited', base, edited(base, '.toBe(L', '.toBeDefined(')],
  ['the beforeEach around edited', base, edited(base, 'reset(', 'reset(1')],
  [
    'after() of the file, in another group',
    base + "function after(n) { X = n; }\ndescribe('g', () => { after(1); it('c', f); });",
    base + "function after(n) { X = n; }\ndescribe('g', () => { after(2); it('c', f); });",
  ],
  [
    'the same, in a const',
    base + "const before = make();\ndescribe('g', () => { before(1); it('c', f); });",
    base + "const before = make();\ndescribe('g', () => { before(2); it('c', f); });",
  ],
  ['the same, a parameter', base + "describe('g', (after) => { after(1); it('c', f); });", base + "describe('g', (after) => { after(2); it('c', f); });"],
  ['a test with a call in its table added', base, base + "it.each([new Date(0)])('c', f);"],
  ['the body of a test with a wrapper', base + "it('c', fakeAsync(() => { x(1); }));", base + "it('c', fakeAsync(() => { x(2); }));"],
  ['a test with a wrapper added', base, base + "it('c', fakeAsync(() => { x(1); }));"],
  ['the table of a becomes empty', "it.each([1])('a', f);", "it.each([])('a', f);"],
];

const notTold: [what: string, before: string, after: string][] = [
  [
    'the table of a test, with a text of the file',
    base + "const t = 'a'; it.each([t.trim()])('c', () => { x(1); });",
    base + "const t = 'a'; it.each([t.trim()])('d', () => { x(2); });",
  ],
  ['the body of a test whose table runs something', base + "it.each(load(1))('c', () => { x(1); });", base + "it.each(load(1))('c', () => { x(2); });"],
  ['helper: another test of it edited', helper, edited(helper, 'g(make()', 'g(9')],
  ['helper: a test of a group edited', helper, edited(helper, ' x(1', ' x(2')],
  ['helper: a constant of any other group', helper, edited(helper, '> { it', '> { const z = 1; it')],
  [
    'another group gets a constant and a beforeEach',
    base + "describe('g', () => { it('c', f); });",
    base + "describe('g', () => { const z = 1; beforeEach(f); it('c', f); });",
  ],
  [
    'another group added, with a helper and hooks',
    base,
    base + "describe('g', () => { function h() {} beforeEach(h); test.afterEach(h); describe('i', () => { it('c', h); }); });",
  ],
  ['it.if(c) edited', base + "it.if(c)('c', () => { x(1); });", base + "it.if(c)('c', () => { x(2); });"],
  [
    'a helper called in a test (node:test)',
    "function b() { it('a', f); }\ntest('o', () => { b(1); });",
    "function b() { it('a', f); }\ntest.skip('o', () => { b(2); });",
  ],
  [
    'not told: a test in a helper that a calls (node:test)',
    "function sub() { test('d', () => { k(1); }); }\ntest('a', () => { sub(); });",
    "function sub() { test('d', () => { k(2); }); }\ntest('a', () => { sub(); });",
  ],
  ['{ only: false } elsewhere', base, edited(base, "it('b', ", "it('b', { only: false }, ")],
  [
    'a second group with only: both run',
    "describe.only('g', () => { it('a', f); });\ndescribe('h', () => { it('c', f); });",
    "describe.only('g', () => { it('a', f); });\ndescribe.only('h', () => { it('c', f); });",
  ],
  ['specify edited', base + "specify('c', () => { x(1); });", base + "specify('c', () => { x(2); });"],
  ['test.suite of tests added', base, base + "test.suite('s', () => { it('c', f); });"],
  ['await test edited', base + "await test('c', () => { x(1); });", base + "await test('c', () => { x(2); });"],
  ['void test added', base, base + "void test('c', () => { x(1); });"],
  ['arrow without braces edited', base + 'rows.forEach((r) => it(r.n, () => { x(1); }));', base + 'rows.forEach((r) => it(r.n, () => { x(2); }));'],
  ['table with a type, edited', base + "it.each<{ n: number }>`n\n${1}`('c', () => { x(1); });", base + "it.each<{ n: number }>`n\n${1}`('c', () => { x(2); });"],
  ['after f = g<string> with no ;', "const h = g<string>\nit('a', f)\nit('b', () => { x(1) })", "const h = g<string>\nit('a', f)\nit('b', () => { x(2) })"],
  ['a group of tests added', base, base + "describe('z', () => { describe('y', () => { it('c', f); }); it('d', f); });"],
  ['another test edited', base, edited(base, 'check(2', 'check(7')],
  ['another test removed', base, edited(base, "it('b', () => { check(2); }); ", '')],
  [
    'after() imported is a hook',
    base + "import { after } from 'node:test';\ndescribe('g', () => { after(() => { x(1); }); it('c', f); });",
    base + "import { after } from 'node:test';\ndescribe('g', () => { after(() => { x(2); }); it('c', f); });",
  ],
  [
    'test.after() is a hook, also with an after of the file',
    base + "function after(n) { X = n; }\ndescribe('g', () => { test.after(() => { x(1); }); it('c', f); });",
    base + "function after(n) { X = n; }\ndescribe('g', () => { test.after(() => { x(2); }); it('c', f); });",
  ],
];

describe('the value of a tied test', () => {
  it.each(told)('changes with %s', async (_, before, after) => {
    expect(await isSame(before, after)).toBe(false);
  });

  it.each(notTold)('stays the same with %s', async (_, before, after) => {
    expect(await isSame(before, after)).toBe(true);
  });
});

const doesNotRun = [
  "it('a', { skip: true }, f)",
  "it('a', { skip: 'why' }, f)",
  "it('a', { todo: true }, f)",
  "describe('g', { skip: true }, () => { it('a', f) })",
  "it('a', f); it('b', { only: true }, f)",
  "describe.only('g', () => { it('a', f); it.only('b', f) })",
  "describe.only('g', () => { it('a', f); describe.only('h', () => { it('b', f) }) })",
  "it('a', f); it.skip('a', g)",
  "test('a', () => { test.skip(); x() })",
  "test('a', (t) => { t.skip(); x() })",
  "test('a', (t) => { return t.skip('why') })",
  "it('a', function () { this.skip() })",
  "test('a', () => { test.skip(true, 'why') })",
  "describe('g', () => { test.skip(true, 'x'); test('a', f) })",
  "test('a', () => { test.fixme() })",
  "test.skip('o', () => { test('a', f) })",
  "context.skip('g', () => { it('a', f) })",
  "xcontext('g', () => { it('a', f) })",
  "specify.only('b', f); it('a', f)",
  "test.suite.skip('g', () => { it('a', f) })",
  "function b() { it('a', f) } describe.only('g', () => { b() })",
  "it('a')",
  "it('a', { timeout: 5 })",
  "it('a', undefined)",
  "it('a', 5)",
  "it.each([1])('a')",
  "it('a', (t) => t.skip())",
  "it('a', async (t) => { await t.skip(); })",
  "it('a', (t) => void t.skip('why'))",
  "it('a', (t) => { x(); t.skip(); })",
  "describe('g', () => { test.skip(); it('a', f); })",
  "await test.skip(); test('a', f)",
  "it.skipIf(true)('a', f)",
  "it.runIf(false)('a', f)",
  "it.todoIf(true)('a', f)",
  "it.if(false)('a', f)",
  "describe.skipIf(true)('g', () => { it('a', f) })",
  "function h() { it.only('b', f) } it('a', f)",
  "it('a', { skip: `x${n}` }, f)",
  "it('a', { timeout: T })",
  "it('a', [f])",
  "it('a', -1)",
  "it('a', !w)",
  "it.skipIf('')('a', f)",
  // A type changes nothing.
  "it('a', { skip: true } as const, f)",
  "it('a', { skip: true } satisfies O, f)",
  "it('a', ({ todo: 'why' } as const) satisfies O, f)",
  "it('a', { todo: true } satisfies O, f)",
  "it('a', <const>{ skip: true }, f)",
  "it('a', { skip: true }!, f)",
  "it('a', { skip: true as boolean }, f)",
  "describe('g', { skip: true } as const, () => { it('a', f) })",
  "it('a', f); it('b', { only: true } as const, f)",
  "it('a', { timeout: 5 } as const)",
  "it.skipIf(true as boolean)('a', f)",
  "test('a', (t) => { t.skip('why' as string) })",
];

const mayRun = [
  "it('a', { skip: win }, f)",
  "it('a', { skip: false }, f)",
  "it('a', { only: true }, f); it('b', { only: true }, f)",
  "describe.only('g', () => { it('a', f) }); describe.only('h', () => { it('b', f) })",
  "describe.only('g', () => { it('a', f) }); it.only('b', f)",
  "test('a', () => { test.skip(win, 'why') })",
  "test('a', (t) => { if (w) t.skip() })",
  "test('a', (r) => { s.skip(); r.x() })",
  "test('a', () => { test.only('b', f) })",
  "it.skip('b'); it('a', f)",
  "test.skip('b', f); test('a', f)",
  "it.skipIf(w)('a', f)",
  "it.todoIf(w)('a', f)",
  "it('a', f, 5)",
  "it('a', make())",
  "it('a', { timeout: 5 }, f)",
  "it('a', () => {})",
  "it('a', (t) => w && t.skip())",
  "it.runIf(true)('a', f)",
  "it.skipIf(false)('a', f)",
  "describe.runIf(w)('g', () => { it('a', f) })",
  "(w ? describe : describe.skip)('g', () => { it('a', f) })",
  "const WHY = 'x'; it('a', { skip: WHY }, f)",
  "const WHY = 'x'; it.skipIf(WHY)('a', f)",
  "const WHY = 'x'; test('a', (t) => { t.skip(WHY) })",
  "it('a', { skip: ['a'].join('') }, f)",
  "it('a', T)",
  "it('a', 10 * 1000)",
  "it.each([])('a', f)",
  "it('a', { skip: win } as const, f)",
  "it('a', { skip: false as boolean } satisfies O, f)",
  "it('a', { timeout: 5 } as const, f)",
  "it('a', f); it('b', { only: false } as const, f)",
  "it('a', f as F)",
];

// Not written in the record: what is taken here as the same program is what ADR-0019 takes as the same.
describe('parentheses that are layout', () => {
  it.each([
    ["it('c', () => { x(1); });", "(it('c', () => { x(2); }));"],
    ["rows.forEach((r) => it(r.n, () => { x(1); }));", "rows.forEach((r) => (it(r.n, () => { x(2); })));"],
    ["it.each(load(1))('c', () => { x(1); });", "it.each(load(1))('c', (() => { x(2); }));"],
  ])('change nothing: %s and %s', async (before, after) => {
    expect(await isSame(base + before, base + after)).toBe(true);
  });

  it('do not hide the title, nor the word that stops it', async () => {
    expect((await found("(it.skip)(('a'), (f));")).stoppedBy).toEqual({ word: 'skip', line: 1 });
  });
});

describe('a test that is written not to run', () => {
  it.each(doesNotRun)('is this one: %s', async (code) => {
    expect((await found(code)).stoppedBy).toBeDefined();
  });

  it.each(mayRun)('is not this one: %s', async (code) => {
    expect((await found(code)).stoppedBy).toBeUndefined();
  });
});
