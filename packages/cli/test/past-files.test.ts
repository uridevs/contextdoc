import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandError, searchLimit, type SearchLimit } from '@contextdoc/core';
import { systemEnvironment } from '../src/index.js';
import { fileUrlOf } from './own-repository.js';

// What the real git has of a file, in repositories of their own.

let folder: string;
/** The root of the repository that is asked. */
let root: string;

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-past-')));
  root = join(folder, 'repository');
  await mkdir(root);
  git('init', '--quiet', '--initial-branch=main');
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

// Without the settings of whoever runs the tests, and each commit a minute after the one before.
let minutes = 0;
function environmentWith(extra: Record<string, string> = {}): Record<string, string | undefined> {
  minutes += 1;
  const date = new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString();
  return {
    ...process.env,
    ...{ GIT_CONFIG_GLOBAL: join(folder, 'no-such-config'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: folder },
    ...{ GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_AUTHOR_DATE: date },
    ...{ GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.com', GIT_COMMITTER_DATE: date },
    ...extra,
  };
}
function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, env: environmentWith(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
async function write(path: string, text: string | Buffer): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}
const codeOf = (value: string): string => `let a = '${value}';\n`;
async function commit(path: string, ...values: readonly string[]): Promise<void> {
  for (const value of values) {
    await write(path, codeOf(value));
    git('add', '--all');
    git('commit', '--quiet', '--message', value.slice(0, 20));
  }
}

/** The value of each version, the newest first, or why there is one that is not read. */
async function versions(path: string, { limit = searchLimit, cwd = root, env = {} }: { limit?: SearchLimit; cwd?: string; env?: Record<string, string> } = {}): Promise<string[]> {
  const found: string[] = [];
  for await (const version of systemEnvironment(cwd, environmentWith(env)).git.past.versionsOf(path, limit)) {
    if ('gap' in version) {
      found.push(version.gap);
      continue;
    }
    const text = await version.code.textOf(path);
    found.push(text.ok ? text.passages.map((passage) => passage.text).join('\n').replace(/^let a = '([^]*)';$/, '$1') : text.problem);
  }
  return found;
}
const path = 'src/code.ts';

let programs = 0;
/** What makes a command of git do something else: a program that is found first, and runs the real one for the rest. */
async function withGitThat(command: string, does: (real: string) => string): Promise<Record<string, string>> {
  programs += 1;
  const program = join(folder, `bin-${String(programs)}`, 'git');
  await mkdir(dirname(program));
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  await writeFile(program, `#!/bin/sh\ncase " $* " in *" ${command} "*) ${does(`'${real}' "$@"`)};; esac\nexec '${real}' "$@"\n`);
  await chmod(program, 0o755);
  return { PATH: `${dirname(program)}:${process.env['PATH'] ?? ''}` };
}
/** Every one that is run to read the versions. */
const everyCommand = ['rev-parse', 'ls-files', 'rev-list', 'diff-tree', 'cat-file --batch-check', 'cat-file --batch'];

describe('the versions of a file', { timeout: 20_000 }, () => {
  it('go from the newest to the oldest, each content once, and first the one that git add left', async () => {
    await commit(path, 'one', 'two', 'one', 'three');
    await write(path, codeOf('added'));
    git('add', path);
    await write(path, codeOf('not added'));

    expect(await versions(path)).toEqual(['added', 'three', 'one', 'two']);
  });

  it('are none of a file that git does not have, with or without commits', async () => {
    await write(path, codeOf('one'));
    expect(await versions(path)).toEqual([]);
    await commit('src/other.ts', 'other');
    git('rm', '--quiet', '--cached', path);
    git('commit', '--quiet', '--amend', '--message', 'other');
    git('reflog', 'expire', '--expire=now', '--all');
    expect(await versions(path)).toEqual([]);
  });

  it('are also those from before it was deleted, or had another name, under the name of then', async () => {
    await commit(path, 'one', 'two');
    await rename(join(root, path), join(root, 'src/renamed.ts'));
    git('add', '--all');
    git('commit', '--quiet', '--message', 'rename');

    expect(await versions(path)).toEqual(['two', 'one']);
    expect(await versions('src/renamed.ts')).toEqual(['two']);
  });

  it('are also those of another branch, of what was joined, of a stash and of what was undone', async () => {
    await commit(path, 'one');
    git('switch', '--quiet', '--create', 'other');
    await commit(path, 'of the branch');
    git('switch', '--quiet', 'main');
    await commit(path, 'two');
    expect(await versions(path)).toEqual(['two', 'of the branch', 'one']);

    git('merge', '--quiet', '--strategy=ours', '--no-edit', 'other');
    git('branch', '--quiet', '--delete', '--force', 'other');
    git('reflog', 'expire', '--expire=now', '--all');
    expect(await versions(path)).toEqual(['two', 'of the branch', 'one']);

    await commit(path, 'undone');
    git('reset', '--quiet', '--hard', 'HEAD~1');
    await write(path, codeOf('in a stash'));
    git('stash');
    // The last one of the branch is the one that git add left too.
    expect(await versions(path)).toEqual(['two', 'in a stash', 'undone', 'of the branch', 'one']);
  });

  it('are also those that a squash leaves only in the reflog', async () => {
    await commit(path, 'one');
    git('switch', '--quiet', '--create', 'other');
    await commit(path, 'half', 'done');
    git('switch', '--quiet', 'main');
    git('merge', '--quiet', '--squash', 'other');
    git('commit', '--quiet', '--message', 'squashed');
    git('branch', '--quiet', '--delete', '--force', 'other');

    expect(await versions(path)).toEqual(['done', 'half', 'one']);
  });

  it('are also those of the other side of a merge that is not finished, and what a merge itself wrote', async () => {
    await commit(path, 'one');
    const bundle = join(folder, 'other');
    execFileSync('git', ['clone', '--quiet', root, bundle], { env: environmentWith() });
    await writeFile(join(bundle, path), codeOf('theirs'));
    execFileSync('git', ['commit', '--quiet', '--all', '--message', 'theirs'], { cwd: bundle, env: environmentWith() });
    await commit(path, 'ours');
    expect(() => git('pull', '--quiet', '--no-rebase', bundle, 'main')).toThrow();
    expect(await versions(path)).toEqual(['ours', 'theirs', 'one']);

    await write(path, codeOf('both'));
    git('commit', '--quiet', '--all', '--message', 'joined');
    expect(await versions(path)).toEqual(['both', 'ours', 'theirs', 'one']);
  });

  it('are the same from a folder inside, and with the line breaks of Windows in the folder', async () => {
    git('config', 'core.autocrlf', 'true');
    await write(path, "let a = 'one';\r\nlet b;\r\n");
    git('add', '--all');
    git('commit', '--quiet', '--message', 'one');

    expect(await versions(path)).toEqual(["let a = 'one';\nlet b;"]);
    expect(await versions(path, { cwd: join(root, 'src') })).toEqual(["let a = 'one';\nlet b;"]);
    await write(path, codeOf('added'));
    git('add', path);
    expect(await versions(path, { cwd: join(root, 'src') })).toEqual(['added', "let a = 'one';\nlet b;"]);
  });

  it('do not have what is not the text of the file: a link, a folder, a submodule', async () => {
    await commit('src/target.ts', 'target');
    await commit(`${path}/inside.ts`, 'inside');
    await rm(join(root, path), { recursive: true });
    await symlink('target.ts', join(root, path));
    git('add', '--all');
    git('commit', '--quiet', '--message', 'a link');
    git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},vendor`);
    git('commit', '--quiet', '--message', 'a submodule');

    expect(await versions(path)).toEqual([]);
    expect(await versions('vendor')).toEqual([]);
  });

  // Windows has no file with most of these names.
  it.skipIf(process.platform === 'win32').each([
    ['a space', 'src/the code.ts'],
    ['quotes', `src/it's "code".ts`],
    ['a star', 'src/*.ts'],
    ['the signs of a pattern', ':(top)code[a-z]?.ts'],
    ['a hyphen at the start', '--all.ts'],
    ['a line break', 'src/two\nlines.ts'],
    ['letters that are not English', 'src/código 日.ts'],
  ])('are of a path with %s, and not of the ones that it would match', async (_, odd) => {
    await commit('src/code.ts', 'another');
    await commit('codeb1.ts', 'another');
    await commit(odd, 'one', 'two');

    for (const env of [{}, { GIT_LITERAL_PATHSPECS: '1' }, { GIT_GLOB_PATHSPECS: '1' }, { GIT_ICASE_PATHSPECS: '1' }]) {
      expect(await versions(odd, { env })).toEqual(['two', 'one']);
    }
  });
});

describe('what is not looked at', { timeout: 20_000 }, () => {
  it('is said when the clone does not have the whole history', async () => {
    await commit(path, 'one', 'two', 'three');
    const clone = join(folder, 'clone');
    git('clone', '--quiet', '--depth=2', fileUrlOf(root), clone);

    expect(await versions(path, { cwd: clone })).toEqual(['history-not-whole', 'three', 'two']);
  });

  it.each([
    // The commits that git can walk without the folders that are missing are the ones that it says.
    ['the files', 'blob:none', ['version-not-here', 'two']],
    ['the folders', 'tree:0', ['version-not-here', 'two']],
  ])('is said, and nothing goes to the network, in a clone made without %s', async (_, filter, expected) => {
    await commit(path, 'one', 'two');
    git('config', 'uploadpack.allowFilter', 'true');
    const clone = join(folder, 'clone');
    git('clone', '--quiet', `--filter=${filter}`, fileUrlOf(root), clone);
    const trace = join(folder, 'trace');

    expect(await versions(path, { cwd: clone, env: { GIT_TRACE: trace } })).toEqual(expected);
    const ran = await readFile(trace, 'utf8');
    expect(ran).toContain('built-in: git cat-file');
    expect(ran).not.toMatch(/upload-pack|git fetch/);
    await rename(root, `${root}-gone`);
    expect(await versions(path, { cwd: clone })).toEqual(expected);
  });

  it('is said of a version that is too big', async () => {
    await commit(path, 'one', 'a'.repeat(4 * 2 ** 20), 'three');

    expect(await versions(path)).toEqual(['version-too-big', 'three', 'one']);
  });

  it('is said when it comes to the limit of versions, and not when it has just as many', async () => {
    await commit(path, 'one', 'two', 'three');

    expect(await versions(path, { limit: { ...searchLimit, versions: 2 } })).toEqual(['stopped', 'three', 'two']);
    expect(await versions(path, { limit: { ...searchLimit, versions: 3 } })).toEqual(['three', 'two', 'one']);
  });

  it('is said when its time ends, in git or between two versions', async () => {
    await commit(path, 'one', 'two');
    const none = await versions(path, { limit: { ...searchLimit, milliseconds: 0 } });
    expect(new Set(none)).toEqual(new Set(['stopped']));

    const past = systemEnvironment(root, environmentWith()).git.past.versionsOf(path, { ...searchLimit, milliseconds: 1_000 });
    const found: string[] = [];
    for await (const version of past) {
      found.push('gap' in version ? version.gap : 'read');
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    expect(found).toEqual(['read', 'stopped']);
  });

  it('goes on for more versions than git gives at once', async () => {
    const values = Array.from({ length: 120 }, (_, index) => `value ${String(index)}`);
    const text = values.map((value, index) => `commit refs/heads/main\ncommitter Ada <ada@example.com> ${String(1_700_000_000 + index)} +0000\ndata 0\nM 100644 inline ${path}\ndata ${String(codeOf(value).length)}\n${codeOf(value)}\n`).join('');
    execFileSync('git', ['fast-import', '--quiet'], { cwd: root, env: environmentWith(), input: text });

    expect(await versions(path)).toEqual(values.reverse());
  });
});

describe('git, when it cannot be read', { timeout: 20_000 }, () => {
  const problemIn = async (cwd: string, env: Record<string, string> = {}): Promise<unknown> => versions(path, { cwd, env }).catch((error: unknown) => error);

  it('is said as in any other command', async () => {
    const outside = join(folder, 'outside');
    await mkdir(outside);

    const noRepository = await problemIn(outside);
    expect(noRepository).toBeInstanceOf(CommandError);
    expect(noRepository).toMatchObject({ message: 'cannot read the history of the code: this folder is not in a git repository. Run ctxdoc inside one' });
    expect(await problemIn(root, { PATH: outside, Path: outside })).toMatchObject({ message: 'cannot read git: the git command was not found. Install git, or add it to PATH' });
  });
});

describe.skipIf(process.platform === 'win32')('a repository with so many commits that git does not go through all of them in time', { timeout: 20_000 }, () => {
  it('gives the versions that git found until then', async () => {
    await commit(path, 'one', 'two');
    const env = await withGitThat('rev-list', (real) => `${real}; exec sleep 20`);
    expect(await versions(path, { env, limit: { ...searchLimit, milliseconds: 2_000 } })).toEqual(['stopped', 'two', 'one']);
  });
});

describe.skipIf(process.platform === 'win32')('what git gives, when it is cut', { timeout: 20_000 }, () => {
  // The line above each one, what it has and a line feed.
  const oneVersion = `${'0'.repeat(40)} blob ${String(codeOf('version one').length)}\n${codeOf('version one')}\n`.length;
  beforeEach(async () => {
    await commit(path, 'version one', 'version two', 'version six');
  });

  // What it had started keeps its output open, so its time ends after it did, with exit code 0.
  it.each([
    ['ended well', (real: string): string => `${real} | head -c 20; sleep 6 & exit 0`],
    ['does not end when it is asked to', (): string => `trap '' TERM; exec sleep 6`],
  ])('is not taken as whole, and comes in its time, when the time ended and any command %s', async (_, does) => {
    await Promise.all(
      everyCommand.map(async (command) => {
        const env = await withGitThat(command, does);
        const start = performance.now();

        expect(await versions(path, { env, limit: { ...searchLimit, milliseconds: 1_000 } }), command).toContain('stopped');
        expect(performance.now() - start, command).toBeLessThan(3_000);
      }),
    );
  });

  it.each(everyCommand)('is not taken as whole when %s fails on something that this clone does not have', async (command) => {
    git('config', 'extensions.partialClone', 'origin');
    const env = await withGitThat(command, (real) => `${real} | head -c 20; exit 128`);

    expect(await versions(path, { env })).toContain('version-not-here');
  });

  it.each([
    ['in the middle of the second one', oneVersion + 60],
    ['in the line above the second one', oneVersion + 20],
    ['just after the first one', oneVersion],
  ])('gives the versions that came whole, and none that did not, when it is cut %s', async (_, bytes) => {
    git('config', 'extensions.partialClone', 'origin');
    const env = await withGitThat('cat-file --batch', (real) => `${real} | head -c ${String(bytes)}; exit 128`);

    expect(await versions(path, { env })).toEqual(['version six', 'version-not-here']);
  });

  // Why a command failed is asked to git too, in the time that is left.
  it.each([
    ['whether the clone is partial', '*" config "*) exec sleep 6;; *"cat-file --batch") exit 128;;'],
    ['whether it works with what is given in place of the real history', '*"cat-file --batch") [ -n "$GIT_NO_REPLACE_OBJECTS" ] && exit 128; exec sleep 6;;'],
  ])('says that it stopped when its time ends while it asks %s', async (_, does) => {
    const env = await withGitThat('--no-literal-pathspecs', () => `case "$*" in ${does} esac`);

    expect(await versions(path, { env, limit: { ...searchLimit, milliseconds: 1_000 } })).toEqual(['stopped']);
  });

  it('says that a version is not here when it went away since git was asked which there are', async () => {
    const id = git('rev-parse', `HEAD:${path}`);
    const env = await withGitThat('cat-file --batch', (real) => `sed 's/^${id}$/${'1'.repeat(40)}/' | ${real}; exit`);

    expect(await versions(path, { env })).toEqual(['version-not-here', 'version two', 'version one']);
  });

  it('starts nothing when there is no time left', async () => {
    const ran = join(folder, 'ran');
    const env = await withGitThat('--no-literal-pathspecs', () => `echo "$*" >> '${ran}'`);

    expect(new Set(await versions(path, { env, limit: { ...searchLimit, milliseconds: 0 } }))).toEqual(new Set(['stopped']));
    expect(existsSync(ran)).toBe(false);
  });
});

describe('a repository where git is told to give one thing in place of another', { timeout: 20_000 }, () => {
  const blobOf = (commitish: string): string => git('rev-parse', `${commitish}:${path}`);

  it('gives the text that each version really had, and not the one of git replace', async () => {
    await commit('src/other.ts', 'other');
    await commit(path, 'one', 'two');
    git('replace', blobOf('HEAD~1'), git('rev-parse', 'HEAD:src/other.ts'));
    expect(git('cat-file', 'blob', blobOf('HEAD~1'))).toBe(codeOf('other').trim());

    expect(await versions(path)).toEqual(['two', 'one']);
  });

  it.each([
    ['git replace', () => { git('replace', '--graft', 'HEAD'); return Promise.resolve({}); }],
    ['a file of grafts', async () => { await writeFile(join(root, '.git', 'info', 'grafts'), `${git('rev-parse', 'HEAD')}\n`); return {}; }],
    ['a file of grafts that the environment says', async () => { await writeFile(join(folder, 'grafts'), `${git('rev-parse', 'HEAD')}\n`); return { GIT_GRAFT_FILE: join(folder, 'grafts') }; }],
  ])('gives the versions of the real history when %s cuts it', async (_, cut) => {
    await commit(path, 'one', 'two', 'three');
    const env = await cut();
    git('reflog', 'expire', '--expire=now', '--all');
    expect(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: root, env: environmentWith(env), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()).toBe('1');

    expect(await versions(path, { env })).toEqual(['three', 'two', 'one']);
  });

  it.each([
    ['git replace', () => { git('replace', '--graft', 'HEAD'); return Promise.resolve(); }],
    ['a file of grafts', () => writeFile(join(root, '.git', 'info', 'grafts'), `${git('rev-parse', 'HEAD')}\n`)],
  ])('says that the history is not whole when %s cuts it and the rest is not there any more', async (_, cut) => {
    await commit(path, 'one', 'two', 'three');
    const before = git('rev-parse', 'HEAD~1');
    await cut();
    await rm(join(root, '.git', 'objects', before.slice(0, 2), before.slice(2)));
    git('reflog', 'expire', '--expire=now', '--all');

    expect(await versions(path)).toEqual(['history-not-whole', 'three']);
  });
});

describe.skipIf(process.platform === 'win32')('what the settings of a repository name', { timeout: 20_000 }, () => {
  it('is never run', async () => {
    await commit(path, 'one', 'two');
    const ran = join(folder, 'ran');
    const program = join(folder, 'program');
    await writeFile(program, `#!/bin/sh\necho "$0 $*" >> '${ran}'\n`);
    await chmod(program, 0o755);
    for (const [key, value] of [
      ...[['diff.external', program], ['diff.own.textconv', program], ['diff.own.command', program], ['filter.own.smudge', program], ['filter.own.clean', program]],
      ...[['core.fsmonitor', program], ['core.pager', program], ['log.showSignature', 'true'], ['gpg.program', program]],
      ...['ls-files', 'rev-list', 'diff-tree', 'cat-file', 'rev-parse'].map((name) => [`alias.${name}`, `!${program}`]),
    ] as [string, string][]) git('config', key, value);
    await writeFile(join(root, '.git', 'info', 'attributes'), '*.ts diff=own filter=own\n');
    const signed = git('cat-file', 'commit', 'HEAD').replace(/^(committer .*)$/m, '$1\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n -----END PGP SIGNATURE-----');
    const id = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: root, env: environmentWith(), input: `${signed}\n` }).toString().trim();
    git('update-ref', 'refs/heads/main', id);
    // It proves that the program would be run: git log runs it to look at the signature.
    git('log', '--format=%s');
    expect(existsSync(ran)).toBe(true);
    await rm(ran);

    expect(await versions(path, { env: { GIT_EXTERNAL_DIFF: program } })).toEqual(['two', 'one']);
    expect(existsSync(ran)).toBe(false);
  });

  it('changes nothing in the folder of git', async () => {
    await commit(path, 'one', 'two');
    await appendFile(join(root, path), '// more\n');
    const index = await readFile(join(root, '.git', 'index'));

    await versions(path);
    expect(await readFile(join(root, '.git', 'index'))).toEqual(index);
  });
});
