import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli, systemEnvironment } from '../src/index.js';
import { expectOwnRepository } from './own-repository.js';

let scratch: string;
let project: string;
let inner: string;
let store: string;
let env: Record<string, string | undefined>;

const capability = ['capability', 'add', 'pricing', '--title', 'Pricing', '--summary', 'Prices.'];
const note = ['note', 'change', 'pricing', '--text', 'The discount is 10%.', '--why-unknown', '--agent', 'Example Agent'];
const claim = 'clm-00000000';
const limit = 20_000;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trimEnd();
}

async function run(cwd: string, args: string[], extra = {}, terminal = false) {
  let stdout = '';
  let stderr = '';
  const events: string[] = [];
  const ask = vi.fn(() => Promise.resolve({ is: 'typed', text: 'y' } as const));
  const locking = vi.fn();
  const code = await runCli(args, {
    ...systemEnvironment(cwd, { ...env, ...extra }),
    stdout: (text) => { stdout += text; events.push('stdout'); },
    stderr: (text) => { stderr += text; events.push('stderr'); },
    onStop: locking,
    terminal: { input: terminal, columns: (stream) => terminal && stream === 'stdout' ? 100 : undefined, ask },
  });
  return { code, stdout, stderr, events, ask, locking };
}

async function succeeds(cwd: string, args: string[], extra = {}): Promise<string> {
  const result = await run(cwd, args, extra);
  expect(result).toMatchObject({ code: 0, stderr: '' });
  return result.stdout;
}

async function snapshot(path: string): Promise<unknown> {
  const entry = await lstat(path);
  if (entry.isSymbolicLink()) return { link: await readlink(path) };
  if (!entry.isDirectory()) return await readFile(path);
  return await Promise.all((await readdir(path)).sort().map(async (name) => [name, await snapshot(join(path, name))]));
}

async function refused(cwd: string, args = note, extra = {}, reason = /belongs to another worktree of this project/) {
  const before = await snapshot(project);
  const result = await run(cwd, args, extra, true);
  expect(result).toMatchObject({ code: 2, stdout: '' });
  expect(result.stderr).toMatch(reason);
  const shown = relative(cwd, store).split('\\').join('/');
  expect(result.stderr).toContain(shown);
  expect(result.stderr).toContain('Nothing was saved.');
  expect(result.stderr).toContain(`ctxdoc --store='${store.split('\\').join('/')}'`);
  expect(result.ask).not.toHaveBeenCalled();
  expect(result.locking).not.toHaveBeenCalled();
  expect(await snapshot(project)).toEqual(before);
  await expect(lstat(join(store, '.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
  if (reason.source.startsWith('belongs')) {
    expect(result.stderr).toContain('Bring a commit that contains .contextdoc/ into this worktree.');
    expect(result.stderr.indexOf('Bring a commit')).toBeLessThan(result.stderr.indexOf('--store'));
  }
  return result.stderr;
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'ctxdoc-worktrees-')));
  project = join(scratch, 'shop project');
  inner = join(project, 'copies with spaces', 'old');
  store = join(project, '.contextdoc');
  const config = join(scratch, 'gitconfig');
  env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:GIT_|CONTEXTDOC_|CLAUDE|CODEX)/i.test(key))),
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: scratch,
    LC_ALL: 'C',
  };
  await writeFile(config, '[user]\nname = Example Person\nemail = example@example.com\n[maintenance]\nauto = false\n[protocol "file"]\nallow = always\n');
  await mkdir(project);
  git(project, 'init', '-q', '--initial-branch=main');
  expectOwnRepository(git(project, 'rev-parse', '--show-toplevel'), project);
  await writeFile(join(project, 'prices.txt'), 'Prices\n');
  git(project, 'add', 'prices.txt');
  git(project, 'commit', '-qm', 'Before the store');
  git(project, 'branch', 'old');
  await succeeds(project, ['init']);
  await succeeds(project, capability);
  await succeeds(project, note);
  git(project, 'add', '.contextdoc');
  git(project, 'commit', '-qm', 'Set up the journal');
  git(project, 'worktree', 'add', '-q', inner, 'old');
}, limit);

afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

