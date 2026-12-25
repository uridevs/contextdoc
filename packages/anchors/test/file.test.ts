import { describe, expect, it } from 'vitest';
import { createAnchoring } from '../src/index.js';
import { repository, resolveFileIn } from './repository.js';

// ADR-0022: a whole file is everything in it but its layout and its comments.
async function valueOf(path: string, code: string): Promise<string> {
  const resolved = await resolveFileIn(path, code);
  if (!resolved.ok) throw new Error(resolved.problem);
  return resolved.fingerprint;
}

const file = [
  "import { a } from './a.js';",
  '',
  'const LIMIT = 5;',
  'export function first(b) { return b + LIMIT; }',
  'function second() { return a; }',
  'second();',
  '',
].join('\n');

/** The file with one text in place of another, which has to be there. */
function edited(from: string, to: string): string {
  if (!file.includes(from)) throw new Error(`${from} is not in the file`);
  return file.replace(from, to);
}

const everywhere = ['code.ts', 'code.tsx', 'code.js', 'code.jsx'];
type Edit = [what: string, before: string, after: string];
const casesOf = (edits: Edit[]): [path: string, ...Edit][] =>
  edits.flatMap((edit) => everywhere.map((path): [string, ...Edit] => [path, ...edit]));

describe('the value of a file stays the same with', () => {
  it.each(casesOf([
    ['other comments', file, `/** Prices. */\n${edited('const LIMIT', '// The limit.\nconst LIMIT')}// The end.`],
    ['another layout', file, file.replaceAll(';', '').replaceAll("'", '"').replaceAll(' {', '\n{\n').replaceAll('\n', '\n\n')],
    ['Windows line ends', file, file.replaceAll('\n', '\r\n')],
    ['a byte order mark', file, `\ufeff${file}`],
    ['a semicolon after a function', 'function f() {}', 'function f() {};'],
    ['a semicolon too many between two statements', 'a();\nb();', 'a();;\nb();'],
    ['only a comment in place of nothing', '', '// Nothing yet.'],
    ['only white space in place of nothing', '', ' \n\t\n'],
    ['only a semicolon in place of nothing', '', ';'],
    ['only a byte order mark in place of nothing', '', '\ufeff'],
  ]))('%s: %s', async (path, _, before, after) => {
    expect(await valueOf(path, after)).toBe(await valueOf(path, before));
  });
});

describe('the value of a file changes with', () => {
  it.each(casesOf([
    ['the body of an exported function', file, edited('b + LIMIT', 'b - LIMIT')],
    ['the body of another function', file, edited('return a;', 'return [a];')],
    ['a function added', file, `${file}function third() {}\n`],
    ['a constant that is not exported', file, edited('= 5', '= 6')],
    ['a loose statement', file, edited('second();', 'second(1);')],
    ['what is imported', file, edited('{ a }', '{ c }')],
    ['where it is imported from', file, edited('./a.js', './c.js')],
    ['an export', file, edited('export function', 'function')],
    ['two functions swapped', 'function a() {}\nfunction b() {}', 'function b() {}\nfunction a() {}'],
    ['a directive', "'use strict';\na();", 'a();'],
    ['the semicolon that turns a directive off', "'use strict';\na();", ";'use strict';\na();"],
    ['a comma in place of the semicolon between two declarations', 'const a = 1;\nconst b = 2', 'const a = 1,\nconst b = 2'],
    ['the first statement of an empty file', '', 'a();'],
  ]))('%s: %s', async (path, _, before, after) => {
    expect(await valueOf(path, after)).not.toBe(await valueOf(path, before));
  });

  it('a type, in TypeScript', async () => {
    expect(await valueOf('code.ts', 'interface A { a: 1 }')).not.toBe(await valueOf('code.ts', 'interface A { a: 2 }'));
  });
});

describe('a file', () => {
  it.each(['src/code.ts', 'src/code.tsx', 'src/code.mjs'])('is found: %s', async (path) => {
    expect(await resolveFileIn(path, 'a();')).toEqual({ ok: true, fingerprint: expect.stringMatching(/^ts1:[0-9a-f]{64}$/) as string });
  });

  it.each(['src/data.json', 'src/View.vue', 'README'])('is refused in a language it does not read: %s', async (path) => {
    expect(await resolveFileIn(path, '{}')).toEqual({ ok: false, reason: 'cannot-be-read', problem: `${path} is not TypeScript, TSX or JavaScript` });
  });

  it.each([
    ['inside a function', 'function a() {}\nfunction b() { return <p>; }', 2, "JSX element 'p' has no corresponding closing tag."],
    ['inside an import', 'import { a from "a";\nfunction b() {}', 1, "',' expected."],
    ['at its end', 'function a() {}\n\nfunction (', 3, 'Identifier expected.'],
  ])('is refused with an error anywhere, in the words of the compiler: %s', async (_, code, line, words) => {
    expect(await resolveFileIn('src/code.tsx', code)).toEqual({
      ok: false,
      reason: 'cannot-be-read',
      problem: `src/code.tsx cannot be read: line ${String(line)}: ${words}`,
    });
  });

  it.each(['src/none.ts', 'src/Code.ts', 'src'])('is refused when it is not there: %s', async (path) => {
    await resolveFileIn('src/code.ts', 'a();');
    expect(await createAnchoring(repository).resolveFile(path)).toEqual({
      ok: false,
      reason: 'not-there',
      problem: `there is no file ${path} in the repository (write its path from the root, with the same capital letters)`,
    });
  });
});

// Stored fingerprints must not change: a difference here is never fixed by writing the new value (ADR-0023).
describe('the written-down value', () => {
  it.each([
    ['a file in TypeScript', 'code.ts', `#!/usr/bin/env node\n${file}export type { A } from "b";\ndeclare\nlet c: A;\nexport default a;;\n`, 'ts1:8f103e3d7fabae24d1ba8b491e082816a13734b25016b0b4360fd45c0809f525'],
    ['a file in JavaScript with markup', 'code.jsx', `'use strict';\n${file}export const View = () => <p>\n  a\n</p>;\n`, 'ts1:17abc8b6290359840b14c8c5ea9d038c6288fcf3ffe986e139ccf1f65d921408'],
    ['an empty file', 'code.ts', '', 'ts1:cbe5cfdf7c2118a9c3d78ef1d684f3afa089201352886449a06a6511cfef74a7'],
  ])('of %s', async (_, path, code, fingerprint) => {
    expect(await valueOf(path, code)).toBe(fingerprint);
  });
});
