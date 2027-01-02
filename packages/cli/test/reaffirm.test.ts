import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { peopleRecord } from '@contextdoc/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, systemEnvironment, type Answer, type Terminal } from '../src/index.js';

// The command reaffirm with a small project and the real git. The terminal is a false one here: reaffirm-terminal.test.ts has a real one. What
// can be reaffirmed, and what is stored, is in the tests of the core, and where the code of before is found, in past-files.test.ts.

const [shop, tests, capability] = ['src/shop.ts', 'test/shop.test.ts', '.contextdoc/capabilities/prices.yaml'];
const [price, limit, rounded] = [`${shop}#price`, `${shop}#LIMIT`, `${shop}#rounded`];
const [cheaper, whole] = [`${tests}#takes 10 % off`, `${tests}#rounds`];
const code = `export const LIMIT = 5;

export function price(copies: number): number {
  return copies >= LIMIT ? copies * 9 : copies * 10;
}

export function rounded(cents: number): number {
  return Math.round(cents);
}
`;
const testCode = `import { expect, it } from 'vitest';

it('takes 10 % off', () => {
  expect(price(5)).toBe(45);
});

it('rounds', () => {
  expect(rounded(1.5)).toBe(2);
});
`;
const text = 'Five or more copies get 10% off.';
const reason = 'It gives the same, written in another way.';
let workspace: string;
let id: string;
const at = (path: string): string => join(workspace, ...path.split('/'));
const git = (...args: string[]): string => execFileSync('git', args, { cwd: workspace, env: env(), encoding: 'utf8' });
const commit = (): void => { git('add', '.'); git('commit', '--quiet', '-m', 'More'); };

// Without the git of whoever runs the tests, nor the marks of an agent that runs them.
const env = (): Record<string, string | undefined> => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: join(workspace, 'no-such-config'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: tmpdir(),
  CLAUDE_CODE_CHILD_SESSION: undefined,
  CLAUDECODE: undefined,
  CODEX_CI: undefined,
});

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-reaffirm-')));
  git('init', '--quiet');
  git('config', 'user.name', 'Pedro Example');
  git('config', 'user.email', 'pedro@example.com');
  for (const [path, content] of [[shop, code], [tests, testCode]] as const) {
    await mkdir(join(at(path), '..'), { recursive: true });
    await writeFile(at(path), content);
  }
  commit();
  await run(['init'], { terminal: { input: false } });
  await mkdir(at('.contextdoc/changes'), { recursive: true });
  const people = peopleRecord({ id: 'a1', list: ['Ada Example', 'Pedro Example'] });
  await writeFile(join(at('.contextdoc'), 'changes', `${people.name}.yaml`), people.text);
  await done(['capability', 'add', 'prices', '--title', 'Prices', '--summary', 'What a book costs.']);
  id = await add('rule');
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
}

const [yes, no]: [Answer, Answer] = [{ is: 'typed', text: 'y' }, { is: 'typed', text: 'n' }];

