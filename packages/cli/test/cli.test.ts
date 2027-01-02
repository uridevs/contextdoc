import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createAnchoring } from '@contextdoc/anchors';
import { encodeId, serializeDocument, type ShownNote } from '@contextdoc/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli, type CliEnvironment, type GitReader } from '../src/index.js';
import { buildProgram } from './real-terminal.js';

// The real one, unless a test puts another in its place.
vi.mock(import('@contextdoc/anchors'), { spy: true });

const atCommit = '0123456789abcdef0123456789abcdef01234567';

let workspace: string;

beforeEach(async () => {
  // realpath: on macOS the temporary folder is reached through a symlink.
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-cli-')));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  git?: Partial<Record<string, string>>;
  replace?: Partial<CliEnvironment>;
}

const defaultGit = { 'user.name': 'Ada Lovelace', head: atCommit };

async function run(args: string[], options: RunOptions = {}): Promise<Run> {
  let stdout = '';
  let stderr = '';
  let counter = 0;
  const git: Partial<Record<string, string>> & { head: string; root?: string } = { ...defaultGit, ...options.git };
  const gitReader: GitReader = {
    // The name is all that is asked of the settings of git.
    config: (key) => (key === 'user.name' ? Promise.resolve(git[key]) : Promise.reject(new Error(`asked for ${key}`))),
    head: () => Promise.resolve(git.head),
    root: () => Promise.resolve(git.root ?? workspace),
    history: () => ({ of: () => Promise.resolve(undefined), elsewhere: () => Promise.resolve([]) }),
    past: { versionsOf: () => { throw new Error('no command looks for the code of before'); }, now: () => 0 },
  };
  const environment: CliEnvironment = {
    cwd: options.cwd ?? workspace,
    env: options.env ?? {},
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    clock: { now: () => new Date('2026-12-17T10:00:00Z') },
    ids: {
      next(prefix) {
        counter += 1;
        return encodeId(prefix, [0, 0, 0, 0, counter]);
      },
    },
    git: gitReader,
    ...options.replace,
  };
  const code = await runCli(args, environment);
  return { code, stdout, stderr };
}

const store = (...parts: string[]): string => join(workspace, '.contextdoc', ...parts);

it('gives a way to start an empty journal without changing the store', async () => {
  expect((await run(['init'])).code).toBe(0);
  const before = await everyFile();
  const terminal = { input: false, columns: () => 40, ask: () => Promise.reject(new Error('journal asked a question')) };
  expect(await run(['journal'], { replace: { terminal } })).toEqual({
    code: 0,
    stdout: 'No notes yet. To add one, run:\n    ctxdoc note --help\n',
    stderr: '',
  });
  expect(await everyFile()).toEqual(before);
});

it.each([40, 80, undefined])('gives copyable commands for a store that was typed (width %s)', async (columns) => {
  const path = "l'hort d'en Pere";
  const options = ['--store', path];
  const prefix = String.raw`ctxdoc --store='l'\''hort d'\''en Pere'`;
  const terminal = { input: false, columns: () => columns, ask: () => Promise.reject(new Error('unexpected question')) };
  const together = (text: string): string => text.replace(/\n {6}/g, '');
  expect(together((await run([...options, 'init'], { replace: { terminal } })).stdout)).toContain(`a person runs ${prefix} people start in a terminal that no agent opened.`);
  expect(together((await run([...options, 'people'], { replace: { terminal } })).stdout)).toContain(`start it with ${prefix} people start\n`);
  expect(await run([...options, 'journal'], { replace: { terminal } })).toEqual({
    code: 0,
    stdout: `No notes yet. To add one, run:\n    ${prefix} note --help\n`,
    stderr: '',
  });
  expect(await run(['journal'], { env: { CONTEXTDOC_STORE: path } })).toEqual({
    code: 0,
    stdout: 'No notes yet. To add one, run:\n    ctxdoc note --help\n',
    stderr: '',
  });
});

it('keeps the typed store in file-store advice for competing filenames', async () => {
  const path = 'notas de la tienda';
  const options = ['--store', path];
  expect((await run([...options, 'init'])).code).toBe(0);
  expect((await run([...options, 'capability', 'add', 'prices', '--title', 'Prices', '--summary', 'What it costs.'])).code).toBe(0);
  const file = join(workspace, path, 'capabilities', 'prices.yaml');
  const original = await readFile(file, 'utf8');
  const copy = join(workspace, path, 'capabilities', 'prices.yml');
  await writeFile(copy, original);
  const result = await run([...options, 'show']);
  expect(result).toMatchObject({ code: 2, stdout: '' });
  expect(result.stderr).toContain("if they do not, ctxdoc --store='notas de la tienda' lint says what to call each one");
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(await readFile(copy, 'utf8')).toBe(original);
});

describe('ctxdoc journal', () => {
  type NoteOp = Omit<ShownNote, 'id' | 'actor'>;
  const person = { type: 'human', name: 'Pedro Example' } as const;
  const moment = '2027-01-12T23:30:00Z';
  const gitMustNotRun = (): never => { throw new Error('journal called git'); };
  const withoutGit = { replace: { git: { config: gitMustNotRun, head: gitMustNotRun, root: gitMustNotRun, history: gitMustNotRun, past: { versionsOf: gitMustNotRun, now: gitMustNotRun } } } };

  async function handNote(id: string, parts: Partial<NoteOp> = {}): Promise<void> {
    const operation: NoteOp = {
      op: 'note', kind: 'change', capability: 'order-pricing', recordedAt: moment, text: 'Price changed.', ...parts,
    };
    const actor = operation.kind === 'change' ? { type: 'agent', name: 'Example One' } as const : person;
    await writeFile(store('changes', `${operation.recordedAt.slice(0, 10)}-${id}.yaml`),
      serializeDocument('changeRecord', { contextdoc: 1, id, actor, delta: [operation] }));
  }

  beforeEach(async () => {
    expect((await run(['init'])).code).toBe(0);
    for (const [id, title] of [['order-pricing', 'Precio del pedido'], ['billing', 'Avisos']] as const) {
      expect((await run(['capability', 'add', id, '--title', title, '--summary', 'Example.'])).code).toBe(0);
    }
    await mkdir(store('changes'), { recursive: true });
  });

  const addDecisionClaim = async (): Promise<void> => {
    const result = await run(['claim', 'add', 'billing', '--kind', 'decision', '--audience', 'both',
      '--text', 'Claim, not a note.', '--source', 'ticket:SHOP-1']);
    expect(result.code).toBe(0);
  };

  it('filters the journal to noted decisions across capabilities without changing their lines or order', async () => {
    await handNote('chg-00000001', { kind: 'decision', capability: 'billing', text: 'Use email.',
      recordedAt: '2027-01-09T12:00:00Z', why: 'It leaves a record.', alternatives: ['Use SMS.'] });
    await handNote('chg-00000002');
    await handNote('chg-00000003', { kind: 'decision', text: 'Keep one price.', recordedAt: '2027-01-13T12:00:00Z' });
    await addDecisionClaim();
    const before = await everyFile();
    const journal = await run(['journal'], withoutGit);
    const entries = journal.stdout.match(/^- (?:Change|Decision) chg-[0-9a-z]{8},[^\n]*\n(?: {2}[^\n]*\n)+/gm) ?? [];
    expect(entries).toHaveLength(3);
    expect(entries[0]).toContain('  Capability: Precio del pedido (order-pricing)\n  Keep one price.\n');
    expect(entries[2]).toContain('  Capability: Avisos (billing)\n  Use email.\n  Reason: It leaves a record.\n  Discarded: Use SMS.\n');
    const expected = { code: 0, stdout: `${entries[0] ?? ''}${entries[2] ?? ''}`, stderr: '' };
    expect(await run(['journal', '--decisions'], withoutGit)).toEqual(expected);
    expect(await run(['journal', '--decisions', '--decisions'], withoutGit)).toEqual(expected);
    expect(await everyFile()).toEqual(before);
  });

  it.each(['changes', 'nothing', 'a decision claim'] as const)('reports no noted decisions with only %s', async (content) => {
    if (content === 'changes') await handNote('chg-00000001');
    if (content === 'a decision claim') await addDecisionClaim();
    const before = await everyFile();
    expect(await run(['journal', '--decisions'], withoutGit)).toEqual({
      code: 0,
      stdout: 'No decisions noted yet. To note one, run:\n    ctxdoc note decision --help\n',
      stderr: '',
    });
    expect(await everyFile()).toEqual(before);
  });

  it('keeps the command to note a decision copyable in a narrow terminal', async () => {
    const terminal = { input: false, columns: () => 40, ask: () => Promise.reject(new Error('journal asked a question')) };
    const { code, stdout, stderr } = await run(['journal', '--decisions'], { replace: { ...withoutGit.replace, terminal } });
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout.endsWith('\n    ctxdoc note decision --help\n')).toBe(true);
  });

  it.each(['decision', 'change', undefined] as const)('reports an unreadable record beside %s', async (kind) => {
    if (kind !== undefined) await handNote('chg-00000001', { kind });
    await writeFile(store('changes', 'broken.yaml'), Buffer.from([255]));
    const before = await everyFile();
    const journal = await run(['journal'], withoutGit);
    const ordered: string[] = [];
    const result = await run(['journal', '--decisions'], { replace: {
      ...withoutGit.replace,
      stdout: (text) => { ordered.push(text); },
      stderr: (text) => { ordered.push(text); },
    } });
    expect(journal.stderr).toContain('broken.yaml cannot be read as a change record\n');
    expect(result.code).toBe(1);
    expect(ordered.join('')).toBe((kind === 'decision' ? journal.stdout : '') + journal.stderr);
    expect(await run(['journal', '--decisions'], withoutGit)).toEqual({
      code: 1, stdout: kind === 'decision' ? journal.stdout : '', stderr: journal.stderr,
    });
    expect(await everyFile()).toEqual(before);
  });

  it('only prints notes, ordered by instant then id, with local dates and titles', async () => {
    await handNote('chg-00000013', { capability: 'billing', text: 'Se añadió un aviso.' });
    await handNote('chg-00000011', { text: 'El descuento empieza en seis ejemplares.', why: 'con cinco se perdía dinero' });
    // Both records can be read, but file order no longer agrees with id order.
    await rename(store('changes', '2027-01-12-chg-00000011.yaml'), store('changes', '2027-01-12-later.yaml'));
    await handNote('chg-00000012', {
      kind: 'decision', capability: 'billing', text: 'Avisar por correo.', why: 'Queda por escrito.', alternatives: ['Avisar por teléfono.'],
      recordedAt: '2027-01-09T12:00:00Z',
    });
    const claim = await run(['claim', 'add', 'billing', '--kind', 'decision', '--audience', 'both', '--text', 'Claim, not a note.', '--source', 'ticket:SHOP-1']);
    expect(claim.code).toBe(0);
    const claimId = /clm-[0-9a-z]{8}/.exec(claim.stdout)?.[0] ?? '';
    expect(claimId).not.toBe('');
    const capability = store('capabilities', 'billing.yaml');
    const withClaim = await readFile(capability, 'utf8');
    expect(withClaim).toContain('status: inferred');
    await writeFile(capability, withClaim.replace('status: inferred', 'status: retired'));
    const anchor = { target: 'delivery.ts', mode: 'file' as const, fingerprint: 'v1:delivery' };
    const base = { contextdoc: 1 as const, origin: 'manual' as const, actor: person, intent: 'Not a note', decisions: [], rules: [], refs: { commits: [] }, files: [], status: 'applied' as const };
    const other = [
      { op: 'link' as const, claim: claimId, recordedAt: moment, anchors: [anchor] },
      { op: 'confirm' as const, claim: claimId, recordedAt: moment, status: 'confirmed' as const, text: 'Not a note', anchors: [] },
      { op: 'people' as const, recordedAt: moment, list: [person.name] },
    ];
    for (const [index, op] of other.entries()) {
      const id = encodeId('chg', [0, 0, 0, 0, 20 + index]);
      await writeFile(store('changes', `2027-01-12-${id}.yaml`), serializeDocument('changeRecord', { ...base, id, delta: [op] }));
    }
    const before = await everyFile();
    const program = await buildProgram(workspace);
    for (const [TZ, day] of [['Europe/Madrid', '13 January'], ['UTC', '12 January'], ['America/New_York', '12 January']] as const) {
      const output = execFileSync(process.execPath, [program, 'journal'], {
        cwd: workspace, env: { ...process.env, TZ, CLAUDE_CODE_CHILD_SESSION: undefined, CODEX_CI: undefined, CLAUDECODE: undefined },
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000,
      });
      expect(output).toBe([
        `- Change chg-00000011, ${day} 2027 — Example One (agent, not validated)`,
        '  Capability: Precio del pedido (order-pricing)',
        '  El descuento empieza en seis ejemplares.',
        '  Reason: con cinco se perdía dinero',
        `- Change chg-00000013, ${day} 2027 — Example One (agent, not validated)`,
        '  Capability: Avisos (billing)',
        '  Se añadió un aviso.',
        '  Reason unknown',
        '- Decision chg-00000012, 9 January 2027 — Pedro Example',
        '  Capability: Avisos (billing)',
        '  Avisar por correo.',
        '  Reason: Queda por escrito.',
        '  Discarded: Avisar por teléfono.',
        '',
      ].join('\n'));
    }
    expect(await everyFile()).toEqual(before);
  });

  it('prints every readable note before naming unread records and unavailable capabilities', async () => {
    await handNote('chg-00000001');
    await handNote('chg-00000002', { capability: 'not-there', text: 'Still shown without a title.' });
    await handNote('chg-00000003', { capability: 'billing', text: 'Still shown with a broken capability.' });
    await writeFile(store('capabilities', 'billing.yaml'), 'broken');
    await writeFile(store('changes', 'broken.yaml'), Buffer.from([255]));
    await writeFile(store('changes', 'newer.yaml'), 'contextdoc: 2\n');
    await writeFile(store('changes', 'empty.yaml'), '');
    const before = await everyFile();
    const ordered: string[] = [];
    let stdout = '';
    let stderr = '';
    const { code } = await run(['journal'], { replace: {
      ...withoutGit.replace,
      stdout: (text) => { stdout += text; ordered.push('stdout'); },
      stderr: (text) => { stderr += text; ordered.push('stderr'); },
    } });
    const result = { code, stdout, stderr };
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('  Capability: Precio del pedido (order-pricing)\n  Price changed.\n');
    expect(result.stdout).toContain('  Capability: not-there\n  Still shown without a title.\n');
    expect(result.stdout).toContain('  Capability: billing\n  Still shown with a broken capability.\n');
    for (const file of ['changes/broken.yaml', 'changes/newer.yaml', 'changes/empty.yaml']) {
      expect(result.stderr).toContain(file);
    }
    expect(result.stderr).toContain('capabilities/not-there.yaml is missing\n');
    expect(result.stderr).toContain('capabilities/billing.yaml cannot be read as this capability\n');
    expect(result.stderr).not.toContain('--store');
    expect(result.stderr).toContain('\n    ctxdoc lint\n');
    expect(ordered.lastIndexOf('stdout')).toBeLessThan(ordered.indexOf('stderr'));
    expect(await everyFile()).toEqual(before);
  });

  it('points lint at the explicitly selected store even if the default store is healthy', async () => {
    const alternate = 'other store';
    const options = ['--store', alternate];
    expect((await run([...options, 'init'])).code).toBe(0);
    await mkdir(join(workspace, alternate, 'changes'));
    await writeFile(join(workspace, alternate, 'changes', 'empty.yaml'), '');
    expect((await run(['lint'])).code).toBe(0);
    expect((await run([...options, 'lint'])).code).toBe(1);
    expect(await run([...options, 'journal'], withoutGit)).toEqual({
      code: 1,
      stdout: '',
      stderr: 'ctxdoc: changes/empty.yaml cannot be read as a change record\n'
        + "ctxdoc: to see what to fix, run:\n    ctxdoc --store='other store' lint\n",
    });
  });

  it('orders tied ids as plain text in journal and show, even when locale sort disagrees', async () => {
    await handNote('chg-000000ab', { text: 'Second note.' });
    await handNote('chg-000000aa', { text: 'First note.' });
    const collator = new Intl.Collator();
    const collation = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, other: string) {
      if (this === 'chg-000000aa' && other === 'chg-000000ab') return 1;
      if (this === 'chg-000000ab' && other === 'chg-000000aa') return -1;
      return collator.compare(this, other);
    });
    try {
      for (const args of [['journal'], ['show', 'order-pricing']]) {
        const { code, stdout, stderr } = await run(args);
        expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
        expect(stdout.match(/(?:First|Second) note\./g)).toEqual(['First note.', 'Second note.']);
        if (args[0] === 'show') expect(stdout).not.toContain('  Capability:');
      }
    } finally {
      collation.mockRestore();
    }
  });

  it('names an unreadable capabilities folder and still prints notes with their ids', async () => {
    await handNote('chg-00000001');
    await rename(store('capabilities'), store('original-capabilities'));
    await writeFile(store('capabilities'), 'not a folder');
    const before = await everyFile();
    const result = await run(['journal'], withoutGit);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('  Capability: order-pricing\n  Price changed.\n');
    expect(result.stderr).toContain('capabilities is not a folder');
    expect(result.stderr).toContain('\n    ctxdoc lint\n');
    expect(await everyFile()).toEqual(before);
  });

  it('does not use a capability title from a file containing a different id', async () => {
    await handNote('chg-00000001');
    const path = store('capabilities', 'order-pricing.yaml');
    const yaml = await readFile(path, 'utf8');
    await writeFile(path, yaml.replace('id: order-pricing', 'id: billing'));
    const before = await everyFile();
    const result = await run(['journal'], withoutGit);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('  Capability: order-pricing\n  Price changed.\n');
    expect(result.stdout).not.toContain('Precio del pedido');
    expect(result.stderr).toContain('capabilities/order-pricing.yaml cannot be read as this capability\n');
    expect(await everyFile()).toEqual(before);
  });

  it('refuses invalid settings rather than reading a note from that store', async () => {
    await handNote('chg-00000001');
    await writeFile(store('contextdoc.yaml'), 'contextdoc: 2\n');
    const before = await everyFile();
    const result = await run(['journal'], withoutGit);
    expect(result).toMatchObject({ code: 2, stdout: '' });
    expect(result.stderr).toContain('ctxdoc: contextdoc.yaml cannot be read\n');
    expect(await everyFile()).toEqual(before);
  });

  it('prints all notes beyond the first hundred', async () => {
    const texts = Array.from({ length: 101 }, (_, index) => `Note ${String(index + 1)}.`);
    await Promise.all(texts.map((text, index) => handNote(`chg-${String(index + 1).padStart(8, '0')}`, { text })));
    const before = await everyFile();
    const result = await run(['journal'], withoutGit);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout.match(/Note \d+\./g)).toEqual(texts);
    expect(await everyFile()).toEqual(before);
  });

  it('documents why the journal exits 1', async () => {
    const { code, stdout, stderr } = await run(['journal', '--help'], withoutGit);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout.replaceAll(/\s+/g, ' ')).toContain('Exits 1 if a record cannot be read or a note\'s capability is missing or unreadable.');
    expect(stdout.replaceAll(/\s+/g, ' ')).toContain('--decisions show only noted decisions, not decision claims');
  });

  it('names a changes folder that cannot be read instead of saying the journal is empty', async () => {
    await rename(store('changes'), store('original-changes'));
    await writeFile(store('changes'), 'not a folder');
    const before = await everyFile();
    const result = await run(['journal'], withoutGit);
    expect(result).toMatchObject({ code: 1, stdout: '' });
    expect(result.stderr).toContain('changes is not a folder');
    expect(result.stderr).toContain('\n    ctxdoc lint\n');
    expect(await everyFile()).toEqual(before);
  });

  it('escapes controls from a stored note and wraps without dropping words', async () => {
    await handNote('chg-00000001', { text: 'Antes \u001b[31m ahora no hay colores aunque el texto siga después.' });
    const capability = store('capabilities', 'order-pricing.yaml');
    const yaml = await readFile(capability, 'utf8');
    await writeFile(capability, yaml.replace('title: Precio del pedido', 'title: "Precio \\e[31m del pedido"'));
    const terminal = { input: false, columns: () => 40, ask: () => Promise.reject(new Error('journal asked a question')) };
    const result = await run(['journal'], { replace: { ...withoutGit.replace, terminal } });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).not.toContain('\u001b');
    const unwrapped = result.stdout.replaceAll(/\n {6}/g, '');
    expect(unwrapped).toMatch(/Capability: Precio \{U\+001B\}\[31m del pedido\s*\(order-pricing\)\n/);
    expect(unwrapped).toContain('ahora no hay colores aunque el texto siga después.');
    expect(result.stdout.split('\n').every((line) => line.length < 40)).toBe(true);
  });

  it.each([['extra'], ['--json'], ['--decision'], ['--decisions', 'x']].map((args) => ({ args })))('rejects $args instead of ignoring it', async ({ args }) => {
    const result = await run(['journal', ...args], withoutGit);
    expect(result).toMatchObject({ code: 2, stdout: '' });
    expect(result.stderr).toContain('\n    ctxdoc journal --help\n');
  });
});

