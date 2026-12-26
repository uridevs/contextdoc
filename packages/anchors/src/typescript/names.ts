import ts from 'typescript';
import type { Declaration, NameSearch, Span } from '../reader.js';
import { lineOf } from './parse.js';
import { insideOf } from './signature.js';
import { isIdentifier, type Cut } from './tokens.js';

const Kind = ts.SyntaxKind;

/** A declaration and the node that writes it. */
export interface DeclaredNode extends Declaration {
  name: string;
  node: ts.Node;
  /** Whether a target can name it on its own. If not, it still comes with another one of that name. */
  nameable: 'yes' | 'when exported' | 'no';
}

export interface TopDeclaration extends DeclaredNode {
  /** What has its members, for a class or an interface. */
  owner?: ts.ClassLikeDeclaration | ts.InterfaceDeclaration;
}

/** Finds "name", among what the file declares, or "Owner.member" (ADR-0019, ADR-0023). */
export function findName(declarations: readonly TopDeclaration[], file: ts.SourceFile, cut: Cut, symbol: string): NameSearch {
  const dot = symbol.indexOf('.');
  if (dot >= 0) {
    const wanted = symbol.slice(dot + 1);
    const owners = declarations.filter(({ name }) => name === symbol.slice(0, dot));
    const all = owners.flatMap(({ owner }) => (owner === undefined ? [] : membersOf(owner, file, cut)));
    // ['add'] names add too, and brings with it every member of that name, however each one is written.
    const names = new Set(all.filter(({ name, node }) => name === wanted || isWrittenAs(node, wanted, file, cut)).map(({ name }) => name));
    const members = all.filter(({ name }) => names.has(name));
    if (members.some(({ nameable }) => nameable === 'yes')) return foundIn(members, file, cut);
    return { found: false, isThere: members.length > 0 || owners.some(({ owner }) => owner === undefined) };
  }

  // One that can be named brings the others with it, a constant that is not exported too.
  const named = declarations.filter(({ name }) => name === symbol);
  if (named.some(({ nameable }) => nameable === 'yes')) return foundIn(named, file, cut);
  if (!named.some(({ nameable }) => nameable === 'when exported')) return { found: false, isThere: named.length > 0 };
  const exported = exportedNames(file);
  if (exported.byName.has(symbol)) return foundIn(named, file, cut);
  return {
    found: false,
    isThere: true,
    because: exported.inAnotherWay.has(symbol)
      ? `is a constant exported in a way that cannot be read yet: use "export const", "export { ${symbol} }" or "export default ${symbol}"`
      : 'is a constant that is not exported: only an exported one can be named',
  };
}

function foundIn(declarations: readonly DeclaredNode[], file: ts.SourceFile, cut: Cut): NameSearch {
  return { found: true, declarations, inside: () => insideOf(declarations, file, cut) };
}

