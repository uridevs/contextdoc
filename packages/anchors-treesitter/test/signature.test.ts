import type { SignatureResolution } from '@contextdoc/core';
import { describe, expect, it } from 'vitest';
import { fingerprintOf as wholeOf, resolveSignatureIn } from './repository.js';

// ADR-0022: a signature is the whole piece without a closed list of what is inside.
type Found = Extract<SignatureResolution, { ok: true }>;

async function found(path: string, code: string, symbol = 'f'): Promise<Found> {
  const resolved = await resolveSignatureIn(path, code, symbol);
  if (!resolved.ok) throw new Error(resolved.problem);
  return resolved;
}

const signatureOf = async (path: string, code: string, symbol?: string): Promise<string> =>
  (await found(path, code, symbol)).fingerprint;

type Edit = [what: string, before: string, after: string, symbol?: string];

const everywhere = ['code.ts', 'code.tsx', 'code.js', 'code.jsx'];
const typed = ['code.ts', 'code.tsx'];
const casesOf = (paths: readonly string[], edits: readonly Edit[]): [path: string, ...Edit][] =>
  edits.flatMap((edit) => paths.map((path): [string, ...Edit] => [path, ...edit]));

const f = 'function f(a, b = 1) { return a + b; }';
const members = (...lines: string[]): string => `class f {\n${lines.join('\n')}\n}`;

const inside: Edit[] = [
  ['the body of a function', f, 'function f(a, b = 1) { const c = a; return c * b; }'],
  ['its layout and comments', f, '// Adds.\nfunction f( a,\n  b = 1, /* one */\n)\n{ return a + b }'],
  ['the body of a generator', 'function* f() { yield 1; }', 'function* f() { yield 2; }'],
  ['the body of an async function', 'async function f() { await a; }', 'async function f() {}'],
  ['the body of a default function', 'export default function f() { a(); }', 'export default function f() { b(); }'],
  ['the body of an arrow function', 'const f = (a) => { a(); };', 'const f = a => { b(a); };'],
  ['the value that an arrow function gives', 'const f = (a) => a + 1;', 'const f = (a) => a + 2;'],
  ['a value for a block in an arrow function', 'const f = (a) => a;', 'const f = (a) => { return { a }; };'],
  ['the function that an arrow function gives', 'const f = (a) => (b) => a;', 'const f = (a) => (b, c) => c;'],
  ['the body of a function expression', 'const f = function g(a) { a(); };', 'const f = function g(a) { b(); };'],
  ['the body of a function in a variable that can change', 'let f = () => 1;', 'let f = () => 2;'],
  ['the parentheses around a function, and its body', 'export const f = () => 1;', 'export const f = ((() => 2));'],
  ['the body of a method of a class', members('m(a) { a(); }'), members('m(a) { b(); }')],
  ['the body of its constructor', members('constructor(a) { this.a = a; }'), members('constructor(a) { this.b = a; }')],
  ['the body of a getter and a setter', members('get a() { return 1; }', 'set a(b) { c(b); }'), members('get a() { return 2; }', 'set a(b) { d(b); }')],
  ['the body of a static method', members('static m() { a(); }'), members('static m() { b(); }')],
  ['the body of a field that holds a function', members('a = () => 1;', 'b = function () { c(); };'), members('a = () => 2;', 'b = function () { d(); };')],
  ['the parentheses around the function of a field', members('a = () => 1;'), members('a = (() => 2);')],
  ['a method with # added', members('m() {}'), members('#a(b) { return b; }', 'm() {}')],
  ['a method with # changed', members('m() {}', '#a(b) { return b; }'), members('m() {}', '#a(c, d) {}')],
  ['a field with # added between two others', members('a = 1;', 'b = 2;'), members('a = 1;', 'static #c = 3;', 'b = 2;')],
  ['a getter with # added', members('m() {}'), members('m() {}', 'get #a() { return 1; }')],
  ['the decorator of a method with #', members('@A #a() {}'), members('@B(1) #a() {}')],
  ['a static block added', members('m() {}'), members('static { a(); }', 'm() {}')],
  ['a static block changed', members('static { a(); }'), members('static { b(); }')],
  ['a method of a class in a variable', 'const f = class { m() { a(); } #b = 1; };', 'const f = class { m() { b(); } };'],
  ['the parentheses around a class', 'export const f = class { m() { a(); } };', 'export const f = (class { m() { b(); } });'],
  ['the body of a method that is the target', members('m(a) { a(); }', 'n() {}'), members('m(a) { b(); }', 'n(b) {}'), 'f.m'],
  ['the body of a method with # that is the target', members('#m(a) { a(); }'), members('#m(a) { b(); }'), 'f.#m'],
  ['the bodies of a static and an instance method', members('static m() { a(); }', 'm() { a(); }'), members('m() { b(); }', 'static m() { b(); }'), 'f.m'],
];