it.each([
  ['capability', 'add', 'refunds', '--title', 'Refunds', '--summary', 'Refund rules.'],
  ['claim', 'add', 'pricing', '--kind', 'rule', '--audience', 'both', '--text', 'Reduced price.', '--source', 'ticket:SHOP-1'],
  ['link', claim, 'prices.txt'],
  note,
  ['note', 'decision', 'pricing', '--text', 'Keep the discount.', '--why-unknown', '--agent', 'Example Agent'],
  ['note', 'reason', 'example', '--why', 'A reason.', '--agent', 'Example Agent'],
  ['note', 'no-effect', '--text', 'Reordered the discount calculation.', '--agent', 'Example Agent'],
  ['confirm', claim],
  ['reaffirm', claim, '--reason', 'Still true.'],
  ['unlink', claim, 'prices.txt', '--reason', 'No longer here.'],
  ['people', 'start'],
  ['people', 'add', 'Another Person'],
  ['people', 'remove', 'Another Person'],
  ['render'],
].map((args) => ({ name: args.slice(0, 2).join(' '), args })))('refuses $name before opening, locking or asking', async ({ args }) => {
  await refused(inner, args);
}, limit);

it('preserves refusals that come before store discovery', async () => {
  for (const [args, message] of [
    [['people', 'start'], /terminal/],
    [['people', 'add', 'Another Person'], /terminal/],
    [['people', 'remove', 'Another Person'], /terminal/],
    [['confirm', claim], /terminal/],
    [['reaffirm', claim, '--reason', 'Still true.'], /terminal/],
    [['unlink', claim, 'prices.txt', '--reason', 'No longer here.'], /terminal/],
    [note.slice(0, -3), /give either --why/],
    [['claim', 'add', 'pricing', '--kind', 'rule', '--audience', 'both', '--text', 'Reduced price.'], /at least one --source/],
    [['link', claim], /give at least one/],
    [['show', 'pricing', '--file', 'prices.txt'], /give a capability or --file/],
  ] as const) {
    const baseline = await run(project, [...args]);
    const result = await run(inner, [...args]);
    expect(baseline.code).toBe(2);
    expect(baseline.stderr).toMatch(message);
    expect(result).toMatchObject({ code: baseline.code, stdout: baseline.stdout, stderr: baseline.stderr });
  }
}, limit);

it('refuses before inspecting even missing settings, from below a worktree and with a hook environment', async () => {
  const below = join(inner, 'src');
  await mkdir(below);
  await rename(join(store, 'contextdoc.yaml'), join(store, 'settings-away.yaml'));
  await refused(below, note, {
    GIT_DIR: join(project, '.git'),
    GIT_WORK_TREE: project,
    GIT_COMMON_DIR: join(project, '.git'),
  });
}, limit);

it('does not let a Git ceiling hide the worktree that holds the store', async () => {
  const place = join(project, 'pkg');
  await mkdir(place);
  await rename(store, join(place, '.contextdoc'));
  store = join(place, '.contextdoc');
  inner = join(place, 'old');
  git(project, 'worktree', 'add', '-q', '--detach', inner, 'old');
  const ceiling = { GIT_CEILING_DIRECTORIES: project };

  const baseline = await run(inner, ['--store', store, 'journal'], ceiling);
  expect(baseline.code).toBe(0);
  const originalRefusal = await refused(inner);
  expect(await refused(inner, note, ceiling)).toBe(originalRefusal);
  const result = await run(inner, ['journal'], ceiling);
  expect(result).toMatchObject({
    code: baseline.code, stdout: baseline.stdout,
    stderr: `ctxdoc: Warning: ${relative(inner, store).split('\\').join('/')} belongs to another worktree of this project.\n${baseline.stderr}`,
  });
  expect(result.events[0]).toBe('stderr');
}, limit);

it('does not accept an answer from the worktree above an empty .git', async () => {
  const marker = join(inner, '.git');
  await rm(marker);
  await mkdir(marker);
  const stderr = await refused(inner, note, {}, /cannot tell whether .* another worktree/);
  expect(stderr).toContain('Git cannot use ".git" as a repository.');
}, limit);

