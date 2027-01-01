import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import type { TestContext } from 'vitest';

// The real program in a real terminal, which python3 opens: Node cannot, and it needs no dependency. For the tests of the questions.

// Null when there is no python3, and another number when it has no terminals, as on Windows.
const { status } = spawnSync('python3', ['-c', 'import fcntl, os, termios; os.waitstatus_to_exitcode(0)']);
export const noTerminal = status === 0 ? undefined : 'no real terminal to answer in: it needs python3 with termios, which Windows does not have';

export const repository = join(import.meta.dirname, '..', '..', '..');
/** Modules that Node loads before the program. */
export const [noTurn, held, stopped, comes, late] = ['no-turn.mjs', 'held.mjs', 'stopped.mjs', 'comes.mjs', 'late.mjs'].map((name) => pathToFileURL(join(import.meta.dirname, name)).href);
/** What a person does with Ctrl-Z and fg, for through: says that the command stopped, brings it back, and ends as it does. */
export const fg = '"$@"; echo "[stopped with $?]"; fg; exit $?';
/** The same, but the shell waits until typedAtTheShell has typed: what is typed then is there before the program takes the terminal again. */
const onceTyped = (run: string): string => `set -o pipefail; ${run}; echo "[stopped with $?]"; until [ -e "$TYPED-at-the-shell" ]; do sleep 0.05; done; fg; exit $?`;
export const fgOnceTyped = onceTyped('"$@"');
/**
 * The same, with the command started by another program that stays, and in a pipe of two programs: Ctrl-Z has to stop them all, or the
 * shell does not come back.
 */
export const fgOnceTypedStartedBy = [
  ['by another program', onceTyped(`sh -c '"$@"; exit $?' sh "$@"`)],
  // A command that asks takes no pipe for its input or its output, so the pipe is beside them: it lasts as long as the command does.
  ['in a pipe of two programs', `exec 3>&1; ${onceTyped('"$@" 4>&1 >&3 | cat')}`],
] as const;
// What a shell says of a command that Ctrl-Z stopped: the number of that signal is not the same on Linux and on macOS.
export const stoppedByCtrlZ = `[stopped with ${String(128 + constants.signals.SIGTSTP)}]`;
/** Leaves with Ctrl-Z, types that at the shell of fgOnceTyped, and lets it bring the program back. */
export async function typedAtTheShell(terminal: Opened, workspace: string, keys: string): Promise<void> {
  terminal.type('\u001a');
  await terminal.seen(stoppedByCtrlZ);
  terminal.type(keys);
  // The terminal is in lines, and shows what is typed.
  await terminal.seen(`${stoppedByCtrlZ}\r\n${keys}`);
  await writeFile(`${workspace}-typed-at-the-shell`, '');
}
/** What is said when something came when nothing counted yet. Then it is asked again. */
export const askedAgain = 'What was typed so far does not answer it, so it is asked again.';

/** Bundles the program, or another one, from its sources, because the tests run before the build. Gives its path. */
export async function buildProgram(folder: string, source = join(import.meta.dirname, '..', 'src', 'bin.ts')): Promise<string> {
  await build({
    configFile: false,
    logLevel: 'error',
    ssr: { noExternal: true, resolve: { conditions: ['@contextdoc/source', 'import', 'default'] } },
    build: {
      ssr: source,
      outDir: join(folder, 'program'),
      rolldownOptions: { external: ['typescript'], output: { entryFileNames: 'bin.mjs' } },
    },
  });
  // The compiler is not bundled, so it has to be found from there.
  const compiler = createRequire(join(repository, 'packages', 'anchors', 'package.json')).resolve('typescript/package.json');
  await mkdir(join(folder, 'program', 'node_modules'));
  await symlink(dirname(compiler), join(folder, 'program', 'node_modules', 'typescript'), 'dir');
  return join(folder, 'program', 'bin.mjs');
}

