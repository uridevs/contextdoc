import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { CommandError, encodeId, type FileHistory, type VersionText } from '@contextdoc/core';
import type { CliEnvironment, GitReader } from './environment.js';
import { nonEmpty, shownPath } from './locate-store.js';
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
    history(store) {
      // The files of a store are in few folders, and what is asked of the repository is the same for all of them.
      const repositories = new Map<string, Promise<Repository | undefined>>();
      const inRepository = async <T>(file: string, ask: (its: Repository, name: string) => Promise<T>): Promise<T | undefined> => {
        const path = join(store, file);
        const folder = dirname(path);
        try {
          const its = repositories.get(folder) ?? repositoryOf(folder, cwd, env);
          repositories.set(folder, its);
          const repository = await its;
          return repository === undefined ? undefined : await ask(repository, basename(path));
        } catch (error) {
          if (error instanceof CommandError) throw error;
          throw gitProblem('the history of the store', error, cwd);
        }
      };
      return {
        of: (file) => inRepository(file, historyOf),
        async elsewhere(file) {
          const others = await inRepository(file, async (repository, name) => {
            const { prefix, paths } = await repository.records();
            return paths.filter((path) => path !== prefix + name);
          });
          return others ?? [];
        },
      };
    },
  };
}

/** Also what no branch has any more, as after git commit --amend, git reset, or a second git stash. */
const everyCommit = ['--all', '--reflog'];

type Lines = (args: string[], input?: string) => Promise<string[]>;

/** The repository that holds a folder. */
interface Repository {
  git: (args: string[], input?: string) => Promise<Buffer>;
  lines: Lines;
  whole: boolean;
  /** Asked only when it is not whole. */
  noRemote: boolean;
  hasCommits: boolean;
  /** The path of each file that can hold a change record, of all the commits, and the one of the folder, both from the root. */
  records: () => Promise<{ prefix: string; paths: string[] }>;
}

/** Undefined when there is none. Rejects when there is one that git cannot use: that is not the same. */
async function repositoryOf(folder: string, cwd: string, env: CliEnvironment['env']): Promise<Repository | undefined> {
  const its = await repositoryEnv(folder, cwd, env);
  if (its === undefined) return undefined;
  const options = { cwd: folder, env: { ...its.env, LC_ALL: 'C' }, encoding: 'buffer', maxBuffer: 2 ** 28 } as const;
  const git = async (args: string[], input = ''): Promise<Buffer> => {
    const running = run('git', args, options);
    // When git ends before it reads all, how it ended says why.
    running.child.stdin?.on('error', () => undefined).end(input);
    return (await running).stdout;
  };
  const lines: Lines = async (args, input) => (await git(args, input)).toString('utf8').split('\n').filter((line) => line !== '');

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
  const hasCommits = await lines(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).then(() => true, (error: unknown) => {
    // It ends so, and in silence, when the branch has no commits yet.
    if (exitOf(error).code === 1) return false;
    throw error;
  });

  let records: Promise<{ prefix: string; paths: string[] }> | undefined;
  async function findRecords(): Promise<{ prefix: string; paths: string[] }> {
    const prefix = (await git(['rev-parse', '--show-prefix'])).toString('utf8').replace(/\n$/, '');
    const anywhere = ['--', ':(top,glob)**/*chg-*'];
    const commits = await lines(['--no-literal-pathspecs', 'rev-list', '--full-history', ...everyCommit, ...(hasCommits ? ['HEAD'] : []), ...anywhere]);
    if (commits.length === 0) return { prefix, paths: [] };
    const args = ['--no-literal-pathspecs', 'diff-tree', '--stdin', '-r', '-m', '--root', '--no-renames', '--no-commit-id', '--name-only', '-z', ...anywhere];
    const paths = (await git(args, `${commits.join('\n')}\n`)).toString('utf8').split('\0');
    return { prefix, paths: [...new Set(paths)].filter((path) => path !== '') };
  }
  return { git, lines, whole: isPart !== 'true', noRemote, hasCommits, records: () => (records ??= findRecords()) };
}

