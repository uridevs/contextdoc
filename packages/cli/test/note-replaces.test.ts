import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandError, parseDocument } from '@contextdoc/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli, type GitReader } from '../src/index.js';

let store: string;
let sequence: number;
const note = 'chg-00000001';
const original = '2027-01-09-chg-00000001.yaml';
const unexpected = (): never => { throw new Error('unexpected git call'); };
const git: GitReader = {
  config: unexpected, head: unexpected, root: () => { throw new CommandError('not a git repository'); },
  history: () => ({ of: () => Promise.resolve(undefined) }),
  past: { versionsOf: unexpected, now: unexpected },
};

async function run(args: string[], env: Record<string, string> = {}, recordedAt = '2027-02-03T12:00:00Z') {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    cwd: store, env: { CONTEXTDOC_STORE: store, CONTEXTDOC_ACTOR_NAME: 'Pedro', ...env }, git,
    clock: { now: () => new Date(recordedAt) },
    ids: { next: () => `chg-${String(++sequence).padStart(8, '0')}` },
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
  });
  return { code, stdout, stderr };
}

const changeFile = (name: string): string => join(store, 'changes', name);
async function seed(kind: 'change' | 'decision', text = 'Los avisos van solo por correo', ownReason = '') {
  await writeFile(changeFile(original), `contextdoc: 1
id: ${note}
actor: {type: agent, name: Example}
delta:
  - op: note
    kind: ${kind}
    capability: pricing
    recordedAt: 2027-01-09T12:00:00Z
    text: ${text}
${ownReason}`);
}

beforeEach(async () => {
  vi.stubEnv('TZ', 'UTC');
  sequence = 1;
  store = await mkdtemp(join(tmpdir(), 'ctxdoc-replaced-decision-'));
  await mkdir(join(store, 'changes'));
  await mkdir(join(store, 'capabilities'));
  await writeFile(join(store, 'contextdoc.yaml'), 'contextdoc: 1\nproject: Example\n');
  await writeFile(join(store, 'capabilities', 'pricing.yaml'),
    'contextdoc: 1\nid: pricing\ntitle: Pricing\nsummary: Example.\npaths: []\nowners: []\nclaims: []\n');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(store, { recursive: true, force: true });
});

async function contents() {
  const files = await readdir(store, { recursive: true, withFileTypes: true });
  return Promise.all(files.filter((file) => file.isFile()).sort((a, b) => a.name.localeCompare(b.name))
    .map(async ({ parentPath, name }) => [parentPath, name, await readFile(join(parentPath, name))]));
}

const replacement = 'chg-00000003';
const decision = ['note', 'decision', 'pricing', '--text', 'Los avisos van por correo y por SMS', '--why', 'Para que lleguen a tiempo'];

it('replaces a decision without changing its original text, date or later reason', async () => {
  await seed('decision');
  expect(await run(['note', 'reason', note, '--why', 'Todos los clientes tienen correo'])).toMatchObject({ code: 0 });
  const before = await contents();
  const saved = await run([...decision, '--replaces', note]);
  expect(saved).toMatchObject({ code: 0, stderr: '' });
  expect(saved.stdout).toContain(`Replaces ${note}`);
  const created = `2027-02-03-${replacement}.yaml`;
  expect((await contents()).filter(([, file]) => file !== created)).toEqual(before);
  expect(parseDocument('changeRecord', await readFile(changeFile(created), 'utf8'))).toEqual({
    ok: true, value: {
      contextdoc: 1, id: replacement, actor: { type: 'human', name: 'Pedro' },
      delta: [{ op: 'note', kind: 'decision', capability: 'pricing', recordedAt: '2027-02-03T12:00:00Z',
        text: 'Los avisos van por correo y por SMS', why: 'Para que lleguen a tiempo', replaces: note }],
    },
  });
  for (const args of [['show', 'pricing'], ['journal'], ['journal', '--decisions'], ['journal', 'pricing']]) {
    const output = await run(args);
    expect(output).toMatchObject({ code: 0, stderr: '' });
    expect(output.stdout.indexOf(`Decision ${replacement}, 3 February 2027`)).toBeGreaterThanOrEqual(0);
    expect(output.stdout.indexOf(`Decision ${note}, 9 January 2027`)).toBeGreaterThan(output.stdout.indexOf(`Replaces ${note}`));
    expect(output.stdout).toContain(`Los avisos van solo por correo\n  Reason: Todos los clientes tienen correo — Pedro, 3 February 2027\n  Replaced by ${replacement}`);
  }
  const shown = await run(['show', 'pricing', '--json']);
  expect(shown).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(shown.stdout)).toMatchObject({ notes: [
    { id: replacement, replaces: note },
    { id: note, replacedBy: [replacement], text: 'Los avisos van solo por correo', recordedAt: '2027-01-09T12:00:00Z',
      reasons: [{ id: 'chg-00000002', why: 'Todos los clientes tienen correo' }] },
  ] });
});

