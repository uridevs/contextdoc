import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { peopleRecord } from '@contextdoc/core/testing';
import { build } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment, type CliEnvironment } from '../src/index.js';

// Several commands at once in one store (ADR-0024), with the real git and, where it says so, in processes
// of their own. The tests run before the build, so the command is bundled here from its sources.

let folder: string;
let program: string;
let startProgram: string;
let workspace: string;
let count = 0;

beforeAll(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-at-once-')));
  await build({
    configFile: false,
    logLevel: 'error',
    ssr: { noExternal: true, resolve: { conditions: ['@contextdoc/source', 'import', 'default'] } },
    build: {
      ssr: true,
      outDir: join(folder, 'program'),
      // Only the commands that read code load the compiler, and none of these does.
      rolldownOptions: {
        input: { command: join(import.meta.dirname, 'command-process.ts'), start: join(import.meta.dirname, 'start-process.ts') },
        external: ['typescript'],
        output: { entryFileNames: '[name].mjs', chunkFileNames: '[name].mjs' },
      },
    },
  });
  program = join(folder, 'program', 'command.mjs');
  startProgram = join(folder, 'program', 'start.mjs');
}, 60_000);

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

// Without the git of whoever runs the tests.
const env = (): Record<string, string | undefined> => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: join(folder, 'no-such-config'),
  GIT_CONFIG_NOSYSTEM: '1',
  CONTEXTDOC_ACTOR_NAME: 'Ada Lovelace',
});

beforeEach(async () => {
  count += 1;
  workspace = join(folder, `project-${String(count)}`);
  await mkdir(workspace);
  const git = (...args: string[]): unknown => execFileSync('git', args, { cwd: workspace, env: env() });
  git('init', '--quiet');
  git('-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'Start');
  expect(await run(['init'])).toMatchObject({ code: 0 });
  expect(await run(['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.'])).toMatchObject({ code: 0 });
}, 30_000);

const lock = (): string => join(workspace, '.contextdoc', '.lock');
const records = (): Promise<string[]> => readdir(join(workspace, '.contextdoc', 'changes')).catch(() => []);
const claims = async (): Promise<string[]> =>
  [...(await readFile(join(workspace, '.contextdoc', 'capabilities', 'billing.yaml'), 'utf8')).matchAll(/text: (.*)/g)].map(([, text]) => text ?? '');
const addRule = (text: string): string[] => [
  ...['claim', 'add', 'billing', '--kind', 'rule', '--audience', 'both'],
  ...['--text', text, '--source', 'ticket:SHOP-1'],
];

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a command in this process. */
async function run(args: string[], replace: Partial<CliEnvironment> = {}): Promise<Run> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    ...systemEnvironment(workspace, env()),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ...replace,
  });
  return { code, stdout, stderr };
}

/** Starts a command in a process of its own, which waits to be told to go. */
function start(args: string[], extra: Record<string, string> = {}, which = program): { child: ChildProcess; said: (what: string) => Promise<void>; go: () => void; ended: Promise<Run> } {
  const child = spawn(process.execPath, [which, ...args], { cwd: workspace, env: { ...env(), ...extra } });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (data: Buffer) => (stderr += data.toString()));
  child.stdout.on('data', (data: Buffer) => (stdout += data.toString()));
  const ended = new Promise<Run>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
  const said = async (what: string): Promise<void> => {
    const seen = new Promise<void>((resolve) => {
      const look = (): void => {
        if (stdout.split('\n').includes(what)) resolve();
      };
      child.stdout.on('data', look);
      look();
    });
    const early = ended.then((result) => {
      if (!result.stdout.split('\n').includes(what)) throw new Error(`it ended without saying ${what}: ${JSON.stringify(result)}`);
    });
    await Promise.race([seen, early]);
  };
  return { child, said, go: () => child.stdin.end('go\n'), ended };
}

describe('twenty commands at once', () => {
  it('all end well, keep the twenty claims, and none waits for more than 5 s', { timeout: 120_000 }, async () => {
    const texts = Array.from({ length: 20 }, (_, index) => `Rule number ${String(index + 1)}.`);
    const commands = texts.map((text) => start(addRule(text)));
    await Promise.all(commands.map(({ said }) => said('ready')));
    commands.forEach(({ go }) => {
      go();
    });
    const ended = await Promise.all(commands.map((command) => command.ended));

    expect(ended.map(({ code, stderr }) => ({ code, stderr }))).toEqual(texts.map(() => ({ code: 0, stderr: '' })));
    expect((await claims()).sort()).toEqual([...texts].sort());
    expect(await records()).toHaveLength(20);
    const waits = ended.map(({ stdout }) => Number(/^waited (\d+) ms$/m.exec(stdout)?.[1]));
    // In the output of the CI, which has the slowest systems.
    console.log(`the longest wait of twenty commands at once: ${String(Math.max(...waits))} ms`);
    expect(Math.max(...waits)).toBeLessThan(5000);
  });
});

