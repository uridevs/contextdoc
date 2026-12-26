import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ShownCapability, ShownClaim } from '@contextdoc/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment } from '../src/index.js';

// The sample app and its store, with the real git and the real code: check, show, show --file, --json and the views say the same.

const fixtures = join(import.meta.dirname, '..', '..', '..', 'fixtures');
const [bulk, tax, rounding] = ['clm-00000002', 'clm-00000004', 'clm-00000006'];
const app = 'fixtures/sample-app';
const pricing = `${app}/src/pricing.ts`;
let workspace: string;
const at = (path: string): string => join(workspace, ...path.split('/'));

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-doubt-')));
  execFileSync('git', ['init', '--quiet'], { cwd: workspace });
  await mkdir(at(app), { recursive: true });
  for (const folder of ['src', 'test']) await cp(join(fixtures, 'sample-app', folder), at(`${app}/${folder}`), { recursive: true });
  await cp(join(fixtures, 'sample-store'), at('.contextdoc'), { recursive: true });
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let [stdout, stderr] = ['', ''];
  const code = await runCli(args, {
    ...systemEnvironment(workspace, { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() }),
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
  });
  return { code, stdout, stderr };
}

async function stored(): Promise<[string, string][]> {
  const entries = await readdir(at('.contextdoc'), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(file, 'utf8')]));
}

async function edit(path: string, from: string, to: string): Promise<void> {
  const before = (await readFile(at(path), 'utf8')).replaceAll('\r\n', '\n');
  expect(before).toContain(from);
  await writeFile(at(path), before.replace(from, to));
}

/** The claims of the price in doubt, once it is sure that every command says the same ones. */
async function inDoubt(file = pricing): Promise<string[]> {
  const ofLines = (text: string): string[] => [...text.matchAll(/^- (clm-\w+) \[in-doubt\]/gm)].map(([, id = '']) => id);
  const ofJson = (claims: readonly ShownClaim[]): string[] => claims.filter(({ status }) => status === 'in-doubt').map(({ id }) => id);
  const ids = ofLines((await run('show', 'order-pricing')).stdout);
  expect(ofJson((JSON.parse((await run('show', 'order-pricing', '--json')).stdout) as ShownCapability).claims)).toEqual(ids);
  const check = await run('check');
  expect([...check.stdout.matchAll(/^capabilities\/order-pricing\.yaml: (clm-\w+): .*\n {2}Status: in doubt$/gm)].map(([, id]) => id)).toEqual(ids);
  expect(check.code).toBe(ids.length > 0 ? 1 : check.code);
  const ofFile = JSON.parse((await run('show', '--file', file, '--json')).stdout) as ShownCapability[];
  const claims = ofFile.filter(({ id }) => id === 'order-pricing').flatMap((one) => one.claims);
  expect(ofJson(claims)).toEqual(ids.filter((id) => claims.some((claim) => claim.id === id)));
  expect(ofLines((await run('show', '--file', file)).stdout).filter((id) => ids.includes(id))).toEqual(ofJson(claims));
  expect((await run('render')).code).toBe(0);
  for (const view of ['product', 'technical']) {
    const text = await readFile(at(`.contextdoc/views/order-pricing.${view}.md`), 'utf8');
    expect([...text.matchAll(/^- .* _\(in-doubt, (clm-\w+)\)_$/gm)].map(([, id]) => id)).toEqual(ids);
    expect(text).not.toContain('The code was not looked at');
  }
  return ids;
}

const view = (audience = 'product'): Promise<string> => readFile(at(`.contextdoc/views/order-pricing.${audience}.md`), 'utf8');