/** The path and the text of every file of the store. */
async function everyFile(): Promise<[string, string][]> {
  const entries = await readdir(store(), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Promise.all(files.sort().map(async (file): Promise<[string, string]> => [file, await readFile(file, 'utf8')]));
}

async function initWithCapability(): Promise<void> {
  expect((await run(['init'])).code).toBe(0);
  const added = await run([
    'capability',
    'add',
    'order-pricing',
    '--title',
    'Order pricing',
    '--summary',
    'How the price of an order is computed.',
    '--owner',
    'Zoe Example',
    '--owner',
    'Ada Example',
    '--path',
    'src/pricing.ts',
  ]);
  expect(added).toEqual({ code: 0, stdout: 'Created capabilities/order-pricing.yaml\n', stderr: '' });
}

const bulkRule = [
  'claim',
  'add',
  'order-pricing',
  '--kind',
  'rule',
  '--audience',
  'both',
  '--text',
  'Five or more copies of one title get 10% off that title.',
  '--source',
  'ticket:SHOP-12',
];

describe('ctxdoc init', () => {
  it('creates .contextdoc/ in the current directory with the format and the project name', async () => {
    const result = await run(['init']);

    expect(result).toMatchObject({ code: 0, stderr: '' });
    // What else it says, of the list of who can answer, is in people.test.ts.
    expect(result.stdout).toMatch(/^Created a ContextDoc store in \.contextdoc\nNobody is on the list /);
    expect(await readFile(store('contextdoc.yaml'), 'utf8')).toBe(`contextdoc: 1\nproject: ${basename(workspace)}\n`);
  });

  it('creates the store where --store says', async () => {
    const result = await run(['init', '--store', 'docs/store']);

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Created a ContextDoc store in docs\/store\n/);
    expect(await readFile(join(workspace, 'docs', 'store', 'contextdoc.yaml'), 'utf8')).toContain('contextdoc: 1\n');
  });

  it('refuses to overwrite an existing store', async () => {
    await run(['init']);
    await writeFile(store('contextdoc.yaml'), 'contextdoc: 1\nproject: kept\n');
    const result = await run(['init']);

    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: a ContextDoc store already exists here (contextdoc.yaml)\n',
    });
    expect(await readFile(store('contextdoc.yaml'), 'utf8')).toBe('contextdoc: 1\nproject: kept\n');
  });
});

describe('finding the store', () => {
  it('walks up from the current directory to the nearest .contextdoc/', async () => {
    await initWithCapability();
    const nested = join(workspace, 'src', 'deep');
    await mkdir(nested, { recursive: true });

    expect((await run(['show'], { cwd: nested })).stdout).toBe('order-pricing (no claims): Order pricing\n');
  });

  it('takes CONTEXTDOC_STORE before walking up, and --store before both', async () => {
    await initWithCapability();
    await run(['init', '--store', 'other']);
    await run(['init', '--store', 'third']);
    await run(['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.', '--store', 'third']);

    const fromEnv = await run(['show'], { env: { CONTEXTDOC_STORE: join(workspace, 'other') } });
    expect(fromEnv).toEqual({ code: 0, stdout: 'No capabilities yet.\n', stderr: '' });

    const fromFlag = await run(['show', '--store', 'third'], { env: { CONTEXTDOC_STORE: join(workspace, 'other') } });
    expect(fromFlag.stdout).toBe('billing (no claims): Billing\n');
  });

  it('exits 2 and says how to create a store when none is found', async () => {
    const result = await run(['show']);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      'ctxdoc: no ContextDoc store found. Create one with "ctxdoc init", or name one with --store <dir> or CONTEXTDOC_STORE.\n',
    );
  });

  it('exits 2 when --store names a folder that is not a store', async () => {
    const result = await run(['show', '--store', 'nowhere']);

    expect(result.code).toBe(2);
    expect(result.stderr).toBe('ctxdoc: nowhere is not a ContextDoc store: it has no contextdoc.yaml\n');
  });
});

describe('ctxdoc capability add', () => {
  it('writes the capability, owners and paths sorted', async () => {
    await initWithCapability();

    expect(await readFile(store('capabilities', 'order-pricing.yaml'), 'utf8')).toBe(
      [
        'contextdoc: 1',
        'id: order-pricing',
        'title: Order pricing',
        'summary: How the price of an order is computed.',
        'owners:',
        '  - Ada Example',
        '  - Zoe Example',
        'paths:',
        '  - src/pricing.ts',
        'claims: []',
        '',
      ].join('\n'),
    );
  });

  it('refuses an id that exists', async () => {
    await initWithCapability();
    const result = await run(['capability', 'add', 'order-pricing', '--title', 'T', '--summary', 'S.']);

    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: capability order-pricing already exists (capabilities/order-pricing.yaml)\n',
    });
  });

  it('refuses an id that is not a kebab-case slug, with the problem', async () => {
    await initWithCapability();
    const result = await run(['capability', 'add', '../escape', '--title', 'T', '--summary', 'S.']);

    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      'ctxdoc: the capability is not valid\n  id: must be a kebab-case slug of at most 64 characters\n',
    );
    expect(await readdir(store('capabilities'))).toEqual(['order-pricing.yaml']);
  });

  it('refuses an owner with an e-mail, without repeating it, and writes nothing; takes a team', async () => {
    await initWithCapability();
    const before = await everyFile();
    const billing = ['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.'];

    expect(await run([...billing, '--owner', '@acme/payments', '--owner', 'marta@example.com'])).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'ctxdoc: the capability is not valid\n  owners[1]: must be a name or a team such as @acme/payments, and not an e-mail\n',
    });
    expect(await everyFile()).toEqual(before);
    expect(await run([...billing, '--owner', '@acme/payments'])).toMatchObject({ code: 0, stderr: '' });
  });

  it('requires --title and --summary', async () => {
    await initWithCapability();
    const result = await run(['capability', 'add', 'billing', '--title', 'Billing']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("required option '--summary <summary>' not specified");
  });
});

describe('ctxdoc claim add', () => {
  it('writes a manual change record and adds the claim, inferred, with its provenance', async () => {
    await initWithCapability();
    const result = await run(bulkRule);

    expect(result).toEqual({
      code: 0,
      stdout: 'Added claim clm-00000002 to capabilities/order-pricing.yaml through changes/2026-12-17-chg-00000001.yaml\n',
      stderr: '',
    });
    const change = await readFile(store('changes', '2026-12-17-chg-00000001.yaml'), 'utf8');
    expect(change).toContain('origin: manual\n');
    expect(change).toContain('status: applied\n');
    expect(change).toContain('delta:\n  - op: add\n    claim:\n      id: clm-00000002\n');
    const capability = await readFile(store('capabilities', 'order-pricing.yaml'), 'utf8');
    expect(capability).toContain(
      [
        'claims:',
        '  - id: clm-00000002',
        '    kind: rule',
        '    audience: both',
        '    text: Five or more copies of one title get 10% off that title.',
        '    status: inferred',
        '    anchors: []',
        '    sources:',
        '      - type: ticket',
        '        ref: SHOP-12',
        '    provenance:',
        '      recordedBy:',
        '        type: human',
        '        name: Ada Lovelace',
        '      recordedAt: 2026-12-17T10:00:00Z',
        '      changeId: chg-00000001',
        `      atCommit: ${atCommit}`,
        '',
      ].join('\n'),
    );
  });

  it('takes several sources, and a ref that holds a colon', async () => {
    await initWithCapability();
    const result = await run([...bulkRule, '--source', 'page:https://wiki.example.com/pricing']);

    expect(result.code).toBe(0);
    expect(await readFile(store('capabilities', 'order-pricing.yaml'), 'utf8')).toContain(
      '      - type: page\n        ref: https://wiki.example.com/pricing\n',
    );
  });

  it('requires at least one --source', async () => {
    await initWithCapability();
    const result = await run(bulkRule.slice(0, -2));

    expect(result).toEqual({ code: 2, stdout: '', stderr: 'ctxdoc: at least one --source <type>:<ref> is required\n' });
    expect(await readdir(store())).not.toContain('changes');
  });

  it('refuses a --source without a type', async () => {
    await initWithCapability();
    const result = await run([...bulkRule.slice(0, -1), 'SHOP-12']);

    expect(result.code).toBe(2);
    expect(result.stderr).toBe('ctxdoc: --source must be <type>:<ref>, for example ticket:SHOP-12; got "SHOP-12"\n');
  });

  it('refuses an unknown source type, naming the field', async () => {
    await initWithCapability();
    const result = await run([...bulkRule.slice(0, -1), 'email:x']);

    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      'ctxdoc: the claim is not valid\n  sources[0].type: Invalid option: expected one of "change"|"commit"|"pr"|"ticket"|"page"|"interview"\n',
    );
  });

  it('accepts --alternative for a decision only', async () => {
    await initWithCapability();
    const decision = ['claim', 'add', 'order-pricing', '--kind', 'decision', '--audience', 'technical'];
    const accepted = await run([
      ...decision,
      '--text',
      'Tax after the discount.',
      '--source',
      'interview:Pricing call',
      '--alternative',
      'Tax first.',
      '--alternative',
      'No tax on discounted lines.',
    ]);
    expect(accepted.code).toBe(0);
    expect(await readFile(store('capabilities', 'order-pricing.yaml'), 'utf8')).toContain(
      '    alternatives:\n      - Tax first.\n      - No tax on discounted lines.\n',
    );

    const refused = await run([...bulkRule, '--alternative', 'Something else.']);
    expect(refused).toEqual({ code: 2, stdout: '', stderr: 'ctxdoc: --alternative is accepted only for --kind decision\n' });
  });

  it('refuses a capability that does not exist', async () => {
    await initWithCapability();
    const result = await run(['claim', 'add', 'billing', ...bulkRule.slice(3)]);

    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: capability billing does not exist (capabilities/billing.yaml)\n',
    });
  });

  it('takes the name of the author from CONTEXTDOC_ACTOR_NAME when it is set, whatever git has', async () => {
    await initWithCapability();
    const git = { 'user.name': 'ada@example.com' };
    const result = await run(bulkRule, { env: { CONTEXTDOC_ACTOR_NAME: 'Grace Hopper' }, git });

    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(await readFile(store('capabilities', 'order-pricing.yaml'), 'utf8')).toContain(
      '        name: Grace Hopper\n      recordedAt:',
    );
  });

  it('exits 2 when there is no actor name', async () => {
    await initWithCapability();
    const result = await run(bulkRule, { git: { 'user.name': undefined } });

    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: no name to record you as the author: set git config user.name, or CONTEXTDOC_ACTOR_NAME\n',
    });
    expect(await readdir(store())).not.toContain('changes');
  });
});

