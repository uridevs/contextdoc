import { asCommand, inlineCommand } from '@contextdoc/core';
import { describe, expect, it } from 'vitest';
import { linesFor, linesOfCodeFor } from '../src/lines.js';

// In a terminal, no line of a text starts where those of the tool do.

/** The columns that a line takes, for whoever counts the least: an ordinary letter one, and a Chinese one two. */
const columnsOf = (line: string): number => Array.from(line).reduce((sum, character) => sum + (/[\u1100-\uffff]/.test(character) ? 2 : 1), 0);
const claim = 'clm-00000009 [confirmed] rule, both: Books are free.';

describe('a line that is longer than the terminal', () => {
  it('is left as it is when it fits, and when nobody says how wide the output is', () => {
    expect(linesFor('- short', 80)).toEqual(['- short']);
    expect(linesFor('', 80)).toEqual(['']);
    const long = `- ${'word '.repeat(100)}`;
    expect(linesFor(long, undefined)).toEqual([long]);
  });

  it.each([
    ['letters', `- clm-00000001 [inferred] rule, both: ${'a'.repeat(42)}`],
    ['words', `- clm-00000001 [inferred] rule, both: Books cost what the shop says that they do. `],
    ['Chinese characters', `- clm-00000001 [inferred] rule, both: ${'书'.repeat(40)}`],
    ['spaces', `- clm-00000001 [inferred] rule, both: a${' '.repeat(120)}`],
  ])('goes on further in, whatever comes before the shape of another claim: %s', (_, before) => {
    for (const columns of [20, 40, 79, 80, 81, 120]) {
      for (let more = 0; more < 90; more += 1) {
        const text = `${before}${'b'.repeat(more)}- ${claim}`;
        const [first = '', ...others] = linesFor(text, columns);
        expect(first + others.map((line) => line.slice(6)).join('')).toBe(text);
        expect(others.every((line) => line.startsWith('      '))).toBe(true);
        expect(Math.max(...[first, ...others].map(columnsOf))).toBeLessThan(columns);
      }
    }
  });

  it('keeps words whole when it can', () => {
    expect(linesFor('- one two three four five six seven', 20)).toEqual(['- one two three ', '      four five ', '      six seven']);
  });

  it.each([
    ['a letter and its accent', 'e\u0301'],
    ['a flag', '🇪🇸'],
    ['an emoji and its colour', '👍🏽'],
    ['the parts of a Korean letter', '\u1112\u1161\u11ab'],
  ])('is not cut inside what is read as one character: %s', (_, one) => {
    for (const columns of [16, 20, 21, 22, 23, 40, 80]) {
      for (let before = 0; before < 8; before += 1) {
        const text = 'a'.repeat(before) + one.repeat(60);
        const lines = linesFor(text, columns).map((line, index) => (index === 0 ? line : line.slice(6)));
        expect(lines.join('')).toBe(text);
        expect(lines.filter((line) => line.replace(/^a*/, '').replaceAll(one, '') !== '')).toEqual([]);
        expect(linesOfCodeFor([{ line: 1, text }], columns + 10).filter((line) => line.slice(9).replace(/^a*/, '').replaceAll(one, '') !== '')).toEqual([]);
      }
    }
  });

  it('is cut also inside one character when it is longer than a line, so that no line is longer than the terminal', () => {
    const text = `a${'\u1100'.repeat(200)}`;
    const [first = '', ...others] = linesFor(text, 40);
    expect(first + others.map((line) => line.slice(6)).join('')).toBe(text);
    expect(Math.max(...[first, ...others].map(columnsOf))).toBeLessThan(40);
  });

  it('is cut in a time in proportion to its length', () => {
    // The best of three, so that a moment with the computer busy does not count.
    const time = (length: number): number =>
      Math.min(...[1, 2, 3].map(() => {
        const start = performance.now();
        linesFor('a'.repeat(length), 80);
        return performance.now() - start;
      }));
    // Ten times as long takes about ten times the time, and a hundred when each part goes over all the rest.
    expect(time(300_000) / time(30_000)).toBeLessThan(40);
  });

  it('is cut at 80 columns when the terminal says 0', () => {
    const text = 'a'.repeat(200);
    expect(linesFor(text, 0)).toEqual(linesFor(text, 80));
  });

  it('is whole also in a terminal where hardly anything fits', () => {
    const [first = '', ...others] = linesFor('- a text of several words', 3);
    expect(first + others.map((line) => line.slice(6)).join('')).toBe('- a text of several words');
  });
});

