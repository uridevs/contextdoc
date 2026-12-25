import type { AnchorPiece } from '@contextdoc/core';
import { describe, expect, it } from 'vitest';
import { fingerprintOf, problemOf, resolveIn } from './repository.js';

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

describe('a name written with quotes', () => {
  it.each(['code.ts', 'code.js'])('is the name without them in %s', async (path) => {
    expect(await fingerprintOf(path, "class C { 'add'() {} }", 'C.add')).toBe(await fingerprintOf(path, 'class C { add() {} }', 'C.add'));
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
