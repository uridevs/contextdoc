import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { lintStore, waysOut, type WayOut } from '@contextdoc/core';
import { peopleRecord, type PeopleRecordCase } from '@contextdoc/core/testing';
import { createDirectoryStore } from '@contextdoc/store-fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemEnvironment } from '../src/index.js';

// What git has of a file that stops the commands (ADR-0024), with the real git, each test in a repository of its own. What
// it gives is then done in a copy, where nothing may be wrong after it.

const [ada, marta, pedro] = ['Ada Example', 'Marta Example', 'Pedro Example'];
const keyOf = (id: string): string => `2026-12-17-chg-${id.padStart(8, '0')}`;
const fileOf = (id: string): string => `changes/${keyOf(id)}.yaml`;
const first = { id: 'a1', list: [ada] };
const second = { id: 'a2', after: ['a1'], list: [ada, pedro], add: [pedro] };
const third = { id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [marta] };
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
  expect(git('rev-parse', '--show-toplevel')).toBe(root);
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

/** Does what was given, in a copy, where nothing is wrong after it. */
async function works(given: readonly WayOut[]): Promise<void> {
  const copy = join(folder, 'copy');
  await rm(copy, { recursive: true, force: true });
  await cp(root, copy, { recursive: true });
  for (const way of given) {
    const path = `.contextdoc/${way.file}`;
    if (way.do === 'restore') gitAt(copy, 'restore', ...(way.from === 'commit' ? [`--source=${way.commit}`, '--staged'] : []), '--worktree', '--', path);
    else if (way.do === 'take-out') await rm(join(copy, path));
    else throw new Error(`it cannot be done here: ${way.do}`);
  }
  expect(await lintStore(createDirectoryStore(join(copy, '.contextdoc')))).toEqual([]);
}

const restore = (id: string, commitId: string): WayOut => ({ file: fileOf(id), do: 'restore', from: 'commit', commit: commitId });