describe('ctxdoc link', () => {
  const priceTarget = 'src/pricing.ts#priceOrder';
  const quantityTarget = 'src/pricing.ts#BULK_QUANTITY';

  beforeEach(async () => {
    await initWithCapability();
    await run(bulkRule);
    await mkdir(join(workspace, 'src'));
    await writeFile(
      join(workspace, 'src', 'pricing.ts'),
      'export const BULK_QUANTITY = 5;\nexport function priceOrder(): number {\n  return BULK_QUANTITY;\n}\n',
    );
  });

  // Ids are counted anew in every run, so the record of the link needs one of its own.
  const linkIds: Partial<CliEnvironment> = { ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, 9]) } };

  it('ties a claim to its code, and show prints each piece of code under the claim', async () => {
    const pedro = { CONTEXTDOC_ACTOR_NAME: 'Pedro Example' };
    const result = await run(['link', 'clm-00000002', priceTarget, quantityTarget], { env: pedro, replace: linkIds });

    expect(result).toEqual({
      code: 0,
      stdout:
        'Linked clm-00000002 of capabilities/order-pricing.yaml through changes/2026-12-17-chg-00000009.yaml:\n' +
        `  Code (whole piece): ${priceTarget}\n  Code (whole piece): ${quantityTarget}\n`,
      stderr: '',
    });
    expect((await run(['show', 'order-pricing'])).stdout).toContain(
      [
        '- clm-00000002 [inferred] rule, both: Five or more copies of one title get 10% off that title.',
        `  - Code (whole piece): ${priceTarget}`,
        `  - Code (whole piece): ${quantityTarget}`,
        '',
      ].join('\n'),
    );
    const change = await readFile(store('changes', '2026-12-17-chg-00000009.yaml'), 'utf8');
    expect(change).toContain('actor:\n  type: human\n  name: Pedro Example\nintent: ');
    expect(change).toContain(`  - op: link\n    claim: clm-00000002\n    anchors:\n      - target: ${priceTarget}\n`);
    expect(change).toContain('    recordedAt: 2026-12-17T10:00:00Z\n');
    expect((await run(['lint'])).code).toBe(0);
  });

  it('says when a name is more than one thing, with the kind and the line of each', async () => {
    await writeFile(
      join(workspace, 'src', 'cart.ts'),
      [
        'export type Price = number;',
        'const Price = 1;',
        'export class Cart {',
        '  static add() {}',
        '  add() {}',
        '  get total() { return 1; }',
        '  set total(a) {}',
        '  static set total(a) {}',
        '  get size() { return 1; }',
        '  set size(a) {}',
        '  static get rate() { return 1; }',
        '  static set rate(a) {}',
        '}',
        '',
      ].join('\n'),
    );
    const targets = ['Price', 'Cart.add', 'Cart.total', 'Cart.size', 'Cart.rate', 'Cart'].map((symbol) => `src/cart.ts#${symbol}`);
    const result = await run(['link', 'clm-00000002', ...targets], { replace: linkIds });

    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        'Linked clm-00000002 of capabilities/order-pricing.yaml through changes/2026-12-17-chg-00000009.yaml:',
        ...targets.map((target) => `  Code (whole piece): ${target}`),
        'src/cart.ts#Price is 2 things in that file, and the claim is tied to all of them: a type (line 1), a constant (line 2)',
        'src/cart.ts#Cart.add is 2 things in that file, and the claim is tied to all of them: a static method (line 4), a method (line 5)',
        'src/cart.ts#Cart.total is 3 things in that file, and the claim is tied to all of them: a getter (line 6), a setter (line 7), a static setter (line 8)',
        '',
      ].join('\n'),
    );
  });

  it('refuses code outside the repository, reached through a link, and writes nothing', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'contextdoc-outside-'));
    try {
      await writeFile(join(outside, 'secret.ts'), 'export function secret() {}\n');
      await symlink(outside, join(workspace, 'src', 'linked'), 'junction');
      const before = await everyFile();
      const result = await run(['link', 'clm-00000002', priceTarget, 'src/linked/secret.ts#secret'], { replace: linkIds });

      expect(result).toEqual({
        code: 2,
        stdout: '',
        stderr:
          'ctxdoc: clm-00000002 was not linked\n' +
          '  src/linked/secret.ts leads outside the repository through a symbolic link\n',
      });
      expect(await everyFile()).toEqual(before);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it.each([
    ['is broken', 'none'],
    ['goes round in a loop', 'linked'],
  ])('refuses code reached through a link that %s, and writes nothing', async (_, target) => {
    await symlink(join(workspace, 'src', target), join(workspace, 'src', 'linked'), 'junction');
    const before = await everyFile();
    const result = await run(['link', 'clm-00000002', priceTarget, 'src/linked/code.ts#price'], { replace: linkIds });

    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'ctxdoc: clm-00000002 was not linked\n' +
        '  src/linked/code.ts leads nowhere: a symbolic link on the way is broken or goes round in a loop\n',
    });
    expect(await everyFile()).toEqual(before);
  });

  it('reads the path from the root of the repository, wherever it is run', async () => {
    const result = await run(['link', 'clm-00000002', priceTarget], { cwd: join(workspace, 'src'), replace: linkIds });
    expect(result.code).toBe(0);
  });

  it('refuses a function that does not exist, names it and writes nothing', async () => {
    const before = await readFile(store('capabilities', 'order-pricing.yaml'), 'utf8');
    const result = await run(['link', 'clm-00000002', quantityTarget, 'src/pricing.ts#priceBasket'], { replace: linkIds });

    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'ctxdoc: clm-00000002 was not linked\n' +
        '  src/pricing.ts has no function, class, method, type or exported constant named priceBasket\n',
    });
    expect(await readdir(store('changes'))).toEqual(['2026-12-17-chg-00000001.yaml']);
    expect(await readFile(store('capabilities', 'order-pricing.yaml'), 'utf8')).toBe(before);
  });

  // The reader before this one refused the first, and lost the function of the second.
  it.each([
    ['a bare & in the markup', 'export const Tag = () => <p>R&D</p>;\n', 'R&D'],
    ['a type with its name before', 'export interface Tag { a: string }\nexport function Tag() { return <p>&nbsp</p>; }\n', 'nbsp'],
  ])('ties to a function with %s, and check tells when it changes', async (_, before, text) => {
    const file = join(workspace, 'src', 'tag.tsx');
    await writeFile(file, before);
    expect((await run(['link', 'clm-00000002', 'src/tag.tsx#Tag'], { replace: linkIds })).code).toBe(0);
    expect((await run(['check'])).code).toBe(0);
    await writeFile(file, before.replace(text, 'other'));
    const result = await run(['check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('Code: src/tag.tsx#Tag: has changed since it was linked');
  });

  it('refuses code with a syntax error anywhere in its file, and writes nothing', async () => {
    await writeFile(join(workspace, 'src', 'tag.tsx'), 'export const Tag = () => <p>a</p>;\nconst other = <p>b</i>;\n');
    const before = await everyFile();
    expect(await run(['link', 'clm-00000002', priceTarget, 'src/tag.tsx#Tag'], { replace: linkIds })).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'ctxdoc: clm-00000002 was not linked\n' +
        "  Tag in src/tag.tsx cannot be read: line 2: Expected corresponding JSX closing tag for 'p'.\n",
    });
    expect(await everyFile()).toEqual(before);
  });

  it('refuses code that is not UTF-8, and writes nothing', async () => {
    await writeFile(join(workspace, 'src', 'latin1.ts'), "export function h() { return 'd\xe9j\xe0'; }\n", 'latin1');
    const before = await everyFile();
    expect(await run(['link', 'clm-00000002', priceTarget, 'src/latin1.ts#h'], { replace: linkIds })).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: clm-00000002 was not linked\n  h in src/latin1.ts cannot be read: line 1: the file is not UTF-8. Save it as UTF-8\n',
    });
    expect(await everyFile()).toEqual(before);
  });

  it('asks for at least one target', async () => {
    const result = await run(['link', 'clm-00000002']);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe('ctxdoc: give at least one <path>#<symbol> or the <path> of a whole file, or a test with --test <strength>:<path>#<title>\n');
  });

  it('says that the code cannot be read, and not that ContextDoc has a bug', async () => {
    const result = await run(['link', 'clm-00000002', priceTarget], { git: { root: join(workspace, 'gone') } });
    expect(result.code).toBe(2);
    expect(result.stderr).toBe('ctxdoc: ENOENT: no such file or directory, realpath the root of the repository\n');
  });
});

// These stores have no list of who can answer, and that comes before any answer.
const whatToDo = 'What to do: somebody has to be able to answer first. Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start';

describe('ctxdoc link and check, with tests', () => {
  const testFile = (): string => join(workspace, 'test', 'pricing.test.ts');
  const title = 'takes 10 % off: five copies, order #2';
  const target = `test/pricing.test.ts#${title}`;
  const tests = [
    "import { priceOrder } from '../src/pricing.js';",
    'const check = (copies, price) => { expect(priceOrder(copies)).toBe(price); };',
    `it('${title}', () => { check(5, 90); });`,
    "it('has another one', () => { check(4, 100); });",
    "it.skip('is slow', () => {});",
    "it('is here twice', () => {});",
    "it('is here twice', () => {});",
    '',
  ].join('\n');
  const pricing = 'export function priceOrder(copies: number): number {\n  return copies < 5 ? 100 : 90;\n}\n';
  const linkIds: Partial<CliEnvironment> = { ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, 9]) } };
  const link = (...args: string[]): Promise<Run> => run(['link', 'clm-00000002', ...args], { replace: linkIds });
  const claimLine = 'capabilities/order-pricing.yaml: clm-00000002: Five or more copies of one title get 10% off that title.';
  const changed = 'the test, or something around it in its file, has changed since it was linked';

  beforeEach(async () => {
    await initWithCapability();
    await run(bulkRule);
    await mkdir(join(workspace, 'src'));
    await mkdir(join(workspace, 'test'));
    await writeFile(join(workspace, 'src', 'pricing.ts'), pricing);
    await writeFile(testFile(), tests);
  });

  it('ties a rule to a test, and show prints it under the rule with its strength', async () => {
    expect(await link('src/pricing.ts#priceOrder', '--test', `asserts-real:${target}`)).toEqual({
      code: 0,
      stdout:
        'Linked clm-00000002 of capabilities/order-pricing.yaml through changes/2026-12-17-chg-00000009.yaml:\n' +
        `  Code (whole piece): src/pricing.ts#priceOrder\n  Test (asserts-real): ${target}\n`,
      stderr: '',
    });
    expect((await run(['show', 'order-pricing'])).stdout).toContain(
      `  - Code (whole piece): src/pricing.ts#priceOrder\n  - Test (asserts-real): ${target}\n`,
    );
    const change = await readFile(store('changes', '2026-12-17-chg-00000009.yaml'), 'utf8');
    expect(change).toContain('    strength: asserts-real\n');
    expect(change).not.toContain('strengthSource');
    expect((await run(['lint'])).code).toBe(0);
    expect(await run(['check'])).toEqual({ code: 0, stdout: 'Nothing to review: 1 claim checked.\n', stderr: '' });
  });

  it('says when several tests have that title, with the line of each', async () => {
    const result = await link('--test', 'none:test/pricing.test.ts#is here twice');
    expect(result.stdout).toContain(
      'test/pricing.test.ts#is here twice is 2 things in that file, and the claim is tied to all of them: a test (line 6), a test (line 7)\n',
    );
  });

  it.each([
    [[tests.replace('5, 90', '5, 80'), pricing], [`Test: ${target}: ${changed}, and not the code`]],
    [[tests.replace('toBe(price)', 'toBeDefined()'), pricing], [`Test: ${target}: ${changed}, and not the code`]],
    [[tests, pricing.replace('< 5', '< 6')], ['Status: in doubt', 'Code: src/pricing.ts#priceOrder: has changed since it was linked (the whole piece counts)', whatToDo]],
    [
      [tests.replace('5, 90', '5, 80'), pricing.replace('< 5', '< 6')],
      ['Status: in doubt', 'Code: src/pricing.ts#priceOrder: has changed since it was linked (the whole piece counts)', `Test: ${target}: ${changed}`, whatToDo],
    ],
  ])('check says whether the code or the test changed, and exits 1', async ([test, code], lines) => {
    await link('src/pricing.ts#priceOrder', '--test', `asserts-real:${target}`);
    await writeFile(testFile(), test ?? '');
    await writeFile(join(workspace, 'src', 'pricing.ts'), code ?? '');
    expect(await run(['check'])).toEqual({
      code: 1,
      stdout: [claimLine, ...lines.map((line) => `  ${line}`), '1 of 1 claim to review.', ''].join('\n'),
      stderr: '',
    });
  });

  it.each<[string, () => Promise<void>]>([
    ['deleted', () => writeFile(testFile(), tests.split('\n').filter((line) => !line.includes(title)).join('\n'))],
    ['with another title', () => writeFile(testFile(), tests.replace(title, 'another title'))],
    ['in a file that was deleted', () => rm(testFile())],
  ])('check says of a test that is %s that it is no longer there', async (_, change) => {
    await link('src/pricing.ts#priceOrder', '--test', `asserts-real:${target}`);
    await change();
    expect(await run(['check'])).toEqual({
      code: 1,
      stdout: [claimLine, `  Test: ${target}: the test is no longer there`, '1 of 1 claim to review.', ''].join('\n'),
      stderr: '',
    });
  });

  it('check says nothing when only another test changed', async () => {
    await link('--test', `asserts-real:${target}`);
    await writeFile(testFile(), tests.replace('4, 100', '3, 100'));
    expect((await run(['check'])).code).toBe(0);
  });

  it.each([
    ['asserts-real:test/pricing.test.ts#gone', 'test/pricing.test.ts has no test titled "gone" (write the title as it is in the file, with the same capital letters and spaces)'],
    ['runs-only:test/pricing.test.ts#is slow', 'test/pricing.test.ts#is slow: does not run, because of the "skip" in line 5, so it proves nothing: it can only be tied with strength none'],
  ])('refuses %s, and writes nothing', async (test, problem) => {
    const before = await everyFile();
    expect(await link('src/pricing.ts#priceOrder', '--test', test)).toEqual({
      code: 2,
      stdout: '',
      stderr: `ctxdoc: clm-00000002 was not linked\n  ${problem}\n`,
    });
    expect(await everyFile()).toEqual(before);
  });

  it.each([target, `asserts:${target}`, `:${target}`, 'asserts-real', 'asserts-real:'])(
    'refuses a test without one of the four strengths, and names them: %s',
    async (test) => {
      const before = await everyFile();
      expect(await link('--test', test)).toEqual({
        code: 2,
        stdout: '',
        stderr: `ctxdoc: --test must be <strength>:<path>#<title>, and the strength is none, runs-only, asserts-with-fakes or asserts-real; got ${JSON.stringify(test)}\n`,
      });
      expect(await everyFile()).toEqual(before);
    },
  );
});

describe('ctxdoc link, check and show, with a part of the code', () => {
  const code = (name: string): string => join(workspace, 'src', name);
  const pricing = [
    'const RATE = 10;',
    'export function priceOrder(copies: number): number {',
    '  return copies * RATE;',
    '}',
    'export const isBulk = (copies: number) => copies >= 5;',
    'export type Cents = number;',
    'export class Cart {',
    '  total() { return 1; }',
    '  size() { return 1; }',
    '  #rate() { return 1; }',
    '}',
    '',
  ].join('\n');
  const linkIds: Partial<CliEnvironment> = { ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, 9]) } };
  const link = (...args: string[]): Promise<Run> => run(['link', 'clm-00000002', ...args], { replace: linkIds });
  const price = 'src/pricing.ts#priceOrder';

  beforeEach(async () => {
    await initWithCapability();
    await run(bulkRule);
    await mkdir(join(workspace, 'src'));
    await writeFile(code('pricing.ts'), pricing);
  });

  it('ties a claim to a signature: only a change that is seen from outside is a warning, and it says so', async () => {
    expect(await link(price, '--signature')).toEqual({
      code: 0,
      stdout:
        'Linked clm-00000002 of capabilities/order-pricing.yaml through changes/2026-12-17-chg-00000009.yaml:\n' +
        `  Code (signature): ${price}\n`,
      stderr: '',
    });
    await writeFile(code('pricing.ts'), pricing.replace('copies * RATE', 'copies + RATE'));
    expect((await run(['check'])).code).toBe(0);
    await writeFile(code('pricing.ts'), pricing.replace('priceOrder(copies: number)', 'priceOrder(copies: number, coupon: string)'));
    const { code: exit, stdout } = await run(['check']);
    expect(exit).toBe(1);
    expect(stdout).toContain(`capabilities/order-pricing.yaml: clm-00000002: `);
    expect(stdout).toContain(`  Code: ${price}: its signature has changed since it was linked\n`);
  });

  it('ties a claim to a whole file: any function is a warning, and the layout and the comments are not', async () => {
    expect((await link('src/pricing.ts')).stdout).toContain('  Code (whole file): src/pricing.ts\n');
    await writeFile(code('pricing.ts'), `// Prices.\n${pricing.replaceAll(';', '').replaceAll('\n', '\r\n\r\n')}`);
    expect(await run(['check'])).toEqual({ code: 0, stdout: 'Nothing to review: 1 claim checked.\n', stderr: '' });
    await writeFile(code('pricing.ts'), pricing.replace('#rate() { return 1; }', '#rate() { return 2; }'));
    const { code: exit, stdout } = await run(['check']);
    expect(exit).toBe(1);
    expect(stdout).toContain('  Code: src/pricing.ts: something in the file has changed since it was linked\n');
  });

  it('show says what counts for every tie', async () => {
    await link(price, '--signature');
    await run(['link', 'clm-00000002', 'src/pricing.ts', 'src/pricing.ts#Cart'], {
      replace: { ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, 10]) } },
    });
    expect((await run(['show', 'order-pricing'])).stdout).toContain(
      `  - Code (signature): ${price}\n  - Code (whole file): src/pricing.ts\n  - Code (whole piece): src/pricing.ts#Cart\n`,
    );
    expect((await run(['lint'])).code).toBe(0);
  });

  it('says what will not be noticed, and when the signature is all there is', async () => {
    const { code: exit, stdout } = await link('src/pricing.ts#isBulk', 'src/pricing.ts#Cart', 'src/pricing.ts#Cents', price, '--signature');
    expect(exit).toBe(0);
    expect(stdout.split('\n').slice(5)).toEqual([
      'src/pricing.ts#isBulk: line 5 does not write the type it returns, so a change in what it returns will not be noticed',
      'src/pricing.ts#Cart: lines 8 and 9 do not write the type they return, so a change in what they return will not be noticed',
      'src/pricing.ts#Cents: its signature is all of it, so any change in it will be noticed, as without --signature',
      '',
    ]);
  });

  it.each([
    [['src/pricing.ts', '--signature'], 'src/pricing.ts: a whole file has no signature: name something in it, for example src/pricing.ts#priceOrder'],
    [['src/data.json'], 'src/data.json is not TypeScript, TSX or JavaScript'],
    [['src/View.vue'], 'src/View.vue is not TypeScript, TSX or JavaScript'],
    [['src/broken.ts'], 'src/broken.ts cannot be read: line 2: Expression expected.'],
    // The error is in another function: all of the file is refused.
    [['src/broken.ts#a', '--signature'], 'a in src/broken.ts cannot be read: line 2: Expression expected.'],
  ])('refuses %j, and writes nothing', async (args, problem) => {
    await writeFile(code('data.json'), '{}');
    await writeFile(code('View.vue'), '<template />');
    await writeFile(code('broken.ts'), 'function a() {}\nfunction b() { const c = ; }\n');
    const before = await everyFile();
    expect(await link(price, ...args)).toEqual({ code: 2, stdout: '', stderr: `ctxdoc: clm-00000002 was not linked\n  ${problem}\n` });
    expect(await everyFile()).toEqual(before);
  });

  it('refuses another mode for a target already tied, says the one it has, and writes nothing', async () => {
    await link(price, '--signature');
    const before = await everyFile();
    expect(await link(price)).toEqual({
      code: 2,
      stdout: '',
      stderr: `ctxdoc: clm-00000002 was not linked\n  ${price}: the claim is already linked to it, and what counts is its signature\n`,
    });
    expect(await everyFile()).toEqual(before);
  });

  it('refuses --signature when no code is given', async () => {
    const result = await link('--signature', '--test', 'none:test/pricing.test.ts#a');
    expect(result.code).toBe(2);
    expect(result.stderr).toBe('ctxdoc: --signature needs at least one <path>#<symbol>\n');
  });
});

