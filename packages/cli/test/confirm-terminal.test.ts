import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { peopleRecord } from '@contextdoc/core/testing';
import { build } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// How the answer is read (ADR-0024, "How a person answers"), with the real program in a real terminal, which python3 opens: Node
// cannot, and it needs no dependency. Everything else of the command is in confirm.test.ts.
// The tests run before the build, so the program is bundled here from its sources.

// Null when there is no python3, and another number when it has no terminals, as on Windows.
const { status } = spawnSync('python3', ['-c', 'import fcntl, os, termios; os.waitstatus_to_exitcode(0)']);
const noTerminal = status === 0 ? undefined : 'no real terminal to answer in: it needs python3 with termios, which Windows does not have';
// The usual reporter counts what is skipped, and does not say why.
if (noTerminal !== undefined) process.stderr.write(`confirm-terminal.test.ts is skipped, ${noTerminal}\n`);

const repository = join(import.meta.dirname, '..', '..', '..');
const app = 'fixtures/sample-app';
const bulk = 'clm-00000002';
const prompt = `Confirm ${bulk}? Only y or yes confirms it: `;
const nothingSaved = `Nothing was saved: ${bulk} is not confirmed.\r\n`;
/** That, just after the question, but for what moves the cursor there. */
const onlyNothingSaved = new RegExp(`^(?:${String.fromCharCode(27)}\\[\\d+G)?\r+\n${nothingSaved.replace('.', '\\.')}$`);
const [noTurn, held, stopped] = ['no-turn.mjs', 'held.mjs', 'stopped.mjs'].map((name) => pathToFileURL(join(import.meta.dirname, name)).href);
// What a shell says of a command that Ctrl-Z stopped: the number of that signal is not the same on Linux and on macOS.
const stoppedByCtrlZ = `[stopped with ${String(128 + constants.signals.SIGTSTP)}]`;
let folder: string;
let workspace: string;
let count = 0;

beforeAll(async () => {
  if (noTerminal !== undefined) return;
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-confirm-terminal-')));
  await build({
    configFile: false,
    logLevel: 'error',
    ssr: { noExternal: true, resolve: { conditions: ['@contextdoc/source', 'import', 'default'] } },
    build: {
      ssr: join(import.meta.dirname, '..', 'src', 'bin.ts'),
      outDir: join(folder, 'program'),
      rolldownOptions: { external: ['typescript'], output: { entryFileNames: 'bin.mjs' } },
    },
  });
  // The compiler is not bundled, so it has to be found from there.
  const compiler = createRequire(join(repository, 'packages', 'anchors', 'package.json')).resolve('typescript/package.json');
  await mkdir(join(folder, 'program', 'node_modules'));
  await symlink(dirname(compiler), join(folder, 'program', 'node_modules', 'typescript'), 'dir');
}, 120_000);

afterAll(async () => {
  if (noTerminal === undefined) await rm(folder, { recursive: true, force: true });
});

beforeEach(async (context) => {
  context.skip(noTerminal !== undefined, noTerminal);
  count += 1;
  workspace = join(folder, `project-${String(count)}`);
  await mkdir(join(workspace, app), { recursive: true });
  for (const part of ['src', 'test']) await cp(join(repository, app, part), join(workspace, app, part), { recursive: true });
  await cp(join(repository, 'fixtures', 'sample-store'), join(workspace, '.contextdoc'), { recursive: true });
  const people = peopleRecord({ id: 'a1', list: ['Pedro Example'] });
  await writeFile(join(workspace, '.contextdoc', 'changes', `${people.name}.yaml`), people.text);
  execFileSync('git', ['init', '--quiet'], { cwd: workspace, env: env() });
  execFileSync('git', ['config', 'user.name', 'Pedro Example'], { cwd: workspace, env: env() });
});

// Without the git of whoever runs the tests, nor the marks of an agent that runs them.
function env(): Record<string, string | undefined> {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(folder, 'no-such-config'),
    GIT_CONFIG_NOSYSTEM: '1',
    CLAUDE_CODE_CHILD_SESSION: undefined,
    CODEX_CI: undefined,
  };
}

