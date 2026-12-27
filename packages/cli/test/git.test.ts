import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

const author = { CONTEXTDOC_ACTOR_NAME: 'Ada Lovelace' };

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

// An environment whose only folder on PATH is this one.
function withPath(folder: string, extra: Record<string, string>): Record<string, string | undefined> {
  // Windows spells the variable Path, so every spelling goes.
  const others = Object.entries(environmentWith(extra)).filter(([name]) => name.toUpperCase() !== 'PATH');
  return { ...Object.fromEntries(others), PATH: folder };
}

async function run(
  args: string[],
  env: Record<string, string | undefined> = environmentWith(author),
  cwd = workspace,
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    ...systemEnvironment(cwd, env),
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
      refused(
        'cannot read the current commit: this folder is not in a git repository. ' +
          'Run ctxdoc inside one that has at least one commit',
      ),
    );
  });

  it('says that the repository has no commits yet', async () => {
    git('init', '--quiet');

    expect(await run(addRule)).toEqual(
      refused(
        'cannot read the current commit: the git repository has no commits yet. ' +
          'Make the first commit, then run this again',
      ),
    );
  });

  it('says that git was not found, also when it is the author that is asked for', async () => {
    const empty = join(workspace, 'empty');
    await mkdir(empty);
    const notFound = refused('cannot read git: the git command was not found. Install git, or add it to PATH');

    expect(await run(addRule, withPath(empty, author))).toEqual(notFound);
    expect(await run(addRule, withPath(empty, {}))).toEqual(notFound);
  });

  it('says that git could not be started, also when it is the author that is asked for', async () => {
    git('init', '--quiet');
    const broken = join(workspace, 'broken');
    await mkdir(broken);
    // One byte is not a program. Windows looks for git.exe; the others find a git that is not executable.
    for (const name of ['git', 'git.exe']) {
      await writeFile(join(broken, name), 'x', { mode: 0o644 });
    }

    for (const env of [withPath(broken, author), withPath(broken, {})]) {
      const result = await run(addRule, env);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(
        /^ctxdoc: cannot read git: the git command could not be started \(spawn [^\n]+\)\. Check that git --version works, or install git again\n$/,
      );
    }
  });

  it('repeats what git says for any other reason', async () => {
    git('init', '--quiet');
    await writeFile(join(workspace, '.git', 'config'), '[[broken\n');
    const result = await run(addRule);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(
      /^ctxdoc: cannot read the current commit: git says "fatal: bad config line 1 [^\n]*"\. Run git status here to see all of it, and correct that first\n$/,
    );
  });

  it.each([
    ['Order_Pricing', 'must be a kebab-case slug of at most 64 characters'],
    ['con', 'must not be a name Windows reserves for a device'],
  ])('refuses an invalid capability id before it asks git for anything: %s', async (id, problem) => {
    const command = ['claim', 'add', id, ...addRule.slice(3)];
    const invalid = refused(`the capability is not valid\n  id: ${problem}`);

    expect(await run(command, environmentWith({}))).toEqual(invalid);
    git('init', '--quiet');
    expect(await run(command)).toEqual(invalid);
  });
});

describe('ctxdoc claim add, when git stops without a word', () => {
  // A program that starts on every system and does what each case says: Node itself, under the name of git.
  let folder: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'contextdoc-fake-git-'));
    await copyFile(process.execPath, join(folder, process.platform === 'win32' ? 'git.exe' : 'git'));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it.each([
    ['fails', 'process.exit(3)', /git ended with exit code 3 and said nothing/],
    ['fails with the exit code 1', 'process.exit(1)', /git ended with exit code 1 and said nothing/],
    // Windows has no signals: there, a killed program ends with exit code 1.
    ['is killed', "process.kill(process.pid, 'SIGKILL')", /git (was stopped by SIGKILL|ended with exit code 1) and said nothing/],
    ['succeeds', 'process.exit(0)', /git did not answer with a commit/],
  ])('says so when git %s', async (_case, script, reason) => {
    const preload = join(folder, 'preload.cjs');
    await writeFile(preload, script);
    const env = { ...withPath(folder, author), NODE_OPTIONS: `--require "${preload.replaceAll('\\', '/')}"` };
    const result = await run(addRule, env);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(reason);
    expect(result.stderr).toMatch(
      /^ctxdoc: cannot read the current commit: [^\n]+\. Check that git --version works, or install git again\n$/,
    );
    expect(await readdir(join(workspace, '.contextdoc'))).not.toContain('changes');
  });
});

