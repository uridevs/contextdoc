import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAnchoring, readableFiles } from '../src/index.js';
import { repository, resolveFileIn } from './repository.js';

const loads = vi.hoisted(() => ({ count: 0 }));

vi.mock('typescript', async (importOriginal) => {
  loads.count += 1;
  return importOriginal();
});

// Most commands read no code, and the compiler takes longer to load than all the rest of the tool.
it('loads the compiler the first time that a file needs it, and once', async () => {
  const anchoring = createAnchoring(repository);
  expect(await anchoring.resolveFile('src/none.ts')).toMatchObject({ ok: false });
  expect(await resolveFileIn('notes.md', 'a')).toEqual({ ok: false, reason: 'cannot-be-read', problem: `notes.md is not ${readableFiles}` });
  await writeFile(join(repository, 'code.ts'), 'let a;');
  expect(await anchoring.resolveFile('code.ts', 'ts9')).toMatchObject({ ok: false });
  expect(loads.count).toBe(0);

  expect(await anchoring.resolveFile('code.ts')).toMatchObject({ ok: true });
  expect(await resolveFileIn('code.tsx', 'let a;')).toMatchObject({ ok: true });
  expect(loads.count).toBe(1);
});

it('says which files can be read', () => {
  expect(readableFiles).toBe('TypeScript, TSX or JavaScript');
});
