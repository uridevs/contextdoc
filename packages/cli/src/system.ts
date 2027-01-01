import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { CommandError, encodeId, type FileHistory, type VersionInGit } from '@contextdoc/core';
import type { CliEnvironment, GitReader } from './environment.js';
import { nonEmpty, shownPath } from './locate-store.js';
import { pastFilesIn } from './past-files.js';
import { ownTerminal } from './terminal.js';

const run = promisify(execFile);

/** The real world: this process, the system clock, random ids and the git of the current directory. */
export function systemEnvironment(cwd = process.cwd(), env: CliEnvironment['env'] = process.env): CliEnvironment {
  return {
    cwd,
    env,
    stdout: writeOut,
    stderr: writeErr,
    clock: { now: () => new Date() },
    // ADR-0016: 40 random bits per id.
    ids: { next: (prefix) => encodeId(prefix, randomBytes(5)) },
    git: gitIn(cwd, env),
    terminal: ownTerminal,
    onStop,
  };
}

const writeOut = writerTo(() => process.stdout);
const writeErr = writerTo(() => process.stderr);

/**
 * Writes until who reads closes the pipe, as head does when it has enough, or the terminal. From then on it says nothing,
 * also not that: the command finishes its work and ends with its own code. Any other error still ends it.
 */
function writerTo(output: () => NodeJS.WriteStream): (text: string) => void {
  let state: 'new' | 'open' | 'closed' = 'new';
  return (text) => {
    if (state === 'closed') return;
    if (state === 'new') {
      state = 'open';
      // Node tells it after the write, and once for each write that was under way.
      output().on('error', (error: NodeJS.ErrnoException) => {
        if (!isClosedPipe(error) && !isClosedTerminal(error)) throw error;
        state = 'closed';
      });
    }
    output().write(text);
  };
}

// On Windows, a write to a closed pipe can also be told as the end of the file.
function isClosedPipe({ code }: NodeJS.ErrnoException): boolean {
  return code === 'EPIPE' || (process.platform === 'win32' && code === 'EOF');
}

let terminalClosed = false;

// Writing to a terminal that was closed gives the error of a broken disk. Only the signal tells one from the other.
function isClosedTerminal({ code }: NodeJS.ErrnoException): boolean {
  return terminalClosed && code === 'EIO';
}

// Ctrl-C, what an agent or a CI job sends to a command that takes too long, and a terminal that is closed.
// The exit codes are those of a shell.
const stops = [
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
] as const;

function onStop(told: (exitCode: number) => void): () => void {
  const listeners = stops.map(([signal, exitCode]) => {
    const listener = (): void => {
      if (signal === 'SIGHUP') terminalClosed = true;
      told(exitCode);
    };
    process.on(signal, listener);
    return () => process.off(signal, listener);
  });
  return () => {
    listeners.forEach((forget) => forget());
  };
}

// Every message about git says why, and then what to do next.
const CHECK_GIT = 'Check that git --version works, or install git again';

function gitIn(cwd: string, env: CliEnvironment['env']): GitReader {
  // LC_ALL: the reasons below are read from git's own messages, so they must be in English.
  const answer = async (args: string[]): Promise<string> => (await run('git', args, { cwd, env: { ...env, LC_ALL: 'C' } })).stdout;
  const git = async (args: string[]): Promise<string> => (await answer(args)).trim();
  const problem = async (what: string, error: unknown, needed?: string): Promise<CommandError> => {
    // Git says the same of a folder with no repository and of one that it cannot read. The one that the environment says is not looked for.
    const dotGit = isNoRepository(error) && nonEmpty(env['GIT_DIR']) === undefined ? await dotGitAbove(cwd) : undefined;
    if (dotGit === undefined) return gitProblem(what, error, cwd, needed);
    return new CommandError(`cannot read ${what}: ${shownPath(await realOf(cwd), dotGit)} is there, and git cannot read it as a repository. Correct that first`);
  };

  return {
    async config(key) {
      try {
        // git ends the value with one line feed. Any other is part of it.
        const value = (await answer(['config', '--get', key])).replace(/\n$/, '');
        return nonEmpty(value) === undefined ? undefined : value;
      } catch (error) {
        // git config exits 1 when the key is not set.
        if (exitOf(error).code === 1) return undefined;
        throw await problem(`git config ${key}`, error);
      }
    },
    async head() {
      let commit: string;
      try {
        // Without --quiet: a git that fails in silence must not pass for a repository with no commits.
        commit = await git(['rev-parse', '--verify', 'HEAD']);
      } catch (error) {
        throw await problem('the current commit', error, ' that has at least one commit');
      }
      if (!/^[0-9a-f]{40,64}$/.test(commit)) {
        throw new CommandError(`cannot read the current commit: git did not answer with a commit. ${CHECK_GIT}`);
      }
      return commit;
    },
    async root() {
      try {
        return await git(['rev-parse', '--show-toplevel']);
      } catch (error) {
        throw await problem('the root of the repository', error);
      }
    },
    past: pastFilesIn(cwd, env, (error) => problem('the history of the code', error)),
    history(store) {
      // The files of a store are in few folders, and what is asked of the repository is the same for all of them.
      const repositories = new Map<string, Promise<HistoryIn | undefined>>();
      return {
        async of(file) {
          const path = join(store, file);
          const folder = dirname(path);
          try {
            const its = repositories.get(folder) ?? repositoryOf(folder, cwd, env);
            repositories.set(folder, its);
            return await (await its)?.(basename(path));
          } catch (error) {
            if (error instanceof CommandError) throw error;
            // Of an object that is missing, git status says nothing.
            throw gitProblem('the history of the store', error, cwd, '', 'git fsck');
          }
        },
      };
    },
  };
}

