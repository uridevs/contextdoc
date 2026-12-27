import { ownTerminal } from '../src/terminal.js';

// Asks two questions in one process, for start-terminal.test.ts: no command does it yet.

for (const question of ['First? ', 'Second? ']) {
  const answer = await ownTerminal.ask(question);
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
