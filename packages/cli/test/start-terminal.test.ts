import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { askedAgain, buildProgram, closeTerminals, env, fg, fgOnceTyped, firstCheck, held, noTerminal, noTurn, openTerminal, stoppedByCtrlZ, typedAtTheShell, type Opened, type Options } from './real-terminal.js';

// The two questions that start the list of who can answer (ADR-0024, "The list"), with the real program in a real terminal. How an
// answer is read is the same as in confirm, and confirm-terminal.test.ts has more of it. Everything else is in people.test.ts.

if (noTerminal !== undefined) process.stderr.write(`start-terminal.test.ts is skipped, ${noTerminal}\n`);

const pedro = 'Pedro Example';
const prompt = 'Start the list of who can answer? Only y or yes starts it: ';
let folder: string;
let program: string;
let workspace: string;
let count = 0;

beforeAll(async () => {
  if (noTerminal !== undefined) return;
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-start-terminal-')));
  program = await buildProgram(folder);
  await makeWorkspace();
  await firstCheck({ program, workspace, command: ['init'], prompt });
}, 120_000);

afterAll(async () => {
  if (noTerminal === undefined) await rm(folder, { recursive: true, force: true });
});

beforeEach(async (context) => {
  context.skip(noTerminal !== undefined, noTerminal);
  await makeWorkspace();
});

async function makeWorkspace(): Promise<void> {
  count += 1;
  workspace = join(folder, `project-${String(count)}`);
  await mkdir(workspace);
  execFileSync('git', ['init', '--quiet'], { cwd: workspace, env: env() });
  execFileSync('git', ['config', 'user.name', pedro], { cwd: workspace, env: env() });
}

afterEach(closeTerminals);

/** The names of each record of the list. */
async function lists(): Promise<string[]> {
  const changes = join(workspace, '.contextdoc', 'changes');
  const files = await readdir(changes).catch(() => []);
  return Promise.all(files.map(async (file) => (await readFile(join(changes, file), 'utf8')).split('\n').filter((line) => line.includes('Example')).join('|')));
}
const startedWith = (list: string[]): void => {
  expect(list).toHaveLength(1);
  expect(list[0]).toContain(pedro);
};

