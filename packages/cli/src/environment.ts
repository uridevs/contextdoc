import type { Clock, IdSource } from '@contextdoc/core';

/**
 * What a git repository can tell the command line: the author, the current commit and its root folder.
 * When git cannot be read, all reject with a CommandError that says why.
 */
export interface GitReader {
  /** The value of a key as it is set, or undefined when it is not set or is blank. */
  config(key: string): Promise<string | undefined>;
  head(): Promise<string>;
  /** The folder that the paths of the store are relative to. */
  root(): Promise<string>;
}

/** The terminal that the command was opened in, or as much of it as there is. */
export interface Terminal {
  /** How wide it is: 0 when it does not say, and undefined when that output is a file or a pipe. */
  columns(output: 'stdout' | 'stderr'): number | undefined;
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
  /** Without one, everything is printed as for a pipe. */
  terminal?: Terminal;
  /**
   * Asks to be told, in place of ending the process, when the person stops the command, and gives what
   * takes that back. It is told the exit code of a command stopped that way, such as 130 for Ctrl-C.
   */
  onStop?: (told: (exitCode: number) => void) => () => void;
  /** How long a command that writes waits for another one, in milliseconds. The store has its own. */
  waitLimit?: number;
}
