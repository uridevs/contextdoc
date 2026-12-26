import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

// Inside a git hook or git rebase --exec, git gives its GIT_* variables to what it runs. A test that
// got them would write in the repository of whoever runs the tests. vitest.config.ts takes them out,
// and vitest only reads the configuration of the folder it is run from: so each package has to have one.

const repository = join(import.meta.dirname, '..');
const packages = ['packages', 'fixtures'].flatMap((folder) =>
  readdirSync(join(repository, folder))
    .map((name) => `${folder}/${name}`)
    .filter((path) => existsSync(join(repository, path, 'package.json'))),
);

// Starts vitest as its command does, runs no test, and says what a test would get.
const start = `
  const { createVitest } = await import(process.argv[1]);
  const vitest = await createVitest('test', { watch: false });
  const left = Object.keys(process.env).filter((name) => /^GIT_/i.test(name));
  await vitest.close();
  console.log('left: ' + left.join(' '));
`;

describe('the git variables of whoever runs the tests', () => {
  it.concurrent.each(['.', ...packages])('do not reach a test when vitest is run from %s', { timeout: 60_000 }, async (folder) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', start, import.meta.resolve('vitest/node')], {
      cwd: join(repository, folder),
      // To a folder that is not there: should something use them, it writes nowhere.
      env: { ...process.env, GIT_DIR: join(repository, 'none', '.git'), GIT_AUTHOR_NAME: 'Whoever runs them' },
    });
    expect(stdout.trim().split('\n').at(-1)).toBe('left:');
  });
});
