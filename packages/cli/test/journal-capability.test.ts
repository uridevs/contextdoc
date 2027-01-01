import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeDocument, type ShownNote } from '@contextdoc/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli, type GitReader } from '../src/index.js';

let store: string;
const unexpected = (): never => { throw new Error('journal used a write dependency or git'); };
const git: GitReader = {
  config: unexpected, head: unexpected, root: unexpected, history: unexpected, past: { versionsOf: unexpected, now: unexpected },
};

async function run(...args: string[]) {
  let stdout = '';
  let stderr = '';
  let combined = '';
  const code = await runCli(['journal', ...args], {
    cwd: store,
    env: { CONTEXTDOC_STORE: store },
    git,
    clock: { now: unexpected },
    ids: { next: unexpected },
    stdout: (text) => { stdout += text; combined += text; },
    stderr: (text) => { stderr += text; combined += text; },
  });
  return { code, stdout, stderr, combined };
}

const capabilityPath = (id: string): string => join(store, 'capabilities', `${id}.yaml`);
async function nextNote(number: number, kind: ShownNote['kind'], capability: string, text: string) {
  const id = `chg-${String(number).padStart(8, '0')}`;
  const day = `2027-01-${String(10 + number)}`;
  await writeFile(join(store, 'changes', `${day}-${id}.yaml`), serializeDocument('changeRecord', {
    contextdoc: 1, id, actor: { type: 'human', name: 'Pedro Example' },
    delta: [{ op: 'note', kind, capability, text, recordedAt: `${day}T12:00:00Z` }],
  }));
}

async function contents() {
  const entries = await readdir(store, { recursive: true, withFileTypes: true });
  return Promise.all(entries.filter((entry) => entry.isFile()).sort((a, b) => a.name.localeCompare(b.name))
    .map(async ({ parentPath, name }) => [parentPath, name, await readFile(join(parentPath, name))]));
}

