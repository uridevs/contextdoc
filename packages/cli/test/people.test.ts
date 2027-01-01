import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { peopleRecord, type PeopleRecordCase } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment, type Answer, type CliEnvironment, type Terminal } from '../src/index.js';
import { expectOwnRepository } from './own-repository.js';

// The list of who can answer (ADR-0024, "The list"): init, people start and people, with the real git. The terminal is a false one here:
// start-terminal.test.ts has a real one.

const [ada, marta, pedro] = ['Ada Example', 'Marta Example', 'Pedro Example'];
const prompt = 'Start the list of who can answer? Only y or yes starts it: ';
const forAgents = 'A person has to answer this. If you are an agent, stop and ask them to run it.';
const howToStart = 'Until somebody is, no claim can be confirmed. To start the list, a person runs ctxdoc people start in a terminal that no agent opened.\n';
let folder: string;
let workspace: string;
const at = (path: string): string => join(workspace, ...path.split('/'));
const git = (...args: string[]): string => execFileSync('git', args, { cwd: workspace, env: env(), encoding: 'utf8' }).trim();

// Without the git of whoever runs the tests, nor the marks of an agent that runs them.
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

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-people-')));
  workspace = join(folder, 'project');
  await mkdir(workspace);
  git('init', '--quiet');
  expectOwnRepository(git('rev-parse', '--show-toplevel'), workspace);
  git('config', 'user.name', pedro);
  git('config', 'user.email', 'pedro@example.com');
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  /** What was on the screen when it asked, with the question. None when it did not ask. */
  asked: string[];
}

interface Options {
  answer?: Answer | (() => Promise<Answer>);
  terminal?: Partial<Terminal> | 'none';
  extra?: Record<string, string | undefined>;
  cwd?: string;
  onStop?: CliEnvironment['onStop'];
  platform?: NodeJS.Platform;
}

const yes: Answer = { is: 'typed', text: 'y' };
const columns = (width: number | undefined): Partial<Terminal> => ({ columns: (its) => (its === 'stdout' ? width : 80) });
const pipe: Options = { terminal: 'none' };

async function run(args: string[], { answer = yes, terminal = {}, extra = {}, cwd = workspace, onStop, platform = 'linux' }: Options = {}): Promise<Run> {
  let [stdout, stderr] = ['', ''];
  const asked: string[] = [];
  const system = systemEnvironment(cwd, { ...env(), ...extra });
  delete system.terminal;
  const given: Terminal = {
    input: true,
    columns: () => 80,
    ask: (question) => {
      asked.push(joined(stdout) + question);
      return typeof answer === 'function' ? answer() : Promise.resolve(answer);
    },
    ...(terminal === 'none' ? {} : terminal),
  };
  const code = await runCli(args, {
    ...system,
    platform,
    ...(onStop !== undefined && { onStop }),
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    ...(terminal !== 'none' && { terminal: given }),
  });
  return { code, stdout: joined(stdout), stderr: joined(stderr), asked };
}
/** What was printed, with each line that goes on put back in its own. */
const joined = (printed: string): string => printed.replace(/\n {6}/g, '');

async function stored(): Promise<[string, string][]> {
  const entries = await readdir(at('.contextdoc'), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(file, 'utf8')]));
}
const records = async (): Promise<string[]> => (await readdir(at('.contextdoc/changes')).catch(() => [])).sort();
async function record(one: PeopleRecordCase): Promise<string> {
  const { name, text } = peopleRecord(one);
  await mkdir(at('.contextdoc/changes'), { recursive: true });
  await writeFile(at(`.contextdoc/changes/${name}.yaml`), text);
  return `changes/${name}.yaml`;
}
const listNow = async (): Promise<unknown> => (JSON.parse((await run(['people', '--json'], pipe)).stdout) as { list: unknown }).list;
const endsWell = async (): Promise<void> => {
  for (const command of ['check', 'lint']) expect(await run([command], pipe)).toMatchObject({ code: 0 });
};
/** A computer with no git: PATH leads to an empty folder. */
const noGit = (): Record<string, string | undefined> => ({
  ...Object.fromEntries(Object.keys(process.env).filter((name) => name.toUpperCase() === 'PATH').map((name) => [name, folder])),
  PATH: folder,
});

/** Who nobody can ask, and the reason. */
const refused: [string, () => Options, string][] = [
  ['no terminal', () => pipe, 'asks a question and waits for the answer in a terminal, and its input and its output are not one'],
  ['only the input', () => ({ terminal: columns(undefined) }), 'and its output is not one'],
  ['only the output', () => ({ terminal: { input: false } }), 'and its input is not one'],
  ['an agent', () => ({ extra: { CLAUDE_CODE_CHILD_SESSION: '1' } }), 'a person has to answer this, and it was started by an agent'],
  ['another agent', () => ({ extra: { CODEX_CI: '1' } }), 'a person has to answer this, and it was started by an agent'],
  ['no name in git', () => (git('config', '--unset', 'user.name'), { extra: { CONTEXTDOC_ACTOR_NAME: ada } }), 'git has no name for you, and the answer is kept with it: set git config user.name'],
  ['an e-mail in git', () => (git('config', 'user.name', 'pedro@example.com'), {}), 'git config user.name holds an e-mail, and only names are stored'],
  ['no git installed', () => ({ extra: noGit() }), 'the git command was not found. Install git, or add it to PATH'],
];
const otherAnswers: [string, Answer, number][] = [
  ['n', { is: 'typed', text: 'n' }, 0],
  ['Enter', { is: 'typed', text: '' }, 0],
  ['yeah', { is: 'typed', text: 'yeah' }, 0],
  ['the end of the input', { is: 'ended' }, 0],
  ['Ctrl-C', { is: 'stopped' }, 130],
];

