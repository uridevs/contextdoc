import { createHash } from 'node:crypto';
import type { AnchorPiece } from '@contextdoc/core';
import type { Declaration, Reading, Span, Stretch, Token } from './reader.js';

// The text that is hashed, the same for every language (ADR-0023). A value is stored with each
// claim, so changing anything here is a new version of the rules of every language.

/** What the text that is left out does to the rest: an only that is left out stops the tied test. */
export type Mark = 'only';

interface Without {
  leftOut?: readonly Span[];
  marks?: readonly Mark[];
}

/** The value of a name: one text for each kind of declaration, sorted, so that their order does not count. */
export function valueOfDeclarations(rules: string, { tokens }: Reading, declarations: readonly Declaration[], without: Without = {}): string {
  const kinds = new Map<string, string>();
  for (const { kind, spans } of declarations) {
    kinds.set(kind, (kinds.get(kind) ?? '') + textOf(tokens, spans, without));
  }
  return hashOf(rules, [...kinds.values()].sort().join('\n'));
}

/** The value of all of a file, or of what is left of it. */
export function valueOfFile(rules: string, { tokens }: Reading, without: Without = {}): string {
  return hashOf(rules, textOf(tokens, [[0, tokens.length]], without));
}

/** The declarations of one kind are one piece: overloads, or an interface declared twice (ADR-0019). */
export function piecesOf(declarations: readonly Declaration[]): AnchorPiece[] {
  const pieces = new Map<string, AnchorPiece>();
  for (const { kind, line } of declarations) {
    if (!pieces.has(kind)) pieces.set(kind, { kind, line });
  }
  return [...pieces.values()];
}

function textOf(tokens: readonly Token[], spans: readonly Span[], { leftOut = [], marks = [] }: Without): string {
  const out = new Set<number>();
  for (const [from, to] of leftOut) {
    for (let index = from; index < to; index += 1) out.add(index);
  }
  let text = '';
  for (const [from, to] of spans) {
    for (let index = from; index < to; index += 1) {
      const token = tokens[index];
      if (token !== undefined && token.kind !== 'layout' && !out.has(index)) text += JSON.stringify([token.kind, token.text]);
    }
  }
  return `${text}${marks.map((mark) => JSON.stringify(['mark', mark])).join('')}|`;
}

function hashOf(rules: string, text: string): string {
  return `${rules}:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/**
 * Where there is text that is in no token and in no comment, or in two of them. White space apart,
 * every character has to be in one: what a reader loses, nobody is told of when it changes.
 */
export function lostText(source: string, { tokens, comments }: Pick<Reading, 'tokens' | 'comments'>): number | undefined {
  const written: Stretch[] = [...tokens, ...comments].filter(({ start, end }) => end > start);
  written.sort((a, b) => a.start - b.start);
  let at = 0;
  for (const { start, end } of [...written, { start: source.length, end: source.length }]) {
    const between = source.slice(at, start);
    if (start < at) return start;
    if (between.trim() !== '') return at + between.search(/\S/);
    at = end;
  }
  return undefined;
}
