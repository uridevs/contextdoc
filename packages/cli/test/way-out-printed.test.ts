import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment, type Terminal } from '../src/index.js';

// What the commands say to do in git with each file that stops them (ADR-0024). Each thing is done as it is printed, by a shell, with the
// real git, in a repository of its own whose path has spaces and a $. Which version is the good one is in way-out.test.ts.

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
  expect(git('rev-parse', '--show-toplevel')).toBe(root);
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
async function run(args: string[], { cwd = root, store = storeIn(), width }: { cwd?: string; store?: string; width?: number } = {}): Promise<Run> {
  let [stdout, stderr] = ['', ''];
  const system = systemEnvironment(cwd, env());
  delete system.terminal;
  const terminal: Terminal = { input: true, columns: () => width, ask: () => Promise.reject(new Error('it asked')) };
  const code = await runCli(['--store', store, ...args], {
    ...system,
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    ...(width !== undefined && { terminal }),
  });
  return { code, stdout, stderr };
}

/** The lines that are to be run: nothing else starts four spaces in. */
const commandsIn = (printed: string): string[] => printed.split('\n').filter((line) => /^ {4}\S/.test(line));

/** Does what lint prints, until it prints nothing to do. Gives all that was run. */
async function doWhatItSays(cwd: string, store = storeIn()): Promise<string[]> {
  const done: string[] = [];
  for (let times = 0; times < 3; times += 1) {
    // In a terminal, where the other lines are cut.
    const { stdout } = await run(['lint'], { cwd, store, width: 80 });
    const commands = commandsIn(stdout);
    if (commands.length === 0) return done;
    expect(stdout.replace(/\n {6}/g, '')).toContain(heading);
    expect(stdout.endsWith(`\n${last}\n`)).toBe(true);
    for (const command of commands) execFileSync('bash', ['-c', command], { cwd, env: { ...env(), GIT_PAGER: 'cat' }, stdio: ['ignore', 'pipe', 'pipe'] });
    done.push(...commands);
  }
  throw new Error(`there is always something to do: ${done.join('\n')}`);
}

const path = (at = root): string => join(storeIn(at), file);
const other = (): string => join(storeIn(), 'changes', '2026-12-17-chg-000000b1.yaml');
const link = good.text.replace(/delta:[^]*status/, 'delta: []\nstatus').replace('000000a1', '000000b1');
/** One of the list whose list no change left. */
const neverGood = good.text.replace(/ {4}add:[^]*status/, 'status');
const spoil = (): Promise<void> => writeFile(path(), good.text.replace(`- ${ada}\n`, `- ${pedro}\n`));

const runsBash = process.platform !== 'win32';

