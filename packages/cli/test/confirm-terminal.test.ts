import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { askedAgain, buildProgram, closeTerminals, comes, env, fg, fgOnceTyped, fgOnceTypedStartedBy, firstCheck, held, late, noTerminal, noTurn, openTerminal, repository, stopped, stoppedByCtrlZ, typedAtTheShell, type Opened, type Options } from './real-terminal.js';

// How the answer is read (ADR-0024, "How a person answers"), with the real program in a real terminal. The other two questions are in
// start-terminal.test.ts, and everything else of the command is in confirm.test.ts.

// The usual reporter counts what is skipped, and does not say why.
if (noTerminal !== undefined) process.stderr.write(`confirm-terminal.test.ts is skipped, ${noTerminal}\n`);

const app = 'fixtures/sample-app';
const bulk = 'clm-00000002';
const prompt = `Confirm ${bulk}? Only y or yes confirms it: `;
const nothingSaved = `Nothing was saved: ${bulk} is not confirmed.\r\n`;
/** That, just after the question, but for what moves the cursor there. */
const onlyNothingSaved = new RegExp(`^(?:${String.fromCharCode(27)}\\[\\d+G)?\r+\n${nothingSaved.replace('.', '\\.')}$`);
const onlyAskedAgain = new RegExp(`^(?:${String.fromCharCode(27)}\\[\\d+G)?\r+\n${askedAgain}\r\n[^a-z]*$`);
let folder: string;
let program: string;
let workspace: string;
let count = 0;

beforeAll(async () => {
  if (noTerminal !== undefined) return;
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-confirm-terminal-')));
  program = await buildProgram(folder);
  await makeWorkspace();
  await firstCheck({ program, workspace, command: ['confirm', bulk], prompt });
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
  await mkdir(join(workspace, app), { recursive: true });
  for (const part of ['src', 'test']) await cp(join(repository, app, part), join(workspace, app, part), { recursive: true });
  await cp(join(repository, 'fixtures', 'sample-store'), join(workspace, '.contextdoc'), { recursive: true });
  const people = peopleRecord({ id: 'a1', list: ['Pedro Example'] });
  await writeFile(join(workspace, '.contextdoc', 'changes', `${people.name}.yaml`), people.text);
  execFileSync('git', ['init', '--quiet'], { cwd: workspace, env: env() });
  execFileSync('git', ['config', 'user.name', 'Pedro Example'], { cwd: workspace, env: env() });
}

afterEach(closeTerminals);

const open = (options: Partial<Options> = {}): Opened => openTerminal({ program, workspace, command: ['confirm', bulk], prompt, ...options });

async function stored(): Promise<[string, string][]> {
  const entries = await readdir(join(workspace, '.contextdoc'), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(file, 'hex')]));
}
const isConfirmed = async (): Promise<boolean> =>
  (await readFile(join(workspace, '.contextdoc', 'capabilities', 'order-pricing.yaml'), 'utf8')).includes('status: confirmed');

/** It ends as it has to, with what was typed too soon said. First what was stored: that is worse than a wrong exit code. */
async function endsAfterTypingTooSoon(terminal: Opened, expected: number, before: [string, string][]): Promise<void> {
  const { screen, ...rest } = await terminal.ended;
  expect({ confirmed: await isConfirmed(), changed: JSON.stringify(await stored()) !== JSON.stringify(before) }).toEqual({ confirmed: expected === 0, changed: expected === 0 });
  expect(rest).toEqual({ code: expected, asItWas: true });
  expect(screen).toContain(askedAgain);
}