/** Reads only: none of these commands writes the index, not even to bring it up to date, as git status does. */
async function historyOf({ git, lines, whole, noRemote, hasCommits }: Repository, name: string): Promise<FileHistory> {
  const textOf = async (blob: string): Promise<VersionText> => {
    const bytes = await git(['cat-file', 'blob', blob]);
    return isUtf8(bytes) ? { text: bytes.toString('utf8') } : {};
  };
  // A name is never read as a pattern.
  const ofFile = ['--', name];
  const entries = async (args: string[]): Promise<string[]> => (await git(['--literal-pathspecs', ...args])).toString('utf8').split('\0').filter((entry) => entry !== '');
  // The full history also has what a merge left out, and the changes that a merge itself made.
  const commitsOf = (...which: string[]): Promise<string[]> => lines(['--literal-pathspecs', 'rev-list', '--full-history', '--topo-order', ...which, ...ofFile]);
  const [ofHead, ofOthers, [inHead = ''], added] = await Promise.all([
    hasCommits ? commitsOf('HEAD') : [],
    commitsOf(...everyCommit, ...(hasCommits ? ['--not', 'HEAD'] : [])),
    // "<mode> blob <blob>", then a tab and the name.
    hasCommits ? entries(['ls-tree', '-z', 'HEAD', ...ofFile]) : [],
    // "<mode> <blob> <stage>", then a tab and the name. While a merge is not finished there are several, none with stage 0.
    entries(['ls-files', '--stage', '-z', ...ofFile]),
  ]);
  // For each commit, its id and then ":<mode> <mode> <blob> <blob> <what>" for the file, once for each parent.
  const commits = [...ofHead, ...ofOthers];
  const raw = commits.length === 0 ? [] : await lines(['--literal-pathspecs', 'diff-tree', '--stdin', '-r', '-m', '--root', '--no-renames', '--raw', '--no-abbrev', ...ofFile], `${commits.join('\n')}\n`);
  const all: Change[] = [];
  let commit = '';
  for (const line of raw) {
    const blob = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]/.exec(line)?.[1];
    if (blob === undefined) commit = line;
    // All zeros where the commit took it out.
    else if (!/^0+$/.test(blob)) all.push({ commit, blob });
  }

  const fromHead = new Set(ofHead);
  const changes = all.filter((change) => fromHead.has(change.commit));
  const current = changes.find(({ blob }) => blob === / blob ([0-9a-f]+)\t/.exec(inHead)?.[1]);
  const others = all.filter((change) => !fromHead.has(change.commit) && change.blob !== current?.blob).filter(({ blob }, index, its) => its.findIndex((other) => other.blob === blob) === index);
  // By what comes after what, and never by the dates: a clock can be wrong. Each one goes right before the first that it comes after.
  for (const other of others) {
    const notBeforeIt = new Set(changes.length === 0 ? [] : [...(await commitsOf('HEAD', '--not', other.commit)), ...ofOthers]);
    const at = changes.findIndex((change) => !notBeforeIt.has(change.commit));
    changes.splice(at === -1 ? changes.length : at, 0, other);
  }

  const texts = new Map<string, VersionText>();
  const versions: ({ commit: string } & VersionText)[] = [];
  for (const { commit: its, blob } of [...(current === undefined ? [] : [current]), ...changes]) {
    const text = texts.get(blob) ?? (await textOf(blob));
    texts.set(blob, text);
    versions.push({ commit: its, ...text });
  }
  const blob = /^\d+ ([0-9a-f]+) 0\t/.exec(added[0] ?? '')?.[1];
  return { whole, ...(noRemote && { noRemote }), versions, ...(added.length > 0 && { added: blob === undefined ? {} : (texts.get(blob) ?? (await textOf(blob))) }) };
}

/** That a commit left the file so. */
interface Change {
  commit: string;
  blob: string;
}

// What says which repository git works in. With git rev-parse --local-env-vars it gives these and those of its settings.
const saysWhichRepository = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_IMPLICIT_WORK_TREE', 'GIT_PREFIX', 'GIT_GRAFT_FILE', 'GIT_SHALLOW_FILE', 'GIT_NAMESPACE'];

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
    const path = join(at, '.git');
    const isThere = await lstat(path).then(() => true, (error: unknown) => !['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code)));
    if (isThere) return path;
    if (dirname(at) === at) return undefined;
  }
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
// needed is what the repository must also have, for a person who is outside one.
function gitProblem(what: string, error: unknown, cwd: string, needed = ''): CommandError {
  const { code, signal, stderr } = exitOf(error);
  if (code === 'ENOENT') {
    return new CommandError('cannot read git: the git command was not found. Install git, or add it to PATH');
  }
  if (isNoRepository(error)) {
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
      `cannot read ${what}: git says "${firstLine}". Run git status here to see all of it, and correct that first`,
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
