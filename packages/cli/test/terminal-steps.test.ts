import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { arch, constants, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { askedAgain, buildProgram, env, noTerminal, processesOf } from './real-terminal.js';

// Only to know what a key typed before the program has the terminal again does on macOS, in the shells that a person has there, and it
// comes out once that is known. First the kernel alone, then a small program that is not ours, and then a question of the program. Each
// one writes what it saw, also when it passes.

const terminalPy = ['python3', join(import.meta.dirname, 'terminal.py'), '80', 'terminal', 'terminal'];
const prompt = 'Start the list of who can answer? Only y or yes starts it: ';
/** What a shell says of a command that Ctrl-Z stopped. */
const stoppedCode = String(128 + constants.signals.SIGTSTP);
const stoppedFromOutside = String(128 + constants.signals.SIGSTOP);
/** What follows it is typed once the terminal keeps lines, and terminal.py says whether it still did just after. */
const onceInLines = '[once in lines]';
/**
 * Brings the program back in a shell that is busy for a moment, and types a y meanwhile. The program takes the terminal again in less than
 * a thousandth of a second, so a y that is typed after fg gets there before only by chance.
 */
const fgWhileTyping = `sleep 0.3; fg\r${onceInLines}y`;
/** Of each step. The test has some more, only for what it says to get out. */
const limit = 15_000;
let folder: string;
let program: string;
let small: string;

/** Reads as the question does, with nothing else: "without" goes to raw while it reads, and "with" pauses first. Ctrl-Z stops it, and q ends it. */
const smallProgram = `
const { stdin, stdout } = process;
let since = 0;
async function toRaw() {
  if (process.argv[2] === 'with') {
    stdin.pause();
    await new Promise((resolve) => setImmediate(resolve));
  }
  stdin.setRawMode(false);
  stdin.setRawMode(true);
  since = performance.now();
  stdout.write('[raw]\\r\\n');
  stdin.resume();
}
stdin.on('data', (data) => {
  const keys = data.toString();
  if (keys.includes('\\u001a')) {
    stdin.setRawMode(false);
    process.kill(process.pid, 'SIGTSTP');
    return;
  }
  stdout.write('[came ' + JSON.stringify(keys) + ' after ' + Math.round(performance.now() - since) + ' ms]\\r\\n');
  if (!keys.includes('q')) return;
  stdin.setRawMode(false);
  process.exit();
});
process.on('SIGCONT', toRaw);
toRaw();
`;

/** Asks the kernel of macOS as libuv does, in a terminal that nobody else uses, and writes whether it tells that a key waits. */
const kernelAlone = `
import array, fcntl, os, select, termios

def change(end, on):
    now = termios.tcgetattr(end)
    now[3] = now[3] | termios.ICANON | termios.ECHO if on else now[3] & ~(termios.ICANON | termios.ECHO)
    termios.tcsetattr(end, termios.TCSANOW, now)

def ask(queue, end, flags=select.KQ_EV_ADD):
    queue.control([select.kevent(end, select.KQ_FILTER_READ, flags)], 0, 0)

def says(queue, end, when):
    told = queue.control(None, 1, 0.5)
    count = array.array("i", [0])
    fcntl.ioctl(end, termios.FIONREAD, count)
    print(f"    {when}: {f'TOLD, {told[0].data} to read' if told else 'NOT TOLD'}; FIONREAD says {count[0]}", flush=True)

def terminal(title, lines):
    print(f"  {title}", flush=True)
    typed, end = os.openpty()
    change(end, lines)
    return typed, end, select.kqueue()

def typed_in_lines(title):
    typed, end, queue = terminal(title, True)
    ask(queue, end)
    os.write(typed, b"y")
    says(queue, end, "a y typed in lines")
    change(end, False)
    says(queue, end, "then raw")
    return typed, end, queue

typed, end, queue = typed_in_lines("it waits to read, and then asks again")
ask(queue, end)
says(queue, end, "asked again")

typed, end, queue = typed_in_lines("it waits to read, forgets it, and then asks again")
ask(queue, end, select.KQ_EV_DELETE)
ask(queue, end)
says(queue, end, "forgotten and asked again")

typed, end, queue = typed_in_lines("it waits to read, and one more key comes")
os.write(typed, b"x")
says(queue, end, "one more key")

typed, end, queue = terminal("it starts to wait once the terminal is raw", True)
os.write(typed, b"y")
change(end, False)
ask(queue, end)
says(queue, end, "a y typed in lines, then raw, and then asked for the first time")

typed, end, queue = terminal("the y is typed at the shell, which has the terminal raw", False)
ask(queue, end)
os.write(typed, b"y")
says(queue, end, "a y typed in raw")
change(end, True)
says(queue, end, "then lines")
change(end, False)
says(queue, end, "then raw")
ask(queue, end)
says(queue, end, "asked again")
`;

beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-terminal-steps-')));
  small = join(folder, 'small.mjs');
  await writeFile(small, smallProgram);
  if (noTerminal === undefined) program = await buildProgram(folder);
}, 120_000);
afterAll(() => rm(folder, { recursive: true, force: true }));

