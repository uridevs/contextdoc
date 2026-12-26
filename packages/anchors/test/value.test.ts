import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Token, TokenKind } from '../src/reader.js';
import { lostText, valueOfDeclarations, valueOfFile } from '../src/value.js';
import { fingerprintOf, resolveFileIn, resolveSignatureIn } from './repository.js';

// The text that is hashed, written here by hand from ADR-0023 and not taken from what the product
// gives. Any other reader of these languages would have to write the same.
const valueOf = (...declarations: string[]): string => `ts1:${createHash('sha256').update(declarations.join('\n'), 'utf8').digest('hex')}`;

/** word:a sign:= number:1 end is ["word","a"]["sign","="]["number","1"]["end",";"], and | is the end of a declaration. */
const text = (short: string): string =>
  short
    .split(' ')
    .map((piece) => {
      if (piece === '|') return '|';
      if (piece === 'end' || piece === 'empty') return `["${piece}",";"]`;
      const colon = piece.indexOf(':');
      return JSON.stringify([piece.slice(0, colon), piece.slice(colon + 1).replaceAll('·', ' ')]);
    })
    .join('');

describe('the text that is hashed', () => {
  it.each<[string, string, string, string, string[]]>([
    ['a constant', 'code.ts', 'export const f = 5;', 'f', ['word:f sign:= number:5 |']],
    ['a function', 'code.ts', 'export default async function f(a: Array<B>, b = `x${a}y`) { if (a);; return /a b/g }', 'f',
      ['word:async word:function word:f sign:( word:a sign:: word:Array angle:< word:B angle:> sign:, word:b sign:= template:`x${ word:a template:}y` sign:) sign:{ word:if sign:( word:a sign:) empty end word:return regex:/a·b/g end sign:} |']],
    ['overloads, one after another', 'code.ts', 'function f(a: 1): 1;\nexport function f(a) {}', 'f',
      ['word:function word:f sign:( word:a sign:: number:1 sign:) sign:: number:1 | word:function word:f sign:( word:a sign:) sign:{ sign:} |']],
    ['two kinds, sorted by their text', 'code.ts', 'type f = 1n;\nconst f = "it\'s";', 'f', ["word:f sign:= string:it's |", 'word:type word:f sign:= number:1n |']],
    ['a class', 'code.ts', '@d export class f<T> { static #a = 1\n ; get b() { return this.#a } \'c\' = "c" }', 'f',
      ['sign:@ word:d word:class word:f angle:< word:T angle:> sign:{ word:static word:#a sign:= number:1 end word:get word:b sign:( sign:) sign:{ word:return word:this sign:. word:#a end sign:} end word:c sign:= string:c end sign:} |']],
    ['object types, one with a name for each key', 'code.ts', 'type f = { a: 1, b(): 2 } | { [K in T]: X; };', 'f',
      ['word:type word:f sign:= sign:{ word:a sign:: number:1 end word:b sign:( sign:) sign:: number:2 end sign:} sign:| sign:{ sign:[ word:K word:in word:T sign:] sign:: word:X sign:} |']],
    ['a pattern', 'code.ts', 'type b = 1; const { a: b, } = c;', 'b', ['sign:{ word:a sign:: word:b sign:} sign:= word:c |', 'word:type word:b sign:= number:1 |']],
    ['a directive with an empty statement before it', 'code.js', "function f() { ;'use strict' }", 'f', ['word:function word:f sign:( sign:) sign:{ empty end string:use·strict end sign:} |']],
    ['markup', 'code.tsx', 'const f = () => (\n  <p data-a="b \\\' c">\n    Q&A {b}{" "}\n    <br />\n  </p>\n);', 'f',
      ["word:f sign:= sign:( sign:) sign:=> angle:< word:p word:data-a sign:= string:b·\\'·c angle:> text:Q&A· sign:{ word:b sign:} text:· angle:< word:br sign:/ angle:> angle:< sign:/ word:p angle:> |"]],
  ])('of %s', async (_, path, code, symbol, declarations) => {
    expect(await fingerprintOf(path, code, symbol)).toBe(valueOf(...declarations.map((one) => one.split(' | ').map(text).join('|'))));
  });

  it('of a whole file, with an end after each statement', async () => {
    const file = await resolveFileIn('code.js', '#!/usr/bin/env node\nimport a from "b"\n;[a].c();');
    const expected = 'start:#!/usr/bin/env·node word:import word:a word:from string:b end sign:[ word:a sign:] sign:. word:c sign:( sign:) end |';
    expect(file).toEqual({ ok: true, fingerprint: valueOf(text(expected)) });
    expect(await resolveFileIn('code.js', '')).toEqual({ ok: true, fingerprint: valueOf('|') });
  });

  it('of a signature: a member that is left out takes its end, and a body does not', async () => {
    const signature = await resolveSignatureIn('code.ts', 'class f { #a = 1; b(c) { d(); } static { e(); } }', 'f');
    expect(signature).toMatchObject({ ok: true, fingerprint: valueOf(text('word:class word:f sign:{ word:b sign:( word:c sign:) end sign:} |')) });
  });
});

const token = (kind: TokenKind, written: string, start = 0): Token => ({ kind, text: written, start, end: start + written.length });

describe('a value', () => {
  it('has its marks after the pieces of the text, and the rules it is given in front', () => {
    const tokens = [token('word', 'a'), token('layout', ' ', 1), token('word', 'b', 2)];
    const reading = { tokens, comments: [], find: () => ({ found: false as const, isThere: false }), findTest: () => undefined };
    expect(valueOfFile('ts1', reading, { leftOut: [[2, 3]], marks: ['only'] })).toBe(valueOf('["word","a"]["mark","only"]|'));
    expect(valueOfDeclarations('xx9', reading, [{ kind: 'function', line: 1, spans: [[0, 1], [2, 3]] }])).toBe(valueOf('["word","a"]["word","b"]|').replace('ts1', 'xx9'));
  });
});

describe('text that a reader loses', () => {
  const source = 'let a; // b\nc';
  const all = [token('word', 'let'), token('word', 'a', 4), token('layout', ';', 5), token('end', '', 6), token('word', 'c', 12)];
  const comments = [{ start: 7, end: 11 }];

  it('is none when each character is in a token, in a comment or is white space', () => {
    expect(lostText(source, { tokens: all, comments })).toBeUndefined();
  });

  it.each([
    ['a word', all.filter(({ start }) => start !== 4), comments, 4],
    ['what is said to be layout, when nobody says it', all.filter(({ start }) => start !== 5), comments, 5],
    ['the last word', all.slice(0, -1), comments, 12],
    ['a comment', all, [], 7],
    ['a word read twice', [...all, token('word', 'a', 4)], comments, 4],
    ['a word inside a comment', [...all, token('word', 'b', 10)], comments, 10],
  ])('is found: %s', (_, tokens, found, at) => {
    expect(lostText(source, { tokens, comments: found })).toBe(at);
  });
});
