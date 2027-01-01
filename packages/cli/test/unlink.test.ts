import { execFileSync } from 'node:child_process';
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandError } from '@contextdoc/core';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment, type Answer, type Terminal } from '../src/index.js';

// The command unlink with the sample app, its store and the real git. The terminal is a false one here: unlink-terminal.test.ts has a real
// one. What can be let go, and what is stored, is in the tests of the core.

const fixtures = join(import.meta.dirname, '..', '..', '..', 'fixtures');
const [bulk, tax] = ['clm-00000002', 'clm-00000004'];
const app = 'fixtures/sample-app';
const [pricing, money, tests] = [`${app}/src/pricing.ts`, `${app}/src/money.ts`, `${app}/test/pricing.test.ts`];
const [order, quantity, discount, percent] = [`${pricing}#priceOrder`, `${pricing}#BULK_QUANTITY`, `${pricing}#BULK_DISCOUNT_PERCENT`, `${money}#percentOf`];
const [takes, charges, addsUp, others] = ['takes 10 % off from five copies of the same title', 'charges full price below five copies of a title', 'adds up copies of the same title across lines', 'does not add up copies of different titles'].map((title) => `${tests}#${title}`) as [string, string, string, string];
const taxTest = `${tests}#applies the tax after the discount`;
const capability = '.contextdoc/capabilities/order-pricing.yaml';
const reason = 'It has nothing to do with this.';
let workspace: string;
const at = (path: string): string => join(workspace, ...path.split('/'));
const git = (...args: string[]): unknown => execFileSync('git', args, { cwd: workspace, env: env() });

// Without the git of whoever runs the tests, nor the marks of an agent that runs them.
const env = (): Record<string, string | undefined> => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: join(workspace, 'no-such-config'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: tmpdir(),
  CLAUDECODE: undefined,
  CLAUDE_CODE_CHILD_SESSION: undefined,
  CODEX_CI: undefined,
});

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-unlink-')));
  git('init', '--quiet');
  git('config', 'user.name', 'Pedro Example');
  git('config', 'user.email', 'pedro@example.com');
  git('commit', '--quiet', '--allow-empty', '-m', 'Start');
  await mkdir(at(app), { recursive: true });
  for (const folder of ['src', 'test']) await cp(join(fixtures, 'sample-app', folder), at(`${app}/${folder}`), { recursive: true });
  await cp(join(fixtures, 'sample-store'), at('.contextdoc'), { recursive: true });
  const people = peopleRecord({ id: 'a1', list: ['Ada Example', 'Pedro Example'] });
  await writeFile(join(at('.contextdoc'), 'changes', `${people.name}.yaml`), people.text);
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  /** What was on the screen when it asked, with the question. None when it did not ask. */
  asked: string[];
}

interface Options {
  answer?: Answer | (() => Promise<Answer>);
  terminal?: Partial<Terminal>;
  extra?: Record<string, string>;
  withoutRepository?: boolean;
}

const [yes, no]: [Answer, Answer] = [{ is: 'typed', text: 'y' }, { is: 'typed', text: 'n' }];

async function run(args: string[], { answer = yes, terminal, extra = {}, withoutRepository = false }: Options = {}): Promise<Run> {
  let [stdout, stderr] = ['', ''];
  const asked: string[] = [];
  const system = systemEnvironment(workspace, { ...env(), ...extra });
  const code = await runCli(args, {
    ...system,
    ...(withoutRepository && { git: { ...system.git, root: () => Promise.reject(new CommandError('No repository')) } }),
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    terminal: {
      input: true,
      columns: () => 80,
      ask: (question) => {
        asked.push(stdout + question);
        return typeof answer === 'function' ? answer() : Promise.resolve(answer);
      },
      ...terminal,
    },
  });
  return { code, stdout, stderr, asked };
}
const testArgs = (its: readonly string[]): string[] => its.flatMap((test) => ['--test', test]);
const unlink = (ties: { id?: string; code?: string[]; tests?: string[] }, options?: Options): Promise<Run> =>
  run(['unlink', ties.id ?? bulk, ...(ties.code ?? []), ...testArgs(ties.tests ?? []), '--reason', reason], options);

async function stored(): Promise<[string, string][]> {
  const entries = await readdir(at('.contextdoc'), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(file, 'utf8')]));
}

async function edit(path: string, from: string, to: string): Promise<void> {
  const before = (await readFile(at(path), 'utf8')).replaceAll('\r\n', '\n');
  expect(before).toContain(from);
  await writeFile(at(path), before.replace(from, () => to));
}
const otherQuantity = (): Promise<void> => edit(pricing, 'BULK_QUANTITY = 5', 'BULK_QUANTITY = 6');

/** What the claim is in show, which is where a person looks. */
async function shown(id = bulk): Promise<string> {
  const { stdout } = await run(['show', 'order-pricing'], { terminal: { columns: () => undefined } });
  return stdout.split(/^(?=- )/m).find((part) => part.startsWith(`- ${id} `)) ?? '';
}
/** What was printed, with each line that goes on put back in its own. */
const joined = (printed: string): string => printed.replace(/\n {6}/g, '');
const whole = ({ asked }: Run): string => joined(asked[0] ?? '');
const prompt = (result: Run): string => whole(result).split('\n').at(-1) ?? '';

