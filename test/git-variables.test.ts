import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Inside a git hook or git rebase --exec, git gives its GIT_* variables to what it runs. A test that
// got them would write in the repository of whoever runs the tests. vitest.config.ts takes them out,
// and vitest only reads the configuration of the folder it is run from: so each package has to have one.
// The settings of git of that computer do not reach a test either, nor the variables of the tool: with them, a test that needs
// a name in git and does not say so passes where there is one, and fails where there is none, as in the CI.
// The only setting that is left is the one that keeps git from going on in the background after a commit.

const repository = join(import.meta.dirname, '..');
const packages = ['packages', 'fixtures'].flatMap((folder) =>
  readdirSync(join(repository, folder))
    .map((name) => `${folder}/${name}`)
    .filter((path) => existsSync(join(repository, path, 'package.json'))),
);

// Starts vitest as its command does, runs no test, and says what a test would get.
const start = `
  import { execFile } from 'node:child_process';
  import { promisify } from 'node:util';
  const { createVitest } = await import(process.argv[1]);
  const vitest = await createVitest('test', { watch: false });
  const left = Object.keys(process.env).filter((name) => /^(GIT|CONTEXTDOC)_/i.test(name)).sort();
  const settings = await promisify(execFile)('git', ['config', '--list'], { cwd: process.argv[2] });
  await vitest.close();
  console.log(JSON.stringify({ left, settings: settings.stdout }));
`;

let home: string;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'contextdoc-home-'));
  await writeFile(join(home, '.gitconfig'), '[user]\n\tname = Whoever runs them\n');
});
afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('the git variables and settings of whoever runs the tests', () => {
  it.concurrent.each(['.', ...packages])('do not reach a test when vitest is run from %s', { timeout: 60_000 }, async (folder) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', start, import.meta.resolve('vitest/node'), home], {
      cwd: join(repository, folder),
      // To a folder that is not there: should something use them, it writes nowhere.
      env: { ...process.env, GIT_DIR: join(repository, 'none', '.git'), GIT_AUTHOR_NAME: 'Whoever runs them', CONTEXTDOC_ACTOR_NAME: 'Whoever runs them', HOME: home, USERPROFILE: home },
    });
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? '')).toEqual({
      left: ['GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_VALUE_0'],
      settings: 'maintenance.auto=false\n',
    });
  });
});
