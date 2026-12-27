import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdir, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

// The real program in a real terminal, which python3 opens: Node cannot, and it needs no dependency. For the tests of the questions.

// Null when there is no python3, and another number when it has no terminals, as on Windows.
const { status } = spawnSync('python3', ['-c', 'import fcntl, os, termios; os.waitstatus_to_exitcode(0)']);
export const noTerminal = status === 0 ? undefined : 'no real terminal to answer in: it needs python3 with termios, which Windows does not have';

export const repository = join(import.meta.dirname, '..', '..', '..');
/** Modules that Node loads before the program. */
export const [noTurn, held, stopped, comes] = ['no-turn.mjs', 'held.mjs', 'stopped.mjs', 'comes.mjs'].map((name) => pathToFileURL(join(import.meta.dirname, name)).href);
// What a shell says of a command that Ctrl-Z stopped: the number of that signal is not the same on Linux and on macOS.
export const stoppedByCtrlZ = `[stopped with ${String(128 + constants.signals.SIGTSTP)}]`;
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
    CODEX_CI: undefined,
  };
}

const terminals = new Set<ChildProcess>();
/** Closes what a test that failed left open. */
export function closeTerminals(): void {
  // Any other signal would go to the command.
  terminals.forEach((terminal) => terminal.kill('SIGKILL'));
  terminals.clear();
}

export interface Opened {
  /** Waits until the text is on the screen, so that nothing is proved by a command that never got there. */
  seen: (text: string, times?: number) => Promise<void>;
  type: (keys: string) => void;
  /** Types what answers the question, and again when the program says that it came too soon. Something always gets to the screen. */
  answer: (keys: string) => Promise<void>;
  screen: () => string;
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
  /** What a shell does with the command, which is "$@". */
  through?: string;
}

export function openTerminal({ program, workspace, command: asked, prompt, columns = 80, input = 'terminal', output = 'terminal', typedBefore = '', load, moment, coming, through }: Options): Opened {
  const command = [process.execPath, ...(load === undefined ? [] : ['--import', load]), program, ...asked];
  const args = [String(columns), input, output, ...(through === undefined ? [] : ['bash', '-c', through, 'bash']), ...command];
  const child = spawn('python3', [join(import.meta.dirname, 'terminal.py'), ...args], {
    cwd: workspace,
    env: { ...env(), TYPED_BEFORE: typedBefore, TYPED: `${workspace}-typed`, HELD: moment, COMING: JSON.stringify(coming), PROMPT: prompt },
  });
  terminals.add(child);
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
      for (;;) {
        await setTimeout(300);
        const [before, times] = [plain(), joined().split(askedAgain).length];
        child.stdin.write(keys);
        while (plain() === before) if (await Promise.race([over, setTimeout(20, false)])) return;
        if (!has(askedAgain, times)) return;
      }
    },
    screen: () => screen,
    signal: (signal) => child.kill(signal),
    ended,
  };
}