describe('the way out in git', () => {
  it.each<[string, () => void]>([
    ['changed and not committed', () => undefined],
    ['added with git add', () => { git('add', '--all'); }],
    ['in a commit', () => { commit(); }],
  ])('is the commit that has it good: %s', async (_what, then) => {
    const text = await made(first);
    const good = commit();
    await write('a1', text.replace('list:\n', `list:\n      - Aaron\n`));
    then();
    const given = await ways();
    expect(given).toEqual([restore('a1', good)]);
    await works(given);
  });

  it('is the merge commit, when the file was added in it', async () => {
    await made(first);
    commit();
    git('switch', '--quiet', '--create', 'other');
    await writeFile(join(root, 'other.txt'), 'other');
    commit();
    git('switch', '--quiet', 'main');
    await writeFile(join(root, 'main.txt'), 'main');
    commit();
    git('merge', '--quiet', '--no-commit', '--no-ff', 'other');
    const text = await made(second);
    const merge = commit();
    expect(git('rev-list', '--parents', '--max-count=1', merge).split(' ')).toHaveLength(3);
    await write('a2', without(text, ada));
    commit();
    const given = await ways();
    expect(given).toEqual([restore('a2', merge)]);
    await works(given);
  });

  it('is first to get the whole history, in a clone that has a part', async () => {
    const text = await made(first);
    commit();
    await write('a1', '');
    commit();
    const clone = join(folder, 'clone');
    gitAt(folder, 'clone', '--quiet', '--depth', '1', `file://${root}`, clone);
    expect(await waysAt(clone)).toEqual([{ file: fileOf('a1'), do: 'get-history' }]);
    gitAt(clone, 'fetch', '--quiet', '--unshallow');
    const [way] = await waysAt(clone);
    expect(way).toMatchObject({ do: 'restore', from: 'commit' });
    expect(gitAt(clone, 'show', `${way?.do === 'restore' && way.from === 'commit' ? way.commit : ''}:.contextdoc/${fileOf('a1')}`)).toBe(text.trim());
  });

  it('is the one that mended it, when it was added wrong and changed again', async () => {
    const { text } = peopleRecord(first);
    await write('a1', '');
    commit();
    await write('a1', text);
    const mended = commit();
    await write('a1', without(text, ada));
    commit();
    const given = await ways();
    expect(given).toEqual([restore('a1', mended)]);
    await works(given);
  });

  it('is of each one, when the last one and the one before it were both changed', async () => {
    await made(first);
    const before = await made(second);
    const good = commit();
    const last = await made(third);
    const goodLast = commit();
    await write('a2', without(before, ada));
    await write('a3', without(last, marta));
    commit();
    const given = await ways();
    expect(given).toEqual([restore('a2', good), restore('a3', goodLast)]);
    await works(given);
  });

  it.each<[string, () => void, object]>([
    ['not added', () => undefined, { added: false, inCommits: false, isOnlyCopy: true }],
    ['added', () => { git('add', '--all'); }, { added: true, inCommits: false, isOnlyCopy: true }],
    ['in a commit', () => { commit(); }, { added: true, inCommits: true, isOnlyCopy: false }],
    ['in a commit, and no longer added', () => { commit(); git('rm', '--quiet', '--cached', `.contextdoc/${fileOf('a2')}`); }, { added: false, inCommits: true, isOnlyCopy: false }],
  ])('is to take it out, when git never had it good: %s', async (_what, then, how) => {
    await made(first);
    commit();
    await write('a2', 'nothing');
    then();
    const given = await ways();
    expect(given).toEqual([{ file: fileOf('a2'), do: 'take-out', holds: 'other', ...how }]);
    await works(given);
  });

  // Its name has a day that is not the one of the record, which lint names and which stops nobody.
  const otherDay = fileOf('a1').replace('-17-', '-18-');
  const atOtherDay = (): string => join(root, '.contextdoc', otherDay);

  it('is the commit that has it good under the same name, also when that name has another day', async () => {
    await mkdir(dirname(atOtherDay()), { recursive: true });
    await writeFile(atOtherDay(), peopleRecord(first).text);
    const good = commit();
    await writeFile(atOtherDay(), '');
    for (const then of [() => undefined, () => { git('add', '--all'); }, commit]) {
      then();
      expect(await ways()).toEqual([{ file: otherDay, do: 'restore', from: 'commit', commit: good }]);
    }
  });

  it('is to look at the commits, when it was given another name and git has it good only under the old one', async () => {
    await made(first);
    commit();
    await rename(pathOf('a1'), atOtherDay());
    await writeFile(atOtherDay(), '');
    const look = [{ file: otherDay, do: 'look', change: 'chg-000000a1', inCommits: true }];
    expect(await ways()).toEqual(look);
    commit();
    expect(await ways()).toEqual(look);
  });

  it('is to look at the commits, when the folder of the store was moved', async () => {
    await mkdir(join(root, 'docs', 'old', 'changes'), { recursive: true });
    await writeFile(join(root, 'docs', 'old', fileOf('a1')), peopleRecord(first).text);
    commit();
    git('mv', `docs/old/${fileOf('a1')}`, `.contextdoc/${fileOf('a1')}`);
    await write('a1', '');
    commit();
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'look', change: 'chg-000000a1', inCommits: true }]);
  });

  it('is what was added, when only that is good', async () => {
    const text = await made(first);
    git('add', '--all');
    await write('a1', without(text, ada));
    const given = await ways();
    expect(given).toEqual([{ file: fileOf('a1'), do: 'restore', from: 'added' }]);
    await works(given);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is to let it be opened, when there is no permission', async () => {
    await made(first);
    commit();
    await chmod(pathOf('a1'), 0o000);
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'let-open' }]);
  });

  it('is to update, when it is of a newer version', async () => {
    const text = await made(first);
    commit();
    await write('a1', text.replace('contextdoc: 1', 'contextdoc: 2'));
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'update' }]);
  });

  it('leaves alone another record that is changed and not committed', async () => {
    const text = await made(first);
    const link = text.replace(/delta:[^]*status/, 'delta: []\nstatus').replace('000000a1', '000000b1');
    await write('b1', link);
    const good = commit();
    await write('b1', link.replace(/intent: .*/, 'intent: Another.'));
    await write('a1', '');
    const given = await ways();
    expect(given).toEqual([restore('a1', good)]);
    await works(given);
    expect(await readFile(pathOf('b1', join(folder, 'copy')), 'utf8')).toContain('Another.');
  });

  it('is the same in a file that is not UTF-8, and one side of a merge that is not finished', async () => {
    const text = await made(first);
    const good = commit();
    await writeFile(pathOf('a1'), Buffer.from([0x61, 0xff, 0x0a]));
    commit();
    expect(await ways()).toEqual([restore('a1', good)]);
    git('switch', '--quiet', '--create', 'other', good);
    await write('a1', without(text, ada));
    commit();
    expect(() => git('merge', '--quiet', 'main')).toThrow();
    expect(await ways()).toEqual([restore('a1', good)]);
  });
});

