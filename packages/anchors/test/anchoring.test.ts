import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnchorResolution } from '@contextdoc/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAnchoring } from '../src/index.js';
import { fingerprintOf, problemOf, repository, resolveIn, resolveSignatureIn } from './repository.js';

const sharedCode = `
export function plain(a) { return a + 1; }
function notExported() { return 1; }
export default async function main() { return 1; }
export function* steps() { yield 1; }
export const arrow = (a) => a + 1;
const localArrow = () => 1;
const expression = function () { return 1; };
export class Cart {
  static limit = 5;
  constructor() { this.lines = []; }
  add(line) { this.lines.push(line); }
  get total() { return 1; }
  static empty() { return new Cart(); }
  #secret() { return 1; }
  remove = (line) => line;
}
const Basket = class { add() { return 1; } };
export const LIMIT = 5;
export const FIRST = 1, SECOND = 2;
const LISTED = 3;
const DEFAULTED = 4;
export { LISTED as RENAMED };
`;

const sharedKinds: [string, string][] = [
  ['an exported function', 'plain'],
  ['a function that is not exported', 'notExported'],
  ['a default function', 'main'],
  ['a generator', 'steps'],
  ['an arrow function', 'arrow'],
  ['an arrow function that is not exported', 'localArrow'],
  ['a function expression', 'expression'],
  ['a class', 'Cart'],
  ['a class expression', 'Basket'],
  ['a method', 'Cart.add'],
  ['a constructor', 'Cart.constructor'],
  ['a getter', 'Cart.total'],
  ['a static method', 'Cart.empty'],
  ['a private method', 'Cart.#secret'],
  ['a method kept in a field', 'Cart.remove'],
  ['a method of a class expression', 'Basket.add'],
  ['an exported constant', 'LIMIT'],
  ['the second constant of a declaration', 'SECOND'],
  ['a constant exported in a list, by its own name', 'LISTED'],
];

const typedCode = `
export type Cents = number;
export interface Mailer { send(to: string): Promise<void>; }
export enum Status { Open, Paid }
type Local = string;
export abstract class Rule { abstract apply(cents: number): number; }
export declare function ambient(a: string): void;
`;

const typedKinds: [string, string][] = [
  ['a type alias', 'Cents'],
  ['an interface', 'Mailer'],
  ['a method of an interface', 'Mailer.send'],
  ['an enum', 'Status'],
  ['a type that is not exported', 'Local'],
  ['an abstract class', 'Rule'],
  ['an abstract method', 'Rule.apply'],
  ['a declared function', 'ambient'],
];

describe('naming a piece of code', () => {
  describe.each([
    ['src/code.ts', ''],
    ['src/code.mts', ''],
    ['src/code.cts', ''],
    ['src/code.tsx', 'export const View = () => <b>Hi</b>;'],
    ['src/code.js', 'export const View = () => <b>Hi</b>;'],
    ['src/code.mjs', ''],
    ['src/code.cjs', ''],
    ['src/code.jsx', 'export const View = () => <b>Hi</b>;'],
  ])('in %s', (path, extra) => {
    it.each(sharedKinds)(`finds %s`, async (_, symbol) => {
      expect(await resolveIn(path, sharedCode + extra, symbol)).toEqual({
        ok: true,
        fingerprint: expect.stringMatching(/^ts1:[0-9a-f]{64}$/) as string,
        pieces: [{ kind: expect.any(String) as string, line: expect.any(Number) as number }],
      });
    });
  });

  it.each(['src/code.ts', 'src/code.tsx'])('finds a component written as %s', async (path) => {
    const code = path.endsWith('x') ? 'export function View() { return <b>Hi</b>; }' : 'export function View() { return 1; }';
    expect((await resolveIn(path, code, 'View')).ok).toBe(true);
  });

  describe.each(['src/code.ts', 'src/code.tsx'])('in %s', (path) => {
    it.each(typedKinds)('finds %s', async (_, symbol) => {
      expect((await resolveIn(path, typedCode, symbol)).ok).toBe(true);
    });
  });

  it('finds a constant exported as the default', async () => {
    expect((await resolveIn('code.ts', 'const LIMIT = 5;\nexport default LIMIT;', 'LIMIT')).ok).toBe(true);
  });

  it('gives different pieces of code different fingerprints', async () => {
    const symbols = sharedKinds.map(([, symbol]) => symbol);
    // One after another: each one writes the file again, and another would read it half written.
    const fingerprints: string[] = [];
    for (const symbol of symbols) fingerprints.push(await fingerprintOf('code.ts', sharedCode, symbol));
    expect(new Set(fingerprints).size).toBe(symbols.length);
  });

  it('gives every fingerprint the same value each time', async () => {
    // Written down on purpose: a fingerprint is stored, so a change here breaks every store.
    expect(await fingerprintOf('code.ts', 'export const LIMIT = 5;', 'LIMIT')).toBe('ts1:fba1b7e62c5815709f0f7ac4227e9d0bf595c9e48602401b38f8f0ddb3ed1069');
  });
});

