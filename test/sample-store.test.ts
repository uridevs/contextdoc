import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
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

describe('fixtures/sample-store', () => {
  it('is what the commands write, byte for byte', async () => {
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

  it('holds the order-pricing capability with its three rules and both views', async () => {
    expect(await filesUnder(committed)).toEqual([
      'capabilities/order-pricing.yaml',
      'changes/2026-12-17-chg-00000001.yaml',
      'changes/2026-12-17-chg-00000003.yaml',
      'changes/2026-12-17-chg-00000005.yaml',
      'contextdoc.yaml',
      'views/order-pricing.product.md',
      'views/order-pricing.technical.md',
    ]);
    const capability = await readFile(join(committed, 'capabilities', 'order-pricing.yaml'), 'utf8');
    expect(capability.match(/^ {4}kind: rule$/gm)).toHaveLength(3);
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

  it('replaces the old store whole, and leaves no temporary folder, when it finishes', async () => {
    await replaceSampleStore(folder);

    expect(await readdir(scratch)).toEqual(['sample-store']);
    expect(await filesUnder(folder)).toEqual(await filesUnder(committed));
  });

  it('creates the store when there was none', async () => {
    await rm(folder, { recursive: true });
    await replaceSampleStore(folder);

    expect(await filesUnder(folder)).toEqual(await filesUnder(committed));
  });
});