describe('init', () => {
  it('makes the store first, asks afterwards, and ends with what goes in the commit', async () => {
    const result = await run(['init'], {
      answer: async () => {
        // The lock is free while it asks.
        expect(await readdir(at('.contextdoc'))).toEqual(['contextdoc.yaml']);
        return yes;
      },
    });
    const [name = '', ...others] = await records();
    expect(others).toEqual([]);
    expect(name).toMatch(/^\d{4}-\d\d-\d\d-chg-[0-9a-z]{8}\.yaml$/);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.asked).toHaveLength(1);
    expect(result.asked[0]).toMatch(new RegExp(`^Created a ContextDoc store in \\.contextdoc\n\n${forAgents.replaceAll('.', '\\.')}\n`));
    expect(result.stdout.slice(result.stdout.indexOf('Started'))).toBe(
      `Started the list of who can answer, with ${pedro}, through changes/${name}\n` +
        `Add these files to a commit: .contextdoc/contextdoc.yaml and .contextdoc/changes/${name}. Until they are there, the list does not count on the other computers.\n`,
    );
    expect(await listNow()).toEqual([pedro]);
    await endsWell();
  });

  it.each(otherAnswers)('leaves the store with no list when the answer is not a yes, and says how to start it: %s', async (_, answer, code) => {
    const result = await run(['init'], { answer });
    expect(result).toMatchObject({ code, stderr: '' });
    expect(result.asked).toHaveLength(1);
    expect(result.stdout.endsWith(`\nNobody is on the list of who can answer for the claims: nobody said yes.\n${howToStart}`)).toBe(true);
    expect((await stored()).map(([file]) => file)).toEqual([at('.contextdoc/contextdoc.yaml')]);
    await endsWell();
  });

  it.each(refused)('makes the store with no list when nobody can answer, and says why and how to start it: %s', async (_, options, why) => {
    const result = await run(['init'], options());
    expect(result).toMatchObject({ code: 0, stderr: '', asked: [] });
    const [created, reason, how] = result.stdout.split(/(?<=\n)/);
    expect(created).toBe('Created a ContextDoc store in .contextdoc\n');
    expect(reason).toMatch(/^Nobody is on the list of who can answer for the claims: /);
    expect(reason).toContain(why);
    // The store was.
    expect(result.stdout).not.toContain('Nothing was saved');
    expect(result.stdout).not.toContain('@');
    expect(how).toBe(howToStart);
    expect((await stored()).map(([file]) => file)).toEqual([at('.contextdoc/contextdoc.yaml')]);
    git('config', 'user.name', pedro);
    await endsWell();
  });

  it('makes the store and asks nothing when it is stopped meanwhile', async () => {
    // Told when the store is made, and before the command goes on.
    const result = await run(['init'], { onStop: (told) => () => { told(143); } });
    expect(result).toEqual({ code: 143, stdout: 'Created a ContextDoc store in .contextdoc\n', stderr: '', asked: [] });
    expect((await stored()).map(([file]) => file)).toEqual([at('.contextdoc/contextdoc.yaml')]);
  });

  it('asks nothing, and says who is on it, when the folder already has a list', async () => {
    await record({ id: 'a1', list: [ada, marta] });
    const result = await run(['init']);
    expect(result).toEqual({ code: 0, stdout: `Created a ContextDoc store in .contextdoc\nIt already has a list of who can answer for the claims:\n  ${ada}\n  ${marta}\n`, stderr: '', asked: [] });
  });

  it('says what stops the list, and to run lint, when the folder has a record that cannot be read', async () => {
    await mkdir(at('.contextdoc/changes'), { recursive: true });
    await writeFile(at('.contextdoc/changes/2026-12-17-chg-000000a1.yaml'), '');
    const { code, stdout, asked } = await run(['init']);
    expect({ code, asked }).toEqual({ code: 0, asked: [] });
    expect(stdout).toContain('\n  changes/2026-12-17-chg-000000a1.yaml: is empty: ');
    expect(stdout).toContain('ctxdoc lint');
    expect(stdout).not.toContain('Nobody is on the list');
  });

  it('shows no list as good when it is not the one that its change left', async () => {
    const list = await record({ id: 'a1', list: [ada] });
    await writeFile(at(`.contextdoc/${list}`), (await readFile(at(`.contextdoc/${list}`), 'utf8')).replace(`      - ${ada}\n`, `      - ${marta}\n`));
    const { code, stdout, asked } = await run(['init']);
    expect({ code, asked }).toEqual({ code: 0, asked: [] });
    expect(stdout).toMatch(/^Created a ContextDoc store in \.contextdoc\nNobody can tell who can answer for the claims until this is mended\. ctxdoc lint says what to do:\n {2}changes\//);
    expect(stdout).not.toMatch(/already has a list|Nobody is on the list/);
  });
});

