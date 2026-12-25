import { describe, expect, it } from 'vitest';
import { problemOf, resolveIn } from './repository.js';

// ADR-0020: the grammars do not know all the code that is valid, and after something they cannot
// read they can lose a declaration or cut it short. All the code here is valid, unless it says so.

const unreadable = (symbol: string, line: number, path = 'src/code.tsx'): string =>
  `${symbol} in ${path} cannot be read: line ${String(line)} has a syntax error, or valid code that this version does not know`;
const writeAmp = '; between tags and in attributes, write & as &amp;';
const absent = (symbol: string, path = 'src/code.tsx'): string =>
  `${path} has no function, class, method, type or exported constant named ${symbol}`;

const lostFunction = 'export interface C { a: string }\nexport function C() { return <p>&nbsp</p>; }';
const lostConstant = 'export interface C { a: string }\nexport const C = () => <p>&nbsp</p>;';
const beside = 'export function D() { return <p>R&D</p>; }\nexport function C() { return 1; }';
const members = 'export class C { m() { return 1; } n() { return <p>R&D</p>; } }';

describe('a name is refused', () => {
  it.each([
    ['a function that the parser lost', 'src/code.tsx', lostFunction, 'C', 2],
    ['an arrow function that the parser lost', 'src/code.tsx', lostConstant, 'C', 2],
    ['a constant cut before its value', 'src/code.ts', 'export const C: import("a").B<string> = make(1);', 'C', 1],
    ['a constant cut before its brackets', 'src/code.ts', 'export const C: import("a").B[] = [1];', 'C', 1],
    ['the member of an interface when a class of that name is lost', 'src/code.tsx',
      'export interface C { m(): void }\nexport class C { m() { return <p>&nbsp</p>; } }', 'C.m', 2],
    ['a name that is not found, with an error outside every declaration', 'src/code.tsx', lostFunction, 'Gone', 2],
    ['a constant that is not exported, with the error in it', 'src/code.tsx', 'const a = 1;\nconst C = [<p>&nbsp</p>];', 'C', 2],
    ['the second constant, with an error between the two', 'src/code.ts', 'export const A: import("a").B[] = [1], C = 2;', 'C', 1],
    ['a function with an error inside (not valid code)', 'src/code.ts', 'function a() {}\nfunction C() {\n  const a = ;\n}', 'C', 3],
    ['a function that is cut off (not valid code)', 'src/code.ts', 'export function a() {}\nexport function (', 'C', 2],
    ['an export list with an error (not valid code)', 'src/code.ts', 'function C() {}\nexport { C, 5 };', 'C', 2],
  ])('for %s', async (_, path, code, symbol, line) => {
    expect(await problemOf(path, code, symbol)).toBe(unreadable(symbol, line, path));
  });

  it.each([
    ['its own code', beside, 'D', 1],
    ['its own code, in a method', members, 'C.n', 1],
    ['the class that holds that method', members, 'C', 1],
    ['a default value that is not a function', 'function C() {}\nexport default { a: <p>R&D</p> };', 'C', 2],
    ['another declaration that names it', 'export function D() { return <C>R&D</C>; }\nexport function C() { return 1; }', 'C', 1],
    ['another member that names it', 'class C {\n  m() {}\n  n() { return <p title={this.m()}>R&D</p>; }\n}', 'C.m', 3],
    ['another declaration that names its class', 'class C { m() {} }\nconst D = () => <C>R&D</C>;', 'C.m', 2],
    ['another declaration that names a method not found', 'class C { m() {} }\nconst D = () => <C>R&D</C>;', 'C.gone', 2],
  ])('for an error that starts at a & in %s, saying how to write it', async (_, code, symbol, line) => {
    expect(await problemOf('src/code.tsx', code, symbol)).toBe(unreadable(symbol, line) + writeAmp);
  });

  it.each(['src/code.jsx', 'src/code.js'])('with the same words in %s', async (path) => {
    expect(await problemOf(path, beside, 'D')).toBe(unreadable('D', 1, path) + writeAmp);
  });

  it('without a word on markup in a file that cannot have any (not valid code)', async () => {
    const code = 'export function C(a, b) { return [a, & b]; }';
    expect(await problemOf('src/code.ts', code, 'C')).toBe(unreadable('C', 1, 'src/code.ts'));
  });

  it.each([
    ['the type parameters', 'export interface C<in T> { m(a: T): void }'],
    ['what it extends', 'export class C extends B<import("a").D<string>[]> { m() {} }'],
  ])('for a method, with an error in %s of its class', async (_, code) => {
    expect(await problemOf('src/code.ts', code, 'C.m')).toBe(unreadable('C.m', 1, 'src/code.ts'));
  });

  it('for a class, with an error in its decorator (not valid code)', async () => {
    expect(await problemOf('src/code.ts', '@Role(1 2) export class C {}', 'C')).toBe(unreadable('C', 1, 'src/code.ts'));
  });

  it.each([
    ['a class with markup that is not closed', 'src/code.tsx', 'export class D {\n  m() { return <p>&nbsp</p>; }\n  n() { return 2; }\n'],
    ['a class that is not closed', 'src/code.ts', 'export class D {\n  m() { return 1;\n'],
  ])('for every name of a file that is one error, naming where it starts and not line 1 (not valid code): %s', async (_, path, code) => {
    const file = `import { a } from "a";\nexport function C() { return 1; }\n${code}`;
    expect(await problemOf(path, file, 'C')).toBe(unreadable('C', 3, path));
    expect(await problemOf(path, file, 'D.m')).toBe(unreadable('D.m', 3, path));
  });
});

describe('a name is accepted', () => {
  it.each([
    ['another function', beside, 'C'],
    ['another method', members, 'C.m'],
    ['a function whose name only contains it', 'const DC = () => <p>R&D</p>;\nexport function C() {}', 'C'],
    ['a name that goes on with a $', 'const C$ = () => <p>R&D</p>;\nexport function C() {}', 'C'],
    ['the default function, with no name', 'export default () => <p>R&D</p>;\nexport function C() {}', 'C'],
    ['the default class, with no name', 'export default class { a() { return <p>R&D</p>; } }\nexport function C() {}', 'C'],
    ['an export of everything in another file', 'export type * from "a";\nexport function C() { return 1; }', 'C'],
    ['another constant of the same const', 'export const A = <p>R&D</p>, C = 1;', 'C'],
    ['an import (not valid code)', 'import x = require("a" b);\nexport function C() {}', 'C'],
    ['the static block of its class', 'class C { static { a = <p>R&D</p>; } m() {} }', 'C.m'],
  ])('with an error only in %s', async (_, code, symbol) => {
    expect((await resolveIn('src/code.tsx', code, symbol)).ok).toBe(true);
  });
});

describe('a name that is not there', () => {
  it.each([
    ['a function', beside, 'Gone'],
    ['a method', members, 'C.gone'],
    ['a method of a class that is not there', members, 'Gone.m'],
  ])('is said to be absent, with no word on an error elsewhere: %s', async (_, code, symbol) => {
    expect(await problemOf('src/code.tsx', code, symbol)).toBe(absent(symbol));
  });
});
