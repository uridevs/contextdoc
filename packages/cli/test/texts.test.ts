import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeDocument, type Capability, type ChangeRecord } from '@contextdoc/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli, systemEnvironment } from '../src/index.js';

// Every text is one line, and each character that cannot be seen is written with its code.

let workspace: string;

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'contextdoc-texts-')));
  git('init', '--quiet');
  git('config', 'user.name', 'Pedro Example');
  git('config', 'user.email', 'pedro@example.com');
  git('commit', '--quiet', '--allow-empty', '-m', 'Start');
  await mkdir(join(workspace, 'src'));
  await writeFile(join(workspace, 'src', 'pricing.ts'), 'export const BULK_QUANTITY = 5;\n');
  await writeFile(join(workspace, 'src', 'pricing.test.ts'), "it('one\\nline', () => { check(); });\nit('five\u200B copies', () => { check(); });\n");
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

function environmentWith(extra: Record<string, string>): Record<string, string | undefined> {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(workspace, 'no-such-config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: tmpdir(),
    ...extra,
  };
}

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: workspace, env: environmentWith({}) });
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(args: string[], env: Record<string, string> = {}, cwd = workspace): Promise<Run> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    ...systemEnvironment(cwd, environmentWith(env)),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

/** The bytes of every file of the store, by its path. */
async function stored(): Promise<Map<string, string>> {
  const entries = await readdir(join(workspace, '.contextdoc'), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return new Map(await Promise.all(files.sort().map(async (file) => [file, await readFile(file, 'hex')] as const)));
}

/** Everything but the end of a line that is not seen on its own. */
const unseen = /[^\P{C}\n]|[\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

interface Fields {
  title: string;
  summary: string;
  owner: string;
  path: string;
  text: string;
  source: string;
  alternative: string;
}
const good: Fields = {
  title: 'Order price',
  summary: 'Prices.',
  owner: 'Ana Example',
  path: 'src/pricing.ts',
  text: 'Amounts are rounded to the cent.',
  source: 'SHOP-14',
  alternative: 'Round down',
};
const addCapability = (id: string, given: Partial<Fields> = {}): string[] => {
  const { title, summary, owner, path } = { ...good, ...given };
  return ['capability', 'add', id, '--title', title, '--summary', summary, '--owner', owner, '--path', path];
};
const addDecision = (given: Partial<Fields> = {}): string[] => {
  const { text, source, alternative } = { ...good, ...given };
  return [
    ...['claim', 'add', 'order-pricing', '--kind', 'decision', '--audience', 'both'],
    ...['--text', text, '--source', `ticket:${source}`, '--alternative', alternative],
  ];
};
const addRule = [
  ...['claim', 'add', 'order-pricing', '--kind', 'rule', '--audience', 'both'],
  ...['--text', 'Five copies get 10 % off.', '--source', 'ticket:SHOP-12'],
];

describe('a new text', () => {
  let rule: string;

  beforeEach(async () => {
    expect((await run(['init'])).code).toBe(0);
    expect((await run(addCapability('order-pricing'))).code).toBe(0);
    rule = /clm-[0-9a-z]{8}/.exec((await run(addRule)).stdout)?.[0] ?? '';
  });

  const characters: [name: string, characters: string, why: string][] = [
    ['LF', '\n', 'a line break (U+000A)'],
    ['CR', '\r', 'a line break (U+000D)'],
    ['U+2028', '\u2028', 'a line break (U+2028)'],
    ['a tab', '\t', 'a tab (U+0009)'],
    ['ESC', '\u001B[2K', 'a control character (U+001B)'],
    ['U+009B', '\u009B2K', 'a control character (U+009B)'],
  ];
  const rest = 'and must be one line with no control characters';

  it.each(characters)('is refused with %s, in every field, with the field and the place, and nothing is written', async (_name, given, what) => {
    const before = await stored();
    const value = `ab${given}- second part`;
    const why = `has ${what} at character 3, ${rest}`;
    const cases: [args: string[], message: string, env?: Record<string, string>][] = [
      [addCapability('billing', { title: value }), `the capability is not valid\n  title: ${why}`],
      [addCapability('billing', { summary: value }), `the capability is not valid\n  summary: ${why}`],
      [addCapability('billing', { owner: value }), `the capability is not valid\n  owners[0]: ${why}`],
      [addCapability('billing', { path: value }), `the capability is not valid\n  paths[0]: ${why}`],
      [addDecision({ text: value }), `the claim is not valid\n  text: ${why}`],
      [addDecision({ source: value }), `the claim is not valid\n  sources[0].ref: ${why}`],
      [addDecision({ alternative: value }), `the claim is not valid\n  alternatives[0]: ${why}`],
      [addRule, `CONTEXTDOC_ACTOR_NAME ${why}. Nothing was saved`, { CONTEXTDOC_ACTOR_NAME: value }],
      [['link', rule, 'src/pricing.ts'], `CONTEXTDOC_ACTOR_NAME ${why}. Nothing was saved`, { CONTEXTDOC_ACTOR_NAME: value }],
    ];
    for (const [args, message, env] of cases) {
      expect(await run(args, env)).toEqual({ code: 2, stdout: '', stderr: `ctxdoc: ${message}\n` });
    }
    expect(await stored()).toEqual(before);
  });

  it('is refused as the target of a tie too, which is shown marked', async () => {
    const before = await stored();

    expect(await run(['link', rule, 'src/pricing.ts#a\nb', 'src/a\u001Bb.ts'])).toEqual({
      code: 2,
      stdout: '',
      stderr: [
        `ctxdoc: ${rule} was not linked`,
        `  src/pricing.ts#a{U+000A}b: has a line break (U+000A) at character 17, ${rest}`,
        `  src/a{U+001B}b.ts: has a control character (U+001B) at character 6, ${rest}`,
        '',
      ].join('\n'),
    });
    expect(await run(['link', rule, '--test', 'none:src/pricing.test.ts#one\nline'])).toEqual({
      code: 2,
      stdout: '',
      stderr: [
        `ctxdoc: ${rule} was not linked`,
        `  src/pricing.test.ts#one{U+000A}line: has a line break (U+000A) at character 24, ${rest}: a test with such a title cannot be tied by its title`,
        '',
      ].join('\n'),
    });
    expect(await stored()).toEqual(before);
  });

  it('is refused at the end of a name too, wherever the name comes from', async () => {
    const before = await stored();

    expect((await run(addRule, { CONTEXTDOC_ACTOR_NAME: 'Ada\n' })).stderr).toContain('CONTEXTDOC_ACTOR_NAME has a line break (U+000A) at character 4');
    git('config', 'user.name', 'Ada\nEve');
    expect((await run(addRule)).stderr).toContain('git config user.name has a line break (U+000A) at character 4');
    git('config', 'user.name', 'Ada\n');
    expect((await run(addRule)).stderr).toContain('git config user.name has a line break (U+000A) at character 4');
    expect(await stored()).toEqual(before);
  });

  it('keeps the invisible characters and those of direction, and is shown with them marked', async () => {
    const value = '\uFEFFFree\u200B shipping \u202Efor\u202C 👩\u200D💻';
    const marked = '{U+FEFF}Free{U+200B} shipping {U+202E}for{U+202C} 👩{U+200D}💻';

    expect((await run(addCapability('shipping', { title: value, summary: value, owner: value }))).code).toBe(0);
    expect((await run(addDecision({ text: value }), { CONTEXTDOC_ACTOR_NAME: value })).code).toBe(0);
    expect((await run(['link', rule, '--test', 'none:src/pricing.test.ts#five\u200B copies'])).stdout).toContain('#five{U+200B} copies');

    const shipping = JSON.parse((await run(['show', 'shipping', '--json'])).stdout) as object;
    expect(shipping).toMatchObject({ title: value, summary: value, owners: [value] });
    const pricing = JSON.parse((await run(['show', 'order-pricing', '--json'])).stdout) as { claims: object[] };
    expect(pricing.claims[1]).toMatchObject({ text: value, provenance: { recordedBy: { name: value } } });
    expect((await run(['show', 'shipping'])).stdout).toContain(`shipping: ${marked}\nSummary: ${marked}\nOwners: ${marked}\n`);
    expect((await run(['show', 'order-pricing'])).stdout).toContain(`decision, both: ${marked}\n`);
  });

  it('that looks like a count is shown after the real one', async () => {
    await run(addCapability('invoices', { title: 'Invoices (3 claims: 3 confirmed)' }));
    expect((await run(['show'])).stdout).toContain('invoices (no claims): Invoices (3 claims: 3 confirmed)\n');
  });

  it('in Spanish, with accents and quotes, is stored and shown the same', async () => {
    const value = 'La niña paga «45 €» según José: "gratis" si son 5 ó más — ¿vale?';

    expect((await run(addDecision({ text: value }), { CONTEXTDOC_ACTOR_NAME: 'José Mª Núñez' })).code).toBe(0);
    expect((await run(['show', 'order-pricing'])).stdout).toContain(`decision, both: ${value}\n`);
    expect((await run(['show', 'order-pricing', '--json'])).stdout).toContain(JSON.stringify(value));
    expect((await run(['render'])).code).toBe(0);
    expect(await readFile(join(workspace, '.contextdoc', 'views', 'order-pricing.product.md'), 'utf8')).toContain(`- ${value} _(`);
  });
});

describe('the name of a new project', () => {
  // Windows has no folder with such a name.
  it.skipIf(process.platform === 'win32')('is one line', async () => {
    const folder = join(workspace, 'one\ntwo');
    await mkdir(folder);

    expect(await run(['init'], {}, folder)).toEqual({
      code: 2,
      stdout: '',
      stderr: `ctxdoc: the store was not created, because its project takes the name of the folder\n  project: has a line break (U+000A) at character 4, and must be one line with no control characters\n`,
    });
    expect(await readdir(folder)).toEqual([]);
  });
});

describe('a store that already has every kind of character, in every field', () => {
  const odd = ['\n', '\r', '\t', '\u001B[2K', '\u009B2K', '\u2028', '\u202E', '\u200B', '\uFEFF'].join('');
  const oddMarked = '{U+000A}{U+000D}{U+0009}{U+001B}[2K{U+009B}2K{U+2028}{U+202E}{U+200B}{U+FEFF}';
  const other = '- second part';
  const with_ = (name: string): string => `${name}${odd}${other}`;
  const shown = (name: string): string => `${name}${oddMarked}${other}`;

  beforeEach(async () => {
    const actor = { type: 'human', name: with_('Ada') } as const;
    const fingerprint = `ts1:${'0'.repeat(64)}`;
    const common: Omit<Capability['claims'][number], 'id' | 'kind'> = {
      audience: 'both',
      text: with_('Text'),
      status: 'inferred',
      anchors: [
        { target: 'src/pricing.ts#BULK_QUANTITY', mode: 'body', fingerprint },
        { target: with_('src/pricing.ts#Code'), mode: 'body', fingerprint },
      ],
      sources: [{ type: 'ticket', ref: with_('Ref'), note: with_('Note') }],
      provenance: { recordedBy: actor, recordedAt: '2026-12-17T10:00:00Z', changeId: 'chg-00000001', atCommit: '0'.repeat(40) },
    };
    const claim: Capability['claims'][number] = {
      ...common,
      id: 'clm-00000001',
      kind: 'rule',
      tests: [{ target: with_('src/pricing.test.ts#Title'), fingerprint, strength: 'none', strengthSource: 'person' }],
    };
    const decision: Capability['claims'][number] = {
      ...common,
      id: 'clm-00000002',
      kind: 'decision',
      alternatives: [with_('Alternative')],
    };
    const capability: Capability = {
      contextdoc: 1,
      id: 'order-pricing',
      title: with_('Title'),
      summary: with_('Summary'),
      owners: [with_('Owner')],
      paths: [with_('src/path')],
      claims: [claim, decision],
    };
    const record: ChangeRecord = {
      ...{ contextdoc: 1, id: 'chg-00000001', origin: 'manual', actor, intent: with_('Intent') },
      ...{ decisions: [], rules: [], refs: { commits: [] }, files: [], status: 'applied' },
      delta: [claim, decision].map((added) => ({ op: 'add', claim: added })),
    };
    const folder = join(workspace, '.contextdoc');
    await mkdir(join(folder, 'capabilities'), { recursive: true });
    await mkdir(join(folder, 'changes'));
    await writeFile(join(folder, 'contextdoc.yaml'), serializeDocument('settings', { contextdoc: 1, project: with_('Project') }));
    await writeFile(join(folder, 'capabilities', 'order-pricing.yaml'), serializeDocument('capability', capability));
    await writeFile(join(folder, 'changes', '2026-12-17-chg-00000001.yaml'), serializeDocument('changeRecord', record));
  });

  it('show, show --file and check print one line for each thing, marked', async () => {
    const before = await stored();
    const claims = [
      `- clm-00000001 [in-doubt] rule, both: ${shown('Text')}`,
      '  - In doubt: src/pricing.ts#BULK_QUANTITY: has changed since it was linked (the whole piece counts)',
      `  - In doubt: ${shown('src/pricing.ts#Code')}: the code is no longer there`,
      `  - To review: ${shown('src/pricing.test.ts#Title')}: the test is no longer there`,
      '  - What to do: somebody has to be able to answer first. Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start',
      '  - Code (whole piece): src/pricing.ts#BULK_QUANTITY',
      `  - Code (whole piece): ${shown('src/pricing.ts#Code')}`,
    ];
    const decision = [`- clm-00000002 [in-doubt] decision, both: ${shown('Text')}`, ...claims.slice(1).filter((line) => !line.includes('To review'))];
    const test = `  - Test (none): ${shown('src/pricing.test.ts#Title')}`;

    expect((await run(['show'])).stdout).toBe(`order-pricing (2 claims: 2 in-doubt): ${shown('Title')}\n`);
    expect((await run(['show', 'order-pricing'])).stdout.split('\n')).toEqual([
      `order-pricing: ${shown('Title')}`,
      `Summary: ${shown('Summary')}`,
      `Owners: ${shown('Owner')}`,
      `Paths: ${shown('src/path')}`,
      'Claims:',
      ...claims,
      test,
      ...decision,
      '',
    ]);
    expect((await run(['show', '--file', 'src/pricing.ts'])).stdout.split('\n')).toEqual([
      `order-pricing: ${shown('Title')}`,
      ...claims,
      ...decision,
      '2 claims depend on src/pricing.ts.',
      '',
    ]);

    const checked = await run(['check']);
    expect(checked).toMatchObject({ code: 1, stderr: '' });
    expect(checked.stdout).not.toMatch(unseen);
    expect(checked.stdout.split('\n').filter((line) => !line.startsWith('  '))).toEqual([
      `capabilities/order-pricing.yaml: clm-00000001: ${shown('Text')}`,
      `capabilities/order-pricing.yaml: clm-00000002: ${shown('Text')}`,
      '2 of 2 claims to review.',
      '',
    ]);
    expect(checked.stdout).toContain(`  Code: ${shown('src/pricing.ts#Code')}: `);
    expect(checked.stdout).toContain(`  Test: ${shown('src/pricing.test.ts#Title')}: `);
    expect(await stored()).toEqual(before);
  });

  it('--json gives the same data, with those characters as \\uXXXX', async () => {
    for (const args of [['show', 'order-pricing', '--json'], ['show', '--json'], ['show', '--file', 'src/pricing.ts', '--json']]) {
      const { code, stdout } = await run(args);
      expect(code).toBe(0);
      expect(stdout).not.toMatch(unseen);
      expect([JSON.parse(stdout)].flat()).toMatchObject([{ title: with_('Title') }]);
    }
  });

  it('render writes one line for each claim, marked, and lint accepts the store', async () => {
    const before = await stored();

    expect((await run(['render'])).code).toBe(0);
    expect(await run(['lint'])).toEqual({ code: 0, stdout: '', stderr: '' });
    const view = await readFile(join(workspace, '.contextdoc', 'views', 'order-pricing.technical.md'), 'utf8');
    expect(view).not.toMatch(unseen);
    const written = (name: string): string => shown(name).replaceAll('[', '\\[');
    // The code that these claims were tied to is not there, so each one says why it is in doubt.
    const whyCode = [
      '  - In doubt: src/pricing.ts\\#BULK\\_QUANTITY: has changed since it was linked (the whole piece counts)',
      `  - In doubt: src/pricing.ts\\#${written('Code')}: the code is no longer there`,
    ];
    const whyTest = `  - To review: src/pricing.test.ts\\#${written('Title')}: the test is no longer there`;
    const whatToDo = '  - What to do: somebody has to be able to answer first. Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start';
    expect(view.split('\n').slice(2)).toEqual([
      ...[`# ${written('Title')}`, '', written('Summary'), '', `Owners: ${written('Owner')}`, ''],
      ...['## Rules', '', `- ${written('Text')} _(in-doubt, clm-00000001)_`],
      ...[`  - Source: ticket: ${written('Ref')} — ${written('Note')}`, ...whyCode, whyTest, whatToDo, ''],
      ...['## Decisions', '', `- ${written('Text')} _(in-doubt, clm-00000002)_`, `  - Alternative: ${written('Alternative')}`],
      ...[`  - Source: ticket: ${written('Ref')} — ${written('Note')}`, ...whyCode, whatToDo, ''],
    ]);
    const after = await stored();
    for (const [file, bytes] of before) expect(after.get(file)).toBe(bytes);
  });

  it('lint and every message have one line for each problem, marked', async () => {
    const file = join(workspace, '.contextdoc', 'capabilities', 'order-pricing.yaml');
    await writeFile(file, `${await readFile(file, 'utf8')}${JSON.stringify(with_('key'))}: 1\n`);
    const line = `${shown('key')}: unknown key`;

    const todo = 'cannot be read as a capability: correct that, or put it back from git as it was, or take it out of capabilities/ if it never was one';
    expect(await run(['lint'])).toEqual({ code: 1, stdout: `capabilities/order-pricing.yaml: ${line}\ncapabilities/order-pricing.yaml: ${todo}\n`, stderr: '' });
    expect(JSON.parse((await run(['lint', '--json'])).stdout)).toEqual([
      { file: 'capabilities/order-pricing.yaml', problem: `${with_('key')}: unknown key` },
      { file: 'capabilities/order-pricing.yaml', problem: todo },
    ]);
    expect((await run(['lint', '--json'])).stdout).not.toMatch(unseen);
    const checked = await run(['check']);
    expect(checked).toMatchObject({ code: 1, stderr: '' });
    expect(checked.stdout.split('\n')[0]).toBe(`capabilities/order-pricing.yaml: ${line}`);
    expect(checked.stdout).not.toMatch(unseen);
    for (const args of [['show'], ['render'], ['show', '--file', 'src/pricing.ts']]) {
      expect(await run(args)).toEqual({ code: 2, stdout: '', stderr: `ctxdoc: capabilities/order-pricing.yaml cannot be read\n  ${line}\n` });
    }
  });

  it('claim add and link leave its texts as they are', async () => {
    const claimsNow = async (): Promise<object> => JSON.parse((await run(['show', 'order-pricing', '--json'])).stdout) as object;
    const before = (await claimsNow()) as { claims: { anchors: object[] }[] };

    expect((await run(addDecision())).code).toBe(0);
    expect((await run(['link', 'clm-00000001', 'src/pricing.ts'])).code).toBe(0);
    const after = (await claimsNow()) as typeof before;
    expect(after.claims[1]).toEqual(before.claims[1]);
    after.claims[0]?.anchors.pop();
    expect({ ...after, claims: after.claims.slice(0, 2) }).toEqual(before);
  });
});

describe('a file of the store with a directive or a tag that YAML does not know', () => {
  const file = (): string => join(workspace, '.contextdoc', 'capabilities', 'order-pricing.yaml');

  it.each([
    ['a directive', (text: string) => `%FOO\r\u001B[2K- second part\n---\n${text}`],
    ['a tag', (text: string) => text.replace('title: ', 'title: !odd ')],
  ])('is read by every command as one without it: %s', async (_name, edited) => {
    await run(['init']);
    await run(addCapability('order-pricing'));
    const commands = [['lint'], ['show'], ['show', 'order-pricing'], ['show', 'order-pricing', '--json'], ['check'], ['render']];
    const outputs = async (): Promise<Run[]> => {
      const all: Run[] = [];
      for (const args of commands) all.push(await run(args));
      return all;
    };
    const before = await outputs();
    const text = await readFile(file(), 'utf8');
    await writeFile(file(), edited(text));
    expect(await readFile(file(), 'utf8')).not.toBe(text);

    const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    try {
      expect(await outputs()).toEqual(before);
      expect(emitWarning).not.toHaveBeenCalled();
    } finally {
      emitWarning.mockRestore();
    }
  });
});

describe('what a person writes in a command', () => {
  const value = 'a\n\u001B[2K\u202Eb';
  const marked = 'a{U+000A}{U+001B}[2K{U+202E}b';

  it('is marked in every message that repeats it', async () => {
    await run(['init']);
    for (const args of [
      [value],
      ['show', `--${value}`],
      ['show', 'x', value],
      ['link', value, 'src/pricing.ts'],
      ['show', '--file', value],
      ['show', '--store', value],
    ]) {
      const { code, stdout, stderr } = await run(args);
      expect({ code, stdout }).toEqual({ code: 2, stdout: '' });
      expect(stderr).not.toMatch(unseen);
      expect(stderr.split('\n').filter((line) => line !== '' && !line.startsWith('  '))).toHaveLength(1);
    }
    expect((await run([value])).stderr).toBe(`error: unknown command '${marked}'\n`);
    expect((await run(['rendr'])).stderr).toBe("error: unknown command 'rendr'\n(Did you mean render?)\n");
  });

  it('is marked in an unexpected error too, whose own lines are kept', async () => {
    let stderr = '';
    const code = await runCli(['init'], {
      ...systemEnvironment(workspace, environmentWith({})),
      get cwd(): string {
        throw new TypeError(value);
      },
      stderr: (text) => {
        stderr += text;
      },
    });
    expect(code).toBe(70);
    expect(stderr).not.toMatch(unseen);
    expect(stderr.split('\n').slice(1, 3)).toEqual([`TypeError: ${marked}`, expect.stringMatching(/^ {4}at /)]);
  });
});
