import { join } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// ADR-0001: the core does no I/O. This rule keeps Node's I/O modules out of it.
const root = join(import.meta.dirname, '..');

const ioModules = [
  'fs',
  'fs/promises',
  'net',
  'http',
  'https',
  'child_process',
].flatMap((name) => [name, `node:${name}`]);

async function ruleIdsFor(code: string, relativePath: string): Promise<string[]> {
  // The snippets are virtual files, so they are linted without type information.
  const eslint = new ESLint({ cwd: root, overrideConfig: tseslint.configs.disableTypeChecked });
  const [result] = await eslint.lintText(code, { filePath: join(root, relativePath) });
  return (result?.messages ?? []).map((message) => message.ruleId ?? 'fatal');
}

describe('I/O boundary of @contextdoc/core', () => {
  it.each(ioModules)('rejects an import of %s in the core source', async (name) => {
    const code = `import * as io from '${name}';\nexport const used = io;\n`;

    expect(await ruleIdsFor(code, 'packages/core/src/forbidden.ts')).toContain('no-restricted-imports');
  });

  it('rejects a re-export of an I/O module in the core tests', async () => {
    const code = `export { readFile } from 'node:fs/promises';\n`;

    expect(await ruleIdsFor(code, 'packages/core/test/forbidden.test.ts')).toContain('no-restricted-imports');
  });

  it('allows modules that do no I/O in the core', async () => {
    const code = `import { join } from 'node:path';\nexport const path = join('a', 'b');\n`;

    expect(await ruleIdsFor(code, 'packages/core/src/allowed.ts')).toEqual([]);
  });

  it('does not apply outside the core', async () => {
    const code = `import { readFile } from 'node:fs/promises';\nexport const read = readFile;\n`;

    expect(await ruleIdsFor(code, 'fixtures/sample-app/src/allowed.ts')).toEqual([]);
  });
});