// A no is not the same for both: the store is what init was asked for.
describe.each([
  { asked: 'init', command: ['init'], no: 0, notStarted: 'Nobody is on the list of who can answer for the claims: nobody said yes.' },
  { asked: 'people start', command: ['people', 'start'], no: 1, notStarted: 'Nothing was saved: the list of who can answer was not started.' },
])('the question of $asked in a real terminal', { timeout: 60_000 }, ({ asked, command, no, notStarted }) => {
  const open = (options: Partial<Options> = {}): Opened => openTerminal({ program, workspace, command, prompt, ...options });

  beforeEach(() => {
    if (noTerminal !== undefined || asked === 'init') return;
    // By a pipe it makes the store and asks nothing.
    execFileSync(process.execPath, [program, 'init'], { cwd: workspace, env: env() });
  });

  it.each(['y\r', 'yes\r'])('starts the list, and leaves the terminal as it was: %j', async (keys) => {
    const terminal = open();
    await terminal.seen(prompt);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: 0, asItWas: true });
    expect(screen).toContain(`Started the list of who can answer, with ${pedro}`);
    expect(screen.slice(screen.lastIndexOf('Started the list')).replaceAll('\r\n      ', '')).toMatch(/Add th(is|ese) files? to a commit: .*\.contextdoc\/changes\/[^ ]+\.yaml\. /);
    startedWith(await lists());
  });

  it.each<[string, string, number]>([
    ['n', 'n\r', no],
    ['Enter', '\r', no],
    ['yeah', 'yeah\r', no],
    ['the end of the input', '\u0004', no],
    ['Ctrl-C', '\u0003', 130],
    ['Ctrl-C after a y', 'y\u0003', 130],
    ['Ctrl-C just after y and Enter', 'y\r\u0003', 130],
  ])('starts no list with any other, says so, and leaves the terminal as it was: %s', async (_, keys, expected) => {
    const terminal = open();
    await terminal.seen(prompt);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: expected, asItWas: true });
    expect(screen.slice(screen.lastIndexOf(prompt)).replaceAll('\r\n      ', '')).toContain(`\r\n${notStarted}`);
    expect(await lists()).toEqual([]);
    // The store is whole.
    expect(execFileSync(process.execPath, [program, 'lint'], { cwd: workspace, env: env(), encoding: 'utf8' })).toBe('');
  });

  // All in one write, so that the Ctrl-Z comes just after the Enter whatever the computer does.
  it('stops with a Ctrl-Z just after y and Enter, saves nothing, and asks again after fg', async () => {
    const before = await lists();
    const terminal = open({ through: fg });
    await terminal.seen(prompt);
    await terminal.answer('y\r\u001a');
    await terminal.seen(stoppedByCtrlZ);
    await terminal.seen(prompt, 2);
    expect(await lists()).toEqual(before);
    await terminal.answer('y\r');
    expect((await terminal.ended).code).toBe(0);
    expect(await lists()).not.toEqual(before);
  });

  it.each([
    ['y and Enter', 'y\r'],
    ['y with no Enter', 'y'],
    ['a long paste', `x${'y\r'.repeat(3_000)}`],
  ])('does not count what was typed before the question, and a n answers then: %s', async (_, typedBefore) => {
    const terminal = open({ typedBefore, load: noTurn });
    await terminal.seen(prompt, 2);
    await terminal.answer('n\r');
    const { code, screen } = await terminal.ended;
    expect(code).toBe(no);
    expect(screen.split(askedAgain)).toHaveLength(2);
    expect(await lists()).toEqual([]);
  });

  it.each([
    ['SIGHUP', -1],
    ['SIGINT', -2],
    ['SIGQUIT', -3],
    ['SIGTERM', -15],
  ] as const)('leaves the terminal as it was, and starts no list, when it is ended with %s', async (signal, code) => {
    const terminal = open();
    await terminal.seen(prompt);
    terminal.signal(signal);
    expect(await terminal.ended).toMatchObject({ code, asItWas: true });
    expect(await lists()).toEqual([]);
  });

  it('cuts no word when it says that it asks again, in 40 columns', async () => {
    const terminal = open({ typedBefore: 'y\r', load: noTurn, columns: 40 });
    await terminal.seen(prompt, 2);
    await terminal.answer('n\r');
    const { code, screen } = await terminal.ended;
    expect(code).toBe(no);
    expect(screen).toContain('\r\nWhat was typed so far does not answer \r\n      it, so it is asked again.\r\n');
  });

  it.each(['before', 'after'] as const)('does not count what comes just %s the question is written, and a y answers then', async (moment) => {
    const terminal = open({ load: held, moment });
    await terminal.seen('[held]');
    terminal.type('y\r');
    await terminal.seen(prompt, 2);
    expect(await lists()).toEqual([]);
    await terminal.answer('y\r');
    expect((await terminal.ended).code).toBe(0);
    startedWith(await lists());
  });

  it.each([
    ['y\r', true],
    ['n\r', false],
    ['\r', false],
  ])('asks again after Ctrl-Z and fg, and what was typed before the Ctrl-Z does not answer: %j', async (keys, starts) => {
    const terminal = open({ through: fg });
    await terminal.seen(prompt);
    await terminal.answer('y');
    terminal.type('\u001a');
    await terminal.seen(stoppedByCtrlZ);
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: starts ? 0 : no, asItWas: true });
    expect(screen.split(prompt)).toHaveLength(3);
    if (starts) startedWith(await lists());
    else expect(await lists()).toEqual([]);
  });

  it('does not count a y that was typed after the Ctrl-Z, before the program had the terminal again, and only Enter then', async () => {
    const terminal = open({ through: fgOnceTyped });
    await terminal.seen(prompt);
    await typedAtTheShell(terminal, workspace, 'y');
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    const { screen, ...rest } = await terminal.ended;
    expect(await lists()).toEqual([]);
    expect(rest).toEqual({ code: no, asItWas: true });
    expect(screen).toContain(askedAgain);
  });
});

it('reads the answer of a second question in the same process', { timeout: 60_000 }, async () => {
  const twice = await buildProgram(join(folder, 'twice'), join(import.meta.dirname, 'asks-twice.ts'));
  const terminal = openTerminal({ program: twice, workspace, command: [], prompt: 'First? ' });
  await terminal.seen('First? ');
  await terminal.answer('n\r');
  await terminal.seen('Second? ');
  await terminal.answer('y\r');
  const { screen, ...rest } = await terminal.ended;
  expect(rest).toEqual({ code: 0, asItWas: true });
  expect(screen).toContain('{"is":"typed","text":"n"}');
  expect(screen).toContain('{"is":"typed","text":"y"}');
});

it('does not count what was typed between two questions of the same process', { timeout: 60_000 }, async () => {
  const twice = await buildProgram(join(folder, 'between'), join(import.meta.dirname, 'asks-twice.ts'));
  const goOn = `${workspace}-go-on`;
  const terminal = openTerminal({ program: twice, workspace, command: [goOn], prompt: 'Second? ' });
  await terminal.seen('First? ');
  await terminal.answer('n\r');
  await terminal.seen('[between]');
  terminal.type('y');
  // The terminal is in lines, and shows what is typed.
  await terminal.seen('[between]y');
  await writeFile(goOn, '');
  await terminal.seen('Second? ', 2);
  await terminal.answer('\r');
  const { screen, ...rest } = await terminal.ended;
  expect(screen).toContain('{"is":"typed","text":""}');
  expect(rest).toEqual({ code: 0, asItWas: true });
  expect(screen).toContain(askedAgain);
});
