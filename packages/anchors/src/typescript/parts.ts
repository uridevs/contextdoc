import type { CodePart } from '@contextdoc/core';
import ts from 'typescript';
import type { Stretch } from '../reader.js';
import { commentsBetween } from './tokens.js';

const Kind = ts.SyntaxKind;

/** Unlike fingerprint tokens, these leaves keep their parser kinds and the markup around comments. */
export function partsOf(file: ts.SourceFile): CodePart[] {
  const leaves: Stretch[] = [];
  const parts: CodePart[] = [];
  const left: ts.Node[] = [file];
  for (let node = left.pop(); node !== undefined; node = left.pop()) {
    if (ts.isJSDoc(node)) continue; // It is one comment, not a second language inside the file.
    const children = node.getChildren(file);
    if (children.length > 0) {
      for (let index = children.length - 1; index >= 0; index--) {
        const child = children[index];
        if (child !== undefined) left.push(child);
      }
      continue;
    }
    const kind = node.kind;
    const start = ts.isJsxText(node) ? node.pos : node.getStart(file);
    const end = node.end;
    if (start >= end) continue;
    leaves.push({ start, end });
    if (kind >= Kind.FirstKeyword && kind <= Kind.LastKeyword && kind !== Kind.UndefinedKeyword) {
      parts.push({ start, end, kind: 'keyword' });
    } else if (kind === Kind.NumericLiteral || kind === Kind.BigIntLiteral) {
      parts.push({ start, end, kind: 'number' });
    } else if (kind === Kind.StringLiteral || kind === Kind.RegularExpressionLiteral ||
      (kind >= Kind.FirstTemplateToken && kind <= Kind.LastTemplateToken)) {
      const from = start + Number(kind === Kind.TemplateMiddle || kind === Kind.TemplateTail);
      const to = end - (kind === Kind.TemplateHead || kind === Kind.TemplateMiddle ? 2 : 0);
      if (from < to) parts.push({ start: from, end: to, kind: 'string' });
    }
  }
  for (const comment of commentsBetween(leaves, file.text)) parts.push({ ...comment, kind: 'comment' });
  return parts.sort((a, b) => a.start - b.start);
}
