import { describe, expect, it } from 'vitest';
import { jsonOf, problemsOfNewTexts, visible, whyNotOneLine } from '../../src/index.js';

const lineBreaks = { '\n': 'U+000A', '\v': 'U+000B', '\f': 'U+000C', '\r': 'U+000D', '\u0085': 'U+0085', '\u2028': 'U+2028', '\u2029': 'U+2029' };
const controls = { '\0': 'U+0000', '\b': 'U+0008', '\u001B': 'U+001B', '\u007F': 'U+007F', '\u009B': 'U+009B' };
/** Invisible, or of the direction of reading, or with no meaning of their own. */
const accepted = {
  '\u00AD': 'U+00AD',
  '\u034F': 'U+034F',
  '\u115F': 'U+115F',
  '\u200B': 'U+200B',
  '\u200D': 'U+200D',
  '\u200E': 'U+200E',
  '\u202E': 'U+202E',
  '\u2066': 'U+2066',
  '\u2800': 'U+2800',
  '\u3164': 'U+3164',
  '\uD800': 'U+D800',
  '\uE000': 'U+E000',
  '\uFE0F': 'U+FE0F',
  '\uFEFF': 'U+FEFF',
  '\uFFFF': 'U+FFFF',
  '\u{E0041}': 'U+E0041',
  '\u{10FFFF}': 'U+10FFFF',
};
const seenAsTheyAre = [
  'El 10 % de «Dune» para la niña: ¿45 €? Sí, según José Mª Núñez — "gratis".',
  "Seán O'Brien, 李小龍, Мария, محمد",
  'jose\u0301',
  'a < b, <b>, {x}, 🎉 📚',
  'no-break\u00A0space',
];

describe('visible', () => {
  it.each(Object.entries({ ...lineBreaks, ...controls, '\t': 'U+0009', ...accepted }))('writes %j as {%s}', (character, code) => {
    expect(visible(`a${character}b${character}`)).toBe(`a{${code}}b{${code}}`);
  });

  it.each(seenAsTheyAre)('leaves %s as it is', (text) => {
    expect(visible(text)).toBe(text);
  });
});

describe('whyNotOneLine', () => {
  it.each(Object.entries(lineBreaks))('names the line break %j and its place', (character, code) => {
    expect(whyNotOneLine(`ab${character}c`)).toBe(
      `has a line break (${code}) at character 3, and must be one line with no control characters`,
    );
  });

  it.each(Object.entries(controls))('names the control character %j and its place', (character, code) => {
    expect(whyNotOneLine(`${character}ab`)).toBe(
      `has a control character (${code}) at character 1, and must be one line with no control characters`,
    );
  });

  it('names a tab, and the first of several, counting an emoji as one character', () => {
    expect(whyNotOneLine('🎉\t\n')).toBe('has a tab (U+0009) at character 2, and must be one line with no control characters');
  });

  it.each([...Object.keys(accepted), ...seenAsTheyAre])('accepts %j', (text) => {
    expect(whyNotOneLine(text)).toBeUndefined();
  });
});

describe('problemsOfNewTexts', () => {
  it('looks at every text that is given, and names its field', () => {
    const why = 'has a line break (U+000A) at character 2, and must be one line with no control characters';
    const given = {
      title: 'a\nb',
      summary: 'good',
      owners: ['good', 'a\nb'],
      sources: [{ type: 'ticket', ref: 'a\nb', note: 'a\nb' }],
      none: undefined,
      count: 3,
    };
    expect(problemsOfNewTexts(given)).toEqual([`title: ${why}`, `owners[1]: ${why}`, `sources[0].ref: ${why}`, `sources[0].note: ${why}`]);
  });
});

describe('jsonOf', () => {
  it('gives the same data, with the characters that are marked elsewhere as \\uXXXX', () => {
    const all = [...Object.keys({ ...lineBreaks, ...controls, '\t': '', ...accepted }), ...seenAsTheyAre];
    const text = jsonOf(all);
    expect(JSON.parse(text)).toEqual(all);
    expect(visible(text.replaceAll('\n', ''))).toBe(text.replaceAll('\n', ''));
    expect(jsonOf('\u009B\u202E\u{E0041}ñ')).toBe('"\\u009b\\u202e\\udb40\\udc41ñ"');
  });

  it('is written with two spaces, and leaves out what the filter does', () => {
    expect(jsonOf({ a: 1, b: { email: 'x' } }, (key, value) => (key === 'email' ? undefined : value))).toBe('{\n  "a": 1,\n  "b": {}\n}');
  });
});