describe('a claim in doubt', () => {
  it('is the one of the discount when it starts at six copies, and it is not when it starts at five again', async () => {
    const before = await stored();
    expect(await inDoubt()).toEqual([]);
    expect((await run('check')).code).toBe(0);

    await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
    expect(await inDoubt()).toEqual([bulk]);
    const reason = `  - In doubt: ${pricing}#BULK_QUANTITY: has changed since it was linked (the whole piece counts)\n`;
    expect((await run('show', 'order-pricing')).stdout).toContain(reason);
    const inView = `  - In doubt: ${pricing}\\#BULK\\_QUANTITY: has changed since it was linked (the whole piece counts)\n`;
    expect([await view(), await view('technical')]).toEqual([expect.stringContaining(inView), expect.stringContaining(inView)]);
    expect((await run('show')).stdout).toMatch(/^order-pricing: .* \(3 claims: 2 inferred, 1 in-doubt\)$/m);

    await edit(pricing, 'BULK_QUANTITY = 6', 'BULK_QUANTITY = 5');
    expect(await inDoubt()).toEqual([]);
    expect((await run('check')).code).toBe(0);
    expect(await stored()).toEqual(before);
  });

  it('says that the code is no longer there when its function is deleted', async () => {
    const source = await readFile(at(pricing), 'utf8');
    await writeFile(at(pricing), source.slice(0, source.indexOf('export function priceOrder')));
    expect(await inDoubt()).toEqual(expect.arrayContaining([bulk, tax]));
    expect((await run('show', 'order-pricing')).stdout).toContain(`  - In doubt: ${pricing}#priceOrder: the code is no longer there\n`);
    expect(await view()).toContain(`  - In doubt: ${pricing}\\#priceOrder: the code is no longer there\n`);
  });

  it('says that the code is no longer there when it has another name', async () => {
    await edit(pricing, 'export function priceOrder', 'export function priceOf');
    expect(await inDoubt()).toEqual(expect.arrayContaining([bulk, tax]));
    expect((await run('show', 'order-pricing')).stdout).toContain(`  - In doubt: ${pricing}#priceOrder: the code is no longer there\n`);
  });

  it('is none with another layout and another comment', async () => {
    await edit(pricing, 'export const BULK_QUANTITY = 5;', '// Another comment.\nexport const BULK_QUANTITY =\n    5;');
    expect(await inDoubt()).toEqual([]);
    expect((await run('check')).code).toBe(0);
  });

  it('is told in the other files of the claim, with what changed', async () => {
    await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
    expect(await inDoubt(`${app}/src/money.ts`)).toEqual([bulk]);
    const { stdout } = await run('show', '--file', `${app}/src/money.ts`);
    expect(stdout).toContain(`  - In doubt: ${pricing}#BULK_QUANTITY: has changed`);
    expect(stdout).not.toContain(`): ${pricing}#BULK_QUANTITY`);
  });

  it('is none when only a test changed, which is told, and check exits 1', async () => {
    const test = `${app}/test/pricing.test.ts`;
    await edit(test, "('applies the tax after the discount'", "('applies the tax at the end'");
    expect(await inDoubt(test)).toEqual([]);
    expect((await run('check')).code).toBe(1);
    expect((await run('show', 'order-pricing')).stdout).toContain(`  - To review: ${test}#applies the tax after the discount: the test is no longer there\n`);
    expect(await view()).toContain(`  - To review: ${test}\\#applies the tax after the discount: the test is no longer there\n`);
  });

  it('is the one of a constant that is now a let, and not of one that is not exported any more, which is told', async () => {
    await edit(pricing, 'export const BULK_QUANTITY', 'export let BULK_QUANTITY');
    expect(await inDoubt()).toEqual([bulk]);
    await edit(pricing, 'export let BULK_QUANTITY', 'const BULK_QUANTITY');
    expect(await inDoubt()).toEqual([]);
    expect((await run('check')).code).toBe(1);
    expect((await run('show', 'order-pricing')).stdout).toContain(`  - To review: ${pricing}#BULK_QUANTITY: BULK_QUANTITY in ${pricing} is a constant that is not exported`);
  });

  it('is one whose text was changed by hand, or whose record or the one of a tie is not there', async () => {
    const capability = '.contextdoc/capabilities/order-pricing.yaml';
    await edit(capability, 'text: Five or more', 'text: Six or more');
    expect(await inDoubt()).toEqual([bulk]);
    expect((await run('show', 'order-pricing')).stdout).toContain('  - In doubt: it has another text than changes/2026-12-17-chg-00000001.yaml, which brought it: put back "Five or more');
    expect(await view()).toContain('  - In doubt: it has another text than changes/2026-12-17-chg-00000001.yaml, which brought it: put back "Five or more');
    expect((await run('check')).stdout).toContain('  Records: it is not what its change records say, as named above\n');
    await edit(capability, 'text: Six or more', 'text: Five or more');

    const links = (await stored()).filter(([file, text]) => file.includes('changes') && text.includes('op: link') && text.includes(`claim: ${bulk}`));
    expect(links).not.toEqual([]);
    for (const record of [at('.contextdoc/changes/2026-12-17-chg-00000001.yaml'), links[0]?.[0] ?? '']) {
      await rename(record, at('kept.yaml'));
      expect(await inDoubt()).toEqual([bulk]);
      expect((await run('show', 'order-pricing')).stdout).toMatch(/In doubt: it (refers to change chg-00000001, which has no change record|is tied to .* no change record)/);
      await rename(at('kept.yaml'), record);
    }
    expect(await inDoubt()).toEqual([]);
  });
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('show goes on past a file that the system does not let read, and puts no claim in doubt for it', async () => {
  await chmod(at(pricing), 0o000);
  expect(await run('show', 'order-pricing')).toMatchObject({ code: 0, stderr: '' });
  expect(await inDoubt(`${app}/src/money.ts`)).toEqual([]);
  expect((await run('show', 'order-pricing')).stdout).toContain(`  - To review: ${pricing}#priceOrder: EACCES: permission denied`);
  // The views go into the repository: nothing of this computer is written in them.
  expect(await view('technical')).toContain('EACCES: permission denied');
  expect(await view('technical')).not.toContain(workspace);
});

it('show works without a git repository, with what is stored and a line that says that the code was not looked at', async () => {
  await rm(at('.git'), { recursive: true });
  await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
  const why = 'The code was not looked at, so a claim can be in doubt and not be shown so: cannot read the root of the repository: this folder is not in a git repository. Run ctxdoc inside one\n';
  for (const args of [['show'], ['show', 'order-pricing']]) {
    const { code, stdout, stderr } = await run(...args);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout.endsWith(`\n${why}`)).toBe(true);
    expect(stdout).not.toContain('in-doubt');
    const json = await run(...args, '--json');
    expect(json).toMatchObject({ code: 0, stderr: `ctxdoc: ${why}` });
    expect(() => JSON.parse(json.stdout) as unknown).not.toThrow();
  }
  await edit('.contextdoc/capabilities/order-pricing.yaml', 'text: Five or more', 'text: Six or more');
  expect((await run('show', 'order-pricing')).stdout).toContain(`- ${bulk} [in-doubt]`);
  expect((await run('show', 'order-pricing')).stdout).toContain(`- ${rounding} [inferred]`);
});

it('render works without a git repository, and it and the views say that the code was not looked at', async () => {
  await rm(at('.git'), { recursive: true });
  await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
  const { code, stdout, stderr } = await run('render');
  expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
  expect(stdout).toMatch(/\nWrote views\/order-pricing\.technical\.md\nThe code was not looked at, so a claim can be in doubt and not be shown so: cannot read the root of the repository: .*\n$/);
  for (const text of [await view(), await view('technical')]) {
    expect(text).toContain('\n\nThe code was not looked at, so a claim can be in doubt and not be shown so.\n\n## Rules\n');
    expect(text).not.toContain('in-doubt');
  }
  await edit('.contextdoc/capabilities/order-pricing.yaml', 'text: Five or more', 'text: Six or more');
  expect((await run('render', 'order-pricing')).code).toBe(0);
  expect(await view()).toContain(`_(in-doubt, ${bulk})_`);
});

it('show and render are refused when changes/ is a link that leads nowhere, as check is, and no view is written', async () => {
  await rename(at('.contextdoc/changes'), at('moved'));
  await symlink(at('gone'), at('.contextdoc/changes'), 'junction');
  const before = await stored();
  for (const args of [['check'], ['show'], ['show', 'order-pricing'], ['show', '--file', pricing], ['show', '--json'], ['render']]) {
    expect(await run(...args), args.join(' ')).toEqual({
      code: 2,
      stdout: '',
      stderr: 'ctxdoc: the store cannot be read: changes/ is a symbolic link that leads nowhere\n  changes: put back the folder it leads to, or put the folder itself in its place\n',
    });
  }
  expect(await stored()).toEqual(before);
});