/** Everything that belongs to the file, in its order: also a var in a block, which the language takes out of it. */
export function topDeclarations(file: ts.SourceFile, cut: Cut): TopDeclaration[] {
  const all: TopDeclaration[] = [];
  const add = (name: ts.Identifier, kind: string, node: ts.Node, nameable: DeclaredNode['nameable'], owner?: TopDeclaration['owner']): void => {
    all.push({ name: name.text, kind, line: lineOf(file, name), node, nameable, spans: spansOf(node, cut), ...(owner === undefined ? {} : { owner }) });
  };

  const addVariables = (list: ts.VariableDeclarationList, isInFile: boolean): void => {
    const scope = scopeOf(list);
    // const, using and await using.
    const isFixed = scope !== ts.NodeFlags.None && scope !== ts.NodeFlags.Let;
    const kind = isFixed ? 'constant' : 'variable';
    for (const node of list.declarations) {
      const value = withoutParentheses(node.initializer);
      if (!ts.isIdentifier(node.name)) {
        // One that comes out of a pattern takes all of it, and its value.
        for (const name of namesIn(node.name)) add(name, kind, node, 'no');
      } else if (isInFile && isFunctionValue(value)) {
        add(node.name, 'function', node, 'yes');
      } else if (isInFile && value !== undefined && ts.isClassExpression(value)) {
        add(node.name, 'class', node, 'yes', value);
      } else {
        add(node.name, kind, node, isFixed && isInFile ? 'when exported' : 'no');
      }
    }
  };

  /**
   * A var in a block, a loop or a condition belongs to the file. So does a function, in a script that is not strict:
   * in any other file, taking it is only a warning too many.
   */
  const addFromInside = (node: ts.Node): void => {
    if (ts.isExpression(node)) return;
    if (ts.isFunctionDeclaration(node) && node.name !== undefined && node.asteriskToken === undefined && !hasModifier(node, Kind.AsyncKeyword)) {
      add(node.name, 'function', node, 'no');
    }
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isModuleDeclaration(node)) return;
    if (ts.isVariableDeclarationList(node)) {
      if (scopeOf(node) === ts.NodeFlags.None) addVariables(node, false);
      return;
    }
    ts.forEachChild(node, addFromInside);
  };

  for (const statement of file.statements) {
    let labelled: ts.Statement = statement;
    while (ts.isLabeledStatement(labelled)) labelled = labelled.statement;

    if (ts.isVariableStatement(statement)) addVariables(statement.declarationList, true);
    else if (ts.isFunctionDeclaration(labelled)) {
      if (labelled.name !== undefined) add(labelled.name, 'function', labelled, 'yes');
    } else if (ts.isClassDeclaration(statement)) {
      if (statement.name !== undefined) add(statement.name, 'class', statement, 'yes', statement);
    } else if (ts.isInterfaceDeclaration(statement)) add(statement.name, 'type', statement, 'yes', statement);
    else if (ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement)) add(statement.name, 'type', statement, 'yes');
    else if (ts.isModuleDeclaration(statement)) {
      // Not declare module "a", nor declare global.
      if (ts.isIdentifier(statement.name) && (statement.flags & ts.NodeFlags.GlobalAugmentation) === 0) add(statement.name, 'namespace', statement, 'no');
    } else if (ts.isImportEqualsDeclaration(statement)) {
      if (!ts.isExternalModuleReference(statement.moduleReference)) add(statement.name, 'alias', statement, 'no');
    } else addFromInside(statement);
  }
  return all;
}

const writtenAround = new Set([Kind.ExportKeyword, Kind.DefaultKeyword, Kind.DeclareKeyword]);

/** The tokens of a declaration without export, default and declare, which are not part of it. */
function spansOf(node: ts.Node, cut: Cut): Span[] {
  const [from, to] = cut.spanOf(node);
  const modifiers = (ts.canHaveModifiers(node) && !ts.isParameter(node) && ts.getModifiers(node)) || [];
  const spans: Span[] = [];
  let start = from;
  for (const modifier of modifiers.filter(({ kind }) => writtenAround.has(kind))) {
    const [index, next] = cut.spanOf(modifier);
    if (index > start) spans.push([start, index]);
    start = next;
  }
  return [...spans, [start, to]];
}

/** The names that a pattern gives: { a, b: [c = 1], ...d }. */
function namesIn(name: ts.BindingName): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : namesIn(element.name)));
}

/** The members of a class or an interface that have a name. */
export function membersOf(owner: NonNullable<TopDeclaration['owner']>, file: ts.SourceFile, cut: Cut): DeclaredNode[] {
  return owner.members.flatMap((member) => declaredBy(member, file, cut));
}

export function declaredBy(member: ts.ClassElement | ts.TypeElement, file: ts.SourceFile, cut: Cut): DeclaredNode[] {
  if (ts.isConstructorDeclaration(member)) {
    const fields = member.parameters.flatMap((node): DeclaredNode[] =>
      ts.isParameterPropertyDeclaration(node, member) && ts.isIdentifier(node.name)
        ? [{ name: node.name.text, kind: 'field', line: lineOf(file, node.name), node, nameable: 'no', spans: spansOf(node, cut) }]
        : [],
    );
    return [{ name: 'constructor', kind: 'method', line: lineOf(file, member), node: member, nameable: 'yes', spans: spansOf(member, cut) }, ...fields];
  }
  if (member.name === undefined) return [];
  const kind = kindOfMember(member);
  return [
    {
      name: nameOfMember(member.name, file, cut),
      kind: ts.canHaveModifiers(member) && hasModifier(member, Kind.StaticKeyword) ? `static ${kind}` : kind,
      line: lineOf(file, member.name),
      node: member,
      nameable: kind === 'field' ? 'no' : 'yes',
      spans: spansOf(member, cut),
    },
  ];
}

