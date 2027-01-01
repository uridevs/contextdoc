import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandError, visible } from '@contextdoc/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDirectoryStore } from '../src/index.js';

// ADR-0024, "Two people at once": the lock of a store is an empty folder, .lock, with another one inside
// that says which process made it and when.

let root: string;
let lock: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'contextdoc-lock-'));
  lock = join(root, '.lock');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const nothing = (): Promise<void> => Promise.resolve();
const missing = { code: 'ENOENT' };

/** Makes the lock of another command, as if it had been there since that moment. */
async function lockSince(when: Date, name = `4321-${nameTimeOf(when)}`): Promise<void> {
  await mkdir(join(lock, name), { recursive: true });
  await utimes(lock, when, when);
}
const nameTimeOf = (when: Date): string => when.toISOString().replace(/\.\d+/, '').replaceAll(':', '-');
const ago = (ms: number): Date => new Date(Date.now() - ms);

/** The error of a change that has to be refused before it starts. */
async function refusalOf(store: ReturnType<typeof createDirectoryStore>): Promise<CommandError> {
  let started = false;
  const error: unknown = await store
    .exclusively(() => {
      started = true;
      return nothing();
    })
    .catch((reason: unknown) => reason);
  expect(started).toBe(false);
  if (!(error instanceof CommandError)) throw new Error('expected a CommandError', { cause: error });
  return error;
}

describe('the lock of a store', () => {
  it('is there while the change is made, says who has it and since when, and has no file', async () => {
    const store = createDirectoryStore(root);
    const [inside, entries] = await store.exclusively(async () => [
      await readdir(lock),
      await readdir(root, { recursive: true, withFileTypes: true }),
    ]);

    expect(inside).toHaveLength(1);
    expect(inside[0]).toMatch(new RegExp(`^${String(process.pid)}-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\dZ$`));
    expect(entries.map((entry) => entry.isDirectory())).toEqual([true, true]);
    await expect(lstat(lock)).rejects.toMatchObject(missing);
  });

  it('goes when the change fails too', async () => {
    await expect(createDirectoryStore(root).exclusively(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await expect(lstat(lock)).rejects.toMatchObject(missing);
  });

  it('makes the folder of a store that is new', async () => {
    const nested = join(root, 'not', 'there');
    expect(await createDirectoryStore(nested).exclusively(() => readdir(nested))).toEqual(['.lock']);
  });

  it('is not seen by git, in a new project, in one that has a store and in a worktree', { timeout: 30_000 }, async () => {
    const project = join(root, 'project');
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'none'), GIT_CONFIG_NOSYSTEM: '1' },
      });
    const statusWithLock = (folder: string): Promise<string> =>
      createDirectoryStore(join(folder, '.contextdoc')).exclusively(() => {
        expect(git(folder, 'rev-parse', '--show-prefix').trim()).toBe('');
        return Promise.resolve(git(folder, 'status', '--porcelain') + git(folder, 'status', '--porcelain', '-uall'));
      });
    await mkdir(project);
    git(project, 'init', '--quiet');
    expect(await statusWithLock(project)).toBe('');

    await createDirectoryStore(join(project, '.contextdoc')).write('settings', 'contextdoc', 'contextdoc: 1\n');
    git(project, 'add', '.');
    git(project, 'commit', '--quiet', '-m', 'Start');
    expect(await statusWithLock(project)).toBe('');

    const worktree = join(root, 'worktree');
    git(project, 'worktree', 'add', '--quiet', worktree);
    expect(await statusWithLock(worktree)).toBe('');
  });

  it('does not stop who only reads', async () => {
    const store = createDirectoryStore(root);
    await store.write('capability', 'order-pricing', 'x\n');
    await mkdir(lock);

    expect(await store.list('capability')).toEqual(['order-pricing']);
    expect(await store.read('capability', 'order-pricing')).toBe('x\n');
    expect(await store.list('settings')).toEqual([]);
  });
});