interface Running {
  /** Waits until the text is on the screen so many times. */
  until: (text: string, times?: number) => Promise<void>;
  type: (keys: string) => void;
  screen: () => string;
  /** What terminal.py said. */
  errors: () => string;
  /** The process and all that it started. */
  processes: () => string;
  /** Waits until the command ends. */
  end: () => Promise<void>;
  /** Writes something more with what was seen. */
  note: (text: string) => void;
}

/** Runs a command, does what the step says with it, and writes what was seen. Then it fails if the step did, unless it is only there to be read. */
async function step(name: string, [command = '', ...args]: readonly string[], does: (running: Running) => Promise<void>, { cwd = folder, onlyToRead = false } = {}): Promise<void> {
  const start = performance.now();
  const child = spawn(command, args, {
    cwd,
    // With no settings of the person who runs them, and the command where a shell can be told to run it.
    env: { ...env(), HOME: folder, TERM: 'xterm-256color', STEP_NODE: process.execPath, STEP_PROGRAM: program, STEP_SMALL: small, ONCE_IN_LINES: onceInLines },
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
    errors: () => errors,
    processes: () => processesOf(child.pid),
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
    `[step] ${name}: ${failed !== undefined ? (onlyToRead ? 'COULD NOT BE SEEN WHOLE' : 'FAILS') : onlyToRead ? 'SEEN' : 'PASSES'} in ${String(Math.round(performance.now() - start))} ms`,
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
  if (failed !== undefined && !onlyToRead) throw new Error(seen);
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

  /** Of each thing that was typed once the terminal was in lines, whether it still was just after. */
  const told = ({ errors }: Running): boolean[] => [...errors().matchAll(/"inLines": (true|false)/g)].map(([, inLines]) => inLines === 'true');

  // These two are only to be read: nothing that they see is a failure.
  it('05 the kernel alone', () => {
    const title = '05 the kernel alone, with no Node and no shell';
    if (process.platform !== 'darwin') {
      process.stderr.write(`[step] ${title}: ONLY ON macOS\n`);
      return;
    }
    const { stdout, stderr, error, status } = spawnSync('python3', ['-c', kernelAlone], { encoding: 'utf8', timeout: limit });
    process.stderr.write(`[step] ${title}: ${status === 0 ? 'SEEN' : 'COULD NOT BE SEEN WHOLE'}\n${stdout}  errors: ${JSON.stringify(`${stderr}${error?.message ?? ''}`)}\n`);
  });

  it.each(['without', 'with'])('06 a small program, %s the pause', async (pause) => {
    await step(
      `06 a small program that is not ours, ${pause} the pause, in an interactive /bin/bash`,
      [...terminalPy, '/bin/bash', '--norc', '--noprofile', '-i'],
      async (running) => {
        const { until, type, screen, end, note } = running;
        const times = (text: string): number => screen().split(text).length - 1;
        const came = (from: number): string => screen().slice(from).match(/\[came .*?ms\]/g)?.join(' ') ?? 'NOTHING';
        await start(running);
        type(`"$STEP_NODE" "$STEP_SMALL" ${pause}\r`);
        await until('[raw]');
        for (let time = 1; time <= 3; time += 1) {
          await setTimeout(300);
          await run(running, '\u001a');
          const [from, raw, already] = [screen().length, times('[raw]'), told(running).length];
          type(fgWhileTyping);
          await until('[raw]', raw + 1);
          await setTimeout(1_000);
          const inTime = told(running).slice(already).includes(true);
          note(`the y got there before the program had the terminal: ${inTime ? 'YES' : 'NO, so this proves nothing'}`);
          note(`  what came in 1 s: ${came(from)}`);
          const next = screen().length;
          type('x');
          await setTimeout(500);
          note(`  what came after one more key, an x: ${came(next)}`);
          if (inTime) break;
        }
        type('q');
        await until('"q"').catch(() => undefined);
        await until(ready, times(ready));
        type('exit\r');
        await end();
      },
      { onlyToRead: true },
    );
  });

  describe.each([
    ['zsh', 'zsh', ['-f', '-i']],
    ['/bin/bash', '/bin/bash', ['--norc', '--noprofile', '-i']],
  ])('in the %s of a person', (name, shell, options) => {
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
        { cwd: workspace },
      );
    });

    // The three times that a y can be typed before the program has the terminal.
    it.each([
      ['07 Ctrl-Z, and a y with fg', 'Ctrl-Z'],
      ['08 stopped from outside, and a y with fg', 'outside'],
      ['09 a y with the command', 'nothing'],
    ] as const)('%s', async (what, stops) => {
      const title = `${what}, in an interactive ${name}`;
      if (pathOf(shell) === undefined) { notHere(title); return; }
      const all = join(folder, title.replaceAll(/\W+/g, '-'));
      await mkdir(all);
      let stores = 0;
      /** A project with nobody on the list, for each time: what is saved in it is only of that one. */
      const store = async (): Promise<string> => {
        const workspace = join(all, `store-${String((stores += 1))}`);
        await mkdir(workspace);
        execFileSync('git', ['init', '--quiet'], { cwd: workspace, env: env() });
        execFileSync('git', ['config', 'user.name', 'Pedro Example'], { cwd: workspace, env: env() });
        execFileSync(process.execPath, [program, 'init'], { cwd: workspace, env: env(), stdio: 'ignore' });
        return workspace;
      };
      const wrong: string[] = [];
      await step(
        title,
        [...terminalPy, shell, ...options],
        async (running) => {
          const { until, type, screen, processes, end, note } = running;
          const times = (text: string): number => screen().split(text).length - 1;
          /** Asks, types a y before the program has the terminal, and then the answer. Says whether that y got there in time, and what was saved. */
          const asks = async (between: string, answer: string): Promise<{ inTime: boolean; saved: number }> => {
            const workspace = await store();
            await run(running, `cd ${JSON.stringify(workspace)}\r`);
            const [questions, already] = [times(prompt), told(running).length];
            const command = '"$STEP_NODE" "$STEP_PROGRAM" people start\r';
            if (stops === 'nothing') type(`${command}${between}y`);
            else {
              type(command);
              await until(prompt, questions + 1);
              await setTimeout(300);
              if (stops === 'Ctrl-Z') await run(running, '\u001a');
              else {
                const shells = times(ready);
                process.kill(Number(/^ +(\d+) .*bin\.mjs/m.exec(processes())?.[1]), 'SIGSTOP');
                await until(ready, shells + 1);
              }
              await code(running, stops === 'Ctrl-Z' ? stoppedCode : stoppedFromOutside);
              type(between === '' ? 'fg\ry' : fgWhileTyping);
            }
            await until(prompt, questions + (stops === 'nothing' ? 1 : 2));
            await setTimeout(500);
            const [said, shells] = [times(askedAgain), times(ready)];
            note(`  before the answer, the program had said that something came too soon: ${said > saidBefore ? 'YES' : 'NO'}`);
            for (;;) {
              const again = times(askedAgain);
              type(answer);
              while (times(ready) === shells && times(askedAgain) === again) await Promise.race([until(ready, shells + 1), setTimeout(50)]);
              if (times(ready) > shells) break;
              await setTimeout(500);
            }
            saidBefore = times(askedAgain);
            const changes = await readdir(join(workspace, '.contextdoc', 'changes')).catch(() => []);
            // In one go it is there before the shell has even read the Enter.
            return { inTime: between === '' || told(running).slice(already).includes(true), saved: changes.length };
          };
          let saidBefore = 0;
          await start(running);
          for (const [how, between, answer, expected] of [
            ['a y once the terminal is in lines, and only Enter', onceInLines, '\r', 0],
            ['a y in one go with that Enter, and only Enter', '', '\r', 0],
            ['a y once the terminal is in lines, and a real y', onceInLines, 'y\r', 1],
          ] as const) {
            for (let time = 1; ; time += 1) {
              note(`${how}, time ${String(time)}:`);
              const { inTime, saved } = await asks(between, answer);
              note(`  the first y got there before the program had the terminal: ${inTime ? 'YES' : 'NO, so this proves nothing'}`);
              note(`  records saved: ${String(saved)}, and it has to be ${String(expected)}`);
              if (inTime) {
                if (saved > expected) wrong.push(`something was saved that nobody answered (${how})`);
                if (saved < expected) wrong.push(`a real y was not taken (${how})`);
                break;
              }
              if (time === 3) {
                wrong.push(`the first y never got there in time, so nothing is proved (${how})`);
                break;
              }
            }
          }
          type('exit\r');
          await end();
          if (wrong.length > 0) throw new Error(wrong.join('; '));
        },
        { cwd: all },
      );
    });
  });
});