describe('two people who answer at once', () => {
  const answering = (name: string, ...change: string[]): ReturnType<typeof start> => start(change, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: name }, startProgram);

  it('and start the list leave one of them on it and the other refused, twenty times', { timeout: 120_000 }, async () => {
    const names = ['Marta Example', 'Pedro Example'];
    for (let time = 1; time <= 20; time += 1) {
      const both = names.map((name) => answering(name));
      await Promise.all(both.map(({ said }) => said('ready')));
      both.forEach(({ go }) => {
        go();
      });
      const ended = await Promise.all(both.map((one) => one.ended));

      expect(ended.map(({ code }) => code).sort(), String(time)).toEqual([0, 2]);
      expect(ended.find(({ code }) => code === 2)?.stderr).toMatch(/^Nothing was saved, because something is not as it was shown: start again/);
      const [record = '', ...others] = await records();
      expect(others).toEqual([]);
      const onIt = names[ended.findIndex(({ code }) => code === 0)] ?? '';
      expect(await readFile(join(workspace, '.contextdoc', 'changes', record), 'utf8')).toContain(`list:\n      - ${onIt}\n    add:\n      - ${onIt}\n`);
      await expect(lstat(lock())).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await run(['lint'])).toMatchObject({ code: 0 });
      await rm(join(workspace, '.contextdoc', 'changes', record));
    }
  });

  it('and change the list leave one record each time, and the other has to start again, twenty times', { timeout: 120_000 }, async () => {
    const list = ['Marta Example', 'Pedro Example'];
    const { name, text } = peopleRecord({ id: 'a1', list });
    await mkdir(join(workspace, '.contextdoc', 'changes'), { recursive: true });
    await writeFile(join(workspace, '.contextdoc', 'changes', `${name}.yaml`), text);
    for (let time = 1; time <= 20; time += 1) {
      const added = `Ana ${String(time)}`;
      // Marta removes whom Pedro added the time before, if his was the one that was saved.
      const last = list.find((one) => one.startsWith('Ana '));
      const changes = [last === undefined ? ['add', `Luis ${String(time)}`] : ['remove', last], ['add', added]];
      const both = changes.map((change, index) => answering(index === 0 ? 'Marta Example' : 'Pedro Example', ...change));
      await Promise.all(both.map(({ said }) => said('ready')));
      both.forEach(({ go }) => {
        go();
      });
      const ended = await Promise.all(both.map((one) => one.ended));

      expect(ended.map(({ code }) => code).sort(), String(time)).toEqual([0, 2]);
      expect(ended.find(({ code }) => code === 2)?.stderr).toMatch(/^Nothing was saved, because something is not as it was shown: start again/);
      expect(await records()).toHaveLength(time + 1);
      const [what, who = ''] = changes[ended.findIndex(({ code }) => code === 0)] ?? [];
      if (what === 'add') list.push(who);
      else list.splice(list.indexOf(who), 1);
      await expect(lstat(lock())).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await run(['lint'])).toMatchObject({ code: 0 });
    }
    expect((JSON.parse((await run(['people', '--json'])).stdout) as { list: unknown }).list).toEqual([...list].sort());
  });
});

describe('a command that finds the lock of another one', () => {
  it('ends with 2, writes nothing, and says what is in the way and what to do', async () => {
    await mkdir(join(lock(), '4321-2026-01-05T08-55-34Z'), { recursive: true });
    const since = new Date('2026-01-05T08:55:34Z');
    await utimes(lock(), since, since);
    const commands = [
      ['init'],
      ['capability', 'add', 'other', '--title', 'Other', '--summary', 'Another.'],
      addRule('Never saved.'),
      ['render'],
    ];
    for (const command of commands) {
      const { code, stdout, stderr } = await run(command, { waitLimit: 30 });
      expect({ code, stdout }).toEqual({ code: 2, stdout: '' });
      expect(stderr.split('\n')).toEqual([
        'ctxdoc: the store is in use by another command, which did not end in 0.03 s. Nothing was saved, and this can be run again',
        `  ${lock()}: made by the process 4321 on 2026-01-05 at 08:55:34 UTC`,
        '  if that command is still running, wait until it ends and run this again',
        '  if it was cut short, make sure that no other ctxdoc is running and delete that folder',
        '  then run ctxdoc check, which names a claim that was saved by half, and see with ctxdoc show whether the change is there. check does not name the ties that a link saved by half: if show does not have them, run that link again',
        '',
      ]);
    }
    expect(await claims()).toEqual([]);
    expect(await readdir(join(workspace, '.contextdoc'))).toEqual(['.lock', 'capabilities', 'contextdoc.yaml']);
    expect(await readdir(lock())).toEqual(['4321-2026-01-05T08-55-34Z']);
  });

  it('works all the same when it only reads', async () => {
    await run(addRule('An invoice has a number.'));
    await mkdir(lock());
    for (const command of [['show'], ['show', 'billing'], ['lint'], ['check']]) {
      expect(await run(command)).toMatchObject({ code: 0, stderr: '' });
    }
  });
});