function kindOfMember(member: ts.ClassElement | ts.TypeElement): 'getter' | 'setter' | 'field' | 'method' {
  if (ts.isGetAccessor(member)) return 'getter';
  if (ts.isSetAccessor(member)) return 'setter';
  if (ts.isPropertySignature(member)) return 'field';
  return ts.isPropertyDeclaration(member) && !isFunctionValue(withoutParentheses(member.initializer)) ? 'field' : 'method';
}

/**
 * 'add' and ['add'] are add. Any other name in brackets is its text without comments or the white
 * space between its parts: [Symbol.iterator]. What is inside a string stays: ['a b'].
 */
function nameOfMember(name: ts.PropertyName, file: ts.SourceFile, cut: Cut): string {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  const written = ts.isComputedPropertyName(name) ? name.expression : name;
  if (ts.isStringLiteralLike(written) && isIdentifier(written.text)) return written.text;
  if (!ts.isComputedPropertyName(name)) return name.getText(file);
  return partsOf(name, file, cut).join('');
}

/** What a name is written with, without comments or the white space between one part and the next. */
function partsOf(name: ts.PropertyName, file: ts.SourceFile, cut: Cut): string[] {
  return cut.tokens.slice(...cut.spanOf(name)).map(({ start, end }) => file.text.slice(start, end));
}

/** Whether a text is the name in brackets of a member, with any white space between its parts. */
function isWrittenAs(member: ts.Node, text: string, file: ts.SourceFile, cut: Cut): boolean {
  const name = ts.isClassElement(member) || ts.isTypeElement(member) ? member.name : undefined;
  if (name === undefined || !ts.isComputedPropertyName(name)) return false;
  let rest = text.trim();
  for (const part of partsOf(name, file, cut)) {
    if (!rest.startsWith(part)) return false;
    rest = rest.slice(part.length).trimStart();
  }
  return rest === '';
}

export function hasModifier(node: ts.HasModifiers, kind: ts.SyntaxKind): boolean {
  return ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) === true;
}

/** None for var, and Let, Const, Using or AwaitUsing. */
export function scopeOf({ flags }: ts.VariableDeclarationList): ts.NodeFlags {
  return flags & ts.NodeFlags.BlockScoped;
}

export function isFunctionValue(node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression {
  return node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
}

export function withoutParentheses(node: ts.Expression | undefined): ts.Expression | undefined {
  let inner = node;
  while (inner !== undefined && ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

/**
 * The names this file exports of its own. By name: declared with export, listed in export { }, or
 * the default. In another way: export = name, or the default inside an expression, as in
 * export default name satisfies Type.
 */
function exportedNames(file: ts.SourceFile): { byName: Set<string>; inAnotherWay: Set<string> } {
  const byName = new Set<string>();
  const inAnotherWay = new Set<string>();
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement) && hasModifier(statement, Kind.ExportKeyword)) {
      statement.declarationList.declarations.flatMap(({ name }) => namesIn(name)).forEach(({ text }) => byName.add(text));
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier === undefined) {
      const list = statement.exportClause;
      if (list !== undefined && ts.isNamedExports(list)) list.elements.forEach(({ propertyName, name }) => byName.add((propertyName ?? name).text));
    } else if (ts.isExportAssignment(statement)) {
      const { expression } = statement;
      if (statement.isExportEquals !== true && ts.isIdentifier(expression)) byName.add(expression.text);
      const inner = withoutType(expression);
      if (ts.isIdentifier(inner)) inAnotherWay.add(inner.text);
    }
  }
  return { byName, inAnotherWay };
}

/** The f of f satisfies T, f as const, <T>f, f! and (f). */
function withoutType(expression: ts.Expression): ts.Expression {
  let inner = expression;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isNonNullExpression(inner) ||
    ts.isTypeAssertionExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}
