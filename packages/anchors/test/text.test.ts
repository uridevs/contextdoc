import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAnchoring } from '../src/index.js';
import { repository } from './repository.js';

// The text that a person has to see before answering for a claim (ADR-0024). The code here is never run.

async function write(path: string, text: string): Promise<void> {
  await mkdir(join(repository, 'src'), { recursive: true });
  await writeFile(join(repository, path), text);
}

const lines = (...all: string[]): string => `${all.join('\n')}\n`;

describe('the text of a name', () => {
  const code = lines(
    '// The price.',
    'export const LIMIT = 5; // copies',
    '',
    '/** Adds. */',
    'export function add(a: number, b: number): number {',
    '\t// by hand',
    '',
    '  return a + b;',
    '}',
    'export class Cart {',
    '  add(): void {}',
    '}',
  );

  it('is all of its lines, with its comments, its tabs and its blank lines, and none of the others', async () => {
    await write('src/a.ts', code);
    const text = createAnchoring(repository);
    expect(await text.textOf('src/a.ts', 'add')).toMatchObject({
      ok: true,
      passages: [{ line: 5, text: 'export function add(a: number, b: number): number {\n\t// by hand\n\n  return a + b;\n}' }],
    });
    expect(await text.textOf('src/a.ts', 'LIMIT')).toMatchObject({ ok: true, passages: [{ line: 2, text: 'export const LIMIT = 5; // copies' }] });
    expect(await text.textOf('src/a.ts', 'Cart.add')).toMatchObject({ ok: true, passages: [{ line: 11, text: '  add(): void {}' }] });
  });

  it('is each of its parts when it is declared in several', async () => {
    await write('src/a.ts', lines('export interface A { a: 1 }', 'const other = 1;', 'export interface A { b: 2 }', 'export interface A { c: 3 }'));
    expect(await createAnchoring(repository).textOf('src/a.ts', 'A')).toMatchObject({
      ok: true,
      passages: [{ line: 1, text: 'export interface A { a: 1 }' }, { line: 3, text: 'export interface A { b: 2 }\nexport interface A { c: 3 }' }],
    });
  });

  it('has the line breaks of Windows as the others, and keeps a lone carriage return, with all that comes after it', async () => {
    await write('src/a.ts', 'export function a() {\r\n  // fine\r  steal();\r\n}\r\n');
    expect(await createAnchoring(repository).textOf('src/a.ts', 'a')).toMatchObject({
      ok: true,
      passages: [{ line: 1, text: 'export function a() {\n  // fine\r  steal();\n}' }],
    });
    // Seen from the piece before it, what is after the lone one is on the same line.
    await write('src/a.ts', 'export const a = 1; // fine\rsteal();\nexport const b = 2;\n');
    expect(await createAnchoring(repository).textOf('src/a.ts', 'a')).toMatchObject({ ok: true, passages: [{ line: 1, text: 'export const a = 1; // fine\rsteal();' }] });
  });

  it('is the whole file when no name is given', async () => {
    await write('src/a.ts', code);
    expect(await createAnchoring(repository).textOf('src/a.ts')).toMatchObject({ ok: true, passages: [{ line: 1, text: code.trimEnd() }] });
  });

  it('is not given when the name is not there or the file cannot be read, with the same reason as its value', async () => {
    const all = createAnchoring(repository);
    await write('src/a.ts', code);
    for (const [path, symbol] of [['src/a.ts', 'none'], ['src/none.ts', 'add']] as const) {
      expect(await all.textOf(path, symbol)).toEqual(await all.resolve({ path, symbol }));
      expect(await all.textOf(path, symbol)).toMatchObject({ ok: false, reason: 'not-there' });
    }
    await write('src/a.ts', 'export function add( {\n');
    expect(await all.textOf('src/a.ts', 'add')).toEqual(await all.resolve({ path: 'src/a.ts', symbol: 'add' }));
  });
});

describe('the text of a test', () => {
  const code = lines(
    "import { add } from './a.js';",
    '',
    'const two = 2;',
    "describe('sums', () => {",
    '  beforeEach(() => { reset(); });',
    '',
    "  it('adds', () => {",
    '    // two and two',
    '    expect(add(two, two)).toBe(4);',
    '  });',
    '',
    "  it('is another', () => {",
    '    expect(add(1, 1)).toBe(2);',
    '  });',
    '',
    '});',
    '',
    "it('is far', () => { add(9, 9); });",
    'function reset() {}',
  );

  it('is all that counts of its file: what is around it, without the other tests', async () => {
    await write('src/a.test.ts', code);
    expect(await createAnchoring(repository).textOfTest('src/a.test.ts', 'adds')).toMatchObject({
      ok: true,
      passages: [
        { line: 1, text: code.split('\n').slice(0, 10).join('\n') },
        { line: 16, text: '});' },
        { line: 19, text: 'function reset() {}' },
      ],
    });
  });

  it('has the whole line when another test shares it with something that counts', async () => {
    await write('src/a.test.ts', lines("it('b', () => { add(1); }); const two = 2;", "it('a', () => { add(two); });"));
    expect(await createAnchoring(repository).textOfTest('src/a.test.ts', 'a')).toMatchObject({
      ok: true,
      passages: [{ line: 1, text: "it('b', () => { add(1); }); const two = 2;\nit('a', () => { add(two); });" }],
    });
  });

  it('is not given when the test is not there', async () => {
    await write('src/a.test.ts', code);
    expect(await createAnchoring(repository).textOfTest('src/a.test.ts', 'none')).toMatchObject({ ok: false, reason: 'not-there' });
  });

  // What decides the value has to be on the screen: a change that is in no passage must not change the value.
  it('has in it every line whose change gives the test another value', async () => {
    const all = createAnchoring(repository);
    const target = { path: 'src/a.test.ts', title: 'adds' };
    const rows = code.trimEnd().split('\n');
    await write(target.path, code);
    const [before, shown] = [await all.resolveTest(target), await all.textOfTest(target.path, target.title)];
    if (!before.ok || !shown.ok) throw new Error('the test is there');
    const seen = new Set(shown.passages.flatMap(({ line, text }) => text.split('\n').map((_, index) => line + index)));
    let hidden = 0;
    for (const [index, row] of rows.entries()) {
      const changed = row.replace(/\d|reset|two/, (word) => (/\d/.test(word) ? '7' : `${word}s`));
      if (changed === row) continue;
      await write(target.path, lines(...rows.with(index, changed)));
      const now = await all.resolveTest(target);
      if (seen.has(index + 1)) continue;
      hidden += 1;
      expect(now, row).toMatchObject({ ok: true, fingerprint: before.fingerprint });
    }
    expect(hidden).toBe(2);
  });
});
