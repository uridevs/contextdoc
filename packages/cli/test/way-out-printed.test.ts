import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli, systemEnvironment, type Terminal } from '../src/index.js';
import { expectOwnRepository, fileUrlOf } from './own-repository.js';

// What the commands say to do in git with each file that stops them (ADR-0024). Each thing is done as it is printed, by a shell, with the
// real git, in a repository of its own whose path has spaces and a $. Which files are named is in way-out.test.ts.

// Each test runs git many times, and on Windows each time takes some 90 ms and not 3.
vi.setConfig({ testTimeout: 30_000 });

const [ada, pedro] = ['Ada Example', 'Pedro Example'];
const good = peopleRecord({ id: 'a1', list: [ada] });
const file = `changes/${good.name}.yaml`;
const heading = 'These files stop every command that stores a name, an owner or an answer. What to do with each one:';
const last = 'Then run ctxdoc lint again: it can name something that this was hiding.';
let folder: string;
let root: string;
/** The store as it is seen from the root. */
const inRoot = 'its $HOME part/.contextdoc';
const storeIn = (at = root): string => join(at, ...inRoot.split('/'));

const env = (): Record<string, string | undefined> => ({
  ...process.env,
  ...{ GIT_CONFIG_GLOBAL: join(folder, 'no-such-config'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: folder },
  ...{ GIT_AUTHOR_NAME: ada, GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: ada, GIT_COMMITTER_EMAIL: 'ada@example.com' },
  ...{ CLAUDE_CODE_CHILD_SESSION: undefined, CODEX_CI: undefined, CONTEXTDOC_STORE: undefined, CONTEXTDOC_ACTOR_NAME: undefined },
});
const gitAt = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const git = (...args: string[]): string => gitAt(root, ...args);
function commit(): string {
  git('add', '--all');
  git('commit', '--quiet', '--allow-empty', '--message', 'Change');
  return git('rev-parse', 'HEAD');
}

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-printed-')));
  root = join(folder, 'my $HOME project');
  await mkdir(join(storeIn(), 'changes'), { recursive: true });
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'code.ts'), 'export const one = 1;\n');
  await writeFile(join(storeIn(), 'contextdoc.yaml'), 'contextdoc: 1\nproject: sample-app\n');
  git('init', '--quiet', '--initial-branch=main');
  expectOwnRepository(git('rev-parse', '--show-toplevel'), root);
  git('config', 'user.name', ada);
  commit();
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}
async function run(args: string[], { cwd = root, store = storeIn(), width, typed = false }: { cwd?: string; store?: string; width?: number; typed?: boolean } = {}): Promise<Run> {
  let [stdout, stderr] = ['', ''];
  const system = systemEnvironment(cwd, { ...env(), ...(typed ? {} : { CONTEXTDOC_STORE: store }) });
  delete system.terminal;
  const terminal: Terminal = { input: true, columns: () => width, ask: () => Promise.reject(new Error('it asked')) };
  const code = await runCli(typed ? ['--store', store, ...args] : args, {
    ...system,
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    ...(width !== undefined && { terminal }),
  });
  return { code, stdout, stderr };
}

it('keeps the typed store in the lint advice after the git advice', async () => {
  await writeFile(path(), '');
  const { stdout, code } = await run(['lint'], { typed: true, width: 40 });
  expect(code).toBe(1);
  expect(stdout).toContain(`\n      ctxdoc --store='${storeIn()}' lint \n      again:`);
});

/** The lines that are to be run: nothing else starts four spaces in. */
const commandsIn = (printed: string): string[] => printed.split('\n').filter((line) => /^ {4}\S/.test(line));

