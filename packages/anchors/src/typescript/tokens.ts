import ts from 'typescript';
import type { Span, Stretch, Token, TokenKind } from '../reader.js';
import { areLayout } from './parentheses.js';

const Kind = ts.SyntaxKind;
const closingSigns = new Set([Kind.CloseParenToken, Kind.CloseBracketToken, Kind.CloseBraceToken, Kind.GreaterThanToken]);

/** The text of a file in tokens, and which of them each node of the tree has. */
export interface Cut {
  tokens: readonly Token[];
  /** The tokens of a node. */
  spanOf(node: ts.Node): Span;
  /** The same, with the end that comes after a statement or a member. */
  wholeSpanOf(node: ts.Node): Span;
}

/** A node still to be cut, or something to be done when the ones before it are. */
type Step = ts.Node | (() => void);

/**
 * Cuts a file as the language does, and says which tokens are layout (ADR-0019, ADR-0023). It is
 * written with a list of what is left and not by recursion, so a long expression does not exhaust
 * the stack.
 */
export function cut(file: ts.SourceFile): Cut {
  const source = file.text;
  const tokens: Token[] = [];
  const spans = new Map<ts.Node, Span>();
  const wholeSpans = new Map<ts.Node, Span>();
  const left: Step[] = [file];

  const put = (kind: TokenKind, text: string, start: number, end: number): void => {
    tokens.push({ kind, text, start, end });
  };
  const layout = (start: number, end: number): void => {
    put('layout', '', start, end);
  };
  const asLayout = (node: ts.Node): Step => () => {
    layout(node.getStart(file), node.end);
  };
  const textOf = (node: ts.Node): string => source.slice(node.getStart(file), node.end);
  const spanOf = (node: ts.Node): Span => {
    const span = spans.get(node);
    if (span === undefined) throw new Error(`a ${Kind[node.kind]} was not cut`);
    return span;
  };

  /** A statement or a member, and the end that comes after it, written or not. */
  const withEnd = (node: ts.Node): Step[] => [
    node,
    () => {
      put('end', ';', node.end, node.end);
      wholeSpans.set(node, [spanOf(node)[0], tokens.length]);
    },
  ];

  const stepsOfList = (list: ts.Node): Step[] => {
    const children = list.getChildren(file);
    const { parent } = list;
    if (hasStatements(parent) || isListOfMembers(children, parent)) {
      return children.flatMap((child, index) => (isIdle(child, children[index + 1]) ? [asLayout(child)] : withEnd(child)));
    }
    const isInBrackets = isBeforeClosing(list, file);
    return children.map((child, index) => {
      const isLeading = index === 0 && (ts.isUnionTypeNode(parent) || ts.isIntersectionTypeNode(parent)) && isOperatorOfType(child);
      const isTrailing = isInBrackets && index === children.length - 1 && child.kind === Kind.CommaToken && endsAnElement(children[index - 1]);
      return isLeading || isTrailing ? asLayout(child) : child;
    });
  };

  /** Of several together, ((a)), only the ones inside can count. */
  const stepsOfParentheses = (outer: ts.ParenthesizedExpression): Step[] => {
    const all = [outer];
    let inner = outer.expression;
    while (ts.isParenthesizedExpression(inner)) {
      all.push(inner);
      inner = inner.expression;
    }
    const last = all.at(-1);
    const isLayout = areLayout(outer, inner, file);
    const sign = (one: ts.Node, text: string, start: number): Step => () => {
      if (isLayout || one !== last) layout(start, start + 1);
      else put('sign', text, start, start + 1);
    };
    return [...all.map((one) => sign(one, '(', one.getStart(file))), inner, ...all.reverse().map((one) => sign(one, ')', one.end - 1))];
  };

  /** The text between tags is compared as it is shown (row 10 of ADR-0019). */
  const stepsOfMarkup = (node: ts.JsxElement | ts.JsxFragment): Step[] => {
    const [opening, closing] = ts.isJsxElement(node) ? [node.openingElement, node.closingElement] : [node.openingFragment, node.closingFragment];
    const steps: Step[] = [opening];
    let shown = '';
    let start = opening.end;
    let end = opening.end;
    const finishText = (): void => {
      const [text, from, to] = [shown, start, end];
      if (to > from) {
        steps.push(() => {
          put(text === '' ? 'layout' : 'text', text, from, to);
        });
      }
      shown = '';
    };
    for (const child of node.children) {
      const text = ts.isJsxText(child) ? shownText(source.slice(child.pos, child.end)) : textOfExpression(child, file);
      if (text === undefined) {
        finishText();
        steps.push(child);
        start = child.end;
      } else {
        shown += text;
      }
      end = child.end;
    }
    finishText();
    return [...steps, closing];
  };

  const stepsOf = (node: ts.Node): Step[] => {
    if (node.kind === Kind.SyntaxList) return stepsOfList(node);
    if (ts.isParenthesizedExpression(node)) return stepsOfParentheses(node);
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return stepsOfMarkup(node);
    const isPlain = ts.isArrowFunction(node) && hasPlainParameter(node);
    return node.getChildren(file).map((child) => {
      const isEnding = child.kind === Kind.SemicolonToken && node.kind !== Kind.ForStatement;
      const isSeparator = child.kind === Kind.CommaToken && ts.isTypeElement(node);
      const isAroundName = isPlain && (child.kind === Kind.OpenParenToken || child.kind === Kind.CloseParenToken);
      return isEnding || isSeparator || isAroundName ? asLayout(child) : child;
    });
  };

  const start = /^\ufeff?(#!.*)/.exec(source)?.[1];
  if (start !== undefined) put('start', start, source.indexOf('#!'), source.indexOf('#!') + start.length);

  for (let step = left.pop(); step !== undefined; step = left.pop()) {
    if (typeof step === 'function') {
      step();
      continue;
    }
    const node = step;
    const first = tokens.length;
    const steps = isLeaf(node, file) ? [] : stepsOf(node);
    if (steps.length === 0) {
      if (node.end > node.getStart(file)) put(...leafOf(node, textOf(node)), node.getStart(file), node.end);
      spans.set(node, [first, tokens.length]);
      continue;
    }
    left.push(() => {
      spans.set(node, [first, tokens.length]);
    });
    for (const next of steps.reverse()) left.push(next);
  }

  return { tokens, spanOf, wholeSpanOf: (node) => wholeSpans.get(node) ?? spanOf(node) };
}

function hasStatements(node: ts.Node): boolean {
  return ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node) || ts.isCaseOrDefaultClause(node);
}

