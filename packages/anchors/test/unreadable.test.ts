import { describe, expect, it } from 'vitest';
import { createAnchoring } from '../src/index.js';
import { problemOf, repository, resolveFileIn, resolveIn, resolveSignatureIn } from './repository.js';

// ADR-0023: a file with a syntax error is refused whole, whatever the name, with the line and the
// words of the compiler.
const unreadable = (asked: string, line: number, words: string, path = 'src/code.ts'): string =>
  `${asked} in ${path} cannot be read: line ${String(line)}: ${words}`;

describe('a file with a syntax error is refused for every name', () => {
  const beside = 'export function C() { return 1; }\nclass D { m() {} }\n';

  it.each([
    ['in the name itself', 'export function E() {\n  const a = ;\n}', 4, 'Expression expected.'],
    ['in a decorator', '@Role(1 2) export class E {}', 3, "',' expected."],
    ['in an export list', 'export { C, 5 };', 3, 'Identifier expected.'],
    ['in an import', 'import x = require("a" b);', 3, "')' expected."],
    ['in a function that is cut off', 'export function (', 3, 'Identifier expected.'],
    ['in a class that is not closed', 'export class E {\n  m() { return 1;\n', 5, "'}' expected."],
    ['in the marks of an unfinished merge', '<<<<<<< HEAD\nlet a;\n=======\nlet b;\n>>>>>>> main', 3, 'Merge conflict marker encountered.'],
  ])('%s', async (_, code, line, words) => {
    for (const symbol of ['C', 'D.m', 'E', 'Gone']) {
      expect(await problemOf('src/code.ts', beside + code, symbol)).toBe(unreadable(symbol, line, words));
    }
  });

  it('naming the line where the error starts, when it takes several', async () => {
    expect(await problemOf('src/code.tsx', 'let a;\nconst C = <p\n  title="a"\n>;', 'C')).toBe(
      unreadable('C', 2, "JSX element 'p' has no corresponding closing tag.", 'src/code.tsx'),
    );
  });

  it('naming the first of two errors, wherever each one is found', async () => {
    // The first one is TypeScript, and is looked for apart from the ones of the language.
    expect(await problemOf('src/code.js', 'let a: number;\nlet b = ;', 'C')).toBe(
      unreadable('C', 1, 'Type annotations can only be used in TypeScript files.', 'src/code.js'),
    );
    expect(await problemOf('src/code.js', 'let b = ;\nlet a: number;', 'C')).toBe(unreadable('C', 1, 'Expression expected.', 'src/code.js'));
  });
});

describe('what other tools read and TypeScript does not is refused', () => {
  it.each([
    ['a type in a file of JavaScript', 'code.js', 'const C: number = 1;', 'Type annotations can only be used in TypeScript files.'],
    ['an octal number', 'code.js', 'const C = 010;', "Octal literals are not allowed. Use the syntax '0o10'."],
    ['#! after a byte order mark', 'code.js', '\ufeff#!/usr/bin/env node\nlet a;', "'#!' can only be used at the start of a file."],
    ['markup in a file that has none', 'code.ts', 'const C = <p>a b</p>;', "',' expected."],
  ])('%s', async (_, path, code, words) => {
    expect(await resolveFileIn(path, code)).toEqual({ ok: false, reason: 'cannot-be-read', problem: expect.stringContaining(`${path} cannot be read: line 1: `) as string });
    if (words !== "',' expected.") expect((await resolveFileIn(path, code) as { problem: string }).problem).toContain(words);
  });

  it.each(['code.js', 'code.ts', 'code.tsx'])('<!-- in %s, which starts a comment in an old script and is three signs here', async (path) => {
    expect(await resolveFileIn(path, 'let a;\na <!--b;')).toEqual({
      ok: false,
      reason: 'cannot-be-read',
      problem: `${path} cannot be read: line 2: "<!--" starts a comment in an old script and nowhere else: write a space after the "<"`,
    });
  });

  it.each(["a = '<!-- b';", '// <!-- b\na;', '/* <!-- */ a;', 'a = `<!-- ${b} <!--`;', 'a = /<!--b/;', 'a < !--b;'])(
    'but not when it is only text: %s',
    async (code) => {
      expect((await resolveFileIn('code.js', code)).ok).toBe(true);
    },
  );
});

