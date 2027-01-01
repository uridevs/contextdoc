import { expect, it } from 'vitest';
import { anchoringOf } from '@contextdoc/anchors';
import { codeFor } from '../src/colours.js';

const controls = '\x1b[31m\x1b]0;\u009b\u202e';
const visible = '{U+001B}[31m{U+001B}]0;{U+009B}{U+202E}';
const dark = '\x1b[48;5;234m\x1b[K\x1b[38;5;252m';
const end = '\x1b[0m';

it('colours the visible replacements as the comment, string or markup they came from', async () => {
  const path = 'example.tsx';
  const text = `/*${controls}*/\nconst word = '${controls}';\nconst tag = <div>${controls}</div>;`;
  const result = await anchoringOf(path, Buffer.from(text)).textOf(path);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(codeFor(result.passages, 200, 256)).toEqual([
    `${dark}     1 | \x1b[38;5;108m/*${visible}*/${end}`,
    `${dark}     2 | \x1b[38;5;117mconst\x1b[38;5;252m word = \x1b[38;5;222m'${visible}'\x1b[38;5;252m;${end}`,
    `${dark}     3 | \x1b[38;5;117mconst\x1b[38;5;252m tag = <div>${visible}</div>;${end}`,
  ]);
});

it('keeps multiline colour across source lines and wraps without colouring the margin', async () => {
  const path = 'example.ts';
  const text = '/*abc\ndefghijklmnopq*/\nconst t = `first\nabcdefghijklmnopq`;';
  const result = await anchoringOf(path, Buffer.from(text)).textOf(path);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const rows = codeFor(result.passages, 22, 256);
  expect(rows).toEqual([
    `${dark}     1 | \x1b[38;5;108m/*abc${end}`,
    `${dark}     2 | \x1b[38;5;108mdefghijklmno${end}`,
    `${dark}       | \x1b[38;5;108mpq*/${end}`,
    `${dark}     3 | \x1b[38;5;117mconst\x1b[38;5;252m t = ${end}`,
    `${dark}       | \x1b[38;5;222m` + '`first' + end,
    `${dark}     4 | \x1b[38;5;222mabcdefghijkl${end}`,
    `${dark}       | \x1b[38;5;222m` + 'mnopq`' + '\x1b[38;5;252m;' + end,
  ]);
});

it('shows unclassified code and blank lines on the normal background', () => {
  expect(codeFor([{ line: 7, text: 'some text\n\nmore' }], 80, 16)).toEqual([
    '\x1b[40m\x1b[K\x1b[97m     7 | some text\x1b[0m',
    '\x1b[40m\x1b[K\x1b[97m     8 | \x1b[0m',
    '\x1b[40m\x1b[K\x1b[97m     9 | more\x1b[0m',
  ]);
});