describe('refusing what is not there', () => {
  const nothing = (symbol: string, path = 'src/code.ts'): string =>
    `${path} has no function, class, method, type or exported constant named ${symbol}`;

  it.each(['priceOrders', 'Cart.nothing', 'Nothing.add', 'plain.add', 'LIMIT.add', 'RENAMED', 'toString', 'Cart.toString', 'Cart.limit'])(
    'names the symbol: %s',
    async (symbol) => {
      expect(await problemOf('src/code.ts', sharedCode, symbol)).toBe(nothing(symbol));
    },
  );

  it('refuses a constant that is not exported, and says so', async () => {
    expect(await problemOf('src/code.ts', sharedCode, 'DEFAULTED')).toBe(
      'DEFAULTED in src/code.ts is a constant that is not exported: only an exported one can be named',
    );
  });

  it('refuses a variable that can change', async () => {
    expect(await problemOf('src/code.ts', 'export let count = 0;', 'count')).toBe(nothing('count'));
  });

  it('refuses a constant exported from another file, which is not here', async () => {
    expect(await problemOf('src/code.ts', "export { LIMIT } from './other.js';", 'LIMIT')).toBe(nothing('LIMIT'));
  });

  it('refuses a file that does not exist', async () => {
    expect(await createAnchoring(repository).resolve({ path: 'src/none.ts', symbol: 'a' })).toEqual({
      ok: false,
      reason: 'not-there',
      problem: 'there is no file src/none.ts in the repository (write its path from the root, with the same capital letters)',
    });
  });

  it.each(['SRC/code.ts', 'src/Code.ts', './src/code.ts', 'src//code.ts', 'src'])(
    'refuses a path that only some systems would find: %s',
    async (path) => {
      await resolveIn('src/code.ts', sharedCode, 'plain');
      expect(await createAnchoring(repository).resolve({ path, symbol: 'plain' })).toEqual({
        ok: false,
        reason: 'not-there',
        problem: `there is no file ${path} in the repository (write its path from the root, with the same capital letters)`,
      });
    },
  );

  describe('when a symbolic link leads', () => {
    let outside: string;

    beforeEach(async () => {
      outside = await mkdtemp(join(tmpdir(), 'contextdoc-outside-'));
      await writeFile(join(outside, 'secret.ts'), 'export function plain() {}');
      await resolveIn('src/code.ts', sharedCode, 'plain');
    });

    afterEach(async () => {
      await rm(outside, { recursive: true, force: true });
    });

    const plainOf = (path: string, root = repository): Promise<AnchorResolution> =>
      createAnchoring(root).resolve({ path, symbol: 'plain' });
    const refusal = (path: string): AnchorResolution => ({
      ok: false,
      reason: 'cannot-be-read',
      problem: `${path} leads outside the repository through a symbolic link`,
    });

    it('refuses a file outside the repository', async () => {
      await symlink(join(outside, 'secret.ts'), join(repository, 'src', 'linked.ts'), 'file');
      expect(await plainOf('src/linked.ts')).toEqual(refusal('src/linked.ts'));
    });

    it('refuses a folder outside the repository, whether the file is there or not', async () => {
      await symlink(outside, join(repository, 'linked'), 'junction');
      expect(await plainOf('linked/secret.ts')).toEqual(refusal('linked/secret.ts'));
      expect(await plainOf('linked/none.ts')).toEqual(refusal('linked/none.ts'));
    });

    it('refuses a folder next to the repository whose name starts like it', async () => {
      const next = `${repository}-next`;
      await mkdir(next);
      try {
        await writeFile(join(next, 'secret.ts'), 'export function plain() {}');
        await symlink(next, join(repository, 'linked'), 'junction');
        expect(await plainOf('linked/secret.ts')).toEqual(refusal('linked/secret.ts'));
      } finally {
        await rm(next, { recursive: true, force: true });
      }
    });

    const nowhere = (path: string): AnchorResolution => ({
      ok: false,
      reason: 'cannot-be-read',
      problem: `${path} leads nowhere: a symbolic link on the way is broken or goes round in a loop`,
    });

    it('refuses a file or a folder that is not there', async () => {
      await symlink(join(repository, 'src', 'none.ts'), join(repository, 'src', 'linked.ts'), 'file');
      await symlink(join(repository, 'none'), join(repository, 'linked'), 'junction');
      expect(await plainOf('src/linked.ts')).toEqual(nowhere('src/linked.ts'));
      expect(await plainOf('linked/code.ts')).toEqual(nowhere('linked/code.ts'));
    });

    it('refuses a path that goes through a file as if it were a folder', async () => {
      await symlink(join(repository, 'src', 'code.ts', 'none.ts'), join(repository, 'linked.ts'), 'file');
      expect(await plainOf('linked.ts')).toEqual(nowhere('linked.ts'));
    });

    it('refuses a loop', async () => {
      await symlink(join(repository, 'second'), join(repository, 'first'), 'junction');
      await symlink(join(repository, 'first'), join(repository, 'second'), 'junction');
      expect(await plainOf('first/code.ts')).toEqual(nowhere('first/code.ts'));
    });

    it('takes a file or a folder that is inside the repository', async () => {
      await symlink(join(repository, 'src'), join(repository, 'linked'), 'junction');
      await symlink(join(repository, 'src', 'code.ts'), join(repository, 'linked.ts'), 'file');
      expect((await plainOf('linked/code.ts')).ok).toBe(true);
      expect((await plainOf('linked.ts')).ok).toBe(true);
    });

    it('takes the code of a repository that is itself reached through one', async () => {
      await symlink(repository, join(outside, 'repository'), 'junction');
      expect((await plainOf('src/code.ts', join(outside, 'repository'))).ok).toBe(true);
    });

    it('takes a folder of the repository whose name starts with two dots', async () => {
      await resolveIn('..code/code.ts', sharedCode, 'plain');
      expect((await plainOf('..code/code.ts')).ok).toBe(true);
    });
  });

  it('refuses a language it does not read', async () => {
    expect(await problemOf('src/code.py', 'def plain(): pass', 'plain')).toBe(
      'src/code.py is not TypeScript, TSX or JavaScript',
    );
  });
});

