import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Who reads the output may close it before the end, as head does. The real program, in a process of its
// own, with its pipes closed from here: no shell and no head, so that it is the same in every system.
// The tests run before the build, so the program is bundled here from its sources.

let folder: string;
let program: string;
let workspace: string;
let count = 0;

beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-closed-pipe-')));
  await build({
    configFile: false,
    logLevel: 'error',
    ssr: { noExternal: true, resolve: { conditions: ['@contextdoc/source', 'import', 'default'] } },
    build: {
      ssr: join(import.meta.dirname, '..', 'src', 'bin.ts'),
      outDir: join(folder, 'program'),
      // Only the commands that read code load the compiler, and none of these does.
      rolldownOptions: { external: ['typescript'], output: { entryFileNames: 'bin.mjs' } },
    },
  });
  program = join(folder, 'program', 'bin.mjs');
}, 60_000);

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

// Without the git of whoever runs the tests.
const env = (): Record<string, string | undefined> => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: join(folder, 'no-such-config'),
  GIT_CONFIG_NOSYSTEM: '1',
  CONTEXTDOC_ACTOR_NAME: 'Ada Lovelace',
});

beforeEach(async () => {
  count += 1;
  workspace = join(folder, `project-${String(count)}`);
  await mkdir(workspace);
  const git = (...args: string[]): unknown => execFileSync('git', args, { cwd: workspace, env: env() });
  git('init', '--quiet');
  git('-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'Start');
  expect(await run(['init'])).toMatchObject({ code: 0, stderr: '' });
  expect(await run(['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.'])).toMatchObject({ code: 0, stderr: '' });
}, 30_000);

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the program. An output that is closed is so long before the program can write in it. */
function run(args: string[], { closed = [], stdout: output = 'pipe' }: { closed?: ('stdout' | 'stderr')[]; stdout?: 'pipe' | number } = {}): Promise<Run> {
  const child = spawn(process.execPath, [program, ...args], { cwd: workspace, env: env(), stdio: ['ignore', output, 'pipe'] });
  const said = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'] as const) {
    if (closed.includes(name)) child[name]?.destroy();
    else child[name]?.on('data', (data: Buffer) => (said[name] += data.toString()));
  }
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, ...said });
    });
  });
}

const addRule = [
  ...['claim', 'add', 'billing', '--kind', 'rule', '--audience', 'both'],
  ...['--text', 'An invoice has a number.', '--source', 'ticket:SHOP-1'],
];

describe('a command whose reader closes the output', () => {
  it.each([
    ['the help', ['--help'], 0],
    ['one line', ['show'], 0],
    ['several lines', ['show', 'billing'], 0],
    ['JSON', ['show', '--json'], 0],
  ])('ends in silence, with the code that it has without a pipe: %s', async (_, args, code) => {
    expect(await run(args)).toMatchObject({ code, stderr: '' });
    expect(await run(args, { closed: ['stdout'] })).toEqual({ code, stdout: '', stderr: '' });
  });

  it('still ends with 1 when it finds problems', async () => {
    await writeFile(join(workspace, '.contextdoc', 'capabilities', 'orders.yaml'), 'id: orders\n');
    expect(await run(['lint'])).toMatchObject({ code: 1, stderr: '' });
    // A program that Node ends for an error also exits with 1, so what it says counts too.
    expect(await run(['lint'], { closed: ['stdout'] })).toEqual({ code: 1, stdout: '', stderr: '' });
  });

  it('finishes its change: the claim, its record, and nothing left behind', async () => {
    expect(await run(addRule, { closed: ['stdout'] })).toEqual({ code: 0, stdout: '', stderr: '' });

    const store = join(workspace, '.contextdoc');
    expect(await readFile(join(store, 'capabilities', 'billing.yaml'), 'utf8')).toContain('text: An invoice has a number.');
    expect(await readdir(join(store, 'changes'))).toHaveLength(1);
    expect(await readdir(store)).toEqual(['capabilities', 'changes', 'contextdoc.yaml']);
    expect(await readdir(join(store, 'capabilities'))).toEqual(['billing.yaml']);
  });

  it('keeps its code when what is closed is where the errors go', async () => {
    for (const args of [['show', 'no-such-capability'], ['no-such-command']]) {
      expect(await run(args)).toMatchObject({ code: 2, stdout: '' });
      expect(await run(args, { closed: ['stderr'] })).toEqual({ code: 2, stdout: '', stderr: '' });
      expect(await run(args, { closed: ['stdout', 'stderr'] })).toEqual({ code: 2, stdout: '', stderr: '' });
    }
  });
});

// Linux has a file that is always full.
it.skipIf(!existsSync('/dev/full'))('any other error of the output is still said', async () => {
  const full = openSync('/dev/full', 'w');
  try {
    const { code, stderr } = await run(['--help'], { stdout: full });
    expect(code).not.toBe(0);
    expect(stderr).toContain('ENOSPC');
  } finally {
    closeSync(full);
  }
});
