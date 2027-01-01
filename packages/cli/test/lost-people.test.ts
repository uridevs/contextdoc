import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { peopleRecord, type PeopleRecordCase } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment } from '../src/index.js';
import { expectOwnRepository } from './own-repository.js';

// A record of the list of who can answer that is not there (ADR-0024, "What is missing, and what cannot be read"): what the questions say
// of it, and the commands that they print, run as they are printed. The terminal is a false one here.

const [ada, marta, pedro] = ['Ada Example', 'Marta Example', 'Pedro Example'];
const forAgents = 'A person has to answer this. If you are an agent, stop and ask them to run it.';
let folder: string;
let workspace: string;
const at = (path: string): string => join(workspace, ...path.split('/'));
const env = (): Record<string, string | undefined> => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: join(folder, 'no-such-config'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: folder,
  CLAUDE_CODE_CHILD_SESSION: undefined,
  CODEX_CI: undefined,
  CONTEXTDOC_ACTOR_NAME: undefined,
  CONTEXTDOC_STORE: undefined,
});
const git = (...args: string[]): string => execFileSync('git', args, { cwd: workspace, env: env(), encoding: 'utf8' }).trim();
const commit = (): void => {
  git('add', '--all');
  git('commit', '--quiet', '-m', 'Change the store');
};

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-lost-')));
  workspace = join(folder, 'project');
  await mkdir(workspace);
  git('init', '--quiet');
  expectOwnRepository(git('rev-parse', '--show-toplevel'), workspace);
  git('config', 'user.name', pedro);
  git('config', 'user.email', 'pedro@example.com');
  expect((await run(['init'], 'nobody')).code).toBe(0);
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

interface Run {
  code: number;
  /** All that was printed, with each line that goes on put back in its own, and the question. */
  printed: string;
  /** What was asked, alone. */
  prompt: string;
}

async function run(args: string[], answer: 'y' | '' | 'nobody' = 'y', cwd = workspace): Promise<Run> {
  let [printed, prompt] = ['', ''];
  const system = systemEnvironment(cwd, env());
  delete system.terminal;
  const code = await runCli(args, {
    ...system,
    platform: 'linux',
    stdout: (text) => { printed += text; },
    stderr: (text) => { printed += text; },
    ...(answer !== 'nobody' && { terminal: { input: true, columns: () => 80, ask: (question) => ((prompt = question), Promise.resolve({ is: 'typed', text: answer })) } }),
  });
  return { code, printed: printed.replace(/\n {6}/g, ''), prompt };
}

async function record(one: PeopleRecordCase): Promise<string> {
  const { name, text } = peopleRecord(one);
  await mkdir(at('.contextdoc/changes'), { recursive: true });
  await writeFile(at(`.contextdoc/changes/${name}.yaml`), text);
  return `changes/${name}.yaml`;
}
const lose = (file: string): Promise<void> => rm(at(`.contextdoc/${file}`));
const endsWell = async (): Promise<void> => {
  for (const command of ['check', 'lint']) expect(await run([command], 'nobody')).toMatchObject({ code: 0 });
};
const newRecord = async (before: string[]): Promise<string> => {
  const [name = ''] = (await readdir(at('.contextdoc/changes'))).filter((one) => !before.includes(`changes/${one}`));
  return readFile(at(`.contextdoc/changes/${name}`), 'utf8');
};
const search = (id: string, where = '.contextdoc/changes'): string =>
  `git -C ${where} --no-pager log --all --reflog --full-history -m --root --no-renames --diff-filter=AM --no-color --date=iso --format='  id %H  %ad, %an: %s' -- '*${id}*'`;
const back = (id: string, where = '.contextdoc/changes'): string => `git -C ${where} checkout PUT_THE_ID_HERE -- '*${id}*'`;
const stores = 'A yes stores that it is lost, and then check and lint do not name it any more.';

const three: PeopleRecordCase[] = [
  { id: 'a1', list: [pedro] },
  { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] },
  { id: 'a3', after: ['a2'], list: [ada, marta, pedro], add: [marta] },
];
const saveAll = async (records: PeopleRecordCase[]): Promise<string[]> => {
  const files: string[] = [];
  for (const one of records) files.push(await record(one));
  return files;
};

