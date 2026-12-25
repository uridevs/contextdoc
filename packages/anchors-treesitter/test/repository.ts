import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AnchorResolution, FileResolution, SignatureResolution, TestResolution } from '@contextdoc/core';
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

async function write(path: string, code: string): Promise<void> {
  const file = join(repository, ...path.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, code);
}

export async function resolveIn(path: string, code: string, symbol: string): Promise<AnchorResolution> {
  await write(path, code);
  return createTreeSitterAnchoring(repository).resolve({ path, symbol });
}

export async function resolveSignatureIn(path: string, code: string, symbol: string): Promise<SignatureResolution> {
  await write(path, code);
  return createTreeSitterAnchoring(repository).resolveSignature({ path, symbol });
}

export async function resolveFileIn(path: string, code: string): Promise<FileResolution> {
  await write(path, code);
  return createTreeSitterAnchoring(repository).resolveFile(path);
}

export async function resolveTestIn(path: string, code: string, title: string): Promise<TestResolution> {
  await write(path, code);
  return createTreeSitterAnchoring(repository).resolveTest({ path, title });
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
