import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandError, serializeDocument, visible } from '@contextdoc/core';
import { storeContract } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDirectoryStore } from '../src/index.js';

let root: string;

async function reportedProblems(listing: Promise<unknown>): Promise<string[]> {
  const error: unknown = await listing.then(() => undefined, (problem: unknown) => problem);
  if (!(error instanceof CommandError)) throw new Error('the list was not refused', { cause: error });
  return error.problems.map(visible);
}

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
      'invalid capability id "bad..name": use up to 128 letters, digits, ".", "_" and "-", no ".." and no device name' +
        '; if it is a capability, call it by its id, as in order-pricing.yaml, but not over another file; if not, take it out of capabilities/',
    ],
  ])('names what looks like a capability and is not read, and lists none: %s', async (_kind, name, make, problem) => {
    const store = createDirectoryStore(root);
    await store.write('capability', 'order-pricing', 'x\n');
    await make(join(root, 'capabilities', name));

    const refused = expect(store.list('capability')).rejects;
    await refused.toBeInstanceOf(CommandError);
    await refused.toMatchObject({ message: leftOut, problems: [`capabilities/${name}: ${problem}`] });
  });

  it.each<[string, string, (path: string) => Promise<unknown>]>([
    ['the lock of Emacs, a symbolic link that leads nowhere', '.#order-pricing.yaml', (path) => symlink('ada@host.1234:1', path, 'file')],
    ['the file macOS leaves beside another', '._order-pricing.yaml', (path) => writeFile(path, 'x\n')],
    ['the settings of another program', '.prettierrc.yml', (path) => writeFile(path, 'x\n')],
    ['a folder', '.drafts.yaml', (path) => mkdir(path)],
  ])('ignores what starts with a dot, which no id does: %s', async (_kind, name, make) => {
    const store = createDirectoryStore(root);
    await store.write('capability', 'order-pricing', 'x\n');
    await make(join(root, 'capabilities', name));

    expect(await store.list('capability')).toEqual(['order-pricing']);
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
      'invalid change id "bad..name": use up to 128 letters, digits, ".", "_" and "-", no ".." and no device name' +
        '; if it is a change record, call it by its date and its id, as in 2026-12-17-chg-0000000a.yaml, but not over another file; if not, take it out of changes/',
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

  const folders = [
    ['capability', 'capabilities', 'order-pricing'],
    ['change', 'changes', record],
  ] as const;

  it.each(folders)('never says to rename a file over the one with the good name: %s', async (kind, folder, id) => {
    const store = createDirectoryStore(root);
    await store.write(kind, id, 'good\n');
    await writeFile(join(root, folder, `${id}.yml`), 'old\n');

    expect(await reportedProblems(store.list(kind))).toEqual([
      `${folder}/${id}.yml: ${id}.yaml is there too; if they hold the same, compare them and keep one, called ${id}.yaml, with everything that any of them has: the claims, and of each one its ties to code and to tests; if they do not, ctxdoc lint says what to call each one`,
    ]);
  });

  it.each(folders)('never says to give one name to two files: %s', async (kind, folder, id) => {
    await mkdir(join(root, folder));
    await writeFile(join(root, folder, `${id}.yml`), 'one\n');
    await writeFile(join(root, folder, `${id}.yaml.yml`), 'other\n');

    expect(await reportedProblems(createDirectoryStore(root).list(kind))).toEqual([
      `${folder}/${id}.yaml.yml: ${id}.yml is there too; if they hold the same, compare them and keep one, called ${id}.yaml, with everything that any of them has: the claims, and of each one its ties to code and to tests; if they do not, ctxdoc lint says what to call each one`,
      `${folder}/${id}.yml: ${id}.yaml.yml is there too; if they hold the same, compare them and keep one, called ${id}.yaml, with everything that any of them has: the claims, and of each one its ties to code and to tests; if they do not, ctxdoc lint says what to call each one`,
    ]);
  });

  it('says that the file with the good name is there when a copy has a name that is not an id', async () => {
    const store = createDirectoryStore(root);
    const text = serializeDocument('capability', { contextdoc: 1, id: 'order-pricing', title: 'Order price', summary: 'The price.', owners: [], paths: [], claims: [] });
    await mkdir(join(root, 'capabilities'));
    await writeFile(join(root, 'capabilities', 'order-pricing (copy).yaml'), text);
    const invalid = (name: string): string =>
      `capabilities/${name}.yaml: invalid capability id "${name}": use up to 128 letters, digits, ".", "_" and "-", no ".." and no device name; if it is a capability, `;
    const outside = '; if not, take it out of capabilities/';
    await expect(store.list('capability')).rejects.toMatchObject({ problems: [`${invalid('order-pricing (copy)')}call it order-pricing.yaml${outside}`] });

    const keepOne =
      'if they hold the same, compare them and keep one, called order-pricing.yaml, with everything that any of them has: the claims, and of each one its ties to code and to tests; if they do not, ctxdoc lint says what to call each one';
    await writeFile(join(root, 'capabilities', 'order-pricing (2).yaml'), text);
    expect(await reportedProblems(store.list('capability'))).toEqual([
      `${invalid('order-pricing (2)')}order-pricing (copy).yaml is there too; ${keepOne}${outside}`,
      `${invalid('order-pricing (copy)')}order-pricing (2).yaml is there too; ${keepOne}${outside}`,
    ]);

    await store.write('capability', 'order-pricing', text);
    await rm(join(root, 'capabilities', 'order-pricing (2).yaml'));
    expect(await reportedProblems(store.list('capability'))).toEqual([
      `${invalid('order-pricing (copy)')}order-pricing.yaml is there too; ${keepOne}${outside}`,
    ]);
  });

  it.each(folders)('says the good name of a file with two endings: %s', async (kind, folder, id) => {
    await mkdir(join(root, folder));
    await writeFile(join(root, folder, `${id}.yaml.yml`), 'x\n');

    await expect(createDirectoryStore(root).list(kind)).rejects.toMatchObject({
      problems: [`${folder}/${id}.yaml.yml: must be called ${id}.yaml`],
    });
  });

  it.each(folders)('leaves aside what Emacs and macOS put beside a file: %s', async (kind, folder, id) => {
    const store = createDirectoryStore(root);
    await store.write(kind, id, 'x\n');
    await symlink('ada@host.1234:1700000000', join(root, folder, `.#${id}.yaml`), 'file');
    await writeFile(join(root, folder, `._${id}.yaml`), 'x\n');
    await writeFile(join(root, folder, `._${id}.yml`), 'x\n');

    expect(await store.list(kind)).toEqual([id]);
  });

  it.each(folders)('says what to do with a folder that is a link in a loop: %s', async (kind, folder) => {
    const refusal = {
      message: `the store cannot be read: ${folder}/ is a symbolic link in a loop, so it leads nowhere`,
      problems: [`${folder}: make it lead to the folder, or put the folder itself in its place`],
    };
    await symlink(join(root, folder), join(root, folder), 'junction');
    const itself = expect(createDirectoryStore(root).list(kind)).rejects;
    await itself.toBeInstanceOf(CommandError);
    await itself.toMatchObject(refusal);

    await rm(join(root, folder));
    await symlink(join(root, 'other'), join(root, folder), 'junction');
    await symlink(join(root, folder), join(root, 'other'), 'junction');
    await expect(createDirectoryStore(root).list(kind)).rejects.toMatchObject(refusal);
  });

  it.each(folders)('says what to do with a folder that is a link to a file: %s', async (kind, folder) => {
    await writeFile(join(root, 'file'), 'x\n');
    await symlink(join(root, 'file'), join(root, folder), 'file');
    const link = expect(createDirectoryStore(root).list(kind)).rejects;
    await link.toBeInstanceOf(CommandError);
    await link.toMatchObject({
      message: `the store cannot be read: ${folder}/ is a symbolic link that does not lead to a folder`,
      problems: [`${folder}: make it lead to the folder, or put the folder itself in its place`],
    });
  });

  it.each(folders)('says what to do with a file in the place of a folder, and no path of the computer: %s', async (kind, folder) => {
    await writeFile(join(root, folder), 'x\n');
    const refusal = {
      message: `the store cannot be read: ${folder} is not a folder`,
      problems: [`${folder}: take it out of there, and put the folder back in its place, for example from git`],
    };
    for (const read of ['list', 'files'] as const) {
      const refused = expect(createDirectoryStore(root)[read](kind)).rejects;
      await refused.toBeInstanceOf(CommandError);
      await refused.toMatchObject(refusal);
    }
  });

  it.each(['capabilities', 'changes', 'views'])('starts no change with a file in the place of a folder: %s', async (folder) => {
    await writeFile(join(root, folder), 'x\n');
    let started = false;
    const refused = expect(createDirectoryStore(root).exclusively(() => Promise.resolve((started = true)))).rejects;
    await refused.toBeInstanceOf(CommandError);
    await refused.toMatchObject({
      message: `the store cannot be read: ${folder} is not a folder`,
      problems: [`${folder}: take it out of there, and put the folder back in its place, for example from git`],
    });
    expect(started).toBe(false);
    expect(await readdir(root)).toEqual([folder]);
  });

  // Windows has no such permission, and root needs none.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(folders)('says that there is no permission to read a folder, and no path of the computer: %s', async (kind, folder) => {
    await mkdir(join(root, 'elsewhere'));
    const refusal = { message: `the store cannot be read: there is no permission to read ${folder}/`, problems: [`${folder}: give that permission back`] };
    for (const [make, closed] of [
      [() => mkdir(join(root, folder)), folder],
      [() => symlink(join(root, 'elsewhere'), join(root, folder), 'junction'), 'elsewhere'],
    ] as const) {
      await rm(join(root, folder), { recursive: true, force: true });
      await make();
      await chmod(join(root, closed), 0o300);
      try {
        for (const read of ['list', 'files'] as const) await expect(createDirectoryStore(root)[read](kind)).rejects.toMatchObject(refusal);
      } finally {
        await chmod(join(root, closed), 0o700);
      }
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each([
    ['capability', 'order-pricing', 'capabilities', 'in capabilities/', 'capabilities'],
    ['change', '2026-12-17-chg-00000001', 'changes', 'in changes/', 'changes'],
    ['view', 'order-pricing.product', 'views', 'in views/', 'views'],
    ['settings', 'contextdoc', '', 'in the folder of the store', 'the folder that contextdoc.yaml goes in'],
  ] as const)('says that there is no permission to write in a folder, and no path of the computer: %s', async (kind, id, folder, where, what) => {
    await mkdir(join(root, folder), { recursive: true });
    await chmod(join(root, folder), 0o500);
    try {
      const refused = expect(createDirectoryStore(root).write(kind, id, 'x\n')).rejects;
      await refused.toBeInstanceOf(CommandError);
      await refused.toMatchObject({ message: `the store cannot be written: there is no permission to write ${where}`, problems: [`${what}: give that permission back`] });
    } finally {
      await chmod(join(root, folder), 0o700);
    }
  });

  it('says that another program may have the file open when Windows does not let write', async () => {
    const store = createDirectoryStore(root, { platform: 'win32', rename: () => Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' })) });
    await expect(store.write('view', 'order-pricing.product', 'x\n')).rejects.toMatchObject({
      message: 'the store cannot be written: there is no permission to write in views/',
      problems: ['views: give that permission back, or close the program that has one of its files open'],
    });
  });

  it('lists a folder that is a link to another folder', async () => {
    await mkdir(join(root, 'elsewhere'));
    await writeFile(join(root, 'elsewhere', 'order-pricing.yaml'), 'x\n');
    await symlink(join(root, 'elsewhere'), join(root, 'capabilities'), 'junction');

    expect(await createDirectoryStore(root).list('capability')).toEqual(['order-pricing']);
  });

  it.each(folders)('gives every file that is or looks like one, with why it cannot be read: %s', async (kind, folder, id) => {
    const store = createDirectoryStore(root);
    expect(await store.files(kind)).toEqual([]);
    await store.write(kind, id, 'good\n');
    const path = (name: string): string => join(root, folder, name);
    await writeFile(path(`${id}.yml`), 'other\n');
    await writeFile(path('bad..name.YAML'), '');
    await writeFile(path('latin.yaml'), Buffer.from('a: b\nc: caf\xe9\n', 'latin1'));
    await mkdir(path('folder.yaml'));
    await symlink(path(`${id}.yaml`), path('link.yaml'), 'file');
    await writeFile(path('notes.txt'), 'x\n');
    await writeFile(path(`._${id}.yaml`), 'x\n');

    expect(await store.files(kind)).toEqual(
      [
        { name: `${id}.yaml`, ok: true, text: 'good\n' },
        { name: `${id}.yml`, ok: true, text: 'other\n' },
        { name: 'bad..name.YAML', ok: true, text: '' },
        { name: 'folder.yaml', ok: false, problem: `is not a file; take it out of ${folder}/` },
        { name: 'latin.yaml', ok: false, problem: notUtf8(2) },
        { name: 'link.yaml', ok: false, problem: 'is a symbolic link; put the file itself in its place' },
      ].sort((a, b) => (a.name < b.name ? -1 : 1)),
    );
  });

  const notUtf8 = (line: number): string =>
    `line ${String(line)}: the file is not UTF-8; put it back from git, or save it in UTF-8 and correct the characters that are wrong`;

  it.each(folders)('refuses to read one that is not UTF-8, so that no command writes it again with another character: %s', async (kind, folder, id) => {
    const store = createDirectoryStore(root);
    await store.write(kind, id, 'x\n');
    await writeFile(join(root, folder, `${id}.yaml`), Buffer.from('caf\xe9\n', 'latin1'));

    const refused = expect(store.read(kind, id)).rejects;
    await refused.toBeInstanceOf(CommandError);
    await refused.toMatchObject({ message: `${folder}/${id}.yaml cannot be read`, problems: [notUtf8(1)] });
    expect(await store.list(kind)).toEqual([id]);
  });

  // Windows has no such permission, and root needs none.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says that there is no permission to read a file', async () => {
    const store = createDirectoryStore(root);
    await store.write('change', record, 'x\n');
    await chmod(join(root, 'changes', `${record}.yaml`), 0o000);

    expect(await store.files('change')).toEqual([
      { name: `${record}.yaml`, ok: false, notOpened: true, problem: 'cannot be opened: there is no permission to read it. Give that permission back' },
    ]);
    await expect(store.read('change', record)).rejects.toMatchObject({
      message: `changes/${record}.yaml cannot be read`,
      problems: ['cannot be opened: there is no permission to read it. Give that permission back'],
    });
  });

  it.each(folders)('gives no file when the folder is a link to nowhere, and says so: %s', async (kind, folder) => {
    await symlink(join(root, 'gone'), join(root, folder), 'junction');
    await expect(createDirectoryStore(root).files(kind)).rejects.toMatchObject({
      message: `the store cannot be read: ${folder}/ is a symbolic link that leads nowhere`,
    });
  });

  it.each(['capabilities', 'changes', 'views'])('starts no change while %s/ is a link to nowhere, and lets go of the store', async (folder) => {
    await symlink(join(root, 'gone'), join(root, folder), 'junction');
    let started = false;
    const change = (): Promise<void> => {
      started = true;
      return Promise.resolve();
    };
    await expect(createDirectoryStore(root).exclusively(change)).rejects.toMatchObject({
      message: `the store cannot be read: ${folder}/ is a symbolic link that leads nowhere`,
    });
    expect(started).toBe(false);
    expect(await readdir(root)).toEqual([folder]);
  });
});
