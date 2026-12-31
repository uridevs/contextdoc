import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandError, parseDocument } from '@contextdoc/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli, type GitReader } from '../src/index.js';

let store: string;
let sequence: number;
const note = 'chg-00000001';
const original = '2027-01-12-chg-00000001.yaml';
const why = 'con cinco se perdía dinero';
const unexpected = (): never => { throw new Error('unexpected git call'); };
const git: GitReader = {
  config: unexpected, head: unexpected, root: () => { throw new CommandError('not a git repository'); },
  history: () => ({ of: () => Promise.resolve(undefined) }),
  past: { versionsOf: unexpected, now: unexpected },
};

async function run(args: string[], env: Record<string, string> = {}) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(['--store', store, ...args], {
    cwd: store, env: { CONTEXTDOC_ACTOR_NAME: 'Pedro', ...env }, git,
    clock: { now: () => new Date('2027-01-20T12:00:00Z') },
    ids: { next: () => `chg-${String(++sequence).padStart(8, '0')}` },
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
  });
  return { code, stdout, stderr };
}

const changeFile = (name: string): string => join(store, 'changes', name);
async function seed(kind: 'change' | 'decision', text = 'Un precio nuevo.', ownReason = '') {
  await writeFile(changeFile(original), `contextdoc: 1
id: ${note}
actor: {type: agent, name: Example}
delta:
  - op: note
    kind: ${kind}
    capability: pricing
    recordedAt: 2027-01-12T12:00:00Z
    text: ${text}
${ownReason}`);
}