describe('why a name gives no value, as data', () => {
  const reasonOf = async (code: string, symbol: string): Promise<unknown> => {
    const whole = await resolveIn('src/code.ts', code, symbol);
    const signature = await resolveSignatureIn('src/code.ts', code, symbol);
    // The same reason and the same words for both.
    expect(signature).toEqual(whole);
    return whole.ok ? undefined : whole.reason;
  };

  it.each([
    ['nothing has the name', 'export function other() {}', 'gone'],
    ['it is only brought from another file', "import { gone } from './other.js';\ngone();", 'gone'],
    ['it is only passed on from another file', "export { gone } from './other.js';", 'gone'],
    ['it is only the name something has outside', 'const other = 1;\nexport { other as gone };', 'gone'],
    ['it is only in a comment and in a text', "// gone\nexport const other = 'gone';", 'gone'],
    ['it is inside another function', 'export function other() { function gone() {} }', 'gone'],
    ['the class is there without the method', 'export class Cart { add() {} }', 'Cart.gone'],
    ['the class of the method is not', 'export class Basket { gone() {} }', 'Cart.gone'],
    ['the class is there without the method, in a constant', 'export const Cart = class { add() {} };', 'Cart.gone'],
    ['the interface is there without the method', 'export interface Cart { add(): void }', 'Cart.gone'],
    ['only a field with a space more inside its string is there', "export class Cart { ['a b'] = 5; }", "Cart.['ab']"],
  ])('it is not there when %s', async (_, code, symbol) => {
    expect(await reasonOf(code, symbol)).toBe('not-there');
  });

  it.each([
    ['a constant that is not exported', 'const LIMIT = 5;', 'LIMIT'],
    ['a constant exported in a way that is not read', 'const LIMIT = 5;\nexport = LIMIT;', 'LIMIT'],
  ])('its sentence says what to do, and not that it is gone, when it is %s', async (_, code, symbol) => {
    expect(await reasonOf(code, symbol)).toBe('cannot-be-read');
  });

  it.each([
    ['a variable that can change', 'export let limit = 5;', 'limit'],
    ['a variable of a loop', 'for (var limit = 0; limit < 5; limit += 1);', 'limit'],
    ['a constant that comes out of a pattern', 'export const { limit } = limits;', 'limit'],
    ['a constant that comes out of what another file gives', "const { limit } = require('./limits');", 'limit'],
    ['a namespace', 'export namespace limit { export const a = 1; }', 'limit'],
    ['another name for something', 'import limit = Limits.limit;', 'limit'],
    ['a field', 'export class Cart { limit = 5; }', 'Cart.limit'],
    ['a field with a space inside its string', "export class Cart { ['a b'] = 5; }", "Cart.[ 'a b' ]"],
    ['a member of a class inside a call', 'export const Cart = observer(class Cart { limit() {} });', 'Cart.limit'],
    ['a member of an object', 'export const Cart = { limit() {} };', 'Cart.limit'],
    ['a member of a type that is not an interface', 'export type Cart = { limit(): void };', 'Cart.limit'],
    ['a member of a namespace', 'export namespace Cart { export function limit() {} }', 'Cart.limit'],
    ['a member of one of the two things with that name', 'export interface Cart { add(): void }\nexport const Cart = { limit() {} };', 'Cart.limit'],
  ])('the name is there and a claim cannot be tied to it when it is %s', async (_, code, symbol) => {
    expect(await reasonOf(code, symbol)).toBe('cannot-be-tied');
  });
});