const insideTyped: Edit[] = [
  ['the body of a function', 'function f(a: 1): 2 { a(); }', 'function f(a: 1): 2 { b(); }'],
  ['the body of the implementation of overloads', 'function f(a: 1): 1;\nfunction f(a: any) { b(); }', 'function f(a: 1): 1;\nfunction f(a: any) { c(); }'],
  ['a private method added, with its decorators', members('m() {}'), members('@A @B(1) private a(b: 1): 1 { return b; }', 'm() {}')],
  ['the decorators of a private method', members('m() {}', '@A private a() {}', '@C n() {}'), members('m() {}', '@B private a() {}', '@C n() {}')],
  ['a private field changed', members('private a = 1;', 'b = 2;'), members('private static readonly a: 1 = c;', 'b = 2;')],
  ['the overloads of a private method', members('private a(b: 1): 1;', 'private a(b: any) {}'), members('private a(b: any) {}')],
  ['a private field of a declared class', `declare ${members('private a;', 'm(): 1;')}`, `declare ${members('private b;', 'm(): 1;')}`],
  ['the body of a private constructor', members('private constructor(a: 1) { b(); }'), members('private constructor(a: 1) { c(); }')],
  ['the body of a method of an abstract class', `abstract ${members('abstract a(): 1;', 'm() { b(); }')}`, `abstract ${members('abstract a(): 1;', 'm() { c(); }')}`],
  ['the body of a private method that is the target', members('private m(a: 1): 1 { a(); }'), members('private m(a: 1): 1 { b(); }'), 'f.m'],
  ['the body of the function that shares its name with a type', 'type f = 1;\nfunction f() { a(); }', 'function f() { b(); }\ntype f = 1;'],
];

const outside: Edit[] = [
  ['one more parameter', f, 'function f(a, b = 1, c) { return a + b; }'],
  ['the name of a parameter', f, 'function f(c, b = 1) { return a + b; }'],
  ['a default value', f, 'function f(a, b = 2) { return a + b; }'],
  ['a default value that is a function', 'function f(a = () => 1) {}', 'function f(a = () => 2) {}'],
  ['async', f, `async ${f}`],
  ['a generator', 'function f() {}', 'function* f() {}'],
  ['one more parameter of an arrow function', 'const f = (a) => a;', 'const f = (a, b) => a;'],
  ['a function for an arrow function', 'const f = () => {};', 'const f = function () {};'],
  ['a method added', members('m() {}'), members('m() {}', 'n() {}')],
  ['a parameter of a method', members('m() {}'), members('m(a) {}')],
  ['a parameter of the constructor', members('constructor() {}'), members('constructor(a) {}')],
  ['the value of a field', members('a = 1;'), members('a = 2;')],
  ['a function inside the value of a field', members('a = b(() => 1);'), members('a = b(() => 2);')],
  ['a class in a field', members('static a = class { m() { b(); } };'), members('static a = class { m() { c(); } };')],
  ['the parameter of a field that holds a function', members('a = () => 1;'), members('a = (b) => 1;')],
  ['a public method for one with #', members('a() {}'), members('#a() {}')],
  ['a static method for one of the instance', members('static a() {}'), members('a() {}')],
  ['the order of two methods', members('a() {}', 'b() {}'), members('b() {}', 'a() {}')],
  ['the decorator of a method', members('@A a() {}'), members('@B a() {}')],
  ['the decorator of a class', '@A class f {}', '@B class f {}'],
  ['what a class extends', 'class f extends A {}', 'class f extends B {}'],
  ['the value of a constant', 'export const f = 1;', 'export const f = 2;'],
  ['a function inside the value of a constant', 'export const f = memo(() => 1);', 'export const f = memo(() => 2);'],
  ['a function in the object of a constant', 'export const f = { a() { b(); } };', 'export const f = { a() { c(); } };'],
  ['a parameter of a method that is the target', members('m(a) {}'), members('m(a, b) {}'), 'f.m'],
  ['a parameter of a method with # that is the target', members('#m(a) {}'), members('#m(a, b) {}'), 'f.#m'],
  ['the field that shares its name with a static method', members('static m() {}', 'm = 1;'), members('static m() {}', 'm = 2;'), 'f.m'],
];