it.each([
  ['journal'], ['show'], ['show', 'pricing', '--json'], ['show', '--file', 'prices.txt', '--json'],
  ['people', '--json'], ['check'], ['lint', '--json'],
].map((args) => ({ name: args.join(' '), args })))('$name warns once before output, keeping the same exit and stdout', async ({ args }) => {
  const baseline = await run(inner, ['--store', store, ...args]);
  const before = await snapshot(project);
  const result = await run(inner, args);
  expect(baseline.code).toBe(0);
  expect(result).toMatchObject({ code: baseline.code, stdout: baseline.stdout });
  expect(result.stderr).toBe(`ctxdoc: Warning: ../../.contextdoc belongs to another worktree of this project.\n${baseline.stderr}`);
  expect(result.events[0]).toBe('stderr');
  if (args.includes('--json')) expect(() => { JSON.parse(result.stdout); }).not.toThrow();
  expect(await snapshot(project)).toEqual(before);
}, limit);

function deadGit(folder: string) {
  return { ...Object.fromEntries(Object.keys(env).filter((key) => key.toUpperCase() === 'PATH').map((key) => [key, undefined])), PATH: folder };
}

it('refuses when git cannot run and still reads with a warning', async () => {
  const extra = deadGit(join(scratch, 'missing-git'));
  await refused(inner, note, extra, /cannot tell whether .* another worktree/);
  const baseline = await run(inner, ['--store', store, 'journal'], extra);
  const result = await run(inner, ['journal'], extra);
  expect(result).toMatchObject({ code: baseline.code, stdout: baseline.stdout });
  expect(result.stderr).toMatch(/^ctxdoc: Warning: cannot tell whether .*another worktree.*\n/);
  expect(result.stderr).toContain('this project. Cannot read git: the git command was not found');
}, limit);

it('uses an explicitly chosen store, even with no git and with a space in its path', async () => {
  const extra = deadGit(join(scratch, 'missing-git'));
  await succeeds(inner, ['--store', store, ...note], { ...extra, CONTEXTDOC_STORE: join(scratch, 'wrong-store') });
  await succeeds(inner, note, { ...extra, CONTEXTDOC_STORE: store });
  expect(await readdir(join(store, 'changes'))).toHaveLength(3);
}, limit);

it('preserves the lint problems exit and prints JSON unchanged', async () => {
  await writeFile(join(store, 'contextdoc.yaml'), 'not: [yaml');
  const baseline = await run(inner, ['--store', store, 'lint', '--json']);
  const result = await run(inner, ['lint', '--json']);
  expect(result).toMatchObject({ code: 1, stdout: baseline.stdout });
  expect(baseline.code).toBe(1);
  expect(result.events).toEqual(['stderr', 'stdout']);
}, limit);

it('still initializes only here, even when an inherited store would be refused', async () => {
  const before = await snapshot(store);
  await succeeds(inner, ['init']);
  expect(await snapshot(store)).toEqual(before);
  await succeeds(inner, capability);
  await succeeds(inner, note);
  expect(await readdir(join(inner, '.contextdoc', 'changes'))).toHaveLength(1);
}, limit);

it('does not ask git in the same worktree, in a worktree with its own store, or without a surrounding repository', async () => {
  const bin = join(scratch, 'bad-git');
  await mkdir(bin);
  const called = join(bin, 'called');
  if (process.platform !== 'win32') {
    await writeFile(join(bin, 'git'), '#!/bin/sh\n: > "$GIT_TEST_CALLED"\nexit 42\n', { mode: 0o755 });
  }
  const extra = { ...deadGit(bin), GIT_TEST_CALLED: called };
  const below = join(project, 'src');
  await mkdir(below);
  await succeeds(below, note, extra);
  const local = join(project, 'local');
  git(project, 'worktree', 'add', '-q', '--detach', local, 'main');
  await succeeds(local, note, extra);
  const inSubfolder = join(project, 'package');
  await mkdir(inSubfolder);
  await succeeds(inSubfolder, ['init']);
  await succeeds(inSubfolder, capability);
  const deeper = join(inSubfolder, 'src');
  await mkdir(deeper);
  await succeeds(deeper, note, extra);
  const outside = join(scratch, 'outside');
  await mkdir(outside);
  await succeeds(outside, ['init']);
  await succeeds(outside, capability);
  await mkdir(join(outside, 'src'));
  await succeeds(join(outside, 'src'), note, extra);
  await expect(lstat(called)).rejects.toMatchObject({ code: 'ENOENT' });
}, limit);