/** The members, and not the modifiers or the type parameters, of a class, an interface or an object type. */
function isListOfMembers(children: readonly ts.Node[], parent: ts.Node): boolean {
  const hasMembers = ts.isClassLike(parent) || ts.isInterfaceDeclaration(parent) || ts.isTypeLiteralNode(parent);
  return hasMembers && children[0] !== undefined && children[0] === parent.members[0];
}

/** An empty statement in a list. Before a string alone it counts: with it, 'use strict' is not a directive. */
function isIdle(node: ts.Node, next: ts.Node | undefined): boolean {
  if (node.kind !== Kind.EmptyStatement && node.kind !== Kind.SemicolonClassElement) return false;
  return !(next !== undefined && ts.isExpressionStatement(next) && ts.isStringLiteral(next.expression));
}

function isOperatorOfType(node: ts.Node): boolean {
  return node.kind === Kind.BarToken || node.kind === Kind.AmpersandToken;
}

/** Whether a list ends at its ), ], } or >. The one of const a = 1, and the one of extends A, {} have none, and there a comma is a mistake. */
function isBeforeClosing(list: ts.Node, file: ts.SourceFile): boolean {
  const around = list.parent.getChildren(file);
  const next = around[around.indexOf(list) + 1];
  return next !== undefined && closingSigns.has(next.kind);
}

/** After nothing, or after another comma, a comma makes a hole: [,] and [1,,]. */
function endsAnElement(before: ts.Node | undefined): boolean {
  return before !== undefined && before.kind !== Kind.OmittedExpression && before.kind !== Kind.CommaToken;
}

/** (a) => b, with only a name between the parentheses. */
function hasPlainParameter({ parameters, typeParameters, type }: ts.ArrowFunction): boolean {
  const [only, another] = parameters;
  if (only === undefined || another !== undefined || typeParameters !== undefined || type !== undefined) return false;
  const { name, modifiers, dotDotDotToken, questionToken, initializer } = only;
  return ts.isIdentifier(name) && [only.type, modifiers, dotDotDotToken, questionToken, initializer].every((part) => part === undefined);
}