async function run(args: string[], { answer = yes, terminal, extra = {} }: Options = {}): Promise<Run> {
  let [stdout, stderr] = ['', ''];
  const asked: string[] = [];
  const code = await runCli(args, {
    ...systemEnvironment(workspace, { ...env(), ...extra }),
    stdout: (printed) => { stdout += printed; },
    stderr: (printed) => { stderr += printed; },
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
async function done(args: string[]): Promise<Run> {
  const result = await run(args);
  expect(result, args.join(' ')).toMatchObject({ code: 0, stderr: '' });
  return result;
}
async function add(kind: string, ...more: string[]): Promise<string> {
  const { stdout } = await done(['claim', 'add', 'prices', '--kind', kind, '--audience', 'both', '--text', text, '--source', 'ticket:SHOP-12', ...more]);
  return /clm-\w{8}/.exec(stdout)?.[0] ?? '';
}
const link = (...args: string[]): Promise<Run> => done(['link', id, ...args]);
const linkTest = (target: string, strength = 'asserts-real'): Promise<Run> => link('--test', `${strength}:${target}`);
const confirm = (): Promise<Run> => done(['confirm', id]);
const unlink = (...args: string[]): Promise<Run> => done(['unlink', id, ...args, '--reason', 'It is not about this.']);
const reaffirm = (options?: Options): Promise<Run> => run(['reaffirm', id, '--reason', reason], options);
/** The question, with a no. */
const ask = (): Promise<Run> => reaffirm({ answer: no });
const replacement = 'Six or more copies get 10% off.';
const correct = (newText = replacement, options?: Options): Promise<Run> =>
  run(['correct', id, '--text', newText, '--reason', 'The discount starts at six.'], options);

describe('correct', () => {
  async function refuses(newText: string, message: string, options?: Options): Promise<void> {
    const before = await stored();
    const result = await correct(newText, options);
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain(message);
    expect(await stored()).toEqual(before);
  }

  it('shows both texts and records the new confirmation without changing the old answer', async () => {
    await link(price);
    git('config', 'user.name', 'Ada Example');
    const first = await confirm();
    const firstFile = /changes\/[^\s]+\.yaml/.exec(first.stdout)?.[0] ?? '';
    const oldAnswer = await readFile(at(`.contextdoc/${firstFile}`), 'utf8');
    git('config', 'user.name', 'Pedro Example');
    await changePrice();
    const result = await correct();
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.asked).toHaveLength(1);
    expect(result.asked[0]).toContain(`Text before: ${text}`);
    expect(result.asked[0]).toContain(`New text: ${replacement}`);
    expect(result.asked[0]).toContain('with the new text');
    expect(result.asked[0]).not.toContain('still true');
    const file = /changes\/[^\s]+\.yaml/.exec(result.stdout)?.[0] ?? '';
    const answer = await readFile(at(`.contextdoc/${file}`), 'utf8');
    expect(answer).toContain('op: correct');
    expect(answer).toContain(`text: ${replacement}`);
    expect(answer).toContain(`from: ${text}`);
    expect(answer).toContain(`after: ${/chg-\w+/.exec(firstFile)?.[0] ?? ''}`);
    expect(answer).toContain('name: Pedro Example');
    expect(answer).not.toContain('Ada Example');
    expect(await readFile(at(`.contextdoc/${firstFile}`), 'utf8')).toBe(oldAnswer);
    expect((await done(['show', 'prices'])).stdout).toContain(replacement);
    await done(['check']);
    await done(['lint']);
  }, 20_000);

  it('offers the right command for the same text and accepts a correction of an inferred claim', async () => {
    await refuses(text, `ctxdoc confirm ${id}`);
    const result = await correct('Send receipts to books@example.com.');
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.asked[0]).toContain('New text: Send receipts to books@example.com.');
    await done(['check']);
    await done(['lint']);
  }, 20_000);

  it.each(['', '  ', '\u2800\u200b ', '<new text>', 'two\nlines', 'a\ttab', '\x1b[2J'])('refuses invalid new text %j', async (value) => {
    await refuses(value, 'Nothing was saved');
  }, 20_000);

  it('refuses an agent and a person outside the list without showing a question', async () => {
    await refuses(replacement, 'terminal', { extra: { CLAUDE_CODE_CHILD_SESSION: '1' } });
    git('config', 'user.name', 'Marta Example');
    await refuses(replacement, 'not on the list');
  }, 20_000);

  it('puts back the last confirmed text if the current text was edited by hand', async () => {
    await link(price);
    await confirm();
    await edit(capability, text, replacement);
    await refuses(replacement, `ctxdoc reaffirm ${id}`);
    const result = await correct(text);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.asked[0]).toContain(`Text before: ${text}`);
    expect(result.asked[0]).toContain(`Text in the claim now: ${replacement}`);
    expect(result.asked[0]).toContain(`New text: ${text}`);
    expect(await readFile(await recordOf('correct'), 'utf8')).toContain(`from: ${replacement}`);
    await done(['check']);
    await done(['lint']);
  }, 20_000);

  it('uses the correction, not its replaced text, as the baseline for unlink and reaffirm', async () => {
    await link(price, rounded);
    await confirm();
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    await edit(capability, replacement, 'Hand-edited text.');
    await unlink(rounded);
    const next = await ask();
    expect(next.asked[0]).toContain(replacement);
    expect(next.asked[0]).not.toContain(text);
    await edit(capability, 'Hand-edited text.', text);
    expect((await run(['lint'])).code).toBe(1);
    await edit(capability, text, replacement);
    await done(['lint']);
    expect(await reaffirm()).toMatchObject({ code: 0, stderr: '' });
    expect(await correct('Seven or more copies get 10% off.')).toMatchObject({ code: 0, stderr: '' });
    await done(['check']);
    await done(['lint']);
  }, 20_000);

  it('requires starting again if the claim changes while the question is open', async () => {
    let afterEdit: Awaited<ReturnType<typeof stored>> | undefined;
    const result = await correct(replacement, { answer: async () => {
      await edit(capability, text, 'Hand-edited text.');
      afterEdit = await stored();
      return yes;
    } });
    expect(result.code).toBe(2);
    expect(joined(result.stderr)).toContain('start again');
    expect(afterEdit).toBeDefined();
    expect(await stored()).toEqual(afterEdit);
  }, 20_000);

  it('shows how to answer a doubt, without changing the advice for a lost claim-add record', async () => {
    await link(price);
    await confirm();
    await changePrice();
    const result = await run(['check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(`ctxdoc reaffirm ${id} --reason '<why>'`);
    expect(result.stdout).toContain(`ctxdoc correct ${id} --text '<new text>' --reason '<why>'`);
    const changes = at('.contextdoc/changes');
    for (const name of await readdir(changes)) {
      const file = join(changes, name);
      if ((await readFile(file, 'utf8')).includes('op: add')) await rm(file);
    }
    const withLost = await run(['check']);
    expect(withLost.code).toBe(1);
    expect(withLost.stdout).toContain('a yes stores that it is lost');
    expect(withLost.stdout).not.toContain('ctxdoc correct');
  }, 20_000);

  it('refuses malformed arguments without echoing e-mail-like text', async () => {
    const address = 'sample@example.com';
    const goodText = ['--text', replacement];
    const goodReason = ['--reason', 'The threshold changed.'];
    const args = ['correct', id];
    const before = await stored();
    for (const command of [
      ...[address, `It was sent by ${address}`, 'react@19', 'sample\uFEFF@example.com'].map((value) => [...args, ...goodText, '--reason', value]),
      ...['--reason', '--text'].flatMap((flag) => {
        const other = flag === '--reason' ? goodText : goodReason;
        return [
          [...args, ...other, flag, address, 'said', 'so'],
          [...args, ...other, flag, 'said', address, 'today'],
          [...args, ...other, flag, 'said', 'by', address],
          [...args, ...other, flag, `--said=${address}`],
          [...args, ...other, `${flag}=--said=${address}`],
          [...args, ...other, flag, 'said', `--by=${address}`],
        ];
      }),
      [...args, ...goodText, ...goodReason, `--test=${address}`],
      [`--by=${address}`, ...args, ...goodText, ...goodReason],
      [address, ...args, ...goodText, ...goodReason],
      [`correct${address}`, id, ...goodText, ...goodReason],
      ['correct', address, ...goodText, ...goodReason],
    ]) {
      const result = await run(command);
      expect(result, command.join(' ')).toMatchObject({ code: 2, stdout: '', asked: [] });
      expect(joined(result.stderr)).toContain('Nothing was saved');
      expect(result.stderr).not.toMatch(/sample|example\.com|react@19/);
    }
    expect(await stored()).toEqual(before);
  }, 20_000);

  it.each(['code', 'test', 'record', 'list', 'name'] as const)('saves nothing when the %s changes after asking', async (part) => {
    await link(price);
    await linkTest(cheaper);
    await confirm();
    let afterEdit: Awaited<ReturnType<typeof stored>> | undefined;
    const result = await correct(replacement, { answer: async () => {
      if (part === 'code') await changePrice();
      if (part === 'test') await edit(tests, 'toBe(45)', 'toBe(46)');
      if (part === 'record') await rm(await recordOf('confirm'));
      if (part === 'name') git('config', 'user.name', 'Ada Example');
      if (part === 'list') await done(['people', 'add', 'Marta Example']);
      afterEdit = await stored();
      return yes;
    } });
    expect(result.code).toBe(2);
    expect(joined(result.stderr)).toContain('start again');
    expect(afterEdit).toBeDefined();
    expect(await stored()).toEqual(afterEdit);
  }, 20_000);

  it('names a missing correction, then records it as lost in the next answer', async () => {
    await link(price);
    await confirm();
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const file = await recordOf('correct');
    const lost = basename(file).slice(11, -5);
    await rm(file);
    for (const command of ['check', 'lint']) {
      const result = await run([command]);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain(lost);
    }
    const result = await correct('Seven or more copies get 10% off.');
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.asked[0]).toContain('Text before: unknown');
    const saved = await readFile(await recordOf('correct'), 'utf8');
    expect(saved).toContain(`after: ${lost}`);
    expect(saved).toMatch(new RegExp(`lost:\\n +- ${lost}`));
    await done(['check']);
    await done(['lint']);
  }, 20_000);

  it('reports a left-behind correction when the old claim is restored with the same code', async () => {
    await link(price);
    await confirm();
    const original = await readFile(at(capability), 'utf8');
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const file = `changes/${basename(await recordOf('correct'))}`;
    await writeFile(at(capability), original);
    for (const command of ['check', 'lint']) {
      const { code, stdout, stderr } = await run([command]);
      expect({ code, stderr }).toEqual({ code: 1, stderr: '' });
      expect(joined(stdout)).toContain(file);
      expect(joined(stdout)).toContain(id);
      expect(joined(stdout)).toContain(`ctxdoc reaffirm ${id}`);
      expect(stdout).not.toContain(replacement);
    }
    for (const args of [['show', 'prices'], ['show', '--file', shop], ['show', 'prices', '--json'], ['show', '--file', shop, '--json']]) {
      const { stdout } = await done(args);
      expect(joined(stdout)).toContain(file);
      expect(stdout).not.toContain(replacement);
    }
    await done(['render']);
    const view = await readFile(at('.contextdoc/views/prices.product.md'), 'utf8');
    expect(view).toContain(file);
    expect(view).not.toContain(replacement);
    const refused = await run(['confirm', id]);
    expect(refused).toMatchObject({ code: 2, asked: [] });
    expect(joined(refused.stderr)).toContain(`ctxdoc reaffirm ${id}`);
    const answer = await reaffirm();
    expect(answer.code).toBe(0);
    expect(question(answer)).toContain(`${file} says that Pedro Example corrected it on that day to:`);
    expect(question(answer)).toContain(replacement);
    expect(prompt(answer)).toContain('1 lost correction');
    await done(['check']);
  }, 20_000);

  it('keeps naming a correction after unlink and shows it before correcting or retiring', async () => {
    await link(price);
    await link(limit);
    await confirm();
    const original = await readFile(at(capability), 'utf8');
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const file = `changes/${basename(await recordOf('correct'))}`;
    await writeFile(at(capability), original.replace(text, 'Five copies give a discount.'));
    const trying = await run(['check']);
    expect(joined(trying.stdout)).toContain('has another text than');
    expect(joined(trying.stdout)).toContain('its last answer. Do not put the old text back: a correction was lost too, and what to do about it is said below');
    expect(joined(trying.stdout)).not.toContain(`put back "${text}"`);
    const newText = 'Seven or more copies get 10% off.';
    const handEdited = await correct(newText, { answer: no });
    expect(question(handEdited)).toContain('A yes replaces the text in the claim');
    const lettingGo = await unlink(limit);
    expect(joined(lettingGo.stdout).split('Let go of 1 piece of code of').at(-1)).toContain(file);
    for (const command of ['check', 'lint']) {
      const result = await run([command]);
      expect(result.code).toBe(1);
      expect(joined(result.stdout)).toContain(file);
    }
    const correction = await correct(newText, { answer: no });
    expect(prompt(correction)).toContain('1 lost correction');
    const tail = question(correction).split('Who can answer:').at(-1) ?? '';
    for (const value of [replacement, 'Five copies give a discount.', newText]) expect(tail).toContain(value);
    const retirement = await run(['retire', id, '--reason', 'It no longer applies.'], { answer: no });
    expect(question(retirement)).toContain(replacement);
    expect(question(retirement)).toContain(`In doubt: it does not have the correction recorded in ${file}`);
    expect(prompt(retirement)).toContain('1 lost correction');
    expect(await correct(newText)).toMatchObject({ code: 0, stderr: '' });
    await done(['check']);
  }, 20_000);

  it.each(['change', 'remove', 'add'])('does not save a yes when a left-behind record can %s during the question', async (action) => {
    await link(price);
    await confirm();
    const original = await readFile(at(capability), 'utf8');
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const file = await recordOf('correct');
    const old = await readFile(file, 'utf8');
    await writeFile(at(capability), original);
    const result = await reaffirm({ answer: async () => {
      if (action === 'change') await writeFile(file, old.replace('why: The discount starts at six.', 'why: A different reason.'));
      if (action === 'remove') await rm(file);
      if (action === 'add') {
        expect(await correct('Seven or more copies get 10% off.')).toMatchObject({ code: 0, stderr: '' });
        await writeFile(at(capability), original);
      }
      return yes;
    } });
    expect(result.code).toBe(2);
    expect(joined(result.stderr)).toContain('start again');
    expect(await readFile(at(capability), 'utf8')).toBe(original);
    expect(await recordOf('reaffirm')).toBe('');
  }, 20_000);

  it('counts both corrections before any answer, then only the second behind the first', async () => {
    await link(price);
    const inferred = await readFile(at(capability));
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const first = await recordOf('correct');
    const firstBytes = await readFile(first, 'utf8');
    const six = await readFile(at(capability));
    const latest = 'Seven or more copies get 10% off.';
    expect(await correct(latest)).toMatchObject({ code: 0, stderr: '' });
    const [second] = (await stored()).filter(([file, body]) => file !== first && body.includes('op: correct'));
    if (second === undefined) throw new Error('Second correction was not saved');
    const [other] = second;
    // The correction that came first sorts last by file, and the list no longer says who gave it.
    const laterDay = '2099-12-30';
    const date = basename(first).slice(0, 10);
    const laterFile = join(at('.contextdoc/changes'), basename(first).replace(date, laterDay));
    await rename(first, laterFile);
    await writeFile(laterFile, firstBytes.replaceAll(date, laterDay).replace('name: Pedro Example', 'name: Someone Else'));
    await writeFile(at(capability), inferred);
    const check = await run(['check']);
    expect(check.code).toBe(1);
    for (const file of [laterFile, other]) expect(joined(check.stdout).split(basename(file))).toHaveLength(2);
    const refused = await run(['confirm', id]);
    expect(refused.code).toBe(2);
    expect(joined(refused.stderr)).toContain(`ctxdoc reaffirm ${id}`);
    const asked = await ask();
    const shown = question(asked);
    expect(shown).toContain('Someone Else (no record ever added them to the list of who can answer) corrected it');
    expect(shown).toContain('Lost corrections, which the claim does not have:');
    const compared = shown.split('Lost corrections, which the claim does not have:').at(-1) ?? '';
    expect(compared.indexOf(replacement)).toBeGreaterThan(-1);
    expect(compared.indexOf(latest)).toBeGreaterThan(compared.indexOf(replacement));
    expect(prompt(asked)).toContain('2 lost corrections');
    const lint = joined((await run(['lint'])).stdout);
    expect(lint.lastIndexOf('does not have the correction recorded in ')).toBeLessThan(lint.indexOf(`ctxdoc reaffirm ${id}`));
    expect(lint.split(`ctxdoc reaffirm ${id}`)).toHaveLength(2);
    // With the first correction back, the second is still a descendant. Restore the first record too.
    await rename(laterFile, first);
    await writeFile(first, firstBytes);
    await writeFile(at(capability), six);
    const behindOne = await ask();
    expect(prompt(behindOne)).toContain('1 lost correction');
    expect(question(behindOne)).not.toContain(basename(first));
    expect(question(behindOne)).toContain(basename(other));
    expect(await reaffirm()).toMatchObject({ code: 0, stderr: '' });
    await done(['check']);
  }, 20_000);

  it.each(['type: agent', 'status: discarded'])('does not let anyone answer when a correction record has %s', async (tamper) => {
    await link(price);
    const inferred = await readFile(at(capability));
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const file = await recordOf('correct');
    const raw = await readFile(file, 'utf8');
    await writeFile(file, raw.replace(tamper === 'type: agent' ? 'type: human' : 'status: applied', tamper));
    await writeFile(at(capability), inferred);
    const lint = await run(['lint']);
    expect(lint.code).toBe(1);
    expect(joined(lint.stdout)).toContain(basename(file));
    const refused = await reaffirm();
    expect(refused).toMatchObject({ code: 2, asked: [] });
    expect(joined(refused.stderr)).toContain(basename(file));
  }, 20_000);

  it('still shows a correction if the record that added its author was deleted', async () => {
    await link(price);
    await confirm();
    const before = await readFile(at(capability));
    await done(['people', 'add', 'Marta Example']);
    const members = (await stored()).find(([, contents]) => contents.includes('op: people') && contents.includes('Marta Example'));
    if (members === undefined) throw new Error('Membership record not saved');
    git('config', 'user.name', 'Marta Example');
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const file = await recordOf('correct');
    await rm(members[0]);
    await writeFile(at(capability), before);
    git('config', 'user.name', 'Pedro Example');
    const checked = await run(['check']);
    expect(checked.code).toBe(1);
    expect(joined(checked.stdout)).toContain(basename(file));
    expect(joined(checked.stdout)).not.toContain('Marta Example');
    expect(question(await ask())).toContain('Marta Example (no record ever added them to the list of who can answer) corrected it');
  }, 20_000);

  it('keeps code repair ahead of answering and does not offer retirement for the lost correction', async () => {
    await link(price);
    await confirm();
    const original = await readFile(at(capability));
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const file = await recordOf('correct');
    await writeFile(at(capability), original);
    await rename(at(shop), at('src/moved.ts'));
    const checked = await run(['check']);
    expect(checked.code).toBe(1);
    const output = joined(checked.stdout);
    expect(output).toContain(basename(file));
    expect(output).toContain(`ctxdoc link ${id}`);
    expect(output).toContain(`ctxdoc unlink ${id}`);
    expect(output).not.toContain('ctxdoc retire');
    const selected = at('.contextdoc');
    const refused = await run(['--store', selected, 'reaffirm', id, '--reason', reason]);
    expect(refused).toMatchObject({ code: 2, asked: [] });
    for (const command of ['link', 'unlink', 'reaffirm']) expect(joined(refused.stderr)).toContain(`ctxdoc --store='${selected}' ${command} ${id}`);
    await link('src/moved.ts#price');
    await unlink(price);
    const answered = await reaffirm();
    expect(answered.code).toBe(0);
    expect(question(answered)).toContain(replacement);
    await done(['check']);
  }, 20_000);

  it('keeps the explicit store in all no-code lost correction advice', async () => {
    await link(price);
    await confirm();
    const original = await readFile(at(capability));
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    await writeFile(at(capability), original);
    await unlink(price);
    const selected = at('.contextdoc');
    for (const [command, rest] of [['check', []], ['lint', []], ['reaffirm', [id, '--reason', reason]]] as const) {
      const { code, stdout, stderr } = await run(['--store', selected, command, ...rest]);
      expect(code).toBe(command === 'reaffirm' ? 2 : 1);
      for (const action of ['link', 'reaffirm', 'unlink']) expect(joined(stdout + stderr)).toContain(`ctxdoc --store='${selected}' ${action} ${id}`);
    }
  }, 20_000);

  it.each(['\u00A0', '\u2009', '\u202F', '\u2003', '\u3000', 'accent'])('distinguishes lookalike claim texts: %s', async (character) => {
    await link(price);
    const accented = 'Discounts apply to the café order.';
    await edit(capability, text, accented);
    await edit(`.contextdoc/changes/${basename(await recordOf('add'))}`, text, accented);
    await confirm();
    const original = await readFile(at(capability));
    const lost = character === 'accent' ? accented.normalize('NFD') : accented.replace('café order', `café${character}order`);
    const saved = await correct(lost);
    expect(saved).toMatchObject({ code: 0, stderr: '' });
    const indicator = character === 'accent' ? 'The texts differ in characters that look alike.'
      : `café{U+${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}}order`;
    expect(question(saved)).toContain(indicator);
    await writeFile(at(capability), original);
    for (const asked of [await ask(), await correct(replacement, { answer: no }), await run(['retire', id, '--reason', reason], { answer: no })]) {
      const screen = question(asked);
      const heading = 'Lost correction, which the claim does not have:';
      expect(screen).toContain(heading);
      expect(screen.indexOf(heading)).toBeGreaterThan(screen.indexOf(price));
      expect(screen).toContain(character === 'accent'
        ? 'This lost correction and the text in the claim now look the same, but some of their characters are different.'
        : indicator);
    }
  }, 20_000);

  it.each([true, false])('ends the hand-edited text cause at the fact only in reaffirm (previous confirmation: %s)', async (confirmed) => {
    await link(price);
    if (confirmed) await confirm();
    const original = await readFile(at(capability), 'utf8');
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    await writeFile(at(capability), original.replace(text, 'An edited rule.'));
    const fact = new RegExp(`has another text than changes/[^\\n]+, ${confirmed ? 'its last answer' : 'which brought it'}`);
    const advice = 'Do not put the old text back: a correction was lost too, and what to do about it is said below';
    const screen = question(await ask());
    expect(screen).toMatch(new RegExp(`${fact.source}\\n`));
    expect(screen).not.toContain(advice);
    for (const command of [['check'], ['lint'], ['show', 'prices'], ['confirm', id]]) {
      const { stdout, stderr } = await run(command);
      expect(joined(stdout + stderr)).toContain(advice);
    }
    expect(question(await run(['unlink', id, price, '--reason', reason], { answer: no }))).toContain(advice);
    expect(question(await correct('A fresh rule.', { answer: no }))).toContain('A yes replaces the text in the claim');
    expect(question(await run(['retire', id, '--reason', reason], { answer: no }))).not.toContain(advice);
  }, 20_000);

  it.each(['one lost', 'two lost', 'two matching', 'two others', 'changed code', 'one new place', 'thirty new places', 'record missing', 'no ties'])(
    'does not count the recovered text as left out: %s', async (scenario) => {
      const tied = scenario !== 'no ties';
      if (tied) {
        await link(price);
        await linkTest(cheaper);
      }
      await confirm();
      const previous = await readFile(at(capability));
      const confirmFile = await recordOf('confirm');
      expect(await correct()).toMatchObject({ code: 0, stderr: '' });
      if (scenario === 'two lost' || scenario === 'two others') {
        expect(await correct('Seven or more copies get 10% off.')).toMatchObject({ code: 0, stderr: '' });
      }
      if (scenario === 'two others') expect(await correct('Eight or more copies get 10% off.')).toMatchObject({ code: 0, stderr: '' });
      await writeFile(at(capability), previous);
      if (scenario === 'two matching') {
        expect(await correct()).toMatchObject({ code: 0, stderr: '' });
        await writeFile(at(capability), previous);
      }
      if (scenario === 'changed code') await changePrice();
      const extra = scenario === 'one new place' ? 1 : scenario === 'thirty new places' ? 30 : 0;
      if (extra > 0) {
        const symbols = Array.from({ length: extra }, (_, index) => `extra${String(index)}`);
        await writeFile(at('src/extra.ts'), symbols.map((name) => `export const ${name} = 5;\n`).join(''));
        await link(...symbols.map((name) => `src/extra.ts#${name}`));
      }
      if (scenario === 'record missing') await rm(confirmFile);
      const asked = await correct(replacement, { answer: no });
      expect(asked.code).toBe(1);
      const end = prompt(asked);
      expect(end).toContain(`Confirm ${id} with the new text (the same as a lost correction)${tied ? ' and the code of now' : ''}`);
      if (scenario === 'two lost') expect(end).toContain('leave out 1 other lost correction');
      else if (scenario === 'two others') expect(end).toContain('leave out 2 other lost corrections');
      else expect(end).not.toContain('leave out');
      if (scenario === 'one lost' || scenario === 'two matching') expect(end).toContain('and accept its test? Only y or yes does both:');
      if (extra > 0) expect(end).toContain(`${String(extra)} place${extra === 1 ? '' : 's'} that nobody had confirmed`);
      if (scenario === 'changed code') expect(end).toContain('which changed in 1 place');
      if (scenario === 'record missing') expect(end).toContain('store that 1 of its records is lost');
      if (scenario === 'no ties') expect(end).not.toContain('the code of now');
    }, 20_000,
  );

  it('names each lookalike pair next to the lost text and separates the current text', async () => {
    await link(price);
    const before = 'Café copies get a discount.';
    await edit(capability, text, before);
    await edit(`.contextdoc/changes/${basename(await recordOf('add'))}`, text, before);
    await confirm();
    const original = await readFile(at(capability), 'utf8');
    const current = before.normalize('NFD');
    const cyrillic = before.replace('copies', 'cоpies');
    const greek = before.replace('copies', 'cοpies');
    const newText = cyrillic.normalize('NFD');
    expect(await correct(cyrillic)).toMatchObject({ code: 0, stderr: '' });
    expect(await correct(greek)).toMatchObject({ code: 0, stderr: '' });
    await writeFile(at(capability), original.replace(before, current));
    for (const [command, label, asked] of [
      ['reaffirm', 'the text of before', await ask()],
      ['correct', 'the text before', await correct(newText, { answer: no })],
      ['retire', 'the confirmed text', await run(['retire', id, '--reason', reason], { answer: no })],
    ] as const) {
      const screen = question(asked);
      const lineFor = (other: string): string => `    This lost correction and ${other} look the same, but some of their characters are different.`;
      expect(screen.split(lineFor('another lost correction'))).toHaveLength(2);
      for (const other of [label, 'the text in the claim now']) expect(screen.split(lineFor(other))).toHaveLength(3);
      expect(screen).not.toContain('The texts differ in characters that look alike.');
      if (command === 'correct') {
        expect(screen.split(lineFor('the new text'))).toHaveLength(3);
        expect(screen).toContain(`  New text: ${newText}\n    The new text and the text in the claim now look the same, but some of their characters are different.`);
        expect(screen.indexOf(lineFor('the new text'))).toBeLessThan(screen.indexOf('\nCorrection:'));
      }
      if (command === 'reaffirm') expect(screen).toContain(`\n\nText in the claim now: ${current}`);
    }
    const visiblyDifferent = question(await correct('Café cоpies get a refund.', { answer: no }));
    expect(visiblyDifferent).not.toContain('and the new text look the same');
    expect(visiblyDifferent).not.toContain('The new text and the text in the claim now look the same');
  }, 20_000);

  it.each(['к', 'у', 'ν', 'υ'])('does not treat a visibly different letter as a lookalike: %s', async (letter) => {
    await link(price);
    const latin = { к: 'k', у: 'y', ν: 'v', υ: 'u' }[letter] ?? '';
    const nearby = `${text} Mark ${latin}.`;
    await edit(capability, text, nearby);
    await edit(`.contextdoc/changes/${basename(await recordOf('add'))}`, text, nearby);
    const previous = await readFile(at(capability));
    expect(await correct(`${text} Mark ${letter}.`)).toMatchObject({ code: 0, stderr: '' });
    await writeFile(at(capability), previous);
    expect(question(await ask())).not.toContain('look the same');
  }, 20_000);

  it('uses the short alphabet list only when a correction is lost', async () => {
    await link(price);
    const latin = 'aeopcxijs ABEKMHOPCTXIJS o ABEZHIKMNOPTYX';
    const otherScripts = 'аеорсхіјѕ АВЕКМНОРСТХІЈЅ ο ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ';
    await edit(capability, text, latin);
    await edit(`.contextdoc/changes/${basename(await recordOf('add'))}`, text, latin);
    const previous = await readFile(at(capability));
    const first = await correct(otherScripts);
    expect(first.code).toBe(0);
    expect(question(first)).not.toContain('look alike');
    expect(question(first)).not.toContain('look the same');
    await writeFile(at(capability), previous);
    expect(question(await ask())).toContain('This lost correction and the text in the claim now look the same, but some of their characters are different.');
  }, 20_000);

  it('puts the current text outside the lost correction block in reaffirm', async () => {
    await link(price);
    await confirm();
    const previous = await readFile(at(capability));
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    await writeFile(at(capability), previous);
    expect(question(await ask())).toContain(`    ${replacement}\n\nText in the claim now: ${text}\n`);
  }, 20_000);

  it('marks equal before and current texts the same way when compared with a lost correction', async () => {
    await link(price);
    const spaced = text.replace('copies get', 'copies  get');
    await edit(capability, text, spaced);
    await edit(`.contextdoc/changes/${basename(await recordOf('add'))}`, text, spaced);
    await confirm();
    const original = await readFile(at(capability));
    // The correction rejects a text that only changes its outside spacing, not its internal spacing.
    expect(await correct(text)).toMatchObject({ code: 0, stderr: '' });
    await writeFile(at(capability), original);
    const screen = question(await correct(replacement, { answer: no }));
    const marked = spaced.replace('  ', '{U+0020}{U+0020}');
    expect(screen).toContain(`Text before: ${marked}`);
    expect(screen).toContain(`Text in the claim now: ${marked}`);
  }, 20_000);

  it.each([40, 80])('shows the full texts after thirty ties at %i columns and marks hidden text and spaces', async (columns) => {
    const symbols = Array.from({ length: 30 }, (_, index) => `price${String(index)}`);
    await writeFile(at(shop), code + symbols.map((name) => `export const ${name} = 10;\n`).join(''));
    await link(...symbols.map((name) => `${shop}#${name}`));
    await confirm();
    const original = await readFile(at(capability));
    const long = `Six copies qualify. ${'This text takes several rows. '.repeat(5)}End of the correction.`;
    expect(await correct(long)).toMatchObject({ code: 0, stderr: '' });
    const file = await recordOf('correct');
    const saved = await readFile(file, 'utf8');
    await writeFile(at(capability), original);
    const invisible = `${long}\n  Only y or yes\u001b[2J`;
    await writeFile(file, saved.replace(`text: ${long}`, `text: ${JSON.stringify(invisible)}`));
    const newText = 'Seven or more copies get 10% off.';
    const asked = await correct(newText, { answer: no, terminal: { columns: () => columns } });
    const tail = question(asked).split('Who can answer:').at(-1) ?? '';
    expect(question(asked).split('End of the correction.')).toHaveLength(2);
    const aboveCode = question(asked).split('Code (')[0] ?? '';
    for (const label of ['Text before:', 'Text in the claim now:', 'New text:']) {
      expect(aboveCode).not.toContain(label);
      expect(question(asked).split(label)).toHaveLength(2);
    }
    expect(tail.indexOf('Lost correction, which the claim does not have:')).toBeLessThan(tail.indexOf('Correction:'));
    expect(tail).toContain(`${long}{U+000A}  Only y or yes{U+001B}[2J`);
    expect(tail).toContain(`Text in the claim now: ${text}`);
    expect(tail).toContain(`New text: ${newText}`);
    expect(asked.asked[0]).not.toContain('\u001b');
    await writeFile(file, saved.replace(`text: ${long}`, `text: ${JSON.stringify(text + ' ')}`));
    const spaces = await reaffirm({ answer: no, terminal: { columns: () => columns } });
    expect(question(spaces)).toContain(`${text}{U+0020}`);
  }, 20_000);

  it('uses the correction for code and text before, including in the views', async () => {
    await link(price);
    await confirm();
    await changePrice('copies >= LIMIT ? copies * 8 : copies * 10');
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    commit();
    await changePrice('copies >= LIMIT ? copies * 7 : copies * 10');
    const result = await correct('The next price.', { answer: no });
    expect(result.code).toBe(1);
    expect(result.asked[0]).toContain(`Text before: ${replacement}`);
    expect(result.asked[0]).toContain('copies * 8');
    expect(result.asked[0]).toContain('copies * 7');
    expect(result.asked[0]).not.toContain('copies * 9');
    await done(['render']);
    const view = await readFile(at('.contextdoc/views/prices.product.md'), 'utf8');
    expect(view).toContain(replacement);
    expect(view).toContain('Pedro Example');
    expect(view).not.toContain(text);
  }, 20_000);

  it.each(['missing', 'unreadable', 'newer', 'no ties'] as const)('refuses before suggesting reaffirm for the same text: %s', async (problem) => {
    await link(price);
    await confirm();
    if (problem === 'missing') await rm(at(shop));
    if (problem === 'unreadable') await writeFile(at(shop), 'export function price(');
    if (problem === 'newer') {
      const replace = /fingerprint: \S+:/;
      await edit(capability, replace, 'fingerprint: v999:');
      const file = await recordOf('confirm');
      await edit(`.contextdoc/changes/${basename(file)}`, replace, 'fingerprint: v999:');
    }
    if (problem === 'no ties') {
      await changePrice();
      await unlink(price);
    }
    await refuses(text, problem === 'no ties' ? 'tied to no code' : 'cannot be corrected');
  }, 20_000);

  it.each(['retired', 'proposed'])('refuses a %s claim', async (status) => {
    await edit(capability, 'status: inferred', `status: ${status}`);
    await refuses(replacement, status);
  }, 20_000);

  it('puts back a missing tie and accepts a test', async () => {
    await link(price, rounded);
    await linkTest(cheaper);
    await confirm();
    await edit(capability, / +- target: src\/shop\.ts#rounded\n[^\n]*\n[^\n]*\n/, '');
    const result = await correct();
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.asked[0]).toContain('What is put back');
    const file = await recordOf('correct');
    expect(await readFile(file, 'utf8')).toContain(`acceptedIn: ${basename(file).slice(11, -5)}`);
    expect(await readFile(at(capability), 'utf8')).toContain(rounded);
    await done(['check']);
    await done(['lint']);
  }, 20_000);

  it('does not use the recorded replaced text to check or show a claim', async () => {
    await link(price);
    await confirm();
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    const file = await recordOf('correct');
    await edit(`.contextdoc/changes/${basename(file)}`, `from: ${text}`, 'from: This is not a confirmation.');
    await done(['check']);
    await done(['lint']);
    const shown = await done(['show', 'prices']);
    expect(shown.stdout).toContain(replacement);
    expect(shown.stdout).not.toContain('This is not a confirmation.');
  }, 20_000);

  it.each([40, 80])('leaves both texts plain and repeats them below coloured code at %i columns', async (columns) => {
    await link(price);
    await confirm();
    await edit(shop, '  return copies', '  // Escaped \x1b[2J\n  return copies');
    await changePrice();
    const newText = `Six copies qualify. ${'This text takes several rows. '.repeat(5)}End of new text.`;
    const plain = await correct(newText, { answer: no, terminal: { columns: () => columns } });
    expect(plain.code).toBe(1);
    expect(plain.asked[0]).not.toContain('\x1b');
    expect(plain.asked[0]).toContain('{U+001B}[2J');
    expect(joined(plain.asked[0] ?? '').split(newText)).toHaveLength(3);
    const afterCode = (plain.asked[0] ?? '').split('Who can answer:').at(-1);
    expect(joined(afterCode ?? '')).toMatch(new RegExp(`Text before: ${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(as Pedro Example confirmed it on [^)]+\\)\n  New text:`));
    expect(joined(afterCode ?? '')).toContain('Reason: The discount starts at six.');
    for (const depth of [16, 256] as const) {
      const painted = await correct(newText, inColour(depth, columns));
      expect(painted.code).toBe(1);
      expect(painted.asked[0]).toContain(bands[depth]);
      expect(painted.asked[0]?.replace(orders, '')).toBe(plain.asked[0]);
      for (const row of painted.asked[0]?.split('\n') ?? []) {
        if (row.includes('\x1b')) expect(row.replace(orders, '')).toMatch(/^\*? *\d* \|/);
      }
    }
  }, 20_000);

  it('accepts either complete side of a real merge of two competing corrections', async () => {
    await link(price);
    await confirm();
    commit();
    const firstBranch = git('branch', '--show-current').trim();
    git('switch', '-qc', 'other');
    const otherText = 'Seven or more copies get 10% off.';
    expect(await correct(otherText)).toMatchObject({ code: 0, stderr: '' });
    commit();
    git('switch', '-q', firstBranch);
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    commit();
    expect(() => git('merge', '--no-edit', 'other')).toThrow();
    expect(git('diff', '--name-only', '--diff-filter=U').trim()).toBe(capability);
    for (const [side, chosen] of [['ours', replacement], ['theirs', otherText]] as const) {
      git('checkout', `--${side}`, '--', capability);
      await done(['check']);
      await done(['lint']);
      expect((await done(['show', 'prices'])).stdout).toContain(chosen);
    }
    git('add', capability);
    git('commit', '-qm', 'Keep one complete answer');
    expect(git('rev-list', '--parents', '-1', 'HEAD').trim().split(' ')).toHaveLength(3);
  }, 20_000);
});

describe('correct round two', () => {
  it('refuses surrounding spaces on the same text and trims a different text before showing and saving it', async () => {
    const before = await stored();
    for (const padded of [` ${text}`, `${text} `, `  ${text}  `]) {
      const result = await correct(padded);
      expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
      expect(joined(result.stderr)).toContain('the new text is the same as the text in the claim');
      expect(await stored()).toEqual(before);
    }
    const saved = await correct(`  ${replacement}  `);
    expect(saved).toMatchObject({ code: 0, stderr: '' });
    expect(saved.asked[0]).toContain(`New text: ${replacement}\n`);
    expect(await readFile(await recordOf('correct'), 'utf8')).toContain(`text: ${replacement}\n`);
    expect(await readFile(at(capability), 'utf8')).toContain(`text: ${replacement}\n`);
  }, 20_000);

  it('separates the correction from the list and says exactly what it saves', async () => {
    const result = await correct();
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const screen = joined(result.asked[0] ?? '');
    expect(screen).toContain(`Claim ${id} of capabilities/prices.yaml:\n`);
    expect(screen).toContain('as the claim was written, which nobody has confirmed');
    expect(screen).toContain('Who can answer:\n  Ada Example\n  Pedro Example\n\nCorrection:\n');
    expect(screen).toContain(`\n  New text: ${replacement}\n  Reason: The discount starts at six.\n\n`);
    expect(screen).toMatch(/^A yes confirms this claim with the new text,/m);
    expect(await readFile(await recordOf('correct'), 'utf8')).toContain(`intent: Correct ${id} of prices.`);
  }, 20_000);

  it('attributes the text before to its confirmer after a hand edit and an unlink', async () => {
    await link(price, rounded);
    git('config', 'user.name', 'Ada Example');
    await confirm();
    git('config', 'user.name', 'Pedro Example');
    await edit(capability, text, 'Hand-edited text.');
    await unlink(rounded);
    const result = await correct(replacement, { answer: no });
    const screen = joined(result.asked[0] ?? '');
    expect(result.code).toBe(1);
    expect(screen).toContain(`Text before: ${text} (as Ada Example confirmed it on`);
    expect(screen).toContain('Text in the claim now: Hand-edited text.');
    expect(screen).not.toContain(`put back "${text}"`);
  }, 20_000);

  it.each(['--reason', '--text'])('names the specific missing %s without asking or saving', async (flag) => {
    const other = flag === '--reason' ? ['--text', replacement] : ['--reason', 'The threshold changed.'];
    const before = await stored();
    for (const args of [other, [...other, flag], [flag, ...other]]) {
      const result = await run(['correct', id, ...args]);
      expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
      expect(joined(result.stderr)).toMatch(new RegExp(`(?:give|value for) ${flag}(?:[ .]|$)`));
      expect(await stored()).toEqual(before);
    }
  }, 20_000);

  it('explains both required options and when to reaffirm in the help', async () => {
    const result = await run(['correct', '--help']);
    expect(result).toMatchObject({ code: 0, stderr: '', asked: [] });
    expect(result.stdout).toMatch(/--text <text>[^]*?It is needed/);
    expect(result.stdout).toMatch(/--reason <text>[^]*?It is needed/);
    expect(result.stdout).toContain('Use reaffirm if the claim is confirmed or in doubt');
    expect(result.stdout).not.toContain('’');
  });

  it.each(['missing', 'unreadable', 'newer', 'no code'] as const)('prints a correction that works after mending %s', async (problem) => {
    await link(price);
    const original = await readFile(at(shop));
    const originalClaim = await readFile(at(capability));
    if (problem === 'missing') await rm(at(shop));
    if (problem === 'unreadable') await writeFile(at(shop), 'export function price(');
    if (problem === 'newer') await edit(capability, /fingerprint: \S+:/, 'fingerprint: v999:');
    if (problem === 'no code') {
      await changePrice();
      await unlink(price);
    }
    const before = await stored();
    const refused = await correct();
    expect(refused).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(joined(refused.stderr)).not.toContain('ctxdoc reaffirm');
    expect(joined(refused.stderr)).toContain(`ctxdoc correct ${id} --text '<new text>' --reason '<why>'`);
    expect(await stored()).toEqual(before);
    if (problem === 'newer') await writeFile(at(capability), originalClaim);
    if (problem === 'missing' || problem === 'unreadable') await writeFile(at(shop), original);
    if (problem === 'no code') await link(price);
    if (problem === 'missing') expect(await reaffirm()).toMatchObject({ code: 2, asked: [] });
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    await done(['check']);
    await done(['lint']);
  }, 20_000);

  it('can link to moved code and unlink the old tie before correcting', async () => {
    await link(price);
    await edit(shop, 'function price(', 'function movedPrice(');
    const refused = await correct();
    expect(refused).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(refused.stderr).toContain(`ctxdoc link ${id}`);
    expect(refused.stderr).toContain(`ctxdoc unlink ${id} ${price}`);
    expect(refused.stderr).toContain(`ctxdoc correct ${id}`);
    await link(`${shop}#movedPrice`);
    await unlink(price);
    expect(await correct()).toMatchObject({ code: 0, stderr: '' });
    await done(['check']);
    await done(['lint']);
  }, 20_000);

  it('prints all three copyable commands for a missing tie with the selected store', async () => {
    await link(price);
    await edit(shop, 'function price(', 'function movedPrice(');
    const store = 'alternate store';
    await rename(at('.contextdoc'), at(store));
    const result = await run(['--store', store, 'correct', id, '--text', replacement, '--reason', reason]);
    expect(result).toMatchObject({ code: 2, asked: [] });
    const say = joined(result.stderr);
    expect(say).toContain(`ctxdoc --store='${store}' link ${id} '<that code>'`);
    expect(say).toContain(`ctxdoc --store='${store}' unlink ${id} ${price} --reason '<why>'`);
    expect(say).toContain(`ctxdoc --store='${store}' correct ${id} --text '<new text>' --reason '<why>'`);
    expect(say).not.toMatch(/^\s*, and then/m);
  }, 20_000);

  it.each([false, true])('prints the last unlink when the claim has no code (last answer lost: %s)', async (lost) => {
    await link(price);
    await confirm();
    await changePrice();
    await unlink(price);
    if (lost) {
      for (const op of ['unlink', 'confirm', 'link']) await rm(await recordOf(op));
    }
    const store = 'alternate store';
    await rename(at('.contextdoc'), at(store));
    const result = await run(['--store', store, 'correct', id, '--text', replacement, '--reason', reason]);
    expect(result).toMatchObject({ code: 2, asked: [] });
    const say = joined(result.stderr);
    expect(say).toContain(`ctxdoc --store='${store}' correct ${id} --text '<new text>' --reason '<why>'`);
    expect(say).toContain(`ctxdoc --store='${store}' unlink ${id} '<that code>' --reason '<why>'`);
    if (lost) expect(say).toContain('its last answer');
  }, 20_000);

  it('links and reaffirms in the named store when the same claim in the nearest store has no code either', async () => {
    await link(price);
    await confirm();
    await changePrice();
    await unlink(price);
    const store = 'alternate store';
    await cp(at('.contextdoc'), at(store), { recursive: true });
    const before = await stored();
    const advice = await run(['--store', store, 'check'], { terminal: { columns: () => 40 } });
    expect(advice.code).toBe(1);
    const prefix = `ctxdoc --store='${store}'`;
    const linkLine = `${prefix} link ${id}`;
    const reaffirmLine = `${prefix} reaffirm ${id} --reason '<why>'`;
    expect(advice.stdout.replace(/\n {6}/g, '')).toContain(`with ${linkLine} and that code`);
    expect(advice.stdout.split('\n').some((line) => line.includes(linkLine))).toBe(true);
    expect(advice.stdout).toContain(`\n    ${reaffirmLine}\n`);
    for (const command of [`${linkLine} ${price}`, reaffirmLine.replace('<why>', reason)]) {
      const argv = execFileSync('bash', ['-c', `set -- ${command}; shift; printf '%s\\0' "$@"`], { encoding: 'utf8' }).split('\0').slice(0, -1);
      expect(await run(argv)).toMatchObject({ code: 0, stderr: '' });
    }
    expect((await run(['--store', store, 'check'])).code).toBe(0);
    expect((await run(['check'])).code).toBe(1);
    expect(await stored()).toEqual(before);
  }, 20_000);

  it('points to readable and comparable code before a correction, not to an unlink', async () => {
    await link(price);
    await writeFile(at(shop), 'export function price(');
    const result = await correct();
    expect(result).toMatchObject({ code: 2, asked: [] });
    expect(joined(result.stderr)).toContain('mend what cannot be read and use a version of ContextDoc that can compare the code');
    expect(result.stderr).not.toContain('ctxdoc unlink');
  }, 20_000);

  it.each(['manual text', 'missing record', 'manual doubt', 'missing tie', 'stored doubt'] as const)('describes this yes for %s', async (issue) => {
    await link(price, rounded);
    await confirm();
    if (issue === 'manual text') await edit(capability, text, 'Hand-edited text.');
    if (issue === 'missing record') await rm(await recordOf('confirm'));
    if (issue === 'manual doubt') await edit(capability, 'status: confirmed', 'status: in-doubt');
    if (issue === 'missing tie') await edit(capability, / +- target: src\/shop\.ts#rounded\n[^\n]*\n[^\n]*\n/, '');
    if (issue === 'stored doubt') {
      await changePrice();
      await unlink(rounded);
    }
    const result = await correct(replacement, { answer: no });
    expect(result.code).toBe(1);
    const screen = joined(result.asked[0] ?? '');
    expect(screen).not.toMatch(/put back "|still true|ctxdoc reaffirm/);
    expect(screen).toContain({
      'manual text': 'A yes replaces the text in the claim',
      'missing record': 'A yes records the missing answer as lost',
      'manual doubt': 'A yes ends that doubt',
      'missing tie': 'a yes puts that tie back',
      'stored doubt': 'also if everything goes back to what it was. A yes ends that doubt',
    }[issue]);
  }, 20_000);

  it('prints both options for a doubt at the same level with the selected store', async () => {
    await link(price);
    await confirm();
    await changePrice();
    const store = 'alternate store';
    await rename(at('.contextdoc'), at(store));
    const result = await run(['--store', store, 'check']);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(`    ctxdoc --store='${store}' reaffirm ${id} --reason '<why>'\n`);
    expect(result.stdout).toContain(`\n  If the text needs to change: \n    ctxdoc --store='${store}' correct ${id} --text '<new text>' --reason '<why>'\n`);
    expect(await run(['--store', store, 'correct', id, '--text', replacement, '--reason', 'The threshold changed.'])).toMatchObject({ code: 0, stderr: '' });
  }, 20_000);
});

it('reaffirm says that the code of an inferred claim was first tied, not necessarily confirmed', async () => {
  await link(price);
  await changePrice();
  const result = await ask();
  expect(result.code).toBe(1);
  const printed = joined(result.asked[0] ?? '');
  expect(printed).toContain('Comments and layout were not compared with what was confirmed or first tied');
  expect(printed).not.toContain('Comments and layout were not compared with what was confirmed:');
}, 20_000);

const palettes = {
  16: ['\x1b[41m\x1b[K\x1b[97m', '\x1b[44m\x1b[K\x1b[97m'],
  256: ['\x1b[48;5;124m\x1b[K\x1b[38;5;231m', '\x1b[48;5;23m\x1b[K\x1b[38;5;231m'],
} as const;
const reset = '\x1b[0m';
const bands = { 16: '\x1b[40m\x1b[K\x1b[97m', 256: '\x1b[48;5;234m\x1b[K\x1b[38;5;252m' } as const;
// eslint-disable-next-line no-control-regex -- Match only the approved terminal orders, not arbitrary ANSI.
const orders = /\x1b\[(?:K|(?:0|40|41|44|97|96|93|92|37|48;5;(?:234|124|23)|38;5;(?:252|231|117|222|219|108|151))m)/g;
const inColour = (depth: 16 | 256, columns = 80): Options => ({
  answer: no, terminal: { columns: () => columns, colours: (output) => output === 'stdout' ? depth : undefined },
});

describe('colour in the reaffirm question', () => {
  it('paints every code row after wrapping, preserving marks and visible controls in both palettes', async () => {
    const controls = '\x1b[31m\x1b]0;\u009b\u202e';
    await edit(shop, '  return copies', `  // unchanged ${controls}\n\t// before ${controls} ${'long '.repeat(20)}\n  return copies`);
    commit();
    await link(price);
    await confirm();
    await edit(shop, '\t// before', '\t// now');
    await changePrice();
    const storedBefore = await stored();
    for (const columns of [40, 80, 200]) {
      const plain = await reaffirm({ answer: no, terminal: { columns: () => columns } });
      for (const depth of [16, 256] as const) {
        const [before, now] = palettes[depth];
        const result = await reaffirm(inColour(depth, columns));
        const check = (painted: string, unpainted: string): void => {
          expect(painted.replace(orders, '')).toBe(unpainted);
          const plainRows = unpainted.split('\n');
          let paint: string = before;
          painted.split('\n').forEach((row, index) => {
            const plainRow = plainRows[index] ?? '';
            if (plainRow === '  Now:') paint = now;
            if (!/^([* ]) +\d* \| /.test(plainRow)) expect(row).toBe(plainRow);
            else {
              expect(row.startsWith(plainRow.startsWith('* ') ? paint : bands[depth])).toBe(true);
              expect(row.endsWith(reset)).toBe(true);
              expect(row.slice(0, -reset.length)).not.toContain(reset);
            }
          });
        };
        expect(result).toMatchObject({ code: 1, stderr: '' });
        check(result.stdout, plain.stdout);
        check(result.asked[0] ?? '', plain.asked[0] ?? '');
        for (const visible of ['{U+001B}', '{U+009B}', '{U+202E}']) {
          expect(plain.stdout.replace(/\n[* ] +\| /g, '')).toContain(visible);
        }
        expect(plain.stdout).not.toContain('\x1b');
        expect(result.stdout).toContain(`${before}* `);
        expect(result.stdout).toContain(`${now}* `);
        if (columns === 40) expect(result.stdout).toContain(`${now}*      | `);
        if (depth === 256 && columns === 80) {
          expect(result.stdout).toContain('\x1b[38;5;108m// unchanged {U+001B}[31m{U+001B}]0;{U+009B}{U+202E}');
          expect(result.stdout).toContain('\x1b[38;5;151m// now {U+001B}[31m{U+001B}]0;{U+009B}{U+202E}');
        }
      }
    }
    expect(await stored()).toEqual(storedBefore);
  }, 20_000);

  it.each(['added', 'removed'] as const)('paints an empty line only on the side where it was %s', async (kind) => {
    if (kind === 'removed') {
      await edit(shop, '  return copies', '\n  return copies');
      commit();
    }
    await link(price);
    await confirm();
    await edit(shop, kind === 'added' ? '  return copies' : '\n\n  return copies', '\n  return copies');
    // A blank line alone does not change the fingerprint; another edit makes both versions visible.
    await changePrice();
    const result = await reaffirm(inColour(16));
    const [before, now] = palettes[16];
    expect(result.stdout.split('\n').filter((row) => row.endsWith(` | ${reset}`))).toEqual([
      `${kind === 'added' ? now : before}*    4 | ${reset}`,
    ]);
  }, 20_000);

  it('paints all rows if nothing matches', async () => {
    await writeFile(at(shop), 'export const one = 1;\nexport const two = 2;');
    commit();
    await link(shop);
    await confirm();
    await writeFile(at(shop), 'export const three = 3;\nexport const four = 4;');
    const [before, now] = palettes[16];
    expect((await reaffirm(inColour(16))).stdout.split('\n').filter((row) => row.includes('\x1b'))).toEqual([
      `${before}*    1 | export const one = 1;${reset}`,
      `${before}*    2 | export const two = 2;${reset}`,
      `${now}*    1 | export const three = 3;${reset}`,
      `${now}*    2 | export const four = 4;${reset}`,
    ]);
  }, 20_000);

  it('uses the ordinary band, without changed rows, when no comparison is available', async () => {
    await link(price);
    await confirm();
    const same = await reaffirm(inColour(16));
    expect(same.stdout.replace(orders, '')).toBe((await ask()).stdout);
    // The fingerprint at linking has no copy in git.
    await edit(shop, 'Math.round(cents)', 'Math.floor(cents)');
    await link(rounded);
    await edit(shop, 'Math.floor(cents)', 'Math.ceil(cents)');
    const plain = await ask();
    expect(plain.stdout).toContain('git has no copy of the code as it was then.');
    const changed = await reaffirm(inColour(16));
    expect(changed.stdout.replace(orders, '')).toBe(plain.stdout);
    expect(changed.stdout).toContain(bands[16]);
    expect(changed.stdout).not.toContain(palettes[16][0]);
    expect(changed.stdout).not.toContain(palettes[16][1]);
  }, 20_000);

  it('colours the tests in the old and new questions and saves a yes when the question stays the same', async () => {
    await linkTest(cheaper);
    await confirm();
    await edit(tests, '.toBe(45)', '.toBe(46)');
    const saved = await stored();
    const answer = await reaffirm({ ...inColour(256), answer: yes });
    expect(answer).toMatchObject({ code: 0, stderr: '' });
    expect(answer.stdout.split("\x1b[38;5;222m'takes 10 % off'")).toHaveLength(3);
    expect(answer.stdout).toContain('\x1b[38;5;219m45');
    expect(answer.stdout).toContain('\x1b[38;5;219m46');
    expect(await stored()).toHaveLength(saved.length + 1);
  }, 20_000);
});

async function stored(): Promise<[string, string][]> {
  const entries = await readdir(at('.contextdoc'), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(file, 'utf8')]));
}
async function edit(path: string, from: string | RegExp, to: string): Promise<void> {
  const before = await readFile(at(path), 'utf8');
  const after = before.replace(from, () => to);
  expect(after, `${String(from)} is not in ${path}`).not.toBe(before);
  await writeFile(at(path), after);
}
const changePrice = (to = 'copies * 10 - (copies >= LIMIT ? copies : 0)'): Promise<void> => edit(shop, /return .*LIMIT.*;/, `return ${to};`);

describe.each(['reaffirm', 'unlink'])('%s reason privacy', (command) => {
  const address = 'ana@ejemplo.com';
  const hiddenAddress = 'ana\uFEFF@ejemplo.com';
  const oneClaim = 'give one claim id';
  const usageHelp = 'check the command and its options';
  const answer = (...args: string[]): string[] => [command, id, ...(command === 'unlink' ? [price] : []), ...args];
  // An unwrapped diagnostic makes it possible to assert both streams independently.
  const refused = async (args: string[], message: string): Promise<string> => {
    const before = await stored();
    const result = await run(args, { terminal: { columns: () => 200 } });
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain(message);
    expect(result.stderr).not.toMatch(/ana|ejemplo\.com|react@19/);
    expect(await stored()).toEqual(before);
    return result.stderr;
  };
  beforeEach(async () => {
    await link(price);
    await confirm();
    await changePrice('copies >= LIMIT ? copies * 8 : copies * 10');
  });
  it.each([
    ['an e-mail in a sentence', ['--reason', `lo confirmó ${address}`]],
    ['something that looks like one', ['--reason', 'react@19']],
    ['an invisible character next to @', ['--reason', 'ana\uFEFF@ejemplo.com']],
    ['an e-mail alone', ['--reason', address]],
    ['an e-mail after an equals sign', [`--reason=${address}`]],
    ['a reason that starts with hyphens', ['--reason', `--said-by=${address}`]],
  ])('refuses %s before asking or saving', async (_label, args) => {
    await refused(answer(...args), 'e-mail or something that looks like one in the reason');
  }, 20_000);
  it.each([
    [`--by=${address}`],
    [`--${address}`],
    [`--text=${address}`],
    [`--by=${hiddenAddress}`],
  ])('does not repeat an option with an e-mail', async (option) => {
    await refused(answer('--reason', 'lo confirmó', option), usageHelp);
  }, 20_000);
  it.each([
    ['option', [`--by=${address}`, command], ['--reason', 'lo dijo una clienta']],
    ['option then reason', [`--by=${address}`, '--reason', 'lo dijo una clienta', command], []],
    ['operand before the command', [address, command], ['--reason', 'lo dijo una clienta']],
    ['part of the command name', [`${command}${address}`], ['--reason', 'lo dijo una clienta']],
  ])('does not repeat an e-mail before dispatch: %s', async (_label, leading, trailing) => {
    await refused([...leading, id, ...trailing], usageHelp);
  }, 20_000);
  it.each([
    ['first', [address, 'said', 'so']],
    ['middle', ['said', address, 'today']],
    ['last', ['said', 'by', address]],
    ['twice', ['said', address, address]],
  ])('does not repeat an unquoted e-mail: %s', async (_where, words) => {
    await refused(answer('--reason', ...words), command === 'unlink' && words[0] === address ? 'e-mail or something that looks like one in the reason' : 'put the reason between quotes');
  }, 20_000);
  it.each([address, hiddenAddress])('does not repeat an e-mail supplied in place of the claim id: %s', async (claim) => {
    await refused([command, claim, '--reason', 'It was checked.'], 'give the claim id');
  }, 20_000);
  it('still saves a reason without an e-mail', async () => {
    const before = await stored();
    const result = await done(answer('--reason', 'lo confirmó una clienta'));
    expect(result.asked).toHaveLength(1);
    expect(result.stdout).toContain(command === 'unlink' ? price : `Reaffirmed ${id}`);
    const after = await stored();
    expect(after).toHaveLength(before.length + 1);
    expect(after.find(([, bytes]) => bytes.includes(`op: ${command}\n`))?.[1]).toContain('why: lo confirmó una clienta');
  }, 20_000);
  it('still rejects a person who is not on the list before checking the reason', async () => {
    git('config', 'user.name', 'Somebody Else');
    await refused(answer('--reason', address), 'is not on the list');
  }, 20_000);
  it('still rejects an empty or multiline reason or a caller without a terminal', async () => {
    await refused(answer('--reason', ''), 'a reason is needed');
    await refused(answer('--reason', 'one\ntwo'), 'the reason is not valid');
    const before = await stored();
    const result = await run(answer('--reason', address), { terminal: { input: false } });
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(result.stderr).toContain('is not one');
    expect(result.stderr).not.toContain(address);
    expect(await stored()).toEqual(before);
  }, 20_000);
  if (command === 'unlink') {
    it.each([
      ['a path', ['src/x@2/a.ts#b']],
      ['a test', ['--test', 'a.test.ts#installs react@19']],
      ['an invisible character next to @', [hiddenAddress]],
    ])('points to the ties without repeating an unknown target: %s', async (_label, targets) => {
      const stderr = await refused(['unlink', id, ...targets, '--reason', 'It belongs elsewhere.'], 'To see what it is tied to:');
      expect(stderr).toContain('ctxdoc show prices');
      expect(stderr).not.toContain(targets.at(-1));
    }, 20_000);
    it('can let go of a known tie with react@19 in its title', async () => {
      const title = 'installs react@19';
      const target = `${tests}#${title}`;
      await edit(tests, testCode, `${testCode}\nit('${title}', () => { expect(true).toBe(true); });\n`);
      await linkTest(target);
      const result = await done(['unlink', id, '--test', target, '--reason', 'It belongs elsewhere.']);
      expect(result.asked).toHaveLength(1);
      expect(result.stdout).toContain(target);
      expect((await done(['show', 'prices'])).stdout).not.toContain(target);
    }, 20_000);
    it('still names a missing target that looks like a path', async () => {
      const target = 'src/@types/a.ts#b';
      await refused(['unlink', id, target, '--reason', 'It belongs elsewhere.'], `${target}: the claim is not tied to it`);
      await mkdir(at('src/@types'));
      await writeFile(at('src/@types/a.ts'), 'export function b() { return 1; }\n');
      await link(target);
      const result = await done(['unlink', id, target, '--reason', 'It belongs elsewhere.']);
      expect(result.stdout).toContain(target);
    }, 20_000);
  } else {
    it('asks for one claim id when given two with a quoted reason', async () => {
      const other = await add('rule');
      await refused(['reaffirm', id, other, '--reason', 'lo dijo una clienta'], oneClaim);
    }, 20_000);
    it('can reaffirm a claim with an e-mail in its text and read a legacy reason', async () => {
      const inDoubt = id;
      id = await add('rule', '--text', 'Send the sample receipt to ana@ejemplo.com.');
      await link(price);
      await confirm();
      const reaffirmed = await done(answer('--reason', 'The address is still right.'));
      expect(reaffirmed.asked[0]).toContain(address);
      await edit(`.contextdoc/changes/${basename(await recordOf('reaffirm'))}`, 'why: The address is still right.', 'why: ana@ejemplo.com was still right.');
      expect((await done(['lint'])).stdout).not.toContain('cannot be read');
      const check = await run(['check']);
      expect(check).toMatchObject({ code: 1, stderr: '' }); // The other claim is still in doubt.
      expect(check.stdout).toContain(inDoubt);
      expect(check.stdout).not.toContain('cannot be read');
      expect((await done(['show', 'prices'])).stdout).toContain(`${id} [confirmed]`);
      expect((await done(answer('--reason', 'The rule has not changed.'))).stdout).toContain(`Reaffirmed ${id}`);
    }, 20_000);
  }
});

/** The record of the last operation of that kind. */
async function recordOf(op: string): Promise<string> {
  const its = (await stored()).filter(([file, content]) => file.includes('changes') && content.includes(`op: ${op}\n`));
  return its.at(-1)?.[0] ?? '';
}

/** What was printed, with each line that goes on put back in its own. */
const joined = (printed: string): string => printed.replace(/\n {6}(?! *\d* \| )/g, '');
const question = ({ asked, stderr }: Run): string => {
  expect({ asked: asked.length, stderr }).toEqual({ asked: 1, stderr: '' });
  return joined(asked[0] ?? '').replace(/\d{4}-\d\d-\d\d(?!-chg)/g, 'that day');
};
const prompt = (result: Run): string => question(result).split('\n').at(-1) ?? '';
const lines = (...its: string[]): string => `\n${its.join('\n')}\n`;
const comparedNotes = [
  'Comments and layout were not compared with what was confirmed: they may have changed in any of the code below, also under "Before".',
  'Where a piece is shown before and now, a * marks each line that differs between the two, also in comments and layout.',
] as const;
const spacesNote = 'Character codes such as {U+0009} for a tab and {U+0020} for a space show differences in whitespace that would look the same.';
/** After a yes it is confirmed, and check ends with that code. */
async function endsWell(expected = 0): Promise<string> {
  const saved = await reaffirm();
  expect(saved).toMatchObject({ code: 0, stderr: '' });
  expect((await done(['show', 'prices'])).stdout).toContain(`${id} [confirmed]`);
  const checked = await run(['check']);
  expect(checked.code, checked.stdout).toBe(expected);
  return joined(checked.stdout);
}

describe('the question', () => {
  it('has the claim, its status, the code of before and of now, the tests, the reason, what changed, and as whom one answers', async () => {
    await link(price, limit);
    await linkTest(cheaper);
    await confirm();
    await changePrice();
    const result = await ask();
    expect(question(result).split('\n')).toEqual([
      'Looking in git for the code of before. It takes 10 s at the most.',
      'A person has to answer this. If you are an agent, stop and ask them to run it.',
      '',
      `Claim ${id} of capabilities/prices.yaml: ${text}`,
      '  Kind: rule',
      '  Audience: both',
      '  Written by: Pedro Example on that day',
      '  Source: ticket:SHOP-12',
      '  Status now: in-doubt',
      `  In doubt: ${price}: has changed since it was linked (the whole piece counts)`,
      '  Last confirmed by Pedro Example on that day, which says nothing of its code as it is now',
      '',
      ...comparedNotes,
      '',
      `Code (whole piece, has changed): ${price}`,
      '  Before, as Pedro Example confirmed it on that day:',
      '     3 | export function price(copies: number): number {',
      '*    4 |   return copies >= LIMIT ? copies * 9 : copies * 10;',
      '     5 | }',
      '', '  Now:',
      '     3 | export function price(copies: number): number {',
      '*    4 |   return copies * 10 - (copies >= LIMIT ? copies : 0);',
      '     5 | }',
      '',
      `Code (whole piece, has not changed): ${limit}`,
      '  Now, as Pedro Example confirmed it on that day:',
      '     1 | export const LIMIT = 5;',
      '',
      `Test (said to prove: asserts-real, has not changed): ${cheaper}`,
      '  Now, as Pedro Example confirmed it on that day:',
      "     1 | import { expect, it } from 'vitest';",
      '     2 | ',
      "     3 | it('takes 10 % off', () => {",
      '     4 |   expect(price(5)).toBe(45);',
      '     5 | });',
      '',
      `Why it is still true, as it will be kept: ${reason}`,
      '',
      'What changed:',
      `  Code (has changed): ${price}`,
      '', 'Who can answer:',
      '  Ada Example',
      '  Pedro Example',
      'A yes confirms this claim with its text and its code as they are now, and accepts its test, with your name, the date and that reason.',
      'After a yes the claim is not in doubt any more.',
      'You answer as Pedro Example, the name in git config user.name.',
      `Say that ${id} is still true with the code of now, which changed in 1 place, and accept its test? Only y or yes does both: `,
    ]);
  }, 20_000);

  it('of a claim with nothing changed says so, looks for nothing in git, and says nothing of a change in the last line', async () => {
    await link(price);
    await confirm();
    const result = await ask();
    expect(question(result)).toContain('\nNothing that it is tied to has changed.\n\nWho can answer:\n');
    expect(question(result)).not.toMatch(/Looking in git|What changed|After a yes the claim/);
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now? Only y or yes does it: `);
  });

  it('says nothing of code when the claim has none', async () => {
    id = await add('decision', '--alternative', 'A table');
    await confirm();
    const result = await ask();
    expect(question(result)).toContain('\nCode: none\nTests: none\n');
    expect(question(result)).not.toContain('Nothing that it is tied to');
    expect(prompt(result)).toBe(`Say that ${id} is still true? Only y or yes does it: `);
  });

  it('says that nobody has confirmed the code that was tied since', async () => {
    await link(price);
    await confirm();
    await link(rounded);
    const result = await ask();
    expect(question(result)).toContain(lines(`Code (whole piece, has not changed): ${rounded}`, '  Nobody has confirmed it yet. Now, as it was first tied:', '     7 | export function rounded(cents: number): number {'));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, with 1 place that nobody had confirmed? Only y or yes does it: `);
  });

  it('says of a signature that the rest of before may be another, also when it did not change', async () => {
    await link(price, rounded, '--signature');
    await confirm();
    await edit(shop, 'price(copies: number)', 'price(copies: number, title: string)');
    const result = await ask();
    const rest = '  Only its signature is known to be the one of before. The rest may be another, that nobody confirmed.';
    expect(question(result)).toContain(lines(`Code (signature, has changed): ${price}`, '  Only the signature counts: a later change in the rest of it will not be noticed.', '  Before, as Pedro Example confirmed it on that day:', rest, '*    3 | export function price(copies: number): number {'));
    expect(question(result)).toContain(lines(`Code (signature, has not changed): ${rounded}`, '  Only the signature counts: a later change in the rest of it will not be noticed.', '  Now, as Pedro Example confirmed it on that day:', rest, '     7 | export function rounded(cents: number): number {'));
  });
});

describe('what a yes does is in the question and in the last line', () => {
  it('code that was let go: who did it, when and why, with the code of before and the one of now', async () => {
    await link(price, rounded);
    await confirm();
    await changePrice();
    await unlink(price);
    const result = await ask();
    expect(question(result)).toContain(lines(
      `Code let go (whole piece, has changed): ${price}`,
      '  Pedro Example let go of it on that day: It is not about this.',
      '  A yes does not tie the claim to it again.',
      '  Before, as Pedro Example confirmed it on that day:',
      '     3 | export function price(copies: number): number {',
      '*    4 |   return copies >= LIMIT ? copies * 9 : copies * 10;',
      '     5 | }',
      '', '  Now:',
      '     3 | export function price(copies: number): number {',
      '*    4 |   return copies * 10 - (copies >= LIMIT ? copies : 0);',
      '     5 | }',
    ));
    expect(question(result)).toContain(lines('Nothing that it is tied to has changed.', 'What was let go, of which a yes says nothing:', `  Code let go (has changed): ${price}`));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, not counting 1 place that was let go? Only y or yes does it: `);
    await endsWell();
  });

  it('code that was let go and is not there, and a test that was let go and did not change', async () => {
    await link(price, rounded);
    await linkTest(cheaper);
    await confirm();
    await edit(shop, /export function price[^}]*}\n/, '');
    await unlink(price, '--test', cheaper);
    const result = await ask();
    expect(question(result)).toContain(lines('     5 | }', '', '  Now it is not there.', '', `Test let go (said to prove: asserts-real, has not changed): ${cheaper}`));
    expect(question(result)).toContain(lines('What was let go, of which a yes says nothing:', `  Code let go (is not there): ${price}`, `  Test let go (has not changed): ${cheaper}`));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, not counting 2 places that were let go? Only y or yes does it: `);
  });

  it('code that was let go and tied again: its tie has not changed, and the code did', async () => {
    await link(price);
    await confirm();
    await changePrice();
    await unlink(price);
    await link(price);
    const result = await ask();
    expect(question(result)).toContain(lines(`Code (whole piece, has changed): ${price}`, '  Pedro Example let go of it on that day: It is not about this.', '  Before, as Pedro Example confirmed it on that day:'));
    expect(prompt(result)).toContain('which changed in 1 place? ');
    await endsWell();
  });

  it('code that changed and is again as before is told with the reason that says that it changed', async () => {
    await link(price);
    await confirm();
    await changePrice();
    await unlink(price);
    await link(price);
    await writeFile(at(shop), code);
    const result = await ask();
    expect(question(result)).toContain(`\n  In doubt: ${price}: has changed since it was linked (the whole piece counts)\n`);
    expect(question(result)).toContain(lines(`Code (whole piece, changed and is again as before): ${price}`, '  Pedro Example let go of it on that day: It is not about this.', '  It changed after it was linked, and now it is again as Pedro Example confirmed it on that day:', '     3 | export function price(copies: number): number {'));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, with 1 place that changed and is again as before? Only y or yes does it: `);
    await endsWell();
  });

  it('a signature that is as before, when the whole piece counts now and it changed', async () => {
    await link(price, '--signature');
    await confirm();
    await unlink(price);
    await link(price);
    await changePrice();
    const result = await ask();
    expect(question(result)).toContain(lines(
      `Code (whole piece, has changed): ${price}`,
      '  Pedro Example let go of it on that day: It is not about this.',
      '  Before, only the signature counted, and now the whole piece does. A yes keeps it so.',
      '  The signature is as Pedro Example confirmed it on that day. The rest changed after it was linked, and nobody knows which one was confirmed.',
      '', '  Now:',
    ));
    expect(question(result)).toContain(lines('What changed:', `  Code (has changed, with no code of before): ${price}`));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, which changed in 1 place (it has no code of before to look at), and compare 1 piece of code in another way than before? Only y or yes does both: `);
    await endsWell();
  });

  it('a mode and a strength that somebody changed by hand and an unlink then took as good, which no reason names', async () => {
    await link(price, rounded);
    await linkTest(cheaper);
    await confirm();
    const file = await readFile(at(shop), 'utf8');
    // The value of its signature, which only the program can give.
    const other = await add('rule');
    await done(['link', other, price, '--signature']);
    const all = await readFile(at(capability), 'utf8');
    const signature = /mode: signature\n +(fingerprint: \S+)/.exec(all)?.[1] ?? '';
    const from = all.indexOf(`id: ${id}`);
    const its = all.slice(from).replace(/mode: body\n( +)fingerprint: \S+/, (_, space: string) => `mode: signature\n${space}${signature}`).replace('strength: asserts-real', 'strength: runs-only');
    await writeFile(at(capability), all.slice(0, from) + its);
    await unlink(rounded);
    expect(await readFile(at(shop), 'utf8')).toBe(file);
    const result = await ask();
    expect(question(result)).toContain(lines(`Code (signature, has not changed): ${price}`, '  Only the signature counts: a later change in the rest of it will not be noticed.', '  Before, the whole piece counted, and now only the signature does. A yes keeps it so.'));
    expect(question(result)).toContain(lines(`Test (said to prove: runs-only, has not changed): ${cheaper}`, '  Before, it was said to prove: asserts-real. A yes keeps what it is said to prove now.'));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, not counting 1 place that was let go, accept its test, compare 1 piece of code in another way than before, and keep what 1 test is said to prove, which is not what it was? Only y or yes does all of it: `);
  });

  it('a test file that does not parse, said with one full stop', async () => {
    await link(price);
    await linkTest(cheaper);
    await confirm();
    await changePrice();
    await edit('test/shop.test.ts', /$/, '\nit(\n');
    const printed = question(await ask());
    expect(printed).toContain('A yes does not accept this test: ');
    expect(printed).not.toMatch(/\.\.(\n|$)/);
  });

  it.each(['unreadable', 'cannot be compared', 'unreadable and missing'])('sends an inferred claim to check after mending code: %s', async (problem) => {
    await link(price, rounded);
    if (problem === 'cannot be compared') {
      await edit(capability, /fingerprint: \S+:/, 'fingerprint: v999:');
    } else if (problem === 'unreadable and missing') {
      await edit(capability, /fingerprint: \S+:/, 'fingerprint: v999:');
      await edit(shop, 'function rounded(', 'function roundThePrice(');
    } else {
      await writeFile(at(shop), 'export function price(');
    }
    const before = await stored();
    const result = await reaffirm({ terminal: { columns: () => 200 } });
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    const ending = [
      `  After that, see what check says about ${id}:`,
      '    ctxdoc check',
      '  If it says that the claim is in doubt, do what it says there.',
      '  If it does not, and the claim is true, confirm it:',
      `    ctxdoc confirm ${id}`,
    ];
    const printed = result.stderr.trimEnd().split('\n').map((line) => line.trimEnd());
    expect(printed.slice(-ending.length)).toEqual(ending);
    expect(result.stderr).toContain('  What to do: mend first what cannot be read or compared');
    if (problem === 'unreadable and missing') {
      expect(result.stderr.indexOf('  Then tie the claim')).toBeGreaterThan(result.stderr.indexOf('  What to do:'));
      expect(result.stderr.indexOf('  After that,')).toBeGreaterThan(result.stderr.indexOf('  Then tie the claim'));
    }
    expect(result.stderr).not.toContain('ctxdoc reaffirm');
    expect(await stored()).toEqual(before);
  });

  it.each(['confirmed', 'correct', 'only missing', 'in doubt'])('keeps the existing ending for %s', async (state) => {
    await link(price, rounded);
    if (state === 'confirmed' || state === 'in doubt') await confirm();
    if (state === 'in doubt') {
      await changePrice();
      await unlink(rounded);
    }
    if (state === 'only missing') await edit(shop, 'function price(', 'function priceTheOrder(');
    else await writeFile(at(shop), 'export function price(');
    const before = await stored();
    const result = await (state === 'correct' ? correct() : reaffirm());
    expect(result).toMatchObject({ code: 2, stdout: '', asked: [] });
    expect(joined(result.stderr)).toContain(state === 'correct'
      ? `\n  After that, correct the claim: \n    ctxdoc correct ${id} --text '<new text>' --reason '<why>'`
      : `\n  After that, if it is still true: \n    ctxdoc reaffirm ${id} --reason '<why>'`);
    expect(await stored()).toEqual(before);
  });

  it('a refusal for code that is gone, with what comes after that at the margin of what to do, and the quotes said once', async () => {
    await link(price, rounded);
    await confirm();
    await edit(shop, 'function price(', 'function priceTheOrder(');
    const { stderr } = await reaffirm();
    const printed = joined(stderr);
    expect(printed).toContain('\n  After that, if it is still true: \n    ctxdoc reaffirm ');
    expect(printed.match(/write each ' in it/g)).toHaveLength(1);
  });

  it('a strengthSource that no record of the test has, which a yes takes out and the question says so', async () => {
    await link(price);
    await linkTest(cheaper);
    await confirm();
    await edit(capability, /( +)strength: asserts-real/, '        strength: asserts-real\n        strengthSource: probe');
    expect(question(await ask())).toContain('\n  A yes takes its strengthSource out: no record of this test has it.\n');
    await endsWell();
    expect(await readFile(at(capability), 'utf8')).not.toContain('strengthSource');
  });

  it('a test that changed, and one that does not run, which a yes does not accept and check goes on naming', async () => {
    await link(price);
    await linkTest(cheaper);
    await linkTest(whole);
    await confirm();
    await edit(tests, 'toBe(45)', 'toBe(46)');
    await edit(tests, "it('rounds'", "it.skip('rounds'");
    const result = await ask();
    expect(question(result)).toContain(lines(`Test (said to prove: asserts-real, has changed): ${whole}`, '  A yes does not accept this test: does not run, because of the "skip" in line 7.', '  After a yes, check goes on naming it.', '  Before, as Pedro Example confirmed it on that day:'));
    expect(question(result)).toContain(' and accepts 1 of its 2 tests, with your name,');
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, which changed in 2 places (all are tests), and accept only 1 of its 2 tests? Only y or yes does both: `);
    expect(await endsWell(1)).toContain(`  Test: ${whole}: `);
  });

  it('a test that is not there', async () => {
    await link(price);
    await linkTest(cheaper);
    await confirm();
    await edit(tests, 'takes 10 % off', 'takes some off');
    const result = await ask();
    expect(question(result)).toContain(lines(`Test (said to prove: asserts-real, is not there): ${cheaper}`, '  A yes does not accept this test: the test is no longer there.', '  After a yes, check goes on naming it.'));
    expect(question(result)).toContain(' and does not accept its test, with your name,');
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, which changed in 1 place (it is a test), and leave its test not accepted? Only y or yes does both: `);
    expect(await endsWell(1)).toContain(`  Test: ${cheaper}: the test is no longer there`);
  });

  it('code whose code of before is not found: why, and the one of now', async () => {
    await edit(shop, 'cents: number', 'cents: number, up: boolean');
    await link(price, rounded);
    await confirm();
    await edit(shop, 'up: boolean', 'down: boolean');
    await changePrice();
    const result = await ask();
    expect(question(result)).toContain(lines(`Code (whole piece, has changed): ${rounded}`, '  Before, as Pedro Example confirmed it on that day: it cannot be shown: git has no copy of the code as it was then.', '', '  Now:', '     7 | export function rounded(cents: number, down: boolean): number {'));
    expect(question(result)).toContain(lines('What changed:', `  Code (has changed): ${price}`, `  Code (has changed, with no code of before): ${rounded}`));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, which changed in 2 places (1 has no code of before to look at)? Only y or yes does it: `);
  });

  it.each([
    ['another text', async (): Promise<void> => { await edit(capability, text, 'Six or more copies.'); }],
    ['another text that an unlink then took as good', async (): Promise<void> => { await edit(capability, text, 'Six or more copies.'); await unlink(limit); }],
  ])('%s, with the one that was confirmed', async (_, change) => {
    await link(price, limit);
    await confirm();
    await change();
    const result = await ask();
    expect(question(result)).toContain(`\nClaim ${id} of capabilities/prices.yaml: Six or more copies.\n`);
    expect(question(result)).toContain(lines('  The text of the claim is not the one of before. A yes takes it as it is now. Before, as Pedro Example confirmed it on that day, it was:', `    ${text}`));
    expect(prompt(result)).toContain(`Say that ${id} is still true with a text that is not the one of before and with the code of now`);
    await endsWell();
    expect(await readFile(at(capability), 'utf8')).toContain('text: Six or more copies.\n');
  });

  it('what somebody changed by hand and goes back', async () => {
    await link(price);
    await confirm();
    await edit(capability, 'kind: rule', 'kind: constraint');
    await edit(capability, 'ref: SHOP-12', 'ref: SHOP-13');
    const result = await ask();
    expect(question(result)).toMatch(/\nWhat a yes puts back, as changes\/\S+\.yaml has it:\n {2}Kind: constraint now, and rule after a yes\n {2}Source: ticket:SHOP-13 now, and ticket:SHOP-12 after a yes\n/);
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, and put back its kind and its sources as they were? Only y or yes does both: `);
    await edit(capability, 'ref: SHOP-13', 'ref: SHOP-12');
    expect(prompt(await ask())).toContain(', and put back its kind as it was? ');
    await endsWell();
    expect(await readFile(at(capability), 'utf8')).toMatch(/kind: rule[^]*ref: SHOP-12/);
  });

  it('a tie that is there twice: which one stays', async () => {
    await link(price);
    await confirm();
    const [tie = ''] = / +- target: src\/shop\.ts#price\n.*\n.*\n/.exec(await readFile(at(capability), 'utf8')) ?? [];
    await edit(capability, tie, tie + tie);
    const result = await ask();
    expect(question(result)).toContain(lines(`Code (whole piece, has not changed): ${price}`, '  The claim is tied to it 2 times. A yes leaves this one, and takes out: whole piece.'));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now, and leave only one tie to 1 place that is tied more than once? Only y or yes does both: `);
    await endsWell();
  });

  it('a record that is lost: first how to put it back, and that nobody knows what was confirmed', async () => {
    await link(price);
    await confirm();
    const file = await recordOf('confirm');
    const change = /chg-\w{8}/.exec(file)?.[0] ?? '';
    await rm(file);
    const result = await ask();
    expect(question(result)).toMatch(new RegExp(`\nOne of the records of this claim is not there\\. If it can be found, do not answer yes: press Enter, which saves nothing, and put it back\\.\n {2}${change}: put [^\n]+\nA yes stores that it is lost, and then check and lint do not name it any more\\.\n`));
    const because = 'the record of an answer is not there or cannot be read';
    expect(question(result)).toContain(lines(`Code (whole piece, nobody knows whether it changed): ${price}`, `  Nobody knows how it was before, because ${because}.`, '', '  Now:'));
    expect(question(result)).toContain(`\n  Nobody knows whether the text of the claim is the one of before, because ${because}. A yes takes it as it is now.\n`);
    expect(question(result)).toContain(lines('What may have changed:', `  Code (nobody knows whether it changed, with no code of before): ${price}`));
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now? The text may not be the one of before. The code may have changed in 1 place. That place has no code of before to look at. A yes also does this: store that 1 of its records is lost. Only y or yes does both: `);
    await endsWell();
  });

  it('without the record that brought it, says that nobody can compare what no answer changes', async () => {
    await link(price);
    await confirm();
    await rm(await recordOf('add'));
    expect(question(await ask())).toContain('\nWithout the record that brought the claim, nobody can tell whether its kind, its audience, its alternatives, its sources and who wrote it are as they were.\n');
  });

  it('several places at once', async () => {
    await link(price, limit, rounded);
    await confirm();
    await changePrice();
    await edit(shop, 'LIMIT = 5', 'LIMIT = 6');
    await edit(shop, 'Math.round', 'Math.floor');
    await unlink(limit);
    expect(prompt(await ask())).toBe(`Say that ${id} is still true with the code of now, which changed in 2 places, not counting 1 that was let go? Only y or yes does it: `);
  });
});

describe('the code that is shown', () => {
  it('warns about the new comment on a piece shown once even when another piece has marks', async () => {
    await edit(shop, 'return Math.round(cents);', 'return Math.round(cents); // old comment');
    commit();
    await link(price, rounded);
    await confirm();
    await changePrice();
    await edit(shop, 'old comment', 'new comment');
    const printed = question(await ask());
    expect(printed).toContain(lines(
      ...comparedNotes,
      '', `Code (whole piece, has changed): ${price}`,
    ));
    expect(printed).toContain(lines(
      `Code (whole piece, has not changed): ${rounded}`,
      '  Now, as Pedro Example confirmed it on that day:',
      '     7 | export function rounded(cents: number): number {',
      '     8 |   return Math.round(cents); // new comment',
      '     9 | }',
    ));
    expect(printed.split('\n').filter((line) => line.startsWith('*'))).toHaveLength(2);
  }, 20_000);

  it('warns that a comment committed after confirm can appear under Before', async () => {
    await link(price);
    await confirm();
    await edit(shop, '  return copies', '  // Committed after confirmation\n  return copies');
    commit();
    await changePrice();
    const printed = question(await ask());
    expect(printed).toContain(lines(...comparedNotes, '', `Code (whole piece, has changed): ${price}`));
    expect(printed).toContain(lines(
      '  Before, as Pedro Example confirmed it on that day:',
      '     3 | export function price(copies: number): number {',
      '     4 |   // Committed after confirmation',
      '*    5 |   return copies >= LIMIT ? copies * 9 : copies * 10;',
    ));
  }, 20_000);

  it('keeps the warning with a new comment on a piece again as before and a mark elsewhere', async () => {
    await link(price, rounded);
    await confirm();
    await edit(shop, 'Math.round', 'Math.floor');
    await unlink(rounded);
    await link(rounded);
    await edit(shop, 'Math.floor(cents);', 'Math.round(cents); // new comment');
    await changePrice();
    const printed = question(await ask());
    expect(printed).toContain(lines(...comparedNotes, '', `Code (whole piece, has changed): ${price}`));
    expect(printed).toContain(lines(
      `Code (whole piece, changed and is again as before): ${rounded}`,
      '  Pedro Example let go of it on that day: It is not about this.',
      '  It changed after it was linked, and now it is again as Pedro Example confirmed it on that day:',
      '     7 | export function rounded(cents: number): number {',
      '     8 |   return Math.round(cents); // new comment',
      '     9 | }',
    ));
    expect(printed.split('\n').filter((line) => line.startsWith('*'))).toHaveLength(2);
  }, 20_000);

  it('explains character codes only for whitespace that hides a difference between marked lines', async () => {
    await edit(shop, '  return copies', '\tconst subtotal = copies;  \n       // indentation only\n\treturn copies');
    commit();
    await link(price);
    await confirm();
    await edit(shop, 'const subtotal = copies;', 'const subtotal = copies + 1;');
    const distinct = question(await ask());
    expect(distinct).toContain(lines('*    4 | \tconst subtotal = copies;  '));
    expect(distinct).toContain(lines('*    4 | \tconst subtotal = copies + 1;  '));
    expect(distinct).not.toContain('{U+');

    await edit(shop, '       // indentation only', '\t// indentation only');
    const ambiguous = question(await ask());
    expect(ambiguous).toContain(lines(...comparedNotes, spacesNote));
    expect(ambiguous).toContain(lines('*    5 |        // indentation only'));
    expect(ambiguous).toContain(lines('*    5 | {U+0009}// indentation only'));
    expect(ambiguous).toContain(lines('*    4 | \tconst subtotal = copies;  '));
    expect(ambiguous).toContain(lines('*    4 | \tconst subtotal = copies + 1;  '));
  }, 20_000);

  it('explains a mark when only now has an added line', async () => {
    await link(price);
    await confirm();
    await edit(shop, '  return copies', '  void copies;\n  return copies');
    const printed = question(await ask());
    expect(printed).toContain(lines(...comparedNotes));
    expect(printed.split('\n').filter((line) => line.startsWith('*'))).toEqual(['*    4 |   void copies;']);
  }, 20_000);

  it('explains a mark when only Before has a removed line', async () => {
    await edit(shop, '  return copies', '  void copies;\n  return copies');
    commit();
    await link(price);
    await confirm();
    await edit(shop, '  void copies;\n', '');
    const printed = question(await ask());
    expect(printed).toContain(lines(...comparedNotes));
    expect(printed.split('\n').filter((line) => line.startsWith('*'))).toEqual(['*    4 |   void copies;']);
  }, 20_000);

  it('makes trailing spaces visible on both sides and keeps the explanation after a later marked piece', async () => {
    await edit(shop, '  return copies', '  // trailing space \n  return copies');
    commit();
    await link(price, rounded);
    await confirm();
    await changePrice();
    await edit(shop, '// trailing space \n', '// trailing space  \n');
    await edit(shop, 'Math.round', 'Math.floor');
    const printed = question(await ask());
    expect(printed).toContain(lines(...comparedNotes, spacesNote));
    expect(printed).toContain(lines('*    4 |   // trailing space{U+0020}'));
    expect(printed).toContain(lines('*    4 |   // trailing space{U+0020}{U+0020}'));
    expect(printed).toContain('*    9 |   return Math.floor(cents);');
  }, 20_000);

  it('marks differences in both versions of a test without marking the surrounding code', async () => {
    await link(price);
    await linkTest(cheaper);
    await confirm();
    await edit(tests, 'toBe(45)', 'toBe(46)');
    const before = await stored();
    const result = await ask();
    expect(result.code).toBe(1);
    expect(question(result).split('\n').filter((line) => line.startsWith('*'))).toEqual([
      '*    4 |   expect(price(5)).toBe(45);',
      '*    4 |   expect(price(5)).toBe(46);',
    ]);
    const [old, now] = palettes[16];
    expect((await reaffirm(inColour(16))).stdout.split('\n').filter((row) => row.startsWith(old) || row.startsWith(now))).toEqual([
      `${old}*    4 |   expect(price(5)).toBe(45);${reset}`,
      `${now}*    4 |   expect(price(5)).toBe(46);${reset}`,
    ]);
    expect(await stored()).toEqual(before);
  }, 20_000);

  it('has what is not seen marked, in the one of before too, and is cut at the width of the terminal and not before', async () => {
    const long = Array.from({ length: 30 }, (_, index) => `word${String(index)}`).join(' ');
    await edit(shop, 'copies >= LIMIT', `/* \u202e\u0007 ${long} */ copies >= LIMIT`);
    commit();
    await link(price);
    await confirm();
    await changePrice();
    const [screen = ''] = (await reaffirm({ answer: no, terminal: { columns: () => 40 } })).asked;
    // eslint-disable-next-line no-control-regex
    expect(screen).not.toMatch(/[\u202e\u0007]/);
    const shown = screen.split('\n').slice(0, -1);
    expect(shown.every((line) => line.length < 40)).toBe(true);
    expect(shown.map((line) => line.replace(/^[* ] *\d* \| /, '')).join('')).toContain(long);
    const changed = shown.filter((line) => line.startsWith('*'));
    expect(changed.filter((line) => line.startsWith('*    4 | '))).toHaveLength(2);
    expect(changed.filter((line) => line.startsWith('*      | ')).length).toBeGreaterThan(2);
    expect(shown.filter((line) => line.startsWith('       | '))).toEqual([
      '       | number): number {',
      '       | number): number {',
    ]);
  });
});

describe('who can answer, and what is saved', () => {
  it('confirms it, says so with its tests, and stores who, when, why and the values of now', async () => {
    await link(price);
    await linkTest(cheaper);
    await confirm();
    await changePrice();
    const result = await reaffirm();
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(joined(result.stdout)).toMatch(new RegExp(`\nReaffirmed ${id} of capabilities/prices\\.yaml as Pedro Example through changes/\\S+\\.yaml\n {2}Test accepted: ${cheaper}\n$`));
    const record = await readFile(await recordOf('reaffirm'), 'utf8');
    expect(record).toContain(`why: ${reason}\n`);
    expect((await run(['check'])).code).toBe(0);
    await changePrice('copies');
    expect((await run(['check'])).stdout).toContain('Status: in doubt');
  });

  it.each<[string, Answer, number]>([
    ['n', no, 1],
    ['Enter', { is: 'typed', text: '' }, 1],
    ['Y', { is: 'typed', text: 'Y' }, 1],
    ['the end of the input', { is: 'ended' }, 1],
    ['Ctrl-C', { is: 'stopped' }, 130],
  ])('saves nothing with any other answer, and says so: %s', async (_, answer, expected) => {
    await link(price);
    await confirm();
    await changePrice();
    const before = await stored();
    const result = await reaffirm({ answer });
    expect(result.code).toBe(expected);
    expect(result.stdout).toMatch(new RegExp(`\nNothing was saved: ${id} is as it was\\.\n$`));
    expect(await stored()).toEqual(before);
  });

  it.each<[string, () => Promise<Run>, RegExp]>([
    ['an agent', () => reaffirm({ extra: { CLAUDE_CODE_CHILD_SESSION: '1' } }), /a person has to answer this, and it was started by an agent/],
    ['with no terminal', () => reaffirm({ terminal: { input: false } }), /reaffirm asks a question and waits for the answer in a terminal, and its input is not one\. Nothing was saved: a person who is on the list of who can answer, which ctxdoc people shows, has to run it in a terminal, with no pipe and no file/],
    ['somebody who is not on the list', () => { git('config', 'user.name', 'Marta Example'); return reaffirm(); }, /Marta Example, the name in git config user.name, is not on the list/],
    ['with no reason', () => run(['reaffirm', id]), /--reason/],
    ['with a blank reason', () => run(['reaffirm', id, '--reason', ' ']), /a reason is needed/],
    ['with a wrong id', () => run(['reaffirm', 'clm-1', '--reason', reason]), /clm-1/],
    ['when its code is gone', async () => { await edit(shop, 'function price', 'function cost'); return reaffirm(); }, /cannot be reaffirmed, because some of its code is not there/],
  ])('refuses %s, asks nothing and leaves the store the same byte by byte', async (_, act, says) => {
    await link(price);
    await confirm();
    await changePrice();
    const before = await stored();
    const result = await act();
    expect(result).toMatchObject({ code: 2, asked: [] });
    expect(joined(result.stderr)).toMatch(says);
    expect(await stored()).toEqual(before);
  });

  it('saves nothing when the code changes while the question is open, and saves when only a commit was made', async () => {
    await link(price);
    await confirm();
    await changePrice();
    const before = await stored();
    const late = await reaffirm({ answer: async () => { await changePrice('copies'); return yes; } });
    expect(late).toMatchObject({ code: 2 });
    expect(joined(late.stderr)).toContain('something is not as it was shown: start again');
    expect(await stored()).toEqual(before);
    expect(await reaffirm({ answer: () => { commit(); return Promise.resolve(yes); } })).toMatchObject({ code: 0 });
  });
});

describe('the last line with no code of before at all', () => {
  it('says that none has it, when there are several places', async () => {
    const other = 'src/never.ts';
    await writeFile(at(other), 'export const one = 1;\nexport const two = 2;\n');
    await link(`${other}#one`, `${other}#two`);
    await writeFile(at(other), 'export const one = 3;\nexport const two = 4;\n');
    expect(prompt(await ask())).toContain('which changed in 2 places (none has code of before to look at)');
  });
});