describe('what somebody undid, or never joined, does not come back over the good one', () => {
  it.each<[string, (slip: () => string) => void]>([
    ['undone with git reset', (slip) => { slip(); git('reset', '--quiet', '--hard', 'HEAD~1'); }],
    ['in a branch that was deleted', (slip) => { git('switch', '--quiet', '--create', 'other'); slip(); git('switch', '--quiet', 'main'); git('branch', '--quiet', '-D', 'other'); }],
    ['in a branch that was never joined', (slip) => { git('switch', '--quiet', '--create', 'other'); slip(); git('switch', '--quiet', 'main'); }],
    ['in a stash', () => { git('add', '--all'); git('stash', '--quiet'); }],
  ])('%s', async (_what, undo) => {
    const text = await made(first);
    const good = commit();
    await write('a1', text.replaceAll(ada, 'Eve Example'));
    undo(commit);
    expect(await readFile(pathOf('a1'), 'utf8')).toBe(text);
    await write('a1', '');
    commit();
    const given = await ways();
    expect(given).toEqual([restore('a1', good)]);
    await works(given);
    expect(await readFile(pathOf('a1', join(folder, 'copy')), 'utf8')).toBe(text);
  });
});

describe('what git has only out of the history of the last commit is looked at, and never chosen', () => {
  const amend = (): void => {
    git('add', '--all');
    git('commit', '--quiet', '--amend', '--message', 'Change');
  };

  const look: WayOut[] = [{ file: fileOf('a1'), do: 'look', change: 'chg-000000a1', inCommits: true }];

  it.each<[string, (spoil: () => Promise<void>) => Promise<void>]>([
    ['the last commit was changed', async (spoil) => { commit(); await spoil(); amend(); }],
    ['the last commit was undone, and another was made in its place', async (spoil) => { commit(); await spoil(); git('reset', '--quiet', '--soft', 'HEAD~1'); commit(); }],
    ['only another branch has it', async (spoil) => { git('switch', '--quiet', '--create', 'other'); commit(); git('switch', '--quiet', 'main'); await spoil(); commit(); }],
    ['only a tag has it', async (spoil) => { git('switch', '--quiet', '--detach'); commit(); git('tag', 'kept'); git('switch', '--quiet', 'main'); await spoil(); commit(); }],
    ['only an older stash has it', async (spoil) => {
      git('add', '--all');
      git('stash', '--quiet');
      await writeFile(join(root, 'other.txt'), 'other');
      git('add', '--all');
      git('stash', '--quiet');
      await spoil();
    }],
    ['only what a stash took from out of git has it', async (spoil) => { git('stash', '--quiet', '--include-untracked'); await spoil(); }],
  ])('%s', async (_what, then) => {
    const text = await made(first);
    await then(() => write('a1', without(text, ada)));
    expect(await ways()).toEqual(look);
    await write('a1', '');
    expect(await ways()).toEqual(look);
  });

  it('the other side of a merge that is not finished has it', async () => {
    await write('a1', 'nothing');
    const start = commit();
    git('switch', '--quiet', '--create', 'other');
    await made(first);
    commit();
    git('switch', '--quiet', '--create', 'here', start);
    await write('a1', 'nothing else');
    commit();
    expect(() => git('merge', '--quiet', 'other')).toThrow();
    expect(await ways()).toEqual(look);
  });

  it('also for a file whose name says no change', async () => {
    const copy = join(root, '.contextdoc', 'changes', 'copy.yaml');
    await write('a1', '');
    await rm(pathOf('a1'));
    git('switch', '--quiet', '--create', 'other');
    await writeFile(copy, peopleRecord(first).text);
    commit();
    git('switch', '--quiet', 'main');
    await mkdir(dirname(copy), { recursive: true });
    await writeFile(copy, '');
    expect(await ways()).toEqual([{ file: 'changes/copy.yaml', do: 'look', inCommits: true }]);
  });

  it('is nothing to look at when it is what the last commit, or git add, has', async () => {
    await write('a1', 'nothing');
    commit();
    git('commit', '--quiet', '--amend', '--message', 'Another');
    expect(await ways()).toMatchObject([{ do: 'take-out', inCommits: true }]);
    git('reset', '--quiet', '--soft', 'HEAD~1');
    expect(await ways()).toMatchObject([{ do: 'take-out', added: true, inCommits: false }]);
  });

  it('is not read: an object of it that is missing stops nothing', async () => {
    const text = await made(first);
    const good = commit();
    await write('a1', text.replaceAll(ada, 'Eve Example'));
    commit();
    const [blob, tree] = ['HEAD:./.contextdoc/' + fileOf('a1'), 'HEAD:./.contextdoc/changes'].map((name) => git('rev-parse', name));
    git('reset', '--quiet', '--hard', 'HEAD~1');
    const gone = (object = ''): Promise<void> => rm(join(root, '.git', 'objects', object.slice(0, 2), object.slice(2)), { force: true });
    await gone(blob);
    await write('a1', '');
    expect(await ways()).toEqual([restore('a1', good)]);
    await gone(tree);
    expect(await ways()).toEqual([restore('a1', good)]);
  });

  it('is looked at when it had another name', async () => {
    await made(first);
    commit();
    await rename(pathOf('a1'), join(root, '.contextdoc', fileOf('a1').replace('-17-', '-18-')));
    await writeFile(join(root, '.contextdoc', fileOf('a1').replace('-17-', '-18-')), '');
    amend();
    expect(await ways()).toEqual([{ file: fileOf('a1').replace('-17-', '-18-'), do: 'look', change: 'chg-000000a1', inCommits: true }]);
  });
});