it.each([
  ['a missing decision', 'decision', [...decision, '--replaces', 'chg-00000099'], 'run ctxdoc journal --decisions'],
  ['a noted change', 'change', [...decision, '--replaces', note], 'run ctxdoc journal --decisions'],
  ['a later reason', 'decision', [...decision, '--replaces', 'chg-00000002'], 'run ctxdoc journal --decisions'],
  ['no value', 'decision', [...decision, '--replaces'], 'give the id of a noted decision'],
  ['a repeated option', 'decision', [...decision, '--replaces', note, `--replaces=${note}`], '--replaces was given twice'],
  ['a swallowed option', 'decision', [...decision, '--replaces', '--agent=ana@example.test'], 'give the id of a noted decision'],
  ['the option on a change', 'decision', ['note', 'change', ...decision.slice(2), '--replaces', note], 'use ctxdoc note decision'],
  ['forgotten quotes', 'decision', ['note', 'decision', 'pricing', '--text', 'Email', 'ana@example.test', '--why-unknown', '--replaces', note], 'put each text between quotes'],
  ['an e-mail', 'decision', ['note', 'decision', 'pricing', '--text', 'Email ana@example.test', '--why-unknown', '--replaces', note], 'remove the e-mail'],
] as const)('refuses %s without changing any bytes or echoing private input', async (_label, kind, args, advice) => {
  await seed(kind);
  expect(await run(['note', 'reason', note, '--why', 'In case it is not a decision'])).toMatchObject({ code: 0 });
  const before = await contents();
  const result = await run([...args]);
  expect(result).toMatchObject({ code: 2, stdout: '' });
  expect(result.stderr).toContain(advice);
  expect(result.stderr).not.toContain('ana@example.test');
  expect(await contents()).toEqual(before);
});

it('keeps a quoted text starting with two hyphens when replacing a decision', async () => {
  await seed('decision');
  const text = '-- Too many notices';
  expect(await run(['note', 'decision', 'pricing', '--text', text, '--why-unknown', '--replaces', note])).toMatchObject({ code: 0, stderr: '' });
  expect((await run(['journal'])).stdout).toContain(`  ${text}\n`);
});

it('shows both replacements after merging two branches, including another capability', { timeout: 20_000 }, async () => {
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: store, env: { ...process.env, GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.test',
      GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.test' },
    stdio: 'pipe',
  });
  const old = 'chg-00000002';
  await seed('decision', 'Los avisos van solo por correo', '    why: Todos los clientes tienen correo\n');
  expect(await run(['capability', 'add', 'delivery', '--title', 'Delivery', '--summary', 'Deliver notices'])).toMatchObject({ code: 0 });
  git('init', '--quiet', '--initial-branch=story/fixture-first');
  git('add', '.');
  git('commit', '--quiet', '-m', 'Original decision');
  git('switch', '--quiet', '-c', 'story/fixture-other');
  // Both notes have the same day. The higher id carries the earlier timestamp.
  sequence = 2;
  expect(await run(['note', 'decision', 'delivery', '--text', 'Ya no se envían avisos', '--why', 'Nadie los necesita', '--replaces', note],
    {}, '2027-02-03T11:00:00Z')).toMatchObject({ code: 0 });
  git('add', '.');
  git('commit', '--quiet', '-m', 'Earlier replacement');
  git('switch', '--quiet', 'story/fixture-first');
  sequence = 1;
  expect(await run([...decision, '--replaces', note])).toMatchObject({ code: 0 });
  git('add', '.');
  git('commit', '--quiet', '-m', 'Later replacement');
  git('merge', '--quiet', '--no-edit', 'story/fixture-other');
  for (const args of [['journal'], ['journal', 'pricing'], ['show', 'pricing']]) {
    const result = await run(args);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout.split('\n').filter((line) => line.startsWith('  Replaced by '))).toEqual([
      `  Replaced by ${replacement}`, `  Replaced by ${old}`,
    ]);
  }
  expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
});

it('keeps the replacement readable after the earlier decision is deleted', async () => {
  await seed('decision');
  expect(await run([...decision, '--replaces', note])).toMatchObject({ code: 0 });
  await rm(changeFile(original));
  expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
  for (const args of [['show', 'pricing'], ['journal']]) {
    const output = await run(args);
    expect(output).toMatchObject({ code: 0, stderr: '' });
    expect(output.stdout).toContain(`Replaces ${note}`);
  }
});

it('reads hand-written cycles and self-replacements without following links recursively', async () => {
  const second = 'chg-00000002';
  for (const [id, replaces] of [[note, second], [second, note], [replacement, replacement]] as const) {
    await writeFile(changeFile(`2027-01-09-${id}.yaml`), JSON.stringify({
      contextdoc: 1, id, actor: { type: 'human', name: 'Pedro' },
      delta: [{ op: 'note', kind: 'decision', capability: 'pricing', recordedAt: '2027-01-09T12:00:00Z',
        text: 'Example decision', replaces }],
    }));
  }
  expect(await run(['lint'])).toMatchObject({ code: 0 });
  expect(await run(['journal'])).toMatchObject({ code: 0 });
  const shown = await run(['show', 'pricing', '--json']);
  expect(shown).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(shown.stdout)).toMatchObject({ notes: [
    { id: note, replaces: second, replacedBy: [second] },
    { id: second, replaces: note, replacedBy: [note] },
    { id: replacement, replaces: replacement, replacedBy: [replacement] },
  ] });
});