const price = `export function price(quantity: number): number {
  // Bulk discount.
  if (quantity >= 5) {
    return 10;
  }
  return 0;
}`;

describe('the fingerprint stays the same', () => {
  it.each([
    ['another layout', 'export function price( quantity:number ):number{if(quantity>=5){return 10;}\n\n\n\treturn 0;}'],
    ['other comments', price.replace('// Bulk discount.', '/* Five or more. */ // Really.')],
    ['no comments', price.replace('// Bulk discount.', '')],
    ['Windows line ends', price.replaceAll('\n', '\r\n')],
    ['a byte order mark', `\ufeff${price}`],
    ['another place in its file', `import { a } from './a.js';\n\nexport const other = a;\n\n${price}\n`],
  ])('with %s', async (_, code) => {
    expect(await fingerprintOf('code.ts', code, 'price')).toBe(await fingerprintOf('code.ts', price, 'price'));
  });

  it('with Windows line ends inside a template', async () => {
    const code = 'export const TEXT = `one\ntwo`;';
    expect(await fingerprintOf('code.ts', code.replaceAll('\n', '\r\n'), 'TEXT')).toBe(
      await fingerprintOf('code.ts', code, 'TEXT'),
    );
  });

  it.each([
    ['code.tsx', 'other indentation', 'const V = () => <p>\n      Total: {cents}\n      <b>net</b>\n</p>;'],
    ['code.jsx', 'a comment', 'const V = () => <p>\n  {/* The total. */}\n  Total: {cents}\n  <b>net</b>\n</p>;'],
    ['code.jsx', 'other line breaks', 'const V = () => <p>Total: {cents}<b>net</b></p>;'],
  ])('in the markup of %s, with %s', async (path, _, code) => {
    const markup = 'const V = () => <p>\n  Total: {cents}\n  <b>net</b>\n</p>;';
    expect(await fingerprintOf(path, code, 'V')).toBe(await fingerprintOf(path, markup, 'V'));
  });
});

