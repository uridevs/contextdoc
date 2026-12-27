// @ts-check
// Measures how often ctxdoc check is right: it makes the changes of check-accuracy-cases.js one at
// a time in a temporary copy of the sample app, runs check there on the sample store, and compares.
// Exits 1 when a change of behaviour that check detected is not detected any more. A warning too
// many does not fail: it counts in the figure.
//
// To run it: pnpm build, then pnpm check-accuracy. In GitHub it also writes the summary of the run.

import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process, { argv, env, stdout } from 'node:process';
import { pathToFileURL } from 'node:url';
import { runCli } from 'contextdoc';
import { applyCase, cases as allCases } from './check-accuracy-cases.js';

/** @typedef {import('./check-accuracy-cases.js').Case} Case */
/** @typedef {{ one: Case, claims: string[], isRight: boolean }} Result claims are the ones that check named */
/** @typedef {(repository: string) => Promise<string[]>} Check gives the text of each claim that check names */

const fixtures = join(import.meta.dirname, '..', 'fixtures');

/** @type {Check} */
async function runCheck(repository) {
  let printed = '';
  let problem = '';
  const notUsed = () => {
    throw new Error('check only needs the root of the repository');
  };
  const code = await runCli(['check', '--store', join(repository, 'fixtures', 'sample-store')], {
    cwd: repository,
    env: {},
    stdout: (text) => {
      printed += text;
    },
    stderr: (text) => {
      problem += text;
    },
    clock: { now: notUsed },
    ids: { next: notUsed },
    git: { config: notUsed, head: notUsed, root: () => Promise.resolve(repository), history: notUsed, past: { versionsOf: notUsed, now: notUsed } },
  });
  const claims = [...printed.matchAll(/^capabilities\/\S+: clm-\w+: (.*)$/gm)].map(([, text = '']) => text);
  // 0 is that there is nothing to review, and 1 that there is. Anything else was not measured.
  if (problem !== '' || code !== (claims.length === 0 ? 0 : 1)) {
    throw new Error(`check exited ${String(code)} and named ${String(claims.length)} claims: ${problem}${printed}`);
  }
  return claims;
}

/**
 * @param {readonly Case[]} cases
 * @param {Check} [check]
 * @returns {Promise<Result[]>}
 */
