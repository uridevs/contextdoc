import { execFileSync } from 'node:child_process';
import { appendFile, chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment, type Answer, type Terminal } from '../src/index.js';

// The command confirm with the sample app, its store and the real git. The terminal is a false one here: confirm-terminal.test.ts has a real one.

const fixtures = join(import.meta.dirname, '..', '..', '..', 'fixtures');
const [bulk, tax, rounding] = ['clm-00000002', 'clm-00000004', 'clm-00000006'];
const app = 'fixtures/sample-app';
const pricing = `${app}/src/pricing.ts`;
const tests = `${app}/test/pricing.test.ts`;
const capability = '.contextdoc/capabilities/order-pricing.yaml';
let workspace: string;
const at = (path: string): string => join(workspace, ...path.split('/'));
const git = (...args: string[]): unknown => execFileSync('git', args, { cwd: workspace, env: env() });

// Without the git of whoever runs the tests, nor the marks of an agent that runs them.
const env = (): Record<string, string | undefined> => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: join(workspace, 'no-such-config'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: tmpdir(),
  CLAUDECODE: undefined,
  CLAUDE_CODE_CHILD_SESSION: undefined,
  CODEX_CI: undefined,
});

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-confirm-')));
  git('init', '--quiet');
  git('config', 'user.name', 'Pedro Example');
  git('config', 'user.email', 'pedro@example.com');
  git('commit', '--quiet', '--allow-empty', '-m', 'Start');
  await mkdir(at(app), { recursive: true });
  for (const folder of ['src', 'test']) await cp(join(fixtures, 'sample-app', folder), at(`${app}/${folder}`), { recursive: true });
  await cp(join(fixtures, 'sample-store'), at('.contextdoc'), { recursive: true });
  const people = peopleRecord({ id: 'a1', list: ['Pedro Example'] });
  await writeFile(join(at('.contextdoc'), 'changes', `${people.name}.yaml`), people.text);
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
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
  terminal?: Partial<Terminal>;
  extra?: Record<string, string>;
}

const yes: Answer = { is: 'typed', text: 'y' };

async function run(args: string[], { answer = yes, terminal, extra = {} }: Options = {}): Promise<Run> {
  let [stdout, stderr] = ['', ''];
  const asked: string[] = [];
  const code = await runCli(args, {
    ...systemEnvironment(workspace, { ...env(), ...extra }),
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    terminal: {
      input: true,
      columns: () => 80,
      ask: (question) => {
        asked.push(stdout + question);
        return typeof answer === 'function' ? answer() : Promise.resolve(answer);
      },
      ...terminal,
    },
  });
  return { code, stdout, stderr, asked };
}
const confirm = (options?: Options, id = bulk): Promise<Run> => run(['confirm', id], options);

async function stored(): Promise<[string, string][]> {
  const entries = await readdir(at('.contextdoc'), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(file, 'utf8')]));
}

/** The list of who can answer, in the place of the one that every test starts with. */
async function listed(...list: string[]): Promise<void> {
  const people = peopleRecord({ id: 'a1', list });
  await writeFile(join(at('.contextdoc'), 'changes', `${people.name}.yaml`), people.text);
}

async function edit(path: string, from: string, to: string): Promise<void> {
  const before = (await readFile(at(path), 'utf8')).replaceAll('\r\n', '\n');
  expect(before).toContain(from);
  await writeFile(at(path), before.replace(from, () => to));
}

/** What the claim is in show, which is where a person looks. */
async function shown(id = bulk): Promise<string> {
  const { stdout } = await run(['show', 'order-pricing'], { terminal: { columns: () => undefined } });
  return stdout.split(/^(?=- )/m).find((part) => part.startsWith(`- ${id} `)) ?? '';
}
/** What was printed, with each line that goes on put back in its own. */
const joined = (printed: string): string => printed.replace(/\n {6}(?! *\d* \|)/g, '');
const whole = ({ asked }: Run): string => joined(asked[0] ?? '');