// Every byte that is not UTF-8 would be read as the same mark, and a change from one to another would not be told.
describe('a file that is not UTF-8 is refused for everything in it', () => {
  const latin1 = (code: string): Buffer => Buffer.from(code, 'latin1');
  const words = 'the file is not UTF-8. Save it as UTF-8';
  const refused = (asked: string, line: number): object => ({ ok: false, reason: 'cannot-be-read', problem: `${asked} cannot be read: line ${String(line)}: ${words}` });

  it.each<[string, Buffer, number]>([
    ['Latin-1', latin1("export function h() { return 'd\xe9j\xe0'; }\n"), 1],
    ['Latin-1 in a comment', latin1('let a;\r\nlet b;\r// d\xe9j\xe0\nlet c;'), 3],
    ['a character cut in two', Buffer.from([...Buffer.from("let a;\n'"), 0xc3, 0x27]), 2],
    ['half of a pair', Buffer.from([0x27, 0xed, 0xa0, 0x80, 0x27]), 1],
    ['UTF-16 with its mark', Buffer.from('\ufefflet a;', 'utf16le'), 1],
  ])('%s', async (_, bytes, line) => {
    const path = 'code.test.ts';
    expect(await resolveFileIn(path, bytes)).toEqual(refused(path, line));
    const anchoring = createAnchoring(repository);
    expect(await anchoring.resolve({ path, symbol: 'h' })).toEqual(refused(`h in ${path}`, line));
    expect(await anchoring.resolveSignature({ path, symbol: 'h' })).toEqual(refused(`h in ${path}`, line));
    expect(await anchoring.resolveTest({ path, title: 'h' })).toEqual(refused(`"h" in ${path}`, line));
  });

  it('but one of another language is refused for that, and a value with other rules is not compared', async () => {
    expect(await resolveFileIn('data.json', latin1('\xe9'))).toEqual({ ok: false, reason: 'cannot-be-read', problem: 'data.json is not TypeScript, TSX or JavaScript' });
    await resolveFileIn('code.ts', latin1("'\xe9'"));
    expect(await createAnchoring(repository).resolveFile('code.ts', 'ts9')).toMatchObject({
      reason: 'cannot-be-compared',
      problem: expect.stringContaining('cannot be compared') as string,
    });
  });

  it('and the mark of a wrong byte is a character like any other when it is written in the file', async () => {
    const [one, other] = [await resolveFileIn('code.ts', "'\ufffd';"), await resolveFileIn('code.ts', "'\ufffd\ufffd';")];
    expect([one.ok, other.ok]).toEqual([true, true]);
    expect(other).not.toEqual(one);
  });
});

describe('a file nested too deep is refused, and the next one is read', () => {
  const nested = `export const C = ${'('.repeat(60_000)}1${')'.repeat(60_000)};`;
  const deep = (asked: string): object => ({ ok: false, reason: 'cannot-be-read', problem: `${asked} cannot be read: line 1: the code of the file is nested too deep` });

  it.each(['code.ts', 'code.js'])('%s', async (path) => {
    const code = 'export const C = (1 + 2) * 3;';
    const before = await resolveIn(path, code, 'C');
    expect(before.ok).toBe(true);
    expect(await resolveIn(path, nested, 'C')).toEqual(deep(`C in ${path}`));
    expect(await resolveSignatureIn(path, nested, 'C')).toEqual(deep(`C in ${path}`));
    expect(await resolveFileIn(path, nested)).toEqual(deep(path));
    expect(await resolveIn(path, code, 'C')).toEqual(before);
  });
});

// Valid code that the reader before this one could not read, or read as less than it is: after it,
// a declaration was lost, sometimes with no error, and a change in it was never told.
describe('a declaration after rare code is not lost', () => {
  const rare: [what: string, path: string, code: string][] = [
    ['a & and a /* in the text between tags', 'src/a.tsx', 'export const Note = () => <p>Q&A at /* the desk</p>;'],
    ['a & and a // in the text between tags', 'src/a.jsx', 'export const Note = () => <p>Q&A: src//*.js</p>;'],
    ['an entity with no end', 'src/a.tsx', 'export const Note = () => <p>&nbsp</p>;'],
    ['a & in an attribute', 'src/a.tsx', 'export const Note = () => <a href="?a=1&b=2" />;'],
    ['type arguments that a line break ends', 'src/c.ts', 'const a = x as typeof import("x")<D>'],
    ['an instantiation that a line break ends', 'src/c.ts', 'const a = g<string>'],
    ['an import type with brackets', 'src/c.ts', 'const a: import("a").B[] = [1];'],
    ['an import type with arguments', 'src/c.ts', 'const a: import("a").B<string> = make(1);'],
    ['a type parameter with in', 'src/c.ts', 'interface A<in T> { m(a: T): void }'],
    ['a name in an export that is a word of the language', 'src/c.js', 'const a = 1; export { a as null, a as void, a as catch };'],
  ];

  it.each(rare)('%s, in %s', async (_, path, code) => {
    const first = path.endsWith('s') || path.endsWith('.jsx') ? 'class Other {}' : 'export interface Price {}';
    const file = (body: string): string => `${first}\n${code}\nfunction Price() { return ${body}; }\n/* end */\n`;
    const before = await resolveIn(path, file('1'), 'Price');
    const after = await resolveIn(path, file('999'), 'Price');
    if (!before.ok || !after.ok) throw new Error(JSON.stringify([before, after]));
    expect(before.pieces).toContainEqual({ kind: 'function', line: 3 });
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it('nor when a type before it has its name, which is all that was tied', async () => {
    const files: [string, string, string][] = [
      ['src/a.tsx', 'Price', 'export interface Price {}\nexport const Note = () => <p>Q&A at /* the desk</p>;\nexport function Price() { return 1; }\n/* end */\n'],
      ['src/c.ts', 'G', 'export interface G {}\nconst a = x as typeof import("x")<D>\nfunction G() { return 1; }\n'],
    ];
    for (const [path, symbol, code] of files) {
      const before = await resolveIn(path, code, symbol);
      expect(before).toMatchObject({ ok: true, pieces: [{ kind: 'type', line: 1 }, { kind: 'function', line: 3 }] });
      const after = await resolveIn(path, code.replace('return 1', 'return 999'), symbol);
      expect(after).not.toEqual(before);
      expect(after.ok).toBe(true);
    }
  });
});
