import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { encodeId } from '@contextdoc/core';
import type { CliEnvironment, GitReader } from './environment.js';

const run = promisify(execFile);

/** The real world: this process, the system clock, random ids and the git of the current directory. */
export function systemEnvironment(): CliEnvironment {
  const cwd = process.cwd();
  return {
    cwd,
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    clock: { now: () => new Date() },
    // ADR-0016: 40 random bits per id.
    ids: { next: (prefix) => encodeId(prefix, randomBytes(5)) },
    git: gitIn(cwd),
  };
}

function gitIn(cwd: string): GitReader {
  async function output(args: string[]): Promise<string | undefined> {
    try {
      const { stdout } = await run('git', args, { cwd });
      const value = stdout.trim();
      return value === '' ? undefined : value;
    } catch {
      // Not a repository, no commit yet, the key is not set, or git is not installed.
      return undefined;
    }
  }
  return {
    config: (key) => output(['config', '--get', key]),
    head: () => output(['rev-parse', '--verify', '--quiet', 'HEAD']),
  };
}
