import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

interface Manifest {
  engines?: { node?: string };
  dependencies?: Record<string, string>;
}

const packageFolder = join(import.meta.dirname, '..');
const manifestOf = (folder: string): Manifest =>
  JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Manifest;

// The folder of a dependency, found as Node finds it: the nearest node_modules above the package.
function folderOf(dependency: string, from: string): string {
  for (let folder = from; ; folder = dirname(folder)) {
    const candidate = join(folder, 'node_modules', dependency);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(folder) === folder) throw new Error(`${dependency} is not installed`);
  }
}

// Every package that is installed with this one, the dependencies of its dependencies included.
function enginesUnder(folder: string, found = new Map<string, string>()): Map<string, string> {
  for (const dependency of Object.keys(manifestOf(folder).dependencies ?? {})) {
    if (found.has(dependency)) continue;
    const dependencyFolder = folderOf(dependency, folder);
    found.set(dependency, manifestOf(dependencyFolder).engines?.node ?? '');
    enginesUnder(dependencyFolder, found);
  }
  return found;
}

/** The lowest version of a ">=x.y.z" range, as numbers to compare. */
function floorOf(range: string): number[] {
  const match = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range);
  if (match === null) throw new Error(`not a ">=" range: ${JSON.stringify(range)}`);
  return [1, 2, 3].map((part) => Number(match[part] ?? 0));
}

const byVersion = (a: number[], b: number[]): number =>
  a.map((part, index) => part - (b[index] ?? 0)).find((difference) => difference !== 0) ?? 0;

describe('packages/cli/package.json', () => {
  it('declares as its Node floor the highest one its dependencies need', () => {
    const engines = [...enginesUnder(packageFolder).values()].filter((range) => range !== '');
    const highest = engines.map(floorOf).sort(byVersion).at(-1);

    expect(engines).not.toEqual([]);
    expect(floorOf(manifestOf(packageFolder).engines?.node ?? '')).toEqual(highest);
  });
});