interface Opened {
  /** Waits until the text is on the screen, so that nothing is proved by a command that never got there. */
  seen: (text: string, times?: number) => Promise<void>;
  type: (keys: string) => void;
  /** Types what answers the question, and again when nothing of it got to the screen, because it came when nothing counts yet. */
  answer: (keys: string) => Promise<void>;
  screen: () => string;
  signal: (signal: 'SIGHUP' | 'SIGQUIT') => void;
  ended: Promise<{ code: number; asItWas: boolean; screen: string }>;
}

interface Options {
  columns?: number;
  input?: string;
  output?: string;
  typedBefore?: string;
  /** A module that Node loads before the program. */
  load?: string | undefined;
  /** The moment that held.mjs, when it is the one that is loaded, holds the program at. */
  moment?: 'before' | 'after';
  /** What a shell does with the command, which is "$@". */
  through?: string;
}

function open({ columns = 80, input = 'terminal', output = 'terminal', typedBefore = '', load, moment, through }: Options = {}): Opened {
  const command = [process.execPath, ...(load === undefined ? [] : ['--import', load]), join(folder, 'program', 'bin.mjs'), 'confirm', bulk];
  const args = [String(columns), input, output, ...(through === undefined ? [] : ['bash', '-c', through, 'bash']), ...command];
  const child = spawn('python3', [join(import.meta.dirname, 'terminal.py'), ...args], { cwd: workspace, env: { ...env(), TYPED_BEFORE: typedBefore, TYPED: `${workspace}-typed`, HELD: moment } });
  let [screen, said] = ['', ''];
  let look = (): void => undefined;
  child.stdout.on('data', (data: Buffer) => {
    screen += data.toString();
    look();
  });
  child.stderr.on('data', (data: Buffer) => (said += data.toString()));
  const ended = new Promise<{ code: number; asItWas: boolean; screen: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', () => {
      try {
        resolve({ ...(JSON.parse(said) as { code: number; asItWas: boolean }), screen });
      } catch {
        reject(new Error(`the terminal could not be opened: ${said}`));
      }
    });
  });
  const toTheAnswer = `\u001b[${String(prompt.length + 1)}G`;
  // Without what held.mjs writes, nor the move of the cursor that comes with the question: they are not a sign of what was typed.
  const plain = (): string => screen.replaceAll('[held]', '').replaceAll(toTheAnswer, '');
  const over = ended.then(() => true, () => true);
  const has = (text: string, times: number): boolean => screen.split(text).length > times;
  return {
    seen: (text, times = 1) =>
      Promise.race([
        new Promise<void>((resolve) => {
          look = () => {
            if (has(text, times)) resolve();
          };
          look();
        }),
        ended.then((result) => {
          if (!has(text, times)) throw new Error(`it ended without showing ${text}: ${JSON.stringify(result)}`);
        }),
      ]),
    type: (keys) => child.stdin.write(keys),
    answer: async (keys) => {
      await setTimeout(300);
      const before = plain();
      for (let waited = 0; plain() === before; waited += 20) {
        if (waited % 2_000 === 0) child.stdin.write(keys);
        if (await Promise.race([over, setTimeout(20, false)])) return;
      }
    },
    screen: () => screen,
    signal: (signal) => child.kill(signal),
    ended,
  };
}

async function stored(): Promise<[string, string][]> {
  const entries = await readdir(join(workspace, '.contextdoc'), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(file, 'hex')]));
}
const isConfirmed = async (): Promise<boolean> =>
  (await readFile(join(workspace, '.contextdoc', 'capabilities', 'order-pricing.yaml'), 'utf8')).includes('status: confirmed');

