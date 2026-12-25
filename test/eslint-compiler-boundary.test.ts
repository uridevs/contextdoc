import { join } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// ADR-0023: only the reader of a language knows its parser.
const root = join(import.meta.dirname, '..');

async function rulesFor(code: string, relativePath: string): Promise<(string | null)[]> {
  // The snippets are virtual files, so they are linted without type information.
  const eslint = new ESLint({ cwd: root, overrideConfig: tseslint.configs.disableTypeChecked });
  const [result] = await eslint.lintText(code, { filePath: join(root, relativePath) });
  return (result?.messages ?? []).filter(({ message }) => message.includes('(ADR-0023)')).map(({ ruleId }) => ruleId);
}

const ways: [way: string, rule: string, code: string][] = [
  ['an import', 'no-restricted-imports', "import ts from 'typescript';\nexport const used = ts;\n"],
  ['an import of its types', 'no-restricted-imports', "import type ts from 'typescript';\nexport type Used = ts.Node;\n"],
  ['an import of a file of it', 'no-restricted-imports', "import * as ts from 'typescript/lib/typescript.js';\nexport const used = ts;\n"],
  ['a dynamic import()', 'no-restricted-syntax', "export const load = () => import('typescript');\n"],
  ['a require', 'no-restricted-syntax', "export const ts: unknown = require('typescript');\n"],
];

describe('the boundary of the compiler', () => {
  it.each(['packages/core/src/a.ts', 'packages/cli/src/a.ts', 'packages/store-fs/src/a.ts', 'packages/anchors/src/a.ts', 'packages/anchors/test/a.test.ts'])(
    'rejects it in %s, however it is written',
    async (path) => {
      for (const [way, rule, code] of ways) {
        expect([way, await rulesFor(code, path)]).toEqual([way, [rule]]);
      }
    },
  );

  it('allows it in the reader', async () => {
    for (const [way, , code] of ways) {
      expect([way, await rulesFor(code, 'packages/anchors/src/typescript/a.ts')]).toEqual([way, []]);
    }
  });

  it('does not take a package whose name only starts like it', async () => {
    expect(await rulesFor("import tseslint from 'typescript-eslint';\nexport const used = tseslint;\n", 'packages/cli/src/a.ts')).toEqual([]);
  });
});
