import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { CommandError, encodeId } from '@contextdoc/core';
import type { CliEnvironment, GitReader } from './environment.js';
import { nonEmpty } from './locate-store.js';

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
    terminal: {
      columns: (output) => (process[output].isTTY ? process[output].columns : undefined),
    },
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

  return {
    async config(key) {
      try {
        // git ends the value with one line feed. Any other is part of it.
        const value = (await answer(['config', '--get', key])).replace(/\n$/, '');
        return nonEmpty(value) === undefined ? undefined : value;
      } catch (error) {
        // git config exits 1 when the key is not set.
        if (exitOf(error).code === 1) return undefined;
        throw gitProblem(`git config ${key}`, error);
      }
    },
    async head() {
      let commit: string;
      try {
        // Without --quiet: a git that fails in silence must not pass for a repository with no commits.
        commit = await git(['rev-parse', '--verify', 'HEAD']);
      } catch (error) {
        throw gitProblem('the current commit', error, ' that has at least one commit');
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
        throw gitProblem('the root of the repository', error);
      }
    },
  };
}

// Why git could not answer. Whatever the error is, it comes from running git, so it is never a bug.
// needed is what the repository must also have, for a person who is outside one.
function gitProblem(what: string, error: unknown, needed = ''): CommandError {
  const { code, signal, stderr } = exitOf(error);
  if (code === 'ENOENT') {
    return new CommandError('cannot read git: the git command was not found. Install git, or add it to PATH');
  }
  if (stderr.includes('not a git repository')) {
    return new CommandError(`cannot read ${what}: this folder is not in a git repository. Run ctxdoc inside one${needed}`);
  }
  if (stderr.includes('Needed a single revision')) {
    return new CommandError(
      `cannot read ${what}: the git repository has no commits yet. Make the first commit, then run this again`,
    );
  }
  const [firstLine = ''] = stderr.trim().split(/\r?\n/);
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
  return { code, signal, stderr: typeof stderr === 'string' ? stderr : '' };
}
