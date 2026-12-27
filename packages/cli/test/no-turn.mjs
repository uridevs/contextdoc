// Loaded before the program by the tests in a real terminal: the process gets no turn for 150 ms, just after it starts to
// throw away what was typed before the question. A computer that is suspended or very busy does the same.
import { ReadStream } from 'node:tty';

const { on } = ReadStream.prototype;
let done = false;
ReadStream.prototype.on = function (event, listener) {
  const result = on.call(this, event, listener);
  if (event === 'data' && !done) {
    done = true;
    process.nextTick(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150));
  }
  return result;
};
