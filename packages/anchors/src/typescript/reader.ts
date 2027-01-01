import type ts from 'typescript';
import type { Reader, Token, Unreadable } from '../reader.js';
import { findName, topDeclarations, type TopDeclaration } from './names.js';
import { lineAt, parse } from './parse.js';
import { partsOf } from './parts.js';
import { findTest } from './tests.js';
import { commentsBetween, cut } from './tokens.js';

/** The reader of TypeScript, TSX and JavaScript, on the compiler of TypeScript (ADR-0023). */
export const reader: Reader = {
  read(fileName, source) {
    const file = parse(fileName, source);
    if ('error' in file) return file;
    const pieces = cut(file);
    const { tokens } = pieces;
    let declarations: readonly TopDeclaration[] | undefined;
    let parts: ReturnType<typeof partsOf> | undefined;
    return (
      oldComment(file, tokens) ?? {
        tokens,
        comments: commentsBetween(tokens, source),
        parts: () => (parts ??= partsOf(file)),
        find: (symbol) => findName((declarations ??= topDeclarations(file, pieces)), file, pieces, symbol),
        findTest: (title) => findTest(file, pieces, title),
      }
    );
  },
};

/**
 * In an old script <!-- starts a comment, and the compiler reads it as three signs. The file does
 * not say whether it is one, so it is refused in all of them.
 */
function oldComment(file: ts.SourceFile, tokens: readonly Token[]): Unreadable | undefined {
  const found = tokens.find(
    ({ kind, start, end }, index) =>
      (kind === 'sign' || kind === 'angle') && end === start + 1 && tokens[index + 1]?.start === end && file.text.startsWith('<!--', start),
  );
  if (found === undefined) return undefined;
  return { error: { line: lineAt(file, found.start), words: '"<!--" starts a comment in an old script and nowhere else: write a space after the "<"' } };
}
