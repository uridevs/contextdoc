import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runCli, systemEnvironment } from '../src/index.js';

const instructions = new URL('../../../agents/claude-code/contextdoc.md', import.meta.url);
const examples: Record<string, string> = {
  part: 'delivery',
  'id-in-kebab-case': 'delivery',
  'its name': 'Delivery',
  'what it does': 'How orders arrive.',
  'what the application does now, and what it did before': 'Orders arrive on Friday instead of Monday.',
  'the reason': 'Customers are home on Friday.',
  'what was decided': 'Offer pickup.',
  'what was discarded, and why': 'Delivery only, because it costs more.',
};

it('runs the commands in the Claude Code instructions on a new store', async () => {
  const markdown = await readFile(instructions, 'utf8');
  const commands = Array.from(markdown.matchAll(/`(ctxdoc [^`\r\n]+)`|^ {4}(ctxdoc [^\r\n]+)/gm), ([, inline, block]) => inline ?? block ?? '');
  expect(commands, 'No ctxdoc commands in the instructions').not.toHaveLength(0);

  const workspace = await mkdtemp(join(tmpdir(), 'contextdoc-agent-instructions-'));
  try {
    let stdout = '';
    let stderr = '';
    const environment = {
      ...systemEnvironment(workspace, {
        ...process.env, CLAUDE_CODE_CHILD_SESSION: undefined, CODEX_CI: undefined, CLAUDECODE: undefined,
      }),
      stdout: (text: string) => { stdout += text; },
      stderr: (text: string) => { stderr += text; },
    };
    delete environment.terminal;
    const initialized = await runCli(['init'], environment);
    expect(initialized, stderr).toBe(0);

    // The instructions show how to read a part before they show how to create it.
    const addsPart = (command: string): boolean => command.startsWith('ctxdoc capability add ');
    for (const command of [...commands.filter(addsPart), ...commands.filter((line) => !addsPart(line))]) {
      // Split before substituting so each quoted phrase remains one argument on every platform.
      const args = Array.from(command.matchAll(/'([^']*)'|\S+/g), ([word, quoted]) =>
        (quoted ?? word).replace(/<([^>]+)>/g, (placeholder, key: string) => {
          const value = examples[key];
          if (value === undefined) throw new Error(`No example for ${placeholder}`);
          return value;
        }));
      stderr = '';
      const code = await runCli(args.slice(1), environment);
      expect(code, `${command}\n${stderr}`).toBe(0);
    }

    const lines = markdown.split(/\r?\n/);
    const decision = lines.findIndex((line) => line.startsWith('- **`decision`:**'));
    expect(lines[decision + 1]).toBe('- **If a decision takes the place of one that is already noted,** add `--replaces <id>` to the new one, with the id on the first line of the old one in `ctxdoc show <part>`. Do not edit or note the old one again.');

    stdout = '';
    expect(await runCli(['show', 'delivery'], environment), stderr).toBe(0);
    const id = /^- Decision (chg-[^,]+),/m.exec(stdout)?.[1];
    if (id === undefined) throw new Error('No decision id on the first line of the note');
    const changes = join(workspace, '.contextdoc', 'changes');
    const original = (await readdir(changes)).find((file) => file.endsWith(`-${id}.yaml`));
    if (original === undefined) throw new Error('No record for the original decision');
    const before = await readFile(join(changes, original));

    stdout = '';
    expect(await runCli(['note', 'decision', 'delivery', '--agent', 'Claude Code',
      '--text', 'Offer delivery instead.', '--why', 'Customers prefer delivery.', '--replaces', id], environment), stderr).toBe(0);
    expect(stdout).toContain(`  Replaces ${id}\n`);
    expect(await readFile(join(changes, original))).toEqual(before);
    stdout = '';
    expect(await runCli(['show', 'delivery'], environment), stderr).toBe(0);
    expect(stdout).toMatch(/Offer pickup\.\n[^]*?\n {2}Replaced by chg-/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
