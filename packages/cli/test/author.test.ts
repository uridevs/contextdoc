import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment } from '../src/index.js';

// Who is recorded as the author, with the real git, in a repository of its own.

let workspace: string;

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-author-')));
  git('init', '--quiet');
  git('config', 'user.name', 'Pedro Example');
  git('config', 'user.email', 'pedro@example.com');
  git('commit', '--quiet', '--allow-empty', '-m', 'Start');
  await mkdir(join(workspace, 'src'));
  await writeFile(join(workspace, 'src', 'pricing.ts'), 'export const BULK_QUANTITY = 5;\n');
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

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

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: workspace, env: environmentWith({}) });
}

async function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    ...systemEnvironment(workspace, environmentWith(env)),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

const addRule = [
  ...['claim', 'add', 'order-pricing', '--kind', 'rule', '--audience', 'both'],
  ...['--text', 'Amounts are rounded to the cent.', '--source', 'ticket:SHOP-14'],
];
const linkTo = (claim: string): string[] => ['link', claim, 'src/pricing.ts#BULK_QUANTITY'];

/** The lines of every file of the store, by the path of the file. */
async function storeLines(): Promise<Map<string, string[]>> {
  const folder = join(workspace, '.contextdoc');
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return new Map(
    await Promise.all(files.sort().map(async (file) => [file, (await readFile(file, 'utf8')).split('\n')] as const)),
  );
}

describe('in a new store', () => {
  beforeEach(async () => {
    expect((await run(['init'])).code).toBe(0);
    const added = await run(['capability', 'add', 'order-pricing', '--title', 'Order price', '--summary', 'Prices.']);
    expect(added.code).toBe(0);
  });

  it.each([
    ['git', {}, 'Pedro Example'],
    ['the variable', { CONTEXTDOC_ACTOR_NAME: 'Ana Example', CONTEXTDOC_ACTOR_EMAIL: 'ana@example.com' }, 'Ana Example'],
  ])('claim add and link store the name that %s has, and no e-mail', async (_where, env, name) => {
    const added = await run(addRule, env);
    expect(added).toMatchObject({ code: 0, stderr: '' });
    const claim = /clm-[0-9a-z]{8}/.exec(added.stdout)?.[0] ?? '';
    expect(await run(linkTo(claim), env)).toMatchObject({ code: 0, stderr: '' });

    const stored = [...(await storeLines()).values()].flat();
    // In the capability, and in the record of the claim twice; and in the record of the link.
    expect(stored.filter((line) => line.trim() === `name: ${name}`)).toHaveLength(4);
    expect(stored.filter((line) => line.includes('@') || line.includes('email'))).toEqual([]);
  });

  it.each([
    ['git', 'git config user.name', 'pedro@example.com'],
    ['git, inside a longer name', 'git config user.name', 'Pedro Example <pedro@example.com>'],
    ['the variable', 'CONTEXTDOC_ACTOR_NAME', 'pedro@example.com'],
    ['the variable, inside a longer name', 'CONTEXTDOC_ACTOR_NAME', 'Pedro Example <pedro@example.com>'],
  ])('claim add and link refuse an e-mail as the name in %s, and write nothing', async (_where, setting, value) => {
    const claim = /clm-[0-9a-z]{8}/.exec((await run(addRule)).stdout)?.[0] ?? '';
    const before = await storeLines();
    // With the variable, git has a good name, and it is not taken instead.
    if (setting !== 'CONTEXTDOC_ACTOR_NAME') git('config', 'user.name', value);
    const env: Record<string, string> = setting === 'CONTEXTDOC_ACTOR_NAME' ? { CONTEXTDOC_ACTOR_NAME: value } : {};

    for (const command of [addRule, linkTo(claim)]) {
      expect(await run(command, env)).toEqual({
        code: 2,
        stdout: '',
        stderr: `ctxdoc: ${setting} holds an e-mail, and only names are stored. Nothing was saved: set it to your name and surname\n`,
      });
    }
    expect(await storeLines()).toEqual(before);
  });
});
