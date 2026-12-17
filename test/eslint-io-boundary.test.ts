import { join } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// ADR-0001: the core does no I/O. These rules keep Node's I/O modules out of it.
const root = join(import.meta.dirname, '..');

const ioMessage = 'The core does no I/O (ADR-0001). Reach the outside through a port.';

const ioModules = [
  'fs',
  'fs/promises',
  'net',
  'http',
  'https',
  'http2',
  'child_process',
  'dgram',
  'tls',
  'dns',
  'dns/promises',
  'worker_threads',
  'readline',
  'readline/promises',
  'cluster',
  'os',
].flatMap((name) => [name, `node:${name}`]);

interface Finding {
  ruleId: string;
  message: string;
}

async function findingsFor(code: string, relativePath: string): Promise<Finding[]> {
  // The snippets are virtual files, so they are linted without type information.
  const eslint = new ESLint({ cwd: root, overrideConfig: tseslint.configs.disableTypeChecked });
  const [result] = await eslint.lintText(code, { filePath: join(root, relativePath) });
  return (result?.messages ?? []).map((message) => ({
    ruleId: message.ruleId ?? 'fatal',
    message: message.message,
  }));
}

// ESLint puts its own words before the configured message, so the I/O findings are found by their ending.
async function ioRulesFor(code: string, relativePath: string): Promise<string[]> {
  return (await findingsFor(code, relativePath))
    .filter((finding) => finding.message.endsWith(ioMessage))
    .map((finding) => finding.ruleId);
}

describe('I/O boundary of @contextdoc/core', () => {
  it.each(ioModules)('rejects an import of %s in the core source', async (name) => {
    const code = `import * as io from '${name}';\nexport const used = io;\n`;

    expect(await ioRulesFor(code, 'packages/core/src/forbidden.ts')).toEqual(['no-restricted-imports']);
  });

  it.each(ioModules)('rejects a dynamic import() of %s in the core source', async (name) => {
    const code = `export const load = () => import('${name}');\n`;

    expect(await ioRulesFor(code, 'packages/core/src/forbidden.ts')).toEqual(['no-restricted-syntax']);
  });

  it.each(ioModules)('rejects a require of %s in the core source', async (name) => {
    const code = `export const io: unknown = require('${name}');\n`;

    expect(await ioRulesFor(code, 'packages/core/src/forbidden.ts')).toEqual(['no-restricted-syntax']);
  });

  it('rejects an import-equals require of an I/O module in the core source', async () => {
    const code = `import fs = require('node:fs');\nexport const used = fs;\n`;

    expect(await ioRulesFor(code, 'packages/core/src/forbidden.ts')).toEqual(['no-restricted-imports']);
  });

  it('reads only the first argument of require as the module name', async () => {
    const code = `export const io: unknown = require(String(1), 'node:os');\n`;

    expect(await ioRulesFor(code, 'packages/core/src/allowed.ts')).toEqual([]);
  });

  it('rejects a dynamic import() written as a template literal in the core source', async () => {
    const code = 'export const load = () => import(`node:fs`);\n';

    expect(await ioRulesFor(code, 'packages/core/src/forbidden.ts')).toEqual(['no-restricted-syntax']);
  });

  it('rejects a re-export of an I/O module in the core tests', async () => {
    const code = `export { readFile } from 'node:fs/promises';\n`;

    expect(await ioRulesFor(code, 'packages/core/test/forbidden.test.ts')).toEqual(['no-restricted-imports']);
  });

  it.each(['node:path', 'node:crypto'])('allows %s in the core', async (name) => {
    const code = `import * as allowed from '${name}';\nexport const used = allowed;\n`;

    expect(await findingsFor(code, 'packages/core/src/allowed.ts')).toEqual([]);
  });

  it('allows a dynamic import() of node:crypto in the core', async () => {
    const code = `export const load = () => import('node:crypto');\n`;

    expect(await findingsFor(code, 'packages/core/src/allowed.ts')).toEqual([]);
  });

  it('does not take a module whose name only starts like an I/O module', async () => {
    const code = `import * as lookalike from 'fsevents-lookalike';\nexport const load = () => import('osmosis');\nexport const used = lookalike;\n`;

    expect(await ioRulesFor(code, 'packages/core/src/allowed.ts')).toEqual([]);
  });

  it('does not apply outside the core', async () => {
    const code = `import { readFile } from 'node:fs/promises';\nexport const read = readFile;\nexport const load = () => import('node:os');\n`;

    expect(await findingsFor(code, 'fixtures/sample-app/src/allowed.ts')).toEqual([]);
  });
});
