import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { encodeId } from '@contextdoc/core';
import { runCli, type CliEnvironment } from '../src/index.js';

const loads = vi.hoisted(() => ({ count: 0 }));

vi.mock('typescript', async (importOriginal) => {
  loads.count += 1;
  return importOriginal();
});

let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'contextdoc-compiler-'));
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

let counter = 0;

async function run(...args: string[]): Promise<number> {
  const silent = (): void => undefined;
  const environment: CliEnvironment = {
    cwd: folder,
    env: {},
    stdout: silent,
    stderr: silent,
    clock: { now: () => new Date('2026-12-17T10:00:00Z') },
    ids: {
      next: (prefix) => {
        counter += 1;
        return encodeId(prefix, [0, 0, 0, 0, counter]);
      },
    },
    git: {
      config: () => Promise.resolve('Ada Lovelace'),
      head: () => Promise.resolve('0123456789abcdef0123456789abcdef01234567'),
      root: () => Promise.resolve(folder),
      history: () => ({ of: () => Promise.resolve(undefined), elsewhere: () => Promise.resolve([]) }),
      past: { versionsOf: () => { throw new Error('no command looks for the code of before'); }, now: () => 0 },
    },
  };
  return runCli(args, environment);
}

// ADR-0023: it takes longer to load than all the rest of the tool.
it('is loaded only by the commands that read code', async () => {
  await writeFile(join(folder, 'code.ts'), 'export function price() {}\n');
  const codes = [
    await run('--help'),
    await run('init'),
    await run('capability', 'add', 'prices', '--title', 'Prices', '--summary', 'What is paid.'),
    await run('claim', 'add', 'prices', '--kind', 'rule', '--audience', 'both', '--text', 'It is free.', '--source', 'ticket:SHOP-1'),
    await run('show', 'prices'),
    await run('render'),
    await run('lint'),
  ];
  expect(codes).toEqual([0, 0, 0, 0, 0, 0, 0]);
  expect(loads.count).toBe(0);

  expect(await run('link', 'clm-00000002', 'code.ts#price')).toBe(0);
  expect(await run('check')).toBe(0);
  expect(loads.count).toBe(1);
});