const outsideTyped: Edit[] = [
  ['the return type', 'function f(): 1 { return a; }', 'function f(): 2 { return a; }'],
  ['a return type that is written now', 'function f() { return a; }', 'function f(): 1 { return a; }'],
  ['the type of a parameter', 'function f(a: 1) {}', 'function f(a: 2) {}'],
  ['an optional parameter', 'function f(a: 1) {}', 'function f(a?: 1) {}'],
  ['a type parameter', 'function f<A>() {}', 'function f<A extends B>() {}'],
  ['the type of the variable', 'const f: A = () => 1;', 'const f: B = () => 1;'],
  ['an overload added', 'function f(a: any) {}', 'function f(a: 1): 1;\nfunction f(a: any) {}'],
  ['an overload changed', 'function f(a: 1): 1;\nfunction f(a: any) {}', 'function f(a: 2): 1;\nfunction f(a: any) {}'],
  ['the header of the implementation of overloads', 'function f(a: 1): 1;\nfunction f(a: any) {}', 'function f(a: 1): 1;\nfunction f(a: any, b: any) {}'],
  ['a protected method', members('protected m() {}'), members('protected m(a: 1) {}')],
  ['a public field', members('public a: 1;'), members('public a: 2;')],
  ['a public method for a private one', members('m() {}'), members('private m() {}')],
  ['a private method for a protected one', members('private m() {}'), members('protected m() {}')],
  ['a private constructor added', members('m() {}'), members('private constructor() {}', 'm() {}')],
  ['a parameter of a private constructor', members('private constructor() {}'), members('private constructor(a: 1) {}')],
  ['a private constructor with no body', `declare ${members('m(): 1;')}`, `declare ${members('private constructor();', 'm(): 1;')}`],
  ['a parameter that is a private field', members('constructor(a: 1) {}'), members('constructor(private a: 1) {}')],
  ['what a class implements', 'class f implements A {}', 'class f implements B {}'],
  ['the type parameters of a class', 'class f<A> {}', 'class f<B> {}'],
  ['an abstract method', `abstract ${members('abstract a(): 1;')}`, `abstract ${members('abstract a(): 2;')}`],
  ['the field of an interface', 'interface f { a: 1 }', 'interface f { a: 2 }'],
  ['a type', 'type f = 1;', 'type f = 2;'],
  ['the value of an enum', 'enum f { A = 1 }', 'enum f { A = 2 }'],
  ['the type that shares its name with a function', 'type f = 1;\nfunction f() {}', 'type f = 2;\nfunction f() {}'],
  ['the namespace that comes with a function', 'function f() {}\nnamespace f { export function a() { b(); } }', 'function f() {}\nnamespace f { export function a() { c(); } }'],
  // At a line break the language ends the member before, and the grammar goes on with it.
  ['private, that a line break ends', members('private a() {}'), members('private /*\n*/ a() {}')],
  ['a public field called declare', members('declare private a: 1;'), members('declare /*\n*/ private a: 1;')],
  ['a private getter that takes the method after it', members('private get;', 'm() {}'), members('private get', 'm() {}')],
];