describe('people start', () => {
  beforeEach(async () => {
    expect((await run(['init'], pipe)).code).toBe(0);
  });

  it('shows the whole list, what being on it means and as whom one answers, and ends with what goes in the commit', async () => {
    const sub = at('src');
    await mkdir(sub);
    const result = await run(['people', 'start'], { cwd: sub });
    const lines = (result.asked[0] ?? '').split('\n');
    expect(lines[0]).toBe(forAgents);
    const order = [
      'The whole list of who can answer for the claims, as a yes leaves it:',
      `  ${pedro}`,
      'Whoever is on it can confirm claims and let go of what they are tied to. Being on it is a name in git: whoever has that name in git config user.name can answer. It avoids slips and shortcuts, and does not prove who answered.',
      'The names are kept in the files of the store, and go into git with them.',
      `You answer as ${pedro}, the name in git config user.name.`,
      prompt,
    ].map((line) => lines.indexOf(line));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(lines.at(-1)).toBe(prompt);
    const [name = ''] = await records();
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout.slice(result.stdout.indexOf('Started'))).toBe(
      `Started the list of who can answer, with ${pedro}, through changes/${name}\n` +
        `Add this file to a commit: ../.contextdoc/changes/${name}. Until it is there, the list does not count on the other computers.\n`,
    );
    expect(await listNow()).toEqual([pedro]);
    await endsWell();
  });

  it('says who stays out, when the last records have nobody in common', async () => {
    await record({ id: 'a1', list: [marta, pedro] });
    await record({ id: 'b1', list: [ada] });
    const { asked, code } = await run(['people', 'start']);
    expect(asked[0]).toContain(`\n  ${pedro}\nNot on it, and they are in one of its last records:\n  ${ada}\n  ${marta}\n`);
    expect(code).toBe(0);
    expect(await listNow()).toEqual([pedro]);
  });

  it('says first to put the list back from git, when somebody has answered and there is none', async () => {
    const list = await record({ id: 'a1', list: [pedro] });
    await writeFile(at('code.ts'), 'export const one = 1;\n');
    git('add', '--all');
    git('commit', '--quiet', '--message', 'Start');
    await run(['capability', 'add', 'one', '--title', 'One', '--summary', 'One.']);
    const added = await run(['claim', 'add', 'one', '--kind', 'rule', '--audience', 'both', '--text', 'One.', '--source', 'pr:1']);
    expect((await run(['confirm', /clm-\w{8}/.exec(added.stdout)?.[0] ?? ''])).code).toBe(0);
    await rm(at(`.contextdoc/${list}`));
    const { asked } = await run(['people', 'start'], { answer: { is: 'ended' } });
    const [first, blank, second, ...others] = (asked[0] ?? '').split('\n');
    expect([first, blank]).toEqual([forAgents, '']);
    expect(second).toBe('Somebody has already answered here, and there is no list. If the project had one, do not start another: put its change record back from git, in changes/, and run this again if it is still needed.');
    expect(others.slice(0, 3)).toEqual(['Who has answered:', `  ${pedro}`, '']);
  });

  it.each(otherAnswers)('saves nothing with any other answer: %s', async (_, answer, code) => {
    const before = await stored();
    const result = await run(['people', 'start'], { answer });
    expect(result).toMatchObject({ code: code === 130 ? 130 : 1, stderr: '' });
    expect(result.stdout).toMatch(/\nNothing was saved: the list of who can answer was not started\.\n$/);
    expect(await stored()).toEqual(before);
  });

  it.each(refused)('is refused before the question when nobody can answer: %s', async (_, options, why) => {
    const before = await stored();
    const result = await run(['people', 'start'], options());
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain(why);
    expect(result.stderr).not.toContain('@');
    expect(await stored()).toEqual(before);
  });

  it('with no terminal says that a person has to run it, who need not be on any list', async () => {
    expect((await run(['people', 'start'], pipe)).stderr.replace(/\n {6}/g, '')).toContain('Nothing was saved: a person has to run it in a terminal, with no pipe and no file\n');
  });

  it.each([
    ['them', [pedro], `${pedro} is already on the list of who can answer`],
    ['another', [ada], 'the list of who can answer already has somebody'],
  ])('is refused when somebody is on the list: %s', async (_, list, why) => {
    await record({ id: 'a1', list });
    const before = await stored();
    const result = await run(['people', 'start']);
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain(why);
    expect(result.stderr).toContain('Nothing was saved');
    expect(await stored()).toEqual(before);
  });
});

