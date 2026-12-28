import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { arch, constants, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { askedAgain, buildProgram, env, fg, noTerminal, processesOf } from './real-terminal.js';

// Only to know what Ctrl-Z and fg do on macOS, in the shells that a person has there, and it comes out once that is known. First with
// a command that is not ours, and then with a question of the program. Each one writes what it saw, also when it passes.

const terminalPy = ['python3', join(import.meta.dirname, 'terminal.py'), '80', 'terminal', 'terminal'];
const prompt = 'Start the list of who can answer? Only y or yes starts it: ';
/** What a shell says of a command that Ctrl-Z stopped. */
const stoppedCode = String(128 + constants.signals.SIGTSTP);
/** Of each step. The test has some more, only for what it says to get out. */
const limit = 15_000;
let folder: string;
let program: string;

beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-terminal-steps-')));
  if (noTerminal === undefined) program = await buildProgram(folder);
}, 120_000);
afterAll(() => rm(folder, { recursive: true, force: true }));

interface Running {
  /** Waits until the text is on the screen so many times. */
  until: (text: string, times?: number) => Promise<void>;
  type: (keys: string) => void;
  screen: () => string;
  /** Waits until the command ends. */
  end: () => Promise<void>;
  /** Writes something more with what was seen. */
  note: (text: string) => void;
}

/** Runs a command, does what the step says with it, and writes what was seen. Then it fails if the step did. */
async function step(name: string, [command = '', ...args]: readonly string[], does: (running: Running) => Promise<void>, cwd = folder): Promise<void> {
  const start = performance.now();
  const child = spawn(command, args, {
    cwd,
    // With no settings of the person who runs them, and the command where a shell can be told to run it.
    env: { ...env(), HOME: folder, TERM: 'xterm-256color', STEP_NODE: process.execPath, STEP_PROGRAM: program },
    detached: true,
  });
  const notes: string[] = [];
  const notYet = 'it had not ended';
  let [screen, errors, waiting, ended] = ['', '', 'nothing', notYet];
  child.stdout.on('data', (data: Buffer) => (screen += data.toString()));
  child.stderr.on('data', (data: Buffer) => (errors += data.toString()));
  // It can end before what is typed gets there.
  child.stdin.on('error', () => undefined);
  const over = (): boolean => ended !== notYet;
  child.on('close', (code, signal) => {
    ended = `ended with ${String(code ?? signal)}`;
  });
  child.on('error', (error) => {
    ended = `could not start: ${error.message}`;
  });
  const wait = async (what: string, isThere: () => boolean): Promise<void> => {
    waiting = what;
    while (!isThere()) {
      if (performance.now() - start > limit) throw new Error(`it did not come in ${String(limit / 1_000)} s: ${what}`);
      if (over()) throw new Error(`it ended without it: ${what}`);
      await setTimeout(20);
    }
    waiting = 'nothing';
  };
  const running: Running = {
    until: (text, times = 1) => wait(`${JSON.stringify(text)} on the screen, ${String(times)} in all`, () => screen.split(text).length > times),
    type: (keys) => child.stdin.write(keys),
    screen: () => screen,
    end: () => wait('the end of the command', over),
    note: (text) => notes.push(`  ${text}`),
  };
  let failed: string | undefined;
  try {
    await does(running);
  } catch (error) {
    failed = error instanceof Error ? error.message : String(error);
  }
  const seen = [
    `[step] ${name}: ${failed === undefined ? 'PASSES' : 'FAILS'} in ${String(Math.round(performance.now() - start))} ms`,
    ...(failed === undefined ? [] : [`  why: ${failed}`]),
    ...notes,
    `  waited for: ${waiting}`,
    `  the command: ${ended}`,
    `  screen: ${JSON.stringify(screen)}`,
    `  errors: ${JSON.stringify(errors)}`,
    ...(over() ? [] : [`  running:\n${processesOf(child.pid)}`]),
  ].join('\n');
  process.stderr.write(`${seen}\n`);
  // One by one, because what a shell starts is in a group of its own, and what is stopped hears nothing else.
  if (!over()) for (const [, pid] of processesOf(child.pid).matchAll(/^ +(\d+) /gm)) killed(Number(pid));
  if (failed !== undefined) throw new Error(seen);
}

function killed(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // It ended meanwhile.
  }
}

/** The path of a command, or undefined when it is not on this system. */
const pathOf = (command: string): string | undefined => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', command], { encoding: 'utf8' }).stdout.trim() || undefined;

/** What a command that is not on this system has instead of its step: it is said, and it is not a failure. */
const notHere = (name: string): void => {
  process.stderr.write(`[step] ${name}: NOT ON THIS SYSTEM\n`);
};

