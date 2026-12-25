import { describe, expect, it } from 'vitest';
import { createTreeSitterAnchoring } from '../src/index.js';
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
    ['the first statement of an empty file', '', 'a();'],
  ]))('%s: %s', async (path, _, before, after) => {
    expect(await valueOf(path, after)).not.toBe(await valueOf(path, before));
  });

  it('a type, in TypeScript', async () => {
    expect(await valueOf('code.ts', 'interface A { a: 1 }')).not.toBe(await valueOf('code.ts', 'interface A { a: 2 }'));
  });
});

describe('a file', () => {
  it.each([['src/code.ts', 'typescript'], ['src/code.tsx', 'tsx'], ['src/code.mjs', 'javascript']])('is found with its language: %s', async (path, lang) => {
    expect(await resolveFileIn(path, 'a();')).toEqual({ ok: true, fingerprint: expect.stringMatching(/^v1:[0-9a-f]{64}$/) as string, lang });
  });

  it.each(['src/data.json', 'src/View.vue', 'README'])('is refused in a language it does not read: %s', async (path) => {
    expect(await resolveFileIn(path, '{}')).toEqual({ ok: false, problem: `${path} is not TypeScript, TSX or JavaScript` });
  });

  it.each([
    ['inside a function', 'function a() {}\nfunction b() { return <p>R&D</p>; }', 2, '; between tags and in attributes, write & as &amp;'],
    ['inside an import (not valid code)', 'import { a from "a";\nfunction b() {}', 1, ''],
    ['at its end (not valid code)', 'function a() {}\n\nfunction (', 3, ''],
  ])('is refused with an error anywhere: %s', async (_, code, line, advice) => {
    expect(await resolveFileIn('src/code.tsx', code)).toEqual({
      ok: false,
      problem: `src/code.tsx cannot be read: line ${String(line)} has a syntax error, or valid code that this version does not know${advice}`,
    });
  });

  it.each(['src/none.ts', 'src/Code.ts', 'src'])('is refused when it is not there: %s', async (path) => {
    await resolveFileIn('src/code.ts', 'a();');
    expect(await createTreeSitterAnchoring(repository).resolveFile(path)).toEqual({
      ok: false,
      problem: `there is no file ${path} in the repository (write its path from the root, with the same capital letters)`,
    });
  });
});

// Stored fingerprints must not change: a difference here is never fixed by writing the new value (ADR-0019).
describe('the written-down value', () => {
  it.each([
    ['a file in TypeScript', 'code.ts', `#!/usr/bin/env node\n${file}export type { A } from "b";\ndeclare\nlet c: A;\nexport default a;;\n`, 'v1:a0480ff3f42df017adb85367b6de3b3f570d618be8f0a4487a62b0930b083608'],
    ['a file in JavaScript with markup', 'code.jsx', `'use strict';\n${file}export const View = () => <p>\n  a\n</p>;\n`, 'v1:a724b5b2c9fe36f38f812b89be90741b7d67210af89951ddf5ca5402b7942bd6'],
    ['an empty file', 'code.ts', '', 'v1:a2027b38d4997b496be2fd179e52489905b5d97c04ae27a8059f0535d592f607'],
  ])('of %s', async (_, path, code, fingerprint) => {
    expect(await valueOf(path, code)).toBe(fingerprint);
  });
});