describe.each([
  { what: 'add', who: marta, prompt: 'Add 1 person to the list of who can answer? Only y or yes adds them: ', left: [ada, marta, pedro] },
  { what: 'remove', who: ada, prompt: 'Remove 1 person from the list of who can answer? Only y or yes removes them: ', left: [pedro] },
])('people $what', ({ what, who, prompt: asks, left }) => {
  let first: string;
  beforeEach(async () => {
    expect((await run(['init'], pipe)).code).toBe(0);
    first = await record({ id: 'a1', list: [ada, pedro] });
  });
  const change = (options: Options = {}): Promise<Run> => run(['people', what, who], options);

  it('ends with the file for the commit, seen from where the person is, and keeps who changed the list', async () => {
    const sub = at('src');
    await mkdir(sub);
    const result = await change({ cwd: sub, extra: { CONTEXTDOC_ACTOR_NAME: marta } });
    const [name = '', ...others] = (await records()).filter((one) => !first.endsWith(one));
    expect(others).toEqual([]);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.asked).toHaveLength(1);
    expect(result.asked[0]?.split('\n').at(-1)).toBe(asks);
    expect(result.stdout.slice(result.stdout.indexOf('Changed'))).toBe(
      `Changed the list of who can answer, as ${pedro}, through changes/${name}\n` +
        `Add this file to a commit: ../.contextdoc/changes/${name}. Until it is there, the change does not count on the other computers.\n`,
    );
    const text = await readFile(at(`.contextdoc/changes/${name}`), 'utf8');
    expect(text).toContain(`actor:\n  type: human\n  name: ${pedro}\n`);
    expect(text).toContain(`    ${what}:\n      - ${who}\n`);
    expect(await listNow()).toEqual(left);
    await endsWell();
  });

  it.each(otherAnswers)('saves nothing with any other answer: %s', async (_, answer, code) => {
    const before = await stored();
    const result = await change({ answer });
    expect(result).toMatchObject({ code: code === 130 ? 130 : 1, stderr: '' });
    expect(result.stdout).toMatch(/\nNothing was saved: the list of who can answer did not change\.\n$/);
    expect(await stored()).toEqual(before);
  });

  it('with no terminal says that somebody who is on the list has to run it', async () => {
    expect((await change(pipe)).stderr.replace(/\n {6}/g, '')).toContain('Nothing was saved: a person who is on the list of who can answer, which ctxdoc people shows, has to run it in a terminal, with no pipe and no file\n');
  });

  it.each(refused)('is refused before the question when nobody can answer: %s', async (_, options, why) => {
    const before = await stored();
    const result = await change(options());
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain(why);
    expect(result.stderr).not.toContain('@');
    expect(await stored()).toEqual(before);
  });

  it.each([{}, { CONTEXTDOC_ACTOR_NAME: pedro }])('is refused before the question to whoever is not on the list: %j', async (extra) => {
    git('config', 'user.name', marta);
    const before = await stored();
    expect(await change({ extra })).toEqual({
      code: 2,
      stdout: '',
      stderr: `ctxdoc: ${marta}, the name in git config user.name, is not on the list of who can answer. Nothing was saved\n  who can answer:\n    ${ada}\n    ${pedro}\n`,
      asked: [],
    });
    expect(await stored()).toEqual(before);
  });

  it('is refused while nobody is on the list, and says how to start it', async () => {
    await rm(at(`.contextdoc/${first}`));
    const result = await change();
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain('start it with ctxdoc people start');
  });

  it('is refused while a record of the list is wrong, and says what to do with it', async () => {
    await writeFile(at(`.contextdoc/${first}`), '');
    const before = await stored();
    const result = await change();
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain('These files stop every command that stores a name, an owner or an answer. What to do with each one:');
    expect(await stored()).toEqual(before);
  });

  it.each([[[]], [['--json']]])('is refused with an e-mail, which it does not repeat: %j', async (json) => {
    const before = await stored();
    const result = await run(['people', what, who, 'luis@example.com', ...json]);
    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: one of the names cannot be on the list of who can answer. Nothing was saved\n  name 2 holds an e-mail, and only names are stored\n',
      asked: [],
    });
    expect(await stored()).toEqual(before);
  });

  it('needs a name, and an empty one is none', async () => {
    const [none, empty] = [await run(['people', what]), await run(['people', what, ''])];
    expect(none).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(empty).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(empty.stderr).toContain('name 1 must be a name');
  });

  it('says in its help that being on the list is a name in git', async () => {
    const { code, stdout } = await run(['people', what, '--help'], pipe);
    expect(code).toBe(0);
    expect(stdout).toMatch(new RegExp(`^Usage: ctxdoc people ${what} \\[options\\] <name\\.\\.\\.>\n`));
    expect(stdout.replace(/\s+/g, ' ')).toContain('Being on the list is a name in git: whoever has that name in git config user.name can answer');
  });

  it.each<[string, () => Promise<unknown>]>([
    ['another record of the list arrives', () => record({ id: 'b1', list: [ada, pedro] })],
    ['the name in git changes to another of the list', () => Promise.resolve(git('config', 'user.name', ada))],
  ])('saves nothing with a yes when %s while it asks, and says to start again', async (_, happens) => {
    let before: [string, string][] = [];
    const result = await change({
      answer: async () => {
        await happens();
        before = await stored();
        return yes;
      },
    });
    expect(result.asked).toHaveLength(1);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/^ctxdoc: Nothing was saved, because something is not as it was shown: start again\n/);
    expect(await stored()).toEqual(before);
  });

  it('goes on while the record before the last one is missing, and then check does not name it any more', async () => {
    await record({ id: 'a2', list: [ada, pedro], after: ['a1'], add: [pedro] });
    await rm(at(`.contextdoc/${first}`));
    expect((await change()).code).toBe(0);
    expect(await listNow()).toEqual(left);
    await endsWell();
  });
});