async function addRule(text: string, source: string): Promise<string> {
  const { code, stdout } = await run(['claim', 'add', 'order-pricing', '--kind', 'rule', '--audience', 'both', '--text', text, '--source', source]);
  expect(code).toBe(0);
  return /clm-\w{8}/.exec(stdout)?.[0] ?? '';
}

describe('the question', () => {
  it('uses the editor palette for code and tests, then saves a yes to the same question', async () => {
    const before = await stored();
    const result = await confirm({ terminal: { colours: (output) => output === 'stdout' ? 256 : undefined } });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const screen = result.asked[0] ?? '';
    expect(screen.split('\n').some((row) =>
      row.startsWith('\x1b[48;5;234m\x1b[K\x1b[38;5;252m') && row.includes(' | \x1b[38;5;117mexport'),
    )).toBe(true);
    expect(screen).toContain("\x1b[38;5;222m'takes 10 % off from five copies of the same title'");
    expect(await stored()).toHaveLength(before.length + 1);
  }, 20_000);

  it('starts by asking an agent to stop, has all of the claim, and ends with as whom one answers and what is asked', async () => {
    await listed('Marta Example', 'Pedro Example');
    const result = await confirm({ answer: { is: 'ended' } });
    const lines = whole(result).split('\n');
    expect(result.asked).toHaveLength(1);
    expect(lines[0]).toBe('A person has to answer this. If you are an agent, stop and ask them to run it.');
    const order = [
      `Claim ${bulk} of capabilities/order-pricing.yaml: Five or more copies of the same title get 10% off that title.`,
      '  Kind: rule',
      '  Audience: both',
      '  Written by: Sample Author on 2026-12-17',
      `  Source: page:${app}/README.md`,
      `Code (whole piece): ${pricing}#priceOrder`,
      '    33 |   for (const line of lines) {',
      `Code (whole piece): ${pricing}#BULK_QUANTITY`,
      `Test (said to prove: asserts-real): ${tests}#takes 10 % off from five copies of the same title`,
      'Who can answer:',
      '  Marta Example',
      '  Pedro Example',
      'A yes confirms this claim and accepts its 4 tests, with your name and the date.',
      'You answer as Pedro Example, the name in git config user.name.',
    ].map((line) => lines.indexOf(line));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(lines.slice(-2)).toEqual(['You answer as Pedro Example, the name in git config user.name.', `Confirm ${bulk}? Only y or yes confirms it: `]);
  });

  it('says that an agent wrote it, and has the alternatives of a decision, with no code nor tests', async () => {
    const args = ['--kind', 'decision', '--audience', 'technical', '--text', 'Prices are in cents.', '--source', 'pr:7', '--source', 'ticket:SHOP-1'];
    const added = await run(['claim', 'add', 'order-pricing', ...args, '--alternative', 'Decimals: they do not add up', '--alternative', 'Euros'], { extra: { CONTEXTDOC_ACTOR_NAME: 'Claude Code' } });
    const id = /clm-\w{8}/.exec(added.stdout)?.[0] ?? '';
    const record = `.contextdoc/${/changes\/\S+/.exec(joined(added.stdout))?.[0] ?? ''}`;
    await edit(capability, 'type: human\n        name: Claude Code', 'type: agent\n        name: Claude Code\n        model: a-model');
    await edit(record, 'type: human\n  name: Claude Code', 'type: agent\n  name: Claude Code\n  model: a-model');
    await edit(record, 'type: human\n          name: Claude Code', 'type: agent\n          name: Claude Code\n          model: a-model');
    const result = await confirm({ answer: { is: 'ended' } }, id);
    expect(whole(result)).toMatch(/\n {2}Written by: an agent, Claude Code \(a-model\), on \d{4}-\d\d-\d\d\n/);
    expect(whole(result)).toContain('\n  Kind: decision\n  Audience: technical\n  Rejected: Decimals: they do not add up\n  Rejected: Euros\n');
    expect(whole(result)).toContain('\n  Source: pr:7\n  Source: ticket:SHOP-1\n');
    expect(whole(result)).toContain('\nCode: none\n');
    expect(whole(result)).toContain('\nTests: none\n');
    expect(whole(result)).toContain('\nA yes confirms this claim, with your name and the date.\n');
  });

  it('has the note of a source, below it', async () => {
    const source = `ref: ${app}/README.md\n`;
    for (const [file, indent] of [[capability, ' '.repeat(8)], ['.contextdoc/changes/2026-12-17-chg-00000001.yaml', ' '.repeat(10)]] as const) {
      await edit(file, source, `${source}${indent}note: Only the part of the prices.\u200B\n`);
    }
    const result = await confirm();
    expect(whole(result)).toContain(`\n  Source: page:${app}/README.md\n  Note of that source: Only the part of the prices.{U+200B}\n`);
    expect(result.code).toBe(0);
  });

  it('has the whole piece of a tie by signature, and says that only the signature counts', async () => {
    await run(['link', tax, `${app}/src/money.ts#percentOf`, '--signature']);
    const text = whole(await confirm({ answer: { is: 'ended' } }, tax));
    expect(text).toMatch(/\nCode \(signature\): \S+money\.ts#percentOf\n {2}Only the signature counts: a later change in the rest of it will not be noticed\.\n +\d+ \| [^]*divideRoundingHalfUp\(/);
  });

  it('says which tests a yes does not accept, and why, and it does not accept them', async () => {
    await edit(tests, "it('charges full price below", "it.skip('charges full price below");
    await edit(tests, "it('adds up copies of the same title across lines'", "it('adds up copies'");
    await edit(tests, "it('takes 10 % off from five copies of the same title', () => {", "it('takes 10 % off from five copies of the same title', () => {\n    void 'as it is now';");
    const result = await confirm();
    const text = whole(result);
    expect(text).toMatch(/#charges full price below five copies of a title: does not run, because of the "skip" in line \d+\n {2}A yes does not accept this test\.\n/);
    expect(text).toContain('#adds up copies of the same title across lines: the test is no longer there\n  A yes does not accept this test.\n');
    expect(text).toMatch(/#takes 10 % off from five copies of the same title\n {2}This test, or something around it in its file, has changed since it was linked\. A yes accepts it as it is here\.\n[^]*\| +void 'as it is now';/);
    expect(text).toContain('A yes confirms this claim and accepts 2 of its 4 tests, with your name and the date.');
    expect(result.code).toBe(0);
    expect((await shown()).match(/Test \(asserts-real, accepted\)/g)).toHaveLength(2);
    expect((await run(['lint'])).code).toBe(0);
  });

  it('shows marked what is not seen in a text, a source, the code and the name, and keeps the lines and the tabs of the code', async () => {
    const odd = '\u202E\u200B';
    const id = await addRule(`Odd ${odd}.`, `ticket:${odd}`);
    await writeFile(at('odd.ts'), `export function odd() {\n\treturn '\u001B[2K\u202E';\n}\n`);
    expect((await run(['link', id, 'odd.ts'])).code).toBe(0);
    git('config', 'user.name', `Pedro${odd} Example`);
    // Two that look the same are two people, and the one that is not on the list is shown marked too.
    expect(joined((await confirm({}, id)).stderr)).toContain('Pedro{U+202E}{U+200B} Example, the name in git config user.name, is not on the list');
    const people = peopleRecord({ id: 'a1', list: [`Pedro${odd} Example`] });
    await writeFile(join(at('.contextdoc'), 'changes', `${people.name}.yaml`), people.text);
    const result = await confirm({ answer: { is: 'ended' } }, id);
    expect(whole(result)).toContain(': Odd {U+202E}{U+200B}.\n');
    expect(whole(result)).toContain('  Source: ticket:{U+202E}{U+200B}\n');
    expect(whole(result)).toContain("     2 | \treturn '{U+001B}[2K{U+202E}';\n     3 | }\n");
    expect(whole(result)).toContain('You answer as Pedro{U+202E}{U+200B} Example,');
    expect(result.asked[0]).not.toMatch(/[^\P{C}\n\t]/u);
  });
});

describe('a yes', () => {
  it.each(['y', 'yes'])('confirms the claim as who git says, and accepts its tests: %s', async (text) => {
    const result = await confirm({ answer: { is: 'typed', text }, extra: { CONTEXTDOC_ACTOR_NAME: 'Ada Lovelace' } });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const said = joined(result.stdout.slice(result.asked[0]?.lastIndexOf('Confirm clm-')));
    expect(said).toMatch(new RegExp(`^Confirmed ${bulk} of capabilities/order-pricing\\.yaml as Pedro Example through changes/[\\w-]+\\.yaml\n`));
    const its = await shown();
    expect(its).toMatch(new RegExp(`^- ${bulk} \\[confirmed\\] .*\n {2}- Confirmed by Pedro Example on \\d{4}-\\d\\d-\\d\\d\n`));
    expect(its.match(/Test \(asserts-real, accepted\)/g)).toHaveLength(4);
    for (const id of [tax, rounding]) expect(await shown(id)).toContain('[inferred]');
    expect((await run(['check'])).code).toBe(0);
    expect((await run(['lint'])).code).toBe(0);
  });

  it('is saved when another claim was added to its capability while the question was open', async () => {
    const result = await confirm({
      answer: async () => {
        await addRule('Books are sent at once.', 'pr:1');
        return yes;
      },
    });
    expect(result.code).toBe(0);
    expect(await shown()).toContain('[confirmed]');
    expect(await readFile(at(capability), 'utf8')).toContain('text: Books are sent at once.');
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the code', () => edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6')],
    ['a comment in the code', () => edit(pricing, '  let subtotalCents = 0;', '  // New.\n  let subtotalCents = 0;')],
    ['a test', () => edit(tests, "it('does not add up copies of different titles', () => {", "it('does not add up copies of different titles', () => {\n    // New.")],
    ['the text of the claim', () => edit(capability, 'Five or more', 'Six or more')],
    ['its source', () => edit(capability, 'README.md', 'OTHER.md')],
    ['the name in git', () => Promise.resolve(git('config', 'user.name', 'Marta Example'))],
    ['who can answer', () => listed('Marta Example', 'Pedro Example')],
    ['a record deleted', () => rm(at('.contextdoc/changes/2026-12-17-chg-00000001.yaml'))],
    ['a tie made by link', () => run(['link', bulk, `${app}/src/money.ts#divideRoundingHalfUp`])],
  ])('saves nothing when something is not as it was shown: %s', async (_, change) => {
    let before: [string, string][] = [];
    const result = await confirm({
      answer: async () => {
        await change();
        before = await stored();
        return yes;
      },
    });
    expect(result.asked).toHaveLength(1);
    expect(result.code).toBe(2);
    expect(joined(result.stderr)).toContain('ctxdoc: Nothing was saved, because something is not as it was shown: start again\n');
    expect(await stored()).toEqual(before);
  });
});

describe('a confirmed claim that is not what its last answer left', () => {
  it.each([
    ['one of its ties to the code', `${pricing}#BULK_QUANTITY`],
    ['one of its tests', `${tests}#charges full price below five copies of a title`],
  ])('is not shown as confirmed anywhere, and it is said why: without %s', async (_, target) => {
    expect((await confirm()).code).toBe(0);
    const before = await readFile(at(capability), 'utf8');
    const [head = '', ...ties] = before.split(/^(?= {6}- target: )/m);
    const its = ties.findIndex((tie) => tie.startsWith(`      - target: ${target}\n`));
    // The last lines of a tie may be of what follows it.
    const rest = (ties[its] ?? '').split(/(?<=\n)/).filter((line, index) => index > 0 && !line.startsWith('        '));
    await writeFile(at(capability), [head, ...ties.slice(0, its), ...rest, ...ties.slice(its + 1)].join(''));
    const why = `is not tied to ${target}, and changes/`;
    const wide = { terminal: { columns: (): undefined => undefined } };
    expect(await shown()).toMatch(new RegExp(`^- ${bulk} \\[in-doubt\\] `));
    expect(await shown()).toContain(`  - In doubt: it ${why}`);
    const json = JSON.parse((await run(['show', 'order-pricing', '--json'])).stdout) as { claims: { id: string; status: string }[] };
    expect(json.claims.find(({ id }) => id === bulk)?.status).toBe('in-doubt');
    for (const command of ['check', 'lint']) {
      const { code, stdout } = await run([command], wide);
      expect(code).toBe(1);
      expect(stdout).toContain(`capabilities/order-pricing.yaml: claim ${bulk} ${why}`);
    }
    expect((await run(['render'])).code).toBe(0);
    for (const view of ['product', 'technical']) {
      const text = await readFile(at(`.contextdoc/views/order-pricing.${view}.md`), 'utf8');
      expect(text).toContain(`_(in-doubt, ${bulk})_`);
      expect(text).not.toMatch(/confirmed/i);
    }
  });
});

describe('a confirmed claim that is tied to no code', () => {
  it('is said to be both things, in show and in the two views', async () => {
    const added = await run(['claim', 'add', 'order-pricing', '--kind', 'decision', '--audience', 'both', '--text', 'Prices are in euros.', '--source', 'ticket:SHOP-12']);
    const id = /clm-\w+/.exec(added.stdout)?.[0] ?? '';
    expect((await confirm({}, id)).code).toBe(0);
    expect(await shown(id)).toMatch(new RegExp(`^- ${id} \\[confirmed, not tied\\] decision, both: `));
    expect((await run(['render'])).code).toBe(0);
    for (const view of ['product', 'technical']) {
      expect(await readFile(at(`.contextdoc/views/order-pricing.${view}.md`), 'utf8')).toContain(`_(confirmed, not tied, ${id})_`);
    }
  });
});

describe('any other answer', () => {
  it.each<[string, Answer, number]>([
    ['n', { is: 'typed', text: 'n' }, 1],
    ['Enter', { is: 'typed', text: '' }, 1],
    ['yeah', { is: 'typed', text: 'yeah' }, 1],
    ['a capital letter', { is: 'typed', text: 'Y' }, 1],
    ['a space', { is: 'typed', text: 'y ' }, 1],
    ['the end of the input', { is: 'ended' }, 1],
    ['Ctrl-C', { is: 'stopped' }, 130],
  ])('saves nothing: %s', async (_, answer, code) => {
    const before = await stored();
    const result = await confirm({ answer });
    expect(result.asked).toHaveLength(1);
    expect(result).toMatchObject({ code, stderr: '' });
    expect(result.stdout).toMatch(new RegExp(`\nNothing was saved: ${bulk} is not confirmed\\.\n$`));
    expect(await stored()).toEqual(before);
  });
});

describe('who is refused before anything is shown', () => {
  const output = (columns: number | undefined): Partial<Terminal> => ({ columns: (its) => (its === 'stdout' ? columns : 80) });
  const [input, both] = [{ input: false }, { input: false, ...output(undefined) }];
  const agent = 'ctxdoc: a person has to answer this, and it was started by an agent, or in a terminal that an agent opened. Nothing was saved: a person can run it in a terminal that no agent opened\n';
  const noTerminal = (what: string): string => `ctxdoc: confirm asks a question and waits for the answer in a terminal, and ${what}. Nothing was saved: a person who is on the list of who can answer, which ctxdoc people shows, has to run it in a terminal, with no pipe and no file\n`;

  it.each<[string, Options, string]>([
    ['the input', { terminal: input }, noTerminal('its input is not one')],
    ['the output', { terminal: output(undefined) }, noTerminal('its output is not one')],
    ['both', { terminal: both }, noTerminal('its input and its output are not one')],
    ['an agent', { extra: { CLAUDE_CODE_CHILD_SESSION: '1' } }, agent],
    ['another agent', { extra: { CODEX_CI: '1' } }, agent],
    ['an agent with no terminal', { terminal: both, extra: { CODEX_CI: '1' } }, agent],
  ])('is told why, and what to do: %s', async (_, options, message) => {
    const before = await stored();
    const result = await confirm(options);
    expect({ ...result, stderr: joined(result.stderr) }).toEqual({ code: 2, stdout: '', stderr: message, asked: [] });
    expect(await stored()).toEqual(before);
  });

  it('is told so before the store is looked for', async () => {
    await rm(at('.contextdoc'), { recursive: true });
    expect((await confirm({ extra: { CODEX_CI: '1' } })).stderr).toContain('started by an agent');
    expect((await confirm({ terminal: input })).stderr).toContain('its input is not one');
  });

  it('is nobody because of a mark that a terminal opened by a person can have, nor for a width of 0', async () => {
    expect((await confirm({ extra: { CLAUDECODE: '1' }, terminal: output(0), answer: { is: 'ended' } })).asked).toHaveLength(1);
  });

  it.each([
    ['an e-mail', 'Pedro pedro@example.com', 'git config user.name holds an e-mail'],
    ['a control character', 'Pedro\u001B[2K', 'git config user.name has a control character'],
    ['none', undefined, 'git has no name for you'],
  ])('is whoever git has with %s', async (_, name, why) => {
    if (name === undefined) git('config', '--unset', 'user.name');
    else git('config', 'user.name', name);
    const before = await stored();
    const result = await confirm({ extra: { CONTEXTDOC_ACTOR_NAME: 'Ada Lovelace' } });
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain(why);
    expect(result.stderr).not.toContain('@');
    expect(await stored()).toEqual(before);
  });
});

describe('who is not on the list', () => {
  it.each([[{}], [{ CONTEXTDOC_ACTOR_NAME: 'Pedro Example' }]])('is refused before the question, and told who can answer: %j', async (extra) => {
    git('config', 'user.name', 'Marta Example');
    const before = await stored();
    const result = await confirm({ extra });
    expect({ ...result, stderr: joined(result.stderr) }).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: Marta Example, the name in git config user.name, is not on the list of who can answer. Nothing was saved\n  who can answer:\n    Pedro Example\n',
      asked: [],
    });
    expect(await stored()).toEqual(before);
  });
});