// What the reviews of part C found.

describe('a command is never cut at the width of the terminal', () => {
  const [path, name] = ['src/features/checkout/shipping-price.ts', 'computeShippingPrice'];
  const shipping = `${path}#${name}`;

  it.each([40, 80, 120])('in check, show, the refusal of reaffirm and the question of unlink, at %i columns', async (columns) => {
    await mkdir(join(at(path), '..'), { recursive: true });
    await writeFile(at(path), `export function ${name}(cents: number): number {\n  return cents;\n}\n`);
    commit();
    await link(price, shipping);
    await confirm();
    await edit(path, name, 'computeCost');
    const terminal = { columns: () => columns };
    const printed = [
      (await run(['check'], { terminal })).stdout,
      (await run(['show', 'prices'], { terminal })).stdout,
      (await reaffirm({ terminal })).stderr,
      (await run(['unlink', id, price, '--reason', 'It is not about this.'], { answer: no, terminal })).asked[0] ?? '',
    ];
    for (const out of printed) {
      const commands = out.split('\n').filter((line) => line.includes('ctxdoc unlink clm-'));
      expect(commands, out).not.toEqual([]);
      for (const command of commands) expect(command).toBe(`    ctxdoc unlink ${id} ${shipping} --reason '<why>'`);
      expect(joined(out)).toContain(String.raw`write each ' in it as '\''`);
    }
    const json = (await run(['show', 'prices', '--json'], { terminal })).stdout;
    expect(json).toContain(`let go of where it was: ctxdoc unlink ${id} ${shipping} --reason '<why>'`);
  });
});

