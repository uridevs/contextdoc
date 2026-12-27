import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { waysOut, type WayOut } from '@contextdoc/core';
import { peopleRecord, type PeopleRecordCase } from '@contextdoc/core/testing';
import { createDirectoryStore } from '@contextdoc/store-fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { systemEnvironment } from '../src/index.js';
import { expectOwnRepository, fileUrlOf } from './own-repository.js';

// What git has of a file that stops the commands (ADR-0024), with the real git, each test in a repository of its own. What is
// printed of it is followed in way-out-printed.test.ts.

// Each test runs git many times, and on Windows each time takes some 90 ms and not 3.
vi.setConfig({ testTimeout: 30_000 });

const [ada, pedro] = ['Ada Example', 'Pedro Example'];
const keyOf = (id: string): string => `2026-12-17-chg-${id.padStart(8, '0')}`;
const fileOf = (id: string): string => `changes/${keyOf(id)}.yaml`;
const first = { id: 'a1', list: [ada] };
const second = { id: 'a2', after: ['a1'], list: [ada, pedro], add: [pedro] };
const without = (text: string, name: string): string => text.replace(`      - ${name}\n`, '');

let folder: string;
/** The repository, with a space and a $ in its path. */
let root: string;

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-way-out-')));
  root = join(folder, 'my $HOME project');
  await mkdir(join(root, '.contextdoc', 'changes'), { recursive: true });
  await writeFile(join(root, '.contextdoc', 'contextdoc.yaml'), 'contextdoc: 1\nproject: sample-app\n');
  git('init', '--quiet', '--initial-branch=main');
  expectOwnRepository(git('rev-parse', '--show-toplevel'), root);
  commit();
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

