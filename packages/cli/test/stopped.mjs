// Loaded before the program by the tests in a real terminal: the process is stopped, as another program would do with kill -STOP, just
// after it starts to throw away what was typed before the question.
import { ReadStream } from 'node:tty';

const { on } = ReadStream.prototype;
let done = false;
ReadStream.prototype.on = function (event, listener) {
  const result = on.call(this, event, listener);
  if (event === 'data' && !done) {
    done = true;
    process.nextTick(() => process.kill(process.pid, 'SIGSTOP'));
  }
  return result;
};
