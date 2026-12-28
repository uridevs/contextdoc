// Loaded before the program by the tests in a real terminal: COMING says what comes, and in which turns after the question is
// written, counted as the program counts them. So it does not depend on how fast the computer is.
import { syncBuiltinESMExports } from 'node:module';
import timers from 'node:timers/promises';

const { COMING: coming = '{}', PROMPT: prompt = '' } = process.env;
const keys = JSON.parse(coming);
let turn;
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (...given) => {
  if (String(given[0]).includes(prompt)) turn ??= 0;
  return write(...given);
};
const wait = timers.setTimeout;
timers.setTimeout = async (...given) => {
  await wait(...given);
  if (turn === undefined) return;
  turn += 1;
  // As when the process goes on after it was stopped.
  if (keys[turn] === 'SIGCONT') process.emit('SIGCONT');
  else if (keys[turn] !== undefined) process.stdin.emit('data', Buffer.from(keys[turn]));
};
syncBuiltinESMExports();