describe('the fingerprint changes', () => {
  it.each([
    ['another constant', price.replace('>= 5', '>= 6')],
    ['another condition', price.replace('>= 5', '> 5')],
    ['another result', price.replace('return 10', 'return 11')],
    ['another parameter', price.replace('quantity: number', 'quantity: number, title: string')],
    ['a statement less', price.replace('return 0;', '')],
  ])('with %s', async (_, code) => {
    expect(await fingerprintOf('code.ts', code, 'price')).not.toBe(await fingerprintOf('code.ts', price, 'price'));
  });

  it.each([
    ['a constant', 'export const LIMIT = 5;', 'export const LIMIT = 6;', 'LIMIT'],
    ['the space inside a text', "export const T = 'a b';", "export const T = 'a  b';", 'T'],
    ['the space inside a template', 'export const T = `a b`;', 'export const T = `a  b`;', 'T'],
    ['a regular expression', 'export const T = /a b/;', 'export const T = /a  b/;', 'T'],
    ['the text of the markup', 'const V = () => <b>Hi you</b>;', 'const V = () => <b>Hi  you</b>;', 'V'],
    ['the decorator of a class', '@Role(1) export class C {}', '@Role(2) export class C {}', 'C'],
    ['the decorator of a method', 'class C { @Role(1) m() {} }', 'class C { @Role(2) m() {} }', 'C.m'],
    ['the first overload', 'function f(a: 1): 1;\nfunction f(a: any) {}', 'function f(a: 2): 1;\nfunction f(a: any) {}', 'f'],
    ['the setter of a pair', 'class C { get v() { return 1; } set v(a) {} }', 'class C { get v() { return 1; } set v(a) { a(); } }', 'C.v'],
    ['the type that shares a name with a constant', 'export const S = 1; export type S = 1;', 'export const S = 1; export type S = 2;', 'S'],
  ])('with %s', async (_, before, after, symbol) => {
    expect(await fingerprintOf('code.tsx', after, symbol)).not.toBe(await fingerprintOf('code.tsx', before, symbol));
  });

  it('with the decorator of a method, in JavaScript too', async () => {
    expect(await fingerprintOf('code.js', 'class C { @Role(2) m() {} }', 'C.m')).not.toBe(
      await fingerprintOf('code.js', 'class C { @Role(1) m() {} }', 'C.m'),
    );
  });

  it('but not with the decorator of the method before it', async () => {
    expect(await fingerprintOf('code.ts', 'class C { @Role(2) m() {} n() {} }', 'C.n')).toBe(
      await fingerprintOf('code.ts', 'class C { @Role(1) m() {} n() {} }', 'C.n'),
    );
  });
});

/** A folder, a file of another language and two links that cannot be followed. */
async function placesIn(root: string): Promise<void> {
  await mkdir(join(root, 'db', 'migrations'), { recursive: true });
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'a.c'), 'int a(void) { return 1; }\n');
  await symlink(join(root, 'gone'), join(root, 'src', 'nowhere.ts'), 'junction');
  await symlink(tmpdir(), join(root, 'src', 'outside.ts'), 'junction');
}