// Without the git of whoever runs the tests, nor the marks of an agent that runs them.
export function env(): Record<string, string | undefined> {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(import.meta.dirname, 'no-such-config'),
    GIT_CONFIG_NOSYSTEM: '1',
    CLAUDE_CODE_CHILD_SESSION: undefined,
    CLAUDECODE: undefined,
    CODEX_CI: undefined,
    NO_COLOR: '1',
    // An interactive bash cuts and writes the history of whoever runs the tests, also with --norc.
    HISTFILE: '',
  };
}

/** A text with its control characters to be seen, and without the middle when it is long: a paste is on the screen too. */
function visible(text: string): string {
  const cut = text.length > 4_000 ? `${text.slice(0, 1_000)}[... ${String(text.length - 4_000)} more ...]${text.slice(-3_000)}` : text;
  return JSON.stringify(cut).replace(/[\u007f-\u009f]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** The process and all that it started, one in each line: its number, that of its parent, its state (Z has ended) and its command. */
export function processesOf(pid: number | undefined): string {
  const { stdout, error } = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,stat=,command='], { encoding: 'utf8' });
  if (error !== undefined) return `  not known: ${error.message}`;
  const all = stdout.split('\n').map((line) => ({ line: line.trim().slice(0, 300), numbers: line.trim().split(/\s+/).map(Number) }));
  const from = (parent: number | undefined): string[] =>
    all.filter(({ numbers }) => numbers[1] === parent).flatMap(({ line, numbers }) => [`  ${line}`, ...from(numbers[0])]);
  return [...all.filter(({ numbers }) => numbers[0] === pid).map(({ line }) => `  ${line}`), ...from(pid)].join('\n') || '  none';
}

/** Each terminal that is open, with what there is in it. */
const terminals = new Map<ChildProcess, () => string>();
/** Closes what a test that failed left open, and adds to its error what there was: a test that ends at its limit says nothing else. */
export function closeTerminals(context?: TestContext): void {
  const left = [...terminals.values()].map((saw) => saw());
  // Any other signal would go to the command.
  terminals.forEach((_, terminal) => terminal.kill('SIGKILL'));
  terminals.clear();
  if (context?.task.result?.state === 'fail' && left.length > 0) throw new Error(left.join('\n'));
}

export interface Opened {
  /** Waits until the text is on the screen, so that nothing is proved by a command that never got there. */
  seen: (text: string, times?: number) => Promise<void>;
  type: (keys: string) => void;
  /** Types what answers the question, and again when the program says that it came too soon. Something always gets to the screen. */
  answer: (keys: string) => Promise<void>;
  screen: () => string;
  /** The step that is waited for, the screen until now, what terminal.py said, and what is still running. */
  saw: () => string;
  signal: (signal: 'SIGHUP' | 'SIGINT' | 'SIGQUIT' | 'SIGTERM') => void;
  ended: Promise<{ code: number; asItWas: boolean; screen: string }>;
}

export interface Options {
  /** Where the program is, the folder it runs in, what it is asked to do, and the question that it ends with. */
  program: string;
  workspace: string;
  command: readonly string[];
  prompt: string;
  columns?: number;
  input?: string;
  output?: string;
  typedBefore?: string;
  /** A module that Node loads before the program. */
  load?: string | undefined;
  /** The moment that held.mjs, when it is the one that is loaded, holds the program at. */
  moment?: 'before' | 'after' | undefined;
  /** What comes.mjs, when it is the one that is loaded, brings, and in which turns after the question. */
  coming?: Readonly<Record<number, string>>;
  /** What the shell of a person does with the command, which is "$@". */
  through?: string;
}

// The bash of macOS is 3.2, which hears that a command stopped only when it is interactive: with set -m alone it waits for ever.
const shell = ['bash', '--norc', '--noprofile', '-i', '-c'];

export function openTerminal({ program, workspace, command: asked, prompt, columns = 80, input = 'terminal', output = 'terminal', typedBefore = '', load, moment, coming, through }: Options): Opened {
  const command = [process.execPath, ...(load === undefined ? [] : ['--import', load]), program, ...asked];
  const args = [String(columns), input, output, ...(through === undefined ? [] : [...shell, through, 'bash']), ...command];
  const child = spawn('python3', [join(import.meta.dirname, 'terminal.py'), ...args], {
    cwd: workspace,
    env: { ...env(), TYPED_BEFORE: typedBefore, TYPED: `${workspace}-typed`, HELD: moment, COMING: JSON.stringify(coming), PROMPT: prompt },
  });
  let [screen, said] = ['', ''];
  let look = (): void => undefined;
  let step = 'nothing yet';
  const waitsFor = async <T>(what: string, wait: Promise<T>): Promise<T> => {
    step = what;
    const result = await wait;
    step = `${what}, and it came`;
    return result;
  };
  const saw = (): string =>
    [
      `The last step in the terminal waited for ${step}.`,
      `The screen until then: ${visible(screen)}`,
      `What terminal.py said in its errors: ${visible(said)}`,
      `What was running, from terminal.py on:\n${processesOf(child.pid)}`,
    ].join('\n');
  terminals.set(child, saw);
  child.stdout.on('data', (data: Buffer) => {
    screen += data.toString();
    look();
  });
  child.stderr.on('data', (data: Buffer) => (said += data.toString()));
  const ended = new Promise<{ code: number; asItWas: boolean; screen: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', () => {
      terminals.delete(child);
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
  /** With each line that goes on put back in its own. */
  const joined = (): string => screen.replaceAll('\r\n      ', '');
  const over = ended.then(() => true, () => true);
  const has = (text: string, times: number): boolean => joined().split(text).length > times;
  return {
    seen: (text, times = 1) =>
      waitsFor(`the screen to show ${JSON.stringify(text)}, ${String(times)} in all`, Promise.race([
        new Promise<void>((resolve) => {
          look = () => {
            if (has(text, times)) resolve();
          };
          look();
        }),
        ended.then((result) => {
          if (!has(text, times)) throw new Error(`it ended without showing ${text}: ${JSON.stringify(result)}`);
        }),
      ])),
    type: (keys) => child.stdin.write(keys),
    answer: (keys) => waitsFor(`something on the screen after typing ${JSON.stringify(keys)}`, (async () => {
      for (;;) {
        await setTimeout(300);
        const [before, times] = [plain(), joined().split(askedAgain).length];
        child.stdin.write(keys);
        while (plain() === before) if (await Promise.race([over, setTimeout(20, false)])) return;
        if (!has(askedAgain, times)) return;
      }
    })()),
    screen: () => screen,
    saw,
    signal: (signal) => child.kill(signal),
    get ended() {
      return waitsFor('the command to end', ended);
    },
  };
}

/** Enough for a very busy computer: it takes less than a second in one that is not. */
const firstLimit = 20_000;

/**
 * Before the tests of a file: the question comes, it is answered, and the command ends. If not, the file fails here, soon and with what
 * there was, and not each of its tests at its own limit.
 */
export async function firstCheck(options: Options): Promise<void> {
  const terminal = openTerminal(options);
  const steps = async (): Promise<void> => {
    await terminal.seen(options.prompt);
    await terminal.answer('n\r');
    await terminal.ended;
  };
  const limit = new AbortController();
  const late = setTimeout(firstLimit, undefined, { signal: limit.signal }).then(() => {
    throw new Error(`it did not end in ${String(firstLimit / 1_000)} s`);
  });
  try {
    await Promise.race([steps(), late]);
  } catch (error) {
    throw new Error(`No question can be asked and answered in a real terminal, so no test of this file is run: ${error instanceof Error ? error.message : String(error)}\n${terminal.saw()}`, { cause: error });
  } finally {
    limit.abort();
    closeTerminals();
  }
}
