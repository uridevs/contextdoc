import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAnchoring } from '@contextdoc/anchors';
import { CommandError, askToConfirm, askToUnlink, confirmClaim, unlinkClaim, type ConfirmContext, type ShownCapability, type ShownClaim } from '@contextdoc/core';
import { peopleRecord } from '@contextdoc/core/testing';
import { createDirectoryStore } from '@contextdoc/store-fs';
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
  // What saves something needs one, and the computer can have none.
  execFileSync('git', ['config', 'user.name', 'Ada Example'], { cwd: workspace });
  await mkdir(at(app), { recursive: true });
  for (const folder of ['src', 'test']) await cp(join(fixtures, 'sample-app', folder), at(`${app}/${folder}`), { recursive: true });
  await cp(join(fixtures, 'sample-store'), at('.contextdoc'), { recursive: true });
  const people = peopleRecord({ id: 'a1', list: ['Marta Example', 'Pedro Example'] });
  await writeFile(join(at('.contextdoc'), 'changes', `${people.name}.yaml`), people.text);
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

/** How each claim of the price is shown, once it is sure that every command says the same. */
async function statuses(file = pricing): Promise<[id: string, status: string][]> {
  const ofLines = (text: string): [string, string][] => [...text.matchAll(/^- (clm-\w+) \[([\w-]+)\]/gm)].map(([, id = '', status = '']) => [id, status]);
  const ofJson = (claims: readonly ShownClaim[]): [string, string][] => claims.map(({ id, status }) => [id, status]);
  const all = ofLines((await run('show', 'order-pricing')).stdout);
  expect(ofJson((JSON.parse((await run('show', 'order-pricing', '--json')).stdout) as ShownCapability).claims)).toEqual(all);
  const check = await run('check');
  const wrong = all.filter(([, status]) => status === 'in-doubt' || status === 'not-checked');
  const named = [...check.stdout.matchAll(/^capabilities\/order-pricing\.yaml: (clm-\w+): .*\n {2}Status: (.*)$/gm)];
  expect(named.map(([, id, status = '']) => [id, status.replace(' ', '-')])).toEqual(wrong);
  expect(check.code).toBe(wrong.length > 0 ? 1 : check.code);
  const ofFile = JSON.parse((await run('show', '--file', file, '--json')).stdout) as ShownCapability[];
  const claims = ofJson(ofFile.filter(({ id }) => id === 'order-pricing').flatMap((one) => one.claims));
  expect(claims).toEqual(all.filter(([id]) => claims.some(([its]) => its === id)));
  expect(ofLines((await run('show', '--file', file)).stdout).filter(([id]) => all.some(([its]) => its === id))).toEqual(claims);
  expect((await run('render')).code).toBe(0);
  for (const view of ['product', 'technical']) {
    const text = await readFile(at(`.contextdoc/views/order-pricing.${view}.md`), 'utf8');
    expect([...text.matchAll(/^- .* _\(([\w-]+), (clm-\w+)\)_$/gm)].map(([, status, id]) => [id, status])).toEqual(all);
    expect(text).not.toContain('The code was not looked at');
  }
  return all;
}

async function inDoubt(file = pricing): Promise<string[]> {
  return (await statuses(file)).filter(([, status]) => status === 'in-doubt').map(([id]) => id);
}

const view = (audience = 'product'): Promise<string> => readFile(at(`.contextdoc/views/order-pricing.${audience}.md`), 'utf8');