describe('ctxdoc claim add, when git can be read', () => {
  it('records the current commit and the author of the git config', async () => {
    git('init', '--quiet');
    git('config', 'user.name', 'Grace Hopper');
    git('config', 'user.email', 'grace@example.com');
    git('commit', '--quiet', '--allow-empty', '-m', 'Start');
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

describe('ctxdoc link', () => {
  const code = 'export function invoice(): number {\n  return 1;\n}\n';
  const link = (id: string): string[] => ['link', id, 'src/invoice.ts#invoice'];

  it('refuses an invalid claim id before it asks git for anything', async () => {
    expect(await run(link('R1'), environmentWith({}))).toEqual(
      refused('R1 is not a claim id\n  must be clm- and 8 characters of lowercase Crockford base32'),
    );
  });

  it('says that the folder is not in a git repository', async () => {
    expect(await run(link('clm-00000001'))).toEqual(
      refused(
        'cannot read the root of the repository: this folder is not in a git repository. Run ctxdoc inside one',
      ),
    );
  });

  it('finds the code from the root of the real repository, from a folder inside it', async () => {
    git('init', '--quiet');
    git('-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'Start');
    await mkdir(join(workspace, 'src'));
    await writeFile(join(workspace, 'src', 'invoice.ts'), code);
    const id = /clm-[0-9a-z]{8}/.exec((await run(addRule)).stdout)?.[0] ?? '';

    expect(await run(link(id), environmentWith(author), join(workspace, 'src'))).toMatchObject({ code: 0, stderr: '' });
  });
});

describe('ctxdoc check', () => {
  it('says that the folder is not in a git repository, and asks for no commit', async () => {
    expect(await run(['check'])).toEqual(
      refused('cannot read the root of the repository: this folder is not in a git repository. Run ctxdoc inside one'),
    );
  });

  it('needs no commit', async () => {
    git('init', '--quiet');

    expect(await run(['check'])).toMatchObject({ code: 0, stderr: '' });
  });
});

describe('a repository that git cannot read', () => {
  const broken = '.git is there, and git cannot read it as a repository. Correct that first';
  beforeEach(async () => {
    git('init', '--quiet');
    await mkdir(join(workspace, 'src'));
    await writeFile(join(workspace, '.git', 'HEAD'), '');
  });

  it('is not said to be a folder with none', async () => {
    expect(await run(['check'])).toEqual(refused(`cannot read the root of the repository: ${broken}`));
    expect(await run(addRule)).toEqual(refused(`cannot read the current commit: ${broken}`));
  });

  it('is named as it is seen from where the person is', async () => {
    expect(await run(['check'], environmentWith({}), join(workspace, 'src'))).toEqual(refused(`cannot read the root of the repository: ../${broken}`));
  });

  it('is the one that the environment says, when it says one', async () => {
    const { code, stderr } = await run(['check'], environmentWith({ GIT_DIR: join(workspace, 'gone') }));
    expect(code).toBe(2);
    expect(stderr).not.toContain('.git is there');
  });
});

describe('what git says, with the paths as they are seen from where the person is', () => {
  const says = async (what: string, cwd = workspace): Promise<string> => {
    const bin = join(workspace, 'bin');
    await mkdir(join(workspace, 'a folder'), { recursive: true });
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'git'), `#!/bin/sh\ncat >&2 <<'END'\n${what}\nEND\nexit 128\n`, { mode: 0o755 });
    return /git says "(.*)"\. Run git status here/.exec((await run(['check'], withPath(`${bin}:/usr/bin:/bin`, {}), cwd)).stderr)?.[1] ?? '';
  };

  it.skipIf(process.platform === 'win32').each<[string, (at: string) => string, string]>([
    ['between quotes', (at) => `fatal: not a gitdir '${at}/.git'`, "fatal: not a gitdir '.git'"],
    ['with spaces', (at) => `fatal: unsafe repository ('${at}/a folder/.git' is owned by someone else)`, "fatal: unsafe repository ('a folder/.git' is owned by someone else)"],
    ['with no quotes', (at) => `fatal: bad config line 1 in file ${at}/a folder/config`, 'fatal: bad config line 1 in file a folder/config'],
    ['before a colon', (at) => `error: ${at}/.git/index: Permission denied`, 'error: .git/index: Permission denied'],
    ['two of them', (at) => `fatal: ${at}/one and "${at}/two"`, 'fatal: one and "two"'],
    ['none, and an address', () => 'fatal: https://example.com/a/b and a/b', 'fatal: https://example.com/a/b and a/b'],
  ])('%s', async (_, given, expected) => {
    expect(await says(given(workspace))).toBe(expected);
  });

  it.skipIf(process.platform === 'win32')('in a folder above', async () => {
    await mkdir(join(workspace, 'src'));
    expect(await says(`fatal: not a gitdir '${workspace}/.git'`, join(workspace, 'src'))).toBe("fatal: not a gitdir '../.git'");
  });
});
