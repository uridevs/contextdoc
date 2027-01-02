import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli, type GitReader } from '../src/index.js';

let store: string;
let sequence: number;
let day: number;
const id = 'chg-00000001';
const words = 'Se ordena el cálculo del precio';
const firstLine = '- Change chg-00000001, no effect on users, 12 January 2027 — Claude Code (agent, not validated)';
const shown = `${firstLine}\n  ${words}\n`;
const unexpected = (): never => { throw new Error('unexpected git call'); };
const git: GitReader = {
  config: unexpected, head: unexpected, root: () => Promise.resolve(store),
  history: () => ({ of: () => Promise.resolve(undefined) }),
  past: { versionsOf: unexpected, now: unexpected },
};

async function run(args: string[], env: Record<string, string> = {}) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    cwd: store, env: { CONTEXTDOC_STORE: store, CONTEXTDOC_ACTOR_NAME: 'Pedro', ...env }, git,
    clock: { now: () => new Date(Date.UTC(2027, 0, day, 12)) },
    ids: { next: () => `chg-${String(++sequence).padStart(8, '0')}` },
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
  });
  return { code, stdout, stderr };
}

const changeFile = (name: string): string => join(store, 'changes', name);
const firstFile = `2027-01-12-${id}.yaml`;
const save = ['note', 'no-effect', '--text', words, '--agent', 'Claude Code'];
const journal = ['journal', '--no-effect'];
const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
const refused = (stderr: string) => ({ code: 2, stdout: '', stderr });

beforeEach(async () => {
  vi.stubEnv('TZ', 'UTC');
  sequence = 0;
  day = 12;
  store = await mkdtemp(join(tmpdir(), 'ctxdoc-no-effect-'));
  await mkdir(join(store, 'changes'));
  await mkdir(join(store, 'capabilities'));
  await writeFile(join(store, 'contextdoc.yaml'), 'contextdoc: 1\nproject: Example\n');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(store, { recursive: true, force: true });
});

it('saves exactly one record with no capability or reason in a store without capabilities', async () => {
  expect(await run(save)).toEqual(ok(`Noted:\n${shown}`));
  expect(await readdir(join(store, 'changes'))).toEqual([firstFile]);
  expect(await readFile(changeFile(firstFile), 'utf8')).toBe(`contextdoc: 1
id: chg-00000001
actor:
  type: agent
  name: Claude Code
delta:
  - op: no-effect
    recordedAt: 2027-01-12T12:00:00Z
    text: Se ordena el cálculo del precio
`);
});

async function contents() {
  const files = await readdir(store, { recursive: true, withFileTypes: true });
  return Promise.all(files.filter((file) => file.isFile()).sort((a, b) => a.name.localeCompare(b.name))
    .map(async ({ parentPath, name }) => [parentPath, name, await readFile(join(parentPath, name))]));
}

const shapeAdvice = 'ctxdoc: note no-effect takes no capability and no reason, and its text goes between quotes. Nothing was saved. For the options, run:\n  ctxdoc note no-effect --help\n';
it.each([
  [['--text', ''], 'give it a text'],
  [['--text', '   '], 'give it a text'],
  [['--text', '\u200b\u2800'], 'give it a text'],
  [['--text', 'first\nsecond'], 'remove line breaks and control characters'],
  [['--text', '🙂'.repeat(2001)], 'the text has 2,001 characters and can have at most 2,000. Nothing was saved: say it in fewer words'],
  [['--text', 'ana@example.test'], 'remove the e-mail'],
  [['--text', 'react@19'], 'put a space before it'],
  [['--text', words, '--why', 'ana@example.test'], shapeAdvice],
  [['--text', words, 'pricing'], shapeAdvice],
  [['--text', 'Se', 'ordena', 'ana@example.test'], shapeAdvice],
  [['--text', words, '--unknown=ana@example.test'], shapeAdvice],
  [['--text', words, '--text', 'ana@example.test'], '--text was given twice. Nothing was saved. Give it only once.'],
  [['--text', '--agent=Example'], 'missing a value for --text before --agent. Nothing was saved'],
  [[], "required option '--text <text>' not specified"],
] as const)('refuses invalid input without echoing e-mails or changing the store: %#', async (args, advice) => {
  const before = await contents();
  const result = await run(['note', 'no-effect', ...args]);
  if (advice === shapeAdvice) expect(result).toEqual(refused(advice));
  else {
    expect(result).toMatchObject({ code: 2, stdout: '' });
    expect(result.stderr).toContain(advice);
  }
  expect(result.stderr).not.toMatch(/ana@example\.test|react@19/);
  expect(await contents()).toEqual(before);
});

it('refuses an agent with a sure mark and no name without writing', async () => {
  const before = await contents();
  const result = await run(['note', 'no-effect', '--text', words], { CLAUDECODE: '1' });
  expect(result).toMatchObject({ code: 2, stdout: '' });
  expect(result.stderr).toContain('give its name with --agent');
  expect(await contents()).toEqual(before);
});

it('saves a quoted text starting with -- and exactly 2,000 code points', async () => {
  const text = `-- ${'🙂'.repeat(1997)}`;
  expect(await run(['note', 'no-effect', '--text', text])).toEqual(ok(
    `Noted:\n- Change ${id}, no effect on users, 12 January 2027 — Pedro\n  ${text}\n`,
  ));
});

