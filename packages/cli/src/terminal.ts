import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { isatty } from 'node:tty';
import type { Answer, Terminal } from './environment.js';
import { linesFor } from './lines.js';

/** How many turns in a row have to bring nothing before an answer is taken, and the time of each, in milliseconds. */
const quietTurns = 10;
const turn = 10;
const [ctrlC, ctrlZ] = ['\u0003', '\u001a'];

const askedAgain = 'What was typed so far does not answer it, so it is asked again.';

/**
 * What ends a question, or makes it start again: the person left with Ctrl-Z, the process went on after it was stopped, or something
 * came too soon to count.
 */
type Outcome = Answer | { is: 'suspended' } | { is: 'continued' } | { is: 'too-soon' };

/** The terminal of this process. */
export const ownTerminal: Terminal = {
  // process.stdin is not looked at until something is asked: only to name it would open it.
  get input() {
    return isatty(0);
  },
  columns: (output) => (process[output].isTTY ? process[output].columns : undefined),
  colours: (output) => {
    const env = process.env;
    // Node honours FORCE_COLOR ahead of NO_COLOR and can warn about the conflict.
    if (env['NO_COLOR'] || env['NODE_DISABLE_COLORS'] || env['TERM'] === 'dumb' || env['CI'] !== undefined) return undefined;
    // Windows consoles need not set TERM; Node uses the Windows version to choose a depth.
    if (!env['TERM'] && process.platform !== 'win32') return undefined;
    const stream = process[output];
    if (!stream.isTTY) return undefined;
    const depth = stream.getColorDepth(env);
    return depth >= 8 ? 256 : depth === 4 ? 16 : undefined;
  },
  ask,
};

/**
 * What was typed before the question must not answer it, and neither must an Enter that sends it. So, in this order: all is
 * written; the terminal stops keeping lines; the question is written; what comes is thrown away until nothing comes; and only
 * then it is read, without going back to lines in between. What the program waits for comes after the question can be seen, so a
 * key that arrives as it is written does not count either. All that starts after the text and not before it, because from then on
 * Ctrl-C is one more key, and a long text could not be stopped.
 *
 * What is thrown away can also be an answer to a question that was seen: when the process gets no turn for a while, all that was
 * typed meanwhile comes at once, and nobody can tell what was typed when. So it is never thrown away in silence: it is said, and it is
 * asked again. Only what somebody had typed when they left with Ctrl-Z goes without a word.
 */
async function ask(question: string): Promise<Answer> {
  await allIsWritten();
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
  try {
    for (;;) {
      const outcome = await askOnce(input, question, gone);
      if (outcome.is === 'suspended') {
        input.setRawMode(false);
        // The process stops here, and goes on from here with fg. All of its group stops, as when the terminal does it: with only this
        // process stopped, a program that started it, or one that it is in a pipe with, would keep the shell waiting.
        process.kill(0, 'SIGTSTP');
      } else if (outcome.is === 'continued') {
        // A question that takes more than one line would be written over only the last one.
        process.stdout.write('\n');
      } else if (outcome.is === 'too-soon') {
        process.stdout.write(`\n${linesFor(askedAgain, process.stdout.columns).join('\n')}\n`);
      } else {
        // Nobody pressed Enter, so the next line would go on after the question.
        if (outcome.is !== 'typed') process.stdout.write('\n');
        return outcome;
      }
    }
  } finally {
    input.setRawMode(false);
    input.pause();
    forget();
  }
}

function allIsWritten(): Promise<void> {
  return new Promise((resolve) => {
    process.stdout.write('', () => {
      resolve();
    });
  });
}

/**
 * Node gives the terminal back only when SIGINT or SIGTERM end the process, and no longer once somebody has listened to them, as the store
 * does while it is written. So all are listened to here. Windows has none to send.
 */