// Each one waits for what is on the screen, so the limit is only for a program that hangs, also in a very busy computer.
describe('the answer in a real terminal', { timeout: 120_000 }, () => {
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

  // Typed before the program starts, so that nobody has to be in time.
  it.each([
    ['y and Enter', 'y\r', undefined],
    ['y with no Enter', 'y', undefined],
    ['y and Enter, and the process gets no turn', 'y\r', noTurn],
    ['y with no Enter, and the process gets no turn', 'y', noTurn],
  ])('does not count what was typed before the question: %s', async (_, typedBefore, load) => {
    const before = await stored();
    const terminal = open({ typedBefore, load });
    await terminal.seen(prompt);
    await terminal.answer('\r');
    expect((await terminal.ended).code).toBe(1);
    expect(await stored()).toEqual(before);
  });

  // One read gives 4,095 bytes at the most, and the terminal keeps few more: the rest comes only after those are read.
  it.each([4_095, 4_097, 6_001, 20_001, 100_001])('does not count a long paste made before the question, however many reads it takes: %i bytes', async (bytes) => {
    const before = await stored();
    const terminal = open({ typedBefore: `x${'y\r'.repeat((bytes - 1) / 2)}`, load: noTurn });
    await terminal.seen(prompt);
    await terminal.answer('\r');
    const { code, screen } = await terminal.ended;
    expect(code).toBe(1);
    // The question is there once, and nothing of the paste is after it.
    expect(screen.split(prompt)).toEqual([expect.any(String), expect.stringMatching(onlyNothingSaved)]);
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
  ] as const)('does not count what comes just %s the question is written: %j', async (moment, keys) => {
    const before = await stored();
    const terminal = open({ load: held, moment });
    await terminal.seen('[held]');
    terminal.type(keys);
    await terminal.seen(prompt);
    await terminal.answer('\r');
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: 1, asItWas: true });
    expect(screen.split(prompt)).toHaveLength(2);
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

  it.each([
    ['', undefined],
    [', and the process gets no turn', noTurn],
  ])('counts what is typed after the question, also when something was typed before%s', async (_, load) => {
    const terminal = open({ typedBefore: 'y', load });
    await terminal.seen(prompt);
    await terminal.answer('y\r');
    expect((await terminal.ended).code).toBe(0);
    expect(await isConfirmed()).toBe(true);
  });

  it.each([
    ['y', 0],
    ['n', 1],
  ])('goes on asking after Ctrl-Z and fg, and what is typed then answers: %s', async (key, expected) => {
    const terminal = open({ through: 'set -m; "$@"; echo "[stopped with $?]"; fg; exit $?' });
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
    const terminal = open({ through: 'set -m; "$@"; echo "[stopped with $?]"; fg; exit $?' });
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
    const terminal = open({ load: held, moment: 'after', through: 'set -m; "$@"; echo "[stopped with $?]"; fg; exit $?' });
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

  // As a shell that a person types in does, it leaves the terminal in lines: a y with no Enter cannot be read until the Enter comes.
  const bringBack = 'stty "$was"; echo "[stopped]"; until [ -e "$TYPED" ]; do sleep 0.05; done; fg; exit $?';
  it.each([
    ['y\r', 0],
    ['\r', 1],
  ])('does not count what was typed while another program had it stopped, when nothing counted yet: %j', async (keys, expected) => {
    const terminal = open({ load: stopped, through: `set -m; was=$(stty -g); "$@"; ${bringBack}` });
    await terminal.seen('[stopped]');
    terminal.type('y');
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    expect(await terminal.ended).toMatchObject({ code: expected, asItWas: true });
    expect(await isConfirmed()).toBe(expected === 0);
  });

  it.each([
    ['y\r', 0],
    ['\r', 1],
  ])('does not count what was typed while another program had it stopped at the question: %j', async (keys, expected) => {
    const terminal = open({ through: `set -m; was=$(stty -g); bash -c 'echo "[process $$]"; exec "$@"' bash "$@"; ${bringBack}` });
    await terminal.seen(prompt);
    await setTimeout(300);
    process.kill(Number(/\[process (\d+)\]/.exec(terminal.screen())?.[1]), 'SIGSTOP');
    await terminal.seen('[stopped]');
    terminal.type('y');
    await terminal.seen(prompt, 2);
    await terminal.answer(keys);
    expect(await terminal.ended).toMatchObject({ code: expected, asItWas: true });
    expect(await isConfirmed()).toBe(expected === 0);
  });

  it.each([
    ['SIGHUP', -1],
    ['SIGQUIT', -3],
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
