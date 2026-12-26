import type { AnchorPiece } from '@contextdoc/core';
import { describe, expect, it } from 'vitest';
import { fingerprintOf, problemOf, resolveFileIn, resolveIn, resolveSignatureIn } from './repository.js';

async function piecesOf(code: string, symbol: string, path = 'code.ts'): Promise<readonly AnchorPiece[]> {
  const resolved = await resolveIn(path, code, symbol);
  if (!resolved.ok) throw new Error(resolved.problem);
  return resolved.pieces;
}

const type = 'export type P = 1;';
const constant = 'const P = 1;';
const staticAdd = 'static add() { return 1; }';
const add = 'add() { return 2; }';
const cart = (...members: string[]): string => `class Cart {\n${members.join('\n')}\n}`;

describe('a name with more than one declaration', () => {
  it.each<[string, string, string, AnchorPiece[]]>([
    ['a type and a constant that is not exported', `${type}\n${constant}`, 'P', [{ kind: 'type', line: 1 }, { kind: 'constant', line: 2 }]],
    ['a type and a variable that can change', `let P = 1;\n${type}`, 'P', [{ kind: 'variable', line: 1 }, { kind: 'type', line: 2 }]],
    ['a type and a constant taken out of an object', `${type}\nconst { a: { P }, b: [Q] } = R;`, 'P', [{ kind: 'type', line: 1 }, { kind: 'constant', line: 2 }]],
    ['a function and a type', 'function P() {}\ninterface P {}', 'P', [{ kind: 'function', line: 1 }, { kind: 'type', line: 2 }]],
    ['a class and an interface', 'class P {}\ninterface P {}', 'P', [{ kind: 'class', line: 1 }, { kind: 'type', line: 2 }]],
    ['a function and a namespace', 'function P() {}\nexport namespace P { export const a = 1; }', 'P', [{ kind: 'function', line: 1 }, { kind: 'namespace', line: 2 }]],
    ['a function and a namespace without export', 'function P() {}\nnamespace P {}', 'P', [{ kind: 'function', line: 1 }, { kind: 'namespace', line: 2 }]],
    ['a static and an instance method', cart(staticAdd, add), 'Cart.add', [{ kind: 'static method', line: 2 }, { kind: 'method', line: 3 }]],
    ['a static method and a field', cart(staticAdd, 'add = 1;'), 'Cart.add', [{ kind: 'static method', line: 2 }, { kind: 'field', line: 3 }]],
    ['a getter and its setter', cart('get add() { return 1; }', 'set add(a) {}'), 'Cart.add', [{ kind: 'getter', line: 2 }, { kind: 'setter', line: 3 }]],
    ['a static getter and a setter', cart('static get add() { return 1; }', 'set add(a) {}'), 'Cart.add', [{ kind: 'static getter', line: 2 }, { kind: 'setter', line: 3 }]],
  ])('takes %s', async (_, code, symbol, pieces) => {
    expect(await piecesOf(code, symbol)).toEqual(pieces);
  });

  it.each<[string, string, string, AnchorPiece[]]>([
    ['the overloads of a function', 'function P(a: 1): 1;\nfunction P(a: 2): 2;\nfunction P(a: any) {}', 'P', [{ kind: 'function', line: 1 }]],
    ['an interface declared twice', 'interface P { a: 1 }\ninterface P { b: 1 }', 'P', [{ kind: 'type', line: 1 }]],
    ['the overloads of a method', cart('add(a: 1): 1;', '@A()\nadd(a: any) {}'), 'Cart.add', [{ kind: 'method', line: 2 }]],
    ['one declaration, whose line is the one of its name', '\n@A\nexport class P {}', 'P', [{ kind: 'class', line: 3 }]],
  ])('takes as one piece %s', async (_, code, symbol, pieces) => {
    expect(await piecesOf(code, symbol)).toEqual(pieces);
  });

  it.each([
    ['a type and a constant', `${type}\n${constant}`, `${constant}\n${type}`, 'P'],
    ['a static and an instance method', cart(staticAdd, add), cart(add, staticAdd), 'Cart.add'],
    ['a getter and its setter', cart('get add() { return 1; }', 'set add(a) {}'), cart('set add(a) {}', 'get add() { return 1; }'), 'Cart.add'],
  ])('has the same fingerprint when %s change places', async (_, before, after, symbol) => {
    expect(await fingerprintOf('code.ts', after, symbol)).toBe(await fingerprintOf('code.ts', before, symbol));
  });

  it.each([
    ['the type', `${type}\n${constant}`, `export type P = 2;\n${constant}`, 'P'],
    ['the constant that is not exported', `${type}\n${constant}`, `${type}\nconst P = 2;`, 'P'],
    ['the static method', cart(staticAdd, add), cart('static add() { return 3; }', add), 'Cart.add'],
    ['the instance method', cart(staticAdd, add), cart(staticAdd, 'add() { return 3; }'), 'Cart.add'],
    ['the bodies of the two methods, one for the other', cart(staticAdd, add), cart('static add() { return 2; }', 'add() { return 1; }'), 'Cart.add'],
    ['the order of an interface declared twice', 'interface P { a: 1 }\ninterface P { b: 1 }', 'interface P { b: 1 }\ninterface P { a: 1 }', 'P'],
  ])('has another fingerprint when %s changes', async (_, before, after, symbol) => {
    expect(await fingerprintOf('code.ts', after, symbol)).not.toBe(await fingerprintOf('code.ts', before, symbol));
  });
});