describe('a lock that somebody else has', () => {
  it('is waited for, and taken as soon as it goes', async () => {
    const store = createDirectoryStore(root);
    await mkdir(lock);
    const change = store.exclusively(() => Promise.resolve('done'));
    await rm(lock, { recursive: true });

    expect(await change).toBe('done');
  });

  it('is left alone when the wait is over, and the message says who has it and what to do', async () => {
    await lockSince(new Date('2026-01-05T08:55:34Z'));
    const refusal = await refusalOf(createDirectoryStore(root, { waitLimit: 60 }));

    expect(refusal.message).toBe(
      'the store is in use by another command, which did not end in 0.06 s. Nothing was saved, and this can be run again',
    );
    expect(refusal.problems.map(visible)).toEqual([
      `${lock}: made by the process 4321 on 2026-01-05 at 08:55:34 UTC`,
      'if that command is still running, wait until it ends and run this again',
      'if it was cut short, make sure that no other ctxdoc is running and delete that folder',
      'then run ctxdoc check, which names a claim that was saved by half, and see with ctxdoc show whether the change is there. ' +
        'If it was a link and its ties are not there, run that link again, also when check names nothing',
    ]);
    expect(await readdir(lock)).toEqual(['4321-2026-01-05T08-55-34Z']);
  });

  // Each one is made in the first attempt, so after the wait began, and is there when it is over.
  it.each<[string, () => Promise<unknown>]>([
    ['made after the wait began', () => lockSince(ago(-2000))],
    ['made just now, in the second in which the wait began', () => mkdir(join(lock, `4321-${nameTimeOf(ago(0))}`), { recursive: true })],
    ['whose name is of before and whose folder changed after', () => mkdir(join(lock, '4321-2026-01-05T08-55-34Z'), { recursive: true })],
    ['whose folder is of before and whose name is of after', () => lockSince(ago(60_000), `4321-${nameTimeOf(ago(-2000))}`)],
    ['whose name has a date that does not exist', () => lockSince(ago(60_000), '4321-2026-99-99T08-55-34Z')],
    ['that has just been made and has no name yet', () => mkdir(lock)],
  ])('is not said to be of one that did not end, nor to be deleted, when it is one %s', async (_what, make) => {
    const store = createDirectoryStore(root, {
      waitLimit: 0,
      makeFolder: async (path) => {
        await make();
        await mkdir(path);
      },
    });
    const { message, problems } = await refusalOf(store);

    expect(message).toBe('the store was in use by other commands for 0 s. Nothing was saved, and this can be run again');
    expect(problems).toEqual([]);
  });

  it('is waited for 10 s when nobody says how long', async () => {
    // Each attempt takes one second of a clock that is not the real one.
    let seconds = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => seconds * 1000);
    try {
      const store = createDirectoryStore(root, {
        makeFolder: () => {
          seconds += 1;
          return Promise.reject(Object.assign(new Error('EEXIST: mkdir'), { code: 'EEXIST', syscall: 'mkdir' }));
        },
      });
      const { message } = await refusalOf(store);
      expect(message).toContain('for 10 s.');
      expect(seconds).toBe(10);
    } finally {
      clock.mockRestore();
    }
  });

  it('may be of a command that was cut short before it said which one it was', async () => {
    await mkdir(lock);
    await utimes(lock, ago(60_000), ago(60_000));
    const { problems } = await refusalOf(createDirectoryStore(root, { waitLimit: 0 }));

    expect(problems[0]).toBe(`${lock}: made by a command that did not say which one it is`);
    expect(await readdir(lock)).toEqual([]);
  });

  it('with something that no command puts in it is not said to be of one', async () => {
    await mkdir(lock);
    await writeFile(join(lock, 'notes.txt'), 'mine\n');
    const { message, problems } = await refusalOf(createDirectoryStore(root, { waitLimit: 0 }));

    expect(message).toBe('the store cannot be written: something else is in the place of its lock. Nothing was saved, and this can be run again');
    expect(problems).toEqual([`${lock}: is a folder with something that ContextDoc does not put there (notes.txt). Look at what it is, and take it out of there`]);
    expect(await readFile(join(lock, 'notes.txt'), 'utf8')).toBe('mine\n');
  });

  it('is not waited for any more when the person stops the command', async () => {
    await mkdir(lock);
    const stop = new AbortController();
    const refused = refusalOf(createDirectoryStore(root, { stop: stop.signal }));
    stop.abort();

    expect((await refused).message).toBe('stopped while waiting for another command. Nothing was saved, and this can be run again');
    expect(await readdir(lock)).toEqual([]);
  });
});