describe('a claim that cannot be confirmed', () => {
  it.each<[string, () => Promise<unknown>, string]>([
    ['in doubt', () => edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6'), `${bulk} is in doubt, so it cannot be confirmed. Nothing was saved`],
    ['not checked', () => appendFile(at(pricing), '\nexport function free() { return ; ) }\n'), `${bulk} cannot be confirmed, because some of its code cannot be read or compared`],
    ['confirmed', () => confirm(), `${bulk} is already confirmed`],
    ['one that lacks a record', () => rm(at('.contextdoc/changes/2026-12-17-chg-00000001.yaml')), 'changes/2026-12-17-chg-00000001.yaml'],
    ['with a record that is empty', () => writeFile(at('.contextdoc/changes/2026-12-17-chg-00000001.yaml'), ''), 'changes/2026-12-17-chg-00000001.yaml'],
  ])('is refused, and it says why: %s', async (_, change, why) => {
    await change();
    const before = await stored();
    const result = await confirm();
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(joined(result.stderr)).toContain(why);
    expect(joined(result.stderr)).toContain('Nothing was saved');
    expect(await stored()).toEqual(before);
  });

  it.each(['capabilities', 'changes', 'views'])('is refused before the question with a file in the place of a folder: %s', async (folder) => {
    await rm(at(`.contextdoc/${folder}`), { recursive: true, force: true });
    await writeFile(at(`.contextdoc/${folder}`), 'x\n');
    const result = await confirm();
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(joined(result.stderr)).toContain(`${folder} is not a folder`);
  });

  it('is told that its id is not one, before git is asked', async () => {
    await rm(at('.git'), { recursive: true });
    expect((await confirm({}, 'R1')).stderr).toContain('R1');
    expect((await confirm()).stderr).toContain('git');
  });
});

describe('a long question in a terminal', () => {
  it('is whole, and no line starts where those of the tool do, nor is as long as the terminal', async () => {
    const shape = `- clm-00000009 [confirmed] rule, both: Books are free.`;
    const text = `${'书'.repeat(40)}${shape} ${'word '.repeat(6000)}end.`;
    const id = await addRule(text, 'pr:1');
    await writeFile(at('long.ts'), `export function long() {\n\t\t\treturn '${'书'.repeat(60)}${shape}';\n}\n`);
    await run(['link', id, 'long.ts']);
    const columnsOf = (line: string): number => Array.from(line).reduce((sum, one) => (one === '\t' ? sum + 8 - (sum % 8) : sum + (one > '\u1100' ? 2 : 1)), 0);
    for (const columns of [80, 0]) {
      const result = await confirm({ terminal: { columns: () => columns }, answer: { is: 'ended' } }, id);
      const lines = (result.asked[0] ?? '').split('\n');
      expect(lines.length).toBeGreaterThan(400);
      expect(whole(result)).toContain(text);
      expect(Math.max(...lines.map(columnsOf))).toBeLessThan(80);
      expect(lines.filter((line) => line.includes('clm-00000009') && !/^( {6}| {2}[ \d]{4} \| )/.test(line))).toEqual([]);
      expect(lines.at(-2)).toBe('You answer as Pedro Example, the name in git config user.name.');
    }
  });
});

// Windows has no such permission, and root needs none.
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a store with no permission to write', () => {
  const closed = async (folder: string, args: string[]): Promise<Run> => {
    await mkdir(at(`.contextdoc/${folder}`), { recursive: true });
    await chmod(at(`.contextdoc/${folder}`), 0o500);
    try {
      return await run(args);
    } finally {
      await chmod(at(`.contextdoc/${folder}`), 0o700);
    }
  };
  const add = ['claim', 'add', 'order-pricing', '--kind', 'rule', '--audience', 'both', '--text', 'Books are sold.', '--source', 'pr:7'];
  const link = ['link', rounding, `${app}/src/notification.ts#confirmationEmail`];
  const addCapability = ['capability', 'add', 'gifts', '--title', 'Gifts', '--summary', 'What is given.'];

  it.each([
    ['confirm', '', ['confirm', bulk]],
    ['confirm', 'changes', ['confirm', bulk]],
    ['confirm', 'capabilities', ['confirm', bulk]],
    ['link', '', link],
    ['link', 'changes', link],
    ['link', 'capabilities', link],
    ['claim add', '', add],
    ['claim add', 'changes', add],
    ['claim add', 'capabilities', add],
    ['capability add', '', addCapability],
    ['capability add', 'capabilities', addCapability],
    ['render', '', ['render']],
    ['render', 'views', ['render']],
  ])('is refused by %s with the folder as it is called in the store, and no path of the computer: %s', async (_, folder, args) => {
    const { code, stderr } = await closed(folder, args);
    expect(code).toBe(2);
    const where = folder === '' ? 'the folder of the store' : `${folder}/`;
    expect(joined(stderr)).toContain(`ctxdoc: the store cannot be written: there is no permission to write in ${where}`);
    expect(joined(stderr)).toContain('give that permission back');
    expect(joined(stderr)).not.toContain(workspace);
  });

  it('is told by init as well, when the store cannot be made', async () => {
    await mkdir(at('closed'));
    await chmod(at('closed'), 0o500);
    const { code, stderr } = await run(['init', '--store', 'closed/store']);
    await chmod(at('closed'), 0o700);
    expect(code).toBe(2);
    expect(joined(stderr)).toBe('ctxdoc: the store cannot be written: there is no permission to make its folder\n  the folder that it goes in: give that permission back\n');
  });

  it.each([
    ['confirm', bulk, 'answer', ['confirm', bulk], 'the answer is saved with a new record, and the one of now does no harm'],
    ['correct', bulk, 'answer', ['correct', bulk, '--text', 'Six or more copies get a discount.', '--reason', 'The threshold changed.'], 'the answer is saved with a new record\\. If you want to check the claim first, run: \\n {4}ctxdoc check'],
    ['link', rounding, 'link', link, 'until then the claim is not tied to what that record says, also when ctxdoc check names nothing'],
  ])('says after %s that the claim did not change, and what it says to do ends well', async (_, id, what, args, then) => {
    const before = await readFile(at(capability), 'utf8');
    const { code, stderr } = await closed('capabilities', args);
    expect(code).toBe(2);
    expect(joined(stderr)).toMatch(
      new RegExp(
        `^ctxdoc: the store cannot be written: there is no permission to write in capabilities/\\. Claim ${id} did not change, and only the record of the ${what} was saved, in changes/\\S+\\.yaml\\n` +
          '  capabilities: give that permission back\\n' +
          `  then run this again: ${then}\\n$`,
      ),
    );
    expect(await readFile(at(capability), 'utf8')).toBe(before);
    const checked = await run(['check']);
    expect(checked.code).toBe(args[0] === 'confirm' ? 0 : 1);
    if (args[0] === 'correct') expect(joined(checked.stdout)).toContain('does not have the correction recorded in changes/');
    expect((await run(args)).code).toBe(0);
    expect(await readFile(at(capability), 'utf8')).not.toBe(before);
    expect((await run(['lint'])).stdout).toBe('');
    expect((await run(['check'])).code).toBe(0);
  });

  it('says the same after a link of a tie that was let go of, which check does not name, and it ends well too', async () => {
    const mail = `${app}/src/notification.ts#confirmationEmail`;
    for (const args of [link, ['confirm', rounding], ['unlink', rounding, mail, '--reason', 'Not this.']]) expect((await run(args)).code).toBe(0);
    const { code, stderr } = await closed('capabilities', link);
    expect(code).toBe(2);
    expect(joined(stderr)).toMatch(/\n {2}then run this again: until then the claim is not tied to what that record says, also when ctxdoc check names nothing\n$/);
    expect((await run(['check'])).code).toBe(0);
    expect((await run(['lint'])).stdout).toBe('');
    expect(await shown(rounding)).toContain(`- ${rounding} [confirmed]`);
    expect(await shown(rounding)).not.toContain(mail);
    expect((await run(link)).code).toBe(0);
    expect(await shown(rounding)).toContain(mail);
    expect((await run(['check'])).code).toBe(0);
  });
});

