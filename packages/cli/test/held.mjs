// Loaded before the program by confirm-terminal.test.ts: the process is held just before or just after it writes the question, as
// HELD says, until the file that TYPED names is there. So what is typed meanwhile comes at that moment, in any computer.
import { existsSync, writeSync } from 'node:fs';

const { HELD: moment, TYPED: typed = '' } = process.env;
const write = process.stdout.write.bind(process.stdout);
let done = false;
const hold = () => {
  done = true;
  writeSync(1, '[held]');
  while (!existsSync(typed)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
};
process.stdout.write = (...given) => {
  const asks = !done && String(given[0]).includes('Only y or yes confirms it: ');
  if (asks && moment === 'before') hold();
  const result = write(...given);
  if (asks && moment === 'after') hold();
  return result;
};
