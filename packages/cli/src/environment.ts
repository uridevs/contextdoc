import type { Clock, History, IdSource, PastFiles } from '@contextdoc/core';
import type { Colours } from './colours.js';

/**
 * What a git repository can tell the command line: the author, the current commit, its root folder and what it has of a store.
 * When git cannot be read, all reject with a CommandError that says why.
 */
export interface GitReader {
  /** The value of a key as it is set, or undefined when it is not set or is blank. */
  config(key: string): Promise<string | undefined>;
  head(): Promise<string>;
  /** The folder that the paths of the store are relative to. */
  root(): Promise<string>;
  /** What git has of the files of a store, given by its folder, in the repository that the folder is in. */
  history(store: string): History;
  /** What git has of the files of the repository. Only the code of before is looked for in it. */
  past: PastFiles;
}

/** What a person did when they were asked: typed a line, left without one, or stopped the command with Ctrl-C. */
export type Answer = { is: 'typed'; text: string } | { is: 'ended' } | { is: 'stopped' };

/** The terminal that the command was opened in, or as much of it as there is. */
export interface Terminal {
  /** Whether what is typed comes from a terminal, and not from a file or a pipe. */
  readonly input: boolean;
  /** How wide it is: 0 when it does not say, and undefined when that output is a file or a pipe. */
  columns(output: 'stdout' | 'stderr'): number | undefined;
  /** The palette available on that output, or undefined when colour is off. */
  colours?(output: 'stdout' | 'stderr'): Colours | undefined;
  /**
   * Asks at the end of what is printed, and gives the answer. What was typed before it was asked does not count, as far as the
   * terminal can tell (ADR-0024, "How a person answers", 3).
   */
  ask(question: string): Promise<Answer>;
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
  /** The system whose shells read a command that is printed with a name in it. Without one, the system that it runs on. */
  platform?: NodeJS.Platform;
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