beforeEach(async () => {
  vi.stubEnv('TZ', 'UTC');
  sequence = 1;
  store = await mkdtemp(join(tmpdir(), 'ctxdoc-later-reason-'));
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

it.each(['change', 'decision'] as const)('adds a reason without changing the %s or its day', async (kind) => {
  await seed(kind);
  const before = await readFile(changeFile(original));
  expect((await run(['journal'])).stdout).toContain('Reason unknown');
  expect(await run(['note', 'reason', note, '--why', why])).toMatchObject({ code: 0, stderr: '' });
  expect(await readFile(changeFile(original))).toEqual(before);
  expect((await readdir(join(store, 'changes'))).sort()).toEqual([original, '2027-01-20-chg-00000002.yaml']);
  const reason = { id: 'chg-00000002', actor: { type: 'human', name: 'Pedro' }, recordedAt: '2027-01-20T12:00:00Z', why };
  expect(parseDocument('changeRecord', await readFile(changeFile('2027-01-20-chg-00000002.yaml'), 'utf8'))).toEqual({
    ok: true, value: {
      contextdoc: 1, id: reason.id, actor: reason.actor, delta: [{ op: 'reason', note, recordedAt: reason.recordedAt, why }],
    },
  });
  const header = `- ${kind === 'change' ? 'Change' : 'Decision'} ${note}, 12 January 2027 — Example (agent, not validated)`;
  const words = `  Reason: ${why} — Pedro, 20 January 2027\n`;
  expect(await run(['journal', 'pricing'])).toEqual({
    code: 0, stdout: `${header}\n  Capability: Pricing\n  Un precio nuevo.\n${words}`, stderr: '',
  });
  expect((await run(['show', 'pricing'])).stdout).toContain(`${header}\n  Un precio nuevo.\n${words}`);
  const shown = await run(['show', 'pricing', '--json']);
  expect(shown).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(shown.stdout)).toMatchObject({
    notes: [{ id: note, kind, text: 'Un precio nuevo.', recordedAt: '2027-01-12T12:00:00Z', reasons: [reason] }],
  });
});

async function contents() {
  const files = await readdir(store, { recursive: true, withFileTypes: true });
  return Promise.all(files.filter((file) => file.isFile()).sort((a, b) => a.name.localeCompare(b.name))
    .map(async ({ parentPath, name }) => [parentPath, name, await readFile(join(parentPath, name))]));
}

const command = ['note', 'reason', note];
it.each([
  ['empty', '', 'give it a text'],
  ['spaces', '   ', 'give it a text'],
  ['invisible', '\u200b\u2800', 'give it a text'],
  ['line break', 'line\nbreak', 'remove line breaks and control characters'],
  ['control character', 'a\u001bb', 'remove line breaks and control characters'],
  ['consumed option', '--agent=Example', 'give each text between quotes'],
  ['email', 'a@example.test', 'remove the e-mail'],
  ['looks like email', 'react@19', 'put a space before it'],
  ['too long', '🙂'.repeat(2001), 'say it in fewer words'],
])('refuses %s without changing any bytes', async (_label, value, advice) => {
  await seed('change');
  const before = await contents();
  const result = await run([...command, '--why', value]);
  expect(result).toMatchObject({ code: 2, stdout: '' });
  expect(result.stderr).toContain(advice);
  expect(result.stderr).not.toContain('a@example.test');
  expect(result.stderr).not.toContain('react@19');
  expect(await contents()).toEqual(before);
});

it.each([
  ['missing', 'use the id on the first line'],
  ['not a note', 'use the id on the first line'],
  ['own reason', 'run ctxdoc journal to read it'],
  ['later reason', 'run ctxdoc journal to read it'],
  ['unreadable', 'put it back'],
  ['unnamed agent', 'give its name with --agent'],
])('refuses %s without changing any bytes', async (state, advice) => {
  if (state === 'not a note') {
    await writeFile(changeFile(original), `contextdoc: 1
id: ${note}
actor: {type: human, name: Pedro}
origin: manual
intent: Establish the list.
decisions: []
rules: []
refs: {commits: []}
files: []
status: applied
delta:
  - op: people
    list: [Pedro]
    add: [Pedro]
    recordedAt: 2027-01-12T12:00:00Z
`);
  } else if (state !== 'missing') {
    await seed('decision', 'Un precio nuevo.', state === 'own reason' ? '    why: A reason already.\n' : '');
  }
  if (state === 'unreadable') await writeFile(changeFile('broken.yaml'), 'a: [\n');
  if (state === 'later reason') expect((await run([...command, '--why', 'A reason already.'])).code).toBe(0);
  const before = await contents();
  const result = await run([...command, '--why', why], state === 'unnamed agent' ? { CLAUDECODE: '1' } : {});
  expect(result).toMatchObject({ code: 2, stdout: '' });
  expect(result.stderr).toContain(advice);
  expect(await contents()).toEqual(before);
});

it('allows a clean reason of 2,000 code points for a note that already contains an email', async () => {
  await seed('change', 'Ask a@example.test.');
  const before = await readFile(changeFile(original));
  const words = '🙂'.repeat(2000);
  expect(await run([...command, '--why', words])).toMatchObject({ code: 0, stderr: '' });
  expect((await run(['journal'])).stdout).toContain(words);
  expect(await readFile(changeFile(original))).toEqual(before);
});

it('lets only one of two simultaneous writers add the missing reason, twenty times', async () => {
  await seed('change');
  for (let attempt = 0; attempt < 20; attempt++) {
    const choices = ['First reason', 'Second reason'];
    const firstId = sequence + 1;
    const results = await Promise.all(choices.map((text) => run([...command, '--why', text])));
    expect(results.map(({ code }) => code).sort()).toEqual([0, 2]);
    const refusal = results.find(({ code }) => code === 2);
    expect(refusal?.stdout).toBe('');
    expect(refusal?.stderr).toContain('already has a reason');
    const written = `2027-01-20-chg-${String(firstId).padStart(8, '0')}.yaml`;
    expect((await readdir(join(store, 'changes'))).sort()).toEqual([original, written]);
    const journal = await run(['journal']);
    const winner = results.findIndex(({ code }) => code === 0);
    expect(journal.stdout).toContain(choices[winner]);
    expect(journal.stdout).not.toContain(choices[1 - winner]);
    await rm(changeFile(written));
  }
});

it('shows both reasons after a join, ordered by when they were written, and skips them after the note is removed', async () => {
  await seed('change');
  for (const [id, time, words] of [
    ['chg-00000002', '15:00:00', 'Second reason'],
    ['chg-00000003', '11:00:00', 'First reason'],
  ] as const) {
    await writeFile(changeFile(`2027-01-20-${id}.yaml`), JSON.stringify({
      contextdoc: 1, id, actor: { type: 'agent', name: 'Example Agent' },
      delta: [{ op: 'reason', note, recordedAt: `2027-01-20T${time}Z`, why: words }],
    }));
  }
  const reasonLines = [
    '  Reason: First reason — Example Agent (agent, not validated), 20 January 2027',
    '  Reason: Second reason — Example Agent (agent, not validated), 20 January 2027',
  ];
  for (const args of [['journal'], ['show', 'pricing']]) {
    const result = await run(args);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout.split('\n').filter((line) => line.startsWith('  Reason'))).toEqual(reasonLines);
  }
  await rm(changeFile(original));
  expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
  expect((await run(['journal'])).stdout).toContain('No notes yet.');
  expect((await run(['show', 'pricing', '--json'])).stdout).not.toContain('notes');
});
