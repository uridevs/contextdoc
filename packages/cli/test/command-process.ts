import { once } from 'node:events';
import { writeSync } from 'node:fs';
import { runCli, systemEnvironment } from '../src/index.js';

// Runs one command as bin.ts does, in a process of its own, for at-once.test.ts. It starts when it is told
// to, so that many can start at the same time, and it says how long it waited for the store. With HOLD, it
// stays still inside its change, for the test to stop it there. With NO_TERMINAL, its output fails as that of
// a terminal that was closed.

const real = systemEnvironment();
let asked = 0;
let waited: number | undefined;

const say = (what: string): void => {
  writeSync(1, `${what}\n`);
};

if (process.env['NO_TERMINAL'] !== undefined) {
  process.stdout.write = () => {
    process.nextTick(() => process.stdout.emit('error', Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO', syscall: 'write' })));
    return true;
  };
}

say('ready');
await once(process.stdin, 'data');
process.stdin.destroy();

process.exitCode = await runCli(process.argv.slice(2), {
  ...real,
  // Asked for just before the store is.
  onStop: (told) => {
    asked = performance.now();
    return real.onStop?.(told) ?? (() => undefined);
  },
  ids: {
    // An id is taken only inside the change.
    next: (prefix) => {
      if (waited === undefined) {
        waited = performance.now() - asked;
        say('inside');
        if (process.env['HOLD'] !== undefined) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      }
      return real.ids.next(prefix);
    },
  },
});
if (waited !== undefined) say(`waited ${String(Math.round(waited))} ms`);
