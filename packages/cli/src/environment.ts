import type { Clock, IdSource } from '@contextdoc/core';

/**
 * What a git repository can tell the command line: the author and the current commit.
 * When git cannot be read, both reject with a CommandError that says why.
 */
export interface GitReader {
  /** The value of a key, or undefined when it is not set. */
  config(key: string): Promise<string | undefined>;
  head(): Promise<string>;
}

/**
 * Everything the command line takes from the outside world. The real one comes from
 * systemEnvironment(); tests and the sample-store script pass a fixed clock and fixed ids.
 */
export interface CliEnvironment {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  clock: Clock;
  ids: IdSource;
  git: GitReader;
}