describe('the signature stays the same with a change in', () => {
  it.each([...casesOf(everywhere, inside), ...casesOf(typed, insideTyped)])('%s: %s', async (path, _, before, after, symbol) => {
    expect(await signatureOf(path, after, symbol)).toBe(await signatureOf(path, before, symbol));
  });
});

describe('the signature changes with', () => {
  it.each([...casesOf(everywhere, outside), ...casesOf(typed, outsideTyped)])('%s: %s', async (path, _, before, after, symbol) => {
    expect(await signatureOf(path, after, symbol)).not.toBe(await signatureOf(path, before, symbol));
    // The wider mode warns of everything that the narrow one does.
    expect(await wholeOf(path, after, symbol ?? 'f')).not.toBe(await wholeOf(path, before, symbol ?? 'f'));
  });

  it('a member with # that a line break makes a getter, or that ends the member before', async () => {
    const values = new Set<string>();
    for (const code of ['get\nm() {}', 'get\n#a() {}\nm() {}', 'get;\n#a() {}\nm() {}']) {
      values.add(await signatureOf('code.ts', members(code)));
    }
    expect(values.size).toBe(3);
  });
});

describe('a signature says', () => {
  it.each<[string, string, string, number[], string?]>([
    ['a function', 'code.ts', '\nfunction f() {}', [2]],
    ['a function in JavaScript', 'code.js', 'function f() {}', [1]],
    ['an arrow function', 'code.ts', 'const f = (a: 1) => a;', [1]],
    ['an arrow function between parentheses', 'code.ts', 'export const f = ((a: 1) => a);', [1]],
    ['a method', 'code.ts', members('m() {}'), [2], 'f.m'],
    ['a getter', 'code.ts', members('get m() { return 1; }', 'set m(a) {}'), [2], 'f.m'],
    ['the methods of a class that are not private', 'code.ts',
      members('a() {}', 'b(): 1 { return 1; }', 'private c() {}', '#d() {}', 'e = () => 1;', 'static g() {}', 'get h() { return 1; }', 'i = 1;'), [2, 6, 7, 8]],
    ['the method of a class beside the overloads of a static one', 'code.ts', members('static a(): 1;', 'static a() {}', 'a() {}'), [4]],
    ['a private method that is the target', 'code.ts', members('private m() {}'), [2], 'f.m'],
  ])('which functions do not write what they return: %s', async (_, path, code, lines, symbol) => {
    expect((await found(path, code, symbol)).returnsNotWritten).toEqual(lines);
  });

  it.each<[string, string, string?]>([
    ['a return type', 'function f(): 1 { return 1; }'],
    ['a return type that is a condition', 'function f(a: any): asserts a is 1 {}'],
    ['a type in its variable', 'const f: Handler = () => 1;'],
    ['a type in its field', members('a: Handler = () => 1;')],
    ['overloads', 'function f(a: 1): 1;\nfunction f(a: any) {}'],
    ['overloads, in a class', members('m(a: 1): 1;', 'm(a: any) {}')],
    ['overloads, in a method that is the target', members('m(a: 1): 1;', 'm(a: any) {}'), 'f.m'],
    ['nothing to return, in a constructor', members('constructor() {}')],
    ['nothing to return, in a constructor that is the target', members('constructor() {}'), 'f.constructor'],
    ['nothing to return, in a setter', members('set m(a) {}')],
    ['no body to work it out from', 'declare function f(a: 1);'],
  ])('nothing of what is returned when there is %s', async (_, code, symbol) => {
    expect((await found('code.ts', code, symbol)).returnsNotWritten).toEqual([]);
  });

  it.each<[string, boolean, string, string?]>([
    ['a function', true, 'function f() {}'],
    ['a method', true, members('m() {}'), 'f.m'],
    ['a class with a method', true, members('m() {}')],
    ['a class with only a private field', true, members('private a = 1;')],
    ['a function and a type', true, 'type f = 1;\nfunction f() {}'],
    ['a type', false, 'type f = 1;'],
    ['an interface', false, 'interface f { a(): 1 }'],
    ['an enum', false, 'enum f { A }'],
    ['a constant', false, 'export const f = 1;'],
    ['a constant with a function inside', false, 'export const f = memo(() => 1);'],
    ['a class with only public fields', false, members('a = 1;')],
    ['a declared function', false, 'declare function f(): 1;'],
  ])('whether something is left out: %s, %s', async (_, leavesOut, code, symbol) => {
    const signature = await found('code.ts', code, symbol);
    expect(signature.leavesOut).toBe(leavesOut);
    expect(signature.fingerprint === (await wholeOf('code.ts', code, symbol ?? 'f'))).toBe(!leavesOut);
  });

  it('what the name stands for and its language, as for the whole piece', async () => {
    expect(await found('code.tsx', 'type f = 1;\nfunction f(): 1 { return 1; }')).toEqual({
      ok: true,
      fingerprint: expect.stringMatching(/^v1:[0-9a-f]{64}$/) as string,
      lang: 'tsx',
      pieces: [{ kind: 'type', line: 1 }, { kind: 'function', line: 2 }],
      leavesOut: true,
      returnsNotWritten: [],
    });
  });
});