describe('retirement through the answer terminal', () => {
  const reason = 'The discount is no longer offered.';
  const args = ['retire', bulk, '--reason', reason];

  it('shows the ties and the irreversible choice before asking, and saves nothing on no', async () => {
    const before = await stored();
    const result = await run(args, { answer: no });
    expect(result).toMatchObject({ code: 1, stderr: '' });
    expect(result.asked).toHaveLength(1);
    const question = whole(result);
    expect(question).toContain(`has not changed): ${order}`);
    expect(question).toContain('Its code is there and has not changed.');
    expect(question).toContain(`Reason: ${reason}`);
    expect(question).toContain('A yes takes this claim out of show, and out of the views the next time ctxdoc render runs. check no longer looks at its code. It stays in the list of retired claims.');
    expect(question.indexOf('Retiring cannot be undone')).toBeLessThan(question.indexOf(`Retire ${bulk}?`));
    expect(question.indexOf('Retiring cannot be undone')).toBeGreaterThan(question.indexOf(`Reason: ${reason}`));
    const help = (await run(['retire', '--help'])).stdout.replace(/\s+/g, ' ');
    expect(help).toMatch(/Keeps the claim and records who retired it, when and why\..*Retiring cannot be undone\. If it was a mistake, write a new claim\./);
    expect(await stored()).toEqual(before);
  });

  it('names the missing reason and does not ask', async () => {
    const result = await run(['retire', bulk]);
    expect(result).toMatchObject({ code: 2, asked: [] });
    expect(joined(result.stderr)).toContain('give --reason');
  });

  it('retires outside a repository without saying its code has not changed', async () => {
    const result = await run(args, { withoutRepository: true });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const screen = whole(result);
    expect(screen).toContain(`not checked: no repository): ${order}`);
    expect(screen).toContain('Status now: not-checked\n  Its ties were not checked because there is no repository.');
    expect(screen).not.toContain('has not changed');
  });

  it('does not say also when the records of its ties are the only cause', async () => {
    const text = await readFile(at(capability), 'utf8');
    const [tie = ''] = new RegExp(` +- target: ${order}\n +mode: body\n.*\n(?= +tests:\n +- target: ${taxTest})`).exec(text) ?? [];
    expect(tie).not.toBe('');
    await edit(capability, `${tie}    tests:\n      - target: ${taxTest}`, `    tests:\n      - target: ${taxTest}`);
    await edit(capability, 'anchors:\n    tests:', 'anchors: []\n    tests:');
    const result = await run(['retire', tax, '--reason', reason], { answer: no });
    expect(result).toMatchObject({ code: 1, stderr: '' });
    expect(whole(result)).toContain('Status now: in-doubt, not tied\n  Its records disagree about its ties: see above.\nReason:');
    expect(whole(result)).not.toContain('Its records also disagree');
  });

  it('shows who confirmed the text when it matches, and the old text only when it was edited', async () => {
    expect((await run(['confirm', bulk])).code).toBe(0);
    await otherQuantity();
    const first = whole(await run(args, { answer: no }));
    expect(first).toContain('Last confirmed by Pedro Example');
    expect(first).toContain('Status now: in-doubt');
    expect(first).toContain('One tie changed or is not there: see above');
    expect(first).not.toContain('Its code is there and has not changed.');
    const original = 'Five or more copies of the same title get 10% off that title.';
    await edit(capability, original, 'The discount wording was edited.');
    const changed = whole(await run(args, { answer: no }));
    expect(changed).toContain('The text in the claim is not the text that was confirmed');
    expect(changed).toContain(`Confirmed text: ${original}`);
    expect(changed).not.toMatch(/Last confirmed by|put back|A yes stores|what comes first/);
  });

  it('states the cause of the last missing answer without giving reaffirm or hand-edit advice', async () => {
    const confirmed = await run(['confirm', bulk]);
    const record = /changes\/[^\s]+\.yaml/.exec(joined(confirmed.stdout))?.[0] ?? '';
    expect(record).toMatch(/^changes\//);
    await rm(at(`.contextdoc/${record}`));
    const question = whole(await run(args, { answer: no }));
    expect(question).toContain('which has no change record');
    expect(question).not.toMatch(/put back|A yes stores|ctxdoc reaffirm|what comes first/);
  });

  it.each([40, 80])('keeps the retirement footer on the last 24 rows at %i columns with 30 changed and 30 missing ties', async (columns) => {
    const path = `${app}/src/many.ts`;
    const addresses = Array.from({ length: 60 }, (_, i) => `export const tie${String(i)} = 0;`);
    await writeFile(at(path), addresses.join('\n'));
    expect((await run(['link', bulk, ...addresses.map((_, i) => `${path}#tie${String(i)}`)])).code).toBe(0);
    await writeFile(at(path), addresses.slice(0, 30).map((line) => line.replace(' = 0', ' = 1')).join('\n'));
    const result = await run(args, { answer: no, terminal: { columns: () => columns } });
    expect(result).toMatchObject({ code: 1, stderr: '' });
    const screen = joined((result.asked[0] ?? '').split('\n').slice(-24).join('\n'));
    for (const line of ['Claim text:', 'Status now: in-doubt', '60 of its ties changed or are not there: see above', `Reason: ${reason}`, 'Retiring cannot be undone.']) expect(screen).toContain(line);
  }, 20_000);

  it('refuses an agent, an off-list name, an empty reason and e-mail arguments without a question or write', async () => {
    const before = await stored();
    const email = 'reader@example.test';
    const refused = [
      await run(args, { extra: { CODEX_CI: '1' } }),
      await run(['retire', bulk, '--reason', '']),
      await run(['retire', bulk, '--reason', email]),
      await run(['retire', bulk, '--reason', 'Some', email]),
      await run(['retire', bulk, '--reason', 'Some', `--${email}`]),
      await run(['retire', email, '--reason', reason]),
    ];
    git('config', 'user.name', 'Marta Example');
    refused.push(await run(args));
    for (const result of refused) {
      expect(result).toMatchObject({ code: 2, asked: [] });
      expect(result.stdout + result.stderr).not.toContain(email);
    }
    expect(await stored()).toEqual(before);
  });

  it('keeps retired claims out of active show output and views, and lists the recorded retirement', async () => {
    expect((await run(['render', 'order-pricing'])).code).toBe(0);
    const product = at('.contextdoc/views/order-pricing.product.md');
    const beforeRender = await readFile(product, 'utf8');
    expect(beforeRender).toContain(bulk);
    expect(await run(args)).toMatchObject({ code: 0, stderr: '' });
    expect(await readFile(product, 'utf8')).toBe(beforeRender);
    const active = await run(['show', 'order-pricing']);
    expect(active.stdout).not.toContain(bulk);
    expect(active.stdout).toContain('Retired claims: 1. To list it:');
    expect(active.stdout.indexOf('Retired claims: 1')).toBeGreaterThan(active.stdout.indexOf('Claims:\n'));
    expect(active.stdout.indexOf('Retired claims: 1')).toBeGreaterThan(active.stdout.lastIndexOf('\n- clm-'));
    expect(active.stdout).toContain('ctxdoc show order-pricing --retired');
    const activeJson = await run(['show', 'order-pricing', '--json']);
    expect(activeJson.stdout).not.toContain(bulk);
    expect(JSON.parse(activeJson.stdout)).toMatchObject({ retiredCount: 1, retiredCommand: 'ctxdoc show order-pricing --retired' });
    for (const json of [[], ['--json']]) {
      expect((await run(['show', '--file', pricing, ...json])).stdout).not.toContain(bulk);
    }
    const rendered = await run(['render', 'order-pricing']);
    expect(rendered.code).toBe(0);
    for (const audience of ['product', 'technical']) {
      expect(await readFile(at(`.contextdoc/views/order-pricing.${audience}.md`), 'utf8')).not.toContain(bulk);
    }
    const checked = await run(['check']);
    expect(checked.code).toBe(0);
    expect(checked.stdout).not.toContain(bulk);
    const retired = await run(['show', 'order-pricing', '--retired', '--json']);
    expect(retired).toMatchObject({ code: 0, stderr: '' });
    const listing = JSON.parse(retired.stdout) as { claims: { text: string; recordedAt: string }[] };
    expect(listing).toMatchObject({ claims: [{ id: bulk, retiredBy: 'Pedro Example', why: reason }] });
    expect(listing.claims[0]?.text).toContain('10% off');
    expect(listing.claims[0]?.recordedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect((await run(['show', 'order-pricing', '--retired'])).stdout).toContain('Retired by Pedro Example on');
    const refused = await run(args);
    expect(refused).toMatchObject({ code: 2, asked: [] });
    expect(joined(refused.stderr)).toContain(`${bulk} is retired. To bring back what it said, write a new claim`);
  });

  it.each(['confirmed by hand', 'inferred by hand', 'missing record', 'discarded record', 'off-list author'] as const)(
    'shows an unverified retirement in doubt in every reader: %s', async (kind) => {
      let repair: string;
      if (kind === 'confirmed by hand' || kind === 'inferred by hand') {
        const status = kind === 'confirmed by hand' ? 'confirmed' : 'inferred';
        if (status === 'confirmed') expect((await run(['confirm', bulk])).code).toBe(0);
        await edit(capability, `status: ${status}`, 'status: retired');
        repair = `put back "${status}"`;
      } else {
        const retirement = await run(args);
        expect(retirement.code).toBe(0);
        const record = /changes\/[^\s]+\.yaml/.exec(joined(retirement.stdout))?.[0] ?? '';
        expect(record).toMatch(/^changes\//);
        const file = `.contextdoc/${record}`;
        if (kind === 'missing record') {
          await rm(at(file));
          repair = 'has no change record';
        } else if (kind === 'discarded record') {
          await edit(file, 'status: applied', 'status: discarded');
          repair = `${record} was discarded`;
        } else {
          await edit(file, 'name: Pedro Example', 'name: Marta Example');
          repair = 'ctxdoc people add';
        }
      }

      const cause = 'no record that counts says who retired it';
      for (const command of [['show', 'order-pricing'], ['show', '--file', pricing]]) {
        const human = await run(command);
        const json = await run([...command, '--json']);
        expect.soft(human.code, command.join(' ')).toBe(0);
        expect.soft(joined(human.stdout), command.join(' ')).toContain(`- ${bulk} [in-doubt]`);
        expect.soft(joined(human.stdout), command.join(' ')).toContain(cause);
        expect.soft(human.stdout).not.toContain('Retired claims:');
        type Reading = { claims: { id: string; status: string; why?: { records: string[] } }[]; retiredCount?: number };
        const data = JSON.parse(json.stdout) as Reading | Reading[];
        const shown = Array.isArray(data) ? data[0] : data;
        const disputed = shown?.claims.find(({ id }) => id === bulk);
        expect.soft(json.code, command.join(' ')).toBe(0);
        expect.soft(disputed?.status, command.join(' ')).toBe('in-doubt');
        expect.soft(disputed?.why?.records.join(), command.join(' ')).toContain(cause);
        expect.soft(disputed?.why?.records.join(), command.join(' ')).toContain(repair);
        expect.soft(shown).not.toHaveProperty('retiredCount');
        if (kind === 'confirmed by hand') {
          expect.soft(human.stdout).not.toMatch(/confirmed by Pedro Example/i);
          expect.soft(disputed).not.toHaveProperty('provenance.confirmedBy');
          expect.soft(disputed).not.toHaveProperty('provenance.confirmedAt');
        }
      }
      expect((await run(['render', 'order-pricing'])).code).toBe(0);
      for (const audience of ['product', 'technical']) {
        const view = await readFile(at(`.contextdoc/views/order-pricing.${audience}.md`), 'utf8');
        expect.soft(view).toContain(`_(in-doubt, ${bulk})_`);
        expect.soft(view).toContain(cause);
        if (kind === 'confirmed by hand') expect.soft(view).not.toMatch(/confirmed by Pedro Example/i);
      }
      const checked = await run(['check']);
      expect.soft(checked.code).toBe(1);
      expect.soft(checked.stdout).toContain(`${bulk}:`);
      expect.soft(checked.stdout).toContain('Status: in doubt');
      expect.soft(joined(checked.stdout)).toContain(cause);
      const lint = await run(['lint']);
      expect.soft(lint.code).toBe(1);
      expect.soft(joined(lint.stdout)).toContain(repair);
      if (kind === 'missing record') {
        expect.soft(joined(lint.stdout)).toContain('If it was meant to be retired, retire it:');
        expect.soft(joined(lint.stdout)).not.toContain('Then retire it again');
      }
      const listed = await run(['show', 'order-pricing', '--retired']);
      expect.soft(listed).toMatchObject({ code: 0 });
      expect.soft(listed.stdout).toContain('Retired claims: none');
      expect.soft(JSON.parse((await run(['show', 'order-pricing', '--retired', '--json'])).stdout)).toMatchObject({ claims: [] });

      const before = await stored();
      for (const command of [
        ['link', bulk, quantity], ['unlink', bulk, order, '--reason', reason], ['confirm', bulk],
        ['reaffirm', bulk, '--reason', reason], ['correct', bulk, '--text', 'New text.', '--reason', reason], args,
      ]) {
        const refusal = await run(command);
        expect(refusal).toMatchObject({ code: 2, asked: [] });
        expect(joined(refusal.stderr)).toContain(`${bulk} says retired, but ${cause}`);
        if (kind.endsWith('by hand')) expect(joined(refusal.stderr)).toContain('in capabilities/order-pricing.yaml');
      }
      expect(await stored()).toEqual(before);
      if (kind === 'off-list author') {
        expect((await run(['people', 'add', 'Marta Example'])).code).toBe(0);
        expect((await run(['lint'])).code).toBe(0);
        const checkedAgain = await run(['check']);
        expect(checkedAgain.code).toBe(0);
        expect(checkedAgain.stdout).not.toContain(bulk);
        for (const command of [['show', 'order-pricing'], ['show', '--file', pricing]]) {
          for (const options of [[], ['--json']]) {
            const result = await run([...command, ...options]);
            expect(result.code).toBe(0);
            expect(result.stdout).not.toContain(bulk);
          }
        }
        expect(JSON.parse((await run(['show', 'order-pricing', '--json'])).stdout)).toMatchObject({ retiredCount: 1 });
        expect((await run(['render', 'order-pricing'])).code).toBe(0);
        for (const audience of ['product', 'technical']) {
          expect(await readFile(at(`.contextdoc/views/order-pricing.${audience}.md`), 'utf8')).not.toContain(bulk);
        }
        expect((await run(['show', 'order-pricing', '--retired'])).stdout).toContain('Retired by Marta Example');
        expect(JSON.parse((await run(['show', 'order-pricing', '--retired', '--json'])).stdout)).toMatchObject({
          claims: [{ id: bulk, retiredBy: 'Marta Example' }],
        });
      }
    }, 20_000,
  );

  it('explains how to retire again when the last retirement record is lost for ever', async () => {
    expect((await run(['confirm', bulk])).code).toBe(0);
    const retired = await run(args);
    expect(retired.code).toBe(0);
    const record = /changes\/[^\s]+\.yaml/.exec(joined(retired.stdout))?.[0] ?? '';
    expect(record).toMatch(/^changes\//);
    await rm(at(`.contextdoc/${record}`));
    const lint = await run(['--store', '.contextdoc', 'lint']);
    expect(lint.code).toBe(1);
    const say = joined(lint.stdout);
    expect(say).toContain('If nobody has that record');
    expect(say).toContain('the status the claim had before retirement in capabilities/order-pricing.yaml');
    expect(say).toContain(`ctxdoc --store='.contextdoc' retire ${bulk} --reason '<why>'`);
    await edit(capability, 'status: retired', 'status: confirmed');
    expect((await run(['--store', '.contextdoc', ...args])).code).toBe(0);
    expect((await run(['check'])).code).toBe(0);
    expect((await run(['lint'])).code).toBe(0);
  });

  it('points to the changed retirement record and restoring it clears the error', async () => {
    const retired = await run(args);
    const record = /changes\/[^\s]+\.yaml/.exec(joined(retired.stdout))?.[0] ?? '';
    expect(record).toMatch(/^changes\//);
    const path = `.contextdoc/${record}`;
    const original = await readFile(at(path), 'utf8');
    await edit(path, `claim: ${bulk}`, `claim: ${tax}`);
    const lint = await run(['lint']);
    expect(lint.code).toBe(1);
    expect(joined(lint.stdout)).toContain('put that record back from git as it was; if it was never about this claim, put the claim back');
    await writeFile(at(path), original);
    expect((await run(['check'])).code).toBe(0);
    expect((await run(['lint'])).code).toBe(0);
  });

  it.each(['ready', 'no list', 'unreadable record'] as const)('gives usable advice for an off-list retirement: %s', async (state) => {
    const retired = await run(args);
    const record = /changes\/[^\s]+\.yaml/.exec(joined(retired.stdout))?.[0] ?? '';
    expect(record).toMatch(/^changes\//);
    const author = "Marta O'Example";
    await edit(`.contextdoc/${record}`, 'name: Pedro Example', `name: ${author}`);
    if (state === 'no list') await rm(at('.contextdoc/changes/2026-12-17-chg-000000a1.yaml'));
    if (state === 'unreadable record') await writeFile(at('.contextdoc/changes/2026-12-17-chg-000000zz.yaml'), '[');
    const lint = await run(['--store', '.contextdoc', 'lint']);
    expect(lint.code).toBe(1);
    const say = joined(lint.stdout);
    if (state === 'ready') {
      expect(say).toContain("ctxdoc --store='.contextdoc' people");
      expect(say).toContain('shows who can answer now. If that person should be on the list');
      expect(say).toContain(String.raw`ctxdoc --store='.contextdoc' people add 'Marta O'\''Example'`);
      expect((await run(['--store', '.contextdoc', 'people', 'add', author])).code).toBe(0);
      expect((await run(['check'])).code).toBe(0);
      expect((await run(['lint'])).code).toBe(0);
    } else {
      expect(say).not.toContain("ctxdoc --store='.contextdoc' people add");
      expect(say).not.toContain('If that person should be on the list');
      expect(say).toContain(state === 'no list' ? "ctxdoc --store='.contextdoc' people start" : 'chg-000000zz.yaml.');
    }
  });

  it('lists none, refuses --retired with --file and reports the count and historical text for several retirements', async () => {
    expect((await run(['show', 'order-pricing', '--retired'])).stdout).toContain('Retired claims: none');
    expect((await run(['show', '--file', pricing, '--retired'])).code).toBe(2);
    expect((await run(args)).code).toBe(0);
    expect((await run(['retire', tax, '--reason', reason])).code).toBe(0);
    const original = 'Five or more copies of the same title get 10% off that title.';
    await edit(capability, original, 'A different wording.');
    const listing = await run(['show', 'order-pricing', '--retired']);
    expect(joined(listing.stdout)).toContain(`The text has changed since retirement. Text when retired: ${original}`);
    expect(joined(listing.stdout)).toMatch(/Retired by Pedro Example on \d{4}-\d\d-\d\d: The discount is no longer offered\./);
    expect(joined((await run(['show', 'order-pricing'])).stdout)).toContain('Retired claims: 2. To list them:');
    const selected = await run(['--store', '.contextdoc', 'show', 'order-pricing', '--json']);
    expect(JSON.parse(selected.stdout)).toMatchObject({ retiredCount: 2, retiredCommand: "ctxdoc --store='.contextdoc' show order-pricing --retired" });
  });

  it('uses the selected store in ordinary retirement advice and omits the advice if a record must be mended', async () => {
    await otherQuantity();
    const args = ['--store', '.contextdoc', 'check'];
    const said = joined((await run(args)).stdout);
    expect(said).toContain('Retiring cannot be undone:');
    expect(said).toContain(`ctxdoc --store='.contextdoc' retire ${bulk} --reason '<why>'`);
    await writeFile(at('.contextdoc/changes/2026-12-17-chg-000000zz.yaml'), '[');
    const blocked = await run(args);
    expect(joined(blocked.stdout)).toContain('mend first');
    expect(blocked.stdout).not.toContain('ctxdoc retire');
  });

  it('warns against a copied retirement in every reader and refusal, with the selected store', async () => {
    const retired = await run(args);
    const record = /changes\/[^\s]+\.yaml/.exec(joined(retired.stdout))?.[0] ?? '';
    expect(record).toMatch(/^changes\//);
    await edit(`.contextdoc/${record}`, `claim: ${bulk}`, `claim: ${tax}`);
    const inStore = ['--store', '.contextdoc'];
    const warning = 'If nobody retired it, do not run it: put that record back from git as it was, or take it out if it never was one.';
    for (const command of [['show', 'order-pricing'], ['lint'], ['check']]) {
      const { stdout } = await run([...inStore, ...command]);
      expect(joined(stdout)).toContain(warning);
      expect(joined(stdout)).toContain(`ctxdoc --store='.contextdoc' retire ${tax} --reason '<why>'`);
      if (command[0] === 'show') expect(joined(stdout)).toContain(`- ${tax} [in-doubt]`);
    }
    const before = await stored();
    const repair = whole(await run([...inStore, 'retire', tax, '--reason', reason], { answer: no }));
    expect(repair).toContain(`but ${record} retired it`);
    expect(repair).not.toContain('To repair the claim');
    for (const command of [
      ['link', tax, quantity], ['unlink', tax, order, '--reason', reason], ['confirm', tax],
      ['reaffirm', tax, '--reason', reason], ['correct', tax, '--text', 'New text.', '--reason', reason],
    ]) {
      const result = await run([...inStore, ...command]);
      expect(result).toMatchObject({ code: 2, asked: [] });
      expect(joined(result.stderr)).toContain(warning);
      expect(joined(result.stderr)).toContain('Nothing was saved. To repair');
      expect(joined(result.stderr)).toContain(`ctxdoc --store='.contextdoc' retire ${tax} --reason '<why>'`);
    }
    expect(await stored()).toEqual(before);
  }, 20_000);

  it.each(['confirm', 'reaffirm', 'correct', 'unlink', 'retire'] as const)('reports and repairs a retirement left out of a Git merge with %s', async (other) => {
    if (other === 'reaffirm' || other === 'correct' || other === 'unlink') expect((await run(['confirm', bulk])).code).toBe(0);
    git('add', '.');
    git('commit', '-qm', 'Before the answers');
    git('branch', 'story/retired-side');
    const otherArgs = {
      confirm: ['confirm', bulk],
      reaffirm: ['reaffirm', bulk, '--reason', reason],
      correct: ['correct', bulk, '--text', 'The discount applies to a bulk order.', '--reason', reason],
      unlink: ['unlink', bulk, percent, '--reason', reason],
      retire: ['retire', bulk, '--reason', 'A different retirement reason.'],
    }[other];
    expect(await run(otherArgs)).toMatchObject({ code: 0, stderr: '' });
    const otherClaim = await readFile(at(capability));
    git('add', '.');
    git('commit', '-qm', 'Other answer');
    git('branch', 'story/other-side');
    git('switch', '--quiet', 'story/retired-side');
    const retired = await run(args);
    expect(retired).toMatchObject({ code: 0, stderr: '' });
    const record = /changes\/[^\s]+\.yaml/.exec(joined(retired.stdout))?.[0] ?? '';
    expect(record).toMatch(/^changes\//);
    git('add', '.');
    git('commit', '-qm', 'Retirement');
    expect(() => git('merge', '--no-edit', 'story/other-side')).toThrow();
    expect(String(git('diff', '--name-only', '--diff-filter=U'))).toContain(capability);
    git('checkout', '--ours', '--', capability);
    git('add', capability);
    git('commit', '-qm', 'Keep the retired claim');
    expect(await run(['check'])).toMatchObject({ code: 0, stderr: '' });
    await writeFile(at(capability), otherClaim);
    if (other === 'retire') {
      expect(await run(['check'])).toMatchObject({ code: 0, stderr: '' });
      return;
    }
    const lint = await run(['lint']);
    expect(lint.code).toBe(1);
    expect(joined(lint.stdout)).toContain(record);
    expect(await run(['check'])).toMatchObject({ code: 1, stderr: '' });
    expect(await run(args)).toMatchObject({ code: 0, stderr: '' });
    expect(await run(['check'])).toMatchObject({ code: 0, stderr: '' });
  }, 20_000);

  it('keeps a retirement when Git merges a link made on another branch', async () => {
    git('add', '.');
    git('commit', '-qm', 'Before the changes');
    git('branch', 'story/retired-side');
    const newTarget = `${money}#divideRoundingHalfUp`;
    expect(await run(['link', bulk, newTarget])).toMatchObject({ code: 0, stderr: '' });
    git('add', '.');
    git('commit', '-qm', 'Additional tie');
    git('branch', 'story/linked-side');
    git('switch', '--quiet', 'story/retired-side');
    expect(await run(args)).toMatchObject({ code: 0, stderr: '' });
    git('add', '.');
    git('commit', '-qm', 'Retirement');
    git('merge', '--no-edit', 'story/linked-side');
    expect(await run(['check'])).toMatchObject({ code: 0, stderr: '' });
    const lint = await run(['lint']);
    expect(lint).toMatchObject({ code: 0, stderr: '' });
    expect(joined(lint.stdout)).toContain(`has a different tie to ${newTarget}`);
  }, 20_000);
});

describe('the question', () => {
  it('has the claim, its status with each reason, every tie with how it is now, the reason, what a yes leaves and as whom one answers', async () => {
    expect((await run(['confirm', bulk])).code).toBe(0);
    await otherQuantity();
    await edit(pricing, 'export const BULK_DISCOUNT_PERCENT', 'export const DISCOUNT_PERCENT');
    await edit(pricing, 'let subtotalCents = 0', 'let subtotalCents = 1');
    await edit(tests, "it('charges full price below", "it('asks for the full price below");
    await edit(tests, "it('takes 10 % off from five copies of the same title', () => {", "it('takes 10 % off from five copies of the same title', () => {\n    void 'as it is now';");
    const result = await unlink({ code: [quantity, discount], tests: [charges] }, { answer: no });
    expect(result.asked).toHaveLength(1);
    expect(whole(result)).toMatch(/\n {2}Last confirmed by Pedro Example on \d{4}-\d\d-\d\d, which/);
    expect(whole(result).replace(/on \d{4}-\d\d-\d\d,/, 'on that day,').split('\n')).toEqual([
      'A person has to answer this. If you are an agent, stop and ask them to run it.',
      '',
      `Claim ${bulk} of capabilities/order-pricing.yaml: Five or more copies of the same title get 10% off that title.`,
      '  Kind: rule',
      '  Audience: both',
      '  Status now: in-doubt',
      `  In doubt: ${order}: has changed since it was linked (the whole piece counts)`,
      `  In doubt: ${quantity}: has changed since it was linked (the whole piece counts)`,
      `  In doubt: ${discount}: the code is no longer there`,
      '  Last confirmed by Pedro Example on that day, which says nothing of its code as it is now',
      `  To review: ${takes}: the test, or something around it in its file, has changed since it was linked`,
      `  To review: ${charges}: the test is no longer there`,
      '',
      'What is let go of:',
      `  Code (whole piece, has changed): ${quantity}`,
      `  Code (whole piece, is not there): ${discount}`,
      '  No change in them counts any more, also one already made in another branch.',
      `  Test (said to prove: asserts-real, is not there): ${charges}`,
      '',
      'What it is still tied to:',
      `  Code (whole piece, has changed): ${order}`,
      `  Code (whole piece, has not changed): ${percent}`,
      `  Test (said to prove: asserts-real, has changed): ${takes}`,
      `  Test (said to prove: asserts-real, has not changed): ${addsUp}`,
      `  Test (said to prove: asserts-real, has not changed): ${others}`,
      '',
      `Why, as it will be kept: ${reason}`,
      '',
      'The claim is in doubt and stays in doubt until a person on the list of who can answer says that it is still true, also if the code goes back to what it was.',
      'What to do about it after a yes: if it is still true, a person on the list of who can answer can say so: ',
      `    ctxdoc reaffirm ${bulk} --reason '<why>'`,
      'If the text needs to change: ',
      `    ctxdoc correct ${bulk} --text '<new text>' --reason '<why>'`,
      'Only if the application no longer does this, a person on the list can retire it. Retiring cannot be undone: ',
      `    ctxdoc retire ${bulk} --reason '<why>'`,
      String.raw`  In what you write between the quotes of a command, write each ' in it as '\''`,
      '',
      'Who can answer:',
      '  Ada Example',
      '  Pedro Example',
      'A yes lets go of those ties, with your name, the date and that reason. It does not confirm the claim.',
      'You answer as Pedro Example, the name in git config user.name.',
      `Let go of 2 pieces of code and 1 test of ${bulk}, and leave it in doubt? Only y or yes does it: `,
    ]);
  });

  it('of good code says that no change in it counts, and nothing of a doubt', async () => {
    const result = await unlink({ code: [percent] }, { answer: no });
    expect(whole(result)).toContain('\n  Status now: inferred\n\nWhat is let go of:\n');
    expect(whole(result)).toContain(`\n  Code (whole piece, has not changed): ${percent}\n  No change in it counts any more, also one already made in another branch.\n\n`);
    expect(whole(result)).not.toMatch(/doubt|no code|not tied/);
    expect(prompt(result)).toBe(`Let go of 1 piece of code of ${bulk}? Only y or yes does it: `);
  });

  describe('names what stays and has in it, or is in, the code that goes, and it is what check does after a change', () => {
    const cart = `${app}/src/cart.ts`;
    const text = (add: string, total: string): string => `export class Cart {\n  add(${add}): number {\n    return 1;\n  }\n  total(): number {\n    return ${total};\n  }\n}\nexport function other(): number {\n  return 3;\n}\n`;
    const [of, ofAdd, ofTotal, ofOther] = [`${cart}#Cart`, `${cart}#Cart.add`, `${cart}#Cart.total`, `${cart}#other`];
    const says = (what: string): string => `  But ${what} stays, so a change in it still counts.`;
    const inTotal = text('', '4');

    it.each<[string, { goes: string[]; stays: string[]; signature?: string }, string[], string, boolean]>([
      ['a piece goes and its file stays', { goes: [ofTotal], stays: [cart] }, [says(cart)], inTotal, true],
      ['a method goes and its class stays', { goes: [ofTotal], stays: [of, ofOther] }, [says(of)], inTotal, true],
      ['a file goes and a piece of it stays', { goes: [cart], stays: [ofTotal] }, [says(ofTotal)], inTotal, true],
      ['a class goes and two methods of it stay', { goes: [of], stays: [ofAdd, ofTotal, ofOther] }, [says(ofAdd), says(ofTotal)], inTotal, true],
      ['a method goes, and its class and its file stay', { goes: [ofTotal], stays: [cart, of] }, [says(cart), says(of)], inTotal, true],
      ['a method goes and the signature of its class stays, and the body changes', { goes: [ofTotal], stays: [], signature: of }, [says(`the signature of ${of}`)], inTotal, false],
      ['a method goes and the signature of its class stays, and what it receives changes', { goes: [ofAdd], stays: [], signature: of }, [says(`the signature of ${of}`)], text('more: number', '2'), true],
      ['nothing of what stays has it', { goes: [ofTotal], stays: [ofAdd, ofOther, percent] }, [], inTotal, false],
    ])('%s', async (_, { goes, stays, signature }, words, after, isInDoubt) => {
      await writeFile(at(cart), text('', '2'));
      const added = await run(['claim', 'add', 'order-pricing', '--kind', 'rule', '--audience', 'both', '--text', 'A cart adds up.', '--source', 'pr:1']);
      const id = /clm-\w{8}/.exec(added.stdout)?.[0] ?? '';
      expect((await run(['link', id, ...goes, ...stays])).code).toBe(0);
      if (signature !== undefined) expect((await run(['link', id, signature, '--signature'])).code).toBe(0);
      const result = await unlink({ id, code: goes });
      expect(result.code).toBe(0);
      const said = whole(result).split('\n');
      const from = said.indexOf('  No change in it counts any more, also one already made in another branch.');
      expect(said.slice(from + 1, said.indexOf('', from))).toEqual(words);
      expect(await shown(id)).toContain(`${id} [inferred]`);
      await writeFile(at(cart), after);
      expect(await shown(id)).toContain(`${id} [${isInDoubt ? 'in-doubt' : 'inferred'}]`);
    });
  });

  it('names once what stays, also when the claim is tied twice to it', async () => {
    expect((await run(['link', tax, pricing])).code).toBe(0);
    const [tie = ''] = new RegExp(` +- target: ${pricing}\\n +mode: file\\n.*\\n`).exec(await readFile(at(capability), 'utf8')) ?? [];
    await edit(capability, tie, tie + tie);
    const said = whole(await unlink({ id: tax, code: [order] }, { answer: no })).split('\n');
    expect(said.filter((line) => line.endsWith(`): ${pricing}`))).toHaveLength(2);
    expect(said.filter((line) => line === `  But ${pricing} stays, so a change in it still counts.`)).toHaveLength(1);
  });

  it('of only a test says nothing of changes in code', async () => {
    const result = await unlink({ tests: [takes, others] }, { answer: no });
    expect(whole(result)).not.toMatch(/counts any more|doubt|no code/);
    expect(prompt(result)).toBe(`Let go of 2 tests of ${bulk}? Only y or yes does it: `);
  });

  it('says that the claim is left tied to no code, and what that means', async () => {
    const result = await unlink({ id: tax, code: [order] }, { answer: no });
    expect(whole(result)).toContain('\nThe claim is left tied to no code: no change in the code will put it in doubt, and it is shown as "not tied".\n');
    expect(whole(result)).not.toMatch(/stays in doubt|What to do/);
    expect(prompt(result)).toBe(`Let go of 1 piece of code of ${tax}, and leave it tied to no code? Only y or yes does it: `);
  });

  it('says what comes first for a claim in doubt with no code, also when only its test goes', async () => {
    await otherQuantity();
    await edit(pricing, 'let subtotalCents = 0', 'let subtotalCents = 1');
    const all = await unlink({ id: tax, code: [order], tests: [taxTest] });
    // What follows a command goes further in, so joined() puts it at the end of the line of the command.
    const first = (id: string): string => [
      `\nWhat to do about it after a yes: tie it first to its code, with ctxdoc link ${id} and that code. Then, if it is still true: `,
      `    ctxdoc reaffirm ${id} --reason '<why>'If the claim is about no code, let go of that code after that, with ctxdoc unlink ${id}, that code and --reason '<why>'`,
      String.raw`  In what you write between the quotes of a command, write each ' in it as '\''`,
      '',
    ].join('\n');
    expect(whole(all)).toContain('\nWhat it is still tied to: nothing\n');
    expect(whole(all)).toContain(first(tax));
    expect(prompt(all)).toBe(`Let go of 1 piece of code and 1 test of ${tax}, and leave it in doubt and tied to no code? Only y or yes does it: `);

    // The other one: first its code, and then a test.
    expect((await unlink({ code: [order, quantity, discount, percent] })).code).toBe(0);
    const test = await unlink({ tests: [takes] }, { answer: no });
    expect(whole(test)).toContain('\n  Status now: in-doubt, not tied\n  In doubt: a tie was let go in changes/');
    expect(whole(test)).toContain(first(bulk));
    expect(whole(test)).not.toContain('is left tied to no code');
    expect(prompt(test)).toBe(`Let go of 1 test of ${bulk}, and leave it in doubt? Only y or yes does it: `);
  });

  it('says of a tie that is not in the claim which file has it, and that the claim stays in doubt', async () => {
    const [tie = ''] = new RegExp(` +- target: ${order}\n +mode: body\n.*\n(?= +tests:\n +- target: ${taxTest})`).exec(await readFile(at(capability), 'utf8')) ?? [];
    await edit(capability, `${tie}    tests:\n      - target: ${taxTest}`, `    tests:\n      - target: ${taxTest}`);
    await edit(capability, 'anchors:\n    tests:', 'anchors: []\n    tests:');
    const asked = await unlink({ id: tax, code: [order], tests: [taxTest] });
    const said = whole(asked).split('\n');
    const [, file = ''] = /and (changes\/\S+\.yaml) has that tie/.exec(whole(asked)) ?? [];
    expect(said).toContain(`  In doubt: it is not tied to ${order}, and ${file} has that tie: a yes to ctxdoc reaffirm puts that tie back. If the claim should not have it, let it go with ctxdoc unlink`);
    const start = said.indexOf('What is let go of:');
    expect(said.slice(start, start + 5)).toEqual([
      'What is let go of:',
      `  Code (whole piece, has not changed): ${order}`,
      `    It is not in the claim, and ${file} has it.`,
      '  No change in it counts any more, also one already made in another branch.',
      `  Test (said to prove: asserts-real, has not changed): ${taxTest}`,
    ]);
    expect(said).toContain('The claim is in doubt and stays in doubt until a person on the list of who can answer says that it is still true, also if the code goes back to what it was.');
    expect(whole(asked)).not.toContain('is left tied to no code');
    expect(prompt(asked)).toBe(`Let go of 1 piece of code and 1 test of ${tax}, and leave it in doubt? Only y or yes does it: `);
    expect(asked.code).toBe(0);
    expect((await run(['lint'])).code).toBe(0);
    expect(await shown(tax)).not.toContain('is not tied to');
    expect(await shown(tax)).toContain('[in-doubt, not tied]');
  });

  it('says of a purpose with no code left all but the mark, which it never has', async () => {
    const added = await run(['claim', 'add', 'order-pricing', '--kind', 'purpose', '--audience', 'both', '--text', 'The customer knows what to pay.', '--source', 'pr:1']);
    const id = /clm-\w{8}/.exec(added.stdout)?.[0] ?? '';
    await run(['link', id, order, '--signature']);
    const result = await unlink({ id, code: [order] }, { answer: no });
    expect(whole(result)).toContain(`\n  Code (signature, has not changed): ${order}\n`);
    expect(whole(result)).toContain('\nThe claim is left tied to no code: no change in the code will put it in doubt.\n');
    expect(whole(result)).not.toContain('not tied');
  });

  it('says that code which cannot be read leaves the claim in doubt, and that this is why', async () => {
    await appendFile(at(money), '\nexport function free() { return ; ) }\n');
    const result = await unlink({ code: [percent] }, { answer: no });
    expect(whole(result)).toContain('\n  Status now: not-checked\n');
    expect(whole(result)).toContain(`\n  Code (whole piece, cannot be read or compared): ${percent}\n`);
    expect(whole(result)).toContain('\nSome of the code that is let go of cannot be read or compared, so nobody can tell whether it had changed. Because of that the claim is left in doubt, and it stays so until a person on the list of who can answer says that it is still true, also when that code can be read again.\n');
    expect(whole(result)).not.toContain('The claim is in doubt and stays');
    expect(prompt(result)).toBe(`Let go of 1 piece of code of ${bulk}, and leave it in doubt? Only y or yes does it: `);
  });

  it('shows marked what is not seen in the reason, and how much a test proves when nobody said it', async () => {
    for (const file of [capability, '.contextdoc/changes/2026-12-17-chg-00000007.yaml']) {
      const text = await readFile(at(file), 'utf8');
      await writeFile(at(file), text.replace(new RegExp(`(#does not add up copies of different titles\\r?\\n +fingerprint: \\S+\\r?\\n) +strength: asserts-real\\r?\\n`), '$1'));
    }
    const result = await run(['unlink', bulk, ...testArgs([others]), '--reason', 'Odd\u200B \u202E.'], { answer: no });
    expect(whole(result)).toContain('\nWhy, as it will be kept: Odd{U+200B} {U+202E}.\n');
    expect(whole(result)).toContain(`\n  Test (nobody said how much it proves, has not changed): ${others}\n`);
    expect(result.asked[0]).not.toMatch(/[^\P{C}\n]/u);
  });
});

describe('a yes', () => {
  it.each(['y', 'yes'])('lets go of the ties as who git says, says which, and leaves who confirmed the claim: %s', async (text) => {
    git('config', 'user.name', 'Ada Example');
    expect((await run(['confirm', bulk])).code).toBe(0);
    git('config', 'user.name', 'Pedro Example');
    const result = await unlink({ code: [percent], tests: [takes] }, { answer: { is: 'typed', text }, extra: { CONTEXTDOC_ACTOR_NAME: 'Ada Lovelace' } });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const said = joined(result.stdout.slice(result.asked[0]?.lastIndexOf('Let go of')));
    const file = /changes\/[\w-]+\.yaml/.exec(said)?.[0] ?? '';
    expect(said).toBe(`Let go of 1 piece of code and 1 test of ${bulk} of capabilities/order-pricing.yaml as Pedro Example through ${file}:\n  Code (whole piece): ${percent}\n  Test: ${takes}\n`);
    expect(await readFile(at(`.contextdoc/${file}`), 'utf8')).toContain(`why: ${reason}\n`);
    await edit(money, 'export function percentOf', 'export function percentOfIt');
    const its = await shown();
    expect(its).toMatch(new RegExp(`^- ${bulk} \\[confirmed\\] .*\n {2}- Confirmed by Ada Example on `));
    expect(its).not.toContain(percent);
    expect(its).not.toContain(takes);
    expect((await run(['lint'])).code).toBe(0);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the code that goes', () => edit(money, 'export function percentOf(', 'export function percentOf(more: number, ')],
    ['the code that stays', otherQuantity],
    ['the name in git', () => Promise.resolve(git('config', 'user.name', 'Ada Example'))],
    ['a tie made by link', () => run(['link', bulk, `${money}#divideRoundingHalfUp`])],
  ])('saves nothing when something is not as it was shown: %s', async (_, change) => {
    let before: [string, string][] = [];
    const result = await unlink({ code: [percent] }, {
      answer: async () => {
        await change();
        before = await stored();
        return yes;
      },
    });
    expect(result.asked).toHaveLength(1);
    expect(result.code).toBe(2);
    expect(joined(result.stderr)).toContain('ctxdoc: Nothing was saved, because something is not as it was shown: start again\n');
    expect(await stored()).toEqual(before);
  });
});

describe('any other answer', () => {
  it.each<[string, Answer, number]>([
    ['n', no, 1],
    ['Enter', { is: 'typed', text: '' }, 1],
    ['a capital letter', { is: 'typed', text: 'Y' }, 1],
    ['the end of the input', { is: 'ended' }, 1],
    ['Ctrl-C', { is: 'stopped' }, 130],
  ])('saves nothing: %s', async (_, answer, code) => {
    const before = await stored();
    const result = await unlink({ code: [percent] }, { answer });
    expect(result.asked).toHaveLength(1);
    expect(result).toMatchObject({ code, stderr: '' });
    expect(joined(result.stdout)).toMatch(new RegExp(`\nNothing was saved: ${bulk} is tied to the same as before\\.\n$`));
    expect(await stored()).toEqual(before);
  });
});

describe('what is refused before the question', () => {
  const agent = 'ctxdoc: a person has to answer this, and it was started by an agent, or in a terminal that an agent opened. Nothing was saved: a person can run it in a terminal that no agent opened\n';
  const noInput = 'ctxdoc: unlink asks a question and waits for the answer in a terminal, and its input is not one. Nothing was saved: a person who is on the list of who can answer, which ctxdoc people shows, has to run it in a terminal, with no pipe and no file\n';
  const isRefused = async (args: string[], options: Options = {}): Promise<string> => {
    const before = await stored();
    const result = await run(args, options);
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(await stored()).toEqual(before);
    return joined(result.stderr);
  };
  const good = ['unlink', bulk, percent, '--reason', reason];

  it.each<[string, Options, string]>([
    ['no terminal', { terminal: { input: false } }, noInput],
    ['an agent', { extra: { CLAUDE_CODE_CHILD_SESSION: '1' } }, agent],
    ['another agent', { extra: { CODEX_CI: '1' } }, agent],
  ])('%s', async (_, options, message) => {
    expect(await isRefused(good, options)).toBe(message);
  });

  it.each([[{}], [{ CONTEXTDOC_ACTOR_NAME: 'Pedro Example' }]])('whoever is not on the list, who is told only that: %j', async (extra) => {
    git('config', 'user.name', 'Marta Example');
    const message = 'ctxdoc: Marta Example, the name in git config user.name, is not on the list of who can answer. Nothing was saved\n  who can answer:\n    Ada Example\n    Pedro Example\n';
    for (const args of [good, ['unlink', bulk, 'src/other.ts', '--reason', ' ']]) expect(await isRefused(args, { extra })).toBe(message);
  });

  it.each<[string, string[], string]>([
    ['a tie that the claim does not have, with what says which it has', ['unlink', bulk, percent, 'src/other.ts', '--reason', reason], `ctxdoc: nothing was let go of ${bulk}. Nothing was saved\n  src/other.ts: the claim is not tied to it\n  To see what it is tied to: \n    ctxdoc show order-pricing\n`],
    ['nothing to let go of', ['unlink', bulk, '--reason', reason], 'ctxdoc: nothing to let go of was given: name some code or a test that the claim is tied to. Nothing was saved\n'],
    ['no reason', ['unlink', bulk, percent], "error: required option '--reason <text>' not specified\n"],
    ['a reason of one space', ['unlink', bulk, percent, '--reason', ' '], 'ctxdoc: a reason is needed, to be kept with the answer. Nothing was saved\n'],
  ])('%s', async (_, args, message) => {
    expect(await isRefused(args)).toBe(message);
  });

  it('good code, while some of the claim cannot be read, and it says to mend the file first', async () => {
    await appendFile(at(money), '\nexport function free() { return ; ) }\n');
    const said = await isRefused(['unlink', bulk, order, '--reason', reason]);
    expect(said).toContain('some of its code cannot be read or compared, and until that is mended only that code can be let go. Nothing was saved\n');
    expect(said).toContain(`\n  ${percent}: `);
  });

  it('code that starts with a hyphen is taken after --, as the help says', async () => {
    await writeFile(at('-odd.ts'), 'export function odd(): number {\n  return 1;\n}\n');
    expect((await run(['link', bulk, '--', '-odd.ts#odd'])).code).toBe(0);
    expect(await isRefused(['unlink', bulk, '-odd.ts#odd', '--reason', reason])).toBe("error: unknown option '-odd.ts#odd'\n");
    expect((await run(['unlink', '--help'], { terminal: { columns: () => undefined } })).stdout.replace(/\s+/g, ' ')).toContain('One that starts with a hyphen goes last, after --');
    const result = await run(['unlink', bulk, '--reason', reason, '--', '-odd.ts#odd']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('  Code (whole piece): -odd.ts#odd\n');
  });

  it('what is not the id of a claim, before git is asked', async () => {
    await rm(at('.git'), { recursive: true });
    expect(await isRefused(['unlink', 'R1', percent, '--reason', reason])).toContain('R1');
    expect(await isRefused(good)).toContain('git');
  });
});

describe('the help', () => {
  it('says who can, that it asks, that the reason is needed, and that no doubt is cleared', async () => {
    const { stdout } = await run(['unlink', '--help'], { terminal: { columns: () => undefined } });
    const said = stdout.replace(/\s+/g, ' ');
    for (const part of ['A person has to answer, in a terminal, with a name that is on the list of who can answer', 'Only y or yes', 'exit 1 with any other answer, which saves nothing', 'clears no doubt', 'needed']) {
      expect(said).toContain(part);
    }
  });
});