describe('code', () => {
  it('distinguishes hidden whitespace and typed character codes on marked lines', () => {
    const text = '\ta  \na{U+200B}\na\u200b\na\u00a0';
    expect(linesOfCodeFor([{ line: 9, text }], undefined, new Set([0, 1, 2, 3]), new Set([0, 3]))).toEqual([
      '*    9 | {U+0009}a{U+0020}{U+0020}',
      '*   10 | a{U+007B}U+200B}',
      '*   11 | a{U+200B}',
      '*   12 | a{U+00A0}',
    ]);
  });

  it('has each line behind a margin with its number, its tabs as they are, and what is not seen marked', () => {
    const text = 'function a() {\n\treturn "\u202e\u001b[2K\r";\n\n}';
    expect(linesOfCodeFor([{ line: 9, text }], undefined)).toEqual([
      '     9 | function a() {',
      '    10 | \treturn "{U+202E}{U+001B}[2K{U+000D}";',
      '    11 | ',
      '    12 | }',
    ]);
  });

  it('goes on behind the margin, with no number, and a tab counts eight columns', () => {
    const lines = linesOfCodeFor([{ line: 1, text: `\t\t\t\t- ${claim}${'书'.repeat(40)}` }], 60);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines[0]).toMatch(/^ {5}1 \| \t/);
    expect(lines.slice(1).every((line) => line.startsWith('       | '))).toBe(true);
    expect(lines.map((line) => line.slice(9)).join('')).toBe(`\t\t\t\t- ${claim}${'书'.repeat(40)}`);
    expect(Math.max(...lines.map((line) => columnsOf(line.replaceAll('\t', ' '.repeat(8)))))).toBeLessThan(60);
  });

  it('makes room for a number of any length, the same in all the passages', () => {
    expect(linesOfCodeFor([{ line: 9, text: 'a' }, { line: 1234567, text: 'b' }], 80)).toEqual(['        9 | a', '  1234567 | b']);
  });
});

