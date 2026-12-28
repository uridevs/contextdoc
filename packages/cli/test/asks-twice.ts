import { existsSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { ownTerminal } from '../src/terminal.js';

// Asks two questions in one process, for start-terminal.test.ts: no command does it yet. With the name of a file, it waits between them
// until that file is there.

const [, , goOn] = process.argv;
for (const question of ['First? ', 'Second? ']) {
  if (goOn !== undefined && question === 'Second? ') {
    process.stdout.write('[between]');
    while (!existsSync(goOn)) await setTimeout(20);
  }
  const answer = await ownTerminal.ask(question);
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
