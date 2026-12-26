import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { readSource } from '../src/files.js';
import { createAnchoring } from '../src/index.js';
import { reader } from '../src/typescript/reader.js';
import { repository } from './repository.js';

vi.mock('../src/files.js', { spy: true });

const write = (name: string, code: string): Promise<void> => writeFile(join(repository, name), code);
const read = vi.spyOn(reader, 'read');

afterEach(() => {
  read.mockClear();
  vi.mocked(readSource).mockClear();
});

// A store of 1,000 claims asks for the same file many times, and to cut it is what takes long.
it('cuts a file once while the same one is asked for, whatever is asked of it', async () => {
  await write('a.ts', "export function a(b: number) { return b; }\nexport const c = 1;\nit('works', () => { a(1); });\n");
  const all = async (anchoring = createAnchoring(repository)): Promise<object[]> => [
    await anchoring.resolve({ path: 'a.ts', symbol: 'a' }),
    await anchoring.resolveSignature({ path: 'a.ts', symbol: 'a' }),
    await anchoring.resolveFile('a.ts'),
    await anchoring.resolveTest({ path: 'a.ts', title: 'works' }),
    await anchoring.resolve({ path: 'a.ts', symbol: 'c' }),
    await anchoring.resolve({ path: 'a.ts', symbol: 'none' }),
  ];
  const together = await all();
  expect(read).toHaveBeenCalledTimes(1);

  const alone: object[] = [];
  for (const index of together.keys()) alone.push((await all(createAnchoring(repository)))[index] ?? {});
  expect(together).toEqual(alone);
  expect(together.map((one) => 'ok' in one && one.ok)).toEqual([true, true, true, true, true, false]);
});

// Each time that it is read opens it and keeps one more copy of its text, and the system lets only so many be open.
it('reads a file once for all that is asked of it at the same time, and again for what is asked later', async () => {
  const functions = Array.from({ length: 300 }, (_, index) => `f${String(index)}`);
  await write('a.ts', functions.map((name) => `export function ${name}() { return '${name}'; }\n`).join(''));
  await write('b.ts', 'export const b = 1;\n');
  const anchoring = createAnchoring(repository);
  const all = (): Promise<object[]> => Promise.all([
    ...functions.map((symbol) => anchoring.resolve({ path: 'a.ts', symbol })),
    anchoring.resolveFile('a.ts'),
    anchoring.resolveTest({ path: 'a.ts', title: 'none' }),
    anchoring.resolve({ path: 'b.ts', symbol: 'b' }),
    anchoring.resolve({ path: 'none.ts', symbol: 'b' }),
    anchoring.resolve({ path: 'none.ts', symbol: 'c' }),
  ]);
  const first = await all();
  expect(vi.mocked(readSource).mock.calls.map(([, path]) => path)).toEqual(['a.ts', 'b.ts', 'none.ts']);
  expect(first.map((one) => 'ok' in one && one.ok)).toEqual([...functions.map(() => true), true, false, true, false, false]);

  await write('a.ts', functions.map((name) => `export function ${name}() { return '${name === 'f299' ? 'other' : name}'; }\n`).join(''));
  const second = await all();
  expect(readSource).toHaveBeenCalledTimes(6);
  expect(second.flatMap((one, index) => (JSON.stringify(one) === JSON.stringify(first[index]) ? [] : [index]))).toEqual([299, 300]);
});

it('cuts a file that has an error once too, and names what each one asked for', async () => {
  const anchoring = createAnchoring(repository);
  const both = (): Promise<object[]> => Promise.all([anchoring.resolve({ path: 'a.ts', symbol: 'a' }), anchoring.resolveFile('a.ts')]);
  await write('a.ts', 'export const a = 1;\nfunction (\n');
  const answers = [...(await both()), ...(await both())];
  expect(read).toHaveBeenCalledTimes(1);
  const [a, file] = ['a in a.ts', 'a.ts'].map((asked) => ({ ok: false, reason: 'cannot-be-read', problem: expect.stringMatching(`^${asked} cannot be read: line 2: `) as string }));
  expect(answers).toEqual([a, file, a, file]);
  await write('a.ts', 'export const a = 1;\n');
  expect(await both()).toMatchObject([{ ok: true }, { ok: true }]);
});

// The stack ends while it is read, and that takes long.
it('cuts a file that is nested too deep once too, and names what each one asked for', async () => {
  const anchoring = createAnchoring(repository);
  await write('a.ts', `export const a = ${'['.repeat(60_000)}${']'.repeat(60_000)};\n`);
  const both = (): Promise<object[]> => Promise.all([anchoring.resolve({ path: 'a.ts', symbol: 'a' }), anchoring.resolveFile('a.ts')]);
  const answers = [...(await both()), ...(await both())];
  expect(read).toHaveBeenCalledTimes(1);
  const [a, file] = ['a in a.ts', 'a.ts'].map((asked) => ({ ok: false, reason: 'cannot-be-read', problem: `${asked} cannot be read: line 1: the code of the file is nested too deep` }));
  expect(answers).toEqual([a, file, a, file]);
  await write('a.ts', 'export const a = 1;\n');
  expect(await both()).toMatchObject([{ ok: true }, { ok: true }]);
});

it('says to each one that asks that the file cannot be read, and reads it when it can', async () => {
  await write('a.ts', 'export const a = 1;\n');
  const anchoring = createAnchoring(repository);
  const both = (): Promise<PromiseSettledResult<object>[]> =>
    Promise.allSettled([anchoring.resolve({ path: 'a.ts', symbol: 'a' }), anchoring.resolveFile('a.ts')]);
  vi.mocked(readSource).mockRejectedValueOnce(new Error('EACCES'));
  expect(await both()).toMatchObject([{ reason: { message: 'EACCES' } }, { reason: { message: 'EACCES' } }]);
  expect(await both()).toMatchObject([{ value: { ok: true } }, { value: { ok: true } }]);
});

it('never gives what a file said before', async () => {
  const anchoring = createAnchoring(repository);
  const now = (path = 'a.ts'): Promise<object> => anchoring.resolve({ path, symbol: 'a' });
  await write('a.ts', 'export const a = 1;\n');
  const first = await now();
  await write('a.ts', 'export const a = 2;\n');
  const second = await now();
  expect(second).toMatchObject({ ok: true });
  expect(second).not.toEqual(first);

  await write('a.ts', 'export const a = ;\n');
  expect(await now()).toMatchObject({ ok: false, reason: 'cannot-be-read' });
  await write('a.ts', 'export const a = 1;\n');
  expect(await now()).toEqual(first);
});

it('does not take one file for another with the same text, which can be read in another way', async () => {
  const anchoring = createAnchoring(repository);
  await write('a.ts', 'export const a = <string>b;\n');
  expect(await anchoring.resolve({ path: 'a.ts', symbol: 'a' })).toMatchObject({ ok: true });
  await rename(join(repository, 'a.ts'), join(repository, 'a.tsx'));
  expect(await anchoring.resolve({ path: 'a.tsx', symbol: 'a' })).toMatchObject({ ok: false, reason: 'cannot-be-read' });
});