describe('the question of a change of the list', () => {
  beforeEach(async () => {
    expect((await run(['init'], pipe)).code).toBe(0);
  });
  /** What is asked, with no answer. */
  const asks = async (...args: string[]): Promise<string> => (await run(['people', ...args], { answer: { is: 'ended' } })).asked[0] ?? '';
  const inHistory = 'The names stay in the files of changes/ and in the history of git, also after somebody leaves the list.';
  const as = (name: string): string => `You answer as ${name}, the name in git config user.name.`;
  const whatItIs = 'Whoever is on it can confirm claims and let go of what they are tied to. Being on it is a name in git: whoever has that name in git config user.name can answer. It avoids slips and shortcuts, and does not prove who answered.';
  const joined = async (): Promise<void> => {
    await record({ id: 'a1', list: [pedro] });
    await record({ id: 'a2', after: ['a1'], list: [marta, pedro], add: [marta] });
    await record({ id: 'a3', after: ['a1'], list: [ada, pedro], add: [ada] });
  };

  it('of adding has the whole list, who comes in, what it means and as whom one answers', async () => {
    await record({ id: 'a1', list: [pedro] });
    expect(await asks('add', marta, 'Example, Ana')).toBe(
      [
        ...[forAgents, '', 'The whole list of who can answer for the claims, as a yes leaves it:', '  Example, Ana', `  ${marta}`, `  ${pedro}`],
        ...['Who comes in:', '  Example, Ana', `  ${marta}`, '', whatItIs, inHistory, as(pedro)],
        'Add 2 people to the list of who can answer? Only y or yes adds them: ',
      ].join('\n'),
    );
  });

  it('of removing says who goes out, that what they confirmed stays and, to whoever goes out, that they will not be able to answer', async () => {
    await record({ id: 'a1', list: [ada, marta, pedro] });
    const stays = 'What was confirmed stays confirmed, with the name of whoever did it.';
    const question = [forAgents, '', 'The whole list of who can answer for the claims, as a yes leaves it:', `  ${ada}`, 'Who is taken out:', `  ${marta}`, `  ${pedro}`, '', stays, inHistory];
    expect(await asks('remove', pedro, marta)).toBe(
      [...question, 'You are one of those who go out: after a yes you will not be able to answer any more.', as(pedro), 'Remove 2 people from the list of who can answer? Only y or yes removes them: '].join('\n'),
    );
    expect(await asks('remove', marta)).not.toContain('any more');
  });

  it('asks for as many people as arguments, so a name without quotes is seen in the last line', async () => {
    await record({ id: 'a1', list: [pedro] });
    expect(await asks('add', 'Marta', 'Example')).toMatch(/Who comes in:\n {2}Example\n {2}Marta\n[^]*\nAdd 2 people to the list of who can answer\? Only y or yes adds them: $/);
  });

  it('shows each name apart, so that what cmd makes of one name between single quotes is seen as two', async () => {
    const [first, second] = ["'Marta", "Example'"];
    await record({ id: 'a1', list: [pedro] });
    const its = `  ${first}\n  ${second}\n`;
    const adding = await asks('add', first, second);
    expect(adding).toContain(`\nWho comes in:\n${its}\n`);
    expect(adding.split('\n').at(-1)).toBe('Add 2 people to the list of who can answer? Only y or yes adds them: ');
    await record({ id: 'a2', after: ['a1'], list: [first, second, pedro], add: [first, second] });
    const removing = await asks('remove', first, second);
    expect(removing).toContain(`\nWho is taken out:\n${its}\n`);
    expect(removing.split('\n').at(-1)).toBe('Remove 2 people from the list of who can answer? Only y or yes removes them: ');
  });

  it('of adding names apart whoever was taken out before, and says why', async () => {
    const reason = (those: string): string => `Look well at ${those}, because a change of the list took them out, or left them out, before:`;
    await record({ id: 'a1', list: [ada, marta, pedro] });
    await record({ id: 'a2', after: ['a1'], list: [pedro], add: [], remove: [ada, marta] });
    await record({ id: 'a3', after: ['a2'], list: ['Luis Example', pedro], add: ['Luis Example'] });
    expect(await asks('add', marta, 'Ana Example')).toContain(`\nWho comes in:\n  Ana Example\n  ${marta}\n${reason('this one')}\n  ${marta}\n\n`);
    expect(await asks('add', marta, ada)).toContain(`\n${reason('these')}\n  ${ada}\n  ${marta}\n\n`);
    expect(await asks('add', 'Ana Example')).not.toContain('Look well');
    expect(await asks('remove', 'Luis Example')).not.toContain('Look well');
  });

  it('of adding names apart whoever had already answered and was never added', async () => {
    const title = 'Already answered here, and what they answered counts after a yes:';
    await record({ id: 'a1', list: [marta, pedro] });
    expect((await run(['capability', 'add', 'pricing', '--title', 'Pricing', '--summary', 'The price.'])).code).toBe(0);
    git('commit', '--quiet', '--allow-empty', '-m', 'Start');
    const added = await run(['claim', 'add', 'pricing', '--kind', 'rule', '--audience', 'both', '--text', 'Ten off.', '--source', 'ticket:S-1'], pipe);
    git('config', 'user.name', marta);
    expect((await run(['confirm', /clm-[0-9a-z]{8}/.exec(added.stdout)?.[0] ?? ''])).code).toBe(0);
    git('config', 'user.name', pedro);
    // As when the list was started again, and nobody has added her yet.
    await record({ id: 'a1', list: [pedro] });
    expect(await asks('add', marta, ada)).toContain(`\n${title}\n  ${marta}\n\n`);
    expect(await asks('add', ada)).not.toContain('Already answered');
    expect((await run(['people', 'add', marta])).code).toBe(0);
    await endsWell();
  });

  const others = 'Who stays out because they are not in all its last records, and this command does not name them:';
  it.each<[string, string[], string[], string]>([
    ['removing one of them', ['remove', marta], ['Who is taken out:', `  ${marta}`, others, `  ${ada}`, ''], 'Remove 1 person from the list of who can answer, and leave 1 other out of it? Only y or yes does both: '],
    ['adding one of them', ['add', marta], ['Who comes in:', `  ${marta}`, others, `  ${ada}`, ''], 'Add 1 person to the list of who can answer, and leave 1 other out of it? Only y or yes does both: '],
    ['adding somebody new', ['add', 'Luis Example'], ['Who comes in:', '  Luis Example', others, `  ${ada}`, `  ${marta}`, ''], 'Add 1 person to the list of who can answer, and leave 2 others out of it? Only y or yes does both: '],
    ['adding both', ['add', marta, ada], ['Who comes in:', `  ${ada}`, `  ${marta}`, ''], 'Add 2 people to the list of who can answer? Only y or yes adds them: '],
    ['adding only themselves', ['add', pedro], ['Named, and already in all its last records:', `  ${pedro}`, others, `  ${ada}`, `  ${marta}`, ''], 'Settle the list of who can answer as it is shown, and leave 2 people out of it? Only y or yes does both: '],
    ['removing both', ['remove', marta, ada], ['Who is taken out:', `  ${ada}`, `  ${marta}`, ''], 'Remove 2 people from the list of who can answer? Only y or yes removes them: '],
    ['adding themselves and another', ['add', pedro, marta], ['Who comes in:', `  ${marta}`, 'Named, and already in all its last records:', `  ${pedro}`, others, `  ${ada}`, ''], 'Add 1 person to the list of who can answer, and leave 1 other out of it? Only y or yes does both: '],
  ])('names, after a join, who stays out without being named: %s', async (_, args, lines, last) => {
    await joined();
    const question = await asks(...args);
    expect(question).toContain(`\n${lines.join('\n')}\n`);
    expect(question.split('\n').at(-1)).toBe(last);
    expect((await run(['people', ...args])).code).toBe(0);
    await endsWell();
  });

  it('warns of names that look the same, shows both, and marks what is not seen', async () => {
    await record({ id: 'a1', list: [marta, pedro] });
    const alike = 'Look well at these two, because only capital letters or characters that are not seen tell them apart:';
    expect(await asks('add', 'marta example')).toContain(`\n${alike}\n  marta example\n  ${marta}\n\n`);
    expect(await asks('add', 'Mar\u200Bta Example')).toContain(`\n${alike}\n  Mar{U+200B}ta Example\n  ${marta}\n\n`);
    expect(await asks('add', 'Ana', 'ana')).toContain(`\n${alike}\n  ana\n  Ana\n\n`);
    expect(await asks('add', 'marta example', 'PEDRO EXAMPLE')).toContain(`\n${alike}\n  PEDRO EXAMPLE\n  ${pedro}\n${alike}\n  marta example\n  ${marta}\n\n`);
    expect(await asks('add', '\u200B')).toContain('\nLook well at this one, because nothing of it is seen:\n  {U+200B}\n\n');
    expect(await asks('add', '\u200B', '\u00AD')).toContain('\nLook well at these, because nothing of them is seen:\n  {U+00AD}\n  {U+200B}\n\n');
    expect(await asks('add', ada)).not.toContain('Look well');
  });
});