export async function measure(cases, check = runCheck) {
  const repository = await mkdtemp(join(tmpdir(), 'contextdoc-check-accuracy-'));
  try {
    const app = join(repository, 'fixtures', 'sample-app');
    await mkdir(app, { recursive: true });
    await cp(join(fixtures, 'sample-store'), join(repository, 'fixtures', 'sample-store'), { recursive: true });
    for (const folder of ['src', 'test']) await cp(join(fixtures, 'sample-app', folder), join(app, folder), { recursive: true });

    /** @type {Map<string, string>} */
    const files = new Map();
    for (const name of await readdir(join(app, 'src'))) {
      // git on Windows may write them with CRLF, and the changes are written with LF.
      files.set(`src/${name}`, (await readFile(join(app, 'src', name), 'utf8')).replaceAll('\r\n', '\n'));
    }
    /** @param {ReadonlyMap<string, string>} texts */
    const write = async (texts) => {
      for (const [file, text] of texts) await writeFile(join(app, file), text);
    };

    const already = await check(repository);
    if (already.length > 0) throw new Error(`with nothing changed, check already names: ${already.join(' ')}`);
    const results = [];
    for (const one of cases) {
      // Every file each time, so that nothing is left of the change before.
      await write(applyCase(one, files));
      const claims = await check(repository);
      results.push({ one, claims, isRight: one.claim === undefined ? claims.length === 0 : claims.includes(one.claim) });
    }
    return results;
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
}

/** @param {Result} result */
const changesBehaviour = ({ one }) => one.claim !== undefined;

/** @param {Result} result */
const expected = (result) => (changesBehaviour(result) ? 'warning' : 'nothing');

/** @param {Result} result */
function happened({ one, claims, isRight }) {
  if (claims.length === 0) return 'nothing';
  return one.claim === undefined || isRight ? 'warning' : 'other claim';
}

/**
 * The two parts of the list, each with its figure.
 * @param {readonly Result[]} results
 */
function partsOf(results) {
  const behaviour = results.filter(changesBehaviour);
  const others = results.filter((result) => !changesBehaviour(result));
  return [
    {
      title: 'Changes of behaviour',
      what: 'that check detects',
      figure: share(behaviour.filter(({ isRight }) => isRight).length, behaviour.length),
      target: 'at least 95%',
      results: behaviour,
    },
    {
      title: 'Other changes',
      what: 'that check warns of all the same',
      figure: share(others.filter(({ isRight }) => !isRight).length, others.length),
      target: 'at most 5%',
      results: others,
    },
  ];
}

/**
 * @param {number} count
 * @param {number} total
 */
function share(count, total) {
  return `${String(count)} of ${String(total)}${total === 0 ? '' : `, ${((100 * count) / total).toFixed(1)}%`}`;
}

/** @param {readonly Result[]} results */
function notesOn(results) {
  const lost = results.filter((result) => changesBehaviour(result) && !result.isRight && result.one.missed === undefined);
  const found = results.filter(({ one, isRight }) => isRight && one.missed !== undefined);
  return [
    { title: 'Detected now, and the list says that it is not: take its "missed" out, so that losing it fails', results: found, fails: false },
    { title: 'No longer detected, so this fails', results: lost, fails: true },
  ].filter((note) => note.results.length > 0);
}

const title = 'How often check is right';
const explanation =
  'Small changes of the sample app, one at a time. A change of behaviour is detected when check names the claim that has to be looked at again. Any claim named after another change is a warning too many. The ones called hard write the code in another way, with the same result.';

/** @param {readonly Result[]} results */
function asText(results) {
  const parts = partsOf(results);
  const lines = [title, explanation, '', ...parts.map(({ title, what, figure, target }) => `${title} ${what}: ${figure} (the target is ${target})`)];
  for (const part of parts) {
    lines.push('', part.title, `  ${'Expected'.padEnd(10)}${'Happened'.padEnd(13)}Change`);
    for (const result of part.results) {
      const { name, why, missed } = result.one;
      lines.push(`  ${expected(result).padEnd(10)}${happened(result).padEnd(13)}${name}`, `${' '.repeat(25)}${why}`);
      if (missed !== undefined) lines.push(`${' '.repeat(25)}Known: ${missed}`);
    }
  }
  for (const note of notesOn(results)) lines.push('', `${note.title}:`, ...note.results.map(({ one }) => `  ${one.name}`));
  return `${lines.join('\n')}\n`;
}

/** @param {readonly Result[]} results */
function asMarkdown(results) {
  /** @param {string[]} cells */
  const row = (...cells) => `| ${cells.map((cell) => cell.replaceAll('|', '\\|')).join(' | ')} |`;
  const parts = partsOf(results);
  const lines = [`## ${title}`, '', explanation, '', row('', 'Figure', 'Target'), row('---', '---', '---')];
  for (const { title, what, figure, target } of parts) lines.push(row(`${title} ${what.replace('check', '`check`')}`, `**${figure}**`, target));
  for (const note of notesOn(results)) lines.push('', `**${note.title}:**`, '', ...note.results.map(({ one }) => `- ${one.name}`));
  for (const part of parts) {
    lines.push('', `### ${part.title}`, '', row('', 'Change', 'Expected', 'Happened', 'Why'), row('---', '---', '---', '---', '---'));
    for (const result of part.results) {
      const { name, why, missed } = result.one;
      lines.push(row(result.isRight ? '✅' : '❌', name, expected(result), happened(result), missed === undefined ? why : `${why}. Known: ${missed}`));
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Measures, prints it, and gives the exit code.
 * @param {{ stdout: (text: string) => void, cases?: readonly Case[], check?: Check, summaryFile?: string | undefined }} options
 * @returns {Promise<number>}
 */
export async function runMeasure({ stdout, cases = allCases, check = runCheck, summaryFile }) {
  const results = await measure(cases, check);
  stdout(asText(results));
  if (summaryFile !== undefined && summaryFile !== '') await appendFile(summaryFile, asMarkdown(results));
  return notesOn(results).some(({ fails }) => fails) ? 1 : 0;
}

if (import.meta.url === pathToFileURL(argv[1] ?? '').href) {
  process.exitCode = await runMeasure({ stdout: (text) => stdout.write(text), summaryFile: env['GITHUB_STEP_SUMMARY'] });
}