describe('a command that the person stops', () => {
  it('ends its two writes, lets go of the store, says what it did and ends with 130', async () => {
    let stop = (): void => undefined;
    const real = systemEnvironment(workspace, env());
    const result = await run(addRule('An invoice has a number.'), {
      onStop: (told) => {
        stop = () => {
          told(130);
        };
        return () => undefined;
      },
      ids: {
        next: (prefix) => {
          stop();
          return real.ids.next(prefix);
        },
      },
    });

    expect(result).toMatchObject({ code: 130, stderr: '' });
    expect(result.stdout).toMatch(/^Added claim clm-/);
    expect(await claims()).toEqual(['An invoice has a number.']);
    expect(await records()).toHaveLength(1);
    await expect(lstat(lock())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('stops waiting for another one, with nothing saved', async () => {
    await mkdir(lock());
    let taken = 0;
    const result = await run(addRule('Never saved.'), {
      onStop: (told) => {
        setTimeout(() => {
          told(130);
        }, 20);
        return () => {
          taken += 1;
        };
      },
    });

    expect(result).toEqual({
      code: 130,
      stdout: '',
      stderr: 'ctxdoc: stopped while waiting for another command. Nothing was saved, and this can be run again\n',
    });
    expect(taken).toBe(1);
    expect(await claims()).toEqual([]);
    expect(await readdir(lock())).toEqual([]);
  });

  // On Windows a signal from another process ends this one at once, whatever it does.
  it.skipIf(process.platform === 'win32').each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)('with the real %s, in a process of its own', { timeout: 60_000 }, async (signal, code) => {
    const command = start(addRule('An invoice has a number.'), { HOLD: 'yes' });
    await command.said('ready');
    command.go();
    await command.said('inside');
    expect(await readdir(lock())).toHaveLength(1);
    command.child.kill(signal);

    expect(await command.ended).toMatchObject({ code, stderr: '' });
    expect(await claims()).toEqual(['An invoice has a number.']);
    expect(await records()).toHaveLength(1);
    await expect(lstat(lock())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.skipIf(process.platform === 'win32')('ends with 129 too when it cannot write any more in the terminal that was closed', { timeout: 60_000 }, async () => {
    const command = start(addRule('An invoice has a number.'), { HOLD: 'yes', NO_TERMINAL: 'yes' });
    await command.said('ready');
    command.go();
    await command.said('inside');
    command.child.kill('SIGHUP');

    expect(await command.ended).toMatchObject({ code: 129, stderr: '' });
    expect(await claims()).toEqual(['An invoice has a number.']);
    await expect(lstat(lock())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('is told of the same error of the output when no terminal was closed', { timeout: 60_000 }, async () => {
    const command = start(addRule('An invoice has a number.'), { NO_TERMINAL: 'yes' });
    await command.said('ready');
    command.go();

    const { code, stderr } = await command.ended;
    expect(code).not.toBe(0);
    expect(stderr).toContain('EIO');
  });

  it('is told only while the command has to do with the store', () => {
    const before = process.listenerCount('SIGINT');
    const forget = systemEnvironment().onStop?.(() => undefined);
    expect(process.listenerCount('SIGINT')).toBe(before + 1);
    forget?.();
    expect(process.listenerCount('SIGINT')).toBe(before);
  });
});

// It is here because the language of the system is of the whole process.
it('a list is in the same order whatever the language of the system', async () => {
  const list = ['Bob', 'Zo\u00EB', 'ana', '\u00C1ngel'];
  const people = peopleRecord({ id: 'a1', list });
  await mkdir(join(workspace, '.contextdoc', 'changes'), { recursive: true });
  await writeFile(join(workspace, '.contextdoc', 'changes', `${people.name}.yaml`), people.text);
  for (const language of ['es_ES.UTF-8', 'sv_SE.UTF-8']) {
    const one = start(['lint'], { LC_ALL: language, LANG: language });
    await one.said('ready');
    one.go();
    expect(await one.ended, language).toMatchObject({ code: 0, stderr: '' });
  }
  expect([...list].sort((a, b) => a.localeCompare(b, 'es'))).not.toEqual(list);
});