describe('something else in the place of the lock', () => {
  const elsewhere = (): string => join(root, 'elsewhere');

  it.each<[string, string, () => Promise<unknown>]>([
    ['a file', 'is a file', () => writeFile(lock, 'mine\n')],
    [
      'a link to a file',
      'is a symbolic link',
      async () => {
        await writeFile(elsewhere(), 'mine\n');
        await symlink(elsewhere(), lock, 'file');
      },
    ],
    [
      'a link to a folder',
      'is a symbolic link',
      async () => {
        await mkdir(elsewhere());
        await symlink(elsewhere(), lock, 'junction');
      },
    ],
    ['a link to nothing', 'is a symbolic link', () => symlink(elsewhere(), lock, 'junction')],
  ])('is refused, and neither it nor what is behind changes: %s', async (_kind, what, make) => {
    await make();
    const before = await seen();
    const { message, problems } = await refusalOf(createDirectoryStore(root, { waitLimit: 0 }));

    expect(message).toBe('the store cannot be written: something else is in the place of its lock. Nothing was saved, and this can be run again');
    expect(problems).toEqual([`${lock}: ${what}. Look at what it is, and take it out of there`]);
    expect(await seen()).toEqual(before);
  });

  async function seen(): Promise<string[]> {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return Promise.all(
      entries.map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        const content = entry.isSymbolicLink() ? await readlink(path) : entry.isFile() ? await readFile(path, 'utf8') : 'folder';
        return `${path}: ${content}`;
      }),
    );
  }
});

describe('a store that the system does not let write', () => {
  const failing = (code: string): Error => Object.assign(new Error(`${code}: mkdir`), { code, syscall: 'mkdir' });

  it.each(['EPERM', 'EACCES', 'EBUSY'])('is waited for on Windows, which says %s of a folder that is going', async (code) => {
    let attempts = 0;
    const store = createDirectoryStore(root, {
      platform: 'win32',
      makeFolder: async (path) => {
        attempts += 1;
        if (attempts < 3) throw failing(code);
        await mkdir(path);
      },
    });
    expect(await store.exclusively(() => Promise.resolve('done'))).toBe('done');
  });

  it('is said when the wait is over on Windows', async () => {
    const store = createDirectoryStore(root, { platform: 'win32', waitLimit: 30, makeFolder: () => Promise.reject(failing('EPERM')) });
    await expect(store.exclusively(nothing)).rejects.toMatchObject({ message: 'the store cannot be written: there is no permission to write in the folder of the store' });
  });

  it.each([
    ['EPERM', { message: 'the store cannot be written: there is no permission to write in the folder of the store' }],
    ['EACCES', { message: 'the store cannot be written: there is no permission to write in the folder of the store' }],
    ['EROFS', { code: 'EROFS' }],
  ])('is said at once on the others: %s', async (code, said) => {
    let attempts = 0;
    const store = createDirectoryStore(root, {
      platform: 'linux',
      makeFolder: () => {
        attempts += 1;
        return Promise.reject(failing(code));
      },
    });
    await expect(store.exclusively(nothing)).rejects.toMatchObject(said);
    expect(attempts).toBe(1);
  });
});

describe('letting go of the lock', () => {
  it('does not delete one that has content, and says that the change was saved', async () => {
    const store = createDirectoryStore(root);
    const change = store.exclusively(async () => {
      await store.write('view', 'order-pricing', 'x\n');
      await writeFile(join(lock, 'notes.txt'), 'mine\n');
    });

    await expect(change).rejects.toMatchObject({
      message: 'the change was saved, so do not run this again, but its lock could not be taken away',
      problems: [`${lock}: look at what is in it, and delete that folder. Until then no command can write`],
    });
    expect(await readdir(lock)).toEqual(['notes.txt']);
    expect(await store.read('view', 'order-pricing')).toBe('x\n');
  });

  it('leaves the one of another command that came in when a person deleted this one', async () => {
    const store = createDirectoryStore(root);
    const other = '4321-2026-12-26T08-55-34Z';
    await store.exclusively(async () => {
      await rm(lock, { recursive: true });
      await mkdir(join(lock, other), { recursive: true });
    });
    expect(await readdir(lock)).toEqual([other]);

    await rm(lock, { recursive: true });
    await store.exclusively(async () => {
      await rm(lock, { recursive: true });
      await mkdir(lock);
    });
    expect(await readdir(lock)).toEqual([]);
  });

  it('leaves none when its second folder cannot be made', async () => {
    let made = 0;
    const store = createDirectoryStore(root, {
      platform: 'linux',
      makeFolder: async (path) => {
        made += 1;
        if (made === 2) throw Object.assign(new Error('ENOSPC: mkdir'), { code: 'ENOSPC', syscall: 'mkdir' });
        await mkdir(path);
      },
    });
    await expect(store.exclusively(nothing)).rejects.toMatchObject({ code: 'ENOSPC' });
    await expect(lstat(lock)).rejects.toMatchObject(missing);
  });
});