beforeEach(async () => {
  vi.stubEnv('TZ', 'UTC');
  store = await mkdtemp(join(tmpdir(), 'ctxdoc-journal-capability-'));
  await mkdir(join(store, 'changes'));
  await mkdir(join(store, 'capabilities'));
  await writeFile(join(store, 'contextdoc.yaml'), 'contextdoc: 1\nproject: Example\n');
  for (const [id, title] of [['billing', 'Aviso al cliente'], ['pricing', 'Precio del pedido']] as const) {
    await writeFile(capabilityPath(id), serializeDocument('capability', {
      contextdoc: 1, id, title, summary: 'Example.', paths: [], owners: [], claims: [],
    }));
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(store, { recursive: true, force: true });
});

function entry(kind: 'Change' | 'Decision', day: number, title: string, text: string) {
  return `- ${kind} chg-${String(day - 10).padStart(8, '0')}, ${String(day)} January 2027 — Pedro Example\n  Capability: ${title}\n  ${text}\n  Reason unknown\n`;
}

it('keeps only the named capability in the same journal order, in both modes', async () => {
  await nextNote(1, 'decision', 'pricing', 'One price.');
  await nextNote(2, 'change', 'billing', 'A new notice.');
  await nextNote(3, 'change', 'pricing', 'A new price.');
  await nextNote(4, 'decision', 'billing', 'Send an email.');
  const before = await contents();
  const price = entry('Change', 13, 'Precio del pedido (pricing)', 'A new price.');
  const pricingDecision = entry('Decision', 11, 'Precio del pedido (pricing)', 'One price.');
  const bill = entry('Change', 12, 'Aviso al cliente (billing)', 'A new notice.');
  const billingDecision = entry('Decision', 14, 'Aviso al cliente (billing)', 'Send an email.');
  for (const [args, stdout] of [
    [['pricing'], price + pricingDecision], [['pricing', '--decisions'], pricingDecision],
    [['billing'], billingDecision + bill], [['--decisions', 'billing'], billingDecision],
    [[], billingDecision + price + bill + pricingDecision], [['--decisions'], billingDecision + pricingDecision],
  ] as const) {
    expect(await run(...args)).toEqual({ code: 0, stdout, stderr: '', combined: stdout });
  }
  expect(await contents()).toEqual(before);
});

it('distinguishes capabilities with the same title in both journal modes', async () => {
  await writeFile(capabilityPath('notices'), serializeDocument('capability', {
    contextdoc: 1, id: 'notices', title: 'Aviso al cliente', summary: 'Example.', paths: [], owners: [], claims: [],
  }));
  await nextNote(1, 'decision', 'billing', 'Send a receipt.');
  await nextNote(2, 'decision', 'notices', 'Send a reminder.');
  const before = await contents();
  const billing = entry('Decision', 11, 'Aviso al cliente (billing)', 'Send a receipt.');
  const notices = entry('Decision', 12, 'Aviso al cliente (notices)', 'Send a reminder.');
  for (const [args, stdout] of [
    [[], notices + billing], [['--decisions'], notices + billing],
    [['billing'], billing], [['notices'], notices],
  ] as const) {
    expect(await run(...args)).toEqual({ code: 0, stdout, stderr: '', combined: stdout });
  }
  expect(await contents()).toEqual(before);
});

it('prints both title and id when the title is the id', async () => {
  await writeFile(capabilityPath('pricing'), serializeDocument('capability', {
    contextdoc: 1, id: 'pricing', title: 'pricing', summary: 'Example.', paths: [], owners: [], claims: [],
  }));
  await nextNote(1, 'decision', 'pricing', 'One price.');
  const before = await contents();
  const stdout = entry('Decision', 11, 'pricing (pricing)', 'One price.');
  expect(await run()).toEqual({ code: 0, stdout, stderr: '', combined: stdout });
  expect(await contents()).toEqual(before);
});

it('does not count a decision claim or another capability’s notes', async () => {
  await writeFile(capabilityPath('billing'), serializeDocument('capability', {
    contextdoc: 1, id: 'billing', title: 'Aviso al cliente', summary: 'Example.', paths: [], owners: [],
    claims: [{
      id: 'clm-00000001', kind: 'decision', audience: 'both', text: 'Claim, not a note.', status: 'inferred',
      anchors: [], sources: [{ type: 'ticket', ref: 'SHOP-1' }],
      provenance: {
        recordedAt: '2027-01-10T12:00:00Z', changeId: 'chg-00000003', atCommit: '0123456789abcdef0123456789abcdef01234567',
        recordedBy: { type: 'human', name: 'Pedro Example' },
      },
    }],
  }));
  await nextNote(1, 'decision', 'pricing', 'One price.');
  const before = await contents();
  for (const [args, words] of [
    [['billing'], 'No notes for billing yet. To add one, run:\n    ctxdoc note --help\n'],
    [['billing', '--decisions'], 'No decisions noted for billing yet. To note one, run:\n    ctxdoc note decision --help\n'],
  ] as const) {
    expect(await run(...args)).toEqual({ code: 0, stdout: words, stderr: '', combined: words });
  }
  expect(await contents()).toEqual(before);
});

it('says there are no decisions, not no notes, when the capability has a change', async () => {
  await nextNote(1, 'change', 'pricing', 'A new price.');
  await nextNote(2, 'decision', 'billing', 'Send an email.');
  const before = await contents();
  const words = 'No decisions noted for pricing yet. To note one, run:\n    ctxdoc note decision --help\n';
  expect(await run('pricing', '--decisions')).toEqual({ code: 0, stdout: words, stderr: '', combined: words });
  expect(await contents()).toEqual(before);
});

it.each(['pricing', 'billing', undefined])('names an unreadable record when the only note is for %s', async (noted) => {
  if (noted !== undefined) await nextNote(1, 'decision', noted, 'A decision.');
  await writeFile(join(store, 'changes', 'broken.yaml'), Buffer.from([255]));
  const before = await contents();
  const stdout = noted === 'pricing' ? entry('Decision', 11, 'Precio del pedido (pricing)', 'A decision.') : '';
  for (const args of [['pricing'], ['pricing', '--decisions']]) {
    const result = await run(...args);
    expect(result).toMatchObject({ code: 1, stdout });
    expect(result.stderr).toMatch(/broken\.yaml cannot be read as a change record\n/);
    expect(result.combined).toBe(stdout + result.stderr);
  }
  expect(await contents()).toEqual(before);
});

it.each(['missing', 'unreadable'] as const)('handles a %s capability with notes and leaves the other capability alone', async (state) => {
  await nextNote(1, 'change', 'pricing', 'A new price.');
  await nextNote(2, 'decision', 'pricing', 'One price.');
  await nextNote(3, 'decision', 'billing', 'Send an email.');
  if (state === 'missing') await rm(capabilityPath('pricing'));
  else await writeFile(capabilityPath('pricing'), Buffer.from([255]));
  const before = await contents();
  const decision = entry('Decision', 12, 'pricing', 'One price.');
  for (const [args, stdout] of [
    [['pricing'], decision + entry('Change', 11, 'pricing', 'A new price.')],
    [['pricing', '--decisions'], decision],
  ] as const) {
    const result = await run(...args);
    expect(result).toMatchObject({ code: 1, stdout });
    expect(result.stderr).toMatch(state === 'missing'
      ? /capabilities[\\/]pricing\.yaml is missing\n/
      : /capabilities[\\/]pricing\.yaml cannot be read as this capability\n/);
    expect(result.combined).toBe(stdout + result.stderr);
  }
  const billing = entry('Decision', 13, 'Aviso al cliente (billing)', 'Send an email.');
  expect(await run('billing')).toEqual({ code: 0, stdout: billing, stderr: '', combined: billing });
  expect(await run('billing', '--decisions')).toEqual({ code: 0, stdout: billing, stderr: '', combined: billing });
  expect(await contents()).toEqual(before);
});

it.each(['missing', 'unreadable'] as const)('handles a %s capability without notes and leaves the other capability alone', async (state) => {
  await nextNote(1, 'change', 'billing', 'A new notice.');
  if (state === 'missing') await rm(capabilityPath('pricing'));
  else await writeFile(capabilityPath('pricing'), Buffer.from([255]));
  const before = await contents();
  for (const args of [['pricing'], ['pricing', '--decisions']]) {
    const result = await run(...args);
    expect(result).toMatchObject({ code: state === 'missing' ? 2 : 1, stdout: '' });
    expect(result.stderr).toMatch(state === 'missing'
      ? /Available capability ids: billing\n/
      : /capabilities[\\/]pricing\.yaml cannot be read as this capability\n/);
  }
  const billing = entry('Change', 11, 'Aviso al cliente (billing)', 'A new notice.');
  expect(await run('billing')).toEqual({ code: 0, stdout: billing, stderr: '', combined: billing });
  expect(await contents()).toEqual(before);
});

it('still reports a missing capability when its only notes are hidden by --decisions', async () => {
  await nextNote(1, 'change', 'pricing', 'A new price.');
  await rm(capabilityPath('pricing'));
  const before = await contents();
  const result = await run('pricing', '--decisions');
  expect(result).toMatchObject({ code: 1, stdout: '' });
  expect(result.stderr).toMatch(/capabilities[\\/]pricing\.yaml is missing\n/);
  expect(await contents()).toEqual(before);
});

it.each([['unlisted'], ['../x'], [''], ['Precio del pedido'], ['x\u001b[2J'], ['pricing', 'billing']].map((args) => ({ args })))(
  'refuses $args without putting input into a command', async ({ args }) => {
    const before = await contents();
    const result = await run(...args);
    expect(result).toMatchObject({ code: 2, stdout: '' });
    expect(result.stderr).toContain('Available capability ids: billing, pricing\n');
    expect(result.stderr).not.toContain('\u001b');
    expect(result.stderr.split('\n').filter((line) => line.startsWith('    '))).toEqual(['    ctxdoc journal --help']);
    expect(await contents()).toEqual(before);
  },
);

it('says there are no capability ids to choose from in an empty store', async () => {
  await rm(capabilityPath('pricing'));
  await rm(capabilityPath('billing'));
  const before = await contents();
  const result = await run('unlisted');
  expect(result).toMatchObject({ code: 2, stdout: '' });
  expect(result.stderr).toContain('There are no capabilities.\n');
  expect(await contents()).toEqual(before);
});

it.each([[], ['--decisions']].map((flags) => ({ flags })))(
  'distinguishes a missing capability from alfa beside an unreadable record ($flags)', async ({ flags }) => {
    await writeFile(capabilityPath('alfa'), serializeDocument('capability', {
      contextdoc: 1, id: 'alfa', title: 'Alfa', summary: 'Example.', paths: [], owners: [], claims: [],
    }));
    await writeFile(join(store, 'changes', '2027-01-01-chg-aaaaaaaa.yaml'), 'a: [\n');
    const before = await contents();
    const known = await run('alfa', ...flags);
    const missing = await run('nope', ...flags);
    expect(known).toMatchObject({ code: 1, stdout: '' });
    expect(known.stderr).toMatch(/2027-01-01-chg-aaaaaaaa\.yaml cannot be read as a change record\n/);
    expect(known.stderr).not.toMatch(/no file|Available capability ids:/);
    expect(missing).toMatchObject({ code: 1, stdout: '' });
    expect(missing.stderr).toMatch(/2027-01-01-chg-aaaaaaaa\.yaml cannot be read as a change record\n/);
    expect(missing.stderr).toContain('ctxdoc: capability nope has no file\n');
    expect(missing.stderr).toContain('ctxdoc: Available capability ids: alfa, billing, pricing\n');
    expect(await contents()).toEqual(before);
  },
);

it.each([[], ['--decisions']].map((flags) => ({ flags })))(
  'does not claim a capability is missing if the folder cannot be read ($flags)', async ({ flags }) => {
    await writeFile(join(store, 'changes', '2027-01-01-chg-aaaaaaaa.yaml'), 'a: [\n');
    await rm(join(store, 'capabilities'), { recursive: true });
    await writeFile(join(store, 'capabilities'), 'not a directory');
    const before = await contents();
    const known = await run('alfa', ...flags);
    expect(known).toMatchObject({ code: 1, stdout: '' });
    expect(known.stderr).toMatch(/2027-01-01-chg-aaaaaaaa\.yaml cannot be read as a change record\n/);
    expect(known.stderr).toContain('capabilities is not a folder');
    expect(known.stderr).not.toMatch(/no file|does not exist|Available capability ids:/);
    expect(await run('nope', ...flags)).toEqual(known);
    expect(await contents()).toEqual(before);
  },
);

it.each([
  { args: ['line\nbreak'], refusal: 'the capability id is not valid' },
  { args: ['nope', 'alfa'], refusal: 'journal accepts only one capability id' },
])('refuses $args without reading records or echoing the arguments', async ({ args, refusal }) => {
  await writeFile(join(store, 'changes', '2027-01-01-chg-aaaaaaaa.yaml'), 'a: [\n');
  await writeFile(capabilityPath('Odd Name'), 'a: [\n');
  const before = await contents();
  const stderr = `ctxdoc: ${refusal}.\nAvailable capability ids: billing, pricing\nFor usage, run:\n    ctxdoc journal --help\n`;
  expect(await run(...args)).toEqual({ code: 2, stdout: '', stderr, combined: stderr });
  expect(await contents()).toEqual(before);
});