describe('what was corrected later does not go back', () => {
  const link = peopleRecord({ id: 'b1', list: [ada] }).text.replace(/delta:[^]*status/, 'delta: []\nstatus');
  const corrected = link.replace(/intent: .*/, 'intent: Corrected.');
  const textNow = (at: string): Promise<string> => readFile(pathOf('b1', at), 'utf8');
  const inCopy = (): string => join(folder, 'copy');

  it('the version of the last commit goes before an older one', async () => {
    await write('b1', link);
    commit();
    await write('b1', corrected);
    const last = commit();
    await write('b1', '');
    const given = await ways();
    expect(given).toEqual([restore('b1', last)]);
    await works(given);
    expect(await textNow(inCopy())).toBe(corrected);
  });

  it('the one that was added goes before the one of the last commit', async () => {
    await write('b1', link);
    commit();
    await write('b1', corrected);
    git('add', '--all');
    await write('b1', '');
    const given = await ways();
    expect(given).toEqual([{ file: fileOf('b1'), do: 'restore', from: 'added' }]);
    await works(given);
    expect(await textNow(inCopy())).toBe(corrected);
  });

  it('a name corrected in the list stays corrected', async () => {
    const text = await made(first);
    commit();
    await write('a1', text.replaceAll(ada, pedro));
    const last = commit();
    await write('a1', '');
    expect(await ways()).toEqual([restore('a1', last)]);
  });

  it('of the older ones, the newest that can be good', async () => {
    await write('b1', link);
    commit();
    await write('b1', corrected);
    const good = commit();
    await write('b1', '');
    commit();
    expect(await ways()).toEqual([restore('b1', good)]);
  });

  it('a version that came back later counts as the newest', async () => {
    await write('b1', link);
    commit();
    await write('b1', corrected);
    commit();
    await write('b1', link);
    const back = commit();
    await write('b1', '');
    commit();
    expect(await ways()).toEqual([restore('b1', back)]);
  });

  it('the one that the last commit has, also when a merge left out a newer one', async () => {
    await write('b1', link);
    commit();
    git('switch', '--quiet', '--create', 'other');
    await write('b1', corrected);
    commit();
    git('switch', '--quiet', 'main');
    await writeFile(join(root, 'main.txt'), 'main');
    commit();
    git('merge', '--quiet', '--strategy', 'ours', '--message', 'Join', 'other');
    await write('b1', '');
    const given = await ways();
    await works(given);
    expect(await textNow(inCopy())).toBe(link);
  });

  it('the one that the last commit had goes first also when a commit that was undone has another', async () => {
    await write('b1', link);
    const good = commit();
    await write('b1', corrected);
    commit();
    await write('b1', '');
    git('add', '--all');
    git('commit', '--quiet', '--amend', '--message', 'Change');
    expect(await ways()).toEqual([restore('b1', good)]);
  });

  it('the list that was good first and spoiled in a later commit is the good one', async () => {
    const text = await made(first);
    const good = commit();
    await write('a1', without(text, ada));
    commit();
    await write('a1', '');
    const given = await ways();
    expect(given).toEqual([restore('a1', good)]);
    await works(given);
  });
});