describe('a signature is refused', () => {
  const unreadable = (symbol: string, line: number): string =>
    `${symbol} in code.tsx cannot be read: line ${String(line)} has a syntax error, or valid code that this version does not know; between tags and in attributes, write & as &amp;`;

  it.each([
    ['an error in the body, which is left out', 'function f() {\n  return <p>R&D</p>; }', 'f', unreadable('f', 2)],
    ['an error in a member that is left out', members('#a() { return <p>R&D</p>; }', 'm() {}'), 'f', unreadable('f', 2)],
    ['a name that is not there', 'function g() {}', 'f', 'code.tsx has no function, class, method, type or exported constant named f'],
    ['a constant that is not exported', 'const f = 1;', 'f', 'f in code.tsx is a constant that is not exported: only an exported one can be named'],
  ])('for %s', async (_, code, symbol, problem) => {
    expect(await resolveSignatureIn('code.tsx', code, symbol)).toEqual({ ok: false, problem });
  });

  it('for a language it does not read', async () => {
    expect(await resolveSignatureIn('code.vue', 'function f() {}', 'f')).toEqual({ ok: false, problem: 'code.vue is not TypeScript, TSX or JavaScript' });
  });
});

// Stored fingerprints must not change: a difference here is never fixed by writing the new value (ADR-0019).
describe('the written-down signature', () => {
  it.each<[string, string, string, string]>([
    ['a function with overloads', 'code.ts', 'function f(a: 1): 1;\nasync function f(a: any = () => 1) { b(); }', 'v1:c80f45fbff9699108a7f6c38d7ad592bfd2248ea76da54e7c083e8380fe3481e'],
    ['an arrow function in a variable', 'code.js', 'export const f = ((a) => a + 1);', 'v1:b7eeb0398e2e32123da1f57bc2dc7b1897bf52d261c1eef31bf2b35c18e1aa8e'],
    ['a class', 'code.ts', `@A abstract ${members('static { a(); }', 'private constructor(private a: 1) { b(); }', '@B private c() {}', '@C() d(): 1 { return 1; }', '#e = 1;', 'g = () => 1;', 'h = 1;', 'protected abstract i(): 1;')}`, 'v1:3bf5134d99792e318ab2ffcfe8f32f31bfc350d18c3df2f34ef7dc61fa7f58d7'],
    ['a class in JavaScript', 'code.js', members('@A #a() {}', '@B b() { c(); }', 'static #d = 1;', 'get e() { return 1; }', 'g = function () {};'), 'v1:fdab616b6cd715218bcddcfafff20c60c6323e5fe4b8c67d8f107a422eadeb39'],
    ['a line break that counts beside a private member', 'code.ts', members('private get', 'm() {}'), 'v1:c101173b6cb90e2b0698219e8621c286b73247ef0a84f38292ff36b12b2f54ae'],
    ['a function and a type', 'code.ts', 'type f = 1;\nfunction f() { a(); }', 'v1:494661c09747a7e73eace6de744ca1db16692400b72b0b4afef3d5427f9865d3'],
  ])('of %s', async (_, path, code, fingerprint) => {
    expect(await signatureOf(path, code)).toBe(fingerprint);
  });
});
