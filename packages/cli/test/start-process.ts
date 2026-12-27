import { once } from 'node:events';
import { writeSync } from 'node:fs';
import { join } from 'node:path';
import { CommandError, askToChangePeople, askToStartPeople, changePeople, startPeople, type AnswerContext } from '@contextdoc/core';
import { createDirectoryStore } from '@contextdoc/store-fs';
import { systemEnvironment } from '../src/index.js';

// The two steps that start the list or, with add or remove and the names, those that change it, in a process of its own, for
// at-once.test.ts: it asks, says that it has the question, and answers yes when it is told to. The name is the one of the real git, in the folder where it runs.

const { cwd, clock, ids, git } = systemEnvironment();
const context: AnswerContext = { store: createDirectoryStore(join(cwd, '.contextdoc')), clock, ids, nameInGit: () => git.config('user.name') };

const [change, ...names] = process.argv.slice(2);
const yesTo = <Q>(shown: Q, save: (its: AnswerContext, shown: Q) => Promise<unknown>) => (): Promise<unknown> => save(context, shown);
const saysYes =
  change === undefined
    ? yesTo(await askToStartPeople(context), startPeople)
    : yesTo(await askToChangePeople(context, { change: change === 'add' ? 'add' : 'remove', names }), changePeople);
writeSync(1, 'ready\n');
await once(process.stdin, 'data');
process.stdin.destroy();
try {
  await saysYes();
} catch (error) {
  if (!(error instanceof CommandError)) throw error;
  writeSync(2, [error.message, ...error.problems].join('\n'));
  process.exitCode = 2;
}