const placeholder = 'PUT_THE_ID_HERE';
const inBash = (command: string, cwd: string): string => execFileSync('bash', ['-c', command], { cwd, env: { ...env(), GIT_PAGER: 'cat' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** Every id that the commands of a file show: those of the commits, each in its line, and the one that was added. */
const idsIn = (shown: string): string[] => [...shown.matchAll(/^(?: {2}id )?([0-9a-f]{40,})(?: |$)/gm)].map(([, id]) => id ?? '');
/** What lint says of each file, in a terminal, where the other lines are cut: the file, and the commands that it gives. */
async function saidIn(cwd: string, store = storeIn()): Promise<{ file: string; commands: string[] }[]> {
  const stdout = (await run(['lint'], { cwd, store, width: 80 })).stdout.replace(/\n {6}/g, '');
  if (!stdout.includes(heading)) return [];
  expect(stdout.endsWith(`\n${last}\n`)).toBe(true);
  const said: { file: string; commands: string[] }[] = [];
  for (const line of stdout.slice(stdout.indexOf(heading)).split('\n')) {
    const its = /^ {2}(changes\/[^:]+): /.exec(line)?.[1];
    if (its !== undefined) said.push({ file: its, commands: [] });
    else said.at(-1)?.commands.push(...commandsIn(line).map((one) => one.trim()));
  }
  return said;
}

/** All that is in the folder and what is added, byte by byte. */
async function everything(): Promise<Record<string, string>> {
  const all: Record<string, string> = { added: git('ls-files', '--stage') };
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const its = join(entry.parentPath, entry.name);
    if (entry.isFile() && !its.startsWith(join(root, '.git'))) all[its] = await readFile(its, 'latin1');
  }
  return all;
}

const noContent = 'Nothing was changed: git has no file content here with that id. If one of these commands gave it, that content is missing: git fsck says what else is, and another copy of the repository can have it\n';
const notGood = (change = 'chg-000000a1'): string => `Nothing was changed: what has that id does not have the line "id: ${change}", so it is not a good version of this file\n`;
const changeOf = (its: string): string => /chg-[0-9a-z]{8}/.exec(its)?.[0] ?? '';
/** What git could read as something else. */
const options = ['-h', '--help', '-p', '-e', '-t', '-', '--', '--batch', '--batch-check', '--batch-all-objects', '--textconv', '--filters', '--path=x'];

/** The commands of a file: what shows one whole, what puts it back, and all that give ids, of which the last one looks in everything. */
function partsOf(commands: string[]): { see: string; put: string; lists: string[]; search: string } {
  const see = commands.filter((one) => one.endsWith(` cat-file blob ${placeholder}`));
  const put = commands.filter((one) => one.startsWith(`id=${placeholder}; `));
  expect([see.length, put.length]).toEqual([1, 1]);
  const lists = commands.filter((one) => !one.includes(placeholder));
  const search = lists.at(-1) ?? '';
  expect(search).toContain(' cat-file --batch-all-objects ');
  return { see: see[0] ?? '', put: put[0] ?? '', lists, search };
}

/**
 * Follows what is said of each file as a person does: sees the ids, looks at each one whole, and puts back the one that is good. Before,
 * every command is run as it is printed, and with ids that are not of that file, and nothing changes.
 */
async function follow(cwd: string, goodOf: Record<string, string>): Promise<string[]> {
  const done: string[] = [];
  for (const { file: its, commands } of await saidIn(cwd)) {
    const { see, put, lists } = partsOf(commands);
    expect(put.split(placeholder)).toHaveLength(2);
    const before = await everything();
    const ids = idsIn(lists.map((one) => inBash(one, cwd)).join('\n'));
    expect(() => inBash(see, cwd)).toThrow();
    for (const id of [placeholder, '', 'HEAD', git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')]) expect(inBash(put.replace(placeholder, id), cwd)).toBe(noContent);
    for (const id of [git('rev-parse', 'HEAD:src/code.ts'), git('rev-parse', `:${inRoot}/contextdoc.yaml`)]) expect(inBash(put.replace(placeholder, id), cwd)).toBe(notGood(changeOf(its)));
    expect(await everything()).toEqual(before);
    // The tool wrote no id of its own.
    for (const id of ids) for (const command of commands) expect(command).not.toContain(id);
    const chosen = ids.find((id) => inBash(see.replace(placeholder, id), cwd) === goodOf[its]);
    if (chosen === undefined) throw new Error(`the good one of ${its} is not shown: ${ids.join()}`);
    expect(inBash(put.replace(placeholder, chosen), cwd)).toBe('');
    done.push(its);
  }
  return done;
}

const path = (at = root): string => join(storeIn(at), file);
const other = (): string => join(storeIn(), 'changes', '2026-12-17-chg-000000b1.yaml');
const link = good.text.replace(/delta:[^]*status/, 'delta: []\nstatus').replace('000000a1', '000000b1');
/** One of the list whose list no change left. */
const neverGood = good.text.replace(/ {4}add:[^]*status/, 'status');
const spoil = (): Promise<void> => writeFile(path(), good.text.replace(`- ${ada}\n`, `- ${pedro}\n`));

/** What follows the search, wherever it is given. The folder is the one of the store, as it is seen from where the person is. */
const ifError = (its = inRoot): string => `  If that command prints an error, it has not looked in everything. Do not take the file out of the store until git fsck, in ${its}, ends well and you have run that command again.`;

// The commands are for bash and zsh, as the README says. On Windows, the bash that a test finds first can be the one of WSL, which has another
// git and other paths.
const runsBash = process.platform !== 'win32';

describe.skipIf(!runsBash)('what is printed is run as it is, by a shell', () => {
  const places: [string, () => string][] = [
    ['the root', () => root],
    ['a subfolder', () => join(root, 'src')],
    ['the folder of the store', () => storeIn()],
    ['outside the repository', () => folder],
  ];
  const second = peopleRecord({ id: 'a2', list: [ada, pedro], add: [pedro], after: ['a1'] });
  const secondFile = `changes/${second.name}.yaml`;
  const secondPath = (): string => join(storeIn(), secondFile);
  const isGood = async (): Promise<void> => { expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' }); };

  it('a record that was corrected and only added is as it was, and no command names it, when another one is spoiled', async () => {
    const old = (text: string): string => text.replaceAll(ada, 'Ada Exmaple');
    await writeFile(path(), old(good.text));
    await writeFile(secondPath(), old(second.text));
    commit();
    await writeFile(path(), good.text);
    await writeFile(secondPath(), second.text);
    git('add', '--all');
    await writeFile(secondPath(), '');
    git('add', '--all');
    const added = git('ls-files', '--stage', '--', `:(literal)${inRoot}/${file}`);
    const isAsItWas = async (): Promise<void> => {
      expect(await readFile(path(), 'utf8')).toBe(good.text);
      expect(git('ls-files', '--stage', '--', `:(literal)${inRoot}/${file}`)).toBe(added);
    };
    const { stdout } = await run(['lint']);
    for (const command of commandsIn(stdout)) {
      expect(command).not.toMatch(/a1/);
      if (!command.endsWith(placeholder)) inBash(command, root);
    }
    await isAsItWas();
    expect(await follow(root, { [secondFile]: old(second.text) })).toEqual([secondFile]);
    await isAsItWas();
    // The one that git has does not agree with it, and lint says so. The other is named only in words.
    const again = (await run(['lint'])).stdout;
    expect(again).toContain(`  If this file is as it was, what somebody changed can be in what it comes after: ${file}. Compare that with what git has of it, and do not change this one.\n`);
    for (const command of commandsIn(again)) expect(command).not.toMatch(/a1/);
    await writeFile(secondPath(), second.text);
    await isGood();
  });

  const change = async (): Promise<void> => { await mkdir(dirname(path()), { recursive: true }); await spoil(); };
  const states: [string, (spoiled: () => Promise<void>) => Promise<void>][] = [
    ['the last commit has', async (spoiled) => { commit(); await spoiled(); }],
    ['the last commit has, and the wrong one was added,', async (spoiled) => { commit(); await spoiled(); git('add', '--all'); }],
    ['an older commit has', async (spoiled) => { commit(); await spoiled(); commit(); }],
    ['was only added, and git had it wrong,', async (spoiled) => { await spoiled(); commit(); await writeFile(path(), good.text); git('add', '--all'); await spoiled(); }],
    ['was only added, and no commit has any,', async (spoiled) => { git('add', '--all'); await spoiled(); }],
    ['another branch has', async (spoiled) => { git('switch', '--quiet', '--create', 'other'); commit(); git('switch', '--quiet', 'main'); await spoiled(); commit(); }],
    ['a tag has', async (spoiled) => { git('switch', '--quiet', '--detach'); commit(); git('tag', 'kept'); git('switch', '--quiet', 'main'); await spoiled(); commit(); }],
    ['a stash has', async (spoiled) => { git('add', '--all'); git('stash', '--quiet'); await spoiled(); commit(); }],
    ['a stash of files that were not in git has', async (spoiled) => { git('stash', '--quiet', '--include-untracked'); await spoiled(); commit(); }],
    ['an older stash has', async (spoiled) => {
      await spoiled();
      commit();
      await writeFile(path(), good.text);
      git('stash', '--quiet');
      await writeFile(join(root, 'src', 'code.ts'), 'export const one = 2;\n');
      git('stash', '--quiet');
    }],
    ['a commit that was undone has', async (spoiled) => { commit(); git('reset', '--quiet', '--hard', 'HEAD~1'); await spoiled(); commit(); }],
    ['a commit that was changed has', async (spoiled) => { commit(); await spoiled(); git('add', '--all'); git('commit', '--quiet', '--amend', '--message', 'Change'); }],
    ['a merge commit has', async (spoiled) => {
      git('switch', '--quiet', '--create', 'other');
      git('commit', '--quiet', '--allow-empty', '--message', 'Other');
      git('switch', '--quiet', 'main');
      git('commit', '--quiet', '--allow-empty', '--message', 'Main');
      git('merge', '--quiet', '--no-commit', '--no-ff', 'other');
      expect(git('rev-list', '--parents', '--max-count=1', commit()).split(' ')).toHaveLength(3);
      await spoiled();
      commit();
    }],
    ['the first commit of all has', async (spoiled) => { git('update-ref', '-d', 'HEAD'); commit(); await spoiled(); commit(); git('config', 'log.showRoot', 'false'); }],
    ['another folder had', async (spoiled) => {
      await mkdir(join(root, 'old', 'changes'), { recursive: true });
      await writeFile(join(root, 'old', file), good.text);
      await rm(path());
      commit();
      git('mv', `old/${file}`, `${inRoot}/${file}`);
      await spoiled();
      commit();
    }],
  ];
  it.each(states.flatMap(([where, make]) => places.map(([place, from]) => [where, place, make, from] as const)))('the person puts back the one that %s from %s', async (_where, _place, make, from) => {
    await writeFile(path(), good.text);
    await make(change);
    for (const [key, value] of [['log.follow', 'true'], ['color.ui', 'always'], ['diff.renames', 'copies'], ['core.abbrev', '5']] as const) git('config', key, value);
    // Another one that is not committed is as it was.
    await writeFile(other(), link);
    expect(await follow(from(), { [file]: good.text })).toEqual([file]);
    expect(await readFile(path(), 'utf8')).toBe(good.text);
    expect(git('show', `:${inRoot}/${file}`)).toBe(good.text.trim());
    expect(await readFile(other(), 'utf8')).toBe(link);
    await isGood();
  });

  it.each(places)('each one of two that were emptied is put back, from %s', async (_, from) => {
    await writeFile(path(), good.text);
    await writeFile(secondPath(), second.text);
    commit();
    for (const its of [path(), secondPath()]) await writeFile(its, '');
    commit();
    expect(await follow(from(), { [file]: good.text, [secondFile]: second.text })).toEqual([file, secondFile]);
    await isGood();
  });

  it('the id of another record changes nothing, also when it was only added', async () => {
    await writeFile(path(), good.text);
    await writeFile(secondPath(), second.text);
    commit();
    await writeFile(path(), good.text.replace(/intent: .*/, 'intent: Another.'));
    git('add', '--all');
    await writeFile(secondPath(), '');
    const before = await everything();
    const [{ commands } = { commands: [] }, ...others] = await saidIn(root);
    expect(others).toEqual([]);
    const { put } = partsOf(commands);
    for (const its of ['HEAD:', ':']) expect(inBash(put.replace(placeholder, git('rev-parse', `${its}${inRoot}/${file}`)), root)).toBe(notGood('chg-000000a2'));
    expect(await everything()).toEqual(before);
  });

  it.each(options)('what git could read as something else changes nothing in the place of the id: %s', async (id) => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    const before = await everything();
    const [{ commands } = { commands: [] }] = await saidIn(root);
    expect([noContent, notGood()]).toContain(inBash(partsOf(commands).put.replace(placeholder, id), root));
    expect(await everything()).toEqual(before);
  });

  it('says that the content of a version is missing in git, and not that it is of another file', async () => {
    await writeFile(path(), good.text);
    commit();
    const id = git('rev-parse', `HEAD:${inRoot}/${file}`);
    await rm(join(root, '.git', 'objects', id.slice(0, 2), id.slice(2)));
    await writeFile(path(), '');
    const before = await everything();
    const [{ commands } = { commands: [] }] = await saidIn(root);
    const { put, lists: [log = ''] } = partsOf(commands);
    expect(idsIn(inBash(log, root))).toEqual([id]);
    expect(inBash(put.replace(placeholder, id), root)).toBe(noContent);
    expect(await everything()).toEqual(before);
  });

  /** Where git keeps it and nothing names it. Each one ends with the good one in the folder nowhere, and the spoiled one there. */
  const unnamed: [string, () => Promise<void>][] = [
    ['added and written over with another git add', async () => {
      await writeFile(path(), good.text);
      git('add', '--all');
      await writeFile(path(), '');
      git('add', '--all');
    }],
    ['of a cherry-pick of a commit that nothing else has', async () => {
      const start = await onlyTheirs();
      await writeFile(path(), 'nothing');
      commit();
      expect(() => git('cherry-pick', start.theirs)).toThrow();
      await writeFile(path(), '');
      git('add', '--all');
    }],
    ['of the second side of a merge of three', async () => {
      const { theirs, start } = await onlyTheirs();
      const tree = git('rev-parse', 'HEAD^{tree}');
      const one = git('commit-tree', tree, '-p', start, '-m', 'One');
      git('commit', '--quiet', '--allow-empty', '--message', 'Main');
      git('merge', '--quiet', '--no-commit', one, theirs);
      expect((await readFile(join(root, '.git', 'MERGE_HEAD'), 'utf8')).trim().split('\n')).toEqual([one, theirs]);
      await writeFile(path(), '');
      git('add', '--all');
    }],
    ['brought only by git fetch', async () => {
      const elsewhere = join(folder, 'elsewhere');
      gitAt(folder, 'clone', '--quiet', root, elsewhere);
      await mkdir(dirname(path(elsewhere)), { recursive: true });
      await writeFile(path(elsewhere), good.text);
      gitAt(elsewhere, 'add', '--all');
      gitAt(elsewhere, 'commit', '--quiet', '--message', 'Good');
      git('fetch', '--quiet', elsewhere, 'main');
      await mkdir(dirname(path()), { recursive: true });
      await writeFile(path(), '');
    }],
    ['added in another worktree', async () => {
      const another = join(folder, 'another worktree');
      git('worktree', 'add', '--quiet', '-b', 'other', another);
      await mkdir(dirname(path(another)), { recursive: true });
      await writeFile(path(another), good.text);
      gitAt(another, 'add', '--all');
      await mkdir(dirname(path()), { recursive: true });
      await writeFile(path(), '');
    }],
    ['in a stash that was dropped', async () => {
      await writeFile(path(), good.text);
      git('stash', '--quiet', '--include-untracked');
      git('stash', 'drop', '--quiet');
      await mkdir(dirname(path()), { recursive: true });
      await writeFile(path(), '');
    }],
  ];
  /** The good one in a commit that no branch, tag nor the reflog has. */
  async function onlyTheirs(): Promise<{ start: string; theirs: string }> {
    const start = git('rev-parse', 'HEAD');
    await writeFile(path(), good.text);
    const theirs = commit();
    git('reset', '--quiet', '--hard', start);
    git('reflog', 'expire', '--expire=now', '--all');
    await mkdir(dirname(path()), { recursive: true });
    return { start, theirs };
  }

  /** Every file of the repository, .git and its objects too, byte by byte. */
  async function allOfIt(): Promise<Record<string, string>> {
    const all: Record<string, string> = {};
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      const its = join(entry.parentPath, entry.name);
      all[its] = entry.isFile() ? await readFile(its, 'latin1') : '';
    }
    return all;
  }

  it.each(unnamed.flatMap(([where, make]) => places.map(([place, from]) => [where, place, make, from] as const)))('nothing names the good one, %s, and it is found and put back from %s', async (_where, _place, make, from) => {
    await make();
    const said = await saidIn(from());
    expect(said.map((one) => one.file)).toEqual([file]);
    const { see, put, lists, search } = partsOf(said[0]?.commands ?? []);
    // No other command shows it.
    for (const list of lists.slice(0, -1)) for (const id of idsIn(inBash(list, from()))) expect(inBash(see.replace(placeholder, id), from())).not.toBe(good.text);
    const before = await allOfIt();
    const ids = idsIn(inBash(search, from()));
    expect(await allOfIt()).toEqual(before);
    const [id = ''] = ids.filter((one) => inBash(see.replace(placeholder, one), from()) === good.text);
    expect(inBash(put.replace(placeholder, id), from())).toBe('');
    expect(await readFile(path(), 'utf8')).toBe(good.text);
    await isGood();
  });

  it('the corrected one is found when a commit has the old one, and the corrected was added and then written over', async () => {
    await writeFile(path(), good.text.replaceAll(ada, 'Ada Exmaple'));
    commit();
    await writeFile(path(), good.text);
    git('add', '--all');
    await writeFile(path(), '');
    git('add', '--all');
    const { stdout } = await run(['lint']);
    expect(stdout).toContain(`\n${ifNone}\n`);
    expect(await follow(root, { [file]: good.text })).toEqual([file]);
    await isGood();
  });

  it('the search gives only the versions of that record, whatever is set in git, and also what git packed', async () => {
    await writeFile(path(), good.text);
    await writeFile(secondPath(), second.text);
    commit();
    git('gc', '--quiet');
    for (const [key, value] of [['color.ui', 'always'], ['grep.lineNumber', 'true'], ['grep.column', 'true'], ['grep.patternType', 'fixed'], ['submodule.recurse', 'true'], ['core.abbrev', '5']] as const) git('config', key, value);
    await writeFile(secondPath(), '');
    const [{ commands } = { commands: [] }] = await saidIn(root);
    expect(inBash(partsOf(commands).search, root)).toBe(`  id ${git('rev-parse', `HEAD:${inRoot}/${secondFile}`)}  chg-000000a2\n`);
  });

  it('the search gives nothing when git keeps nothing yet, though the file has that line', async () => {
    await rm(join(root, '.git'), { recursive: true });
    git('init', '--quiet');
    await writeFile(path(), neverGood);
    const [{ commands } = { commands: [] }] = await saidIn(root);
    expect(inBash(partsOf(commands).search, root)).toBe('');
  });

  it('when another object of git is damaged, the search prints an error, and what is said is not to take the file out until git is well', async () => {
    await writeFile(path(), good.text);
    git('add', '--all');
    const goodId = git('rev-parse', `:${inRoot}/${file}`);
    await writeFile(path(), '');
    git('add', '--all');
    // The search reads by id and ends at the damaged one, so that one goes before.
    const code = join(root, 'src', 'code.ts');
    let id = goodId;
    for (let one = 0; id >= goodId; one += 1) {
      await writeFile(code, `export const one = ${String(one)};\n`);
      id = git('hash-object', '--', 'src/code.ts');
    }
    git('add', '--all');
    const object = join(root, '.git', 'objects', id.slice(0, 2), id.slice(2));
    const whole = await readFile(object);
    await rm(object);
    await writeFile(object, whole.subarray(0, -6));
    const { stdout } = await run(['lint']);
    const [search = ''] = commandsIn(stdout);
    const { stdout: found, stderr } = spawnSync('bash', ['-c', search], { cwd: root, env: env(), encoding: 'utf8' });
    expect(stderr).toMatch(/^(error|fatal): /m);
    expect(idsIn(found)).not.toContain(goodId);
    expect(git('cat-file', 'blob', goodId)).toBe(good.text.trim());
    expect(stdout).toContain(`${search}\n${ifError()}\n`);
    expect(stdout.indexOf(ifError())).toBeLessThan(stdout.indexOf('take it out of the store, in'));
    expect((await run(['lint'], { cwd: storeIn() })).stdout).toContain('Do not take the file out of the store until git fsck ends well and you have run that command again.\n');
    expect(() => git('fsck')).toThrow();
    // What it says to do, and then the good one is found.
    await writeFile(object, whole);
    git('fsck');
    expect(await follow(root, { [file]: good.text })).toEqual([file]);
    await isGood();
  });

  it.each(['blob:none', 'tree:0'])('the good one of an older commit is back in a clone with --filter=%s, with the id as it is printed', async (filter) => {
    await writeFile(path(), good.text);
    commit();
    const id = git('rev-parse', `HEAD:${inRoot}/${file}`);
    await writeFile(path(), '');
    commit();
    git('config', 'uploadpack.allowFilter', 'true');
    git('config', 'uploadpack.allowAnySHA1InWant', 'true');
    const clone = join(folder, 'the $HOME clone');
    gitAt(folder, 'clone', '--quiet', `--filter=${filter}`, fileUrlOf(root), clone);
    const [{ commands } = { commands: [] }] = await saidIn(clone, storeIn(clone));
    const { see, put, lists: [log = ''], search } = partsOf(commands);
    expect(inBash(search, clone)).toBe('');
    const ids = idsIn(inBash(log, clone));
    expect(ids).toContain(id);
    expect(inBash(put.replace(placeholder, id), clone)).toBe('');
    expect(inBash(see.replace(placeholder, id), clone)).toBe(good.text);
    expect(await readFile(path(clone), 'utf8')).toBe(good.text);
    expect(await run(['lint'], { cwd: clone, store: storeIn(clone) })).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('the good one is back while a merge is not finished', async () => {
    await writeFile(path(), good.text);
    const before = commit();
    await writeFile(path(), '');
    commit();
    git('switch', '--quiet', '--create', 'other', before);
    await spoil();
    commit();
    expect(() => git('merge', '--quiet', 'main')).toThrow();
    await follow(root, { [file]: good.text });
    expect(await readFile(path(), 'utf8')).toBe(good.text);
    expect(git('ls-files', '--unmerged')).toBe('');
  });

  it.each(places)('the good one is back from the other side of a merge that is not finished, which no branch has, from %s', async (_, from) => {
    const start = git('rev-parse', 'HEAD');
    await writeFile(path(), good.text);
    commit();
    const theirs = join(folder, 'theirs');
    gitAt(folder, 'clone', '--quiet', '--bare', root, theirs);
    git('reset', '--quiet', '--hard', start);
    await change();
    commit();
    git('reflog', 'expire', '--expire=now', '--all');
    git('gc', '--quiet', '--prune=now');
    git('fetch', '--quiet', theirs, 'main');
    expect(() => git('merge', '--quiet', 'FETCH_HEAD')).toThrow();
    await writeFile(path(), '');
    const { stdout } = await run(['lint']);
    expect(stdout).toContain(`  ${file}: these are the versions that git has of it, also in other branches, tags and stashes, in what was undone and in the other side of the merge that is not finished, from the newest, each one with its id:\n`);
    expect(commandsIn(stdout).filter((one) => one.includes(' --all --reflog MERGE_HEAD '))).toHaveLength(1);
    await follow(from(), { [file]: good.text });
    expect(await readFile(path(), 'utf8')).toBe(good.text);
    expect(git('ls-files', '--unmerged')).toBe('');
    await isGood();
    commit();
    await writeFile(path(), '');
    expect((await run(['lint'])).stdout).not.toContain('MERGE_HEAD');
  });

  it('what was added is not shown when it is what the folder has now', async () => {
    await writeFile(path(), good.text);
    git('add', '--all');
    await writeFile(path(), '');
    git('add', '--all');
    const { stdout } = await run(['lint']);
    expect(stdout).not.toContain('a version was added');
    expect(stdout).toContain(`\n  ${file}: ${notFound}\n`);
    expect(commandsIn(stdout)).toHaveLength(3);
  });

  it.each(places)('the good one is back in a clone that has only a part of the history, from %s', async (_, from) => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    commit();
    const clone = join(folder, 'the $HOME clone');
    gitAt(folder, 'clone', '--quiet', '--depth', '1', fileUrlOf(root), clone);
    const cwd = from().replace(root, clone);
    const [{ commands } = { commands: [] }] = await saidIn(cwd, storeIn(clone));
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatch(/ fetch --unshallow$/);
    inBash(commands[0] ?? '', cwd);
    const [{ commands: its } = { commands: [] }] = await saidIn(cwd, storeIn(clone));
    const { see, put, lists: [log = ''] } = partsOf(its);
    const id = idsIn(inBash(log, cwd)).find((one) => inBash(see.replace(placeholder, one), cwd) === good.text) ?? '';
    inBash(put.replace(placeholder, id), cwd);
    expect(await readFile(path(clone), 'utf8')).toBe(good.text);
  });

  it('says that there is nowhere to bring the rest of the history from, in a clone with a part of it and no remote', async () => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    commit();
    const clone = join(folder, 'the $HOME clone');
    gitAt(folder, 'clone', '--quiet', '--depth', '1', fileUrlOf(root), clone);
    gitAt(clone, 'remote', 'remove', 'origin');
    const { code, stdout } = await run(['lint'], { cwd: clone, store: storeIn(clone) });
    expect(code).toBe(1);
    expect(stdout).toContain(`  ${file}: git has only a part of its history here, and there is no remote to bring the rest from. This looks for this record in everything that git keeps here, and gives the id of each one that it finds:\n`);
    expect(stdout).toContain(`\n${ifError(storeIn(clone).slice(clone.length + 1))}\n`);
    expect(stdout).toContain('\n  If it finds no good one, look for this file in another copy of the repository.\n');
    expect(stdout).not.toContain('take it out of the store');
    // The part that is there can have it.
    await writeFile(path(clone), good.text);
    gitAt(clone, 'add', '--all');
    await writeFile(path(clone), '');
    gitAt(clone, 'add', '--all');
    const [{ commands } = { commands: [] }] = await saidIn(clone, storeIn(clone));
    const { see, put, search } = partsOf(commands);
    const id = idsIn(inBash(search, clone)).find((one) => inBash(see.replace(placeholder, one), clone) === good.text) ?? '';
    inBash(put.replace(placeholder, id), clone);
    expect(await readFile(path(clone), 'utf8')).toBe(good.text);
  });

  it.each(places)('of one that git never had, the search shows nothing, and it is taken out by hand, from %s', async (_, from) => {
    await writeFile(path(), neverGood);
    await writeFile(other(), link);
    const [{ commands } = { commands: [] }] = await saidIn(from());
    expect(commands).toHaveLength(3);
    expect(inBash(partsOf(commands).search, from())).toBe('');
    await rm(path());
    await isGood();
  });

  it.each<[string, () => void]>([
    ['a commit has it', () => { commit(); }],
    ['a commit has it, and it is no longer added', () => { commit(); git('rm', '--quiet', '--cached', `${inRoot}/${file}`); }],
  ])('nothing takes out one that git has, though it never was good: %s', async (_what, then) => {
    await writeFile(path(), neverGood);
    then();
    const { stdout } = await run(['lint']);
    expect(stdout).toContain(`\n${ifNone}\n`);
    expect(stdout).toContain(`\n${ifNoneEither}\n`);
    expect(stdout).not.toMatch(/\brm\b/);
    await follow(root, { [file]: neverGood });
    expect(await readFile(path(), 'utf8')).toBe(neverGood);
  });

  const notFound = 'no other version of it was found in git: not in a branch, a tag or a stash, nor in what was undone, nor in what was added with git add. Git can still keep one that nothing names any more, such as one that was added and then written over. This looks for this record in everything that git keeps here, and gives the id of each one that it finds:';
  const onlyIfNone = '  Only if it finds no good one: ';
  const ifNone = '  If none is good, git can still keep one that nothing names any more, such as one that was added and then written over. This looks for this record in everything that git keeps here, and gives the id of each one that it finds, for the same commands:';
  const ifNoneEither = '  If none of those is good either, correct the file by hand, or take it out of the store.';
  const onlyCopy = 'no other copy of it was found, so if somebody changed it by hand, undo that change and do not delete it. If nobody did, ';

  it('nothing deletes a record that is not of the list, and one character mends it', async () => {
    await writeFile(other(), link.replace('contextdoc: 1', 'contextdoc: a'));
    const { stdout } = await run(['lint']);
    expect(stdout).toContain(`\n${onlyIfNone}${onlyCopy}correct what is wrong in it, and take it out of the store, in ${inRoot}, only if it never was a change record.\n`);
    expect(stdout).not.toMatch(/\brm\b/);
    await writeFile(other(), link);
    await isGood();
  });

  it('nothing deletes one that git never had when the changed one can be the one before it', async () => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(secondPath(), second.text);
    await writeFile(path(), peopleRecord({ id: 'a1', list: [ada, 'Eve Example'] }).text);
    const { stdout } = await run(['lint']);
    for (const command of commandsIn(stdout)) expect(command).not.toMatch(/a1/);
    expect(stdout).toContain(`\n  ${secondFile}: ${notFound}\n`);
    expect(stdout).toContain(`\n${onlyIfNone}if this file is as it was, what somebody changed can be in what it comes after: ${file}. Compare that with what git has of it, and do not change this one. If they are as they were too, take this one out of the store, in ${inRoot}.\n`);
  });

  it('what is said of taking out one of the list is that no other copy of it was found, and nothing of one that is empty', async () => {
    await writeFile(path(), neverGood);
    expect((await run(['lint'])).stdout).toContain(`\n${onlyIfNone}${onlyCopy}take it out of the store, in ${inRoot}.\n`);
    await writeFile(path(), '');
    expect((await run(['lint'])).stdout).toContain(`\n${onlyIfNone}take it out of the store, in ${inRoot}.\n`);
  });

  it('says that there is no git repository to look in, with no command', async () => {
    await writeFile(path(), neverGood);
    await rm(join(root, '.git'), { recursive: true });
    const { stdout } = await run(['lint']);
    expect(stdout).toContain(`\n  ${file}: the store is in no git repository, so there is nowhere to look for another version of it: ${onlyCopy}take it out of the store, in ${inRoot}.\n`);
    expect(commandsIn(stdout)).toEqual([]);
  });

  const inFolder = `git -C '${inRoot}/changes'`;
  const log = 'log --all --reflog --full-history -m --root --no-renames';
  const spec = "':(top,glob)**/*chg-000000a1*'";
  const ids = "sed -E -e '/^:([^ ]+ ){3}0+ /d' -e 's/^:([^ ]+ ){3}([^ ]+) [A-Z][0-9]*[[:space:]]+/  id \\2  /'";
  const putBack = `    id=PUT_THE_ID_HERE; if ! ${inFolder} cat-file blob "$id" >/dev/null 2>&1; then echo '${noContent.trim()}'; elif ${inFolder} cat-file blob "$id" | grep -q '^id:.*chg-000000a1'; then ${inFolder} cat-file blob "$id" > '${inRoot}/${file}' && ${inFolder} add -- ':(literal)${good.name}.yaml'; else echo '${notGood().trim()}'; fi`;
  const search = `    ${inFolder} cat-file --batch-all-objects --batch-check='%(objecttype) %(objectname)' | sed -n 's/^blob //p' | xargs ${inFolder} grep --full-name --no-color -a -G -e '^id:.*chg-000000a1' | sed -nE 's/^([0-9a-f]{40,}):.*(chg-[0-9a-z]{8}).*/  id \\1  \\2/p'`;
  const firstCanBe = '  The first id can be the one of the spoiled version itself: then what it prints is empty, or is what the file has now.';
  const lookAndPut = ['  Look at one whole before you put it back, with its id in place of PUT_THE_ID_HERE:', `    ${inFolder} cat-file blob PUT_THE_ID_HERE`, '  Put back the good one, with the same id:', putBack];

  it('says what each thing that is printed is for, and what the person sees', async () => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    const { stdout } = await run(['lint']);
    expect(stdout).toContain([
      heading,
      `  ${file}: these are the versions that git has of it, also in other branches, tags and stashes and in what was undone, from the newest, each one with its id:`,
      `    ${inFolder} ${log} --raw --no-abbrev --no-color --date=iso --format='%n%ad, %an: %s' -- ${spec} | ${ids}`,
      firstCanBe,
      ...lookAndPut,
      ifNone,
      search,
      ifError(),
      ifNoneEither,
      last,
      '',
    ].join('\n'));
    const id = git('rev-parse', `HEAD:${inRoot}/${file}`);
    expect(inBash(commandsIn(stdout)[0] ?? '', root)).toMatch(new RegExp(`^\\n\\d{4}-\\d\\d-\\d\\d [^,]+, ${ada}: Change\\n\\n?  id ${id}  .*${good.name}\\.yaml\\n$`));
  });

  it('says where it looked when it finds no version, and gives what looks in everything', async () => {
    await writeFile(path(), '');
    expect((await run(['lint'])).stdout).toContain([heading, `  ${file}: ${notFound}`, search, ifError(), ...lookAndPut, `${onlyIfNone}take it out of the store, in ${inRoot}.`, last, ''].join('\n'));
  });

  it('says of one that was only added that it is in no commit, and gives its id', async () => {
    await writeFile(path(), good.text);
    git('add', '--all');
    await writeFile(path(), '');
    const added = `    ${inFolder} rev-parse ':./${good.name}.yaml'`;
    const rest = [...lookAndPut, ifNone, search, ifError(), ifNoneEither, last, ''];
    expect((await run(['lint'])).stdout).toContain([heading, `  ${file}: a version was added with git add and is in no commit. This gives its id:`, added, ...rest].join('\n'));
    await writeFile(path(), 'nothing');
    git('commit', '--quiet', '--message', 'Good');
    await writeFile(path(), neverGood);
    git('add', '--all');
    await writeFile(path(), '');
    expect((await run(['lint'])).stdout).toContain([firstCanBe, '  Besides, a version was added with git add and is in no commit, so it is not there. This gives its id:', added, ...rest].join('\n'));
  });

  it.each(['copy.yaml', "it's.yaml", file.slice('changes/'.length).replace('.yaml', '.yml')])('the versions are shown also for a file with another name: %s', async (name) => {
    await writeFile(path(), good.text);
    commit();
    await rm(path());
    const strange = join(dirname(path()), name);
    await writeFile(strange, '');
    const { stdout } = await run(['lint']);
    const [list = '', see = '', search = '', ...others] = commandsIn(stdout);
    expect(others).toEqual([]);
    expect(stdout).toContain('  To put back the good one, copy what that prints into the file.\n');
    expect(inBash(search, root)).toBe(`  id ${git('rev-parse', `HEAD:${inRoot}/${file}`)}  chg-000000a1\n`);
    expect(() => inBash(see, root)).toThrow();
    expect(idsIn(inBash(list, root)).map((id) => inBash(see.replace(placeholder, id), root))).toEqual([good.text]);
    await writeFile(strange, 'nothing');
    git('add', '--all');
    await writeFile(strange, '');
    expect((await run(['lint'])).stdout).toContain('  Besides, a version was added with git add and is in no commit, so it is not there. git ls-files --stage shows its id, which is the second number of its line.\n');
  });

  it('two files are done from another repository', async () => {
    await writeFile(path(), good.text);
    await writeFile(secondPath(), second.text);
    commit();
    for (const its of [path(), secondPath()]) await writeFile(its, '');
    const another = join(folder, 'another');
    await mkdir(another);
    gitAt(another, 'init', '--quiet');
    expect(await follow(another, { [file]: good.text, [secondFile]: second.text })).toHaveLength(2);
    await isGood();
  });
});

describe('what is printed', () => {
  it('is the same after each refusal and in check, whole also in a terminal, and not in --json', async () => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    const lint = await run(['lint']);
    const lines = lint.stdout.slice(lint.stdout.indexOf(heading));
    const command = commandsIn(lines).find((one) => one.startsWith('    id=')) ?? '';
    expect(command).not.toBe('');
    expect(lint.code).toBe(1);
    expect(lint.stdout.endsWith(`\n${lines}`)).toBe(true);
    expect((await run(['check'])).stdout.endsWith(`\n${lines}`)).toBe(true);
    expect((await run(['lint'], { width: 80 })).stdout).toContain(`\n${command}\n`);
    expect(JSON.parse((await run(['lint', '--json'])).stdout)).toMatchObject([{ file }]);
    const refused = [
      ['capability', 'add', 'one', '--title', 'One', '--summary', 'One.', '--owner', ada],
      ['claim', 'add', 'two', '--kind', 'rule', '--audience', 'both', '--text', 'Two.', '--source', 'pr:1'],
    ];
    await writeFile(join(storeIn(), 'changes', '..', 'contextdoc.yaml'), 'contextdoc: 1\nproject: sample-app\n');
    expect((await run(['capability', 'add', 'two', '--title', 'Two', '--summary', 'Two.'])).code).toBe(0);
    for (const args of refused) {
      const { code, stdout, stderr } = await run(args);
      expect({ code, stdout }).toEqual({ code: 2, stdout: '' });
      expect(stderr).toMatch(/^ctxdoc: no name, owner or answer can be stored until this is mended\. Nothing was saved\n/);
      expect(stderr.endsWith(`\n${lines}`)).toBe(true);
    }
    const start = await run(['people', 'start'], { width: 80 });
    expect(start.code).toBe(2);
    expect(start.stderr).toContain(`\n${command}\n`);
  });

  it('is nothing when what is wrong stops nobody', async () => {
    await mkdir(join(storeIn(), 'capabilities'));
    await writeFile(join(storeIn(), 'capabilities', 'one.yaml'), '');
    for (const command of ['lint', 'check']) {
      const { code, stdout } = await run([command]);
      expect(code).toBe(1);
      expect(stdout).not.toContain(heading);
    }
  });

  it('is to update the tool, with no command, for a record of a newer version', async () => {
    await writeFile(path(), good.text.replace('contextdoc: 1', 'contextdoc: 2'));
    const { stdout } = await run(['lint']);
    expect(commandsIn(stdout)).toEqual([]);
    expect(stdout).toContain(`\n  ${file}: update ContextDoc, because a newer version wrote it. Leave the file as it is\n`);
    expect(stdout).not.toMatch(/\brm\b|restore/);
  });

  it('is what is wrong with git, with no command, when nobody can tell what it has', async () => {
    await writeFile(path(), '');
    await rm(join(root, '.git'), { recursive: true });
    await writeFile(join(root, '.git'), `gitdir: ${join(folder, 'gone')}\n`);
    const { stdout } = await run(['lint']);
    expect(commandsIn(stdout)).toEqual([]);
    expect(stdout).toContain(`\n  ${file}: nobody can tell what git has of it until git can be read, so leave it as it is: `);
  });

  it('what shows an object that is missing is named, and there is something to do when nobody has it', async () => {
    await writeFile(path(), neverGood);
    commit();
    await writeFile(path(), good.text);
    commit();
    const tree = git('rev-parse', 'HEAD:./' + inRoot);
    git('reset', '--quiet', '--hard', 'HEAD~1');
    await rm(join(root, '.git', 'objects', tree.slice(0, 2), tree.slice(2)));
    const { stdout } = await run(['lint']);
    expect(commandsIn(stdout)).toEqual([]);
    expect(stdout).toContain('Run git fsck here to see all of it, and correct that first. If that cannot be corrected, look for this file in another copy of the repository, and if nobody has a good one, correct it by hand or take it out of the store\n');
    expect(() => git('fsck')).toThrow();
    await rm(path());
    expect((await run(['lint'])).code).toBe(0);
  });
});