describe('the question of a change of the list, while one of its records is not there', () => {
  it('names it first, with how to put it back from git, and what a yes stores', async () => {
    const [first = '', second = ''] = await saveAll(three);
    await lose(first);
    const { printed, prompt } = await run(['people', 'add', 'Ana Example'], '');
    expect(printed).toContain(
      [
        ...[forAgents, '', 'One of the records of the list of who can answer is not there, and another one comes after it:', `  chg-000000a1, which ${second} comes after`],
        ...['If it can be found, do not answer yes: press Enter, which saves nothing, and put it back.'],
        ...['  This looks for chg-000000a1 in git, and gives the id of each commit that has it:', `    ${search('chg-000000a1')}`],
        ...['  This puts it back, with one of those ids in place of PUT_THE_ID_HERE. Do not run it if a file there already has that change in its name:', `    ${back('chg-000000a1')}`],
        ...['  If git gives no id, look for it in another copy of the repository.', stores, '', 'The whole list of who can answer for the claims, as a yes leaves it:'],
      ].join('\n'),
    );
    expect(prompt).toBe('Add 1 person to the list of who can answer, and store that 1 of its records is lost? Only y or yes does both: ');
  });

  it('names each one when they are several', async () => {
    const files = await saveAll([...three, { id: 'b3', after: ['a1'], list: [ada, marta, pedro], add: [ada, marta] }]);
    await lose(files[0] ?? '');
    await lose(files[1] ?? '');
    const { printed, prompt } = await run(['people', 'remove', marta], '');
    expect(printed).toContain(
      `\n2 of the records of the list of who can answer are not there, and others come after them:\n  chg-000000a1, which ${files[3] ?? ''} comes after\n  chg-000000a2, which ${files[2] ?? ''} comes after\nIf they can be found, do not answer yes: press Enter, which saves nothing, and put them back.\n`,
    );
    for (const id of ['chg-000000a1', 'chg-000000a2']) for (const command of [search(id), back(id)]) expect(printed).toContain(`\n    ${command}\n`);
    expect(printed).toContain('\nA yes stores that they are lost, and then check and lint do not name them any more.\n');
    expect(prompt).toBe('Remove 1 person from the list of who can answer, and store that 2 of its records are lost? Only y or yes does both: ');
  });

  it('says nothing of it when they are all there', async () => {
    await saveAll(three);
    const { printed, prompt } = await run(['people', 'add', 'Ana Example'], '');
    expect(printed).not.toContain('is not there');
    expect(printed).not.toContain('No record that is there');
    expect(printed).not.toContain('PUT_THE_ID_HERE');
    expect(prompt).toBe('Add 1 person to the list of who can answer? Only y or yes adds them: ');
  });

  it.each<[string, string[], number, string]>([
    ['nothing else changes', ['add', pedro], 0, 'Leave the list of who can answer as it is, and store that 1 of its records is lost? Only y or yes does it: '],
    ['somebody stays out', ['add', 'Ana Example'], 1, 'Add 1 person to the list of who can answer, leave 2 others out of it, and store that 1 of its records is lost? Only y or yes does all of it: '],
    ['somebody is removed and another one stays out', ['remove', ada], 1, 'Remove 1 person from the list of who can answer, leave 1 other out of it, and store that 1 of its records is lost? Only y or yes does all of it: '],
    ['the list is settled and nobody comes in', ['add', pedro], 1, 'Settle the list of who can answer as it is shown, leave 2 people out of it, and store that 1 of its records is lost? Only y or yes does all of it: '],
  ])('asks for all that a yes does: %s', async (_what, args, gone, asked) => {
    const files = await saveAll(three);
    await lose(files[gone] ?? '');
    const result = await run(['people', ...args]);
    expect(result).toMatchObject({ code: 0, prompt: asked });
    expect(await newRecord(files)).toContain(`    lost:\n      - chg-000000a${String(gone + 1)}\n`);
    await endsWell();
  });

  const addedByNone = 'No record that is there says who added these, and what they answered counts:';

  it('says under the whole list who counts only because that record is not there', async () => {
    const [first = ''] = await saveAll([{ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, marta, pedro], add: [ada] }]);
    await lose(first);
    const { printed } = await run(['people', 'add', marta], '');
    expect(printed).toContain(`as a yes leaves it:\n  ${ada}\n  ${marta}\n  ${pedro}\n${addedByNone}\n  ${marta}\n  ${pedro}\n`);
  });

  it('says so in people start too', async () => {
    const [first = ''] = await saveAll([{ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] }, { id: 'b1', list: [marta] }]);
    await lose(first);
    const { printed } = await run(['people', 'start'], '');
    expect(printed).toContain(`as a yes leaves it:\n  ${pedro}\n${addedByNone}\n  ${pedro}\nNot on it,`);
  });

  it('is the same for people start', async () => {
    const files = await saveAll([{ id: 'a1', list: [pedro] }, { id: 'a2', after: ['a1'], list: [ada, pedro], add: [ada] }, { id: 'a3', after: ['a2'], list: [ada], add: [], remove: [pedro] }]);
    await lose(files[1] ?? '');
    const { code, printed, prompt } = await run(['people', 'start']);
    expect(code).toBe(0);
    expect(printed).toContain(`${forAgents}\n\nOne of the records of the list of who can answer is not there, and another one comes after it:\n  chg-000000a2, which ${files[2] ?? ''} comes after\n`);
    expect(printed).toContain(`\n    ${search('chg-000000a2')}\n`);
    expect(printed).toContain(`\n${stores}\n\nThe whole list`);
    expect(prompt).toBe('Start the list of who can answer, and store that 1 of its records is lost? Only y or yes does both: ');
    expect(await newRecord(files)).toContain('    lost:\n      - chg-000000a2\n');
    await endsWell();
  });
});

