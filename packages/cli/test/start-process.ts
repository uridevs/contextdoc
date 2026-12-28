import { once } from 'node:events';
import { writeSync } from 'node:fs';
import { join } from 'node:path';
import { CommandError, askToStartPeople, startPeople } from '@contextdoc/core';
import { createDirectoryStore } from '@contextdoc/store-fs';
import { systemEnvironment } from '../src/index.js';

// The two steps that start the list, in a process of its own, for at-once.test.ts: it asks, says that it has the
// question, and answers yes when it is told to. The name is the one of the real git, in the folder where it runs.

const { cwd, clock, ids, git } = systemEnvironment();
const context = { store: createDirectoryStore(join(cwd, '.contextdoc')), clock, ids, nameInGit: () => git.config('user.name') };

const shown = await askToStartPeople(context);
writeSync(1, 'ready\n');
await once(process.stdin, 'data');
process.stdin.destroy();
try {
  await startPeople(context, shown);
} catch (error) {
  if (!(error instanceof CommandError)) throw error;
  writeSync(2, [error.message, ...error.problems].join('\n'));
  process.exitCode = 2;
}