/** What the repository that holds a folder has of a file of it, given by its name. */
type HistoryIn = (name: string) => Promise<FileHistory>;

/** What git gives with -z. */
const partsOf = (output: Buffer): string[] => output.toString('utf8').split('\0').filter((part) => part !== '');

/** Undefined when there is none. Rejects when there is one that git cannot use: that is not the same. */
async function repositoryOf(folder: string, cwd: string, env: CliEnvironment['env']): Promise<HistoryIn | undefined> {
  const its = await repositoryEnv(folder, cwd, env);
  if (its === undefined) return undefined;
  const options = { cwd: folder, env: { ...its.env, LC_ALL: 'C' }, encoding: 'buffer', maxBuffer: 2 ** 28 } as const;
  // None of the commands that are run writes the index, not even to bring it up to date, as git status does.
  const git = async (args: string[], input: string | Buffer = ''): Promise<Buffer> => {
    // A setting of the person can have every path read as it is written.
    const running = run('git', ['--no-literal-pathspecs', ...args], options);
    // When git ends before it reads all, how it ended says why.
    running.child.stdin?.on('error', () => undefined).end(input);
    return (await running).stdout;
  };
  const lines = async (args: string[]): Promise<string[]> => (await git(args)).toString('utf8').split('\n').filter((line) => line !== '');

  let isPart: string | undefined;
  try {
    [isPart] = await lines(['rev-parse', '--is-shallow-repository']);
  } catch (error) {
    const { stderr } = exitOf(error);
    // Not the message of a repository that is broken, which says where it was looked for.
    if (!stderr.includes('not a git repository (or any')) throw error;
    if (its.dotGit === undefined) return undefined;
    throw new CommandError(`cannot read the history of the store: git does not use ${shownPath(await realOf(cwd), its.dotGit)}, and says "${firstLineOf(stderr, cwd)}". Correct that first`);
  }
  const noRemote = isPart === 'true' && (await lines(['remote'])).length === 0;

  const merging = await git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']).then(() => true, (error: unknown) => {
    if (exitOf(error).code === 1) return false;
    throw error;
  });

  /** What each commit left in the folder, and in any file that can hold a record, also in the commits that nothing but the reflog, or a merge that is not finished, has. */
  async function findInCommits(): Promise<VersionInGit[]> {
    const where = ['.', ':(top,glob)**/*chg-*'];
    // The full history also has what a merge left out, and the changes that a merge itself made.
    const commits = await git(['rev-list', '--all', '--reflog', ...(merging ? ['MERGE_HEAD'] : []), '--full-history', '--', ...where]);
    // For each commit, its id, and then ":<mode> <mode> <blob> <blob> <what>" and the path of each file, once for each parent.
    const raw = commits.length === 0 ? [] : partsOf(await git(['diff-tree', '--stdin', '-r', '-m', '--root', '--no-renames', '--raw', '--no-abbrev', '-z', '--', ...where], commits));
    return raw.flatMap((part, at) => {
      const id = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]/.exec(part)?.[1];
      return id === undefined ? [] : [{ id, path: raw[at + 1] ?? '' }];
    });
  }

  let inCommits: Promise<VersionInGit[]> | undefined;
  return async (name) => {
    // "<mode> <blob> <stage>", then a tab and the name, which is never read as a pattern. While a merge is not finished none has stage 0.
    const added = /^\d+ ([0-9a-f]+) 0\t/.exec((await git(['ls-files', '--stage', '-z', '--', `:(literal)${name}`])).toString())?.[1];
    // The id that git add would give to what the folder has now. Nothing is written.
    const isNow = added !== undefined && (await lines(['hash-object', '--', name]))[0] === added;
    return { whole: isPart !== 'true', ...(noRemote && { noRemote }), ...(merging && { merging }), inCommits: await (inCommits ??= findInCommits()), ...(added !== undefined && !isNow && { added }) };
  };
}