describe('the name of a member', () => {
  it.each(['code.ts', 'code.js'])('is the one without quotes when they are layout, in %s', async (path) => {
    expect(await fingerprintOf(path, "class C { 'add'() {} }", 'C.add')).toBe(await fingerprintOf(path, 'class C { add() {} }', 'C.add'));
  });

  it.each([
    ["class C { ['add']() {} }", 'C.add'],
    ['class C { [`add`]() {} }', 'C.add'],
    [String.raw`class C { \u0061dd() {} }`, 'C.add'],
    ['class C { [Symbol.iterator]() {} }', 'C.[Symbol.iterator]'],
    ['class C { [ Symbol /* a */ .iterator ]() {} }', 'C.[Symbol.iterator]'],
    ['class C { [Symbol.iterator]() {} }', 'C.[ Symbol.iterator ]'],
    ["class C { 'a-b'() {} }", "C.'a-b'"],
    ["class C { 'a b'() {} }", "C.'a b'"],
    ['class C { 1() {} }', 'C.1'],
    ["class C { 'constructor'() {} }", 'C.constructor'],
  ])('can be written in other ways: %s is %s', async (code, symbol) => {
    expect(await piecesOf(code, symbol)).toEqual([{ kind: 'method', line: 1 }]);
  });
});

describe('the space inside a name in brackets', () => {
  const two = (spaced: string, joined: string): string => `class C {\n[${spaced}](a: 1) { return 1; }\n[${joined}](a: 2) { return 2; }\n}`;

  it.each([
    ['a string', "'a b'", "'ab'"],
    ['a string that is no name', "'a - b'", "'a-b'"],
    ['a string with an escaped quote', String.raw`'a\' b'`, String.raw`'a\'b'`],
    ['a template', '`a b`', '`ab`'],
    ['a template with a value', '`a ${b} c`', '`a${b}c`'],
    ['a regular expression', '/a b/.source', '/ab/.source'],
    ['a string that is an argument', "k('a b')", "k('ab')"],
    ['a class inside another', "class { static ['a b']() {} }.name", "class { static ['ab']() {} }.name"],
  ])('is part of it in %s', async (_, spaced, joined) => {
    const code = two(spaced, joined);
    const none = (name: string): string => `code.ts has no function, class, method, type or exported constant named C.[${name}]`;
    for (const [own, other, line, result] of [[spaced, joined, 2, 'return 1'], [joined, spaced, 3, 'return 2']] as const) {
      const symbol = `C.[${own}]`;
      expect(await piecesOf(code, symbol)).toEqual([{ kind: 'method', line }]);
      expect(await fingerprintOf('code.ts', code.replace(result, 'return 3'), symbol)).not.toBe(await fingerprintOf('code.ts', code, symbol));
      const changedOther = code.replace(result === 'return 1' ? 'return 2' : 'return 1', 'return 3');
      expect(await fingerprintOf('code.ts', changedOther, symbol)).toBe(await fingerprintOf('code.ts', code, symbol));
      expect(await resolveSignatureIn('code.ts', code, symbol)).toMatchObject({ ok: true, pieces: [{ kind: 'method', line }] });
      const onlyOther = `class C { [${other}]() {} }`;
      expect(await problemOf('code.ts', onlyOther, symbol)).toBe(none(own));
      expect(await resolveSignatureIn('code.ts', onlyOther, symbol)).toEqual({ ok: false, reason: 'not-there', problem: none(own) });
    }
  });

  it.each([
    ["class C { ['a b']() {} }", "C.[ 'a b' ]"],
    ["class C { [ 'a b' /* c */ ]() {} }", "C.['a b']"],
    ["class C { ['ab']() {} }", "C.[ 'ab' ]"],
    ['class C { [`a ${b} c`]() {} }', 'C.[`a ${ b } c`]'],
    ['class C { [Symbol.iterator]() {} }', 'C.[ Symbol . iterator ]'],
    ['class C { [ Symbol . iterator ]() {} }', 'C.[Symbol.iterator]'],
    ['class C { [a in b]() {} }', 'C.[a in b]'],
    ['class C { [a in b]() {} }', 'C.[ainb]'],
  ])('is not the one between its parts: %s is %s', async (code, symbol) => {
    expect(await piecesOf(code, symbol)).toEqual([{ kind: 'method', line: 1 }]);
  });

  it.each(["C.['a  b']", "C.[' a b']", "C.['a b'", "C.['a b']]", "C.['a b'].c", 'C.[]', 'C.['])('does not find it by %s', async (symbol) => {
    expect(await problemOf('code.ts', "class C { ['a b']() {} }", symbol)).toContain(`named ${symbol}`);
  });

  it('takes everything that has the name, however each one is written', async () => {
    const code = "class C {\nget ['v']() { return 1; }\nset v(a) {}\n}";
    const both = [{ kind: 'getter', line: 2 }, { kind: 'setter', line: 3 }];
    expect(await piecesOf(code, "C.['v']")).toEqual(both);
    expect(await piecesOf(code, 'C.v')).toEqual(both);
  });

  it('tells the overloads of one member from the other, in the signature of the class', async () => {
    const code = "class C {\n['a b'](a: 1): 1;\n['a b'](a: any) { return 1; }\n['a  b'](a: 1) { return 1; }\n}";
    expect(await resolveSignatureIn('code.ts', code, 'C')).toMatchObject({ ok: true, returnsNotWritten: [4] });
  });
});

