import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeSampleStore } from '../scripts/sample-store.js';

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
