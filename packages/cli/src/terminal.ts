import { createInterface } from 'node:readline';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { isatty } from 'node:tty';
import type { Answer, Terminal } from './environment.js';

/** How many turns in a row have to bring nothing before the question, and the time of each, in milliseconds. */
const quietTurns = 10;
const turn = 10;
const ctrlC = 3;

/** The terminal of this process. */
export const ownTerminal: Terminal = {
  // process.stdin is not looked at until something is asked: only to name it would open it.
  get input() {
    return isatty(0);
  },
  columns: (output) => (process[output].isTTY ? process[output].columns : undefined),
  ask,
};

/**
 * What was typed before the question was on the screen must not answer it, and neither must an Enter that sends it. So, in this
 * order: all is written; the terminal stops keeping lines; what had come is thrown away; and only then the
 * question is written and read, without going back to lines in between. That starts after the text and not before
 * it, because from then on Ctrl-C is one more key, and a long text could not be stopped.
 */
async function ask(question: string): Promise<Answer> {
  await new Promise<void>((resolve) => {
    process.stdout.write('', () => {
      resolve();
    });
  });
  const input = process.stdin;
  // A terminal that is closed, or that gives an error, is somebody who left.
  const gone = new Promise<Answer>((resolve) => {
    for (const event of ['end', 'error', 'close']) {
      input.on(event, () => {
        resolve({ is: 'ended' });
      });
    }
  });
  const forget = giveBackOnEnd(input);
  input.setRawMode(true);
  try {
    return await Promise.race([gone, askFromNowOn(input, question)]);
  } finally {
    input.setRawMode(false);
    input.pause();
    forget();
  }
}

/** Node gives the terminal back when Ctrl-C or SIGTERM end the process, and not with these two. Windows has none to send. */
function giveBackOnEnd(input: NodeJS.ReadStream): () => void {
  if (process.platform === 'win32') return () => undefined;
  const signals = ['SIGHUP', 'SIGQUIT'] as const;
  const end = (signal: NodeJS.Signals): void => {
    forget();
    input.setRawMode(false);
    // With nobody listening any more, it ends the process as it always does.
    process.kill(process.pid, signal);
  };
  const forget = (): void => {
    signals.forEach((signal) => process.off(signal, end));
  };
  signals.forEach((signal) => process.on(signal, end));
  return forget;
}

async function askFromNowOn(input: NodeJS.ReadStream, question: string): Promise<Answer> {
  if (await stoppedWhileThrowingAway(input)) return { is: 'stopped' };
  if (input.destroyed) return { is: 'ended' };
  // Not readline/promises: it throws on Ctrl-C and at the end of the input, which here are answers.
  const lines = createInterface({ input, output: process.stdout, terminal: true, historySize: 0 });
  const answer = await new Promise<Answer>((resolve) => {
    lines.on('SIGINT', () => {
      resolve({ is: 'stopped' });
    });
    lines.on('close', () => {
      resolve({ is: 'ended' });
    });
    // After Ctrl-Z and fg, readline writes the question again and leaves the input paused, so the process would end.
    lines.on('SIGCONT', () => {
      lines.resume();
    });
    lines.question(question, (text) => {
      resolve({ is: 'typed', text });
    });
  });
  lines.close();
  // Nobody pressed Enter, so the next line would go on after the question.
  if (answer.is !== 'typed') process.stdout.write('\n');
  return answer;
}

/**
 * Reads what had come and forgets it, but for a Ctrl-C, which is somebody who leaves. It ends when nothing more comes.
 *
 * One read is not all that waits: it gives about 4 KB, and the terminal hands over the rest of a long paste only after it. So
 * each thing that comes starts the count again. And turns are counted, not time: when the process, or the whole computer, was
 * stopped, the time has passed and nothing had a chance to come, and that is one turn and no more.
 */
async function stoppedWhileThrowingAway(input: NodeJS.ReadStream): Promise<boolean> {
  const seen = { times: 0, ctrlC: false };
  const read = (data: Buffer): void => {
    seen.times += 1;
    if (data.includes(ctrlC)) seen.ctrlC = true;
  };
  input.on('data', read);
  let quiet = 0;
  while (quiet < quietTurns && !seen.ctrlC && !input.destroyed) {
    const before = seen.times;
    await setTimeout(turn);
    // Between a timer and its immediate, Node reads what is there.
    await setImmediate();
    quiet = seen.times === before ? quiet + 1 : 0;
  }
  input.off('data', read);
  return seen.ctrlC;
}
