// A command that cannot be done as asked: bad input, or a store that cannot be read.
// The command line turns it into exit code 2, with its problems one per line.
export class CommandError extends Error {
  readonly problems: readonly string[];

  constructor(message: string, problems: readonly string[] = []) {
    super(message);
    this.name = 'CommandError';
    this.problems = problems;
  }
}
