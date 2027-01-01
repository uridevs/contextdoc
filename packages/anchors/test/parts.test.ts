import { afterEach, expect, it, vi } from 'vitest';
import { anchoringOf } from '../src/index.js';
import type { Reading } from '../src/reader.js';
import { typescript } from '../src/typescript/index.js';

afterEach(() => vi.restoreAllMocks());

it('describes the syntax of a whole file without mistaking markup, regex or template text for comments', async () => {
  const path = 'example.tsx';
  const source = [
    '/** docs',
    ' * across lines */',
    'const pattern = /["\x27]\\/\\//;',
    'const example = `first',
    'second ${42} third',
    'fourth`;',
    "export const View = <div>it's // text{/* real */}{true}{undefined}</div>;",
  ].join('\n');
  const found = await anchoringOf(path, Buffer.from(source)).textOf(path);
  expect(found.ok).toBe(true);
  if (!found.ok) return;
  expect(found.passages.map(({ text, line, parts }) => ({
    line,
    parts: parts?.map(({ start, end, kind }) => [kind, text.slice(start, end)]),
  }))).toEqual([{ line: 1, parts: [
    ['comment', '/** docs\n * across lines */'],
    ['keyword', 'const'], ['string', '/["\x27]\\/\\//'],
    ['keyword', 'const'], ['string', '`first\nsecond '], ['number', '42'], ['string', ' third\nfourth`'],
    ['keyword', 'export'], ['keyword', 'const'], ['comment', '/* real */'], ['keyword', 'true'],
  ] }]);
});

it('keeps neighbouring expressions coloured when a template has no text between them', async () => {
  const path = 'example.ts';
  const text = 'const tag = `${1}${2}`;';
  expect(await anchoringOf(path, Buffer.from(text)).textOf(path)).toEqual({ ok: true, passages: [{
    line: 1, text,
    parts: [
      { start: 0, end: 5, kind: 'keyword' }, { start: 12, end: 13, kind: 'string' },
      { start: 15, end: 16, kind: 'number' }, { start: 19, end: 20, kind: 'number' },
      { start: 21, end: 22, kind: 'string' },
    ],
  }] });
});

it('clips a multiline comment at the edge of a named piece, in the old file too', async () => {
  const path = 'example.ts';
  const source = 'const all = `one\n${(function () {\n  const keep = 1;\n  return keep;\n})()} two\nthree`; /* four\nfive */\nexport const part = `six\nseven`; /* eight\nnine */';
  const reader = anchoringOf(path, Buffer.from(source));
  const found = await reader.textOf(path, 'part');
  expect(found).toEqual({ ok: true, passages: [{
    line: 8, text: 'export const part = `six\nseven`; /* eight',
    parts: [
      { start: 0, end: 6, kind: 'keyword' }, { start: 7, end: 12, kind: 'keyword' },
      { start: 20, end: 31, kind: 'string' }, { start: 33, end: 41, kind: 'comment' },
    ],
  }] });
  expect(await reader.textOf(path, 'part')).toEqual(found);
});

it('clips a multiline template when only its first line belongs to the shown piece', async () => {
  const path = 'example.ts';
  const source = 'export const one = 1, two = `first\nsecond`;';
  expect(await anchoringOf(path, Buffer.from(source)).textOf(path, 'one')).toEqual({ ok: true, passages: [{
    line: 1, text: 'export const one = 1, two = `first',
    parts: [
      { start: 0, end: 6, kind: 'keyword' }, { start: 7, end: 12, kind: 'keyword' },
      { start: 19, end: 20, kind: 'number' }, { start: 28, end: 34, kind: 'string' },
    ],
  }] });
});

it.each<{ label: string; parts: Reading['parts'] }>([
  { label: 'missing', parts: undefined },
  { label: 'throwing', parts: () => { throw new Error('colour failed'); } },
  { label: 'backwards', parts: () => [{ start: 9, end: 10, kind: 'number' }, { start: 0, end: 5, kind: 'keyword' }] },
  { label: 'overlapping', parts: () => [{ start: 0, end: 5, kind: 'keyword' }, { start: 4, end: 6, kind: 'comment' }] },
  { label: 'past the end', parts: () => [{ start: 0, end: 99, kind: 'keyword' }] },
])('keeps the original passage when ranges are $label', async ({ parts }) => {
  const actual = await typescript.load();
  const projectParts = vi.fn(parts);
  vi.spyOn(typescript, 'load').mockResolvedValue({
    read(name, source) {
      const read = actual.read(name, source);
      if ('error' in read) return read;
      const rest: Reading = { tokens: read.tokens, comments: read.comments, find: (name) => read.find(name), findTest: (title) => read.findTest(title) };
      return parts === undefined ? rest : { ...rest, parts: projectParts };
    },
  });
  const path = 'part.ts';
  const reader = anchoringOf(path, Buffer.from('export const total = 1;'));
  expect(await reader.resolveFile(path)).toMatchObject({ ok: true });
  expect(projectParts).not.toHaveBeenCalled();
  expect(await reader.textOf(path)).toEqual({ ok: true, passages: [{ line: 1, text: 'export const total = 1;' }] });
  expect(projectParts).toHaveBeenCalledTimes(parts === undefined ? 0 : 1);
});