describe('ctxdoc check', () => {
  const code = (...parts: string[]): string => join(workspace, 'src', ...parts);
  const pricing = [
    'export const BULK_QUANTITY = 5;',
    'export function priceOrder(copies: number, kind: string): number {',
    "  return kind === 'gift' || copies >= BULK_QUANTITY ? 90 : 100;",
    '}',
    '',
  ].join('\n');
  const bulkText = 'Five or more copies of one title get 10% off that title.';
  const nothing = { code: 0, stdout: 'Nothing to review: 3 claims checked.\n', stderr: '' };

  // Three rules: clm-00000002 (the price and the minimum quantity), clm-00000012 (the price) and
  // clm-00000022 (the notice). Ids are counted anew in every run, so each one starts at its own number.
  beforeEach(async () => {
    await initWithCapability();
    await mkdir(code());
    await writeFile(code('pricing.ts'), pricing);
    await writeFile(code('notice.ts'), 'export function sendNotice() {\n  return 2;\n}\n');
    const from = (first: number): Partial<CliEnvironment> => {
      let next = first;
      return { ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, next++]) } };
    };
    const rules: [string, ...string[]][] = [
      [bulkText, 'src/pricing.ts#priceOrder', 'src/pricing.ts#BULK_QUANTITY'],
      ['The tax is applied after the discount.', 'src/pricing.ts#priceOrder'],
      ['A failed notice is sent again twice.', 'src/notice.ts#sendNotice'],
    ];
    for (const [index, [text, ...targets]] of rules.entries()) {
      const first = index * 32 + 1;
      const add = bulkRule.map((word) => (word === bulkText ? text : word));
      expect((await run(add, { replace: from(first) })).code).toBe(0);
      const claim = encodeId('clm', [0, 0, 0, 0, first + 1]);
      expect((await run(['link', claim, ...targets], { replace: from(first + 2) })).code).toBe(0);
    }
  });

  it('says that there is nothing to review while the code is as it was linked', async () => {
    expect(await run(['check'])).toEqual(nothing);
  });

  it('says so too when only the layout and the comments changed', async () => {
    await writeFile(
      code('pricing.ts'),
      [
        '// The prices of the shop.',
        'export const BULK_QUANTITY =',
        '    5',
        'export function priceOrder(',
        '    copies: number,',
        '    kind: string,',
        '): number {',
        '    // A gift always has the discount.',
        '    return kind === "gift" ||',
        '        copies >= BULK_QUANTITY',
        '        ? 90',
        '        : 100',
        '}',
        '',
      ].join('\r\n'),
    );
    expect(await run(['check'])).toEqual(nothing);
  });

  it('names the claim and the code that changed, and no other, with exit code 1', async () => {
    await writeFile(code('pricing.ts'), pricing.replace('= 5', '= 6'));
    expect(await run(['check'], { cwd: code() })).toEqual({
      code: 1,
      stdout: [
        `capabilities/order-pricing.yaml: clm-00000002: ${bulkText}`,
        '  Status: in doubt',
        '  Code: src/pricing.ts#BULK_QUANTITY: has changed since it was linked (the whole piece counts)',
        `  ${whatToDo}`,
        '1 of 3 claims to review.',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('names every piece of a claim that changed, not only the first', async () => {
    await writeFile(code('pricing.ts'), pricing.replace('= 5', '= 6').replace('90', '80'));
    const result = await run(['check']);
    expect(result.code).toBe(1);
    const [claim, status, ...pieces] = result.stdout.split('\n').slice(0, 4);
    expect([claim, status]).toEqual([`capabilities/order-pricing.yaml: clm-00000002: ${bulkText}`, '  Status: in doubt']);
    expect(pieces.sort()).toEqual([
      '  Code: src/pricing.ts#BULK_QUANTITY: has changed since it was linked (the whole piece counts)',
      '  Code: src/pricing.ts#priceOrder: has changed since it was linked (the whole piece counts)',
    ]);
    expect(result.stdout).toContain('2 of 3 claims to review.\n');
  });

  it('writes nothing, and linking the claim to the same code again does not take the warning away', async () => {
    await writeFile(code('pricing.ts'), pricing.replace('= 5', '= 6'));
    const before = await everyFile();
    const warned = await run(['check']);
    expect(warned.code).toBe(1);
    expect(await everyFile()).toEqual(before);

    expect(await run(['link', 'clm-00000002', 'src/pricing.ts#BULK_QUANTITY'])).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: clm-00000002 was not linked\n  src/pricing.ts#BULK_QUANTITY: the claim is already linked to it, and what counts is the whole piece\n',
    });
    expect(await everyFile()).toEqual(before);
    expect(await run(['check'])).toEqual(warned);
  });

  it.each<[string, () => Promise<void>]>([
    ['deleted', () => writeFile(code('notice.ts'), 'export const other = 1;\n')],
    ['called something else', () => writeFile(code('notice.ts'), 'export function notify() {\n  return 2;\n}\n')],
    ['in another file', async () => {
      await writeFile(code('notice.ts'), "export { sendNotice } from './mail.js';\n");
      await writeFile(code('mail.ts'), 'export function sendNotice() {\n  return 2;\n}\n');
    }],
    ['in a file with another name', () => rename(code('notice.ts'), code('mail.ts'))],
    ['in a file that was deleted', () => rm(code('notice.ts'))],
  ])('says the same of code that is %s: it is no longer there, with the place where it was', async (_, change) => {
    await change();
    expect(await run(['check'])).toEqual({
      code: 1,
      stdout: [
        'capabilities/order-pricing.yaml: clm-00000022: A failed notice is sent again twice.',
        '  Status: in doubt',
        '  Code: src/notice.ts#sendNotice: the code is no longer there',
        `  ${whatToDo}`,
        '1 of 3 claims to review.',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('says nothing of code that is in another place of its file', async () => {
    const [constant = '', ...price] = pricing.trimEnd().split('\n');
    await writeFile(code('pricing.ts'), [...price, constant, ''].join('\n'));
    expect(await run(['check'])).toEqual(nothing);
  });

  it('says what happens to a constant that is no longer exported, and not that it is gone or changed', async () => {
    await writeFile(code('pricing.ts'), pricing.replace('export const', 'const'));
    const result = await run(['check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      '  Code: src/pricing.ts#BULK_QUANTITY: BULK_QUANTITY in src/pricing.ts is a constant that is not exported: only an exported one can be named\n',
    );
    expect(result.stdout).not.toMatch(/no longer there|has changed/);
  });

  it('says in its help all that it warns of', async () => {
    const { stdout } = await run(['check', '--help']);
    expect(stdout.replace(/\s+/g, ' ')).toContain('exit 1 when some of it changed, is no longer there, or cannot be read or compared');
    expect(stdout.replace(/\s+/g, ' ')).toContain('When contextdoc.yaml itself is not valid or cannot be opened it is refused, with exit 2');
  });

  it.each([
    ['a variable', 'export let sendNotice = 2;\n'],
    ['the variable of a loop', 'for (var sendNotice = 0; sendNotice < 2; sendNotice += 1);\n'],
    ['what comes out of another file', "const { sendNotice } = require('./mail');\n"],
  ])('says that the name is there for something else when it is now %s, and link keeps its words', async (_, now) => {
    await writeFile(code('notice.ts'), now);
    expect(await run(['check'])).toEqual({
      code: 1,
      stdout: [
        'capabilities/order-pricing.yaml: clm-00000022: A failed notice is sent again twice.',
        '  Status: in doubt',
        '  Code: src/notice.ts#sendNotice: the file still has something with that name, but not something that a claim can be tied to: the code that was tied may be another thing now, or gone',
        `  ${whatToDo}`,
        '1 of 3 claims to review.',
        '',
      ].join('\n'),
      stderr: '',
    });
    const linked = await run(['link', 'clm-00000002', 'src/notice.ts#sendNotice']);
    expect(linked.code).toBe(2);
    expect(linked.stderr).toContain('src/notice.ts has no function, class, method, type or exported constant named sendNotice');
  });

  it('names the claim whose code is gone, and still checks the others', async () => {
    await rm(code('notice.ts'));
    await writeFile(code('pricing.ts'), pricing.replace('= 5', '= 6'));
    const result = await run(['check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('  Code: src/notice.ts#sendNotice: the code is no longer there\n');
    expect(result.stdout).toContain('  Code: src/pricing.ts#BULK_QUANTITY: has changed since it was linked (the whole piece counts)\n');
    expect(result.stdout).toContain('2 of 3 claims to review.\n');
  });

  it('names the claims of a file with a syntax error, with its line, and no other', async () => {
    await writeFile(code('pricing.ts'), `${pricing}\nexport function free() { return ; ) }\n`);
    const result = await run(['check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toMatch(/ {2}Code: src\/pricing\.ts#BULK_QUANTITY: BULK_QUANTITY in src\/pricing\.ts cannot be read: line \d+: /);
    expect(result.stdout).not.toContain('src/notice.ts');
    expect(result.stdout).toContain('2 of 3 claims to review.\n');
  });

  it('names the claims of a file that is not UTF-8 any more, and no other', async () => {
    await writeFile(code('pricing.ts'), `${pricing}// d\xe9j\xe0\n`, 'latin1');
    const result = await run(['check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toMatch(/ {2}Code: src\/pricing\.ts#BULK_QUANTITY: BULK_QUANTITY in src\/pricing\.ts cannot be read: line \d+: the file is not UTF-8\. /);
    expect(result.stdout).not.toContain('src/notice.ts');
    expect(result.stdout).toContain('2 of 3 claims to review.\n');
  });

  it('says of a value made with rules that this version does not have that it cannot be compared, and not that it changed', async () => {
    // In the claims and in their records, or they would not be what these say.
    for (const folder of ['capabilities', 'changes']) {
      for (const name of await readdir(join(workspace, '.contextdoc', folder))) {
        const file = join(workspace, '.contextdoc', folder, name);
        await writeFile(file, (await readFile(file, 'utf8')).replaceAll('fingerprint: ts1:', 'fingerprint: ts9:'));
      }
    }
    const result = await run(['check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      '  Code: src/pricing.ts#BULK_QUANTITY: cannot be compared with how it was linked: it was made with rules (ts9) that this version does not have. Update ContextDoc to check it\n',
    );
    expect(result.stdout).toContain('\n  Status: not checked\n');
    expect(result.stdout).not.toContain('has changed');
    expect(result.stdout).not.toContain('Nothing to review');
  });

  it('names the claims whose file cannot be read, and still checks the others', async () => {
    // Taking the permission away does nothing on Windows or for root, so the system error is made here.
    const denied = Object.assign(new Error("EACCES: permission denied, open 'notice.ts'"), { code: 'EACCES', syscall: 'open' });
    vi.mocked(createAnchoring).mockImplementationOnce((root) => {
      const real = createAnchoring(root);
      return { ...real, resolve: (target, rules) => (target.path === 'src/notice.ts' ? Promise.reject(denied) : real.resolve(target, rules)) };
    });
    await writeFile(code('pricing.ts'), pricing.replace('= 5', '= 6'));
    const result = await run(['check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("  Code: src/notice.ts#sendNotice: EACCES: permission denied, open 'notice.ts'\n");
    expect(result.stdout).toContain('  Code: src/pricing.ts#BULK_QUANTITY: has changed since it was linked (the whole piece counts)\n');
  });

  it('says that no claim is tied to code when none is', async () => {
    await run(['init', '--store', 'empty']);
    expect(await run(['check', '--store', 'empty'])).toEqual({
      code: 0,
      stdout: 'Nothing to review: no claim is tied to code or tests yet.\n',
      stderr: '',
    });
  });

  it('names what lint names, says which claims it could not check, and exits 1', async () => {
    await writeFile(store('capabilities', 'order-pricing.yaml'), 'contextdoc: 1\n');
    const linted = await run(['lint']);
    expect(linted).toMatchObject({ code: 1, stderr: '' });
    const { code: exit, stdout, stderr } = await run(['check']);
    expect({ exit, stderr }).toEqual({ exit: 1, stderr: '' });
    expect(stdout.startsWith(linted.stdout)).toBe(true);
    expect(stdout).toContain('The claims of capabilities/order-pricing.yaml were not checked, because it cannot be read.\n');
    expect(stdout).toMatch(/\d+ problems in the store, named above\.\n$/);
    expect(stdout).not.toContain('Nothing to review');
  });
});

describe('ctxdoc note change', () => {
  const command = ['note', 'change', 'order-pricing'];
  const text = 'El descuento empieza en seis ejemplares';
  const why = 'con cinco se perdía dinero';
  const withReason = [...command, '--text', text, '--why', why];
  const marks = ['CLAUDE_CODE_CHILD_SESSION', 'CODEX_CI', 'CLAUDECODE'];
  const later = { ids: { next: () => 'chg-00000009' }, clock: { now: () => new Date('2027-01-12T23:30:00Z') } };

  beforeEach(initWithCapability);

  async function refused(args: string[], message: string, options: RunOptions = {}, hidden: string[] = []): Promise<void> {
    const before = await everyFile();
    const result = await run(args, options);
    expect(result).toMatchObject({ code: 2, stdout: '' });
    expect(result.stderr).toContain(message);
    for (const value of [text, why, ...hidden]) expect(result.stderr).not.toContain(value);
    expect(await everyFile()).toEqual(before);
  }

  it('saves only the four-field record and shows the agent with the day and the mark', async () => {
    const before = await everyFile();
    const result = await run([...withReason, '--agent', 'Claude Code'], { env: { CODEX_CI: '1' } });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('Claude Code (agent, not validated)');
    expect(result.stdout).toMatch(/\d{1,2} December 2026/);
    expect(result.stdout).toContain(text);
    expect(result.stdout).toContain(why);
    const file = store('changes', '2026-12-17-chg-00000001.yaml');
    const after = await everyFile();
    expect(after.filter(([path]) => path !== file)).toEqual(before);
    expect(after.find(([path]) => path === file)?.[1]).toBe(`contextdoc: 1
id: chg-00000001
actor:
  type: agent
  name: Claude Code
delta:
  - op: note
    kind: change
    capability: order-pricing
    recordedAt: 2026-12-17T10:00:00Z
    text: ${text}
    why: ${why}
`);
  });

  it('stores unknown as an agent name, and a missing reason as no field', async () => {
    const written = await run([...command, '--text', text, '--why-unknown', '--agent', 'unknown']);
    expect(written).toMatchObject({ code: 0, stderr: '' });
    expect(written.stdout).toContain('unknown (agent, not validated)');
    expect(written.stdout).toContain('Reason unknown');
    const show = await run(['show', 'order-pricing', '--json']);
    expect(show).toMatchObject({ code: 0, stderr: '' });
    expect(JSON.parse(show.stdout)).toMatchObject({ notes: [{ actor: { type: 'agent', name: 'unknown' } }] });
    expect(await readFile(store('changes', '2026-12-17-chg-00000001.yaml'), 'utf8')).not.toContain('why:');
  });

  it.each(marks)('refuses %s without an agent name when piped', async (mark) => {
    await refused(withReason, 'give its name with --agent <name>, or --agent unknown if nobody knows it', { env: { [mark]: '1' } });
  });

  it.each([[true, false], [false, true], [true, true]])('accepts a person with only CLAUDECODE and terminal input=%s output=%s', async (input, output) => {
    const result = await run(withReason, {
      git: { 'user.name': 'Pedro Example' },
      env: { CLAUDECODE: '1' },
      replace: { terminal: { input, columns: (stream) => stream === 'stdout' && output ? 120 : undefined, ask: () => Promise.reject(new Error('asked for an answer')) } },
    });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('Pedro Example');
    expect(result.stdout).not.toContain('not validated');
    expect(await readFile(store('changes', '2026-12-17-chg-00000001.yaml'), 'utf8')).toContain('type: human\n  name: Pedro Example');
  });

  it.each(['', '   ', '\u200b', 'agent@example.test', 'Example\nAgent'])('refuses an invalid agent name %j without falling back to the person', async (name) => {
    await refused([...withReason, '--agent', name], 'Nothing was saved', {}, name.trim() === '' ? [] : [name]);
  });

  it('marks a direction character in the name, text and reason without giving the agent the authority of a person', async () => {
    const direction = '\u202e';
    const result = await run([...command, '--text', `six${direction}copies`, '--why', `five${direction}lost`, '--agent', `Pedro${direction} Example`]);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const shown = await run(['show', 'order-pricing']);
    for (const output of [result.stdout, shown.stdout]) {
      expect(output).toContain('Pedro{U+202E} Example (agent, not validated)');
      expect(output).toContain('six{U+202E}copies');
      expect(output).toContain('five{U+202E}lost');
      expect(output).not.toContain(direction);
    }
    const stored = await readFile(store('changes', '2026-12-17-chg-00000001.yaml'), 'utf8');
    expect(stored).toContain('type: agent');
  });

  it('stores an explicitly named agent even when the name matches git', async () => {
    const result = await run([...withReason, '--agent', 'Ada Lovelace']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('Ada Lovelace (agent, not validated)');
    expect(await readFile(store('changes', '2026-12-17-chg-00000001.yaml'), 'utf8')).toContain('type: agent\n  name: Ada Lovelace');
  });

  it.each([
    [[...command, '--text', text], 'give either --why <text> or --why-unknown'],
    [[...withReason, '--why-unknown'], 'give either --why <text> or --why-unknown'],
    [[...command, '--text', '', '--why', why], '--text must not be empty'],
    [[...command, '--text', '  ', '--why', why], '--text must not be empty'],
    [[...command, '--text', text, '--why', ''], '--why must not be empty'],
    [[...command, '--text', text, '--why', '  '], '--why must not be empty'],
    [[...command, '--text', 'first\nsecond', '--why', why], 'text: has a line break'],
    [[...command, '--text', text, '--why', 'first\nsecond'], 'why: has a line break'],
    [[...withReason, '--alternative', 'other'], '--alternative'],
    [['note', 'change', 'missing', '--text', text, '--why', why], 'ctxdoc capability add'],
    [['note', 'change', '../unsafe', '--text', text, '--why', why], 'must be a kebab-case slug'],
    [[...command, '--why', why], "required option '--text <text>' not specified"],
    [['note', 'change', '--text', text, '--why', why], "missing required argument 'capability'"],
  ] as const)('refuses invalid input without changing the store: %j', async (args, message) => {
    await refused([...args], message);
    if (args[2] === 'missing') await refused([...args], 'order-pricing');
  });

  it('refuses to write when a record cannot be read', async () => {
    await mkdir(store('changes'));
    await writeFile(store('changes', '2027-01-12-chg-00000009.yaml'), '');
    await refused(withReason, 'no name, owner or answer can be stored until this is mended');
  });

  it('refuses to overwrite a note if its file id is taken', async () => {
    expect((await run(withReason)).code).toBe(0);
    await refused([...command, '--text', 'A different note', '--why', why], 'already exists. Nothing was saved: run the command again');
  });

  it('refuses a person with no author name', async () => {
    const options = { git: { 'user.name': undefined } };
    await refused(withReason, 'an agent gives its name with --agent <name>', options);
    await refused(bulkRule, 'no name to record you as the author: set git config user.name, or CONTEXTDOC_ACTOR_NAME', options);
    const legacy = await run(bulkRule, options);
    expect(legacy.stderr).not.toContain('--agent');
  });

  it.each(['--agent=Agent Example', '--why=reason', '--text=words'])('refuses %s as a consumed option, for either text or reason', async (value) => {
    const next = value.split('=')[0] ?? '';
    await refused([...command, '--text', value, '--why-unknown'], `missing a value for --text before ${next}`, {}, [value]);
    await refused([...command, '--text', 'x', '--why', value], `missing a value for --why before ${next}`, {}, [value]);
  });

  it('accepts a text and reason starting with a single hyphen', async () => {
    const result = await run([...command, '--text', '-5 %', '--why', '-3 %']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('-5 %');
    expect(result.stdout).toContain('Reason: -3 %');
  });

  it.each([
    [[...command, '--text', 'keep', 'privateword', 'anotherword', '--why-unknown'], ['keep', 'privateword', 'anotherword']],
    [[...command, '--text', text, '--why-unknown=privatevalue'], ['privatevalue']],
  ] as const)('does not repeat unquoted text or a value given to the boolean flag: %j', async (args, hidden) => {
    await refused([...args], 'put each text between quotes', {}, [...hidden]);
  });

  it('refuses an invisible-only text or reason as empty', async () => {
    await refused([...command, '--text', '\u200b', '--why-unknown'], '--text must not be empty');
    await refused([...command, '--text', text, '--why', '\u200b'], '--why must not be empty');
  });

  it.each(['Precio del pedido', 'Order-Pricing'])('lists available capabilities for a malformed id: %s', async (id) => {
    const args = ['note', 'change', id, '--text', text, '--why', why];
    await refused(args, 'Available capabilities: order-pricing. Use one of them or create one:');
    await refused(args, '\n    ctxdoc capability add --help\n');
  });

  it('explains the required reason, the length limit and the person default in the help', async () => {
    const result = await run(['note', 'change', '--help']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    for (const words of ['Use either --why or --why-unknown', '2,000 characters together', 'A person leaves --agent out']) {
      expect(result.stdout).toContain(words);
    }
  });

  it('shows only the notes belonging to the requested capability', async () => {
    expect((await run(['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.'])).code).toBe(0);
    expect((await run(withReason)).code).toBe(0);
    expect((await run(['note', 'change', 'billing', '--text', 'Invoice schedule', '--why-unknown'], { replace: later })).code).toBe(0);
    for (const [id, own, other] of [['order-pricing', text, 'Invoice schedule'], ['billing', 'Invoice schedule', text]]) {
      const { code, stdout, stderr } = await run(['show', id ?? '']);
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
      expect(stdout).toContain(own);
      expect(stdout).not.toContain(other);
    }
  });

  it('shows the local day of one stored note in two process time zones', async () => {
    const program = await buildProgram(workspace);
    expect((await run(withReason, { replace: later })).code).toBe(0);
    const before = await everyFile();
    const env = {
      ...process.env, CLAUDE_CODE_CHILD_SESSION: undefined, CODEX_CI: undefined, CLAUDECODE: undefined, CONTEXTDOC_STORE: undefined,
    };
    for (const [TZ, day] of [['UTC', '12 January'], ['Europe/Madrid', '13 January']] as const) {
      const output = execFileSync(process.execPath, [program, 'show', 'order-pricing'], {
        cwd: workspace, env: { ...env, TZ }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000,
      });
      expect(output).toContain(`Change chg-00000009, ${day} 2027 — Ada Lovelace`);
    }
    expect(await everyFile()).toEqual(before);
  });

  it('reports the mismatched capability id without telling the note author to create a duplicate', async () => {
    expect((await run(withReason)).code).toBe(0);
    const file = store('capabilities', 'order-pricing.yaml');
    const yaml = await readFile(file, 'utf8');
    await writeFile(file, yaml.replace('id: order-pricing', 'id: pricing'));
    const result = await run(['lint']);
    expect(result).toMatchObject({ code: 1, stderr: '' });
    expect(result.stdout).toContain('id pricing is not the file name order-pricing');
    expect(result.stdout).not.toContain('notes something in capability');
  });

  it('counts code points across text and reason, and reads a longer stored note', async () => {
    const long = 'é'.repeat(1999);
    expect(await run([...command, '--text', long, '--why', '🙂'])).toMatchObject({ code: 0, stderr: '' });
    await refused([...command, '--text', long, '--why', '🙂é'], '2,001 characters together, and a note can have 2,000. Nothing was saved: say it in fewer words, or note each change on its own', {}, [long]);
    const file = store('changes', '2026-12-17-chg-00000001.yaml');
    await writeFile(file, (await readFile(file, 'utf8')).replace(long, `${long}éé`));
    const shown = await run(['show', 'order-pricing']);
    expect(shown).toMatchObject({ code: 0, stderr: '' });
    expect(shown.stdout).toContain(`${long}éé`);
    expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('shows notes after claims, newest first, without changing the persisted UTC time', async () => {
    await run(bulkRule);
    const early = { ids: { next: () => 'chg-00000008' } };
    expect((await run([...withReason, '--agent', 'Claude Code'], { replace: early })).code).toBe(0);
    expect((await run([...command, '--text', 'El envío es gratis desde 30 euros', '--why-unknown'], { replace: later })).code).toBe(0);
    const before = await everyFile();
    const shown = await run(['show', 'order-pricing']);
    expect(shown).toMatchObject({ code: 0, stderr: '' });
    expect(shown.stdout).toMatch(/Claims:[\s\S]*clm-00000002[\s\S]*Notes:[\s\S]*El envío[\s\S]*El descuento/);
    expect(shown.stdout).toContain('Ada Lovelace');
    expect(shown.stdout).toContain('Reason unknown');
    expect(await everyFile()).toEqual(before);
    expect(await readFile(store('changes', '2027-01-12-chg-00000009.yaml'), 'utf8')).toContain('recordedAt: 2027-01-12T23:30:00Z');
  });

  it('checks a valid note, identifies an absent capability and accepts a note deleted by hand', async () => {
    expect((await run(withReason)).code).toBe(0);
    for (const check of ['lint', 'check']) expect(await run([check])).toMatchObject({ code: 0, stderr: '' });
    const file = store('changes', '2026-12-17-chg-00000001.yaml');
    await writeFile(file, (await readFile(file, 'utf8')).replace('capability: order-pricing', 'capability: missing'));
    for (const check of ['lint', 'check']) {
      const result = await run([check]);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain('changes/2026-12-17-chg-00000001.yaml');
      expect(result.stdout).toContain('capability missing');
    }
    await rm(file);
    for (const check of ['lint', 'check']) expect(await run([check])).toMatchObject({ code: 0, stderr: '' });
  });
});

describe.each(['change', 'decision'])('ctxdoc note %s option-like agent name', (kind) => {
  beforeEach(initWithCapability);

  it('saves an agent name that only starts like an option', async () => {
    const result = await run(['note', kind, 'order-pricing', '--text', 'New pricing', '--why-unknown', '--agent=--textual']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('--textual (agent, not validated)');
    const show = await run(['show', 'order-pricing', '--json']);
    expect(show).toMatchObject({ code: 0, stderr: '' });
    expect(JSON.parse(show.stdout)).toMatchObject({ notes: [{ kind, actor: { type: 'agent', name: '--textual' } }] });
  });
});

describe('e-mail in notes', () => {
  const address = 'ana@ejemplo.com';
  const text = 'El aviso se envía una sola vez';
  const reason = 'se quejó un cliente';
  const fields = ['the text', 'the reason', 'what was discarded'] as const;
  const note = (kind: string, value: string, why: string, ...alternatives: string[]): string[] =>
    ['note', kind, 'order-pricing', '--text', value, '--why', why, ...alternatives.flatMap((alternative) => ['--alternative', alternative])];

  beforeEach(initWithCapability);

  async function refused(args: string[], advice: string, ...hidden: string[]): Promise<void> {
    const before = await everyFile();
    const result = await run(args);
    expect(await everyFile()).toEqual(before);
    expect(result).toMatchObject({ code: 2, stdout: '' });
    expect(result.stderr).toContain(advice);
    for (const value of hidden) expect(result.stderr).not.toContain(value);
  }

  function emailIn(parts: string): string {
    return `e-mail or something that looks like one in ${parts}. A quote or backtick just before @ counts too. Nothing was saved: remove the e-mail. For other text, leave out @ or put a space before it`;
  }

  it.each([
    ['note', `se quejó ${address}`],
    ['note', `--text=${address}`, 'change', 'order-pricing'],
    ['note', `--why=${address}`, 'change', 'order-pricing'],
    ['note', `--alternative=${address}`, 'decision', 'order-pricing'],
    [`--text=${address}`, 'note', 'change', 'order-pricing'],
    [`--why=${address}`, 'note', 'change', 'order-pricing'],
    [`--alternative=${address}`, 'note', 'decision', 'order-pricing'],
    [`--text=${address}`, `--why=${address}`, 'note', 'change', 'order-pricing'],
  ])('does not echo mistyped note input: %j %j %j', async (...args) => {
    await refused(args, 'ctxdoc: put change, decision, reason or no-effect first, right after note. Nothing was saved', address);
  });

  it.each(['show', 'claim'])('keeps the existing unknown option error for %s', async (command) => {
    const option = '--text=example';
    const before = await everyFile();
    expect(await run([option, command, 'note'])).toEqual({ code: 2, stdout: '', stderr: `error: unknown option '${option}'\n` });
    expect(await everyFile()).toEqual(before);
  });

  const forms = [
    ['alone', address],
    ['in a sentence', `se quejó ${address}`],
    ['between angle brackets', `<${address}>`],
    ['with U+FEFF before @', 'ana\uFEFF@ejemplo.com'],
    ['with U+FEFF after @', 'ana@\uFEFFejemplo.com'],
    ['with U+200B before @', 'ana\u200B@ejemplo.com'],
    ['with U+200B after @', 'ana@\u200Bejemplo.com'],
    ['in capitals', 'ANA@EJEMPLO.COM'],
    ['with a wide at sign', 'ana\uFF20ejemplo.com'],
  ] as const;

  describe.each(['change', 'decision'])('note %s', (kind) => {
    it('explains in help that react@19 is refused', async () => {
      const help = await run(['note', kind, '--help']);
      expect(help).toMatchObject({ code: 0, stderr: '' });
      expect(help.stdout).toContain('Text that looks like an e-mail, such as react@19, is also refused.');
    });

    it('lets the reader fix an e-mail by removing it', async () => {
      await refused(note(kind, text, `se quejó un cliente (${address})`), emailIn(fields[1]), address);
      expect(await run(note(kind, text, reason))).toMatchObject({ code: 0, stderr: '' });
      const show = await run(['show', 'order-pricing', '--json']);
      expect(show).toMatchObject({ code: 0, stderr: '' });
      expect(JSON.parse(show.stdout)).toMatchObject({ notes: [{ kind, text, why: reason }] });
    });

    it.each([
      ['`@acme/payments`', '` @acme/payments`'],
      ['"@acme/payments"', '"acme/payments"'],
    ])('lets the reader fix the lookalike %s without losing the name', async (value, corrected) => {
      await refused(note(kind, value, reason), emailIn(fields[0]), '@acme/payments');
      expect(await run(note(kind, corrected, reason))).toMatchObject({ code: 0, stderr: '' });
      const show = await run(['show', 'order-pricing', '--json']);
      expect(show).toMatchObject({ code: 0, stderr: '' });
      expect(JSON.parse(show.stdout)).toMatchObject({ notes: [{ kind, text: corrected, why: reason }] });
    });

    it.each(forms)('refuses an e-mail %s in the text', async (_label, value) => {
      await refused(note(kind, value, reason), emailIn(fields[0]), value, address);
    });

    it.each(forms)('refuses an e-mail %s in the reason', async (_label, value) => {
      await refused(note(kind, text, value), emailIn(fields[1]), value, address);
    });

    it('refuses several parts together', async () => {
      const parts = kind === 'decision' ? 'the text, the reason and what was discarded' : 'the text and the reason';
      const alternatives = kind === 'decision' ? ['Use SMS', `Ask ${address}`] : [];
      await refused(note(kind, `Avisar a ${address}`, `se quejó ${address}`, ...alternatives), emailIn(parts), address);
    });

    it('does not repeat an e-mail left unquoted', async () => {
      await refused(['note', kind, 'order-pricing', '--text', 'Avisar', 'a', address, '--why', reason], 'put each text between quotes', address);
    });

    it.each(['react@19', 'node_modules/@acme/x', 'git@github.com:a/b'])('refuses text that looks like an e-mail: %s', async (value) => {
      await refused(note(kind, value, reason), emailIn(fields[0]), value);
    });

    it.each(['ana (arroba) ejemplo.com', 'a las 5 @ la oficina', '@acme', 'react@\u200B'])('saves text that does not look like an e-mail: %s', async (value) => {
      const result = await run(note(kind, value, reason));
      expect(result).toMatchObject({ code: 0, stderr: '' });
      expect(result.stdout).toContain(value.replace('\u200B', '{U+200B}'));
      const show = await run(['show', 'order-pricing', '--json']);
      expect(show).toMatchObject({ code: 0, stderr: '' });
      expect(JSON.parse(show.stdout)).toMatchObject({ notes: [{ kind, text: value, why: reason }] });
    });

    it('gives one refusal for 2,001 characters with an e-mail, then saves after removal', async () => {
      const prefix = 'x'.repeat(2001 - reason.length - address.length - 1);
      const value = `${prefix} ${address}`;
      await refused(note(kind, value, reason), emailIn(fields[0]), address, '2,001');
      expect(await run(note(kind, prefix, reason))).toMatchObject({ code: 0, stderr: '' });
    });

    it('gives one refusal for an e-mail with no reason, and accepts a corrected note', async () => {
      await refused(['note', kind, 'order-pricing', '--text', address], 'give either --why <text> or --why-unknown, not both. Nothing was saved', address, 'looks like');
      expect(await run(note(kind, text, reason))).toMatchObject({ code: 0, stderr: '' });
    });
  });

  describe.each([0, 1, 2])('discarded option at index %s', (index) => {
    it.each(forms)('refuses an e-mail %s', async (_label, value) => {
      const alternatives = ['Use SMS', 'Call', 'Send a letter'];
      alternatives[index] = value;
      await refused(note('decision', text, reason, ...alternatives), emailIn(fields[2]), address, value);
    });
  });

  it('keeps the longest refusal within four lines at 80 columns', async () => {
    const terminal = { input: false, columns: () => 80, ask: () => Promise.reject(new Error('asked for an answer')) };
    const result = await run(note('decision', address, address, address), { replace: { terminal } });
    expect(result).toMatchObject({ code: 2, stdout: '' });
    const lines = result.stderr.trimEnd().split('\n');
    expect(lines.length).toBeLessThanOrEqual(4);
    expect(lines.every((line) => line.length <= 80)).toBe(true);
    expect(lines.map((line) => line.trim()).join(' ')).toBe(`ctxdoc: ${emailIn('the text, the reason and what was discarded')}`);
  });

  describe('an e-mail in a stored note', () => {
    const path = () => store('changes', '2026-12-17-chg-00000001.yaml');
    const old = `se quejó ${address}`;

    beforeEach(async () => {
      expect(await run(note('change', text, reason))).toMatchObject({ code: 0, stderr: '' });
      await writeFile(path(), (await readFile(path(), 'utf8')).replace(reason, old));
    });

    it.each(['lint', 'check'])('does not report it in %s', async (command) => {
      const before = await everyFile();
      const result = await run([command]);
      expect(result).toMatchObject({ code: 0, stderr: '' });
      expect(result.stdout).not.toContain(address);
      expect(await everyFile()).toEqual(before);
    });

    it('reads it in show and show --json', async () => {
      const before = await everyFile();
      const show = await run(['show', 'order-pricing']);
      expect(show).toMatchObject({ code: 0, stderr: '' });
      expect(show.stdout).toContain(`Reason: ${old}`);
      const json = await run(['show', 'order-pricing', '--json']);
      expect(json).toMatchObject({ code: 0, stderr: '' });
      expect(JSON.parse(json.stdout)).toMatchObject({ notes: [{ text, why: old }] });
      expect(await everyFile()).toEqual(before);
    });

    it('saves another note without changing the old one', async () => {
      const before = await everyFile();
      const result = await run(note('decision', 'Avisar por otro canal', reason), { replace: { ids: { next: () => 'chg-00000002' } } });
      expect(result).toMatchObject({ code: 0, stderr: '' });
      const after = await everyFile();
      expect(after).toHaveLength(before.length + 1);
      expect(after).toEqual(expect.arrayContaining(before));
    });
  });
});

describe('ctxdoc note decision', () => {
  const command = ['note', 'decision', 'order-pricing'];
  const text = 'Los avisos van solo por correo';
  const why = 'todos los clientes tienen correo';
  const discarded = 'SMS, por el precio';
  const withReason = [...command, '--text', text, '--why', why];
  const changeFile = store.bind(undefined, 'changes', '2026-12-17-chg-00000001.yaml');

  beforeEach(initWithCapability);

  it('saves one decision record and shows the reason, rejected option, author and day', async () => {
    const before = await everyFile();
    const result = await run([...withReason, '--alternative', discarded, '--agent', 'Example Agent'], { env: { CODEX_CI: '1' } });
    expect(result).toEqual({ code: 0, stderr: '', stdout: [
      'Noted in order-pricing:',
      '- Decision chg-00000001, 17 December 2026 — Example Agent (agent, not validated)',
      '  Los avisos van solo por correo',
      '  Reason: todos los clientes tienen correo',
      '  Discarded: SMS, por el precio',
      '',
    ].join('\n') });
    expect(await readFile(changeFile(), 'utf8')).toBe([
      'contextdoc: 1',
      'id: chg-00000001',
      'actor:',
      '  type: agent',
      '  name: Example Agent',
      'delta:',
      '  - op: note',
      '    kind: decision',
      '    capability: order-pricing',
      '    recordedAt: 2026-12-17T10:00:00Z',
      '    text: Los avisos van solo por correo',
      '    why: todos los clientes tienen correo',
      '    alternatives:',
      '      - SMS, por el precio',
      '',
    ].join('\n'));
    expect((await everyFile()).filter(([file]) => file !== changeFile())).toEqual(before);
    const shown = await run(['show', 'order-pricing']);
    expect(shown).toMatchObject({ code: 0, stderr: '' });
    expect(shown.stdout).toContain(result.stdout.slice(result.stdout.indexOf('- Decision')));
  });

  it('leaves both optional fields out for a person with an unknown reason and nothing discarded', async () => {
    const result = await run([...command, '--text', text, '--why-unknown']);
    expect(result).toEqual({ code: 0, stderr: '', stdout: [
      'Noted in order-pricing:',
      '- Decision chg-00000001, 17 December 2026 — Ada Lovelace',
      '  Los avisos van solo por correo',
      '  Reason unknown',
      '',
    ].join('\n') });
    const saved = await readFile(changeFile(), 'utf8');
    expect(saved).not.toContain('why:');
    expect(saved).not.toContain('alternatives:');
  });

  it('keeps three discarded options in the order entered, including a single leading hyphen', async () => {
    const result = await run([...withReason, '--alternative', 'SMS', '--alternative', '-5 %', '--alternative', 'App']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('  Discarded: SMS\n  Discarded: -5 %\n  Discarded: App\n');
    expect(await readFile(changeFile(), 'utf8')).toContain('    alternatives:\n      - SMS\n      - -5 %\n      - App\n');
  });

  const atLimit = [...command, '--text', 'é'.repeat(1997), '--why', '🙂', '--alternative', 'a', '--alternative'];

  it('saves 2,000 code points across text, reason and two discarded options', async () => {
    const result = await run([...atLimit, 'b']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout).toContain('  Reason: 🙂\n  Discarded: a\n  Discarded: b\n');
    expect(await readFile(changeFile(), 'utf8')).toContain('    alternatives:\n      - a\n      - b\n');
  });

  it.each([
    ['missing reason', [...command, '--text', text], 'give either --why <text> or --why-unknown'],
    ['both reasons', [...withReason, '--why-unknown'], 'give either --why <text> or --why-unknown'],
    ['empty alternative', [...withReason, '--alternative', ''], '--alternative must not be empty'],
    ['spaces in alternative', [...withReason, '--alternative', '  '], '--alternative must not be empty'],
    ['invisible alternative', [...withReason, '--alternative', '\u200b'], '--alternative must not be empty'],
    ['multiline alternative', [...withReason, '--alternative', 'first\nsecond'], 'alternatives[0]: has a line break'],
    ['missing alternative value', [...withReason, '--alternative'], "option '--alternative <text>' argument missing"],
    ['consumed agent', [...withReason, '--alternative', '--agent'], 'missing a value for --alternative before --agent'],
    ['consumed reason', [...command, '--text', text, '--alternative', '--why=reason'], 'missing a value for --alternative before --why'],
    ['consumed text', [...withReason, '--alternative', '--text=words'], 'missing a value for --alternative before --text'],
    ['consumed alternative', [...withReason, '--alternative', '--alternative=SMS'], 'missing a value for --alternative before --alternative'],
    ['consumed option in a later alternative', [...withReason, '--alternative', discarded, '--alternative', '--agent=Example'], 'missing a value for --alternative before --agent'],
    ['consumed alternative in text', [...command, '--text', '--alternative=SMS', '--why', why], 'missing a value for --text before --alternative'],
    ['consumed alternative in reason', [...command, '--text', text, '--why', '--alternative=SMS'], 'missing a value for --why before --alternative'],
    ['empty later alternative', [...withReason, '--alternative', discarded, '--alternative', ''], '--alternative must not be empty'],
    ['2,001 characters', [...atLimit, 'b🙂'], '2,001 characters together, and a note can have 2,000. Nothing was saved: say it in fewer words, or note each decision on its own'],
    ['missing capability', ['note', 'decision', 'missing', ...withReason.slice(3)], 'Available capabilities: order-pricing'],
  ] as const)('refuses %s without changing the store', async (_label, args, advice) => {
    const before = await everyFile();
    const result = await run([...args]);
    expect(result).toMatchObject({ code: 2, stdout: '' });
    expect(result.stderr).toContain(advice);
    expect(result.stderr).not.toContain(text);
    expect(await everyFile()).toEqual(before);
  });

  it.each(['CODEX_CI', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDECODE'])('refuses %s without an agent name', async (mark) => {
    const before = await everyFile();
    const result = await run(withReason, { env: { [mark]: '1' } });
    expect(result).toMatchObject({ code: 2, stdout: '' });
    expect(result.stderr).toContain('give its name with --agent <name>, or --agent unknown');
    expect(await everyFile()).toEqual(before);
  });

  it('prints only fixed commands, on lines of their own at a narrow terminal width', async () => {
    const before = await everyFile();
    const terminal = { input: false, columns: () => 20, ask: () => Promise.reject(new Error('asked for an answer')) };
    const missing = await run(['note', 'decision', 'missing', ...withReason.slice(3)], { replace: { terminal } });
    expect(missing).toMatchObject({ code: 2, stdout: '' });
    expect(missing.stderr.split('\n')).toContain('    ctxdoc capability add --help');
    const malformed = await run([...withReason, '--why-unknown=privatevalue'], { replace: { terminal } });
    expect(malformed).toMatchObject({ code: 2, stdout: '' });
    expect(malformed.stderr.split('\n')).toContain('    ctxdoc note decision --help');
    expect(malformed.stderr).not.toContain('privatevalue');
    expect(await everyFile()).toEqual(before);
  });

  it('lists the new command and explains the decision options', async () => {
    const parent = await run(['note', '--help']);
    expect(parent).toMatchObject({ code: 0, stderr: '' });
    expect(parent.stdout).toContain('decision');
    const help = await run(['note', 'decision', '--help']);
    expect(help).toMatchObject({ code: 0, stderr: '' });
    for (const words of ['--alternative <text>', 'repeatable', 'Use either --why or --why-unknown', '2,000 characters together', 'A person leaves --agent out']) {
      expect(help.stdout).toContain(words);
    }
  });
});

describe.each(['change', 'decision'] as const)('note %s review corrections', (kind) => {
  const command = ['note', kind, 'order-pricing'];
  const withText = [...command, '--text', 'First text'];
  const withReason = [...withText, '--why', 'First reason'];
  const isDecision = kind === 'decision';

  beforeEach(initWithCapability);

  async function refusal(args: string[]): Promise<string> {
    const before = await everyFile();
    const result = await run(args);
    expect(await everyFile()).toEqual(before);
    expect(result).toMatchObject({ code: 2, stdout: '' });
    return result.stderr;
  }

  it('refuses a consumed option as an agent name, bare or with a value', async () => {
    const flags = ['--text', '--why', '--why-unknown', '--agent', '--help', '-h', ...(isDecision ? ['--alternative'] : [])];
    for (const flag of flags) {
      for (const value of [flag, flag + '=privatevalue']) {
        const stderr = await refusal([...withReason, '--agent', value]);
        expect(stderr).toContain('missing a value for --agent before ' + flag + '.');
        expect(stderr).not.toContain('privatevalue');
      }
    }
    expect(await refusal([...withReason, '--agent'])).toContain("option '--agent <name>' argument missing");
  });

  it.each([
    ['--text', ['--text', 'Second text']],
    ['--why', ['--why=Second reason']],
    ['--why-unknown', ['--why-unknown']],
    ['--agent', ['--agent=Second Author']],
  ] as const)('refuses repeated %s and identifies the option', async (flag, second) => {
    const first = flag === '--why-unknown' ? [...withText, flag] : flag === '--agent' ? [...withReason, flag, 'First Author'] : withReason;
    const stderr = await refusal([...first, ...second]);
    expect(stderr).toContain(flag + ' was given twice');
    expect(stderr).not.toContain('Second');
    if (isDecision) expect(stderr).toContain('Only --alternative can be repeated');
    else expect(stderr).not.toContain('--alternative');
  });

  it('puts the id problem before the creation hint and prints runnable help immediately after it', async () => {
    const stderr = await refusal(['note', kind, 'Order Pricing', ...withReason.slice(3)]);
    expect(stderr).toMatch(/^ {2}id: must be a kebab-case slug[^\n]*\nctxdoc: [^\n]*create one:\n {4}ctxdoc capability add --help\n$/);
    const help = await run(['capability', 'add', '--help']);
    expect(help).toMatchObject({ code: 0, stderr: '' });
    expect(help.stdout).toContain('--title');
  });

  it('fits help at 80 columns and does not display an empty default', async () => {
    const terminal = { input: true, columns: () => 80, ask: () => Promise.reject(new Error('asked for an answer')) };
    const help = await run(['note', kind, '--help'], { replace: { terminal } });
    expect(help).toMatchObject({ code: 0, stderr: '' });
    expect(help.stdout).toContain('\nUse either --why or --why-unknown.\n');
    expect(help.stdout.split('\n').every((line) => line.length <= 80)).toBe(true);
    expect(help.stdout).not.toContain('(default: [])');
  });
});

describe('diagnostics for unreadable change records', () => {
  const file = '2027-01-12-chg-4t7m2x9k.yaml';
  const path = `changes/${file}`;
  const short = [
    'contextdoc: 1', 'id: chg-4t7m2x9k', 'actor:', '  type: agent', '  name: Claude Code',
  ].join('\n') + '\n';
  const legacy = short + 'origin: manual\nintent: A change\ndecisions: []\nrules: []\nrefs:\n  commits: []\nfiles: []\nstatus: applied\n';
  const link = 'delta:\n  - op: link\n    claim: clm-00000001\n    recordedAt: 2027-01-12T17:41:09Z\n    anchors:\n      - target: src/pricing.ts\n        mode: file\n        fingerprint: v1:pricing\n';

  beforeEach(async () => {
    expect((await run(['init'])).code).toBe(0);
    await mkdir(store('changes'));
  });

  it('tells both checks to update for a short record with an unknown operation, not to recover or remove it', async () => {
    await writeFile(store('changes', file), short + 'delta:\n  - op: future\n');
    const before = await everyFile();
    for (const command of ['lint', 'check']) {
      const result = await run([command]);
      expect(result).toMatchObject({ code: 1, stderr: '' });
      expect(result.stdout).toContain(`${path}: has a field or an operation that this version does not know: update ContextDoc to read it\n`);
      expect(result.stdout).toContain('update ContextDoc, because a newer version wrote it. Leave the file as it is');
      expect(result.stdout).not.toMatch(/put .*back|take .*out/);
    }
    expect(await everyFile()).toEqual(before);
  });

  it('does not overlook a present but invalid value beside an unknown operation', async () => {
    await writeFile(store('changes', file), short + 'refs: null\ndelta:\n  - op: future\n');
    for (const command of ['lint', 'check']) {
      const result = await run([command]);
      expect(result).toMatchObject({ code: 1, stderr: '' });
      expect(result.stdout).toContain(`${path}: refs: Invalid input: expected object, received null\n`);
      expect(result.stdout).toContain('cannot be read as a change record: put it back from git as it was');
      expect(result.stdout).not.toContain('update ContextDoc');
    }
  });

  it.each([
    ['broken legacy record', legacy + link.replace('clm-00000001', 'wrong'), 'delta[0].claim: must be clm- and 8 characters of lowercase Crockford base32'],
    ['note with no text', short + 'delta:\n  - op: note\n    kind: change\n    capability: order-pricing\n    recordedAt: 2027-01-12T17:41:09Z\n', 'delta[0].text: Invalid input: expected string, received undefined'],
    ['legacy record with no intent', legacy.replace('intent: A change\n', '') + link, 'intent: Invalid input: expected string, received undefined'],
  ])('keeps the existing diagnostics for a %s', async (_label, yaml, problem) => {
    await writeFile(store('changes', file), yaml);
    const before = await everyFile();
    for (const command of ['lint', 'check']) {
      const expected = [
        `${path}: ${problem}`,
        `${path}: cannot be read as a change record: put it back from git as it was, or take it out of changes/ if it never was one`,
        ...(command === 'check' ? ['No claim was checked.', '2 problems in the store, named above.'] : []),
        'These files stop every command that stores a name, an owner or an answer. What to do with each one:',
        `  ${path}: the store is in no git repository, so there is nowhere to look for another version of it: no other copy of it was found, so if somebody changed it by hand, undo that change and do not delete it. If nobody did, correct what is wrong in it, and take it out of the store, in .contextdoc, only if it never was a change record.`,
        'Then run ctxdoc lint again: it can name something that this was hiding.',
      ];
      expect(await run([command])).toEqual({ code: 1, stdout: `${expected.join('\n')}\n`, stderr: '' });
    }
    expect(await everyFile()).toEqual(before);
  });
});

describe('ctxdoc show', () => {
  it('lists the capabilities with their claim counts by status', async () => {
    await initWithCapability();
    await run(['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.']);
    await run(bulkRule);
    const later = { ids: { next: (prefix: 'clm' | 'chg') => encodeId(prefix, [0, 0, 0, 0, prefix === 'clm' ? 4 : 3]) } };
    await run([...bulkRule.slice(0, 8), 'Tax after the discount.', '--source', 'pr:7'], { replace: later });

    expect(await run(['show'])).toEqual({
      code: 0,
      stdout: 'billing (no claims): Billing\norder-pricing (2 claims: 2 inferred): Order pricing\n',
      stderr: '',
    });
  });

  it('prints one capability with its claims', async () => {
    await initWithCapability();
    await run(bulkRule);

    expect((await run(['show', 'order-pricing'])).stdout).toBe(
      [
        'order-pricing: Order pricing',
        'Summary: How the price of an order is computed.',
        'Owners: Ada Example, Zoe Example',
        'Paths: src/pricing.ts',
        'Claims:',
        '- clm-00000002 [inferred, not tied] rule, both: Five or more copies of one title get 10% off that title.',
        '',
      ].join('\n'),
    );
  });

  it('prints JSON with --json', async () => {
    await initWithCapability();
    await run(bulkRule);

    const list = await run(['show', '--json']);
    expect(JSON.parse(list.stdout)).toEqual([
      {
        id: 'order-pricing',
        title: 'Order pricing',
        claims: { proposed: 0, inferred: 1, confirmed: 0, 'in-doubt': 0, 'not-checked': 0, retired: 0 },
      },
    ]);
    const one = await run(['show', 'order-pricing', '--json']);
    expect(JSON.parse(one.stdout)).toMatchObject({ id: 'order-pricing', claims: [{ id: 'clm-00000002' }] });
  });

  it('exits 2 for a capability that does not exist', async () => {
    await initWithCapability();

    expect((await run(['show', 'billing'])).code).toBe(2);
  });
});

describe('ctxdoc show --file', () => {
  const linkIds: Partial<CliEnvironment> = { ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, 9]) } };
  const bulk = 'Five or more copies of one title get 10% off that title.';

  beforeEach(async () => {
    await initWithCapability();
    await run(bulkRule);
    await mkdir(join(workspace, 'src'));
    await mkdir(join(workspace, 'test'));
    await writeFile(join(workspace, 'src', 'pricing.ts'), 'export const BULK_QUANTITY = 5;\nexport function priceOrder() {}\n');
    await writeFile(join(workspace, 'src', 'money.ts'), 'export function percentOf() {}\n');
    await writeFile(join(workspace, 'test', 'pricing.test.ts'), "it('takes 10% off', () => {});\n");
    const targets = ['src/pricing.ts#BULK_QUANTITY', 'src/money.ts#percentOf', 'src/pricing.ts'];
    const tests = ['--test', 'asserts-real:test/pricing.test.ts#takes 10% off'];
    expect((await run(['link', 'clm-00000002', ...targets, ...tests], { replace: linkIds })).code).toBe(0);
  });

  it('prints the claims that depend on a file, under their capability, with the pieces of that file', async () => {
    expect(await run(['show', '--file', 'src/pricing.ts'])).toEqual({
      code: 0,
      stdout: [
        'order-pricing: Order pricing',
        `- clm-00000002 [inferred] rule, both: ${bulk}`,
        '  - Code (whole piece): src/pricing.ts#BULK_QUANTITY',
        '  - Code (whole file): src/pricing.ts',
        '1 claim depends on src/pricing.ts.',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('prints the rules tied to the tests of a file', async () => {
    expect((await run(['show', '--file', 'test/pricing.test.ts'])).stdout).toBe(
      [
        'order-pricing: Order pricing',
        `- clm-00000002 [inferred] rule, both: ${bulk}`,
        '  - Test (asserts-real): test/pricing.test.ts#takes 10% off',
        '1 claim depends on test/pricing.test.ts.',
        '',
      ].join('\n'),
    );
  });

  it('counts the claims of every capability', async () => {
    const otherIds: Partial<CliEnvironment> = { ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, prefix === 'clm' ? 7 : 8]) } };
    await run(['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.']);
    await run(['claim', 'add', 'billing', ...bulkRule.slice(3)], { replace: otherIds });
    const lastIds: Partial<CliEnvironment> = { ids: { next: (prefix) => encodeId(prefix, [0, 0, 0, 0, 10]) } };
    expect((await run(['link', 'clm-00000007', 'src/pricing.ts#priceOrder', '--signature'], { replace: lastIds })).code).toBe(0);

    expect((await run(['show', '--file', 'src/pricing.ts'])).stdout).toBe(
      [
        'billing: Billing',
        `- clm-00000007 [inferred] rule, both: ${bulk}`,
        '  - Code (signature): src/pricing.ts#priceOrder',
        'order-pricing: Order pricing',
        `- clm-00000002 [inferred] rule, both: ${bulk}`,
        '  - Code (whole piece): src/pricing.ts#BULK_QUANTITY',
        '  - Code (whole file): src/pricing.ts',
        '2 claims depend on src/pricing.ts.',
        '',
      ].join('\n'),
    );
  });

  it.each([
    ['code', 'src/other.ts', 'export {};\n'],
    ['code that cannot be parsed', 'src/broken.ts', 'export function (\n'],
    ['a file in another language', 'notes.md', '# Notes\n'],
  ])('says that no claim depends on %s, with exit code 0', async (_, path, text) => {
    await writeFile(join(workspace, path), text);

    expect(await run(['show', '--file', path])).toEqual({ code: 0, stdout: `No claim depends on ${path}.\n`, stderr: '' });
    expect(await run(['show', '--file', path, '--json'])).toEqual({ code: 0, stdout: '[]\n', stderr: '' });
  });

  it('prints JSON with --json: the capabilities as show prints them, with only those claims and pieces', async () => {
    const [shown] = JSON.parse((await run(['show', '--file', 'src/pricing.ts', '--json'])).stdout) as [
      { claims: [{ anchors: { target: string }[] }] },
    ];
    expect(shown).toMatchObject({ id: 'order-pricing', title: 'Order pricing', claims: [{ id: 'clm-00000002', text: bulk }] });
    expect(shown.claims[0].anchors.map(({ target }) => target)).toEqual(['src/pricing.ts#BULK_QUANTITY', 'src/pricing.ts']);
    expect(shown.claims[0]).not.toHaveProperty('tests');
  });

  it('reads the path from the root of the repository, wherever it is run', async () => {
    const result = await run(['show', '--file', 'src/pricing.ts'], { cwd: join(workspace, 'src') });
    expect(result.stdout).toContain('1 claim depends on src/pricing.ts.\n');
  });

  it('refuses with the words of link a path that is not a file of the repository, and gives the path', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'contextdoc-outside-'));
    try {
      await writeFile(join(outside, 'secret.ts'), 'export function secret() {}\n');
      await symlink(outside, join(workspace, 'src', 'linked'), 'junction');
      await symlink(join(workspace, 'src', 'none'), join(workspace, 'src', 'broken'), 'junction');
      const before = await everyFile();
      const paths: [path: string, problem: string][] = [
        ['src/gone.ts', 'there is no file src/gone.ts in the repository (write its path from the root, with the same capital letters)'],
        ['src/Pricing.ts', 'there is no file src/Pricing.ts in the repository (write its path from the root, with the same capital letters)'],
        ['./src/pricing.ts', 'there is no file ./src/pricing.ts in the repository (write its path from the root, with the same capital letters)'],
        ['src', 'there is no file src in the repository (write its path from the root, with the same capital letters)'],
        ['src/pricing.ts/more.ts', 'there is no file src/pricing.ts/more.ts in the repository (write its path from the root, with the same capital letters)'],
        ['src/linked/secret.ts', 'src/linked/secret.ts leads outside the repository through a symbolic link'],
        ['src/broken/code.ts', 'src/broken/code.ts leads nowhere: a symbolic link on the way is broken or goes round in a loop'],
        ['../secret.ts', '../secret.ts: must be relative to the repository root and use forward slashes'],
        ['/secret.ts', '/secret.ts: must be relative to the repository root and use forward slashes'],
      ];
      for (const [path, problem] of paths) {
        expect(await run(['show', '--file', path]), path).toEqual({ code: 2, stdout: '', stderr: `ctxdoc: ${problem}\n` });
        expect((await run(['link', 'clm-00000002', path])).stderr, path).toBe(`ctxdoc: clm-00000002 was not linked\n  ${problem}\n`);
      }
      expect(await everyFile()).toEqual(before);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('finds the claims tied to a file by the path of a symbolic link to it', async () => {
    await symlink(join(workspace, 'src'), join(workspace, 'code'), 'junction');

    const result = await run(['show', '--file', 'code/money.ts']);
    expect(result.stdout).toContain('  - Code (whole piece): src/money.ts#percentOf\n1 claim depends on code/money.ts.\n');
  });

  it('writes nothing', async () => {
    const before = await everyFile();
    for (const path of ['src/pricing.ts', 'test/pricing.test.ts', 'src/gone.ts']) await run(['show', '--file', path]);
    expect(await everyFile()).toEqual(before);
  });

  it('exits 2 for a store that cannot be read, and gives no part of the answer', async () => {
    await writeFile(store('capabilities', 'returns.yaml'), 'contextdoc: 1\n');
    const result = await run(['show', '--file', 'src/pricing.ts']);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^ctxdoc: capabilities\/returns\.yaml cannot be read\n/);
  });

  it('says that the repository cannot be read, and not that ContextDoc has a bug', async () => {
    const result = await run(['show', '--file', 'src/pricing.ts'], { git: { root: join(workspace, 'gone') } });
    expect(result.code).toBe(2);
    expect(result.stderr).toBe('ctxdoc: ENOENT: no such file or directory, realpath the root of the repository\n');
  });

  it('takes a capability or a file, and not both', async () => {
    expect(await run(['show', 'order-pricing', '--file', 'src/pricing.ts'])).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: give a capability or --file <path>, not both\n',
    });
  });
});

describe('ctxdoc render', () => {
  it('writes the two views of every capability, or of one', async () => {
    await initWithCapability();
    await run(['capability', 'add', 'billing', '--title', 'Billing', '--summary', 'Invoices.']);
    await run(bulkRule);

    const one = await run(['render', 'order-pricing']);
    expect(one).toEqual({
      code: 0,
      stdout: 'Wrote views/order-pricing.product.md\nWrote views/order-pricing.technical.md\n',
      stderr: '',
    });
    expect(await readdir(store('views'))).toEqual(['order-pricing.product.md', 'order-pricing.technical.md']);
    expect(await readFile(store('views', 'order-pricing.technical.md'), 'utf8')).toContain('ticket: SHOP-12');

    const all = await run(['render']);
    expect(all.stdout.split('\n').filter(Boolean)).toHaveLength(4);
    expect(await readdir(store('views'))).toHaveLength(4);
  });
});

describe('ctxdoc lint', () => {
  it('exits 0 with nothing to say on a store the commands wrote', async () => {
    await initWithCapability();
    await run(bulkRule);

    expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('exits 1 and prints one problem per line as <file>: <problem>', async () => {
    await initWithCapability();
    await run(bulkRule);
    await rm(store('changes'), { recursive: true });
    await writeFile(store('capabilities', 'billing.yaml'), 'contextdoc: 1\nid: invoices\n');

    expect(await run(['lint'])).toEqual({
      code: 1,
      stdout: [
        'capabilities/billing.yaml: title: Invalid input: expected string, received undefined',
        'capabilities/billing.yaml: summary: Invalid input: expected string, received undefined',
        'capabilities/billing.yaml: owners: Invalid input: expected array, received undefined',
        'capabilities/billing.yaml: paths: Invalid input: expected array, received undefined',
        'capabilities/billing.yaml: claims: Invalid input: expected array, received undefined',
        'capabilities/billing.yaml: cannot be read as a capability: correct that, or put it back from git as it was, or take it out of capabilities/ if it never was one',
        'capabilities/order-pricing.yaml: claim clm-00000002 refers to change chg-00000001, which has no change record: put back changes/2026-12-17-chg-00000001.yaml, for example from git. If nobody has that record, ctxdoc check says what to do',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('exits 1 and prints the file and the line of a YAML syntax error, and still checks the other files', async () => {
    await initWithCapability();
    await run(bulkRule);
    await rm(store('changes'), { recursive: true });
    await writeFile(store('capabilities', 'billing.yaml'), 'contextdoc: 1\nid: *missing\n');

    expect(await run(['lint'])).toEqual({
      code: 1,
      stdout: [
        'capabilities/billing.yaml: line 2: Unresolved alias (the anchor must be set before the alias): missing',
        'capabilities/billing.yaml: cannot be read as a capability: correct that, or put it back from git as it was, or take it out of capabilities/ if it never was one',
        'capabilities/order-pricing.yaml: claim clm-00000002 refers to change chg-00000001, which has no change record: put back changes/2026-12-17-chg-00000001.yaml, for example from git. If nobody has that record, ctxdoc check says what to do',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('prints the problems as JSON with --json', async () => {
    await initWithCapability();
    await writeFile(store('contextdoc.yaml'), 'contextdoc: 1\nproject: x\nowner: ada\n');
    const result = await run(['lint', '--json']);

    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual([
      { file: 'contextdoc.yaml', problem: 'owner: unknown key' },
      { file: 'contextdoc.yaml', problem: 'cannot be read as the settings of the store: correct that, or put it back from git as it was' },
    ]);
  });

  // Windows has no such permission, and root needs none.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says what to do when contextdoc.yaml cannot be opened, as check does, which is refused', async () => {
    await initWithCapability();
    await chmod(store('contextdoc.yaml'), 0o000);
    const problem = 'cannot be opened: there is no permission to read it. Give that permission back';

    expect(await run(['lint'])).toEqual({ code: 1, stdout: `contextdoc.yaml: ${problem}\n`, stderr: '' });
    expect(await run(['check'])).toEqual({ code: 2, stdout: '', stderr: `ctxdoc: contextdoc.yaml cannot be read\n  ${problem}\n` });
  });
});

describe('something in capabilities/ that looks like a capability and is not read', () => {
  const refused = (problem: string): Run => ({
    code: 2,
    stdout: '',
    stderr: `ctxdoc: the store cannot be read: part of capabilities/ would be left out\n  ${problem}\n`,
  });
  const reading = [['show'], ['show', '--json'], ['show', 'order-pricing'], ['show', '--file', 'src/pricing.ts'], ['render'], ['render', 'order-pricing']];
  const addAgain = ['capability', 'add', 'order-pricing', '--title', 'T', '--summary', 'S.'];
  const writing = [bulkRule, addAgain, ['link', 'clm-00000002', 'src/pricing.ts#priceOrder']];

  beforeEach(async () => {
    await initWithCapability();
    expect((await run(bulkRule)).code).toBe(0);
    await mkdir(join(workspace, 'src'));
    await writeFile(join(workspace, 'src', 'pricing.ts'), 'export function priceOrder() {}\n');
  });

  it('is named by every command, with exit code 2 but for check and lint, which go on, and nothing is written', async () => {
    await rename(store('capabilities', 'order-pricing.yaml'), store('capabilities', 'order-pricing.yml'));
    const before = await everyFile();

    for (const command of [...reading, ...writing]) {
      expect(await run(command), command.join(' ')).toEqual(
        refused('capabilities/order-pricing.yml: must end in .yaml, in lower case'),
      );
    }
    const line = 'capabilities/order-pricing.yml: must be called order-pricing.yaml\n';
    expect(await run(['lint'])).toEqual({ code: 1, stdout: line, stderr: '' });
    expect(await run(['check'])).toEqual({ code: 1, stdout: `${line}No claim was checked.\n1 problem in the store, named above.\n`, stderr: '' });
    expect(await everyFile()).toEqual(before);
  });

  it('is never replaced when it is a symbolic link', async () => {
    const real = join(workspace, 'order-pricing.yaml');
    const link = store('capabilities', 'order-pricing.yaml');
    await rename(link, real);
    await symlink(real, link, 'file');
    const before = [await readFile(real, 'utf8'), await everyFile()];

    for (const command of [...reading, ...writing]) {
      expect(await run(command), command.join(' ')).toEqual(
        refused('capabilities/order-pricing.yaml: is a symbolic link; put the file itself in its place'),
      );
    }
    for (const command of ['lint', 'check']) {
      const result = await run([command]);
      expect(result).toMatchObject({ code: 1, stderr: '' });
      expect(result.stdout).toContain('capabilities/order-pricing.yaml: is a symbolic link; put the file itself in its place\n');
    }
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect([await readFile(real, 'utf8'), await everyFile()]).toEqual(before);
  });
});

describe('a .contextdoc that cannot be used, in a folder whose parent has a store', () => {
  const inner = (): string => join(workspace, 'inner');
  const here = (): string => join(inner(), '.contextdoc');
  const noPermissions = process.platform === 'win32' || process.getuid?.() === 0;

  beforeEach(async () => {
    await initWithCapability();
    expect((await run(bulkRule)).code).toBe(0);
    await mkdir(inner());
  });

  const commands = [
    ['init'], ['check'], ['lint'], ['lint', '--json'], ['show'], ['show', 'order-pricing'], ['show', '--file', 'src/pricing.ts'],
    ['render'], bulkRule, ['capability', 'add', 'billing', '--title', 'T', '--summary', 'S.'], ['link', 'clm-00000002', 'src/pricing.ts'],
  ];

  async function expectRefused(message: string, todo: string): Promise<void> {
    const before = await everyFile();
    const refusal = (shown: string): Run => ({
      code: 2,
      stdout: '',
      stderr: `ctxdoc: the store cannot be read: ${message.replace('<it>', shown)}\n  ${shown}: ${todo}\n`,
    });
    for (const command of commands) {
      expect(await run(command, { cwd: inner() }), command.join(' ')).toEqual(refusal('.contextdoc'));
      expect(await run([...command, '--store', 'inner/.contextdoc']), `${command.join(' ')} --store`).toEqual(refusal('inner/.contextdoc'));
      if (command[0] === 'init') continue;
      expect(await run(command, { env: { CONTEXTDOC_STORE: here() } }), `${command.join(' ')} by the variable`).toEqual(refusal('inner/.contextdoc'));
    }
    expect(await everyFile()).toEqual(before);
    expect(await readdir(inner())).toEqual(['.contextdoc']);
    expect((await readdir(workspace)).sort()).toEqual(['.contextdoc', 'inner']);
  }

  it('is refused by every command when it is a link that leads nowhere', async () => {
    await symlink(join(workspace, 'gone'), here(), 'junction');
    await expectRefused('<it>/ is a symbolic link that leads nowhere', 'put back the folder it leads to, or put the folder itself in its place');
  });

  it('is refused by every command when it is a link in a loop', async () => {
    await symlink(here(), here(), 'junction');
    await expectRefused('<it>/ is a symbolic link in a loop, so it leads nowhere', 'make it lead to the folder, or put the folder itself in its place');
  });

  it('is refused by every command when it is a file', async () => {
    await writeFile(here(), 'x\n');
    await expectRefused('<it> is not a folder', 'take it out of there, or put the folder of the store in its place');
  });

  it.skipIf(noPermissions).each([
    ['read', 'none at all', 0o000],
    ['read', 'only to enter', 0o300],
    ['enter', 'only to read', 0o600],
  ])('is refused by every command when there is no permission to %s it: %s', async (what, _given, mode) => {
    await mkdir(here());
    await chmod(here(), mode);
    try {
      await expectRefused(`there is no permission to ${what} <it>/`, 'give that permission back');
    } finally {
      await chmod(here(), 0o700);
    }
  });

  it('is used when it is a link to a store', async () => {
    await run(['init', '--store', 'other']);
    await symlink(join(workspace, 'other'), here(), 'junction');
    expect(await run(['show'], { cwd: inner() })).toEqual({ code: 0, stdout: 'No capabilities yet.\n', stderr: '' });
  });
});

describe('a store that cannot be read whole', () => {
  beforeEach(async () => {
    await initWithCapability();
    expect((await run(bulkRule)).code).toBe(0);
    await mkdir(join(workspace, 'src'));
    await writeFile(join(workspace, 'src', 'pricing.ts'), 'export function priceOrder() {}\n');
    const later = { ids: { next: (prefix: 'clm' | 'chg') => encodeId(prefix, [0, 0, 0, 0, 9]) } };
    expect((await run(['link', 'clm-00000002', 'src/pricing.ts#priceOrder'], { replace: later })).code).toBe(0);
  });

  it('is refused by every command when capabilities/ is a link that leads nowhere, and nothing is written', async () => {
    await rename(store('capabilities'), join(workspace, 'moved'));
    await symlink(join(workspace, 'gone'), store('capabilities'), 'junction');
    const before = await everyFile();

    for (const command of [
      ['check'], ['lint'], ['lint', '--json'], ['show'], ['show', 'order-pricing'], ['show', '--file', 'src/pricing.ts'], ['render'],
      bulkRule, ['capability', 'add', 'billing', '--title', 'T', '--summary', 'S.'], ['link', 'clm-00000002', 'src/pricing.ts'],
    ]) {
      expect(await run(command), command.join(' ')).toEqual({
        code: 2,
        stdout: '',
        stderr: [
          'ctxdoc: the store cannot be read: capabilities/ is a symbolic link that leads nowhere',
          '  capabilities: put back the folder it leads to, or put the folder itself in its place',
          '',
        ].join('\n'),
      });
    }
    expect((await lstat(store('capabilities'))).isSymbolicLink()).toBe(true);
    expect(await everyFile()).toEqual(before);
    expect(await readdir(workspace)).not.toContain('gone');
  });

  it.each([
    ['a link that leads nowhere', 'views/ is a symbolic link that leads nowhere', 'views: put back the folder it leads to, or put the folder itself in its place'],
    ['a file', 'views is not a folder', 'views: take it out of there, and put the folder back in its place, for example from git'],
  ])('is refused by check and lint when views/ is %s, as by render', async (what, said, todo) => {
    await rm(store('views'), { recursive: true, force: true });
    if (what === 'a file') await writeFile(store('views'), 'x\n');
    else await symlink(join(workspace, 'gone'), store('views'), 'junction');
    for (const command of [['check'], ['lint'], ['lint', '--json'], ['render']]) {
      expect(await run(command), command.join(' ')).toEqual({ code: 2, stdout: '', stderr: `ctxdoc: the store cannot be read: ${said}\n  ${todo}\n` });
    }
  });

  // Latin-1 has one byte for that letter, which is not UTF-8. Read as text, it would be saved as another character.
  const withLatinByte = async (path: string): Promise<Buffer> => {
    const bytes = Buffer.from((await readFile(path, 'utf8')).replace('copies', 'c\u00f3pies'), 'latin1');
    await writeFile(path, bytes);
    return bytes;
  };
  const later = { ids: { next: (prefix: 'clm' | 'chg') => encodeId(prefix, [0, 0, 0, 0, 20]) } };
  const linkFile = ['link', 'clm-00000002', 'src/pricing.ts'];
  const addBilling = ['capability', 'add', 'billing', '--title', 'T', '--summary', 'S.'];

  it('has a capability that is not UTF-8 left as it is, and refuses what would write it or leave it out', async () => {
    const path = store('capabilities', 'order-pricing.yaml');
    const bytes = await withLatinByte(path);
    for (const command of [bulkRule, linkFile, ['render']]) {
      const { code, stderr } = await run(command, { replace: later });
      expect({ code, stderr }, command[0]).toMatchObject({ code: 2, stderr: expect.stringMatching(/^ctxdoc: capabilities\/order-pricing\.yaml cannot be read\n {2}line \d+: the file is not UTF-8; /) as string });
    }
    expect(await readdir(store('changes'))).toHaveLength(2);
    expect((await run(addBilling)).code).toBe(0);
    expect(await readFile(path)).toEqual(bytes);
  });

  it('has a change record that is not UTF-8 left as it is, and stops only what stores a name, an owner or an answer', async () => {
    const path = store('changes', '2026-12-17-chg-00000001.yaml');
    const bytes = await withLatinByte(path);
    const before = await everyFile();
    for (const command of [bulkRule, linkFile, [...addBilling, '--owner', 'Ada Example']]) {
      const { code, stderr } = await run(command, { replace: later });
      expect({ code, stderr }, command[0]).toMatchObject({
        code: 2,
        stderr: expect.stringMatching(/^ctxdoc: no name, owner or answer can be stored until this is mended\. Nothing was saved\n {2}changes\/2026-12-17-chg-00000001\.yaml: line \d+: the file is not UTF-8; /) as string,
      });
    }
    expect(await everyFile()).toEqual(before);
    for (const command of [addBilling, ['render']]) expect(await run(command, { replace: later }), command[0]).toMatchObject({ code: 0, stderr: '' });
    expect(await readFile(path)).toEqual(bytes);
  });

  it('is named by check and lint, which go on, when a change record ends in .yml, until it has its name back', async () => {
    const record = store('changes', '2026-12-17-chg-00000001.yaml');
    const misnamed = store('changes', '2026-12-17-chg-00000001.yml');
    await rename(record, misnamed);
    const before = await everyFile();

    const [file, problem] = ['changes/2026-12-17-chg-00000001.yml', 'must be called 2026-12-17-chg-00000001.yaml'];
    expect(await run(['check'])).toEqual({
      code: 1,
      stdout: `${file}: ${problem}\n1 claim checked, and no code or test of it has changed.\n1 problem in the store, named above.\n`,
      stderr: '',
    });
    expect(await run(['lint'])).toEqual({ code: 1, stdout: `${file}: ${problem}\n`, stderr: '' });
    expect(JSON.parse((await run(['lint', '--json'])).stdout)).toEqual([{ file, problem }]);
    expect(await everyFile()).toEqual(before);

    await rename(misnamed, record);
    expect(await run(['check'])).toEqual({ code: 0, stdout: 'Nothing to review: 1 claim checked.\n', stderr: '' });
  });
});

describe('a new project, with no capabilities yet', () => {
  it('passes check and lint', async () => {
    expect((await run(['init'])).code).toBe(0);
    expect(await readdir(store())).toEqual(['contextdoc.yaml']);

    expect(await run(['check'])).toEqual({
      code: 0,
      stdout: 'Nothing to review: no claim is tied to code or tests yet.\n',
      stderr: '',
    });
    expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
  });
});

describe('an invalid capability id', () => {
  const refused = (problem: string): Run => ({
    code: 2,
    stdout: '',
    stderr: `ctxdoc: the capability is not valid\n  id: ${problem}\n`,
  });
  const commandsWith = (id: string): string[][] => [
    ['capability', 'add', id, '--title', 'T', '--summary', 'S.'],
    ['claim', 'add', id, ...bulkRule.slice(3)],
    ['show', id],
    ['render', id],
  ];

  it.each(['../escape', 'Order_Pricing'])('gets the same message from every command: %s', async (id) => {
    await initWithCapability();

    for (const command of commandsWith(id)) {
      expect(await run(command)).toEqual(refused('must be a kebab-case slug of at most 64 characters'));
    }
    expect(await readdir(store())).toEqual(['capabilities', 'contextdoc.yaml']);
  });

  it('gets that message too when it is a name Windows reserves', async () => {
    await initWithCapability();

    for (const command of commandsWith('con')) {
      expect(await run(command)).toEqual(refused('must not be a name Windows reserves for a device'));
    }
    expect(await readdir(store('capabilities'))).toEqual(['order-pricing.yaml']);
  });
});

describe('an unexpected error', () => {
  it('is reported as a bug in ContextDoc, with exit code 70', async () => {
    await initWithCapability();
    const result = await run(bulkRule, {
      replace: {
        clock: {
          now: () => {
            throw new TypeError('the clock is broken');
          },
        },
      },
    });

    expect(result.code).toBe(70);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(
      /^ctxdoc: unexpected error\. This is a bug in ContextDoc, not in your store or in how you called it\.\nTypeError: the clock is broken\n/,
    );
  });

  it('is a bug too when it is a system error that does not come from the store', async () => {
    await initWithCapability();
    const elsewhere = Object.assign(new Error('EACCES: permission denied, open /dev/random'), {
      code: 'EACCES',
      syscall: 'open',
    });
    const result = await run(bulkRule, {
      replace: {
        ids: {
          next: () => {
            throw elsewhere;
          },
        },
      },
    });

    expect(result.code).toBe(70);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('This is a bug in ContextDoc');
    expect(result.stderr).toContain('EACCES: permission denied, open /dev/random');
  });

  it('is not what a store that cannot be read or written gives: that is still exit code 2', async () => {
    await initWithCapability();
    await writeFile(store('changes'), 'a file where the folder should be\n');
    const written = await run(bulkRule);
    expect(written.code).toBe(2);
    expect(written.stdout).toBe('');
    expect(written.stderr).toMatch(/^ctxdoc: the store cannot be read: changes is not a folder\n/);

    await mkdir(join(workspace, 'other', 'contextdoc.yaml'), { recursive: true });
    const read = await run(['init', '--store', 'other']);
    expect(read.code).toBe(2);
    expect(read.stdout).toBe('');
    expect(read.stderr).toMatch(/^ctxdoc: EISDIR: .+\n$/);

    await rm(store('capabilities'), { recursive: true });
    await writeFile(store('capabilities'), 'a file where the folder should be\n');
    for (const command of [['show'], ['lint'], ['render']]) {
      const listed = await run(command);
      expect(listed.code).toBe(2);
      expect(listed.stdout).toBe('');
      expect(listed.stderr).toMatch(/^ctxdoc: the store cannot be read: capabilities is not a folder\n/);
    }
  });
});

describe('exit codes and usage', () => {
  it('names an unknown command that starts with @', async () => {
    expect(await run(['@types/node'])).toEqual({
      code: 2,
      stdout: '',
      stderr: "error: unknown command '@types/node'\n",
    });
  });

  it('exits 2 for an unknown command, an unknown option or a missing argument', async () => {
    await initWithCapability();

    expect((await run(['publish'])).code).toBe(2);
    expect((await run(['show', '--yaml'])).code).toBe(2);
    expect((await run(['capability', 'add'])).code).toBe(2);
  });

  it('has confirm on its own, and not under claim', async () => {
    await initWithCapability();
    const result = await run(['claim', 'confirm', 'clm-00000002']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("unknown command 'confirm'");
  });

  it('prints help and exits 0 with --help', async () => {
    const result = await run(['--help']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Usage: ctxdoc');
    for (const command of ['init', 'people', 'capability', 'claim', 'link', 'confirm', 'check', 'show', 'render', 'lint']) {
      expect(result.stdout).toMatch(new RegExp(`^  ${command}\\b`, 'm'));
    }
  });

  it('exits 2 and prints help when no command is given', async () => {
    const result = await run([]);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Usage: ctxdoc');
  });
});
