import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createAnchoring } from '../src/index.js';
import { reader } from '../src/typescript/reader.js';
import { repository } from './repository.js';

const write = (name: string, code: string): Promise<void> => writeFile(join(repository, name), code);
const read = vi.spyOn(reader, 'read');

afterEach(() => {
  read.mockClear();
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
