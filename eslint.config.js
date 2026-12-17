// @ts-check
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

// ADR-0001: the core does no I/O. Disk, network, processes, threads, the terminal and the host
// are reached through ports. node:crypto stays allowed: it only computes.
const ioModules = [
  'fs',
  'net',
  'http',
  'https',
  'http2',
  'child_process',
  'dgram',
  'tls',
  'dns',
  'worker_threads',
  'readline',
  'cluster',
  'os',
];
const ioMessage = 'The core does no I/O (ADR-0001). Reach the outside through a port.';

// A module name, with or without node: and with any subpath (fs/promises, dns/promises).
const ioModuleRegex = `^(node:)?(${ioModules.join('|')})(/.*)?$`;

// The same check as an esquery regular expression. esquery cannot read a slash inside one,
// so the subpath separator is the escape sequence backslash-u-002F. Do not replace it with a slash.
const ioModuleSelectorRegex = `/^(node:)?(${ioModules.join('|')})(\\u002F.*)?$/`;

// The module name given to a dynamic import() or to require(), as a string or a plain template.
const moduleNameNodes = [
  'ImportExpression > .source',
  "CallExpression[callee.type='Identifier'][callee.name='require'] > .arguments:first-child",
];
const ioSyntax = moduleNameNodes.flatMap((node) => [
  { selector: `${node}[type='Literal'][value=${ioModuleSelectorRegex}]`, message: ioMessage },
  {
    selector: `${node}[type='TemplateLiteral'][expressions.length=0] > TemplateElement[value.cooked=${ioModuleSelectorRegex}]`,
    message: ioMessage,
  },
]);

export default defineConfig(
  {
    ignores: ['**/dist/**', '**/coverage/**'],
  },
  {
    files: ['**/*.{js,ts}'],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['packages/core/**/*.{js,ts}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: ioModuleRegex, message: ioMessage }] }],
      'no-restricted-syntax': ['error', ...ioSyntax],
    },
  },
);