// ADR-0023: what the language takes out of a block, or gives to the file in another way.
describe('a name takes with it', () => {
  const total = 'function P() { return 1; }\n';
  const both = (kind: string, line = 2): AnchorPiece[] => (kind === 'function' ? [{ kind, line: 1 }] : [{ kind: 'function', line: 1 }, { kind, line }]);

  it.each<[string, string, string, string]>([
    ['a function in a block', '{ function P() { return 2; } }', 'return 2', 'function'],
    ['a function in a condition', 'if (a) { function P() { return 2; } }', 'return 2', 'function'],
    ['a function in a condition with no braces', 'if (a) function P() { return 2; }', 'return 2', 'function'],
    ['a function in a loop', 'for (;;) { function P() { return 2; } }', 'return 2', 'function'],
    ['a function in a switch', 'switch (a) { case 1: function P() { return 2; } }', 'return 2', 'function'],
    ['a function in a try', 'try {} catch { function P() { return 2; } }', 'return 2', 'function'],
    ['a function with a label', 'a: function P() { return 2; }', 'return 2', 'function'],
    ['a function in a block with a label', 'a: { function P() { return 2; } }', 'return 2', 'function'],
    ['a var in a block', '{ var P = 2; }', '= 2', 'variable'],
    ['a var in a block that holds a function', '{ var P = () => 2; }', '=> 2', 'variable'],
    ['the var of a for', 'for (var P = 2;;) {}', '= 2', 'variable'],
    ['the var of a for of', 'for (var P of [2]) {}', '= 2', 'variable'],
    ['the var of a pattern in a try', 'try { var { a: [P] } = b(2); } finally {}', 'b(2)', 'variable'],
  ])('%s', async (_, code, from, kind) => {
    expect(await piecesOf(total + code, 'P', 'code.js')).toEqual(both(kind));
    const changed = code.replace(from, from.replace('2', '3'));
    if (changed !== code) expect(await fingerprintOf('code.js', total + changed, 'P')).not.toBe(await fingerprintOf('code.js', total + code, 'P'));
  });

  it.each([
    ['a function that is async, in a block', '{ async function P() {} }'],
    ['a generator in a block', '{ function* P() {} }'],
    ['a function inside another one', 'function a() { function P() {} var P; }'],
    ['a function inside the value of a variable', 'const a = () => { var P; function Q() {} };'],
    ['a constant in a block', '{ const P = 1; let Q; }'],
    ['a var in a class', 'class A { static { var P; } }'],
  ])('but not %s', async (_, code) => {
    expect(await piecesOf(total + code, 'P', 'code.js')).toEqual([{ kind: 'function', line: 1 }]);
  });

  it('a using, an import of a part of a namespace, and a namespace in several parts', async () => {
    const type = 'type P = 1;\n';
    expect(await piecesOf(`${type}using P = a();`, 'P')).toEqual([{ kind: 'type', line: 1 }, { kind: 'constant', line: 2 }]);
    expect(await piecesOf(`${type}import P = A.B;`, 'P')).toEqual([{ kind: 'type', line: 1 }, { kind: 'alias', line: 2 }]);
    expect(await piecesOf(`${type}namespace P.Q { let a; }`, 'P')).toEqual([{ kind: 'type', line: 1 }, { kind: 'namespace', line: 2 }]);
  });

  it('nothing of another file, nor what is declared for all of them', async () => {
    const type = 'type P = 1;\n';
    for (const other of ['import P = require("a");', 'import { P } from "a";', 'declare global { interface P {} }', 'declare module "P" { interface P {} }']) {
      expect(await piecesOf(type + other, 'P')).toEqual([{ kind: 'type', line: 1 }]);
    }
  });

  it('nothing on its own, when it is only in a block', async () => {
    expect(await problemOf('code.js', '{ function P() {} var Q; }', 'P')).toBe('code.js has no function, class, method, type or exported constant named P');
  });
});

