import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { arch, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { askedAgain, buildProgram, env, noTerminal, processesOf } from './real-terminal.js';

// Only to find out why the tests in a real terminal stop on macOS, and it comes out once that is known. From less to more, so that the
// first step that fails says whether it is the terminal of the tests or the program. Each one writes what it saw, also when it passes.

const terminalPy = ['python3', join(import.meta.dirname, 'terminal.py'), '80', 'terminal', 'terminal'];
const prompt = 'Start the list of who can answer? Only y or yes starts it: ';
/** Of each step. The test has some more, only for what it says to get out. */
const limit = 15_000;
let folder: string;

beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-terminal-steps-')));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

interface Running {
  /** Waits until the text is on the screen so many times. */
  until: (text: string, times?: number) => Promise<void>;
  type: (keys: string) => void;
  screen: () => string;
  /** Waits until the command ends. */
  end: () => Promise<void>;
  /** Nothing more comes in. */
  close: () => void;
}

/** Runs a command, does what the step says with it, and writes what was seen. Then it fails if the step did. */
async function step(name: string, [command = '', ...args]: readonly string[], does: (running: Running) => Promise<void>, cwd = folder): Promise<void> {
  const start = performance.now();
  const child = spawn(command, args, { cwd, env: env(), detached: true });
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
    close: () => child.stdin.end(),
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
    `  waited for: ${waiting}`,
    `  the command: ${ended}`,
    `  screen: ${JSON.stringify(screen)}`,
    `  errors: ${JSON.stringify(errors)}`,
    ...(over() ? [] : [`  running:\n${processesOf(child.pid)}`]),
  ].join('\n');
  process.stderr.write(`${seen}\n`);
  // The whole group, because a shell may have started more.
  if (!over() && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
  if (failed !== undefined) throw new Error(seen);
}

/** Types what answers the question, and again when it is said that it came too soon. */
async function answer({ until, type, screen, end }: Running, keys: string, last: string): Promise<void> {
  for (let times = 1; ; times += 1) {
    await until(prompt, times);
    await setTimeout(500);
    type(keys);
    while (!screen().includes(last) && screen().split(askedAgain).length <= times) await Promise.race([until(last), setTimeout(50)]);
    if (screen().includes(last)) return end();
  }
}

// What happens to a terminal when the first process of its session ends, seen from the side that opened it, as terminal.py does.
const afterTheEnd = `
import fcntl, os, select, termios, time
master, slave = os.openpty()
child = os.fork()
if child == 0:
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    os.write(slave, b"written by the session")
    os._exit(0)
os.set_blocking(master, False)
def tried(does):
    try:
        return repr(does())
    except Exception as error:
        return repr(error)
def settings(side):
    termios.tcgetattr(side)
    return "given"
seen = b""
until = time.time() + 5
while time.time() < until and b"session" not in seen:
    if select.select([master], [], [], 0.1)[0]:
        seen += os.read(master, 65536)
print("read while it ran:", seen)
print("settings, by the side of the command, while it was not collected:", tried(lambda: settings(slave)))
print("the command ended:", os.waitpid(child, 0)[1])
ready = [bool(select.select([master], [], [], 0.02)[0]) for _ in range(50)]
print("looked 50 times whether there is something to read: yes", sum(ready), "times")
print("reading gives:", tried(lambda: os.read(master, 65536)))
print("settings, by the side of the command:", tried(lambda: settings(slave)))
print("settings, by the side that opened it:", tried(lambda: settings(master)))
`;

const node = (code: string): string[] => [...terminalPy, process.execPath, '-e', code];

describe.skipIf(noTerminal !== undefined)('the terminal of the tests, step by step', { timeout: 30_000 }, () => {
  it('00 the versions', () => {
    const says = (command: string, ...args: string[]): string => {
      const { stdout, stderr, error } = spawnSync(command, args, { encoding: 'utf8' });
      return error?.message ?? `${stdout}${stderr}`.trim().replaceAll('\n', ' | ');
    };
    process.stderr.write(
      `${[
        '[step] 00 the versions',
        `  system: ${process.platform} ${release()} ${arch()} | ${process.platform === 'darwin' ? says('sw_vers') : says('uname', '-v')}`,
        `  python3: ${says('python3', '-c', 'import sys; print(sys.version, sys.executable)')}`,
        `  node: ${process.version}, libuv ${process.versions.uv}, ${process.execPath}`,
        `  script, expect: ${says('sh', '-c', 'command -v script expect')}`,
      ].join('\n')}\n`,
    );
  });

  it('01 a terminal once its session has ended, without terminal.py', () => step('01 a terminal once its session has ended, without terminal.py', ['python3', '-c', afterTheEnd], ({ end }) => end()));

  it('02 terminal.py, with a command that writes and ends', () =>
    step('02 terminal.py, with a command that writes and ends', [...terminalPy, 'sh', '-c', 'echo written; tty'], async ({ until, end }) => {
      await until('written');
      await end();
    }));

  it('03 terminal.py, with a command that reads a line', () =>
    step('03 terminal.py, with a command that reads a line', [...terminalPy, 'sh', '-c', 'printf "name? "; read -r line; echo "read <$line>"'], async ({ until, type, end }) => {
      await until('name? ');
      type('abc\r');
      await until('read <abc>');
      await end();
    }));

  it('04 Node is in a terminal, and writes', () =>
    step('04 Node is in a terminal, and writes', node('console.log(["terminals", process.stdin.isTTY, process.stdout.isTTY, process.stdout.columns].join(" "))'), async ({ until, end }) => {
      await until('terminals true true 80');
      await end();
    }));

  it('05 Node puts raw mode on and off', () =>
    step(
      '05 Node puts raw mode on and off',
      node('const i = process.stdin; i.setRawMode(true); console.log(`raw ${i.isRaw}`); i.setRawMode(false); console.log(`raw ${i.isRaw}`); i.pause()'),
      async ({ until, end }) => {
        await until('raw true');
        await until('raw false');
        await end();
      },
    ));

  it('06 a key gets to Node in raw mode', () =>
    step(
      '06 a key gets to Node in raw mode',
      node('const i = process.stdin; i.setRawMode(true); i.once("data", (d) => { console.log("key", d.toString("hex")); i.setRawMode(false); i.pause(); }); console.log("ready")'),
      async ({ until, type, end }) => {
        await until('ready');
        type('k');
        await until('key 6b');
        await end();
      },
    ));
});

describe.skipIf(noTerminal !== undefined)('the program, step by step', { timeout: 30_000 }, () => {
  let program: string;
  let count = 0;
  beforeAll(async () => {
    program = await buildProgram(folder);
  }, 120_000);

  const init = (): string[] => [process.execPath, program, 'init'];
  async function project(): Promise<string> {
    count += 1;
    const workspace = join(folder, `project-${String(count)}`);
    await mkdir(workspace);
    execFileSync('git', ['init', '--quiet'], { cwd: workspace, env: env() });
    execFileSync('git', ['config', 'user.name', 'Pedro Example'], { cwd: workspace, env: env() });
    return workspace;
  }
  const started = 'Started the list of who can answer, with Pedro Example';

  it('07 a command with no question', () =>
    step('07 a command with no question', [...terminalPy, process.execPath, program, '--help'], async ({ until, end }) => {
      await until('Usage');
      await end();
    }));

  it('08 the question, and nothing typed', async () =>
    step(
      '08 the question, and nothing typed',
      [...terminalPy, ...init()],
      async ({ until }) => {
        await until(prompt);
        // Time enough for all that comes after the question, if something does.
        await setTimeout(1_000);
      },
      await project(),
    ));

  it('09 the question and its answer', async () =>
    step('09 the question and its answer', [...terminalPy, ...init()], (running) => answer(running, 'y\r', started), await project()));

  it('10 the question and its answer, without terminal.py: script', async () => {
    // The script of macOS refuses what Node gives as input, which is a socket, and takes a pipe. That of Linux wants the command in one text.
    const opens = process.platform === 'darwin' ? 'script -q /dev/null "$@"' : 'script -qec "$(printf "%q " "$@")" /dev/null';
    await step(
      '10 the question and its answer, without terminal.py: script',
      ['bash', '-c', `cat | { ${opens}; echo "[script ended with $?]"; }`, 'bash', ...init()],
      (running) =>
        answer({ ...running, end: async () => {
          await running.until('[script ended with ');
          running.close();
          await running.end();
        } }, 'y\r', started),
      await project(),
    );
  });

  it('11 the question and its answer, without terminal.py: the pty of python3', async () =>
    step(
      '11 the question and its answer, without terminal.py: the pty of python3',
      ['python3', '-c', 'import os, pty, sys; print("[ended with %d]" % os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))', ...init()],
      (running) => answer(running, 'y\r', started),
      await project(),
    ));
});
