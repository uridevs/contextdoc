#!/usr/bin/env bash
set -eu

node --input-type=module - "${BASH_SOURCE[0]}" "$@" <<'JS'
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

const root = resolve(dirname(process.argv[2]), '..');
const program = join(root, 'packages', 'cli', 'dist', 'bin.js');
const temp = await mkdtemp(join(tmpdir(), 'ctxdoc-note-check-'));
const cwd = join(temp, 'shop');
const env = { ...process.env, HOME: temp, HISTFILE: '', TZ: 'UTC' };
for (const key of Object.keys(env)) {
  if (/^(GIT|CONTEXTDOC)_/i.test(key) || ['CLAUDE_CODE_CHILD_SESSION', 'CODEX_CI', 'CLAUDECODE'].includes(key)) delete env[key];
}
env.GIT_CONFIG_GLOBAL = join(temp, 'no-git-config');
env.GIT_CONFIG_NOSYSTEM = '1';
env.GIT_CEILING_DIRECTORIES = temp;
const store = join(cwd, '.contextdoc');
const changes = join(store, 'changes');
const run = (args, extra = {}) => {
  const { status, signal, stdout, stderr, error } = spawnSync(process.execPath, [program, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 8000 });
  if (error) throw error;
  assert.equal(signal, null);
  return { status, stdout, stderr };
};
const okay = (args, extra) => {
  const { status, stdout, stderr } = run(args, extra);
  assert.equal(status, 0, stderr + stdout);
  return stdout;
};
const git = (...args) => {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: 8000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
};
const all = async () => {
  const entries = await readdir(store, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async file => [relative(store, file), await readFile(file, 'utf8')]));
};
const refuse = async (args, message, extra) => {
  const before = await all();
  const result = run(args, extra);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, message);
  assert.deepEqual(await all(), before);
};
const capability = 'order-pricing';
const note = ['note', 'change', capability];
const text = 'El descuento empieza en seis ejemplares';
const why = 'con cinco se perdía dinero';
const explained = [...note, '--text', text, '--why', why];
const unknown = [...note, '--text', 'El envío es gratis desde 30 euros', '--why-unknown'];
const addCapability = (id, title) => ['capability', 'add', id, '--title', title, '--summary', 'Precios.'];

try {
  await mkdir(cwd);
  git('init', '--quiet');
  git('config', 'user.name', 'Pedro Example');
  okay(['init']);
  okay(addCapability(capability, 'Precio del pedido'));
  if (process.argv[3] === '--no-notes') {
    const commands = [['show', capability], ['show', capability, '--json'], ['show'], ['render'], ['lint'], ['check']];
    console.log(JSON.stringify(commands.map(args => [args, run(args)])));
  } else {
    const before = await all();
    console.log(okay([...explained, '--agent', 'Claude Code']).trimEnd());
    const [file] = await readdir(changes);
    assert.match(file, /^\d{4}-\d{2}-\d{2}-chg-[0-9a-hjkmnp-tv-z]{8}\.yaml$/);
    const after = await all();
    assert.deepEqual(after.filter(([path]) => path !== relative(store, join(changes, file))), before);
    assert.equal((await readFile(join(changes, file), 'utf8'))
      .replace(/chg-[0-9a-hjkmnp-tv-z]{8}/, 'chg-4t7m2x9k')
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/, '2027-01-12T17:41:09Z'),
    `contextdoc: 1
id: chg-4t7m2x9k
actor:
  type: agent
  name: Claude Code
delta:
  - op: note
    kind: change
    capability: order-pricing
    recordedAt: 2027-01-12T17:41:09Z
    text: ${text}
    why: ${why}
`);

    console.log(okay(unknown).trimEnd());
    await refuse([...note, '--text', text], /--why-unknown/);
    console.log(okay([...note, '--text', 'Los precios incluyen el impuesto', '--why', 'Para que se vea el total']).trimEnd());
    for (const mark of ['CLAUDE_CODE_CHILD_SESSION', 'CODEX_CI', 'CLAUDECODE']) {
      await refuse(explained, /--agent unknown/, { [mark]: '1' });
    }
    assert.match(okay([...unknown, '--agent', 'unknown']), /unknown \(agent, not validated\)/);
    const shown = okay(['show', capability]);
    for (const expected of [text, why, 'Claude Code (agent, not validated)', 'Reason unknown', 'Pedro Example']) assert.ok(shown.includes(expected), shown);
    const long = 'é'.repeat(1999);
    okay([...note, '--text', long, '--why', '🙂']);
    await refuse([...note, '--text', long, '--why', '🙂é'], /2,001 characters together, and a note can have 2,000/);
    await refuse(['note', 'change', 'missing', '--text', text, '--why', why], /order-pricing.*ctxdoc capability add/);

    const late = join(changes, '2027-01-12-chg-00000000.yaml');
    await writeFile(late, `contextdoc: 1
id: chg-00000000
actor:
  type: human
  name: Pedro Example
delta:
  - op: note
    kind: change
    capability: order-pricing
    recordedAt: 2027-01-12T23:30:00Z
    text: A late note
`);
    const stable = await readFile(late, 'utf8');
    assert.match(okay(['show', capability], { TZ: 'UTC' }), /12 January 2027 — Pedro Example\n  A late note/);
    assert.match(okay(['show', capability], { TZ: 'Europe/Madrid' }), /13 January 2027 — Pedro Example\n  A late note/);
    assert.equal(await readFile(late, 'utf8'), stable);

    const exec = promisify(execFile);
    async function together(left, right) {
      const before = (await all()).length;
      const results = await Promise.allSettled([left, right].map(args => exec(process.execPath, [program, ...args], { cwd, env, timeout: 8000 })));
      const failed = results.filter(result => result.status === 'rejected');
      assert.ok(failed.length <= 1);
      for (const { reason } of failed) {
        assert.equal(reason.code, 2);
        assert.match(reason.stderr, /again|still.*store/i);
      }
      assert.equal((await all()).length, before + 2 - failed.length);
      okay(['lint']);
      okay(['check']);
    }
    await together([...note, '--text', 'One', '--why-unknown'], [...note, '--text', 'Two', '--why-unknown']);
    await together([...note, '--text', 'Three', '--why-unknown'], addCapability('billing', 'Billing'));
    console.log('Passed: five story checks, local day in two time zones, and both concurrent write checks.');
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
JS