/** What each of the four questions of the port answers of a path. */
async function askedInTheFourWays(path: string, rules: string | undefined): Promise<unknown[]> {
  const anchoring = createAnchoring(repository);
  return [
    await anchoring.resolve({ path, symbol: 'a' }, rules),
    await anchoring.resolveSignature({ path, symbol: 'a' }, rules),
    await anchoring.resolveFile(path, rules),
    await anchoring.resolveTest({ path, title: 'a' }, rules),
  ];
}

describe('a value made with other rules', () => {
  const problem = (which: string): string => `cannot be compared with how it was linked: ${which}`;

  it.each([
    ['ts9', 'it was made with rules (ts9) that this version does not have. Update ContextDoc to check it'],
    ['py1', 'it was made with rules (py1) that this version does not have. Update ContextDoc to check it'],
    ['', 'it does not say with which rules it was made. ContextDoc may have to be updated'],
  ])('is not compared, and never said to be another: "%s"', async (rules, which) => {
    // Not valid here, and it can be for the version that has those rules.
    await resolveIn('src/code.ts', 'export function plain( {', 'plain');
    const anchoring = createAnchoring(repository);
    const target = { path: 'src/code.ts', symbol: 'plain' };
    const refusal = { ok: false, reason: 'cannot-be-compared', problem: problem(which) };
    expect(await anchoring.resolve(target, rules)).toEqual(refusal);
    expect(await anchoring.resolveSignature(target, rules)).toEqual(refusal);
    expect(await anchoring.resolveFile('src/code.ts', rules)).toEqual(refusal);
  });

  it('is the same one when its rules are asked for by name', async () => {
    const newest = await resolveIn('src/code.ts', sharedCode, 'plain');
    expect(newest).toMatchObject({ ok: true, fingerprint: expect.stringMatching(/^ts1:/) as string });
    expect(await createAnchoring(repository).resolve({ path: 'src/code.ts', symbol: 'plain' }, 'ts1')).toEqual(newest);
  });

  // What the target names is for the version that has the rules to say: in it, a folder may be good.
  describe.each([
    ['ts9', 'it was made with rules (ts9) that this version does not have. Update ContextDoc to check it'],
    ['', 'it does not say with which rules it was made. ContextDoc may have to be updated'],
  ])('with the rules "%s", is not compared either', (rules, which) => {
    it.each([
      ['when nothing is there', 'db/none'],
      ['on a folder', 'db/migrations'],
      ['on a file of another language', 'src/a.c'],
      ['behind a link that leads nowhere', 'src/nowhere.ts'],
      ['behind a link that leads outside', 'src/outside.ts'],
    ])('%s', async (_, path) => {
      await placesIn(repository);
      const refusal = { ok: false, reason: 'cannot-be-compared', problem: problem(which) };
      expect(await askedInTheFourWays(path, rules)).toEqual([refusal, refusal, refusal, refusal]);
    });
  });

  it.each([
    ['nothing is there', 'db/none', 'not-there', /^there is no file db\/none in the repository/],
    ['it is a folder', 'db/migrations', 'not-there', /^there is no file db\/migrations in the repository/],
    ['it is a file of another language', 'src/a.c', 'cannot-be-read', /^src\/a\.c is not TypeScript, TSX or JavaScript$/],
    ['it is behind a link that leads nowhere', 'src/nowhere.ts', 'cannot-be-read', /^src\/nowhere\.ts leads nowhere/],
    ['it is behind a link that leads outside', 'src/outside.ts', 'cannot-be-read', /^src\/outside\.ts leads outside the repository/],
  ])('but with rules that this version has, or none given, it says that %s', async (_, path, reason, words) => {
    await placesIn(repository);
    const refusal = { ok: false, reason, problem: expect.stringMatching(words) as string };
    for (const rules of ['ts1', undefined]) {
      expect(await askedInTheFourWays(path, rules)).toEqual([refusal, refusal, refusal, refusal]);
    }
  });
});