// Each one waits for what is on the screen, so the limit is only for a program that hangs, also in a very busy computer.
describe('the answer in a real terminal', { timeout: 60_000 }, () => {
  it.each(['y\r', 'yes\r'])('confirms the claim, and leaves the terminal as it was: %j', async (keys) => {
    const terminal = open();
    await terminal.seen(prompt);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: 0, asItWas: true });
    expect(screen).toContain(`Confirmed ${bulk}`);
    expect(await isConfirmed()).toBe(true);
  });

  it.each<[string, string, number]>([
    ['n', 'n\r', 1],
    ['Enter', '\r', 1],
    ['yeah', 'yeah\r', 1],
    ['the end of the input', '\u0004', 1],
    ['Ctrl-C', '\u0003', 130],
    ['Ctrl-C after a y', 'y\u0003', 130],
    ['Ctrl-C just after y and Enter', 'y\r\u0003', 130],
  ])('saves nothing with any other, says so with no trace, and leaves the terminal as it was: %s', async (_, keys, expected) => {
    const before = await stored();
    const terminal = open();
    await terminal.seen(prompt);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: expected, asItWas: true });
    expect(screen.slice(screen.lastIndexOf(prompt))).toMatch(new RegExp(`\r\n${nothingSaved.replace('.', '\\.')}$`));
    expect(screen).not.toMatch(/bug in ContextDoc|\n {4}at /);
    expect(await stored()).toEqual(before);
  });

  // All in one write, so that the Ctrl-Z comes just after the Enter whatever the computer does.
  it('stops with a Ctrl-Z just after y and Enter, saves nothing, and asks again after fg', async () => {
    const before = await stored();
    const terminal = open({ through: fg });
    await terminal.seen(prompt);
    await terminal.answer('y\r\u001a');
    await terminal.seen(stoppedByCtrlZ);
    await terminal.seen(prompt, 2);
    expect(await stored()).toEqual(before);
    await terminal.answer('y\r');
    expect((await terminal.ended).code).toBe(0);
    expect(await stored()).not.toEqual(before);
  });

  // Typed before the program starts, so that nobody has to be in time.
  it.each([
    ['y and Enter', 'y\r', undefined],
    ['y with no Enter', 'y', undefined],
    ['y and Enter, and the process gets no turn', 'y\r', noTurn],
    ['y with no Enter, and the process gets no turn', 'y', noTurn],
  ])('does not count what was typed before the question: %s', async (_, typedBefore, load) => {
    const before = await stored();
    const terminal = open({ typedBefore, load });
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    expect((await terminal.ended).code).toBe(1);
    expect(await stored()).toEqual(before);
  });

  // One read gives 4,095 bytes at the most, and the terminal keeps few more: the rest comes only after those are read.
  it.each([4_095, 4_097, 6_001, 20_001, 100_001])('does not count a long paste made before the question, however many reads it takes: %i bytes', async (bytes) => {
    const before = await stored();
    const terminal = open({ typedBefore: `x${'y\r'.repeat((bytes - 1) / 2)}`, load: noTurn });
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    const { code, screen } = await terminal.ended;
    expect(code).toBe(1);
    // It is asked again once, and nothing of the paste is after either question.
    expect(screen.split(prompt)).toEqual([expect.any(String), expect.stringMatching(onlyAskedAgain), expect.stringMatching(onlyNothingSaved)]);
    expect(await stored()).toEqual(before);
  });

  it('stops with a Ctrl-C at the end of a long paste made before the question', async () => {
    const before = await stored();
    const { screen, ...rest } = await open({ typedBefore: `x${'y\r'.repeat(10_000)}\u0003`, load: noTurn }).ended;
    expect(rest).toEqual({ code: 130, asItWas: true });
    expect(screen.split(prompt)).toEqual([expect.any(String), expect.stringMatching(onlyNothingSaved)]);
    expect(await stored()).toEqual(before);
  });

  it.each([
    ['before', 'y\r'],
    ['after', 'y\r'],
    ['before', 'y'],
    ['after', 'y'],
  ] as const)('does not count what comes just %s the question is written, says so and asks again: %j', async (moment, keys) => {
    const before = await stored();
    const terminal = open({ load: held, moment });
    await terminal.seen('[held]');
    terminal.type(keys);
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: 1, asItWas: true });
    expect(screen.replace('[held]', '').split(prompt)).toEqual([expect.any(String), expect.stringMatching(onlyAskedAgain), expect.stringContaining(nothingSaved)]);
    expect(await stored()).toEqual(before);
  });

  it.each(['before', 'after'] as const)('stops with a Ctrl-C that comes just %s the question is written', async (moment) => {
    const before = await stored();
    const terminal = open({ load: held, moment });
    await terminal.seen('[held]');
    terminal.type('y\r\u0003');
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: 130, asItWas: true });
    expect(screen.endsWith(`\r\n${nothingSaved}`)).toBe(true);
    expect(await stored()).toEqual(before);
  });

  // Ten turns have to bring nothing, one after another. The first says that one is not enough, and the second that what comes starts
  // the count again: without that, what comes in the turn 12 would be after the count.
  it.each([
    ['after a turn that brought nothing', { 4: 'y\r' }],
    ['twice, with less than ten turns between them', { 4: 'y', 12: 'y\r' }],
  ])('does not count what comes %s', async (_, coming) => {
    const before = await stored();
    const terminal = open({ load: comes, coming });
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    const { code, screen } = await terminal.ended;
    expect(code).toBe(1);
    expect(screen.split(prompt)).toHaveLength(3);
    expect(await stored()).toEqual(before);
  });

  it('says that what was typed does not count when the process goes on after it was stopped and nothing counted yet', async () => {
    const terminal = open({ load: comes, coming: { 4: 'y', 6: 'SIGCONT' } });
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    const { code, screen } = await terminal.ended;
    expect(code).toBe(1);
    expect(screen.split(prompt)[1]).toMatch(onlyAskedAgain);
  });

  it.each([
    ['', undefined],
    [', and the process gets no turn', noTurn],
  ])('counts what is typed after the question, also when something was typed before%s', async (_, load) => {
    const terminal = open({ typedBefore: 'y', load });
    await terminal.seen(prompt, 2);
    await terminal.answer('y\r');
    expect((await terminal.ended).code).toBe(0);
    expect(await isConfirmed()).toBe(true);
  });

  it.each([
    ['y', 0],
    ['n', 1],
  ])('goes on asking after Ctrl-Z and fg, and what is typed then answers: %s', async (key, expected) => {
    const terminal = open({ through: fg });
    await terminal.seen(prompt);
    await terminal.answer('\u001a');
    await terminal.seen(stoppedByCtrlZ);
    await terminal.seen(prompt, 2);
    await terminal.answer(`${key}\r`);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: expected, asItWas: true });
    expect(screen).not.toContain('Warning');
    expect(await isConfirmed()).toBe(expected === 0);
  });

  it.each([
    ['y\r', 0],
    ['\r', 1],
  ])('asks again after Ctrl-Z and fg, and what was typed before the Ctrl-Z does not answer: %j', async (keys, expected) => {
    const terminal = open({ through: fg });
    await terminal.seen(prompt);
    await terminal.answer('y');
    terminal.type('\u001a');
    await terminal.seen(stoppedByCtrlZ);
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: expected, asItWas: true });
    expect(screen.split(prompt)).toHaveLength(3);
    expect(await isConfirmed()).toBe(expected === 0);
  });

  it.each([
    ['y\r', 0],
    ['\r', 1],
  ])('asks again after a Ctrl-Z, and fg, that comes when nothing counts yet, with a y before it: %j', async (keys, expected) => {
    const terminal = open({ load: held, moment: 'after', through: fg });
    await terminal.seen('[held]');
    terminal.type('y\u001a');
    await terminal.seen(stoppedByCtrlZ);
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: expected, asItWas: true });
    expect(screen.split(prompt)).toHaveLength(3);
    expect(await isConfirmed()).toBe(expected === 0);
  });

  it.each([
    ['y\r', 0],
    ['\r', 1],
  ])('does not count a y that was typed after the Ctrl-Z, before the program had the terminal again: %j', async (keys, expected) => {
    const before = await stored();
    const terminal = open({ through: fgOnceTyped });
    await terminal.seen(prompt);
    await typedAtTheShell(terminal, workspace, 'y');
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    await endsAfterTypingTooSoon(terminal, expected, before);
  });

  // As a shell that a person types in does, it leaves the terminal in lines: a y with no Enter cannot be read until the Enter comes.
  const bringBack = 'stty "$was"; echo "[stopped]"; until [ -e "$TYPED" ]; do sleep 0.05; done; fg; exit $?';
  it.each([
    ['y\r', 0],
    ['\r', 1],
  ])('does not count what was typed while another program had it stopped, when nothing counted yet: %j', async (keys, expected) => {
    const before = await stored();
    const terminal = open({ load: stopped, through: `was=$(stty -g); "$@"; ${bringBack}` });
    await terminal.seen('[stopped]');
    terminal.type('y');
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    await endsAfterTypingTooSoon(terminal, expected, before);
  });

  const sayingWhich = `bash -c 'echo "[process $$]"; exec "$@"' bash "$@"`;
  const processOf = (terminal: Opened): number => Number(/\[process (\d+)\]/.exec(terminal.screen())?.[1]);
  it.each([
    ['y', 'y\r', 0],
    ['y', '\r', 1],
    ['y\r', 'y\r', 0],
    ['y\r', '\r', 1],
  ])('does not count what was typed while another program had it stopped at the question: %j, and then %j', async (typed, keys, expected) => {
    const before = await stored();
    const terminal = open({ through: `was=$(stty -g); ${sayingWhich}; ${bringBack}` });
    await terminal.seen(prompt);
    await setTimeout(300);
    process.kill(processOf(terminal), 'SIGSTOP');
    await terminal.seen('[stopped]');
    terminal.type(typed);
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    await endsAfterTypingTooSoon(terminal, expected, before);
  });

  const thenAnswered = fgOnceTypedStartedBy.flatMap(([by, through]) => [[by, '\r', 1, through], [by, 'y\r', 0, through]] as const);
  it.each(thenAnswered)('gives the shell back with one Ctrl-Z, and a y and Enter typed then does not answer, when it is started %s, and then %j', async (_, keys, expected, through) => {
    const before = await stored();
    const terminal = open({ through });
    await terminal.seen(prompt);
    await typedAtTheShell(terminal, workspace, 'y\r');
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    await endsAfterTypingTooSoon(terminal, expected, before);
  });

  it('does not count what was typed while another program had it stopped, when it hears late that it was stopped', async () => {
    const before = await stored();
    const terminal = open({ load: late, through: `was=$(stty -g); ${sayingWhich}; ${bringBack}` });
    await terminal.seen(prompt);
    await setTimeout(300);
    process.kill(processOf(terminal), 'SIGSTOP');
    await terminal.seen('[stopped]');
    terminal.type('y\r');
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    await endsAfterTypingTooSoon(terminal, 1, before);
  });

  // With no shell nothing else is written meanwhile, and the terminal is not left in lines.
  it.each([80, 30])('asks again in a line of its own, and what was typed meanwhile does not answer, when it goes on with no shell: %i columns', async (columns) => {
    const before = await stored();
    const terminal = open({ columns, through: `exec ${sayingWhich}` });
    await terminal.seen(prompt);
    await setTimeout(300);
    process.kill(processOf(terminal), 'SIGSTOP');
    terminal.type('y\r');
    await setTimeout(300);
    process.kill(processOf(terminal), 'SIGCONT');
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: 1, asItWas: true });
    // So the old question stays whole above the new one, also when it takes more than one line.
    expect(screen.split(prompt)[1]).toMatch(/\r\n/);
    // And nothing that was typed is thrown away in silence.
    expect(screen.split(prompt)[1]?.replaceAll('\r\n      ', '')).toContain(askedAgain);
    expect(await stored()).toEqual(before);
  });

  it.each([
    ['SIGHUP', -1],
    ['SIGINT', -2],
    ['SIGQUIT', -3],
    ['SIGTERM', -15],
  ] as const)('leaves the terminal as it was, and saves nothing, when it is ended with %s', async (signal, code) => {
    const before = await stored();
    const terminal = open();
    await terminal.seen(prompt);
    terminal.signal(signal);
    expect(await terminal.ended).toMatchObject({ code, asItWas: true });
    expect(await stored()).toEqual(before);
  });

  it('is asked in one that does not say how wide it is, cut at 80 columns', async () => {
    const terminal = open({ columns: 0 });
    await terminal.seen(prompt);
    await terminal.answer('\r');
    const { code, screen } = await terminal.ended;
    expect(code).toBe(1);
    // But for the line of the question, which has what moves the cursor.
    expect(Math.max(...screen.split('\r\n').filter((line) => !line.includes(prompt)).map((line) => line.length))).toBeLessThan(80);
  });

  it.each([
    ['input', { input: '/dev/null' }],
    ['output', { output: '/dev/null' }],
  ])('is not asked when only its %s is not a terminal', async (what, not) => {
    const before = await stored();
    const { code, asItWas, screen } = await open(not).ended;
    expect({ code, asItWas }).toEqual({ code: 2, asItWas: true });
    expect(screen.replace(/\r\n {6}/g, '')).toContain(`its ${what} is not one`);
    expect(screen).not.toContain('Claim ');
    expect(await stored()).toEqual(before);
  });
});