it('saves in a store outside any repository, above a clone (8b)', async () => {
  const outside = join(scratch, 'outside');
  await mkdir(outside);
  await succeeds(outside, ['init']);
  await succeeds(outside, capability);
  git(outside, 'clone', '-q', '-b', 'old', project, 'clone');
  await succeeds(join(outside, 'clone'), note, deadGit(join(scratch, 'missing-git')));
}, limit);

it('does not find the store from a worktree outside the project', async () => {
  const outside = join(scratch, 'old');
  git(project, 'worktree', 'add', '-q', '--detach', outside, 'old');
  expect(await run(outside, note)).toMatchObject({
    code: 2, stdout: '', stderr: 'ctxdoc: no ContextDoc store found. Create one with "ctxdoc init", or name one with --store <dir> or CONTEXTDOC_STORE.\n',
  });
}, limit);

it('checks every worktree crossed, even when starting inside a clone or submodule', async () => {
  git(inner, 'clone', '-q', '-b', 'old', project, 'clone');
  await refused(join(inner, 'clone'));
  git(project, 'clone', '-q', '-b', 'old', project, 'clone');
  await succeeds(join(project, 'clone'), note);
  const lib = join(scratch, 'lib');
  git(scratch, 'clone', '-q', '-b', 'old', project, lib);
  git(inner, 'submodule', 'add', '-q', lib, 'sub');
  await refused(join(inner, 'sub'));
  git(project, 'submodule', 'add', '-q', lib, 'sub');
  await succeeds(join(project, 'sub'), note);
  const subWorktree = join(project, 'sub', 'old');
  git(join(project, 'sub'), 'worktree', 'add', '-q', '--detach', subWorktree);
  await succeeds(subWorktree, note);
}, limit);

it('counts where the .contextdoc entry is, not the target of a link', async () => {
  const elsewhere = join(scratch, 'store outside');
  await rename(store, elsewhere);
  await symlink(elsewhere, store, process.platform === 'win32' ? 'junction' : 'dir');
  const before = await snapshot(elsewhere);
  await refused(inner);
  expect(await snapshot(elsewhere)).toEqual(before);
  await symlink(elsewhere, join(inner, '.contextdoc'), process.platform === 'win32' ? 'junction' : 'dir');
  await succeeds(inner, note);
  expect(await readdir(join(elsewhere, 'changes'))).toHaveLength(2);
}, limit);

it('distinguishes a bare repository from two nested worktrees of it', async () => {
  const bare = join(scratch, 'bare');
  await mkdir(bare);
  git(bare, 'clone', '-q', '--bare', project, '.bare');
  await writeFile(join(bare, '.git'), 'gitdir: ./.bare\n');
  git(bare, 'worktree', 'add', '-q', 'one', 'old');
  await succeeds(bare, ['init']);
  await succeeds(bare, capability);
  await succeeds(join(bare, 'one'), note);

  git(bare, 'worktree', 'add', '-q', 'two', 'main');
  project = join(bare, 'two');
  store = join(project, '.contextdoc');
  git(project, 'worktree', 'add', '-q', '--detach', 'another', 'old');
  await refused(join(project, 'another'));
}, limit);

it('saves in a store in the bare repository itself (7d)', async () => {
  const bare = join(scratch, 'bare.git');
  git(scratch, 'clone', '-q', '--bare', project, bare);
  git(bare, 'worktree', 'add', '-q', '--detach', 'old', 'old');
  await succeeds(bare, ['init']);
  await succeeds(bare, capability);
  await succeeds(join(bare, 'old'), note);
}, limit);

it('refuses when Git rejects ownership or a crossed .git is broken', async () => {
  const ownership = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' };
  await succeeds(project, note, ownership);
  await refused(inner, note, ownership, /dubious ownership/);
  // Deleted, then written: we believe that git hides this file on Windows, where Node cannot write over a hidden one.
  await rm(join(inner, '.git'));
  await writeFile(join(inner, '.git'), 'gitdir: ./missing\n');
  await refused(inner, note, {}, /cannot tell whether .* another worktree/);
}, limit);