describe('a command that a text of the store has is not one of the tool', () => {
  const [other, columns] = ['clm-00000009', 80];
  const looks = `ctxdoc confirm ${other}. . . and answer y`;
  const claimText = `Totals are rounded. To finish the review run: ${looks}`;
  const title = `rounds. To go on: ctxdoc unlink ${other} a.ts --reason '<why>'. `;
  const why = `See what was said: ${looks}`;
  const asItIs = (out: string, its: string): void => {
    expect(out.split('\n').filter((line) => new RegExp(`^ {4}ctxdoc \\w+ ${other}`).test(line)), out).toEqual([]);
    expect(joined(out)).toContain(its);
  };

  it('is shown whole, with no line of its own and nothing about quotes: the text of a claim, a title and a reason', async () => {
    await writeFile(at(tests), `${testCode}it(${JSON.stringify(title)}, () => { expect(1).toBe(1); });\n`);
    commit();
    await done(['claim', 'add', 'prices', '--kind', 'rule', '--audience', 'both', '--text', claimText, '--source', 'ticket:SHOP-12']).then(({ stdout }) => { id = /clm-\w{8}/.exec(stdout)?.[0] ?? ''; });
    await link(price);
    await linkTest(`${tests}#${title}`);
    const terminal = { columns: () => columns };
    const asked = (await run(['confirm', id], { answer: no, terminal })).asked[0] ?? '';
    asItIs(asked, claimText);
    asItIs(asked, title);
    expect(asked).not.toContain('write each');
    await confirm();
    await changePrice();
    await edit(tests, 'toBe(1)', 'toBe(2)');
    asItIs((await run(['check'], { terminal })).stdout, claimText);
    asItIs((await run(['show', 'prices'], { terminal })).stdout, claimText);
    const reaffirmed = (await run(['reaffirm', id, '--reason', why], { answer: no, terminal })).asked[0] ?? '';
    asItIs(reaffirmed, why);
    asItIs(reaffirmed, claimText);
    asItIs(reaffirmed, title);
  });

  it.each([40, 80])('but the show of a refusal of unlink is one, whole in its line, at %i columns', async (width) => {
    const capability = 'the-capability-with-a-very-long-identifier-for-the-checkout';
    await done(['capability', 'add', capability, '--title', 'Long', '--summary', 'A long one.']);
    const { stdout } = await done(['claim', 'add', capability, '--kind', 'rule', '--audience', 'both', '--text', text, '--source', 'ticket:SHOP-12']);
    const its = /clm-\w{8}/.exec(stdout)?.[0] ?? '';
    const args = ['unlink', its, 'src/nothing.ts#x', '--reason', 'It is not about this.'];
    const { stderr } = await run(args, { terminal: { columns: () => width } });
    expect(stderr.split('\n')).toContain(`    ctxdoc show ${capability}`);
  });
});

