import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { anchoringOf } from '@contextdoc/anchors';
import type { CommandError, Gap, PastFiles, PastVersion, SearchLimit } from '@contextdoc/core';
import type { CliEnvironment } from './environment.js';

const run = promisify(execFile);

/** A file of code of 100,000 lines has less, and to read one version of it takes about a second. */
const biggestVersion = 4 * 2 ** 20;
/** What git gives at once, so that what is not looked at is not brought, nor kept in memory. */
const atOnce = { versions: 50, bytes: 8 * 2 ** 20 };

interface Output {
  text: Buffer;
  /** Why it did not say all: its time ended, or it failed on something that this clone does not have. */
  gap?: Gap;
}

/**
 * What the repository of a folder has of its files, read by ids. Every command only reads: none writes the index, runs a filter, an external
 * diff or any other program that the settings name, or asks a remote for anything.
 * `problem`: what to say when git cannot be read.
 */
export function pastFilesIn(cwd: string, env: CliEnvironment['env'], problem: (error: unknown) => Promise<CommandError>): PastFiles {
  const options = {
    cwd,
    encoding: 'buffer',
    maxBuffer: 2 ** 28,
    // In a partial clone, git asks the remote for what is missing. Older versions do not know the first of these two, and the second stops them.
    env: { ...env, LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' },
  } as const;

  async function git(args: string[], end: number, input = ''): Promise<Output> {
    // A setting of the person can have every path read as it is written, or run a program each time that the index is read.
    const running = run('git', ['--no-literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], { ...options, timeout: Math.max(1, Math.ceil(end - performance.now())) });
    // When git ends before it reads all, how it ended says why.
    running.child.stdin?.on('error', () => undefined).end(input);
    try {
      return { text: (await running).stdout };
    } catch (error) {
      const { killed, stdout } = error as { killed?: boolean; stdout?: Buffer };
      if (killed !== true && !(await isPartial())) throw await problem(error);
      return { text: stdout ?? Buffer.alloc(0), gap: killed === true ? 'stopped' : 'version-not-here' };
    }
  }

  /** Whether the clone was made without some of the objects, which git would bring later. */
  function isPartial(): Promise<boolean> {
    return run('git', ['config', '--local', '--get-regexp', '^(remote\\..*\\.promisor|extensions\\.partialclone)$'], options).then(() => true, () => false);
  }

  /** The ids of what the file had, the newest first, each one once. A link and a submodule are not the text of the file. */
  async function idsOf(path: string, end: number, endOfCommits: number): Promise<{ ids: string[]; gaps: Gap[] }> {
    const where = ['--', `:(top,literal)${path}`];
    // "<mode> <blob> <stage>", a tab and the path. While a merge is not finished none has stage 0, and its sides are in the commits.
    const index = await git(['ls-files', '--stage', '--full-name', '-z', ...where], end);
    const added = partsOf(index).map((part) => /^100\d+ ([0-9a-f]+) 0\t([^]*)$/.exec(part));
    // The full history also has what a merge left out. When no merge is under way, MERGE_HEAD is as if it was not given.
    const commits = await git(['rev-list', '--ignore-missing', '--all', '--reflog', 'MERGE_HEAD', '--full-history', ...where], endOfCommits);
    // When it was stopped, the ones that it gave are the newest. For each commit, its id, and then ":<mode> <mode> <blob> <blob> <what>" and the path, once for each parent.
    const changes = commits.text.length === 0 ? undefined : await git(['diff-tree', '--stdin', '-r', '-m', '--root', '--no-renames', '--no-ext-diff', '--no-textconv', '--raw', '--no-abbrev', '-z', ...where], end, wholeLines(commits.text).map((line) => `${line}\n`).join(''));
    const parts = changes === undefined ? [] : partsOf(changes);
    const committed = parts.map((part, at) => [...(/^:\d+ 100\d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]/.exec(part) ?? []), parts[at + 1]]);
    const ids = [...added.map((one) => one ?? []), ...committed].flatMap(([, id, its]) => (id !== undefined && its === path ? [id] : []));
    return { ids: [...new Set(ids)], gaps: [index.gap, commits.gap, changes?.gap].flatMap((gap) => gap ?? []) };
  }

  async function* versionsOf(path: string, limit: SearchLimit): AsyncGenerator<PastVersion> {
    const end = performance.now() + limit.milliseconds;
    const isPart = await git(['rev-parse', '--is-shallow-repository'], end);
    if (isPart.gap !== undefined) yield { gap: isPart.gap };
    if (isPart.text.toString().trim() === 'true') yield { gap: 'history-not-whole' };
    // To go through the commits of a big repository can take all the time, and then nothing would be read.
    const { ids, gaps } = await idsOf(path, end, end - limit.milliseconds / 2);
    for (const gap of gaps) yield { gap };
    if (ids.length > limit.versions) yield { gap: 'stopped' };
    const asked = ids.slice(0, limit.versions);
    if (asked.length === 0) return;

    // "<id> blob <size>", or "<id> missing".
    const checked = await git(['cat-file', '--batch-check'], end, linesOf(asked));
    if (checked.gap !== undefined) yield { gap: checked.gap };
    const sizes = new Map(wholeLines(checked.text).map((line) => line.split(' ')).map(([id = '', , size]) => [id, size === undefined ? undefined : Number(size)]));
    const here = asked.flatMap((id) => { const size = sizes.get(id); return size === undefined ? [] : [{ id, size }]; });
    if ([...sizes.values()].includes(undefined)) yield { gap: 'version-not-here' };
    if (here.some(({ size }) => size > biggestVersion)) yield { gap: 'version-too-big' };

    for (const some of inParts(here.filter(({ size }) => size <= biggestVersion))) {
      const { text } = await git(['cat-file', '--batch'], end, linesOf(some.map(({ id }) => id)));
      let at = 0;
      for (const { size } of some) {
        // Each one is that line, what it has, and a line feed.
        const start = text.indexOf('\n', at) + 1;
        at = start + size + 1;
        if (performance.now() >= end || at > text.length) {
          yield { gap: 'stopped' };
          return;
        }
        yield { code: anchoringOf(path, text.subarray(start, start + size)) };
      }
    }
  }

  return { versionsOf };
}

const linesOf = (ids: readonly string[]): string => ids.map((id) => `${id}\n`).join('');

/** The lines that git ended. The last one can be cut. */
const wholeLines = (text: Buffer): string[] => text.toString('utf8').split('\n').slice(0, -1);

/** What git gives with -z. */
const partsOf = ({ text }: Output): string[] => text.toString('utf8').split('\0').slice(0, -1);

function* inParts<T extends { size: number }>(all: readonly T[]): Generator<T[]> {
  let [part, bytes]: [T[], number] = [[], 0];
  for (const one of all) {
    if (part.length > 0 && (part.length === atOnce.versions || bytes + one.size > atOnce.bytes)) {
      yield part;
      [part, bytes] = [[], 0];
    }
    part.push(one);
    bytes += one.size;
  }
  if (part.length > 0) yield part;
}
