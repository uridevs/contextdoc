import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment } from '../src/index.js';

// The real git, read through the real environment, in a folder of its own.

let workspace: string;

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-git-')));
  expect((await run(['init'])).code).toBe(0);
  expect((await run(['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.'])).code).toBe(0);
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

const author = { CONTEXTDOC_ACTOR_NAME: 'Ada Lovelace', CONTEXTDOC_ACTOR_EMAIL: 'ada@example.com' };

// Without the git of whoever runs the tests: no global settings, and no repository above.
function environmentWith(extra: Record<string, string>): Record<string, string | undefined> {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(workspace, 'no-such-config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: tmpdir(),
    ...extra,
  };
}

async function run(
  args: string[],
  env: Record<string, string | undefined> = environmentWith(author),
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    ...systemEnvironment(workspace, env),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: workspace, env: environmentWith({}), encoding: 'utf8' }).trim();
}

const addRule = [
  ...['claim', 'add', 'billing', '--kind', 'rule', '--audience', 'both'],
  ...['--text', 'An invoice has a number.', '--source', 'ticket:SHOP-1'],
];

const refused = (message: string): object => ({ code: 2, stdout: '', stderr: `ctxdoc: ${message}\n` });

describe('ctxdoc claim add, when git cannot be read', () => {
  afterEach(async () => {
    expect(await readdir(join(workspace, '.contextdoc'))).not.toContain('changes');
  });

  it('says that the folder is not in a git repository', async () => {
    expect(await run(addRule)).toEqual(
      refused('cannot read the current commit: this folder is not in a git repository'),
    );
  });

  it('says that the repository has no commits yet', async () => {
    git('init', '--quiet');

    expect(await run(addRule)).toEqual(
      refused('cannot read the current commit: the git repository has no commits yet'),
    );
  });

  it('says that git was not found, also when it is the author that is asked for', async () => {
    const empty = join(workspace, 'empty');
    await mkdir(empty);
    // Windows spells the variable Path, so every spelling goes.
    const noGit = (extra: Record<string, string>): Record<string, string | undefined> => ({
      ...Object.fromEntries(Object.entries(environmentWith(extra)).filter(([name]) => name.toUpperCase() !== 'PATH')),
      PATH: empty,
    });
    const notFound = refused('cannot read git: the git command was not found. Install git, or add it to PATH');

    expect(await run(addRule, noGit(author))).toEqual(notFound);
    expect(await run(addRule, noGit({}))).toEqual(notFound);
  });

  it('repeats what git says for any other reason', async () => {
    git('init', '--quiet');
    await writeFile(join(workspace, '.git', 'config'), '[[broken\n');
    const result = await run(addRule);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^ctxdoc: cannot read the current commit: git says "fatal: bad config line 1 .*"\n$/);
  });
});

describe('ctxdoc claim add, when git can be read', () => {
  it('records the current commit and the author of the git config', async () => {
    git('init', '--quiet');
    git('config', 'user.name', 'Grace Hopper');
    git('-c', 'user.email=grace@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'Start');
    const result = await run(addRule, environmentWith({}));

    expect(result).toMatchObject({ code: 0, stderr: '' });
    const capability = await readFile(join(workspace, '.contextdoc', 'capabilities', 'billing.yaml'), 'utf8');
    expect(capability).toContain(`atCommit: ${git('rev-parse', 'HEAD')}\n`);
    expect(capability).toContain('name: Grace Hopper\n      recordedAt:');
  });

  it('asks for a name when git has none', async () => {
    git('init', '--quiet');

    expect(await run(addRule, environmentWith({}))).toEqual(
      refused('no name to record you as the author: set git config user.name, or CONTEXTDOC_ACTOR_NAME'),
    );
    expect(await readdir(join(workspace, '.contextdoc'))).not.toContain('changes');
  });
});