describe('what changes while it asks', () => {
  it.each<[string, string[]]>([
    ['people start', ['people', 'start']],
    ['init', ['init']],
  ])('is not saved, and it says to start again: %s', async (what, args) => {
    const changes: [() => Promise<unknown>, string][] = [
      [() => record({ id: 'a1', list: [marta] }), `who can answer:\n    ${marta}`],
      [() => Promise.resolve(git('config', 'user.name', marta)), 'start again'],
    ];
    for (const [change, why] of changes) {
      await rm(at('.contextdoc'), { recursive: true, force: true });
      git('config', 'user.name', pedro);
      if (what !== 'init') await run(['init'], pipe);
      let before: [string, string][] = [];
      const result = await run(args, {
        answer: async () => {
          await change();
          before = await stored();
          return yes;
        },
      });
      expect(result.asked).toHaveLength(1);
      expect(result.code).toBe(2);
      expect(result.stderr).toMatch(/^ctxdoc: Nothing was saved, because something is not as it was shown: start again\n/);
      expect(result.stderr).toContain(why);
      // Init cannot be run again.
      expect(result.stderr.includes('The store was created. Run ctxdoc people to see who is on the list and, while nobody is, ctxdoc people start')).toBe(what === 'init');
      expect(await stored()).toEqual(before);
    }
  });
});

/** What people says to whoever is not on the list, with the name as a command has it, or in words when none can. */
function howToGoOn(name: string, quoted?: string, quotes = 'quotes', { read = '', hyphen = false } = {}): string {
  // Without it, a name that starts with a hyphen is read as an option.
  const add2 = name.startsWith('-') ? 'ctxdoc people add --' : 'ctxdoc people add';
  // No kind of quotes is promised for a name that they cannot write.
  const its = read === '' ? `the name between ${quotes}` : 'that name';
  const notes =
    (read === '' ? '' : `  A shell can read this of that name as something else, also between double quotes: ${read}. How to write it is not the same in cmd, PowerShell and Git Bash.\n`) +
    (hyphen ? '  PowerShell can take away the --, so add the new one in cmd or in Git Bash.\n' : '');
  const [add, set] = quoted === undefined
    ? [`  2. Add the new one, with ${add2} and ${its}, and answer y.\n`, `  3. Set the new one again, with git config user.name and ${its}.\n`]
    : [`  2. Add the new one, and answer y:\n    ${add2} ${quoted}\n`, `  3. Set the new one again:\n    git config user.name ${quoted}\n`];
  return (
    `You are not on it: git config user.name is ${name}.\n` +
    'If you are on it with a name that you had before in git, only that one can answer. To go on with the new one:\n' +
    `  1. Put back the one that you had, with git config user.name and that name between ${quotes}.\n${add}${set}${notes}` +
    '  The one that you had stays on the list until somebody on it takes it out with ctxdoc people remove.\n' +
    'If not, take no name of the list: ask somebody who is on it to answer, or to add you with ctxdoc people add. If you were taken out of it, ask them to add you again.\n'
  );
}