// What says which repository git works in. With git rev-parse --local-env-vars it gives these and those of its settings.
const saysWhichRepository = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_IMPLICIT_WORK_TREE', 'GIT_PREFIX', 'GIT_GRAFT_FILE', 'GIT_SHALLOW_FILE', 'GIT_NAMESPACE'];

/** Only an inherited store can cross a worktree boundary. Use the place of the entry, not its target. */
export async function inheritedStoreConflict(
  { cwd, env }: Pick<CliEnvironment, 'cwd' | 'env'>,
  store: string,
): Promise<{ why?: string } | undefined> {
  const place = dirname(store);
  const crossed: string[] = [];
  for (let at = cwd; at !== place && at !== dirname(at); at = dirname(at)) {
    if (await hasDotGit(at)) crossed.push(at);
  }
  if (crossed.length === 0) return undefined;
  const marker = await dotGitAbove(place);
  if (marker === undefined) return undefined;

  const without = Object.fromEntries(Object.entries(env).filter(([name]) => !saysWhichRepository.includes(name.toUpperCase())));
  async function identity(at: string): Promise<{ own: string; common: string } | undefined> {
    const { stdout } = await run('git', ['rev-parse', '--is-inside-work-tree', '--git-dir', '--git-common-dir', '--show-prefix'], {
      cwd: at, env: { ...without, LC_ALL: 'C' },
    });
    const [inside, own, common, prefix, ...rest] = stdout.split(/\r?\n/);
    if (inside === 'false') return undefined;
    // A nonempty prefix means Git skipped this .git and answered for a repository above.
    if (prefix !== undefined && prefix !== '') {
      throw new CommandError(`Git cannot use "${shownPath(cwd, join(at, '.git'))}" as a repository.`);
    }
    if (inside !== 'true' || !own || !common || prefix === undefined || rest.length !== 1 || rest[0] !== '') {
      throw new CommandError(`Git did not identify a worktree at ${shownPath(cwd, at)}.`);
    }
    return { own: await realpath(resolve(at, own)), common: await realpath(resolve(at, common)) };
  }

  try {
    const target = await identity(dirname(marker));
    if (target === undefined) return undefined;
    for (const at of crossed) {
      const source = await identity(at);
      if (source !== undefined && relative(source.common, target.common) === '' && relative(source.own, target.own) !== '') return {};
    }
    return undefined;
  } catch (error) {
    const reason = firstLineOf(exitOf(error).stderr, cwd);
    if (error instanceof CommandError) return { why: error.message };
    if (reason !== '') return { why: `Git says: ${reason}` };
    const message = gitProblem('the worktree', error, cwd).message;
    return { why: message.replace(/^./, (first) => first.toUpperCase()) };
  }
}

/**
 * With what git is run in a folder, so that it works in the repository that holds it: the environment can say another one, as in a hook
 * of the repository above a submodule. Undefined when no repository holds it.
 */
async function repositoryEnv(folder: string, cwd: string, env: CliEnvironment['env']): Promise<{ env: CliEnvironment['env']; dotGit?: string } | undefined> {
  const dotGit = await dotGitAbove(folder);
  const isSaid = saysWhichRepository.some((name) => nonEmpty(env[name]) !== undefined);
  const withWhatIsSaid = { ...env, ...repositoryFrom(cwd, env) };
  if (dotGit === undefined) {
    if (nonEmpty(env['GIT_DIR']) === undefined) return { env };
    const from = relative(await realOf(resolve(cwd, env['GIT_WORK_TREE'] ?? '.')), await realOf(folder));
    return from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from) ? undefined : { env: withWhatIsSaid };
  }
  const without = Object.fromEntries(Object.entries(env).filter(([name]) => !saysWhichRepository.includes(name)));
  const ask = async (at: string, its: CliEnvironment['env'], ...args: string[]): Promise<string> =>
    realOf(resolve(at, (await run('git', ['rev-parse', ...args], { cwd: at, env: { ...its, LC_ALL: 'C' } })).stdout.replace(/\r?\n$/, '')));
  // It fails when git cannot use that one. Without it, git would go on to the one above.
  const itsOwn = await ask(folder, without, '--resolve-git-dir', dotGit);
  if (!isSaid) return { env, dotGit };
  const said = await ask(cwd, env, '--absolute-git-dir').catch(() => undefined);
  return { env: said === itsOwn ? withWhatIsSaid : without, dotGit };
}