describe('a claim in doubt', () => {
  it('scopes the advice in JSON when the record of adding a claim is lost', async () => {
    const path = 'notas de la tienda';
    await rm(at('.contextdoc/changes/2026-12-17-chg-00000001.yaml'));
    await cp(at('.contextdoc'), at(path), { recursive: true });
    for (const [args, code, command] of [
      [['show', 'order-pricing', '--json'], 0, `reaffirm ${bulk} --reason '<why>'`],
      [['show', '--file', pricing, '--json'], 0, `reaffirm ${bulk} --reason '<why>'`],
      [['lint', '--json'], 1, 'check'],
    ] as const) {
      const base = await run(...args);
      const selected = await run('--store', path, ...args);
      expect(selected.code).toBe(code);
      expect(selected.stdout).toContain(`ctxdoc --store='${path}' ${command}`);
      expect(JSON.parse(selected.stdout.replaceAll(` --store='${path}'`, '')) as unknown).toEqual(JSON.parse(base.stdout) as unknown);
    }
  });

  it('keeps link inside the original advice when code moved without a lost answer', async () => {
    await edit(pricing, 'export const BULK_QUANTITY = 5;', 'export const MOVED_QUANTITY = 5;');
    const output = await run('check');
    expect(output.code).toBe(1);
    expect(output.stdout).toContain(`tie the claim to where the code that is not there is now, with ctxdoc link ${bulk} and that code, and then let go of where it was:`);
  });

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
    expect((await run('show')).stdout).toMatch(/^order-pricing \(3 claims: 2 inferred, 1 in-doubt\): Order price$/m);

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

  it('is the one of a constant that is now a let, and the one of a constant that is not exported any more is not checked', async () => {
    await edit(pricing, 'export const BULK_QUANTITY', 'export let BULK_QUANTITY');
    expect(await inDoubt()).toEqual([bulk]);
    await edit(pricing, 'export let BULK_QUANTITY', 'const BULK_QUANTITY');
    expect(await statuses()).toEqual([[bulk, 'not-checked'], [tax, 'inferred'], [rounding, 'inferred']]);
    expect((await run('check')).code).toBe(1);
    expect((await run('show', 'order-pricing')).stdout).toContain(`  - Not checked: ${pricing}#BULK_QUANTITY: BULK_QUANTITY in ${pricing} is a constant that is not exported`);
  });

  it('is one whose text was changed by hand, or whose record or the one of a tie is not there', { timeout: 20_000 }, async () => {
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

describe('a claim that is tied to no code', () => {
  const add = async (kind: string, text: string): Promise<string> => {
    const { code, stdout } = await run('claim', 'add', 'customer-notice', '--kind', kind, '--audience', 'both', '--text', text, '--source', 'ticket:SHOP-12');
    expect(code).toBe(0);
    return /clm-\w+/.exec(stdout)?.[0] ?? '';
  };

  it('is said to be so next to its status in every place that prints it, but for a purpose, and check ends as before', async () => {
    // A claim is added with its author and the commit it was written at.
    for (const args of [['config', 'user.name', 'Ada Example'], ['config', 'user.email', 'ada@example.com'], ['commit', '--quiet', '--allow-empty', '-m', 'Start']]) {
      execFileSync('git', args, { cwd: workspace });
    }
    const before = await run('check');
    const purpose = await add('purpose', 'The customer knows that the order was placed.');
    const decision = await add('decision', 'The notice is an e-mail.');
    const rule = await add('rule', 'The notice has the total.');
    const test = `${app}/test/notification.test.ts`;
    expect((await run('link', rule, '--test', `asserts-real:${test}#sends the confirmation email`)).code).toBe(0);
    await edit('.contextdoc/capabilities/customer-notice.yaml', 'text: The notice is an e-mail.', 'text: The notice is a letter.');

    const { stdout } = await run('show', 'customer-notice');
    expect(stdout).toContain(`\n- ${purpose} [inferred] purpose, both: `);
    expect(stdout).toContain(`\n- ${decision} [in-doubt, not tied] decision, both: `);
    expect(stdout).toContain(`\n- ${rule} [inferred, not tied] rule, both: `);
    expect(stdout.match(/not tied/g)).toHaveLength(2);
    // Those that are tied to code, which is in other files, do not have it.
    const ofTest = await run('show', '--file', test);
    expect(ofTest.stdout).toContain(`\n- ${rule} [inferred, not tied] rule, both: `);
    expect(ofTest.stdout.match(/^- clm-/gm)?.length).toBeGreaterThan(1);
    expect(ofTest.stdout.match(/not tied/g)).toHaveLength(1);

    const { claims } = JSON.parse((await run('show', 'customer-notice', '--json')).stdout) as ShownCapability;
    expect(claims.filter((claim) => 'notTied' in claim).map(({ id, notTied }) => [id, notTied])).toEqual([[decision, true], [rule, true]]);
    expect((await run('render')).code).toBe(0);
    for (const audience of ['product', 'technical']) {
      const text = await readFile(at(`.contextdoc/views/customer-notice.${audience}.md`), 'utf8');
      expect(text).toContain(`_(inferred, ${purpose})_`);
      expect(text).toContain(`_(in-doubt, not tied, ${decision})_`);
      expect(text).toContain(`_(inferred, not tied, ${rule})_`);
      expect(text.match(/not tied/g)).toHaveLength(2);
    }

    const inDoubtToo = await run('check');
    expect([before.code, inDoubtToo.code]).toEqual([0, 1]);
    expect(inDoubtToo.stdout).toContain(`customer-notice.yaml: ${decision}: `);
    await edit('.contextdoc/capabilities/customer-notice.yaml', 'text: The notice is a letter.', 'text: The notice is an e-mail.');
    const after = await run('check');
    expect(after.code).toBe(0);
    for (const text of [inDoubtToo.stdout, after.stdout]) expect(text).not.toMatch(/not tied/i);
  });
});

describe('a claim that a person confirmed', () => {
  const adding = `${app}/test/pricing.test.ts#adds up copies of the same title across lines`;
  const context = (): ConfirmContext => ({
    store: createDirectoryStore(at('.contextdoc')),
    anchoring: createAnchoring(workspace),
    clock: { now: () => new Date('2026-12-26T09:00:00Z') },
    ids: systemEnvironment(workspace).ids,
    nameInGit: () => Promise.resolve('Pedro Example'),
  });

  it('is said to be so in every place, with who and when, and show says which of its tests were accepted', async () => {
    await edit(`${app}/test/pricing.test.ts`, "it('adds up copies", "it.skip('adds up copies");
    const question = await askToConfirm(context(), bulk);
    expect(question.code.map(({ passages }) => passages.map(({ text }) => text).join())).toEqual([
      expect.stringMatching(/^export function priceOrder[^]*\n}$/), 'export const BULK_QUANTITY = 5;', 'export const BULK_DISCOUNT_PERCENT = 10;', expect.stringMatching(/^export function percentOf/),
    ]);
    expect(question.tests.filter(({ whyNotAccepted }) => whyNotAccepted !== undefined)).toMatchObject([{ target: adding, whyNotAccepted: expect.stringContaining('because of the "skip" in line 18') as string }]);
    await confirmClaim(context(), question);

    expect(await statuses()).toEqual([[bulk, 'confirmed'], [tax, 'inferred'], [rounding, 'inferred']]);
    expect((await run('lint')).code).toBe(0);
    for (const args of [['show', 'order-pricing'], ['show', '--file', `${app}/test/pricing.test.ts`]]) {
      const { stdout } = await run(...args);
      expect(stdout).toContain('\n  - Confirmed by Pedro Example on 2026-12-26\n');
      expect(stdout.match(/^ {2}- Test \(asserts-real, accepted\): /gm)).toHaveLength(3);
      expect(stdout).toContain(`\n  - Test (asserts-real): ${adding}\n`);
    }
    const [claim] = (JSON.parse((await run('show', 'order-pricing', '--json')).stdout) as ShownCapability).claims;
    expect(claim).toMatchObject({ status: 'confirmed', provenance: { confirmedBy: { type: 'human', name: 'Pedro Example' }, confirmedAt: '2026-12-26T09:00:00Z' } });
    expect(claim?.tests?.map(({ acceptedIn }) => acceptedIn === claim.answeredIn)).toEqual([true, true, false, true]);
    for (const audience of ['product', 'technical']) expect(await view(audience)).toContain('\n  - Confirmed by Pedro Example on 2026-12-26\n');
  });

  it('is not when a comment inside its code changed while the question was open, and is when it is only above it', async () => {
    const question = await askToConfirm(context(), bulk);
    const before = await stored();
    await edit(pricing, 'let subtotalCents = 0;', 'let subtotalCents = 0; // cents');
    await expect(confirmClaim(context(), question)).rejects.toThrow('start again');
    expect(await stored()).toEqual(before);
    await edit(pricing, ' // cents', '');
    await edit(pricing, '/** The bulk discount, as a percentage', '/** The discount, as a percentage');
    await confirmClaim(context(), question);
    expect((await run('check')).code).toBe(0);
  });
});

describe('a claim of which a tie was let go while it was in doubt', () => {
  it.each(['reaffirm', 'unlink', 'missing code', 'moved code'])('prints a command for the store being checked: %s', async (action) => {
    const path = "another store's files";
    await rename(at('.contextdoc'), at(path));
    const name = 'Pedro Example';
    execFileSync('git', ['config', 'user.name', name], { cwd: workspace });
    const store = createDirectoryStore(at(path));
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir(), CONTEXTDOC_STORE: undefined, CLAUDE_CODE_CHILD_SESSION: undefined, CODEX_CI: undefined, CLAUDECODE: undefined };
    const system = systemEnvironment(workspace, env);
    const context: ConfirmContext = { store, anchoring: createAnchoring(workspace), clock: system.clock, ids: system.ids, nameInGit: () => Promise.resolve(name) };
    const target = `${pricing}#BULK_QUANTITY`;
    await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
    const question = await askToUnlink(context, { claim: bulk, targets: [target], tests: [], reason: 'Reviewed the rule.' });
    const notSaved: typeof store = { ...store, write: (kind, ...args) => kind === 'capability' ? Promise.reject(new CommandError('no room')) : store.write(kind, ...args) };
    await expect(unlinkClaim({ ...context, store: notSaved }, question)).rejects.toMatchObject({
      message: expect.stringContaining('only the record of the answer was saved') as string,
      problems: [expect.stringContaining('to check the claim') as string],
    });
    await edit(pricing, 'BULK_QUANTITY = 6', 'BULK_QUANTITY = 5');
    if (action === 'missing code') await edit(pricing, 'export const BULK_QUANTITY = 5;', 'export const BULK_QUANTITY_MOVED = 5;');

    async function cli(args: string[], answer = false): Promise<{ code: number; stdout: string; stderr: string }> {
      let [stdout, stderr] = ['', ''];
      const code = await runCli(args, {
        ...system,
        terminal: { input: true, columns: () => 80, ask: () => answer ? Promise.resolve({ is: 'typed', text: 'y' }) : Promise.reject(new Error('It asked')) },
        stdout: (text) => { stdout += text; },
        stderr: (text) => { stderr += text; },
      });
      return { code, stdout, stderr };
    }

    const oldTarget = 'dispatch.ts#dispatch';
    const movedTarget = 'shipping.ts#dispatch';
    if (action === 'moved code') {
      await writeFile(at('dispatch.ts'), 'export function dispatch() { return 1; }\n');
      expect((await cli(['--store', path, 'link', bulk, oldTarget])).code).toBe(0);
      await rename(at('dispatch.ts'), at('shipping.ts'));
    }

    const check = () => cli(['--store', path, 'check']);
    const lint = await cli(['--store', path, 'lint']);
    expect(lint.code).toBe(1);
    expect(lint.stdout).toMatch(/^ {4}ctxdoc --store=.+ check$/m);
    expect(lint.stdout).not.toMatch(/^ {4}ctxdoc .* (reaffirm|unlink) /m);
    const printed = await check();
    expect(printed).toMatchObject({ code: 1, stderr: '' });
    function commandFrom(stdout: string, operation: string, arg = operation === 'unlink' ? target : '--reason'): string {
      const line = stdout.split('\n').find((one) => one.startsWith('    ctxdoc --store=') && one.includes(` ${operation} ${bulk}${arg === '' ? '' : ` ${arg}`}`));
      expect(line).toBeDefined();
      return (line ?? '').trim().replace(/^ctxdoc /, '').replace("'<why>'", "'Reviewed the rule.'");
    }
    async function followCommand(command: string): Promise<void> {
      const argv = execFileSync('bash', ['-c', `set -- ${command}; printf '%s\\0' "$@"`], { env, encoding: 'utf8' }).split('\0').slice(0, -1);
      expect(await cli(argv, true)).toMatchObject({ code: 0, stderr: '' });
    }
    const follow = (stdout: string, operation: string): Promise<void> => followCommand(commandFrom(stdout, operation));
    if (action === 'moved code') {
      const inQuestion = await cli(['--store', path, 'reaffirm', bulk, '--reason', 'Reviewed the rule.']);
      expect(inQuestion.code).toBe(2);
      const finish = commandFrom(inQuestion.stderr, 'reaffirm');
      await followCommand(`${commandFrom(printed.stdout, 'link', '')} ${movedTarget}`);
      await followCommand(commandFrom(printed.stdout, 'unlink', oldTarget));
      await followCommand(finish);
      expect((await check()).code).toBe(0);
      await edit('shipping.ts', 'return 1', 'return 2');
      const changed = await check();
      expect(changed.code).toBe(1);
      expect(changed.stdout.replace(/\n {6}/g, '')).toContain(`Code: ${movedTarget}: has changed`);
      return;
    }
    await follow(printed.stdout, action === 'reaffirm' ? action : 'unlink');
    const after = await check();
    expect(after.stdout).not.toContain('left the claim in doubt and names that tie');
    if (action === 'reaffirm') expect(after).toMatchObject({ code: 0, stdout: 'Nothing to review: 9 claims checked.\n' });
    else {
      expect(after.code).toBe(1);
      expect(after.stdout).toContain('Status: in doubt');
      if (action === 'missing code') await edit(pricing, 'export const BULK_QUANTITY_MOVED = 5;', 'export const BULK_QUANTITY = 5;');
      await follow((await check()).stdout, 'reaffirm');
      expect((await check()).code).toBe(0);
      if (action === 'unlink') {
        expect((await cli(['--store', path, 'link', bulk, target])).code).toBe(0);
        const again = await check();
        expect(again.code).toBe(1);
        await follow(again.stdout, 'reaffirm');
        expect((await check()).code).toBe(0);
        expect((await cli(['--store', path, 'unlink', bulk, target, '--reason', 'Reviewed the rule.'], true)).code).toBe(0);
        expect((await cli(['--store', path, 'link', bulk, target])).code).toBe(0);
        expect((await check()).code).toBe(0);
      }
    }
  }, 20_000);

  it('gives applicable advice when only an answer was saved', async () => {
    const store = createDirectoryStore(at('.contextdoc'));
    const system = systemEnvironment(workspace);
    const context: ConfirmContext = { store, anchoring: createAnchoring(workspace), clock: system.clock, ids: system.ids, nameInGit: () => Promise.resolve('Pedro Example') };
    await confirmClaim(context, await askToConfirm(context, bulk));
    const target = `${pricing}#BULK_QUANTITY`;
    await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
    const question = await askToUnlink(context, { claim: bulk, targets: [target], tests: [], reason: 'Reviewed the rule.' });
    const notSaved: typeof store = { ...store, write: (kind, ...args) => kind === 'capability' ? Promise.reject(new CommandError('no room')) : store.write(kind, ...args) };
    const caught: unknown = await unlinkClaim({ ...context, store: notSaved }, question).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(CommandError);
    if (!(caught instanceof CommandError)) throw new Error('answer was saved');
    expect(caught.problems.join()).toContain('to check the claim');
    expect(caught.problems.join()).not.toContain('what the first record left in doubt');
    await edit(pricing, 'BULK_QUANTITY = 6', 'BULK_QUANTITY = 5');
    expect((await run('check')).code).toBe(0);
  });

  it('is in doubt in every place that prints it, which say since which record, also when the code goes back', async () => {
    const context: ConfirmContext = {
      store: createDirectoryStore(at('.contextdoc')),
      anchoring: createAnchoring(workspace),
      clock: { now: () => new Date('2026-12-27T09:00:00Z') },
      ids: systemEnvironment(workspace).ids,
      nameInGit: () => Promise.resolve('Pedro Example'),
    };
    await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
    const question = await askToUnlink(context, { claim: bulk, targets: [`${pricing}#BULK_QUANTITY`], tests: [], reason: 'It is not in this rule.' });
    const { changeFile } = await unlinkClaim(context, question);
    await edit(pricing, 'BULK_QUANTITY = 6', 'BULK_QUANTITY = 5');
    expect(await inDoubt()).toEqual([bulk]);
    const why = `a tie was let go in ${changeFile} while the claim was in doubt, or while some of its code could not be read or compared: it stays in doubt until a person on the list of who can answer says that it is still true, also if everything goes back to what it was`;
    const [check, lint] = [await run('check'), await run('lint')];
    expect([check.code, lint.code]).toEqual([1, 0]);
    expect(check.stdout).toContain(`\n  Status: in doubt\n  Records: ${why}\n`);
    expect((await run('show', 'order-pricing')).stdout).toContain(`\n  - In doubt: ${why}\n`);
    expect((await run('show', 'order-pricing', '--json')).stdout).toContain(`"letGo": "${why}"`);
    for (const text of [await view(), await view('technical')]) expect(text).toContain(why);
  });
});

describe('a claim that was answered by somebody who was never on the list', () => {
  it('is in doubt in every command, with the name, and is good again when the record of the list is back', async () => {
    const context: ConfirmContext = {
      store: createDirectoryStore(at('.contextdoc')),
      anchoring: createAnchoring(workspace),
      clock: { now: () => new Date('2026-12-20T09:00:00Z') },
      ids: systemEnvironment(workspace).ids,
      nameInGit: () => Promise.resolve('Marta Example'),
    };
    await confirmClaim(context, await askToConfirm(context, bulk));
    expect(await statuses()).toEqual([[bulk, 'confirmed'], [tax, 'inferred'], [rounding, 'inferred']]);
    const { name } = peopleRecord({ id: 'a1', list: ['Marta Example'] });
    const record = at(`.contextdoc/changes/${name}.yaml`);
    const list = await readFile(record, 'utf8');
    await rm(record);
    expect(await inDoubt()).toEqual([bulk]);
    const why = 'was answered by Marta Example, whom no change record ever added to the list of who can answer. Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start';
    const [check, lint, show, json, ofFile] = [await run('check'), await run('lint'), await run('show', 'order-pricing'), await run('show', 'order-pricing', '--json'), await run('show', '--file', pricing)];
    expect([check.code, lint.code]).toEqual([1, 1]);
    for (const { stdout } of [check, lint, show, json, ofFile]) expect(stdout).toContain(why);
    for (const text of [await view(), await view('technical')]) expect(text).toContain(why);
    await writeFile(record, list);
    expect(await inDoubt()).toEqual([]);
    expect((await run('check')).code).toBe(0);
  });
});

describe('a claim that is not checked', () => {
  const broken = 'export function free() { return ; ) }\n';
  const breakPricing = async (): Promise<void> => { await writeFile(at(pricing), `${await readFile(at(pricing), 'utf8')}\n${broken}`); };
  const [notChecked, asStored] = [[[bulk, 'not-checked'], [tax, 'not-checked'], [rounding, 'not-checked']], [[bulk, 'inferred'], [tax, 'inferred'], [rounding, 'inferred']]];

  async function confirmBulk(): Promise<void> {
    const context = {
      store: createDirectoryStore(at('.contextdoc')),
      anchoring: createAnchoring(workspace),
      clock: { now: () => new Date('2026-12-20T09:00:00Z') },
      ids: systemEnvironment(workspace).ids,
      nameInGit: () => Promise.resolve('Marta Example'),
    };
    await confirmClaim(context, await askToConfirm(context, bulk));
  }

  it('is each one tied to a file with an error, and no other, until the file is mended', async () => {
    const source = await readFile(at(pricing), 'utf8');
    const before = await stored();
    await breakPricing();
    expect(await statuses()).toEqual(notChecked);
    const reason = new RegExp(`^ {2}- Not checked: ${pricing}#BULK_QUANTITY: BULK_QUANTITY in ${pricing} cannot be read: line \\d+: `, 'm');
    expect((await run('show', 'order-pricing')).stdout).toMatch(reason);
    for (const text of [await view(), await view('technical')]) expect(text.replaceAll('\\', '')).toMatch(reason);
    expect((await run('show')).stdout).toMatch(/^customer-notice \(3 claims: 3 inferred\): .*\norder-placement \(3 claims: 3 inferred\): .*\norder-pricing \(3 claims: 3 not-checked\): Order price\n$/);
    expect((await run('check')).stdout).toMatch(/\n3 of 9 claims to review\.\n$/);

    await writeFile(at(pricing), source);
    expect(await statuses()).toEqual(asStored);
    expect((await run('check')).code).toBe(0);
    expect(await stored()).toEqual(before);
    await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
    expect(await inDoubt()).toEqual([bulk]);
  });

  it('is in doubt when another piece of its code changed, and both are told', async () => {
    await breakPricing();
    await edit(`${app}/src/money.ts`, 'export function percentOf', 'export function percentageOf');
    expect(await statuses()).toEqual([[bulk, 'in-doubt'], [tax, 'not-checked'], [rounding, 'in-doubt']]);
    const { stdout } = await run('show', 'order-pricing');
    expect(stdout).toContain(`  - In doubt: ${app}/src/money.ts#percentOf: the code is no longer there\n`);
    expect(stdout).toContain(`  - Not checked: ${pricing}#BULK_QUANTITY: BULK_QUANTITY in ${pricing} cannot be read: line `);
  });

  it('is one with a value of a newer version, and it says to update', async () => {
    // Its record too, or the claim would not be what it says.
    for (const [file, text] of await stored()) {
      if (text.includes('#BULK_QUANTITY')) await writeFile(file, text.replaceAll(/(#BULK_QUANTITY\n +mode: body\n +fingerprint: )ts1:/g, '$1ts9:'));
    }
    expect(await statuses()).toEqual([[bulk, 'not-checked'], [tax, 'inferred'], [rounding, 'inferred']]);
    expect((await run('show', 'order-pricing')).stdout).toContain('(ts9) that this version does not have. Update ContextDoc to check it\n');
  });

  it('is never said to be confirmed, and says who did it last', async () => {
    await confirmBulk();
    expect(await statuses()).toEqual([[bulk, 'confirmed'], [tax, 'inferred'], [rounding, 'inferred']]);
    expect((await run('check')).code).toBe(0);
    await breakPricing();
    expect(await statuses()).toEqual(notChecked);
    const last = 'Last confirmed by Marta Example on 2026-12-20, which says nothing of its code as it is now';
    expect((await run('check')).stdout).toContain(`\n  ${last}\n`);
    for (const text of [(await run('show', 'order-pricing')).stdout, (await run('show', '--file', pricing)).stdout, await view(), await view('technical')]) {
      expect(text).toContain(`\n  - ${last}\n`);
      expect(text.replaceAll(last, '')).not.toMatch(/confirmed/i);
    }
    await rm(at('.git'), { recursive: true });
    expect((await run('show')).stdout).not.toContain('confirmed');
    expect((await run('show', 'order-pricing')).stdout).toContain(`- ${bulk} [not-checked]`);
    expect((await run('render')).code).toBe(0);
    expect(await view()).toContain(`_(not-checked, ${bulk})_\n  - ${last}\n`);
  });

  it('is none when only a test cannot be read, which is told', async () => {
    const test = `${app}/test/pricing.test.ts`;
    await writeFile(at(test), broken);
    expect(await statuses(test)).toEqual(asStored);
    expect((await run('check')).code).toBe(1);
    expect((await run('show', 'order-pricing')).stdout).toContain(`  - To review: ${test}#applies the tax after the discount: "applies the tax after the discount" in ${test} cannot be read: line 1: `);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is each one tied to a file that the system does not let read, and the rest are shown', async () => {
    await chmod(at(pricing), 0o000);
    expect(await run('show', 'order-pricing')).toMatchObject({ code: 0, stderr: '' });
    expect(await statuses(`${app}/src/money.ts`)).toEqual(notChecked);
    expect((await run('show', 'order-pricing')).stdout).toContain(`  - Not checked: ${pricing}#priceOrder: EACCES: permission denied`);
    // The views go into the repository: nothing of this computer is written in them.
    expect(await view('technical')).toContain('EACCES: permission denied');
    expect(await view('technical')).not.toContain(workspace);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is each one when the system does not let the root of the repository be read, and no view has a path of this computer', async () => {
    const paths = [['.', 'the root of the repository'], [app, `'${app}'`]] as const;
    for (const [folder, said] of paths) {
      await chmod(at(folder), 0o300);
      try {
        expect((await run('render')).code).toBe(0);
        const { stdout } = await run('show', 'order-pricing');
        expect(stdout).toContain(`  - Not checked: ${pricing}#priceOrder: EACCES: permission denied, scandir ${said}\n`);
        for (const text of [stdout, await view(), await view('technical')]) {
          expect(text.match(/not-checked/g)).toHaveLength(3);
          expect(text).not.toContain(workspace);
        }
      } finally {
        await chmod(at(folder), 0o700);
      }
    }
  });
});

it('without a git repository, show says that every claim tied to code is not checked, and why', async () => {
  await rm(at('.git'), { recursive: true });
  await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
  const why = 'The code was not looked at, so no claim that is tied to code was checked: cannot read the root of the repository: this folder is not in a git repository. Run ctxdoc inside one\n';
  for (const args of [['show'], ['show', 'order-pricing']]) {
    const { code, stdout, stderr } = await run(...args);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout.endsWith(`\n${why}`)).toBe(true);
    expect(stdout).not.toMatch(/in-doubt|inferred/);
    expect(stdout).toContain('not-checked');
    const json = await run(...args, '--json');
    expect(json).toMatchObject({ code: 0, stderr: `ctxdoc: ${why}` });
    expect(() => JSON.parse(json.stdout) as unknown).not.toThrow();
  }
  await edit('.contextdoc/capabilities/order-pricing.yaml', 'text: Five or more', 'text: Six or more');
  expect((await run('show', 'order-pricing')).stdout).toContain(`- ${bulk} [in-doubt]`);
  expect((await run('show', 'order-pricing')).stdout).toContain(`- ${rounding} [not-checked]`);
  expect((JSON.parse((await run('show', 'order-pricing', '--json')).stdout) as ShownCapability).claims.map(({ status }) => status)).toEqual(['in-doubt', 'not-checked', 'not-checked']);
});

it('render works without a git repository, and it and the views say that the code was not looked at', async () => {
  await rm(at('.git'), { recursive: true });
  await edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');
  const { code, stdout, stderr } = await run('render');
  expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
  expect(stdout).toMatch(/\nWrote views\/order-pricing\.technical\.md\nThe code was not looked at, so no claim that is tied to code was checked: cannot read the root of the repository: .*\n$/);
  for (const text of [await view(), await view('technical')]) {
    expect(text).toContain('\n\nThe code was not looked at, so no claim that is tied to code was checked.\n\n## Rules\n');
    expect(text.match(/_\(not-checked, /g)).toHaveLength(3);
  }
  await edit('.contextdoc/capabilities/order-pricing.yaml', 'text: Five or more', 'text: Six or more');
  expect((await run('render', 'order-pricing')).code).toBe(0);
  expect(await view()).toContain(`_(in-doubt, ${bulk})_`);
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('what the system does not let read is named with no path of this computer', () => {
  it('in show --file, a folder on the way', async () => {
    await chmod(at(`${app}/src`), 0o600);
    try {
      const { code, stdout, stderr } = await run('show', '--file', pricing);
      expect({ code, stdout }).toEqual({ code: 2, stdout: '' });
      expect(stderr).toBe(`ctxdoc: EACCES: permission denied, realpath '${pricing}'\n`);
    } finally {
      await chmod(at(`${app}/src`), 0o700);
    }
  });

  it('the folder of the capabilities', async () => {
    await chmod(at('.contextdoc/capabilities'), 0o000);
    try {
      for (const args of [['check'], ['lint'], ['show'], ['show', 'order-pricing'], ['show', '--file', pricing], ['render']]) {
        const { code, stdout, stderr } = await run(...args);
        expect({ code, stdout }, args.join(' ')).toEqual({ code: 2, stdout: '' });
        expect(stderr).toBe('ctxdoc: the store cannot be read: there is no permission to read capabilities/\n  capabilities: give that permission back\n');
      }
    } finally {
      await chmod(at('.contextdoc/capabilities'), 0o700);
    }
  });

  it('a file whose name has what a replacement gives a meaning to', async () => {
    const odd = "a$&$'b.ts";
    await writeFile(at(odd), 'export const a = 1;\n');
    await chmod(at(odd), 0o000);
    const { code, stderr } = await run('link', bulk, odd);
    expect(code).toBe(2);
    expect(stderr).toBe(`ctxdoc: EACCES: permission denied, open '${odd}'\n`);
  });

  it('a file of a repository whose root git gives by a link', async () => {
    await symlink(workspace, at('by-a-link'), 'dir');
    await chmod(at(pricing), 0o000);
    const real = systemEnvironment(workspace, { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() });
    let stdout = '';
    const root = (): Promise<string> => Promise.resolve(at('by-a-link'));
    await runCli(['show', 'order-pricing'], { ...real, git: { ...real.git, root }, stdout: (text) => { stdout += text; } });
    expect(stdout).toContain(`  - Not checked: ${pricing}#priceOrder: EACCES: permission denied, open a path outside the repository\n`);
    expect(stdout).not.toContain(workspace);
  });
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

it('a claim whose record is there and cannot be read is in doubt everywhere, with its file, also when somebody changed its text', async () => {
  const record = '.contextdoc/changes/2026-12-17-chg-00000001.yaml';
  await writeFile(at(record), '');
  await edit('.contextdoc/capabilities/order-pricing.yaml', 'text: Five or more', 'text: Six or more');
  expect(await statuses()).toEqual([[bulk, 'in-doubt'], [tax, 'inferred'], [rounding, 'inferred']]);
  const why = 'refers to change chg-00000001, and changes/2026-12-17-chg-00000001.yaml cannot be read: mend that file first';
  expect((await run('show', 'order-pricing')).stdout).toContain(`  - In doubt: it ${why}\n`);
  expect(await view('technical')).toContain('cannot be read: mend that file first');
  expect((await run('check')).stdout).toContain(`capabilities/order-pricing.yaml: claim ${bulk} ${why}\n`);
});

describe('changes/ that cannot be read', () => {
  const commands = [['check'], ['lint'], ['show'], ['show', 'order-pricing'], ['show', '--file', pricing], ['show', '--json'], ['render']];

  async function expectRefused(message: string, todo: string): Promise<void> {
    for (const args of commands) {
      expect(await run(...args), args.join(' ')).toEqual({ code: 2, stdout: '', stderr: `ctxdoc: the store cannot be read: ${message}\n  changes: ${todo}\n` });
    }
  }

  it('is refused by the commands that read it when it is a file, and no view is written', async () => {
    await rename(at('.contextdoc/changes'), at('moved'));
    await writeFile(at('.contextdoc/changes'), 'x\n');
    const before = await stored();
    await expectRefused('changes is not a folder', 'take it out of there, and put the folder back in its place, for example from git');
    expect(await stored()).toEqual(before);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is refused by the commands that read it when there is no permission to read it, and no view is written', async () => {
    const before = await stored();
    await chmod(at('.contextdoc/changes'), 0o000);
    try {
      await expectRefused('there is no permission to read changes/', 'give that permission back');
    } finally {
      await chmod(at('.contextdoc/changes'), 0o700);
    }
    expect(await stored()).toEqual(before);
  });
});

it.each(['changes', 'views'])('claim add, link and render save nothing when %s is a file, and say what to do', async (folder) => {
  for (const args of [['config', 'user.email', 'ada@example.com'], ['commit', '--quiet', '--allow-empty', '-m', 'Start']]) {
    execFileSync('git', args, { cwd: workspace });
  }
  await rename(at(`.contextdoc/${folder}`), at('moved'));
  await writeFile(at(`.contextdoc/${folder}`), 'x\n');
  const before = await stored();
  for (const args of [
    ['claim', 'add', 'order-pricing', '--kind', 'rule', '--audience', 'both', '--text', 'A gift card has no discount.', '--source', 'ticket:SHOP-20'],
    ['link', bulk, `${app}/src/money.ts`],
    ['render'],
  ]) {
    expect(await run(...args), args.join(' ')).toEqual({
      code: 2,
      stdout: '',
      stderr: `ctxdoc: the store cannot be read: ${folder} is not a folder\n  ${folder}: take it out of there, and put the folder back in its place, for example from git\n`,
    });
  }
  expect(await stored()).toEqual(before);
});