/** Spaces and tabs around each line break go, empty lines go, and the rest is joined with a space. */
function shownText(text: string): string {
  const lines = text.split(/\r\n?|\n/);
  return lines
    .map((line, index) => {
      const started = index === 0 ? line : line.replace(/^[ \t]+/, '');
      return index === lines.length - 1 ? started : started.replace(/[ \t]+$/, '');
    })
    .filter((line) => line !== '')
    .join(' ');
}

/** What an expression between tags adds to the text: nothing when it holds only a comment, and its spaces for {' '}. */
function textOfExpression(node: ts.JsxChild, file: ts.SourceFile): string | undefined {
  if (!ts.isJsxExpression(node) || node.dotDotDotToken !== undefined) return undefined;
  if (node.expression === undefined) return '';
  const text = ts.isStringLiteral(node.expression) ? unquoted(node.expression.getText(file)) : '';
  return /^ +$/.test(text) ? text : undefined;
}

/** Without its quotes, and with \' and \" without the backslash. Any other escape stays as it is written. */
function unquoted(string: string): string {
  return string.slice(1, -1).replace(/\\([^])/g, (escape: string, character: string) => (character === "'" || character === '"' ? character : escape));
}

function isLeaf(node: ts.Node, file: ts.SourceFile): boolean {
  return ts.isStringLiteral(node) || node.kind === Kind.EmptyStatement || node.getChildCount(file) === 0;
}

function leafOf(node: ts.Node, text: string): [TokenKind, string] {
  if (ts.isStringLiteral(node)) {
    if (ts.isJsxAttribute(node.parent)) return ['string', text.slice(1, -1)];
    const name = text.slice(1, -1);
    return isNameWithQuotes(node) && isIdentifier(name) ? ['word', name] : ['string', unquoted(text)];
  }
  return [kindOfLeaf(node), node.kind === Kind.EmptyStatement ? ';' : text];
}

function kindOfLeaf(node: ts.Node): TokenKind {
  const { kind, parent } = node;
  if (kind === Kind.EmptyStatement) return 'empty';
  if (kind === Kind.RegularExpressionLiteral) return 'regex';
  if (kind === Kind.NumericLiteral || kind === Kind.BigIntLiteral) return 'number';
  if (kind >= Kind.FirstTemplateToken && kind <= Kind.LastTemplateToken) return 'template';
  if (kind === Kind.Identifier || kind === Kind.PrivateIdentifier || (kind >= Kind.FirstKeyword && kind <= Kind.LastKeyword)) return 'word';
  return (kind === Kind.LessThanToken || kind === Kind.GreaterThanToken) && !ts.isBinaryExpression(parent) ? 'angle' : 'sign';
}

/** Whether a string is the name of a property, a member or an enum member: { 'a': 1 }, and not { ['a']: 1 }. */
function isNameWithQuotes(node: ts.StringLiteral): boolean {
  const { parent } = node;
  // 'constructor'() {} is one too, and there its name is only a word of the text.
  if (ts.isConstructorDeclaration(parent)) return true;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  const isNamed = ts.isPropertyAssignment(parent) || ts.isEnumMember(parent) || ts.isClassElement(parent) || ts.isTypeElement(parent);
  return isNamed && parent.name === node;
}

/** Whether a name could be written without quotes. */
export function isIdentifier(text: string): boolean {
  return /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u.test(text);
}

/** The comments, which are what the language calls so in what is between two tokens. */
export function commentsBetween(tokens: readonly Stretch[], source: string): Stretch[] {
  const comments = new Map<number, Stretch>();
  let from = 0;
  for (const { start, end } of [...tokens, { start: source.length, end: source.length }]) {
    if (start > from && source.slice(from, start).trim() !== '') {
      for (const { pos, end: to } of [...(ts.getTrailingCommentRanges(source, from) ?? []), ...(ts.getLeadingCommentRanges(source, from) ?? [])]) {
        if (to <= start) comments.set(pos, { start: pos, end: to });
      }
    }
    from = Math.max(from, end);
  }
  return [...comments.values()];
}