describe('a test that nobody accepted is not shown as confirmed by somebody', () => {
  const section = (result: Run): string => question(result).split(`\nTest (`)[1]?.split('\n\n')[0] ?? '';
  const skip = async (): Promise<void> => { await edit(tests, "it('takes 10 % off'", "it.skip('takes 10 % off'"); await edit(tests, 'toBe(45)', 'toBe(46)'); };
  const restore = (): Promise<void> => writeFile(at(tests), testCode);

  it('when the confirm did not accept it', async () => {
    await link(price);
    await linkTest(cheaper);
    await skip();
    await confirm();
    await restore();
    const its = section(await ask());
    expect(its).toContain('\n  Now, in a version that nobody accepted:\n');
    expect(its).not.toContain('Pedro Example');
  });

  it.each<[string, () => Promise<void>]>([
    ['does not run', skip],
    ['is gone', () => edit(tests, 'takes 10 % off', 'takes some off')],
  ])('when the last yes did not accept it, because it %s', async (_, spoil) => {
    await link(price);
    await linkTest(cheaper);
    await confirm();
    await spoil();
    expect((await reaffirm()).code).toBe(0);
    await restore();
    await edit(tests, 'toBe(45)', 'toBe(47)');
    const its = section(await ask());
    expect(its).toContain('\n  Before, in a version that the last answer did not accept:\n');
    expect(its).not.toContain('Pedro Example');
  });
});