describe('the commands that the question prints', () => {
  const inBash = (command: string, cwd = workspace): string => execFileSync('bash', ['-c', command], { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commands = (printed: string): string[] => printed.split('\n').filter((line) => line.startsWith('    git ')).map((line) => line.trim());

  it.each<[string, string, string]>([
    ['from the folder of the store', '', '.contextdoc'],
    ['from another folder', 'src', '.contextdoc'],
    ['with a store whose folder has spaces', '', 'my store'],
  ])('find it and put it back as it was: %s', async (_what, from, its) => {
    const files = await saveAll(three);
    if (its !== '.contextdoc') git('mv', '-k', '.contextdoc', its);
    if (its !== '.contextdoc') await rename(at('.contextdoc'), at(its));
    commit();
    const lost = at(`${its}/${files[0] ?? ''}`);
    const good = await readFile(lost, 'utf8');
    await rm(lost);
    commit();
    const cwd = from === '' ? workspace : at(from);
    await mkdir(cwd, { recursive: true });
    const store = ['--store', from === '' ? its : `../${its}`];
    const [find = '', put = ''] = commands((await run(['people', 'add', pedro, ...store], '', cwd)).printed);
    const ids = [...inBash(find, cwd).matchAll(/^ {2}id ([0-9a-f]{40}) /gm)].map(([, id]) => id);
    expect(ids).toEqual([git('rev-parse', 'HEAD~1')]);
    // With no id chosen it changes nothing.
    expect(() => inBash(put, cwd)).toThrow();
    inBash(put.replace('PUT_THE_ID_HERE', ids[0] ?? ''), cwd);
    expect(await readFile(lost, 'utf8')).toBe(good);
    for (const command of ['check', 'lint']) expect(await run([command, ...store], 'nobody', cwd)).toMatchObject({ code: 0 });
  });

  it('are said in words when a shell could read the folder as something else', async () => {
    const files = await saveAll(three);
    await lose(files[0] ?? '');
    const odd = at("it's");
    // Not with mv: on Windows it is a program that reads its own command line, and it can take the ' away.
    await rename(at('.contextdoc'), odd);
    const { printed } = await run(['people', 'add', pedro, '--store', odd], '');
    expect(commands(printed)).toEqual([]);
    expect(printed).toContain("  Look for chg-000000a1 with git log --all --full-history, in it's/changes, and put it back with git checkout, but not over another file.\n");
  });
});

describe('check and lint', () => {
  it.each(['check', 'lint'])('name who can answer now, one in each line, and what to do: %s', async (command) => {
    const [first = '', second = ''] = await saveAll(three);
    await lose(first);
    const { code, printed } = await run([command], 'nobody');
    expect(code).toBe(1);
    expect(printed).toContain(
      `${second}: comes after change chg-000000a1, which has no change record: put it back, for example from git but not over another file. If nobody has that record, leave this file as it is: any change of the list stores that it is lost, also ctxdoc people add with a name that is already on it. Name there too whoever would stay out and has to stay on the list. Only these can answer now, and change the list:\n  ${ada}\n  ${marta}\n  ${pedro}\n`,
    );
    expect(printed).not.toContain('does not change without it');
    // At 80 columns, ordinary wrapping must rejoin to the pipe's original sentence.
    expect(await run([command], '')).toEqual({ code: 1, printed, prompt: '' });
  });
});