function giveBackOnEnd(input: NodeJS.ReadStream): () => void {
  if (process.platform === 'win32') return () => undefined;
  const signals = ['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGTERM'] as const;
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

/**
 * Writes the question, throws away what comes until nothing more does, and then reads the answer. When the process goes on after it
 * was stopped, at any moment and in any way, it has to be asked again from the start: what was typed meanwhile was not for it. So what
 * comes counts one turn later: then it is known whether the process had been stopped, which Node tells after what was typed. A very
 * busy computer can tell it later than that, so an answer is given only after as many turns again.
 */
async function askOnce(input: NodeJS.ReadStream, question: string, gone: Promise<Answer>): Promise<Outcome> {
  let give: (outcome: Outcome) => void = () => undefined;
  const given = new Promise<Outcome>((resolve) => {
    give = resolve;
  });
  let [wentOn, leftAfter, awayAfter] = [false, false, false];
  const goOn = (): void => {
    wentOn = true;
    give({ is: 'continued' });
  };
  process.on('SIGCONT', goOn);
  // Nothing is read while the terminal goes from lines to raw. macOS tells whoever is reading that something waits before the terminal
  // is raw, when a key with no Enter is still nothing to read, and says no more until the next key. Whoever starts to read is told of
  // all that waits. Node stops one turn after the pause.
  input.pause();
  await setImmediate();
  // A shell that brings the process back leaves the terminal in lines, where what has no Enter yet can be neither read nor thrown
  // away. Node believes that it is still raw, and does nothing unless it is told that it is not first.
  input.setRawMode(false);
  input.setRawMode(true);
  // readline gets only what counts, and not all that is typed. So it can write the question before anything counts. Not
  // readline/promises: it throws on Ctrl-C and at the end of the input, which here are answers.
  const counted = new PassThrough();
  const lines = createInterface({ input: counted, output: process.stdout, terminal: true, historySize: 0 });
  lines.on('SIGINT', () => {
    give({ is: 'stopped' });
  });
  lines.on('SIGTSTP', () => {
    give({ is: 'suspended' });
  });
  lines.on('close', () => {
    give({ is: 'ended' });
  });
  lines.question(question, (text) => {
    give({ is: 'typed', text });
  });
  let seen = 0;
  let counts = false;
  const read = (data: Buffer): void => {
    seen += 1;
    if (counts) {
      // Noted at once: what counts gets to readline a turn later, and by then the wait after an answer can be over.
      leftAfter ||= data.includes(ctrlC);
      awayAfter ||= data.includes(ctrlZ);
      void aTurn().then(() => counted.write(data));
    }
    // Ctrl-C and Ctrl-Z do not answer: they are somebody who leaves, also in the middle of what is thrown away.
    else [ctrlC, ctrlZ].filter((key) => data.includes(key)).forEach((key) => counted.write(key));
  };
  // It goes on after it was stopped, and something had been typed: that is thrown away too.
  const orTooSoon = (outcome: Outcome): Outcome => (outcome.is === 'continued' && seen > 0 ? { is: 'too-soon' } : outcome);
  input.on('data', read);
  // Listening is not enough to read again after a pause.
  input.resume();
  try {
    await allIsWritten();
    // One read is not all that waits: it gives about 4 KB, and the terminal hands over the rest of a long paste only after it. So
    // each thing that comes starts the count again. And turns are counted, not time: when the process, or the whole computer,
    // was stopped, the time has passed and nothing had a chance to come, and that is one turn and no more.
    let quiet = 0;
    while (quiet < quietTurns) {
      const before = seen;
      const outcome = await Promise.race([given, gone, aTurn()]);
      if (outcome !== undefined) return orTooSoon(outcome);
      quiet = seen === before ? quiet + 1 : 0;
    }
    if (seen > 0) return { is: 'too-soon' };
    counts = true;
    const outcome = await Promise.race([given, gone]);
    if (outcome.is !== 'typed') return orTooSoon(outcome);
    for (let turns = 0; turns < quietTurns; turns += 1) await aTurn();
    // A Ctrl-C or a Ctrl-Z just after the Enter is still somebody who leaves.
    if (leftAfter) return { is: 'stopped' };
    if (awayAfter) return { is: 'suspended' };
    return wentOn ? orTooSoon({ is: 'continued' }) : outcome;
  } finally {
    input.off('data', read);
    process.off('SIGCONT', goOn);
    lines.close();
  }
}

async function aTurn(): Promise<undefined> {
  await setTimeout(turn);
  // Between a timer and its immediate, Node reads what is there.
  await setImmediate();
}