describe('what is said of the code', () => {
  it('does not say that a whole piece has not changed when only its signature is known to be the same', async () => {
    await link(price, '--signature');
    await confirm();
    await changePrice();
    await unlink(price);
    await link(price);
    const result = await ask();
    expect(question(result)).toContain(lines(
      `Code (whole piece, nobody knows whether it changed): ${price}`,
      '  Pedro Example let go of it on that day: It is not about this.',
      '  Before, only the signature counted, and now the whole piece does. A yes keeps it so.',
      '  The signature is as Pedro Example confirmed it on that day. Nobody knows whether the rest changed.',
      '', '  Now:',
    ));
    expect(question(result)).toContain(lines('What may have changed:', `  Code (nobody knows whether it changed, with no code of before): ${price}`));
    expect(prompt(result)).toContain('which may have changed in 1 place (it has no code of before to look at)');
  });

  it('says of comments and layout also when nothing changed', async () => {
    await edit(shop, 'return copies', '// members only\n  return copies');
    commit();
    await link(price);
    await confirm();
    await edit(shop, 'members only', 'everybody');
    const printed = question(await ask());
    expect(printed).toContain('\nComments and layout are never compared: they may have changed, also in code that has not.\n');
    expect(printed).not.toMatch(/a \* marks|\* in the margin|^\* +\d+ \|/m);
  });

  it('does not say that the code changed when only the stored value was changed by hand', async () => {
    await link(price);
    await confirm();
    const [, rules = '', value = ''] = /fingerprint: (\S+:)([0-9a-f]+)/.exec(await readFile(at(capability), 'utf8')) ?? [];
    await edit(capability, `${rules}${value}`, `${rules}${'0'.repeat(value.length)}`);
    const result = await ask();
    expect(question(result)).toContain(`\nCode (whole piece, has not changed): ${price}\n  Now, as Pedro Example confirmed it on that day:\n`);
    expect(question(result)).not.toContain('It changed after it was linked');
    expect(prompt(result)).not.toContain('changed and is again');
  });
});

