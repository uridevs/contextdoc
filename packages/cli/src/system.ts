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
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    clock: { now: () => new Date() },
    // ADR-0016: 40 random bits per id.
    ids: { next: (prefix) => encodeId(prefix, randomBytes(5)) },
    git: gitIn(cwd, env),
  };
}

function gitIn(cwd: string, env: CliEnvironment['env']): GitReader {
  // LC_ALL: the reasons below are read from git's own messages, so they must be in English.
  const git = async (args: string[]): Promise<string> =>
    (await run('git', args, { cwd, env: { ...env, LC_ALL: 'C' } })).stdout.trim();

  return {
    async config(key) {
      try {
        return nonEmpty(await git(['config', '--get', key]));
      } catch (error) {
        // git config exits 1 when the key is not set.
        if (exitOf(error).code === 1) return undefined;
        throw gitProblem(`git config ${key}`, error);
      }
    },
    async head() {
      try {
        return await git(['rev-parse', '--verify', '--quiet', 'HEAD']);
      } catch (error) {
        // With --quiet, git exits 1 and says nothing when HEAD names no commit.
        if (exitOf(error).code === 1) {
          throw new CommandError('cannot read the current commit: the git repository has no commits yet');
        }
        throw gitProblem('the current commit', error);
      }
    },
  };
}

// Why git could not answer, for the cases every git command shares.
function gitProblem(what: string, error: unknown): unknown {
  const { code, stderr } = exitOf(error);
  if (code === 'ENOENT') {
    return new CommandError('cannot read git: the git command was not found. Install git, or add it to PATH');
  }
  if (stderr.includes('not a git repository')) {
    return new CommandError(`cannot read ${what}: this folder is not in a git repository`);
  }
  const [firstLine = ''] = stderr.trim().split(/\r?\n/);
  return firstLine === '' ? error : new CommandError(`cannot read ${what}: git says "${firstLine}"`);
}

/** How a command ended: its exit code, or the system's code when it could not be started. */
function exitOf(error: unknown): { code: unknown; stderr: string } {
  const { code, stderr } = error as { code?: unknown; stderr?: unknown };
  return { code, stderr: typeof stderr === 'string' ? stderr : '' };
}