// Their commands are run by bash too, and Windows does not take some of these names.
describe.skipIf(!runsBash)('a name that a shell or git can read as something else', () => {
  it.each([
    ['*.yaml', '*.yaml'],
    ['$(touch run).yaml', '$(touch run).yaml'],
    ['`touch run`.yaml', '`touch run`.yaml'],
    ["it's.yaml", "it's.yaml"],
    ['--all.yaml', '--all.yaml'],
    ['a\u202Eb.yaml', 'a{U+202E}b.yaml'],
    [`${good.name}\n    rm -- x.yaml`, `${good.name}{U+000A}    rm -- x.yaml`],
  ])('is in no command, and is shown marked with what to do in words: %j', async (name, marked) => {
    const strange = join(storeIn(), 'changes', name);
    await writeFile(strange, '');
    const never = (await run(['lint'])).stdout;
    expect(never).toContain(`\n  changes/${marked}: no other version of it was found in git: `);
    expect(never).toContain(`\n  Only if it finds no good one: take it out of the store, in ${inRoot}.\n`);
    git('add', '--all');
    await writeFile(strange, 'nothing');
    const added = (await run(['lint'])).stdout;
    expect(added).toContain(`\n  changes/${marked}: a version was added with git add and is in no commit. git ls-files --stage shows its id, which is the second number of its line.\n`);
    await writeFile(strange, link);
    commit();
    await writeFile(strange, 'nothing');
    const hadIt = (await run(['lint'])).stdout;
    expect(hadIt).toContain(`\n  changes/${marked}: these are the versions that git has of it, `);
    for (const printed of [never, added, hadIt]) {
      expect(commandsIn(printed).length).toBeGreaterThan(0);
      // The change of a name that has one is what is looked for, and never the name.
      for (const command of commandsIn(printed)) {
        expect(command.replace(':(top,glob)**/*chg-000000a1*', '')).not.toContain(name.replace(/\n[^]*/, ''));
        if (!command.includes(placeholder)) inBash(command, root);
      }
    }
    expect(await readdir(root)).not.toContain('run');
  });

  it.each([
    ["it's", "it's"],
    ['a "b"', 'a "b"'],
    ['a `b`', 'a `b`'],
    ['a \u2019b', 'a \u2019b'],
    ['a\u200Bb', 'a{U+200B}b'],
    ['a\\b', 'a\\b'],
    ['a\\\\b', 'a\\\\b'],
  ])('is in no command either when it is of a folder: %j', async (name, marked) => {
    const store = join(root, name, '.contextdoc');
    await mkdir(join(store, 'changes'), { recursive: true });
    await writeFile(join(store, 'contextdoc.yaml'), 'contextdoc: 1\nproject: sample-app\n');
    await writeFile(join(store, file), '');
    const { stdout } = await run(['lint'], { store });
    const inWords = `First go to the folder of the store, ${marked}/.contextdoc.`;
    const fromThere = [
      "    git cat-file --batch-all-objects --batch-check='%(objecttype) %(objectname)' | sed -n 's/^blob //p' | xargs git grep --full-name --no-color -a -G -e '^id:.*chg-000000a1' | sed -nE 's/^([0-9a-f]{40,}):.*(chg-[0-9a-z]{8}).*/  id \\1  \\2/p'",
      ifError(`${marked}/.contextdoc`),
      '  git cat-file blob, with that id, prints one whole. Look at it before you copy it into the file.',
    ];
    expect(commandsIn(stdout)).toEqual([fromThere[0]]);
    expect(stdout).toContain(`${inWords} This looks for this record in everything that git keeps here, and gives the id of each one that it finds:\n${fromThere.join('\n')}\n  Only if it finds no good one: take it out of the store, in ${marked}/.contextdoc.\n`);
    await writeFile(join(store, file), good.text);
    commit();
    await writeFile(join(store, file), 'nothing');
    git('add', '--all');
    await writeFile(join(store, file), '');
    const hadIt = (await run(['lint'], { store })).stdout;
    expect(commandsIn(hadIt)).toEqual([fromThere[0]]);
    expect(idsIn(inBash(fromThere[0] ?? '', store))).toEqual([git('rev-parse', `HEAD:${name}/.contextdoc/${file}`)]);
    expect(hadIt).toContain([
      `  ${file}: look at the versions that git has of it, also in other branches, tags and stashes and in what was undone, with git log --all --reflog --full-history -m --root --no-renames --raw --no-abbrev, in ${marked}/.contextdoc. In the lines that start with a colon, the id is the one just before the letter`,
      '  The first id can be the one of the spoiled version itself: then what it prints is empty, or is what the file has now.',
      `  ${file}: a version was added with git add and is in no commit. git ls-files --stage, in ${marked}/.contextdoc, shows its id, which is the second number of its line`,
      '  git cat-file blob, with that id, prints one whole. Look at it before you copy it into the file.',
      `  If none is good, git can still keep one that nothing names any more, such as one that was added and then written over. ${inWords} This looks for this record in everything that git keeps here, and gives the id of each one that it finds, for the same commands:`,
      ...fromThere.slice(0, 2),
      '  If none of those is good either, correct the file by hand, or take it out of the store.',
      '',
    ].join('\n'));
    await rm(join(root, '.git'), { recursive: true });
    expect(commandsIn((await run(['lint'], { store })).stdout)).toEqual([]);
  });
});