describe('a name with a sign or an escape', () => {
  it('is only that one', async () => {
    const code = 'function C$() {}\nfunction DC() {}\nfunction C() {}\nfunction \\u0045() {}';
    expect(await piecesOf(code, 'C$')).toEqual([{ kind: 'function', line: 1 }]);
    expect(await piecesOf(code, 'C')).toEqual([{ kind: 'function', line: 3 }]);
    expect(await piecesOf(code, 'E')).toEqual([{ kind: 'function', line: 4 }]);
  });
});

// Written down in ADR-0023 as gaps that are known: when one closes, the record changes with it.
describe('a gap that is known', () => {
  it('is what decides which of two declarations runs, which only the whole file tells', async () => {
    const code = (condition: string): string => `function P() { return 1; }\nif (${condition}) { function P() { return 2; } }`;
    expect(await fingerprintOf('code.js', code('1'), 'P')).toBe(await fingerprintOf('code.js', code('0'), 'P'));
    const files = [await resolveFileIn('code.js', code('0')), await resolveFileIn('code.js', code('1'))];
    expect(files[0]).not.toEqual(files[1]);
  });
});

describe('a constant exported in a way that is not read', () => {
  it.each([
    'export default f satisfies T;',
    'export default f as const;',
    'export default (f);',
    'export default f!;',
    'export default <T>f;',
    'export = f;',
  ])('is not said to be without an export: %s', async (statement) => {
    expect(await problemOf('src/code.ts', `const f = 1;\n${statement}`, 'f')).toBe(
      'f in src/code.ts is a constant exported in a way that cannot be read yet: use "export const", "export { f }" or "export default f"',
    );
  });

  it.each(['export default { f };', 'export default g(f);', 'export default f.g;'])(
    'is not the same as one that is only used there: %s',
    async (statement) => {
      expect(await problemOf('src/code.ts', `const f = 1;\n${statement}`, 'f')).toBe(
        'f in src/code.ts is a constant that is not exported: only an exported one can be named',
      );
    },
  );
});