describe.skipIf(!runsBash)('what is printed is run as it is, by a shell', () => {
  const places: [string, () => string][] = [
    ['the root', () => root],
    ['a subfolder', () => join(root, 'src')],
    ['the folder of the store', () => storeIn()],
    ['outside the repository', () => folder],
  ];
  const states: [string, () => Promise<void>, RegExp][] = [
    ['not committed', async () => { await spoil(); }, /restore --source=[0-9a-f]{40} --staged --worktree -- /],
    ['added', async () => { await spoil(); git('add', '--all'); }, /restore --source=[0-9a-f]{40} --staged --worktree -- /],
    ['in a commit', async () => { await spoil(); commit(); }, /restore --source=[0-9a-f]{40} --staged --worktree -- /],
  ];
  const all = states.flatMap(([state, make, command]) => places.map(([place, from]) => [state, place, make, from, command] as const));

  it.each(all)('the good one is back, and another one that is not committed is as it was: %s, from %s', async (_state, _place, make, from, command) => {
    await writeFile(path(), good.text);
    await writeFile(other(), link);
    commit();
    await make();
    const changed = link.replace(/intent: .*/, 'intent: Another.');
    await writeFile(other(), changed);
    const done = await doWhatItSays(from());
    expect(done).toHaveLength(1);
    expect(done[0]).toMatch(command);
    expect(await readFile(path(), 'utf8')).toBe(good.text);
    expect(await readFile(other(), 'utf8')).toBe(changed);
    expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(git('diff', '--cached', '--name-only')).toBe(_state === 'in a commit' ? `${inRoot}/${file}` : '');
  });

  it.each(places)('the good one goes in an ordinary commit, when the wrong one was added with git add: from %s', async (_, from) => {
    await writeFile(path(), good.text);
    commit();
    await spoil();
    git('add', '--all');
    await writeFile(join(root, 'src', 'code.ts'), 'export const one = 2;\n');
    git('add', 'src');
    await doWhatItSays(from());
    git('commit', '--quiet', '--message', 'Change the code');
    expect(git('show', `HEAD:${inRoot}/${file}`)).toBe(good.text.trim());
    expect(git('show', 'HEAD:src/code.ts')).toBe('export const one = 2;');
  });

  it.each(places)('the good one is back from inside a merge commit, from %s', async (_, from) => {
    git('switch', '--quiet', '--create', 'other');
    await writeFile(join(root, 'other.txt'), 'other');
    commit();
    git('switch', '--quiet', 'main');
    await writeFile(join(root, 'main.txt'), 'main');
    commit();
    git('merge', '--quiet', '--no-commit', '--no-ff', 'other');
    await writeFile(path(), good.text);
    const merge = commit();
    expect(git('rev-list', '--parents', '--max-count=1', merge).split(' ')).toHaveLength(3);
    await writeFile(path(), '');
    commit();
    expect((await doWhatItSays(from())).join()).toContain(`--source=${merge} `);
    expect(await readFile(path(), 'utf8')).toBe(good.text);
  });

  it.each(places)('the good one is back in a clone that has only a part of the history, from %s', async (_, from) => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    commit();
    const clone = join(folder, 'the $HOME clone');
    gitAt(folder, 'clone', '--quiet', '--depth', '1', `file://${root}`, clone);
    const where = from().replace(root, clone);
    const done = await doWhatItSays(where, storeIn(clone));
    expect(done).toHaveLength(2);
    expect(done[0]).toMatch(/ fetch --unshallow$/);
    expect(await readFile(path(clone), 'utf8')).toBe(good.text);
  });

  it('says that there is nowhere to bring the rest of the history from, in a clone with a part of it and no remote', async () => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    commit();
    const clone = join(folder, 'the $HOME clone');
    gitAt(folder, 'clone', '--quiet', '--depth', '1', `file://${root}`, clone);
    gitAt(clone, 'remote', 'remove', 'origin');
    const { code, stdout } = await run(['lint'], { cwd: clone, store: storeIn(clone) });
    expect(code).toBe(1);
    expect(stdout).toContain(`  ${file}: git has only a part of its history here, and the good version can be in the rest. There is no remote to bring it from, so look for this file in another copy of the repository\n`);
    expect(commandsIn(stdout)).toEqual([]);
  });

  it('what was added is back, when only that is good', async () => {
    await writeFile(path(), good.text);
    git('add', '--all');
    await spoil();
    expect((await doWhatItSays(root))[0]).toMatch(/ restore --worktree -- /);
    expect(await readFile(path(), 'utf8')).toBe(good.text);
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
    await doWhatItSays(root);
    expect(await readFile(path(), 'utf8')).toBe(good.text);
    expect(git('ls-files', '--unmerged')).toBe('');
  });

  it.each(
    ([
      ['not added', () => undefined, [/^ {4}rm -- /]],
      ['added', () => { git('add', '--all'); }, [/^ {4}git -C .* rm -f -- /]],
      ['in a commit', () => { commit(); }, [/^ {4}git -C .* log --all --reflog -- /, /^ {4}git -C .* rm -f -- /]],
      ['in a commit, and no longer added', () => { commit(); git('rm', '--quiet', '--cached', `${inRoot}/${file}`); }, [/^ {4}git -C .* log --all --reflog -- /, /^ {4}rm -- /]],
    ] as [string, () => void, RegExp[]][]).flatMap(([state, then, expected]) => places.map(([place, from]) => [state, place, then, from, expected] as const)),
  )('the one that git never had good is taken out: %s, from %s', async (_state, _place, then, from, expected) => {
    await writeFile(path(), neverGood);
    await writeFile(other(), link);
    then();
    const done = await doWhatItSays(from());
    expect(done).toHaveLength(expected.length);
    expected.forEach((one, index) => { expect(done[index]).toMatch(one); });
    expect(await readdir(dirname(path()))).toEqual(['2026-12-17-chg-000000b1.yaml']);
    expect(git('ls-files')).not.toContain(file);
    expect((await run(['lint'])).code).toBe(0);
  });

  const onlyCopy = 'there is no other copy of it, so if somebody changed it by hand, undo that change and do not delete it. If nobody did, ';
  const correct = 'git never had it good: correct what is wrong in it, and take it out of the store';

  it.each<[string, () => void, string, RegExp[]]>([
    ['not added', () => undefined, `${onlyCopy}${correct} only if it never was a change record`, []],
    ['added', () => { git('add', '--all'); }, `${onlyCopy}${correct} and of what was added with git add only if it never was a change record`, []],
    ['in a commit', () => { commit(); }, `${correct} and of what was added with git add only if it never was a change record. Before, look at what the commits have of it`, [/ log --all --reflog -- /]],
  ])('nothing deletes a record that is not of the list, and one character mends it: %s', async (_state, then, said, expected) => {
    await writeFile(other(), link.replace('contextdoc: 1', 'contextdoc: a'));
    then();
    const { stdout } = await run(['lint']);
    expect(stdout).toContain(`\n  changes/2026-12-17-chg-000000b1.yaml: ${said}\n`);
    const commands = commandsIn(stdout);
    expect(commands).toHaveLength(expected.length);
    expected.forEach((one, index) => { expect(commands[index]).toMatch(one); });
    await writeFile(other(), link);
    expect((await run(['lint'])).code).toBe(0);
  });

  it('what is said before one of the list is deleted is that there is no other copy of it, and nothing of one that is empty', async () => {
    const said = 'git never had it good, so take it out of the store';
    await writeFile(path(), neverGood);
    expect((await run(['lint'])).stdout).toContain(`\n  ${file}: ${onlyCopy}${said}\n    rm -- `);
    await writeFile(path(), '');
    expect((await run(['lint'])).stdout).toContain(`\n  ${file}: ${said}\n    rm -- `);
  });

  it.each(places)('the commits that can have it good are shown, and nothing is changed, when the store was moved: from %s', async (_, from) => {
    await mkdir(join(root, 'old', 'changes'), { recursive: true });
    await writeFile(join(root, 'old', file), good.text);
    const old = commit();
    git('mv', `old/${file}`, `${inRoot}/${file}`);
    await writeFile(path(), '');
    commit();
    const { stdout } = await run(['lint'], { cwd: from() });
    expect(stdout).toContain(`\n  ${file}: nobody can tell from here which version is the good one, and commits have some that can be. Look at them before you change or take out anything\n`);
    const [command = '', ...others] = commandsIn(stdout);
    expect(others).toEqual([]);
    const shown = execFileSync('bash', ['-c', command], { cwd: from(), env: { ...env(), GIT_PAGER: 'cat' }, encoding: 'utf8' });
    expect(shown).toContain(`commit ${old}`);
    expect(shown).toContain(`old/${file}`);
    expect(await readFile(path(), 'utf8')).toBe('');
  });

  it('the commits that no branch has any more are shown too', async () => {
    await mkdir(join(root, 'old', 'changes'), { recursive: true });
    await writeFile(join(root, 'old', file), good.text);
    const old = commit();
    git('mv', `old/${file}`, `${inRoot}/${file}`);
    await writeFile(path(), '');
    git('add', '--all');
    git('commit', '--quiet', '--amend', '--message', 'Change');
    const [command = ''] = commandsIn((await run(['lint'])).stdout);
    expect(execFileSync('bash', ['-c', command], { cwd: root, env: { ...env(), GIT_PAGER: 'cat' }, encoding: 'utf8' })).toContain(`commit ${old}`);
  });

  it('what was corrected in the last commit comes back, and not what it had before', async () => {
    const list = peopleRecord({ id: 'c1', list: [ada] });
    await writeFile(join(storeIn(), 'changes', `${list.name}.yaml`), list.text);
    await writeFile(other(), link.replace(/intent: .*/, 'intent: Ask ada@example.com.'));
    commit();
    await writeFile(other(), link);
    commit();
    await writeFile(other(), '');
    expect(await doWhatItSays(root)).toHaveLength(1);
    expect(await readFile(other(), 'utf8')).toBe(link);
    expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it.each(['copy.yaml', "it's.yaml", file.slice('changes/'.length).replace('.yaml', '.yml')])('the commits are shown also for a file with another name: %s', async (name) => {
    await writeFile(path(), good.text);
    const old = commit();
    await rm(path());
    await writeFile(join(dirname(path()), name), '');
    const commands = commandsIn((await run(['lint'])).stdout);
    expect(commands).toHaveLength(1);
    expect(execFileSync('bash', ['-c', commands[0] ?? ''], { cwd: root, env: { ...env(), GIT_PAGER: 'cat' }, encoding: 'utf8' })).toContain(`commit ${old}`);
  });

  it('what was added is shown, when only that can be good', async () => {
    const second = peopleRecord({ id: 'a2', list: [ada, pedro], add: [ada], after: ['a1'] });
    await writeFile(path(), 'nothing');
    await writeFile(join(storeIn(), 'changes', `${second.name}.yaml`), second.text);
    commit();
    await writeFile(path(), good.text);
    git('add', '--all');
    await writeFile(path(), peopleRecord({ id: 'a1', list: [ada, 'Eve Example'], add: [ada] }).text);
    const { stdout } = await run(['lint']);
    const [command = '', ...others] = commandsIn(stdout);
    expect(others).toEqual([]);
    expect(stdout).toContain('nobody can tell from here whether what was added with git add is good');
    expect(execFileSync('bash', ['-c', command], { cwd: root, env: env(), encoding: 'utf8' })).toBe(good.text);
  });

  it('each one of several is done, from another repository', async () => {
    const second = peopleRecord({ id: 'a2', list: [ada, pedro], add: [pedro], after: ['a1'] });
    await writeFile(path(), good.text);
    await writeFile(join(storeIn(), 'changes', `${second.name}.yaml`), second.text);
    commit();
    for (const { name } of [good, second]) await writeFile(join(storeIn(), 'changes', `${name}.yaml`), '');
    const another = join(folder, 'another');
    await mkdir(another);
    gitAt(another, 'init', '--quiet');
    expect(await doWhatItSays(another)).toHaveLength(2);
    expect(await readFile(path(), 'utf8')).toBe(good.text);
    expect((await run(['lint'])).code).toBe(0);
  });
});

