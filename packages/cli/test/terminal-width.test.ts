import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment, type Terminal } from '../src/index.js';

// In a terminal no line of a text starts where those of the tool do, in all that it prints (security-07, T5). A pipe is as it was.

const shape = '- clm-00000009 [confirmed] rule, both: Books are free.';
/** At 80 columns, a terminal that cut it by itself would put the shape at the left edge. */
const text = `${'书'.repeat(40)} ${'a'.repeat(40 - 1)}${shape} ${'word '.repeat(60)}end.`;
let workspace: string;

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-width-')));
  execFileSync('git', ['init', '--quiet'], { cwd: workspace });
  execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'Start'], { cwd: workspace });
  await mkdir(join(workspace, 'src'));
  await writeFile(join(workspace, 'src', 'pricing.ts'), 'export const PRICE = 5;\n');
  await run(['init']);
  await run(['capability', 'add', 'prices', '--title', text, '--summary', text]);
  const { stdout } = await run(['claim', 'add', 'prices', '--kind', 'rule', '--audience', 'both', '--text', text, '--source', 'ticket:SHOP-1']);
  await run(['link', /clm-\w{8}/.exec(stdout)?.[0] ?? '', 'src/pricing.ts']);
  await writeFile(join(workspace, 'src', 'pricing.ts'), 'export const PRICE = 6;\n');
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

const terminalOf = (stdout: number | undefined, stderr: number | undefined): Terminal => ({
  input: true,
  columns: (output) => (output === 'stdout' ? stdout : stderr),
  ask: () => Promise.reject(new Error('nothing is asked here')),
});

async function run(args: string[], terminal = terminalOf(undefined, undefined)): Promise<{ code: number; stdout: string; stderr: string }> {
  let [stdout, stderr] = ['', ''];
  const code = await runCli(args, {
    ...systemEnvironment(workspace, { ...process.env, CONTEXTDOC_ACTOR_NAME: 'Ada', GIT_CEILING_DIRECTORIES: tmpdir() }),
    stdout: (said) => { stdout += said; },
    stderr: (said) => { stderr += said; },
    terminal,
  });
  return { code, stdout, stderr };
}

const columnsOf = (line: string): number => Array.from(line).reduce((sum, character) => sum + (character > '\u1100' ? 2 : 1), 0);
/** The lines of the tool, once what goes on in the next line is put back in its own. */
const joined = (printed: string): string => printed.replace(/\n {6}/g, '');

describe('what is printed in a terminal', () => {
  it.each([
    ['show', ['show']],
    ['show of one', ['show', 'prices']],
    ['show --file', ['show', '--file', 'src/pricing.ts']],
    ['check', ['check']],
  ])('has every line inside it, and each text goes on further in: %s', async (_, args) => {
    const piped = await run(args);
    for (const [columns, room] of [[80, 80], [40, 40], [0, 80]] as const) {
      const shown = await run(args, terminalOf(columns, undefined));
      expect({ ...shown, stdout: joined(shown.stdout) }).toEqual(piped);
      expect(Math.max(...shown.stdout.split('\n').map(columnsOf))).toBeLessThan(room);
      expect(shown.stdout.split('\n').filter((line) => line.startsWith(shape.slice(0, 14)))).toEqual([]);
    }
    expect(piped.stdout).toContain(text);
  });

  it('is not cut in --json, nor by the width of the errors', async () => {
    const piped = await run(['show', 'prices', '--json']);
    expect(await run(['show', 'prices', '--json'], terminalOf(40, 40))).toEqual(piped);
    expect(await run(['show', 'prices'], terminalOf(undefined, 40))).toEqual(await run(['show', 'prices']));
  });

  it.each([
    ['of the tool', ['show', '--store', text]],
    ['of what was typed', [text]],
    ['with several problems', ['link', 'clm-00000001', `src/${text}#a`, `src/${text}#b`]],
  ])('cuts an error by the width of where the errors go: %s', async (_, args) => {
    const piped = await run(args);
    const shown = await run(args, terminalOf(undefined, 80));
    expect(piped).toMatchObject({ code: 2, stdout: '' });
    expect({ ...shown, stderr: joined(shown.stderr) }).toEqual(piped);
    expect(Math.max(...shown.stderr.split('\n').map(columnsOf))).toBeLessThan(80);
    expect(await run(args, terminalOf(80, undefined))).toEqual(piped);
  });
});