describe('when git cannot say', () => {
  it('is to take it out in a folder with no repository, where there is nothing to put back', async () => {
    await write('a1', '');
    await rm(join(root, '.git'), { recursive: true });
    expect(await ways()).toEqual([{ file: fileOf('a1'), do: 'take-out', added: false, inCommits: false, holds: 'nothing', isOnlyCopy: false }]);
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
    expect(JSON.stringify(its)).not.toContain(folder);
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
    const good = commit();
    await write('a1', '');
    const other = join(folder, 'other');
    await mkdir(other);
    gitAt(other, 'init', '--quiet');
    const dir = join(other, '.git');
    for (const extra of [{ GIT_DIR: dir }, { GIT_DIR: dir, GIT_WORK_TREE: other, GIT_INDEX_FILE: join(dir, 'index') }, { GIT_DIR: dir, GIT_COMMON_DIR: dir, GIT_OBJECT_DIRECTORY: join(dir, 'objects') }]) {
      expect(await waysAt(root, root, extra)).toEqual([restore('a1', good)]);
      expect(await waysAt(root, other, extra)).toEqual([restore('a1', good)]);
    }
    expect(await waysAt(root, other, { GIT_INDEX_FILE: '.git/index' })).toEqual([restore('a1', good)]);
  });

  it('and in the one that the environment says, only when it holds a store that is in no other', async () => {
    await made(first);
    const good = commit();
    await write('a1', '');
    const apart = join(folder, 'apart.git');
    await rename(join(root, '.git'), apart);
    expect(await waysAt(root, folder, { GIT_DIR: apart, GIT_WORK_TREE: root })).toEqual([restore('a1', good)]);
    const other = join(folder, 'other');
    await mkdir(other);
    expect(await waysAt(root, other, { GIT_DIR: apart })).toEqual([{ file: fileOf('a1'), do: 'take-out', added: false, inCommits: false, holds: 'nothing', isOnlyCopy: false }]);
  });

  it('and with the index that a hook is given, when it is of the same repository', async () => {
    const text = await made(first);
    const index = join(folder, 'index of the hook');
    execFileSync('git', ['add', '--all'], { cwd: root, env: env({ GIT_INDEX_FILE: index }) });
    await write('a1', without(text, ada));
    expect(await waysAt(root, root, { GIT_DIR: '.git', GIT_INDEX_FILE: index })).toEqual([{ file: fileOf('a1'), do: 'restore', from: 'added' }]);
    expect(await waysAt(root, root, { GIT_INDEX_FILE: index })).toEqual([{ file: fileOf('a1'), do: 'restore', from: 'added' }]);
  });

  it('from any folder, in a hook, and whatever the person has set in git', async () => {
    await made(first);
    const good = commit();
    await write('a1', '');
    const expected = [restore('a1', good)];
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
    const good = commit();
    await writeFile(join(root, '.contextdoc', 'changes', 'a [1] $copy.yaml'), '');
    expect(await ways()).toEqual([{ file: 'changes/a [1] $copy.yaml', do: 'restore', from: 'commit', commit: good }]);
  });
});
