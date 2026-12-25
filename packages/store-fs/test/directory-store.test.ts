import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeContract } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDirectoryStore } from '../src/index.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'contextdoc-store-fs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('directory store: the store contract', () => {
  for (const { name, run } of storeContract) {
    it(name, async () => {
      await run(createDirectoryStore(root));
    });
  }
});

describe('directory store', () => {
  it('maps kinds to the layout of docs/architecture.md', async () => {
    const store = createDirectoryStore(root);
    await store.write('settings', 'contextdoc', 'settings\n');
    await store.write('capability', 'order-pricing', 'capability\n');
    await store.write('change', '2026-12-17-chg-0000000a', 'change\n');
    await store.write('view', 'order-pricing.product', 'view\n');

    expect(await readFile(join(root, 'contextdoc.yaml'), 'utf8')).toBe('settings\n');
    expect(await readFile(join(root, 'capabilities', 'order-pricing.yaml'), 'utf8')).toBe('capability\n');
    expect(await readFile(join(root, 'changes', '2026-12-17-chg-0000000a.yaml'), 'utf8')).toBe('change\n');
    expect(await readFile(join(root, 'views', 'order-pricing.product.md'), 'utf8')).toBe('view\n');
  });

  it('writes the bytes it is given, LF included, on every operating system', async () => {
    await createDirectoryStore(root).write('capability', 'order-pricing', 'a\nb\n');

    expect([...(await readFile(join(root, 'capabilities', 'order-pricing.yaml')))]).toEqual([97, 10, 98, 10]);
  });

  it('creates the store directory on the first write', async () => {
    const nested = join(root, 'not', 'there', '.contextdoc');
    const store = createDirectoryStore(nested);

    expect(await store.list('capability')).toEqual([]);
    await store.write('capability', 'order-pricing', 'x\n');
    expect(await readFile(join(nested, 'capabilities', 'order-pricing.yaml'), 'utf8')).toBe('x\n');
  });

  it('leaves the old file when a write is interrupted, and no temporary file', async () => {
    await createDirectoryStore(root).write('capability', 'order-pricing', 'old\n');
    const interrupted = createDirectoryStore(root, {
      rename: () => Promise.reject(new Error('power cut')),
    });

    await expect(interrupted.write('capability', 'order-pricing', 'new\n')).rejects.toThrow('power cut');
    expect(await readFile(join(root, 'capabilities', 'order-pricing.yaml'), 'utf8')).toBe('old\n');
    expect(await readdir(join(root, 'capabilities'))).toEqual(['order-pricing.yaml']);
  });

  it('says why the write failed even when the temporary file cannot be removed', async () => {
    await createDirectoryStore(root).write('capability', 'order-pricing', 'old\n');
    const interrupted = createDirectoryStore(root, {
      rename: () => Promise.reject(new Error('power cut')),
      remove: () => Promise.reject(new Error('the file is in use')),
    });

    await expect(interrupted.write('capability', 'order-pricing', 'new\n')).rejects.toThrow('power cut');
    expect(await readFile(join(root, 'capabilities', 'order-pricing.yaml'), 'utf8')).toBe('old\n');
    expect(await interrupted.list('capability')).toEqual(['order-pricing']);
  });

  it('lists only the documents of a kind, not other files or folders', async () => {
    await mkdir(join(root, 'capabilities', 'drafts'), { recursive: true });
    await writeFile(join(root, 'capabilities', 'order-pricing.yaml'), 'x\n');
    await writeFile(join(root, 'capabilities', 'notes.txt'), 'x\n');
    await writeFile(join(root, 'capabilities', '.order-pricing.yaml.1234.tmp'), 'x\n');
    await writeFile(join(root, 'capabilities', 'bad..name.yaml'), 'x\n');
    await writeFile(join(root, 'other.yaml'), 'x\n');

    const store = createDirectoryStore(root);

    expect(await store.list('capability')).toEqual(['order-pricing']);
    expect(await store.list('settings')).toEqual([]);
  });
});
