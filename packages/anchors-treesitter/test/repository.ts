import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AnchorResolution } from '@contextdoc/core';
import { afterEach, beforeEach } from 'vitest';
import { createTreeSitterAnchoring } from '../src/index.js';

/** The root of an empty repository, new for every test of the file that imports this. */
export let repository: string;

beforeEach(async () => {
  repository = await mkdtemp(join(tmpdir(), 'contextdoc-anchors-'));
});

afterEach(async () => {
  await rm(repository, { recursive: true, force: true });
});

export async function resolveIn(path: string, code: string, symbol: string): Promise<AnchorResolution> {
  const file = join(repository, ...path.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, code);
  return createTreeSitterAnchoring(repository).resolve({ path, symbol });
}

export async function fingerprintOf(path: string, code: string, symbol: string): Promise<string> {
  const resolved = await resolveIn(path, code, symbol);
  if (!resolved.ok) throw new Error(resolved.problem);
  return resolved.fingerprint;
}

export async function problemOf(path: string, code: string, symbol: string): Promise<string> {
  const resolved = await resolveIn(path, code, symbol);
  if (resolved.ok) throw new Error(`${path}#${symbol} was found`);
  return resolved.problem;
}
