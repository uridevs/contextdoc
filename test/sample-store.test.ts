import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { Capability } from '@contextdoc/core';
import { runCli } from 'contextdoc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replaceSampleStore, writeSampleStore } from '../scripts/sample-store.js';

const repository = join(import.meta.dirname, '..');
const committed = join(repository, 'fixtures', 'sample-store');

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'contextdoc-sample-store-'));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

/** Runs a command that only reads the store of the repository. */
async function ctxdoc(...command: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const notUsed = (): never => {
    throw new Error('only the root of the repository is needed to read the store');
  };
  let stdout = '';
  let stderr = '';
  const code = await runCli([...command, '--store', committed], {
    cwd: repository,
    env: {},
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    clock: { now: notUsed },
    ids: { next: notUsed },
    git: { config: notUsed, head: notUsed, root: () => Promise.resolve(repository), history: notUsed, past: { versionsOf: notUsed, now: notUsed } },
  });
  return { code, stdout, stderr };
}

interface Rule {
  capability: string;
  tests: string[];
}

/** The rules of the table in fixtures/sample-app/README.md, each with its tests as "<strength>:<path>#<title>". */
async function rulesOfTheTable(): Promise<Rule[]> {
  const readme = await readFile(join(repository, 'fixtures', 'sample-app', 'README.md'), 'utf8');
  let capability = '';
  let path = '';
  const rules: Rule[] = [];
  for (const line of readme.split(/\r?\n/).filter((text) => /^\| (?!Capability )/.test(text))) {
    const [title = '', , , tests = '', strength = ''] = line.split('|').slice(1).map((cell) => cell.trim());
    // A row that does not name its capability, or the file of its tests, has those of the row above.
    capability = title === '' ? capability : title;
    path = /`(test\/[^`]+)`/.exec(tests)?.[1] ?? path;
    const titles = [...tests.matchAll(/\*([^*]+)\*/g)].map((match) => match[1] ?? '');
    rules.push({
      capability,
      tests: titles.map((test) => `${strength.replaceAll('`', '')}:fixtures/sample-app/${path}#${test}`),
    });
  }
  return rules;
}

describe('fixtures/sample-store', () => {
  it('is what the commands write, byte for byte', { timeout: 30_000 }, async () => {
    const regenerated = join(scratch, 'sample-store');
    await writeSampleStore(regenerated);

    const files = await filesUnder(committed);
    expect(await filesUnder(regenerated)).toEqual(files);
    for (const file of files) {
      const expected = await readFile(join(committed, file));
      const actual = await readFile(join(regenerated, file));
      expect({ file, bytes: actual.toString('hex') }).toEqual({ file, bytes: expected.toString('hex') });
    }
  });

  it('holds the three capabilities of the sample app, each with its two views', async () => {
    const files = await filesUnder(committed);
    expect(files.filter((file) => !file.startsWith('changes/'))).toEqual([
      'capabilities/customer-notice.yaml',
      'capabilities/order-placement.yaml',
      'capabilities/order-pricing.yaml',
      'contextdoc.yaml',
      'views/customer-notice.product.md',
      'views/customer-notice.technical.md',
      'views/order-placement.product.md',
      'views/order-placement.technical.md',
      'views/order-pricing.product.md',
      'views/order-pricing.technical.md',
    ]);
  });

  it('ties the nine rules to code, and to the tests of the table of the sample app with their strength', async () => {
    const rules: Rule[] = [];
    for (const id of ['order-pricing', 'order-placement', 'customer-notice']) {
      const { stdout, stderr } = await ctxdoc('show', id, '--json');
      expect(stderr).toBe('');
      const { title, claims } = JSON.parse(stdout) as Capability;
      for (const { kind, text, anchors, tests = [] } of claims) {
        expect({ text, kind, tiedToCode: anchors.length > 0 }).toEqual({ text, kind: 'rule', tiedToCode: true });
        rules.push({ capability: title, tests: tests.map(({ strength, target }) => `${String(strength)}:${target}`) });
      }
    }

    const table = await rulesOfTheTable();
    expect(rules).toEqual(table);
    // So that a table that is read wrong, or loses a row, is not taken for a good one.
    expect(table.map(({ tests }) => tests.length)).toEqual([4, 1, 1, 1, 1, 1, 1, 0, 1]);
  });

  it('has nothing to review', { timeout: 30_000 }, async () => {
    expect(await ctxdoc('check')).toEqual({ code: 0, stdout: 'Nothing to review: 9 claims checked.\n', stderr: '' });
  });
});

describe('regenerating the sample store', () => {
  let folder: string;

  beforeEach(async () => {
    folder = join(scratch, 'sample-store');
    await mkdir(folder);
    await writeFile(join(folder, 'old.yaml'), 'old\n');
  });

  it('leaves the old store whole, and no temporary folder, when it does not finish', async () => {
    const seen: string[][] = [];
    const interrupted = async (target: string): Promise<void> => {
      await mkdir(target);
      await writeFile(join(target, 'half.yaml'), 'half\n');
      seen.push(await readdir(folder));
      throw new Error('ctxdoc lint exited 1');
    };

    await expect(replaceSampleStore(folder, interrupted)).rejects.toThrow('ctxdoc lint exited 1');
    expect(seen).toEqual([['old.yaml']]);
    expect(await readdir(scratch)).toEqual(['sample-store']);
    expect(await readFile(join(folder, 'old.yaml'), 'utf8')).toBe('old\n');
  });

  it('replaces the old store whole, and leaves no temporary folder, when it finishes', { timeout: 30_000 }, async () => {
    await replaceSampleStore(folder);

    expect(await readdir(scratch)).toEqual(['sample-store']);
    expect(await filesUnder(folder)).toEqual(await filesUnder(committed));
  });

  it('creates the store when there was none', { timeout: 30_000 }, async () => {
    await rm(folder, { recursive: true });
    await replaceSampleStore(folder);

    expect(await filesUnder(folder)).toEqual(await filesUnder(committed));
  });
});