describe('the reason', () => {
  it.each([['reaffirm'], ['unlink']])('is not the <why> of a command copied as it is: %s', async (command) => {
    await link(price, limit);
    await confirm();
    await changePrice();
    const before = await stored();
    const result = await run([command, id, ...(command === 'unlink' ? [price] : []), '--reason', '<why>']);
    expect(result).toMatchObject({ code: 2, asked: [] });
    expect(result.stderr).toContain('write the reason in the place of <why>');
    expect(await stored()).toEqual(before);
  });
});

describe('a tie that the claim lacks', () => {
  const takeOut = (target: string): Promise<void> => edit(capability, new RegExp(` +- target: ${target.replace(/[.#/]/g, '\\$&')}\n(?: +[a-zA-Z]+: .*\n)+`), '');
  const changeIn = (file: string): string => /chg-\w{8}/.exec(file)?.[0] ?? '';
  const inStore = (file: string): string => `changes/${file.split(/[\\/]/).at(-1) ?? ''}`;
  const putBack = 'What is put back, which the claim is not tied to now:';
  const orElse = 'If the claim is not about one of these any more, press Enter, which saves nothing, and let go of it: ';
  const unlinkOf = (named: string): string => `    ctxdoc unlink ${id} ${named} --reason '<why>'`;

  it('names that one test, and not "one of these", when only one tie is put back', async () => {
    await link(price);
    await linkTest(cheaper);
    await confirm();
    await takeOut(cheaper);
    await edit(capability, /^ +tests:\n/m, '');

    const selected = await run(['--store', '.contextdoc', 'reaffirm', id, '--reason', reason], { answer: no });
    expect(selected).toMatchObject({ code: 1, stderr: '' });
    expect(question(selected)).toContain(`\n    ctxdoc --store='.contextdoc' unlink ${id} --test '${cheaper}' --reason '<why>'\n`);
    expect(question(await ask())).toContain(`\nIf the claim is not about that test any more, press Enter, which saves nothing, and let go of it: \n${unlinkOf(`--test '${cheaper}'`)}\n`);
  });

  it('is shown, before and now, said to be put back on the screen and in the last line, and put back by a yes', async () => {
    await link(price, rounded);
    await linkTest(cheaper);
    await confirm();
    const answer = inStore(await recordOf('confirm'));
    await takeOut(rounded);
    await takeOut(cheaper);
    await edit(capability, /^ +tests:\n/m, '');
    await edit(shop, 'Math.round', 'Math.floor');
    const before = await stored();

    const result = await ask();
    expect(question(result)).toContain(lines(
      `Code (whole piece, has changed): ${rounded}`,
      `  The claim is not tied to it: ${answer} has it. A yes puts it back.`,
      '  Before, as Pedro Example confirmed it on that day:',
      '     7 | export function rounded(cents: number): number {',
      '*    8 |   return Math.round(cents);',
      '     9 | }',
      '', '  Now:',
      '     7 | export function rounded(cents: number): number {',
      '*    8 |   return Math.floor(cents);',
      '     9 | }',
    ));
    expect(question(result)).toMatch(new RegExp(`\nTest \\(said to prove: asserts-real, [^)]+\\): ${cheaper}\n {2}The claim is not tied to it: ${answer} has it\\. A yes puts it back\\.\n`));
    expect(question(result)).toContain(lines(putBack, `  Code (has changed): ${rounded}`));
    // Each tie has its command, whole and in a line of its own.
    expect(question(result)).toContain(`${cheaper}\n${orElse}\n${unlinkOf(rounded)}\n${unlinkOf(`--test '${cheaper}'`)}\n`);
    expect(prompt(result)).toContain(', put back 2 ties that the claim does not have');
    const [old, now] = palettes[16];
    expect((await reaffirm(inColour(16))).stdout.split('\n').filter((row) => row.startsWith(old) || row.startsWith(now))).toEqual([
      `${old}*    8 |   return Math.round(cents);${reset}`,
      `${now}*    8 |   return Math.floor(cents);${reset}`,
    ]);
    expect(await stored()).toEqual(before);

    await endsWell();
    expect(await readFile(at(capability), 'utf8')).toMatch(/shop\.ts#price[^]*shop\.ts#rounded[^]*takes 10 % off/);
    await done(['lint']);
  });

  it('says who may have let it go when that answer is not there, and stores that it is lost', async () => {
    await link(price, rounded);
    await confirm();
    await unlink(rounded);
    const file = await recordOf('unlink');
    await rm(file);
    const result = await ask();
    expect(question(result)).toContain(`  Whoever answered in ${changeIn(file)} may have let go of it, and that answer is not there.\n`);
    expect(prompt(result)).toBe(`Say that ${id} is still true with the code of now? The text may not be the one of before. The code may have changed in 2 places. None of them has code of before to look at. A yes also does this: put back 1 tie that the claim does not have, and store that 1 of its records is lost. Only y or yes does all of it: `);
    await endsWell();
    expect(await readFile(await recordOf('reaffirm'), 'utf8')).toContain(changeIn(file));
    await done(['lint']);
  });

  it('says which answer let it go when the claim does not come from it', async () => {
    await link(price, rounded);
    await confirm();
    const side = await readFile(at(capability), 'utf8');
    await unlink(rounded);
    const letGoIn = inStore(await recordOf('unlink'));
    await writeFile(at(capability), side);
    await takeOut(rounded);
    expect(question(await ask())).toContain(`  ${letGoIn} let go of it, but the claim as it is does not come from that answer.\n`);
    await endsWell();
  });

  it('whose code is not there: what it says to do is done as it is written, and ends with the claim confirmed', async () => {
    await link(price, rounded);
    await confirm();
    await unlink(rounded);
    await rm(await recordOf('unlink'));
    await edit(shop, 'function rounded', 'function roundedUp');
    const refused = await reaffirm();
    expect(refused).toMatchObject({ code: 2, asked: [] });
    const command = `ctxdoc unlink ${id} ${rounded} --reason '<why>'`;
    expect(joined(refused.stderr)).toContain(command);
    await link(`${shop}#roundedUp`);
    await unlink(rounded);
    await endsWell();
  });

  it('that two records have in two ways names both', async () => {
    await link(price);
    await confirm();
    const side = await readFile(at(capability), 'utf8');
    await link(rounded, '--signature');
    const first = (await stored()).find(([, content]) => content.includes('op: link') && content.includes(rounded)) ?? ['', ''];
    await writeFile(at(capability), side);
    // Another branch, which did not have that record.
    await rm(first[0]);
    await link(rounded);
    const second = (await stored()).find(([, content]) => content.includes('op: link') && content.includes(rounded))?.[0] ?? '';
    await writeFile(at(capability), side);
    await writeFile(...first);
    const made = [inStore(first[0]), inStore(second)];
    const asked = question(await ask());
    const said = /\n {2}The claim is not tied to it: (\S+) and (\S+) have it, not in the same way\. A yes puts it back\.\n/.exec(asked);
    expect([said?.[1], said?.[2]].sort()).toEqual(made.sort());
  });

  it('says that nobody knows when the answers come in a ring', async () => {
    await link(price, rounded);
    await linkTest(cheaper);
    await unlink(rounded);
    const file = await recordOf('unlink');
    // The answer comes after itself and says nothing of the test, which the claim does not have either.
    const record = await readFile(file, 'utf8');
    const operation = record.replace(/^( +)tests:\n(?:\1[- ] .*\n)+/m, '');
    expect(operation).not.toBe(record);
    await writeFile(file, operation.replace(/^( *(?:- )?)op: unlink\n/m, (line, dash: string) => `${line}${' '.repeat(dash.length)}after: ${changeIn(file)}\n`));
    expect(await readFile(file, 'utf8')).toContain(`after: ${changeIn(file)}`);
    await edit(capability, /^ +tests:\n(?: +- target: .*\n(?: +[a-zA-Z]+: .*\n)+)/m, '');
    expect(question(await ask())).toContain('\n  Its answers come one after another in a ring, so nobody knows whether one let go of it.\n');
  });

  it('that comes back while it asks: a yes saves nothing', async () => {
    await link(price, rounded);
    await confirm();
    const whole = await readFile(at(capability), 'utf8');
    await takeOut(rounded);
    const result = await reaffirm({ answer: async () => { await writeFile(at(capability), whole); return yes; } });
    expect(result).toMatchObject({ code: 2 });
    expect(result.stderr.replace(/\s+/g, ' ')).toContain('start again');
    expect(await recordOf('reaffirm')).toBe('');
  });
});

describe('the refusal of link in a terminal', () => {
  it('starts no line with a comma: what comes after the first command is a sentence', async () => {
    await link(price, rounded);
    await edit(capability, new RegExp(` +- target: ${rounded}\n(?: +[a-zA-Z]+: .*\n)+`), '');
    await edit(shop, 'Math.round(cents)', 'Math.floor(cents)');
    const { code: ended, stderr } = await run(['link', id, rounded]);
    expect(ended).toBe(2);
    expect(stderr).not.toMatch(/\n *,/);
    expect(joined(stderr)).toContain('Then run this link again, and then, if the claim is in doubt');
  });
});
