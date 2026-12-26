import ts from 'typescript';
import type { Inside, Span } from '../reader.js';
import { declaredBy, hasModifier, isFunctionValue, withoutParentheses, type DeclaredNode } from './names.js';
import { lineOf } from './parse.js';
import type { Cut } from './tokens.js';

/**
 * What ADR-0022 leaves out of a signature: the bodies, and the members of a class that are not seen
 * from outside. Everything else counts. Leaving out one thing more or one less is a new version of
 * the rules.
 */
export function insideOf(declarations: readonly DeclaredNode[], file: ts.SourceFile, cut: Cut): Inside {
  const leftOut: Span[] = [];
  const lines = new Set<number>();

  const leaveOutBody = (node: ts.Node, isOverloaded: boolean): void => {
    const holder = functionIn(node);
    if (holder?.body === undefined) return;
    leftOut.push(cut.spanOf(holder.body));
    if (!isOverloaded && !saysWhatItReturns(node, holder)) lines.add(lineOf(file, nameOf(node) ?? node));
  };
  const leaveOutMembers = (members: ts.NodeArray<ts.ClassElement>): void => {
    const keyOf = (member: ts.ClassElement): string => {
      const [declared] = declaredBy(member, file, cut);
      return declared === undefined ? '' : `${declared.kind} ${declared.name}`;
    };
    const overloaded = new Set(members.filter(isWithoutBody).map(keyOf));
    for (const member of members) {
      if (ts.isClassStaticBlockDeclaration(member) || isPrivate(member)) leftOut.push(cut.wholeSpanOf(member));
      else leaveOutBody(member, overloaded.has(keyOf(member)));
    }
  };

  const overloadedKinds = new Set(declarations.filter(({ node }) => isWithoutBody(node)).map(({ kind }) => kind));
  for (const { node, kind } of declarations) {
    const holder = isVariable(node) ? withoutParentheses(node.initializer) : node;
    if (holder !== undefined && ts.isClassLike(holder)) leaveOutMembers(holder.members);
    else leaveOutBody(node, overloadedKinds.has(kind));
  }
  return { leftOut, returnsNotWritten: [...lines].sort((a, b) => a - b) };
}

type WithBody = ts.FunctionDeclaration | ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration | ts.ArrowFunction | ts.FunctionExpression;

/** The function that a declaration or a member is, or the one that it holds. */
function functionIn(node: ts.Node): WithBody | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isAccessor(node) || ts.isConstructorDeclaration(node)) return node;
  const value = isVariable(node) || ts.isPropertyDeclaration(node) ? withoutParentheses(node.initializer) : undefined;
  return isFunctionValue(value) ? value : undefined;
}

/** A variable with a name of its own: const { a } = b has only a pattern. */
function isVariable(node: ts.Node): node is ts.VariableDeclaration {
  return ts.isVariableDeclaration(node) && ts.isIdentifier(node.name);
}

/** One of the headers that are written before the one with the body. */
function isWithoutBody(node: ts.Node): boolean {
  return ts.isFunctionLike(node) && !('body' in node && node.body !== undefined);
}

function saysWhatItReturns(node: ts.Node, holder: WithBody): boolean {
  if (holder.type !== undefined || ts.isConstructorDeclaration(node) || ts.isSetAccessor(node)) return true;
  // const f: Handler = () => {}
  return holder !== node && (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.type !== undefined;
}

function nameOf(node: ts.Node): ts.Node | undefined {
  return ts.isFunctionDeclaration(node) || ts.isClassElement(node) || ts.isVariableDeclaration(node) ? node.name : undefined;
}

/** With #, or with the word private. A private constructor is seen: nobody else can make one. */
function isPrivate(member: ts.ClassElement): boolean {
  if (member.name !== undefined && ts.isPrivateIdentifier(member.name)) return true;
  return !ts.isConstructorDeclaration(member) && ts.canHaveModifiers(member) && hasModifier(member, ts.SyntaxKind.PrivateKeyword);
}