/** The .git of the folder or of the nearest one above it that has any, whatever is in it. */
async function dotGitAbove(folder: string): Promise<string | undefined> {
  for (let at = await realOf(folder); ; at = dirname(at)) {
    if (await hasDotGit(at)) return join(at, '.git');
    if (dirname(at) === at) return undefined;
  }
}

function hasDotGit(folder: string): Promise<boolean> {
  return lstat(join(folder, '.git')).then(() => true, (error: unknown) => !['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code)));
}

function realOf(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

/**
 * What git gives to a hook says which repository it is, from the folder where the command runs. The files are asked for
 * from their own folder, so it is said whole.
 */
function repositoryFrom(cwd: string, env: CliEnvironment['env']): Record<string, string> {
  const folder = env['GIT_DIR'];
  if (folder === undefined || folder === '') return {};
  const index = env['GIT_INDEX_FILE'];
  return {
    GIT_DIR: resolve(cwd, folder),
    GIT_WORK_TREE: resolve(cwd, env['GIT_WORK_TREE'] ?? '.'),
    ...(index !== undefined && { GIT_INDEX_FILE: resolve(cwd, index) }),
  };
}

/** What git says, with each path of the computer as the person sees it from where they are. */
function firstLineOf(stderr: string, cwd: string): string {
  const line = stderr.trim().split(/\r?\n/)[0] ?? '';
  // Between quotes, a path can have spaces. With none, what comes after the first one stays as it is.
  return line
    .replace(/(['"])((?:\/|[A-Za-z]:[\\/]).*?)\1/g, (_, quote: string, path: string) => quote + shownPath(cwd, path) + quote)
    .replace(/(^|[\s(=])((?:\/|[A-Za-z]:[\\/])[^\s'":,;)]*)/g, (_, before: string, path: string) => before + shownPath(cwd, path));
}

function isNoRepository(error: unknown): boolean {
  return exitOf(error).stderr.includes('not a git repository');
}

// Why git could not answer. Whatever the error is, it comes from running git, so it is never a bug.
// needed is what the repository must also have, for a person who is outside one, and shownBy the command of git that shows what is wrong.
function gitProblem(what: string, error: unknown, cwd: string, needed = '', shownBy = 'git status'): CommandError {
  const { code, signal, stderr } = exitOf(error);
  if (code === 'ENOENT') {
    return new CommandError('cannot read git: the git command was not found. Install git, or add it to PATH');
  }
  if (isNoRepository(error)) {
    // eslint-disable-next-line no-restricted-syntax -- This names the program, not a particular command to run here.
    return new CommandError(`cannot read ${what}: this folder is not in a git repository. Run ctxdoc inside one${needed}`);
  }
  if (stderr.includes('Needed a single revision')) {
    return new CommandError(
      `cannot read ${what}: the git repository has no commits yet. Make the first commit, then run this again`,
    );
  }
  const firstLine = firstLineOf(stderr, cwd);
  if (firstLine !== '') {
    return new CommandError(
      `cannot read ${what}: git says "${firstLine}". Run ${shownBy} here to see all of it, and correct that first`,
    );
  }
  if (typeof code === 'number') {
    return new CommandError(`cannot read ${what}: git ended with exit code ${String(code)} and said nothing. ${CHECK_GIT}`);
  }
  if (typeof signal === 'string') {
    return new CommandError(`cannot read ${what}: git was stopped by ${signal} and said nothing. ${CHECK_GIT}`);
  }
  const reason = error instanceof Error ? error.message : String(error);
  return new CommandError(`cannot read git: the git command could not be started (${reason}). ${CHECK_GIT}`);
}

/** How a command ended: its exit code or the signal that stopped it, or the system's code when it could not be started. */
function exitOf(error: unknown): { code: unknown; signal: unknown; stderr: string } {
  const { code, signal, stderr } = error as { code?: unknown; signal?: unknown; stderr?: unknown };
  return { code, signal, stderr: typeof stderr === 'string' ? stderr : Buffer.isBuffer(stderr) ? stderr.toString('utf8') : '' };
}
