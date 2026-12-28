import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { askedAgain, buildProgram, closeTerminals, env, fgOnceTyped, firstCheck, noTerminal, noTurn, openTerminal, typedAtTheShell, type Opened, type Options } from './real-terminal.js';

// The questions of people add and people remove (ADR-0024, "The list"), with the real program in a real terminal. How an answer is read is
// the same as in confirm, and confirm-terminal.test.ts has more of it. Everything else is in people.test.ts.

if (noTerminal !== undefined) process.stderr.write(`change-terminal.test.ts is skipped, ${noTerminal}\n`);

const [ada, marta, pedro] = ['Ada Example', 'Marta Example', 'Pedro Example'];
const toAdd = 'Add 1 person to the list of who can answer? Only y or yes adds them: ';
let folder: string;
let program: string;
let workspace: string;
let count = 0;

beforeAll(async () => {
  if (noTerminal !== undefined) return;
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-change-terminal-')));
  program = await buildProgram(folder);
  await makeWorkspace();
  await firstCheck({ program, workspace, command: ['people', 'add', marta], prompt: toAdd });
}, 120_000);

afterAll(async () => {
  if (noTerminal === undefined) await rm(folder, { recursive: true, force: true });
});

const changes = (): string => join(workspace, '.contextdoc', 'changes');
const ctxdoc = (...args: string[]): string => execFileSync(process.execPath, [program, ...args], { cwd: workspace, env: env(), encoding: 'utf8' });
const listNow = (): unknown => (JSON.parse(ctxdoc('people', '--json')) as { list: unknown }).list;

beforeEach(async (context) => {
  context.skip(noTerminal !== undefined, noTerminal);
  await makeWorkspace();
});

async function makeWorkspace(): Promise<void> {
  count += 1;
  workspace = join(folder, `project-${String(count)}`);
  await mkdir(workspace);
  for (const args of [['init', '--quiet'], ['config', 'user.name', pedro]]) execFileSync('git', args, { cwd: workspace, env: env() });
  // By a pipe it makes the store and asks nothing.
  ctxdoc('init');
  const { name, text } = peopleRecord({ id: 'a1', list: [ada, pedro] });
  await mkdir(changes());
  await writeFile(join(changes(), `${name}.yaml`), text);
}

afterEach(closeTerminals);

/** Every record, byte by byte. */
async function stored(): Promise<[string, string][]> {
  const files = (await readdir(changes())).sort();
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(join(changes(), file), 'utf8')]));
}

describe.each([
  { what: 'add', who: marta, prompt: toAdd, left: [ada, marta, pedro] },
  { what: 'remove', who: ada, prompt: 'Remove 1 person from the list of who can answer? Only y or yes removes them: ', left: [pedro] },
])('the question of people $what in a real terminal', { timeout: 60_000 }, ({ what, who, prompt, left }) => {
  const open = (options: Partial<Options> = {}): Opened => openTerminal({ program, workspace, command: ['people', what, who], prompt, ...options });

  it.each(['y\r', 'yes\r'])('changes the list, ends with the file for the commit, and leaves the terminal as it was: %j', async (keys) => {
    const terminal = open();
    await terminal.seen(prompt);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: 0, asItWas: true });
    expect(screen.replaceAll('\r\n      ', '')).toMatch(/\r\nAdd this file to a commit: \.contextdoc\/changes\/[^ ]+\.yaml\. Until it is there, the change does not count on the other computers\.\r\n$/);
    expect(await stored()).toHaveLength(2);
    expect(listNow()).toEqual(left);
  });

  it.each<[string, string, number]>([
    ['n', 'n\r', 1],
    ['Enter', '\r', 1],
    ['the end of the input', '\u0004', 1],
    ['Ctrl-C', '\u0003', 130],
    ['Ctrl-C after a y', 'y\u0003', 130],
  ])('changes nothing with any other, says so, and leaves the terminal as it was: %s', async (_, keys, expected) => {
    const before = await stored();
    const terminal = open();
    await terminal.seen(prompt);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: expected, asItWas: true });
    expect(screen.replaceAll('\r\n      ', '')).toContain('\r\nNothing was saved: the list of who can answer did not change.\r\n');
    expect(await stored()).toEqual(before);
  });

  it.each([
    ['y and Enter', 'y\r'],
    ['a long paste', `x${'y\r'.repeat(3_000)}`],
  ])('does not count what was typed before the question, and asks again: %s', async (_, typedBefore) => {
    const before = await stored();
    const terminal = open({ typedBefore, load: noTurn });
    await terminal.seen(prompt, 2);
    await terminal.answer('n\r');
    const { code, screen } = await terminal.ended;
    expect(code).toBe(1);
    expect(screen).toContain(askedAgain);
    expect(await stored()).toEqual(before);
  });

  it('does not count a y that was typed after the Ctrl-Z, before the program had the terminal again, and only Enter then', async () => {
    const before = await stored();
    const terminal = open({ through: fgOnceTyped });
    await terminal.seen(prompt);
    await typedAtTheShell(terminal, workspace, 'y');
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    const { screen, ...rest } = await terminal.ended;
    expect(await stored()).toEqual(before);
    expect(rest).toEqual({ code: 1, asItWas: true });
    expect(screen).toContain(askedAgain);
  });

  it('has every name whole in a narrow terminal, and a line that goes on looks like no other name', async () => {
    const terminal = open({ columns: 40 });
    await terminal.seen(prompt);
    await terminal.answer('n\r');
    const { screen } = await terminal.ended;
    for (const name of [who, pedro]) expect(screen).toContain(`\r\n  ${name}\r\n`);
  });
});