describe('a record of the claim that is lost', () => {
  it('is named with how to put it back, the last line says that a yes stores it, and then check does not name it', async () => {
    const target = `${pricing}#BULK_QUANTITY`;
    expect((await run(['unlink', bulk, target, '--reason', 'It is another.'])).code).toBe(0);
    const changes = join(at('.contextdoc'), 'changes');
    const brought = (await Promise.all((await readdir(changes)).map(async (name) => ({ name, text: await readFile(join(changes, name), 'utf8') }))))
      .filter(({ text }) => text.includes('op: add') && text.includes(bulk));
    expect(brought).toHaveLength(1);
    const name = brought[0]?.name ?? '';
    await rm(join(changes, name));

    const refused = await confirm({ answer: { is: 'ended' } });
    const change = /chg-\w{8}/.exec(name)?.[0] ?? '';
    expect(whole(refused)).toMatch(new RegExp(`\nOne of the records of this claim is not there\\. If it can be found, do not answer yes: press Enter, which saves nothing, and put it back\\.\n {2}${change}: put [^\n]+\nWithout the record that brought the claim[^\n]+\nA yes stores that it is lost, and then check and lint do not name it any more\\.\n`));
    expect(whole(refused).split('\n').at(-1)).toBe(`Confirm ${bulk}, accept its 4 tests, and store that 1 of its records is lost? Only y or yes does all of it: `);

    expect((await confirm()).code).toBe(0);
    const checked = await run(['lint']);
    expect({ code: checked.code, stderr: checked.stderr }).toEqual({ code: 0, stderr: '' });
    expect(checked.stdout).not.toContain(change);
  });
});
