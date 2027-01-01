import { join } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

it.each(['cli', 'core', 'store-fs'])('requires command markup for new advice in %s', async (part) => {
  const eslint = new ESLint({ cwd: root, overrideConfig: tseslint.configs.disableTypeChecked });
  const filePath = join(root, 'packages', part, 'src', 'new-advice.ts');
  const [result] = await eslint.lintText([
    "export const raw = 'To see it, run ctxdoc show';",
    'export const template = `To see it, run ctxdoc show ${raw}`;',
    "export const marked = inlineCommand('ctxdoc show');",
    "export const standalone = { command: 'ctxdoc show' };",
  ].join('\n'), { filePath });
  expect(result?.messages.filter(({ ruleId }) => ruleId === 'no-restricted-syntax').map(({ line }) => line)).toEqual([1, 2]);
});