it('has distinct empty messages, and refuses filters that would hide the no-effect records', async () => {
  const before = await contents();
  expect(await run(journal)).toEqual(ok('No change has been noted as having no effect on users. To note one, run:\n  ctxdoc note no-effect --help\n'));
  for (const filter of ['pricing', '--decisions']) {
    expect(await run([...journal, filter])).toEqual(refused(
      'ctxdoc: --no-effect cannot be used with a capability or with --decisions: these changes belong to no capability and are not decisions. Run:\n  ctxdoc journal --no-effect\n',
    ));
  }
  expect(await contents()).toEqual(before);
  expect(await run(save)).toEqual(ok(`Noted:\n${shown}`));
  expect(await run(['journal'])).toEqual(ok('The only changes noted so far are marked as having no effect on users. To read them, run:\n  ctxdoc journal --no-effect\n'));
  expect(await run(journal)).toEqual(ok(shown));
  expect(await run(['journal', '--decisions'])).toEqual(ok('No decisions noted yet. To note one, run:\n    ctxdoc note decision --help\n'));
});

it('keeps the existing journals and views unchanged, sorts no-effect lines and reports unreadable records', async () => {
  await writeFile(join(store, 'capabilities', 'pricing.yaml'),
    'contextdoc: 1\nid: pricing\ntitle: Pricing\nsummary: Example.\npaths: []\nowners: []\nclaims: []\n');
  const statements = [
    ['change', 'pricing', '--text', 'Changed price', '--why-unknown'],
    ['reason', id, '--why', 'Lower the price'],
    ['decision', 'pricing', '--text', 'First decision', '--why', 'First reason'],
    ['decision', 'pricing', '--text', 'New decision', '--why', 'New reason', '--replaces', 'chg-00000003'],
  ];
  for (const statement of statements) expect(await run(['note', ...statement])).toMatchObject({ code: 0, stderr: '' });
  const readers = [['journal'], ['journal', '--decisions'], ['journal', 'pricing'], ['show', 'pricing'], ['show', 'pricing', '--json'], ['lint'], ['check']];
  const before = [];
  for (const args of readers) before.push(await run(args));
  expect(before.every(({ code }) => code === 0)).toBe(true);
  const renderBefore = await run(['render']);
  expect(renderBefore).toMatchObject({ code: 0, stderr: '' });
  const rendered = await contents();
  expect((await run(save)).code).toBe(0);
  day = 13;
  expect((await run(['note', 'no-effect', '--text', 'Renamed a variable'])).code).toBe(0);
  for (const [index, args] of readers.entries()) expect(await run(args)).toEqual(before[index]);
  expect(await run(['render'])).toEqual(renderBefore);
  expect((await contents()).filter(([, name]) => !String(name).includes('chg-00000005') && !String(name).includes('chg-00000006'))).toEqual(rendered);
  const expected = '- Change chg-00000006, no effect on users, 13 January 2027 — Pedro\n  Renamed a variable\n'
    + shown.replace(id, 'chg-00000005');
  expect(await run(journal)).toEqual(ok(expected));
  await writeFile(changeFile('broken.yaml'), 'a: [\n');
  const unreadable = await run(journal);
  expect(unreadable).toMatchObject({ code: 1, stdout: expected });
  expect(unreadable.stderr).toMatch(/^ctxdoc: changes[/\\]broken\.yaml cannot be read as a change record\nctxdoc: to see what to fix, run:\n    ctxdoc lint\n$/);
});

it('lints damaged no-effect records against their own shape', async () => {
  await writeFile(changeFile(firstFile), `contextdoc: 1
id: ${id}
actor: {type: agent, name: Example}
delta:
  - op: no-effect
    recordedAt: 2027-01-12T12:00:00Z
    capability: pricing
`);
  const result = await run(['lint']);
  expect(result).toMatchObject({ code: 1, stderr: '' });
  expect(result.stdout).toContain('delta[0].text:');
  expect(result.stdout).toContain('delta[0].capability: unknown key');
  expect(result.stdout).not.toContain('update ContextDoc');
});

it('cannot attach a reason to a no-effect line or replace it with a decision', async () => {
  await writeFile(join(store, 'capabilities', 'pricing.yaml'),
    'contextdoc: 1\nid: pricing\ntitle: Pricing\nsummary: Example.\npaths: []\nowners: []\nclaims: []\n');
  expect((await run(save)).code).toBe(0);
  const before = await contents();
  expect(await run(['note', 'reason', id, '--why', 'A reason'])).toEqual(refused(
    'ctxdoc: that id is not of a note that can have a reason. Nothing was saved: run ctxdoc journal and use the id on the first line of a change or decision\n',
  ));
  expect(await run(['note', 'decision', 'pricing', '--text', 'A decision', '--why', 'A reason', '--replaces', id])).toEqual(refused(
    'ctxdoc: only a noted decision can replace another noted decision. Nothing was saved: run ctxdoc journal --decisions and use the id on the first line of the decision\n',
  ));
  expect(await contents()).toEqual(before);
  await rm(changeFile(firstFile));
  expect(await run(['lint'])).toEqual(ok(''));
  expect(await run(['check'])).toEqual(ok('Nothing to review: no claim is tied to code or tests yet.\n'));
});