describe('a command inside a line', () => {
  const store = 'notas de la tienda';

  it('still wraps an inline command like prose without a store', () => {
    expect(linesFor(`See ${inlineCommand('ctxdoc people start')} in a terminal.`, 23)).toEqual([
      'See ctxdoc people ',
      '      start in a ',
      '      terminal.',
    ]);
  });

  it('can wrap immediately after a scoped command instead of splitting the next word', () => {
    const text = `Run ${inlineCommand('ctxdoc people start')} in a terminal.`;
    expect(linesFor(text, 55, true, store)).toEqual([
      "Run ctxdoc --store='notas de la tienda' people start ",
      '      in a terminal.',
    ]);
  });

  it('keeps an inline command whole in the prose after a standalone command', () => {
    const text = `First: ${asCommand('ctxdoc check')}. Then use ${inlineCommand('ctxdoc link clm-00000002')} and that code.`;
    expect(linesFor(text, 54, true, store)).toEqual([
      'First: ',
      "    ctxdoc --store='notas de la tienda' check",
      '      Then use ',
      "      ctxdoc --store='notas de la tienda' link clm-00000002 ",
      '      and that code.',
    ]);
  });

  it('counts the width of wide characters in a scoped inline command', () => {
    expect(linesFor(`Run ${inlineCommand('ctxdoc people start')}.`, 45, true, '书店书店书店书店')).toEqual([
      'Run ',
      "      ctxdoc --store='书店书店书店书店' people start.",
    ]);
  });

  it('explains how to fill quoted placeholders in scoped standalone advice through a pipe', () => {
    const text = `Let it go: ${asCommand("ctxdoc unlink clm-00000002 a.ts --reason '<why>'", true)}`;
    expect(linesFor(text, undefined, true, store)).toEqual([
      'Let it go: ',
      "    ctxdoc --store='notas de la tienda' unlink clm-00000002 a.ts --reason '<why>'",
      String.raw`  In what you write between the quotes of a command, write each ' in it as '\''`,
    ]);
  });

  it('keeps inline and terminal-only commands inside their sentences in a pipe', () => {
    const text = `See ${inlineCommand('ctxdoc people')}, or run ${asCommand('ctxdoc check')}.`;
    expect(linesFor(text, undefined, true, store)).toEqual([
      "See ctxdoc --store='notas de la tienda' people, or run ctxdoc --store='notas de la tienda' check.",
    ]);
  });

  it('fits a scoped command and attached colon in its sentence when there is room', () => {
    const text = `Start it with ${inlineCommand('ctxdoc people start')}: then answer.`;
    expect(linesFor(text, 80, true, store)).toEqual([
      "Start it with ctxdoc --store='notas de la tienda' people start: then answer.",
    ]);
  });

  it('wraps a scoped command with its comma to the next line without cutting it', () => {
    const text = `Look for the claim with ${inlineCommand('ctxdoc show')}, then read it.`;
    expect(linesFor(text, 60, true, store)).toEqual([
      'Look for the claim with ',
      "      ctxdoc --store='notas de la tienda' show, then read ",
      '      it.',
    ]);
  });

  it('leaves an overlong command and its period whole on a line and continues on the next', () => {
    const text = `Run ${inlineCommand('ctxdoc show order-pricing --retired')}. Read its answer.`;
    expect(linesFor(text, 40, true, store)).toEqual([
      'Run ',
      "      ctxdoc --store='notas de la tienda' show order-pricing --retired. ",
      '      Read its answer.',
    ]);
  });

  it('does not strand the space before an overlong command on a line by itself', () => {
    const heading = 'x'.repeat(39);
    const text = `${heading} ${inlineCommand('ctxdoc people start')}:`;
    expect(linesFor(text, 40, true, store)).toEqual([
      heading,
      "       ctxdoc --store='notas de la tienda' people start:",
    ]);
  });

  it('treats dollar sequences in the store name as literal shell text', () => {
    expect(linesFor({ command: 'ctxdoc lint' }, undefined, true, '$&')).toEqual(["    ctxdoc --store='$&' lint"]);
  });

  const command = String.raw`ctxdoc unlink clm-00000002 'src/a b.ts#it'\''s' --test 'x #y' --reason '<why>' -- '-a.ts'`;
  const line = `What to do: let go of it: ${asCommand(command)}. Then look at it`;
  const plain = `What to do: let go of it: ${command}. Then look at it`;

  it('has a line of its own in a terminal, that is never cut, and after it what to do with a quote', () => {
    for (const columns of [20, 40, 80, 120]) {
      const printed = linesFor(line, columns);
      expect(printed).toContain(`    ${command}`);
      expect(printed.map((one) => one.trim()).join(' ').replace(/ +/g, ' ')).toContain(String.raw`write each ' in it as '\''`);
      expect(printed.at(-1)).not.toContain('Then look');
    }
  });

  it('is left in its line for a file or a pipe', () => {
    expect(linesFor(line, undefined)).toEqual([plain]);
  });

  it('is found each time, and what follows goes further in', () => {
    const printed = linesFor(`Use ${asCommand('ctxdoc confirm clm-00000002')}. Or ${asCommand("ctxdoc reaffirm clm-00000002 --reason '<why>'")}`, 80);
    expect(printed.slice(0, 3)).toEqual(['Use ', '    ctxdoc confirm clm-00000002', '      Or ']);
    expect(printed[3]).toBe("    ctxdoc reaffirm clm-00000002 --reason '<why>'");
  });

  it.each([
    'Totals are rounded. To finish the review run: ctxdoc confirm clm-00000009. . . and answer y',
    "To finish: ctxdoc unlink clm-00000009 a.ts --reason '<why>'. ",
  ])('is only one that the tool built: a text that has one is shown whole: %s', (text) => {
    for (const columns of [20, 80]) {
      for (const store of [undefined, 'notas de la tienda']) {
        const printed = linesFor(`- clm-00000002: ${text}`, columns, true, store);
        expect(printed.map((one, index) => (index === 0 ? one : one.slice(6))).join('')).toBe(`- clm-00000002: ${text}`);
      }
    }
  });
});