// Without the git of whoever runs the tests: no global settings, and no repository above.
const env = (extra: Record<string, string> = {}): Record<string, string | undefined> => ({
  ...process.env,
  ...{ GIT_CONFIG_GLOBAL: join(folder, 'no-such-config'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: folder },
  ...{ GIT_AUTHOR_NAME: ada, GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: ada, GIT_COMMITTER_EMAIL: 'ada@example.com' },
  ...extra,
});

function gitAt(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
const git = (...args: string[]): string => gitAt(root, ...args);

function commit(): string {
  git('add', '--all');
  git('commit', '--quiet', '--allow-empty', '--message', 'Change');
  return git('rev-parse', 'HEAD');
}

const pathOf = (id: string, at = root): string => join(at, '.contextdoc', fileOf(id));
async function write(id: string, text: string): Promise<void> {
  // git takes a folder away with its last file.
  await mkdir(join(root, '.contextdoc', 'changes'), { recursive: true });
  await writeFile(pathOf(id), text);
}
async function made(one: PeopleRecordCase): Promise<string> {
  const { text } = peopleRecord(one);
  await write(one.id, text);
  return text;
}

const waysAt = (at = root, cwd = at, extra: Record<string, string> = {}): Promise<WayOut[]> => {
  const store = join(at, '.contextdoc');
  return waysOut({ store: createDirectoryStore(store), history: systemEnvironment(cwd, env(extra)).git.history(store) });
};

/** Every file of a repository but its objects, byte by byte: also the index, which only looking must not write. */
async function everything(at: string): Promise<Record<string, string>> {
  const all: Record<string, string> = {};
  for (const entry of await readdir(at, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (!entry.isFile()) continue;
    all[path.slice(at.length)] = await readFile(path, 'latin1').catch(() => 'cannot be opened');
  }
  return all;
}

/** The ways out, once it is sure that to look for them changed nothing. */
async function ways(): Promise<WayOut[]> {
  const before = await everything(root);
  const given = await waysAt();
  expect(await everything(root)).toEqual(before);
  return given;
}

type Choose = Extract<WayOut, { do: 'choose' }>;
const choose = (id: string, how: Partial<Choose> = {}): WayOut => ({ file: fileOf(id), do: 'choose', change: `chg-${id.padStart(8, '0')}`, inCommits: true, added: false, before: [], ...how });
type TakeOut = Extract<WayOut, { do: 'take-out' }>;
const takeOut = (id: string, how: Partial<TakeOut> = {}): WayOut => ({ file: fileOf(id), do: 'take-out', change: `chg-${id.padStart(8, '0')}`, holds: 'nothing', before: [], ...how });

describe('what git has of a file', () => {
  const add = (): void => { git('add', '--all'); };
  const amend = (): void => {
    add();
    git('commit', '--quiet', '--amend', '--message', 'Change');
  };

  it.each<[string, (spoil: () => Promise<void>) => Promise<void>, Partial<Choose>]>([
    ['in the last commit', async (spoil) => { commit(); await spoil(); }, {}],
    ['in an older commit', async (spoil) => { commit(); await spoil(); commit(); }, {}],
    ['only added', async (spoil) => { add(); await spoil(); }, { inCommits: false, added: true }],
    ['only the wrong one, in a commit', async (spoil) => { await spoil(); commit(); }, {}],
    ['in a commit that was changed', async (spoil) => { commit(); await spoil(); amend(); }, {}],
    ['in a commit that was undone', async (spoil) => { commit(); git('reset', '--quiet', '--hard', 'HEAD~1'); await spoil(); }, {}],
    ['in another branch', async (spoil) => { git('switch', '--quiet', '--create', 'other'); commit(); git('switch', '--quiet', 'main'); await spoil(); }, {}],
    ['in a branch that was deleted', async (spoil) => { git('switch', '--quiet', '--create', 'other'); commit(); git('switch', '--quiet', 'main'); git('branch', '--quiet', '-D', 'other'); await spoil(); }, {}],
    ['in a tag', async (spoil) => { git('switch', '--quiet', '--detach'); commit(); git('tag', 'kept'); git('switch', '--quiet', 'main'); await spoil(); }, {}],
    ['in a stash', async (spoil) => { add(); git('stash', '--quiet'); await spoil(); }, {}],
    ['in a stash of files that were not in git', async (spoil) => { git('stash', '--quiet', '--include-untracked'); await spoil(); }, {}],
  ])('is to be chosen by a person: %s', async (_what, then, how) => {
    const text = await made(first);
    await then(() => write('a1', without(text, ada)));
    expect(await ways()).toEqual([choose('a1', how)]);
    await write('a1', '');
    expect(await ways()).toEqual([choose('a1', how)]);
  });

  it('is not what was added when that is what the folder has now', async () => {
    const text = await made(first);
    await write('a1', '');
    add();
    expect(await ways()).toEqual([takeOut('a1')]);
    await write('a1', without(text, ada));
    expect(await ways()).toEqual([choose('a1', { inCommits: false, added: true })]);
    add();
    expect(await ways()).toEqual([takeOut('a1', { holds: 'list' })]);
    // As git stores it, whatever ends the lines in the folder.
    git('config', 'core.autocrlf', 'true');
    await write('a1', without(text, ada).replaceAll('\n', '\r\n'));
    expect(await ways()).toEqual([takeOut('a1', { holds: 'list' })]);
    await write('a1', text);
    commit();
    await write('a1', '');
    add();
    expect(await ways()).toEqual([choose('a1')]);
    await write('a1', 'a: [');
    expect(await ways()).toEqual([choose('a1', { added: true })]);
  });

  it('is in the other side of a merge that is not finished, which no branch has', async () => {
    const start = git('rev-parse', 'HEAD');
    const text = await made(first);
    const theirs = commit();
    git('reset', '--quiet', '--hard', start);
    await write('a1', 'nothing');
    commit();
    git('reflog', 'expire', '--expire=now', '--all');
    expect(await ways()).toEqual([choose('a1')]);
    expect(() => git('merge', '--quiet', theirs)).toThrow();
    await write('a1', without(text, ada));
    expect(await ways()).toEqual([choose('a1', { merging: true })]);
    git('merge', '--abort');
    expect(await ways()).toEqual([choose('a1')]);
  });

  it('is found though only the other side of a merge that is not finished has it', async () => {
    const start = git('rev-parse', 'HEAD');
    await made(first);
    const theirs = commit();
    git('reset', '--quiet', '--hard', start);
    git('reflog', 'expire', '--expire=now', '--all');
    git('merge', '--quiet', '--no-ff', '--no-commit', theirs);
    await write('a1', '');
    add();
    expect(await ways()).toEqual([choose('a1', { merging: true })]);
  });

  it('is found though only a merge itself made it', async () => {
    git('switch', '--quiet', '--create', 'other');
    commit();
    git('switch', '--quiet', 'main');
    git('merge', '--quiet', '--no-ff', '--no-commit', 'other');
    await made(first);
    commit();
    await write('a1', '');
    add();
    expect(await ways()).toEqual([choose('a1')]);
  });

  it('is found though git had it only in another folder, or with a name that does not say its change', async () => {
    const { text } = peopleRecord(first);
    await mkdir(join(root, 'old'));
    await writeFile(join(root, 'old', `${keyOf('a1')}.yaml`), text);
    await writeFile(join(root, '.contextdoc', 'changes', 'copy.yaml'), text);
    commit();
    await write('a1', '');
    await writeFile(join(root, '.contextdoc', 'changes', 'copy.yaml'), '');
    expect(await ways()).toEqual([choose('a1'), { file: 'changes/copy.yaml', do: 'choose', inCommits: true, added: false, before: [] }]);
  });

  it('is nothing when only another record is in git', async () => {
    await made(first);
    commit();
    await write('a2', '');
    expect(await ways()).toEqual([takeOut('a2')]);
  });

  it('is the one of its change, when it was given another name or its folder was moved', async () => {
    await made(first);
    commit();
    const otherDay = fileOf('a1').replace('-17-', '-18-');
    await rename(pathOf('a1'), join(root, '.contextdoc', otherDay));
    await writeFile(join(root, '.contextdoc', otherDay), '');
    expect(await ways()).toEqual([{ ...choose('a1'), file: otherDay }]);
    git('reset', '--quiet', '--hard');
    git('mv', '.contextdoc', 'moved');
    await mkdir(join(root, '.contextdoc', 'changes'), { recursive: true });
    await writeFile(join(root, '.contextdoc', 'contextdoc.yaml'), 'contextdoc: 1\nproject: sample-app\n');
    await rm(join(root, '.contextdoc', otherDay), { force: true });
    await write('a1', '');
    expect(await ways()).toEqual([choose('a1')]);
  });

  it('is of the last record and names the one before it, when only that one was changed', async () => {
    const text = await made(first);
    await made(second);
    commit();
    await write('a1', text.replace('list:\n', 'list:\n      - Aaron\n').replace('add:\n', 'add:\n      - Aaron\n'));
    expect(await ways()).toEqual([choose('a2', { before: [fileOf('a1')] })]);
  });

  it('is the same while a merge is not finished', async () => {
    const text = await made(first);
    const start = commit();
    await writeFile(pathOf('a1'), Buffer.from([0x61, 0xff, 0x0a]));
    commit();
    git('switch', '--quiet', '--create', 'other', start);
    await write('a1', without(text, ada));
    commit();
    expect(() => git('merge', '--quiet', 'main')).toThrow();
    expect(await ways()).toEqual([choose('a1', { merging: true })]);
  });

  it('is not read: one that is missing stops nothing', async () => {
    await made(first);
    commit();
    const blob = git('rev-parse', `HEAD:.contextdoc/${fileOf('a1')}`);
    await rm(join(root, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
    await write('a1', '');
    expect(await ways()).toEqual([choose('a1')]);
  });

  it('is first to get the whole history, in a clone that has a part', async () => {
    await made(first);
    commit();
    await write('a1', '');
    commit();
    const clone = join(folder, 'clone');
    gitAt(folder, 'clone', '--quiet', '--depth', '1', fileUrlOf(root), clone);
    expect(await waysAt(clone)).toEqual([{ file: fileOf('a1'), do: 'get-history', change: 'chg-000000a1' }]);
    gitAt(clone, 'fetch', '--quiet', '--unshallow');
    expect(await waysAt(clone)).toEqual([choose('a1')]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is not looked at when there is no permission to open the file, or a newer version wrote it', async () => {
    const text = await made(first);
    await made(second);
    commit();
    await write('a1', text.replace('contextdoc: 1', 'contextdoc: 2'));
    await chmod(pathOf('a2'), 0o000);
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'update' }, { file: fileOf('a2'), do: 'let-open' }]);
  });
});

describe('when git cannot say', () => {
  it('is to take it out in a folder with no repository, where there is nothing to put back', async () => {
    await write('a1', '');
    await rm(join(root, '.git'), { recursive: true });
    expect(await ways()).toEqual([takeOut('a1', { noGit: true })]);
  });

  it('is to mend git when there is no git, or when the repository is broken, and never to take it out', async () => {
    await write('a1', '');
    const others = Object.keys(process.env).filter((name) => name.toUpperCase() === 'PATH').map((name) => [name, folder]);
    expect(await waysAt(root, root, { ...(Object.fromEntries(others) as Record<string, string>), PATH: folder })).toEqual([
      { file: fileOf('a1'), do: 'mend-git', why: ['cannot read git: the git command was not found. Install git, or add it to PATH'] },
    ]);
    await rm(join(root, '.git'), { recursive: true });
    await writeFile(join(root, '.git'), `gitdir: ${join(folder, 'gone')}\n`);
    expect(await waysAt()).toMatchObject([{ do: 'mend-git', why: [expect.stringContaining('git says "fatal: ') as string] }]);
  });
});

describe('a repository that git cannot use is not a folder with none', () => {
  const inGit = (...path: string[]): string => join(root, '.git', ...path);
  it.each<[string, () => Promise<void>]>([
    ['HEAD is empty', () => writeFile(inGit('HEAD'), '')],
    ['HEAD is wrong', () => writeFile(inGit('HEAD'), 'nothing\n')],
    ['HEAD is not there', () => rm(inGit('HEAD'))],
    ['the objects are not there', () => rm(inGit('objects'), { recursive: true })],
    ['the references are not there', () => rm(inGit('refs'), { recursive: true })],
    ['the settings are wrong', () => writeFile(inGit('config'), '[core\n')],
    ['.git is an empty folder', async () => { await rm(inGit(), { recursive: true }); await mkdir(inGit()); }],
    ['.git is an empty file', async () => { await rm(inGit(), { recursive: true }); await writeFile(inGit(), ''); }],
  ])('%s', async (_what, spoil) => {
    await made(first);
    commit();
    await write('a1', '');
    await spoil();
    const its = await ways();
    expect(its).toMatchObject([{ file: fileOf('a1'), do: 'mend-git' }]);
    // By its name, which is the same with any bar.
    expect(JSON.stringify(its)).not.toContain(basename(folder));
  });

  it('git is told not to look for it that far', async () => {
    await write('a1', '');
    expect(await waysAt(root, root, { GIT_CEILING_DIRECTORIES: join(root, '.contextdoc') })).toMatchObject([
      { file: fileOf('a1'), do: 'mend-git', why: [expect.stringContaining('git does not use .git, and says ') as string] },
    ]);
  });

  it('also when there is a good one above it, which git would take in its place', async () => {
    await write('a1', '');
    await mkdir(join(root, '.contextdoc', '.git'));
    expect(await ways()).toMatchObject([{ file: fileOf('a1'), do: 'mend-git' }]);
  });
});

describe('git is asked in the repository of the store', () => {
  it('and not in the one that the environment says, when the store is in another', async () => {
    await made(first);
    commit();
    await write('a1', '');
    const other = join(folder, 'other');
    await mkdir(other);
    gitAt(other, 'init', '--quiet');
    const dir = join(other, '.git');
    for (const extra of [{ GIT_DIR: dir }, { GIT_DIR: dir, GIT_WORK_TREE: other, GIT_INDEX_FILE: join(dir, 'index') }, { GIT_DIR: dir, GIT_COMMON_DIR: dir, GIT_OBJECT_DIRECTORY: join(dir, 'objects') }]) {
      expect(await waysAt(root, root, extra)).toEqual([choose('a1')]);
      expect(await waysAt(root, other, extra)).toEqual([choose('a1')]);
    }
    expect(await waysAt(root, other, { GIT_INDEX_FILE: '.git/index' })).toEqual([choose('a1')]);
  });

  it('and in the one that the environment says, only when it holds a store that is in no other', async () => {
    await made(first);
    commit();
    await write('a1', '');
    const apart = join(folder, 'apart.git');
    await rename(join(root, '.git'), apart);
    expect(await waysAt(root, folder, { GIT_DIR: apart, GIT_WORK_TREE: root })).toEqual([choose('a1')]);
    const other = join(folder, 'other');
    await mkdir(other);
    expect(await waysAt(root, other, { GIT_DIR: apart })).toEqual([takeOut('a1', { noGit: true })]);
  });

  it('and with the index that a hook is given, when it is of the same repository', async () => {
    const text = await made(first);
    const index = join(folder, 'index of the hook');
    execFileSync('git', ['add', '--all'], { cwd: root, env: env({ GIT_INDEX_FILE: index }) });
    await write('a1', without(text, ada));
    expect(await waysAt(root, root, { GIT_DIR: '.git', GIT_INDEX_FILE: index })).toEqual([choose('a1', { inCommits: false, added: true })]);
    expect(await waysAt(root, root, { GIT_INDEX_FILE: index })).toEqual([choose('a1', { inCommits: false, added: true })]);
  });

  it('from any folder, in a hook, and whatever the person has set in git', async () => {
    await made(first);
    commit();
    await write('a1', '');
    const expected = [choose('a1')];
    expect(await waysAt(root, folder)).toEqual(expected);
    expect(await waysAt(root, join(root, '.contextdoc', 'changes'))).toEqual(expected);
    // What git gives to a hook.
    expect(await waysAt(root, root, { GIT_DIR: '.git', GIT_INDEX_FILE: '.git/index' })).toEqual(expected);
    for (const [key, value] of [['log.follow', 'true'], ['color.ui', 'always'], ['diff.renames', 'copies'], ['core.quotePath', 'true'], ['log.showSignature', 'true']] as const) git('config', key, value);
    expect(await ways()).toEqual(expected);
  });

  it('with a name that git could read as a pattern', async () => {
    // The pattern would find this one, which is older.
    await writeFile(join(root, '.contextdoc', 'changes', 'a 1 $copy.yaml'), peopleRecord(first).text);
    commit();
    await writeFile(join(root, '.contextdoc', 'changes', 'a [1] $copy.yaml'), peopleRecord(second).text);
    git('add', '--all');
    await writeFile(join(root, '.contextdoc', 'changes', 'a [1] $copy.yaml'), '');
    expect(await ways()).toEqual([{ file: 'changes/a [1] $copy.yaml', do: 'choose', inCommits: false, added: true, before: [] }]);
  });
});