describe('people', () => {
  const shown = (options: Options = pipe): Promise<Run> => run(['people'], options);
  const json = async (options: Options = pipe): Promise<Record<string, unknown>> => JSON.parse((await run(['people', '--json'], options)).stdout) as Record<string, unknown>;

  beforeEach(async () => {
    expect((await run(['init'], pipe)).code).toBe(0);
  });

  it.each([
    ['by a pipe', pipe],
    ['in a terminal', {}],
    ['for an agent', { terminal: 'none', extra: { CODEX_CI: '1' } }],
  ] as [string, Options][])('says who is on the list and as whom one is on it, and asks nothing: %s', async (_, options) => {
    const file = await record({ id: 'a1', list: [ada, pedro] });
    const before = await stored();
    expect(await shown(options)).toEqual({
      code: 0,
      stdout: `Who can answer for the claims:\n  ${ada}\n  ${pedro}\nLast change of the list: ${file}\nYou are on it as ${pedro}, the name in git config user.name.\n`,
      stderr: '',
      asked: [],
    });
    expect(await stored()).toEqual(before);
    expect(await json(options)).toEqual({
      list: [ada, pedro],
      last: [{ change: 'chg-000000a1', file }],
      toMend: [],
      notInAll: [],
      inGit: { name: pedro, onTheList: true },
    });
  });

  it('says which name was read, and what to do, when the one in git is not on it', async () => {
    await record({ id: 'a1', list: [ada] });
    const { stdout } = await shown({ ...pipe, extra: { CONTEXTDOC_ACTOR_NAME: ada } });
    expect(stdout.slice(stdout.indexOf('You are not on it'))).toBe(howToGoOn(pedro, `'${pedro}'`));
    expect((await json())['inGit']).toEqual({ name: pedro, onTheList: false });
  });

  it.each([
    ["Pedro O'Brien", "'Pedro O'\\''Brien'"],
    ['Pedro $(id) `id` "x" !1', `'Pedro $(id) \`id\` "x" !1'`],
    ['-rf', "'-rf'"],
    ['--json', "'--json'"],
  ])('gives the name quoted for a shell, which reads the same: %s', async (name, quoted) => {
    await record({ id: 'a1', list: [ada] });
    git('config', 'user.name', name);
    const { stdout } = await shown();
    expect(stdout.slice(stdout.indexOf('You are not on it'))).toBe(howToGoOn(name, quoted));
    if (process.platform !== 'win32') expect(execFileSync('sh', ['-c', `printf %s ${quoted}`], { encoding: 'utf8' })).toBe(name);
  });

  it.each(['-rf', '--json', '--', '-Pedro Example'])('gives the steps for a name that starts with a hyphen, and they work: %s', async (name) => {
    await record({ id: 'a1', list: [ada, pedro] });
    git('config', 'user.name', name);
    expect((await shown()).stdout).toContain(`\n    ctxdoc people add -- '${name}'\n  3. Set the new one again:\n    git config user.name '${name}'\n`);
    git('config', 'user.name', pedro);
    expect((await run(['people', 'add', '--', name])).code).toBe(0);
    git('config', 'user.name', name);
    expect(await json()).toMatchObject({ inGit: { name, onTheList: true } });
  });

  it.each([
    ['Pedro\u200B Example', 'Pedro{U+200B} Example'],
    ['-Pedro\u200B Example', '-Pedro{U+200B} Example'],
    ['Pedro \\Example', 'Pedro \\Example'],
  ])('says it in words when a command could not have the name: %j', async (name, seen) => {
    await record({ id: 'a1', list: [ada] });
    git('config', 'user.name', name);
    const { stdout } = await shown();
    expect(stdout.slice(stdout.indexOf('You are not on it'))).toBe(howToGoOn(seen));
  });

  it('keeps the typed store in the numbered advice for a name that cannot be quoted', async () => {
    await record({ id: 'a1', list: [ada] });
    git('config', 'user.name', 'Pedro \\Example');
    const result = await run(['--store', '.contextdoc', 'people'], pipe);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "\n  2. Add the new one, with ctxdoc --store='.contextdoc' people add and the name between quotes, and answer y.\n",
    );
    expect(result.stdout).toContain('\n  3. Set the new one again, with git config user.name and the name between quotes.\n');
  });

  const windows: Options = { ...pipe, platform: 'win32' };
  it.each(['Pedro Example', "Pedro O'Brien", 'Zo\u00EB N\u00FA\u00F1ez-L\u00F3pez Jr.', 'Example, Pedro', '\u6797 \u5C0F\u660E'])(
    'gives the name in double quotes on Windows, where nobody knows which shell it is, when nothing in it means anything there: %s',
    async (name) => {
      await record({ id: 'a1', list: [ada] });
      git('config', 'user.name', name);
      const { stdout } = await shown(windows);
      expect(stdout.slice(stdout.indexOf('You are not on it'))).toBe(howToGoOn(name, `"${name}"`, 'double quotes'));
    },
  );

  it.each<[string, string?]>([
    ...[['Pedro ^Example'], ['Pedro & Example'], ['Pedro | Example'], ['Pedro > x']] as [string][],
    ...[['Pedro %PATH%', '%'], ['Pedro !1', '!'], ['Pedro $(id)', '$'], ['Pedro `id`', '`'], ['Pedro "Pete" Example', '"'], ['Pedro \\Example', '\\'], ['Pedro "$x"', '" and $'], ['$a !b "c"', '$, ! and "']] as [string, string][],
    // PowerShell reads these as double quotes too.
    ...[['Pedro \u201CExample', '\u201C'], ['Pedro \u201DExample', '\u201D'], ['Pedro \u201EExample', '\u201E']] as [string, string][],
    // Git Bash can take the first slash for a folder, and PowerShell can take away the -- before a hyphen.
    ...[['/Pedro', 'the / that it starts with'], ['/Pedro $x', '$ and the / that it starts with'], ['Pedro/Pete'], ['-rf'], ['--json'], ['-Pedro $x', '$']] as [string, string?][],
  ])('says it in words on Windows when a shell could read something else, and what it could read: %s', async (name, read) => {
    await record({ id: 'a1', list: [ada] });
    git('config', 'user.name', name);
    const { stdout } = await shown(windows);
    expect(stdout.slice(stdout.indexOf('You are not on it'))).toBe(howToGoOn(name, undefined, 'double quotes', { ...(read !== undefined && { read }), hyphen: name.startsWith('-') }));
  });

  it('tells whoever was taken out to take no name of the list, and to ask to be added again', async () => {
    await record({ id: 'a1', list: [ada, pedro] });
    await record({ id: 'a2', after: ['a1'], list: [ada], add: [], remove: [pedro] });
    const { stdout } = await shown();
    expect(stdout.slice(stdout.indexOf('You are not on it'))).toBe(howToGoOn(pedro, `'${pedro}'`));
  });

  it('tells whoever is in none of the last records, with nobody on the list, to take no name of it', async () => {
    await record({ id: 'a1', list: [ada] });
    await record({ id: 'b1', list: [marta] });
    const { stdout } = await shown();
    expect(stdout.slice(stdout.indexOf('The name in git'))).toBe(
      `The name in git config user.name is ${pedro}, which is in none of the last records of the list.\n` +
        'If you are in one of them with a name that you had before in git, only that one can start the list again. To go on with the new one:\n' +
        '  1. Put back the one that you had, with git config user.name and that name between quotes.\n' +
        '  2. Start the list again, and answer y:\n    ctxdoc people start\n' +
        `  3. Add the new one, and answer y:\n    ctxdoc people add '${pedro}'\n` +
        `  4. Set the new one again:\n    git config user.name '${pedro}'\n` +
        '  The one that you had stays on the list until somebody on it takes it out with ctxdoc people remove.\n' +
        'If not, take no name of the list: ask one of those who can start it again to do it, and then to add you with ctxdoc people add.\n',
    );
    // Followed as they are printed, whoever was Ada goes on as Pedro.
    git('config', 'user.name', ada);
    expect((await run(['people', 'start'])).code).toBe(0);
    expect((await run(['people', 'add', pedro])).code).toBe(0);
    git('config', 'user.name', pedro);
    expect(await json()).toMatchObject({ list: [ada, pedro], inGit: { name: pedro, onTheList: true } });
    await endsWell();
  });

  it('gives whoever is in one of the last records, with nobody on the list, no steps to go on with another name', async () => {
    await record({ id: 'a1', list: [ada] });
    await record({ id: 'b1', list: [marta] });
    git('config', 'user.name', marta);
    expect((await shown()).stdout.endsWith(`\nThe name in git config user.name is ${marta}.\n`)).toBe(true);
  });

  it('tells whoever is in only some of the last records who can put them on the list, and not how to go on with another name', async () => {
    await record({ id: 'a1', list: [ada, pedro] });
    await record({ id: 'b1', list: [marta, pedro] });
    git('config', 'user.name', marta);
    const { stdout } = await shown();
    expect(stdout.slice(stdout.indexOf('You are not on it'))).toBe(
      `You are not on it: git config user.name is ${marta}, which is in one of its last records and not in all of them.\n` +
        'To be on it, ask somebody who can answer to add you with ctxdoc people add.\n',
    );
    git('config', 'user.name', 'Luis Example');
    const other = (await shown()).stdout;
    expect(other.slice(other.indexOf('You are not on it'))).toBe(howToGoOn('Luis Example', "'Luis Example'"));
  });

  it('does not say how to go on with another name while something has to be mended', async () => {
    await record({ id: 'a1', list: [ada] });
    await writeFile(at('.contextdoc/changes/2026-12-17-chg-000000b1.yaml'), '');
    const { stdout } = await shown();
    expect(stdout.endsWith(`\nYou are not on it: git config user.name is ${pedro}.\n`)).toBe(true);
  });

  it('says that there is no list, and how to start it', async () => {
    const { code, stdout } = await shown();
    expect(code).toBe(0);
    expect(stdout).toBe(
      `Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start\nThe name in git config user.name is ${pedro}.\n`,
    );
    expect(await json()).toMatchObject({ list: [], last: [] });
  });

  it('says that the last records do not say the same, and who is not in all of them', async () => {
    const files = [await record({ id: 'a1', list: [ada, pedro] }), await record({ id: 'b1', list: [marta, pedro] })];
    const { code, stdout } = await shown();
    expect(code).toBe(0);
    expect(stdout).toContain(`Who can answer for the claims:\n  ${pedro}\nLast changes of the list: ${files.join(', ')}\n`);
    expect(stdout).toContain(`\n${files[0] ?? ''}: and ${files[1] ?? ''} are the last records of the list of who can answer, and they do not say the same. Only whoever is in all of them can answer, until one of those changes the list with ctxdoc people add or ctxdoc people remove. These are not in all of them:\n  ${ada}\n  ${marta}\n`);
    for (const command of ['check', 'lint']) {
      const failed = await run([command], pipe);
      expect(failed.code).toBe(1);
      expect(failed.stdout).toContain(`These are not in all of them:\n  ${ada}\n  ${marta}\n`);
    }
    expect(await json()).toMatchObject({ list: [pedro], notInAll: [ada, marta], lastDiffer: { file: files[0] } });
  });

  it('names everybody who is not in all the last records, however many they are', async () => {
    await record({ id: 'a1', list: [ada, 'Luis Example', pedro] });
    await record({ id: 'b1', list: [marta, 'Nora Example', pedro] });
    const names = `These are not in all of them:\n  ${ada}\n  Luis Example\n  ${marta}\n  Nora Example\n`;
    for (const command of ['people', 'check', 'lint']) expect((await run([command], pipe)).stdout).toContain(names);
  });

  it('shows what there is while a record cannot be read, and says which one', async () => {
    const first = await record({ id: 'a1', list: [ada, pedro] });
    const second = await record({ id: 'a2', list: [ada], after: ['a1'], add: [], remove: [pedro] });
    await writeFile(at(`.contextdoc/${second}`), '');
    const { code, stdout } = await shown();
    expect(code).toBe(0);
    expect(stdout).toContain(`Who is on the list of who can answer for the claims, by the change records that can be taken as good:\n  ${ada}\n  ${pedro}\nLast change of the list: ${first}\n`);
    expect(stdout).toContain(`\nNobody can answer until this is mended, and then the list can be another one. ctxdoc lint says what to do:\n  ${second}: is empty: `);
    expect(await json()).toMatchObject({ list: [ada, pedro], toMend: [{ file: second }] });
  });

  it.each<[string, () => Options, string]>([
    ['an e-mail', () => (git('config', 'user.name', 'pedro@example.com'), pipe), 'git config user.name holds an e-mail, and only names are stored: set it to your name and surname'],
    ['no name', () => (git('config', '--unset', 'user.name'), pipe), 'git has no name for you, and the answer is kept with it: set git config user.name'],
    ['no git', () => ({ ...pipe, extra: noGit() }), 'cannot read git: the git command was not found. Install git, or add it to PATH'],
  ])('shows the list all the same, and says why it does not look for you, with %s in git', async (_, options, why) => {
    await record({ id: 'a1', list: [ada] });
    const its = options();
    const [text, data] = [await shown(its), await run(['people', '--json'], its)];
    expect(text.stdout).toContain(`  ${ada}\n`);
    expect(text.stdout).toContain(`\nNobody can tell whether you are on it: ${why}\n`);
    expect(JSON.parse(data.stdout)).toMatchObject({ list: [ada], inGit: { problem: why } });
    for (const { code, stdout, stderr } of [text, data]) {
      expect(code).toBe(0);
      expect(stdout + stderr).not.toContain('@');
    }
  });

  it('needs no repository', async () => {
    await record({ id: 'a1', list: [ada] });
    await rm(at('.git'), { recursive: true });
    await expect(access(at('.git'))).rejects.toThrow();
    expect(await shown()).toMatchObject({ code: 0, stdout: expect.stringContaining('git has no name for you') as string });
  });
});
