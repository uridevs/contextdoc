import { lstat, mkdir, readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { inlineCommand, CommandError } from '@contextdoc/core';
import { isDenied, orNoPermissionToWrite } from './permission.js';

// The lock of a store (ADR-0024, "Two people at once") is an empty folder, because making one fails when
// anything is there, also a link to nothing, and because git does not see empty folders. Inside goes one
// more, also empty, whose name says which process made it and when.
const LOCK = '.lock';
const WAIT_LIMIT = 10_000;
// The time of a folder comes from a clock of the system that goes in steps, of up to 16 ms.
const CLOCK_STEP = 50;

export interface LockOptions {
  /** How long to wait for another command, in milliseconds. */
  waitLimit?: number;
  /** Aborted when the person stops the command. It ends the wait, and never a change that has started. */
  stop?: AbortSignal;
  /** The two below are there for a test to replace them. */
  platform?: NodeJS.Platform;
  makeFolder?: (path: string) => Promise<void>;
}

/** Makes a change with the lock of the store in that folder, and lets go of it however the change ends. */
export async function withLock<T>(root: string, change: () => Promise<T>, options: LockOptions): Promise<T> {
  const { platform = process.platform, makeFolder = (path: string) => mkdir(path) } = options;
  const lock = join(root, LOCK);
  // The first command of a store has no folder yet.
  await mkdir(root, { recursive: true }).catch((error: unknown) => {
    throw isDenied(error)
      ? new CommandError('the store cannot be written: there is no permission to make its folder', ['the folder that it goes in: give that permission back'])
      : error;
  });
  await take(lock, { ...options, platform, makeFolder });
  const mine = join(lock, nameOfMine());
  try {
    await makeFolder(mine);
  } catch (error) {
    await rmdir(lock).catch(leftBehind);
    throw error;
  }

  let given: T;
  try {
    given = await change();
  } catch (error) {
    await letGo(mine, lock, platform).catch(leftBehind);
    throw error;
  }
  try {
    await letGo(mine, lock, platform);
  } catch {
    throw new CommandError('the change was saved, so do not run this again, but its lock could not be taken away', [
      `${lock}: look at what is in it, and delete that folder. Until then no command can write`,
    ]);
  }
  return given;
}

/** The first error is the one that says what went wrong. The next command that writes will name the lock. */
const leftBehind = (): void => undefined;

async function take(lock: string, options: LockOptions & Required<Pick<LockOptions, 'platform' | 'makeFolder'>>): Promise<void> {
  const { waitLimit = WAIT_LIMIT, stop, platform, makeFolder } = options;
  const began = Date.now();
  const end = performance.now() + waitLimit;
  for (;;) {
    if (stop?.aborted === true) {
      throw new CommandError(`stopped while waiting for another command. ${NOTHING_SAVED}`);
    }
    try {
      await makeFolder(lock);
      return;
    } catch (error) {
      if (codeOf(error) !== 'EEXIST' && !mayBeGoing(error, platform)) throw orNoPermissionToWrite(error, '', platform);
      if (performance.now() >= end) throw await whyNotTaken(lock, error, waitLimit, began);
    }
    // At random, so that those that wait do not try all at the same time.
    await pause(10 + Math.random() * 20);
  }
}

/** Windows gives these errors for a folder that is being deleted. On the others they mean that it cannot be written. */
function mayBeGoing(error: unknown, platform: NodeJS.Platform): boolean {
  return platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(String(codeOf(error)));
}

/**
 * Takes away the two folders, and nothing else: rmdir refuses one that has content. When the inner one is
 * not there somebody deleted this lock, and the one that is there now is of another command.
 */
async function letGo(mine: string, lock: string, platform: NodeJS.Platform): Promise<void> {
  if (await removeEmpty(mine, platform)) await removeEmpty(lock, platform);
}

/** Gives false when it was not there. */
async function removeEmpty(folder: string, platform: NodeJS.Platform): Promise<boolean> {
  for (let attemptsLeft = 50; ; attemptsLeft -= 1) {
    try {
      await rmdir(folder);
      return true;
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return false;
      // On Windows a folder that another program is looking at goes a moment later.
      const again = mayBeGoing(error, platform) || (platform === 'win32' && codeOf(error) === 'ENOTEMPTY');
      if (!again || attemptsLeft === 0) throw error;
    }
    await pause(20);
  }
}

/** The process and the time, without the colons that Windows refuses in a name. */
function nameOfMine(): string {
  return `${String(process.pid)}-${new Date().toISOString().replace(/\.\d+/, '').replaceAll(':', '-')}`;
}

const nameOfOne = /^(\d+)-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)Z$/;
const NOTHING_SAVED = 'Nothing was saved, and this can be run again';

/** Looked at only when the wait is over: until then, every attempt is only making the folder. */
async function whyNotTaken(lock: string, error: unknown, waitLimit: number, began: number): Promise<unknown> {
  const waited = `${String(waitLimit / 1000)} s`;
  const inUse = new CommandError(`the store was in use by other commands for ${waited}. ${NOTHING_SAVED}`);
  const notALock = (what: string): CommandError =>
    new CommandError(`the store cannot be written: something else is in the place of its lock. ${NOTHING_SAVED}`, [
      `${lock}: is a ${what}. Look at what it is, and take it out of there`,
    ]);
  let names: string[];
  let changedAt: number;
  try {
    const found = await lstat(lock);
    if (found.isSymbolicLink()) return notALock('symbolic link');
    if (!found.isDirectory()) return notALock('file');
    changedAt = found.mtimeMs;
    names = await readdir(lock);
  } catch (unseen) {
    // It went in the last moment, or it was never there and Windows does not let write.
    if (codeOf(error) !== 'EEXIST') return orNoPermissionToWrite(error, '', 'win32');
    if (codeOf(unseen) !== 'ENOENT') return unseen;
    return inUse;
  }

  const [name] = names;
  const [, id, day, hour, minute, second] = nameOfOne.exec(name ?? '') ?? [];
  if (name !== undefined && (id === undefined || names.length > 1)) {
    return notALock(`folder with something that ContextDoc does not put there (${names.sort().join(', ')})`);
  }
  // Many commands may have had it, one after another. Only a lock that was there during the whole wait is of
  // one that did not end, and may be deleted. Its name has only seconds, so the time of the folder counts
  // too: it changes when the lock is made and when its name goes in or out. In doubt, it is not that one.
  const namedAt = id === undefined ? changedAt : Date.parse(`${String(day)}T${String(hour)}:${String(minute)}:${String(second)}Z`);
  if (!(namedAt <= began && changedAt + CLOCK_STEP <= began)) return inUse;

  const maker =
    id === undefined
      ? 'a command that did not say which one it is'
      : `the process ${id} on ${String(day)} at ${String(hour)}:${String(minute)}:${String(second)} UTC`;
  return new CommandError(`the store is in use by another command, which did not end in ${waited}. ${NOTHING_SAVED}`, [
    `${lock}: made by ${maker}`,
    'if that command is still running, wait until it ends and run this again',
    // eslint-disable-next-line no-restricted-syntax -- This names the running process, not a command to run.
    'if it was cut short, make sure that no other ctxdoc is running and delete that folder',
    `then run ${inlineCommand('ctxdoc check')}, which names a claim that was saved by half, and see with ${inlineCommand('ctxdoc show')} whether the change is there. ` +
      'If it was a link and its ties are not there, run that link again, also when check names nothing',
  ]);
}

function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}
