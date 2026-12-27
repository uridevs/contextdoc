import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment, type Terminal } from '../src/index.js';

// What the commands say to do in git with each file that stops them (ADR-0024). Each thing is done as it is printed, by a shell, with the
// real git, in a repository of its own whose path has spaces and a $. Which files are named is in way-out.test.ts.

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

const placeholder = 'PUT_THE_ID_HERE';
const inBash = (command: string, cwd: string): string => execFileSync('bash', ['-c', command], { cwd, env: { ...env(), GIT_PAGER: 'cat' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** Every id that the commands of a file show: those of the commits, each in its line, and the one that was added. */
const idsIn = (shown: string): string[] => [...shown.matchAll(/^(?: {2}id )?([0-9a-f]{12,})(?: |$)/gm)].map(([, id]) => id ?? '');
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

const nothingChanged = 'Nothing was changed: that is not the id of a version of this file\n';

/**
 * Follows what is said of each file as a person does: sees the ids, looks at each one whole, and puts back the one that is good. Before,
 * every command is run as it is printed, and with ids that are not of that file, and nothing changes.
 */
async function follow(cwd: string, goodOf: Record<string, string>): Promise<string[]> {
  const done: string[] = [];
  for (const { file: its, commands } of await saidIn(cwd)) {
    const [see = '', put = ''] = commands.slice(-2);
    const lists = commands.slice(0, -2);
    expect(see.endsWith(` cat-file blob ${placeholder}`)).toBe(true);
    expect(put.startsWith(`id=${placeholder}; `)).toBe(true);
    expect(put.split(placeholder)).toHaveLength(2);
    const before = await everything();
    const ids = idsIn(lists.map((one) => inBash(one, cwd)).join('\n'));
    expect(() => inBash(see, cwd)).toThrow();
    const ofOthers = [git('rev-parse', 'HEAD:src/code.ts'), git('rev-parse', `:${inRoot}/contextdoc.yaml`), git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')];
    for (const id of [placeholder, '', 'HEAD', ...ofOthers]) expect(inBash(put.replace(placeholder, id), cwd)).toBe(nothingChanged);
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
    for (const its of ['HEAD:', ':']) expect(inBash((commands.at(-1) ?? '').replace(placeholder, git('rev-parse', `${its}${inRoot}/${file}`)), root)).toBe(nothingChanged);
    expect(await everything()).toEqual(before);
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
    expect(commandsIn(stdout).filter((one) => one.includes(' --all --reflog MERGE_HEAD '))).toHaveLength(2);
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
    expect(stdout).not.toContain('git add');
    expect(stdout).toContain(`\n  ${file}: no other version of it was found in git, so take it out of the store\n    rm -- `);
    expect(commandsIn(stdout)).toHaveLength(1);
  });

  it.each(places)('the good one is back in a clone that has only a part of the history, from %s', async (_, from) => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    commit();
    const clone = join(folder, 'the $HOME clone');
    gitAt(folder, 'clone', '--quiet', '--depth', '1', `file://${root}`, clone);
    const cwd = from().replace(root, clone);
    const [{ commands } = { commands: [] }] = await saidIn(cwd, storeIn(clone));
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatch(/ fetch --unshallow$/);
    inBash(commands[0] ?? '', cwd);
    const [{ commands: [log = '', see = '', put = ''] } = { commands: [] }] = await saidIn(cwd, storeIn(clone));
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
    gitAt(folder, 'clone', '--quiet', '--depth', '1', `file://${root}`, clone);
    gitAt(clone, 'remote', 'remove', 'origin');
    const { code, stdout } = await run(['lint'], { cwd: clone, store: storeIn(clone) });
    expect(code).toBe(1);
    expect(stdout).toContain(`  ${file}: git has only a part of its history here, and the good version can be in the rest. There is no remote to bring it from, so look for this file in another copy of the repository\n`);
    expect(commandsIn(stdout)).toEqual([]);
  });

  it.each(places)('the one that git never had is taken out, from %s', async (_, from) => {
    await writeFile(path(), neverGood);
    await writeFile(other(), link);
    const [{ commands: [command = '', ...others] } = { commands: [] }] = await saidIn(from());
    expect(others).toEqual([]);
    expect(command).toMatch(/^rm -- /);
    inBash(command, from());
    expect(await readdir(dirname(path()))).toEqual(['2026-12-17-chg-000000b1.yaml']);
    await isGood();
  });

  it.each<[string, () => void]>([
    ['a commit has it', () => { commit(); }],
    ['a commit has it, and it is no longer added', () => { commit(); git('rm', '--quiet', '--cached', `${inRoot}/${file}`); }],
  ])('nothing takes out one that git has, though it never was good: %s', async (_what, then) => {
    await writeFile(path(), neverGood);
    then();
    const { stdout } = await run(['lint']);
    expect(stdout).toContain('\n  If none is good, correct the file by hand, or take it out of the store.\n');
    expect(stdout).not.toMatch(/\brm\b/);
    await follow(root, { [file]: neverGood });
    expect(await readFile(path(), 'utf8')).toBe(neverGood);
  });

  const onlyCopy = 'no other copy of it was found, so if somebody changed it by hand, undo that change and do not delete it. If nobody did, ';

  it('nothing deletes a record that is not of the list, and one character mends it', async () => {
    await writeFile(other(), link.replace('contextdoc: 1', 'contextdoc: a'));
    const { stdout } = await run(['lint']);
    expect(stdout).toContain(`\n  changes/2026-12-17-chg-000000b1.yaml: ${onlyCopy}correct what is wrong in it, and take it out of the store only if it never was a change record\n`);
    expect(commandsIn(stdout)).toEqual([]);
    await writeFile(other(), link);
    await isGood();
  });

  it('nothing deletes one that git never had when the changed one can be the one before it', async () => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(secondPath(), second.text);
    await writeFile(path(), peopleRecord({ id: 'a1', list: [ada, 'Eve Example'] }).text);
    const { stdout } = await run(['lint']);
    expect(commandsIn(stdout)).toEqual([]);
    expect(stdout).toContain(`\n  ${secondFile}: no other version of it was found in git. If this file is as it was, what somebody changed can be in what it comes after: ${file}. Compare that with what git has of it, and do not change this one. Only if they are as they were, take this one out of the store, in ${inRoot}\n`);
  });

  it('what is said before one of the list is deleted is that no other copy of it was found, and nothing of one that is empty', async () => {
    await writeFile(path(), neverGood);
    expect((await run(['lint'])).stdout).toContain(`\n  ${file}: ${onlyCopy}take it out of the store\n    rm -- `);
    await writeFile(path(), '');
    expect((await run(['lint'])).stdout).toContain(`\n  ${file}: no other version of it was found in git, so take it out of the store\n    rm -- `);
  });

  const inFolder = `git -C '${inRoot}/changes'`;
  const log = 'log --all --reflog --full-history -m --root --no-renames';
  const spec = "':(top,glob)**/*chg-000000a1*'";
  const ids = "sed -E -e '/^:([^ ]+ ){3}0+ /d' -e 's/^:([^ ]+ ){3}([^ ]+) [A-Z][0-9]*[[:space:]]+/  id \\2  /'";
  const putBack = (isOfIt: string): string => `    id=PUT_THE_ID_HERE; if ${inFolder} cat-file -e "$id^{blob}" 2>/dev/null && ${isOfIt} | grep -q .; then ${inFolder} cat-file blob "$id" > '${inRoot}/${file}' && ${inFolder} add -- ':(literal)${good.name}.yaml'; else echo 'Nothing was changed: that is not the id of a version of this file'; fi`;
  const find = `${inFolder} ${log} --format=%h --find-object="$id" -- ${spec}`;
  const none = '  If none is good, correct the file by hand, or take it out of the store.';

  it('says what each thing that is printed is for, and what the person sees', async () => {
    await writeFile(path(), good.text);
    commit();
    await writeFile(path(), '');
    const { stdout } = await run(['lint']);
    expect(stdout).toContain([
      heading,
      `  ${file}: these are the versions that git has of it, also in other branches, tags and stashes and in what was undone, from the newest, each one with its id:`,
      `    ${inFolder} ${log} --raw --abbrev=12 --no-color --date=iso --format='%n%ad, %an: %s' -- ${spec} | ${ids}`,
      '  Look at one whole before you put it back, with its id in place of PUT_THE_ID_HERE:',
      `    ${inFolder} cat-file blob PUT_THE_ID_HERE`,
      '  Put back the good one, with the same id:',
      putBack(find),
      none,
      last,
      '',
    ].join('\n'));
    const id = git('rev-parse', '--short=12', `HEAD:${inRoot}/${file}`);
    expect(inBash(commandsIn(stdout)[0] ?? '', root)).toMatch(new RegExp(`^\\n\\d{4}-\\d\\d-\\d\\d [^,]+, ${ada}: Change\\n\\n?  id ${id}  .*${good.name}\\.yaml\\n$`));
  });

  it('says of one that was only added that it is in no commit, and gives its id', async () => {
    await writeFile(path(), good.text);
    git('add', '--all');
    await writeFile(path(), '');
    const added = `    ${inFolder} rev-parse --short=12 ':./${good.name}.yaml'`;
    const isAdded = `{ ${find}; ${inFolder} ls-files --stage -- ':(literal)${good.name}.yaml' | grep " $(${inFolder} rev-parse "$id") "; }`;
    const rest = ['  Look at one whole before you put it back, with its id in place of PUT_THE_ID_HERE:', `    ${inFolder} cat-file blob PUT_THE_ID_HERE`, '  Put back the good one, with the same id:', putBack(isAdded), none, last, ''];
    expect((await run(['lint'])).stdout).toContain([heading, `  ${file}: a version was added with git add and is in no commit. This gives its id:`, added, ...rest].join('\n'));
    await writeFile(path(), 'nothing');
    git('commit', '--quiet', '--message', 'Good');
    await writeFile(path(), neverGood);
    git('add', '--all');
    await writeFile(path(), '');
    expect((await run(['lint'])).stdout).toContain(['  Besides, a version was added with git add and is in no commit, so it is not there. This gives its id:', added, ...rest].join('\n'));
  });

  it.each(['copy.yaml', "it's.yaml", file.slice('changes/'.length).replace('.yaml', '.yml')])('the versions are shown also for a file with another name: %s', async (name) => {
    await writeFile(path(), good.text);
    commit();
    await rm(path());
    const strange = join(dirname(path()), name);
    await writeFile(strange, '');
    const { stdout } = await run(['lint']);
    const [list = '', see = '', ...others] = commandsIn(stdout);
    expect(others).toEqual([]);
    expect(stdout).toContain('  To put back the good one, copy what that prints into the file.\n');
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
    const command = commandsIn(lines).at(-1) ?? '';
    expect(command).toMatch(/^ {4}id=/);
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
    expect(never).toContain(`\n  changes/${marked}: no other version of it was found in git, so take it out of the store, in ${inRoot}\n`);
    git('add', '--all');
    await writeFile(strange, 'nothing');
    const added = (await run(['lint'])).stdout;
    expect(added).toContain(`\n  changes/${marked}: a version was added with git add and is in no commit. git ls-files --stage shows its id, which is the second number of its line.\n`);
    await writeFile(strange, link);
    commit();
    await writeFile(strange, 'nothing');
    const hadIt = (await run(['lint'])).stdout;
    expect(hadIt).toContain(`\n  changes/${marked}: these are the versions that git has of it, `);
    expect(commandsIn(never)).toEqual([]);
    for (const printed of [added, hadIt]) {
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
    expect(commandsIn(stdout)).toEqual([]);
    expect(stdout).toContain(`\n  ${file}: no other version of it was found in git, so take it out of the store, in ${marked}/.contextdoc\n`);
    await writeFile(join(store, file), good.text);
    commit();
    await writeFile(join(store, file), 'nothing');
    git('add', '--all');
    await writeFile(join(store, file), '');
    const hadIt = (await run(['lint'], { store })).stdout;
    expect(commandsIn(hadIt)).toEqual([]);
    expect(hadIt).toContain([
      `  ${file}: look at the versions that git has of it, also in other branches, tags and stashes and in what was undone, with git log --all --reflog --full-history -m --root --no-renames --raw --no-abbrev, in ${marked}/.contextdoc. In the lines that start with a colon, the id is the one just before the letter`,
      `  ${file}: a version was added with git add and is in no commit. git ls-files --stage, in ${marked}/.contextdoc, shows its id, which is the second number of its line`,
      '  git cat-file blob, with that id, prints one whole. Look at it before you copy it into the file.',
      '  If none is good, correct the file by hand, or take it out of the store.',
      '',
    ].join('\n'));
    await rm(join(root, '.git'), { recursive: true });
    // From inside, that name is not seen.
    expect(commandsIn((await run(['lint'], { store, cwd: join(root, name) })).stdout)).toEqual([`    rm -- .contextdoc/${file}`]);
  });
});
