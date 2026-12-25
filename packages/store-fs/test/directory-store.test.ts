import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandError } from '@contextdoc/core';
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
    await writeFile(join(root, 'other.yaml'), 'x\n');

    const store = createDirectoryStore(root);

    expect(await store.list('capability')).toEqual(['order-pricing']);
    expect(await store.list('settings')).toEqual([]);
  });

  const leftOut = 'the store cannot be read: part of capabilities/ would be left out';

  it.each<[string, string, (path: string) => Promise<unknown>, string]>([
    [
      'a symbolic link',
      'notice.yaml',
      async (path) => {
        await writeFile(join(root, 'notice.yaml'), 'x\n');
        await symlink(join(root, 'notice.yaml'), path, 'file');
      },
      'is a symbolic link; put the file itself in its place',
    ],
    ['a folder', 'notice.yaml', (path) => mkdir(path), 'is not a file'],
    ['a file ending in .yml', 'notice.yml', (path) => writeFile(path, 'x\n'), 'must end in .yaml, in lower case'],
    ['a file ending in .YAML', 'notice.YAML', (path) => writeFile(path, 'x\n'), 'must end in .yaml, in lower case'],
    [
      'a file with a name that is not an id',
      'bad..name.yaml',
      (path) => writeFile(path, 'x\n'),
      'invalid capability id "bad..name": use up to 128 letters, digits, ".", "_" and "-", no ".." and no device name',
    ],
  ])('names what looks like a capability and is not read, and lists none: %s', async (_kind, name, make, problem) => {
    const store = createDirectoryStore(root);
    await store.write('capability', 'order-pricing', 'x\n');
    await make(join(root, 'capabilities', name));

    const refused = expect(store.list('capability')).rejects;
    await refused.toBeInstanceOf(CommandError);
    await refused.toMatchObject({ message: leftOut, problems: [`capabilities/${name}: ${problem}`] });
  });

  it('names all of them, sorted', async () => {
    await mkdir(join(root, 'capabilities', 'b.yaml'), { recursive: true });
    await writeFile(join(root, 'capabilities', 'c.yml'), 'x\n');
    await writeFile(join(root, 'capabilities', 'a.Yml'), 'x\n');

    await expect(createDirectoryStore(root).list('capability')).rejects.toMatchObject({
      problems: [
        'capabilities/a.Yml: must end in .yaml, in lower case',
        'capabilities/b.yaml: is not a file',
        'capabilities/c.yml: must end in .yaml, in lower case',
      ],
    });
  });

  const recordsLeftOut = 'the store cannot be read: part of changes/ would be left out';
  const record = '2026-12-17-chg-0000000a';

  it.each<[string, string, (path: string) => Promise<unknown>, string]>([
    ['a file ending in .yml', `${record}.yml`, (path) => writeFile(path, 'x\n'), `must be called ${record}.yaml`],
    ['a file ending in .YAML', `${record}.YAML`, (path) => writeFile(path, 'x\n'), `must be called ${record}.yaml`],
    ['a folder', `${record}.yaml`, (path) => mkdir(path), 'is not a file'],
    [
      'a symbolic link',
      `${record}.yaml`,
      async (path) => {
        await writeFile(join(root, 'record.yaml'), 'x\n');
        await symlink(join(root, 'record.yaml'), path, 'file');
      },
      'is a symbolic link; put the file itself in its place',
    ],
    [
      'a file with a name that is not an id',
      'bad..name.yaml',
      (path) => writeFile(path, 'x\n'),
      'invalid change id "bad..name": use up to 128 letters, digits, ".", "_" and "-", no ".." and no device name',
    ],
  ])('names what looks like a change record and is not read, and lists none: %s', async (_kind, name, make, problem) => {
    const store = createDirectoryStore(root);
    await store.write('change', '2026-12-17-chg-0000000b', 'x\n');
    await make(join(root, 'changes', name));

    const refused = expect(store.list('change')).rejects;
    await refused.toBeInstanceOf(CommandError);
    await refused.toMatchObject({ message: recordsLeftOut, problems: [`changes/${name}: ${problem}`] });
  });

  it.each([
    ['capability', 'capabilities'],
    ['change', 'changes'],
  ] as const)('tells a folder that is a link to nowhere from one that is not there yet: %s', async (kind, folder) => {
    const store = createDirectoryStore(root);
    expect(await store.list(kind)).toEqual([]);
    await symlink(join(root, 'gone'), join(root, folder), 'junction');

    const refused = expect(store.list(kind)).rejects;
    await refused.toBeInstanceOf(CommandError);
    await refused.toMatchObject({
      message: `the store cannot be read: ${folder}/ is a symbolic link that leads nowhere`,
      problems: [`${folder}: put back the folder it leads to, or put the folder itself in its place`],
    });
  });

  it('lists a folder that is a link to another folder', async () => {
    await mkdir(join(root, 'elsewhere'));
    await writeFile(join(root, 'elsewhere', 'order-pricing.yaml'), 'x\n');
    await symlink(join(root, 'elsewhere'), join(root, 'capabilities'), 'junction');

    expect(await createDirectoryStore(root).list('capability')).toEqual(['order-pricing']);
  });
});
