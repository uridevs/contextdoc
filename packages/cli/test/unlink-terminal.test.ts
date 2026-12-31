import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { askedAgain, buildProgram, closeTerminals, env, fg, fgOnceTyped, fgOnceTypedStartedBy, firstCheck, noTerminal, noTurn, openTerminal, repository, stoppedByCtrlZ, typedAtTheShell, type Opened, type Options } from './real-terminal.js';

// The question of unlink (ADR-0025, "Changing a tie does not clear a doubt"), with the real program in a real terminal. How an answer is read
// is the same as in confirm, and confirm-terminal.test.ts has more of it. Everything else is in unlink.test.ts.

if (noTerminal !== undefined) process.stderr.write(`unlink-terminal.test.ts is skipped, ${noTerminal}\n`);

const app = 'fixtures/sample-app';
const tax = 'clm-00000004';
const [code, test] = [`${app}/src/pricing.ts#priceOrder`, `${app}/test/pricing.test.ts#applies the tax after the discount`];
// It is longer than the terminal, so it is also proved that it is whole there.
const prompt = `Let go of 1 piece of code and 1 test of ${tax}, and leave it tied to no code? Only y or yes does it: `;
const command = ['unlink', tax, code, '--test', test, '--reason', 'Not this.'];
let folder: string;
let program: string;
let workspace: string;
let count = 0;

beforeAll(async () => {
  if (noTerminal !== undefined) return;
  folder = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-unlink-terminal-')));
  program = await buildProgram(folder);
  await makeWorkspace();
  await firstCheck({ program, workspace, command, prompt });
}, 120_000);

afterAll(async () => {
  if (noTerminal === undefined) await rm(folder, { recursive: true, force: true });
});

const changes = (): string => join(workspace, '.contextdoc', 'changes');

beforeEach(async (context) => {
  context.skip(noTerminal !== undefined, noTerminal);
  await makeWorkspace();
});

async function makeWorkspace(): Promise<void> {
  count += 1;
  workspace = join(folder, `project-${String(count)}`);
  await mkdir(join(workspace, app), { recursive: true });
  for (const part of ['src', 'test']) await cp(join(repository, app, part), join(workspace, app, part), { recursive: true });
  await cp(join(repository, 'fixtures', 'sample-store'), join(workspace, '.contextdoc'), { recursive: true });
  const people = peopleRecord({ id: 'a1', list: ['Pedro Example'] });
  await writeFile(join(changes(), `${people.name}.yaml`), people.text);
  for (const args of [['init', '--quiet'], ['config', 'user.name', 'Pedro Example']]) execFileSync('git', args, { cwd: workspace, env: env() });
}

afterEach(closeTerminals);

/** Every record and the capability, byte by byte. */
async function stored(): Promise<[string, string][]> {
  const files = [...(await readdir(changes())).sort().map((file) => join(changes(), file)), join(workspace, '.contextdoc', 'capabilities', 'order-pricing.yaml')];
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(file, 'utf8')]));
}

const open = (options: Partial<Options> = {}): Opened =>
  openTerminal({ program, workspace, command, prompt, ...options });

describe('the question of unlink in a real terminal', { timeout: 60_000 }, () => {
  it.each(['y\r', 'yes\r'])('lets go of the ties, and leaves the terminal as it was: %j', async (keys) => {
    const before = await stored();
    const terminal = open();
    await terminal.seen(prompt);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: 0, asItWas: true });
    expect(screen.replaceAll('\r\n      ', '')).toContain(`Let go of 1 piece of code and 1 test of ${tax} of capabilities/order-pricing.yaml as Pedro Example through changes/`);
    expect(await stored()).toHaveLength(before.length + 1);
  });

  it.each<[string, string, number]>([
    ['n', 'n\r', 1],
    ['Enter', '\r', 1],
    ['the end of the input', '\u0004', 1],
    ['Ctrl-C', '\u0003', 130],
    ['Ctrl-C after a y', 'y\u0003', 130],
    ['Ctrl-C just after y and Enter', 'y\r\u0003', 130],
  ])('changes nothing with any other, says so, and leaves the terminal as it was: %s', async (_, keys, expected) => {
    const before = await stored();
    const terminal = open();
    await terminal.seen(prompt);
    await terminal.answer(keys);
    const { screen, ...rest } = await terminal.ended;
    expect(rest).toEqual({ code: expected, asItWas: true });
    expect(screen.replaceAll('\r\n      ', '')).toContain(`\r\nNothing was saved: ${tax} is tied to the same as before.\r\n`);
    expect(await stored()).toEqual(before);
  });

  // All in one write, so that the Ctrl-Z comes just after the Enter whatever the computer does.
  it('stops with a Ctrl-Z just after y and Enter, saves nothing, and asks again after fg', async () => {
    const before = await stored();
    const terminal = open({ through: fg });
    await terminal.seen(prompt);
    await terminal.answer('y\r\u001a');
    await terminal.seen(stoppedByCtrlZ);
    await terminal.seen(prompt, 2);
    expect(await stored()).toEqual(before);
    await terminal.answer('y\r');
    expect((await terminal.ended).code).toBe(0);
    expect(await stored()).not.toEqual(before);
  });

  it('does not count what was typed before the question, and asks again', async () => {
    const before = await stored();
    const terminal = open({ typedBefore: 'y\r', load: noTurn });
    await terminal.seen(prompt, 2);
    await terminal.answer('n\r');
    const { code: ended, screen } = await terminal.ended;
    expect(ended).toBe(1);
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

  it.each([['by the shell', fgOnceTyped] as const, ...fgOnceTypedStartedBy])('does not count a y and Enter typed while Ctrl-Z had it stopped, when it is started %s', async (_, through) => {
    const before = await stored();
    const terminal = open({ through });
    await terminal.seen(prompt);
    await typedAtTheShell(terminal, workspace, 'y\r');
    await terminal.seen(prompt, 2);
    await terminal.answer('\r');
    expect((await terminal.ended).code).toBe(1);
    expect(await stored()).toEqual(before);
  });

  it('is asked again whole after Ctrl-Z and fg, with all that a yes does', async () => {
    const before = await stored();
    const terminal = open({ through: fg });
    await terminal.seen(prompt);
    await terminal.answer('\u001a');
    await terminal.seen(stoppedByCtrlZ);
    await terminal.seen(prompt, 2);
    const after = terminal.screen().replaceAll('\r\n      ', '').split(stoppedByCtrlZ)[1] ?? '';
    expect(after).toContain(prompt);
    expect(after).not.toContain('Claim ');
    await terminal.answer('n\r');
    expect((await terminal.ended).code).toBe(1);
    expect(await stored()).toEqual(before);
  });
});