describe.skipIf(noTerminal !== undefined)('Ctrl-Z and fg, step by step', { timeout: 30_000 }, () => {
  it('00 the versions', () => {
    const says = (command: string, ...args: string[]): string => {
      const { stdout, stderr, error } = spawnSync(command, args, { encoding: 'utf8' });
      return error?.message ?? `${stdout}${stderr}`.trim().replaceAll('\n', ' | ');
    };
    const shell = (name: string, path: string | undefined): string => `  ${name}: ${path === undefined || !existsSync(path) ? 'not on this system' : `${path}, ${says(path, '--version').split(' | ')[0] ?? ''}`}`;
    process.stderr.write(
      `${[
        '[step] 00 the versions',
        `  system: ${process.platform} ${release()} ${arch()} | ${process.platform === 'darwin' ? says('sw_vers') : says('uname', '-v')}`,
        `  python3: ${says('python3', '-c', 'import sys; print(sys.version, sys.executable)')}`,
        `  node: ${process.version}, libuv ${process.versions.uv}, ${process.execPath}`,
        shell('the bash of the tests', pathOf('bash')),
        shell('/bin/bash', '/bin/bash'),
        shell('zsh', pathOf('zsh')),
      ].join('\n')}\n`,
    );
  });

  // Whether bash hears that cat stopped. Not hearing it is an answer too, so only what comes after it can fail.
  describe.each([
    ['01 the way of before, bash -c with set -m', ['-c'], `set -m; ${fg}`],
    ['02 the way of now, bash -i -c', ['--norc', '--noprofile', '-i', '-c'], fg],
  ])('%s', (name, options, does) => {
    it.each(['bash', '/bin/bash'])('with cat, in %s', async (bash) => {
      const title = `${name}, with cat, in ${bash}`;
      if (pathOf(bash) === undefined) { notHere(title); return; }
      await step(title, [...terminalPy, bash, ...options, does, 'bash', 'cat'], async ({ until, type, screen, end, note }) => {
        type('one\r');
        await until('one\r\none');
        type('\u001a');
        const said = `[stopped with ${stoppedCode}]`;
        for (let waited = 0; waited < 3_000 && !screen().includes(said); waited += 50) await setTimeout(50);
        note(`does it hear that cat stopped: ${screen().includes(said) ? 'YES' : 'NO, in 3 s'}`);
        if (!screen().includes(said)) return;
        type('two\r');
        await until('two\r\ntwo');
        type('\u0004');
        await end();
      });
    });
  });

  const ready = '[ready] ';
  /** Starts to use a shell: from here on it says when it waits for a command. */
  async function start({ until, type, screen }: Running): Promise<void> {
    while (screen() === '') await Promise.race([until('\n'), setTimeout(50)]);
    await setTimeout(500);
    // In two pieces, so that what is typed is not what is waited for.
    type(`PS1='[rea''dy] '\r`);
    await until(ready);
  }
  /** Types a command in the shell, and waits until it asks for another one. */
  async function run({ until, type, screen }: Running, command: string): Promise<void> {
    const times = screen().split(ready).length;
    type(command);
    await until(ready, times);
  }
  /** What the shell says of the last command. */
  async function code(running: Running, expected: string): Promise<void> {
    await run(running, 'echo "[code $?]"\r');
    await running.until(`[code ${expected}]`);
  }

  describe.each([
    ['zsh', 'zsh', ['-f', '-i']],
    ['/bin/bash', '/bin/bash', ['--norc', '--noprofile', '-i']],
  ])('in the %s of a person', (name, shell, options) => {
    it('03 cat', async () => {
      const title = `03 cat, Ctrl-Z and fg in an interactive ${name}`;
      if (pathOf(shell) === undefined) { notHere(title); return; }
      await step(title, [...terminalPy, shell, ...options], async (running) => {
        const { until, type, end } = running;
        await start(running);
        type('cat\r');
        await setTimeout(300);
        type('one\r');
        await until('one\r\none');
        await run(running, '\u001a');
        await code(running, stoppedCode);
        type('fg\r');
        await setTimeout(300);
        type('two\r');
        await until('two\r\ntwo');
        await run(running, '\u0004');
        await code(running, '0');
        type('exit\r');
        await end();
      });
    });

    it('04 the question', async () => {
      const title = `04 the question, Ctrl-Z and fg in an interactive ${name}`;
      if (pathOf(shell) === undefined) { notHere(title); return; }
      const workspace = join(folder, `project-${name.replaceAll('/', '')}`);
      await mkdir(workspace);
      execFileSync('git', ['init', '--quiet'], { cwd: workspace, env: env() });
      execFileSync('git', ['config', 'user.name', 'Pedro Example'], { cwd: workspace, env: env() });
      const saved = async (): Promise<number> => (await readdir(join(workspace, '.contextdoc', 'changes')).catch(() => [])).length;
      await step(
        title,
        [...terminalPy, shell, ...options],
        async (running) => {
          const { until, type, screen, end, note } = running;
          /** Asks, types something with no Enter, leaves with Ctrl-Z, comes back with fg, and gives the answer. */
          const asks = async (command: string, before: string, keys: string, last: string): Promise<void> => {
            const times = screen().split(prompt).length;
            type(`"$STEP_NODE" "$STEP_PROGRAM" ${command}\r`);
            await until(prompt, times);
            await setTimeout(500);
            type(before);
            await setTimeout(300);
            await run(running, '\u001a');
            await code(running, stoppedCode);
            const shells = screen().split(ready).length;
            type('fg\r');
            await until(prompt, times + 1);
            for (;;) {
              const again = screen().split(askedAgain).length;
              await setTimeout(500);
              type(keys);
              while (!screen().includes(last) && screen().split(askedAgain).length === again) await Promise.race([until(last), setTimeout(50)]);
              if (screen().includes(last)) break;
            }
            await until(ready, shells);
            await code(running, '0');
          };
          await start(running);
          await asks('init', 'y', '\r', 'Nobody is on the list of who can answer for the claims');
          note(`a y, Ctrl-Z, fg and only Enter: records saved: ${String(await saved())}, and it has to be 0`);
          if ((await saved()) !== 0) throw new Error('something was saved that nobody answered');
          await asks('people start', '', 'y\r', 'Started the list of who can answer, with Pedro Example');
          note(`Ctrl-Z, fg, and then a y: records saved: ${String(await saved())}, and it has to be 1`);
          if ((await saved()) !== 1) throw new Error('the answer was not saved');
          type('exit\r');
          await end();
        },
        workspace,
      );
    });
  });
});