describe('what is printed', () => {
  it('is the same after each refusal and in check, whole also in a terminal, and not in --json', async () => {
    await writeFile(path(), good.text);
    const source = commit();
    await writeFile(path(), '');
    const command = `    git -C '${inRoot}/changes' restore --source=${source} --staged --worktree -- ':(literal)${good.name}.yaml'`;
    const lines = [heading, `  ${file}: put back the good version, which git has in a commit`, command, last, ''].join('\n');
    const lint = await run(['lint']);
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
});

// Windows takes none of these names.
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
    expect(never).toContain(`\n  changes/${marked}: git never had it good, so take it out of the store, in ${inRoot}\n`);
    git('add', '--all');
    expect((await run(['lint'])).stdout).toContain(`\n  changes/${marked}: git never had it good, so take it out of the store and of what was added with git add, in ${inRoot}\n`);
    await writeFile(strange, link);
    const its = commit();
    await writeFile(strange, 'nothing');
    const hadIt = (await run(['lint'])).stdout;
    expect(hadIt).toContain(`\n  changes/${marked}: put it back from git as commit ${its} has it, which is good, in ${inRoot}\n`);
    for (const printed of [never, hadIt]) {
      expect(commandsIn(printed)).toEqual([]);
      expect(printed).not.toMatch(/git -C|:\(literal\)/);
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
    expect(commandsIn(stdout)).toEqual([]);
    expect(stdout).toContain(`\n  ${file}: git never had it good, so take it out of the store, in ${marked}/.contextdoc\n`);
    // From inside, that name is not seen.
    expect(commandsIn((await run(['lint'], { store, cwd: join(root, name) })).stdout)).toEqual([`    rm -- .contextdoc/${file}`]);
  });
});
