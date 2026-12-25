import type { AnchorPiece } from '@contextdoc/core';
import type { Node } from 'web-tree-sitter';

// What each node type declares. The TypeScript, TSX and JavaScript grammars share the names.
const kindOfDeclaration: Readonly<Record<string, string>> = {
  function_declaration: 'function',
  generator_function_declaration: 'function',
  function_signature: 'function',
  class_declaration: 'class',
  abstract_class_declaration: 'class',
  interface_declaration: 'type',
  type_alias_declaration: 'type',
  enum_declaration: 'type',
  internal_module: 'namespace',
  module: 'namespace',
};
const variableDeclarations = new Set(['lexical_declaration', 'variable_declaration']);
const methodDeclarations = new Set(['method_definition', 'method_signature', 'abstract_method_signature']);
export const fieldDeclarations = new Set(['public_field_definition', 'field_definition', 'property_signature']);
const functionValues = new Set(['arrow_function', 'function_expression', 'generator_function']);

/** One of the things a name stands for, with every node that declares it, in the order of the file. */
export interface Piece extends AnchorPiece {
  nodes: Node[];
}

export type SymbolSearch =
  | { found: true; pieces: Piece[] }
  /** Whether there is a constant with that name that cannot be used, and why. */
  | { found: false; constant?: 'not exported' | 'exported in another way' };

interface Declaration extends Piece {
  name: string;
  /** Whether a target can name it on its own. If not, it still comes with another one of that name. */
  nameable: 'yes' | 'when exported' | 'no';
}

interface TopDeclaration extends Declaration {
  /** Where its members are, for a class or an interface. */
  body: Node | null;
}

/** Finds "name", declared at the top of the file, or "Owner.method". */
export function findSymbol(program: Node, symbol: string): SymbolSearch {
  const declarations = declarationsOf(program);
  const dot = symbol.indexOf('.');
  if (dot >= 0) {
    const members = declarations
      .filter((declaration) => declaration.name === symbol.slice(0, dot))
      .flatMap((declaration) => membersOf(declaration.body))
      .filter((member) => member.name === symbol.slice(dot + 1));
    return members.some((member) => member.nameable === 'yes') ? { found: true, pieces: piecesOf(members) } : { found: false };
  }
  const named = declarations.filter((declaration) => declaration.name === symbol);
  const exported = exportedNames(program);
  const isUsable = ({ nameable }: Declaration): boolean =>
    nameable === 'yes' || (nameable === 'when exported' && exported.byName.has(symbol));
  // One that can be named brings the others with it (ADR-0019), a constant that is not exported too.
  if (named.some(isUsable)) return { found: true, pieces: piecesOf(named) };
  if (!named.some(({ nameable }) => nameable === 'when exported')) return { found: false };
  return { found: false, constant: exported.inAnotherWay.has(symbol) ? 'exported in another way' : 'not exported' };
}

/** Declarations of one kind are parts of the same thing: overloads, or an interface declared twice. */
function piecesOf(declarations: readonly Declaration[]): Piece[] {
  const pieces = new Map<string, Piece>();
  for (const { kind, line, nodes } of declarations) {
    const piece = pieces.get(kind);
    if (piece === undefined) {
      pieces.set(kind, { kind, line, nodes: [...nodes] });
    } else {
      piece.nodes.push(...nodes);
    }
  }
  return [...pieces.values()];
}

function declarationsOf(program: Node): TopDeclaration[] {
  return program.namedChildren.flatMap((statement) => {
    const node = declared(statement);
    if (variableDeclarations.has(node.type)) return variablesOf(node);
    const name = node.childForFieldName('name');
    const kind = kindOfDeclaration[node.type];
    if (name === null || kind === undefined) return [];
    // The decorators of an exported class hang from the export, not from the class.
    const decorators = statement.namedChildren.filter((child) => child.type === 'decorator' && node !== statement);
    return [
      {
        name: name.text,
        kind,
        line: lineOf(name),
        nodes: [...decorators, node],
        nameable: kind === 'namespace' ? 'no' : 'yes',
        body: kind === 'namespace' ? null : node.childForFieldName('body'),
      },
    ];
  });
}

/** What a statement declares, without the "export" or the "declare" around it. */
function declared(statement: Node): Node {
  if (statement.type === 'export_statement') {
    const inner = statement.childForFieldName('declaration') ?? statement.childForFieldName('value');
    return inner === null ? statement : declared(inner);
  }
  if (statement.type === 'ambient_declaration') {
    return statement.namedChildren.find((child) => child.type !== 'comment') ?? statement;
  }
  // After another statement, the grammar reads a namespace without "export" as an expression.
  if (statement.type === 'expression_statement') {
    return statement.namedChildren.find((child) => child.type === 'internal_module') ?? statement;
  }
  return statement;
}

// A variable that holds a function is a function, and one that holds a class is a class. Any other
// is a constant, when it cannot be given another value.
function variablesOf(declaration: Node): TopDeclaration[] {
  const fixed = declaration.childForFieldName('kind')?.text === 'const';
  const kindOfValue = fixed ? 'constant' : 'variable';
  return declaration.namedChildren.flatMap((node): TopDeclaration[] => {
    const name = node.type === 'variable_declarator' ? node.childForFieldName('name') : null;
    if (name === null) return [];
    if (name.type !== 'identifier') {
      return namesIn(name).map((part) => ({
        name: part.text, kind: kindOfValue, line: lineOf(part), nodes: [node], nameable: 'no', body: null,
      }));
    }
    const value = node.childForFieldName('value');
    const found = { name: name.text, line: lineOf(name), nodes: [node] };
    if (value !== null && functionValues.has(value.type)) return [{ ...found, kind: 'function', nameable: 'yes', body: null }];
    const body = value?.type === 'class' ? value.childForFieldName('body') : null;
    if (body !== null) return [{ ...found, kind: 'class', nameable: 'yes', body }];
    return [{ ...found, kind: kindOfValue, nameable: fixed ? 'when exported' : 'no', body: null }];
  });
}

/** The names that a pattern gives: { a, b: [c = 1], ...d }. */
function namesIn(pattern: Node): Node[] {
  switch (pattern.type) {
    case 'identifier':
    case 'shorthand_property_identifier_pattern':
      return [pattern];
    case 'object_pattern':
    case 'array_pattern':
    case 'rest_pattern':
      return pattern.namedChildren.flatMap(namesIn);
    case 'pair_pattern':
    case 'assignment_pattern':
    case 'object_assignment_pattern': {
      const target = pattern.childForFieldName('value') ?? pattern.childForFieldName('left');
      return target === null ? [] : namesIn(target);
    }
    default:
      return [];
  }
}

function membersOf(body: Node | null): Declaration[] {
  const members: Declaration[] = [];
  // The TypeScript grammar puts the decorators of a method before it, as its siblings.
  let decorators: Node[] = [];
  for (const member of body?.namedChildren ?? []) {
    if (member.type === 'comment') continue;
    if (member.type === 'decorator') {
      decorators.push(member);
      continue;
    }
    const name = nameOfMember(member);
    const kind = kindOfMember(member);
    if (name !== null && kind !== undefined) {
      members.push({
        name: (name.type === 'string' ? identifierIn(name) : undefined) ?? name.text,
        kind: member.children.some((child) => child.type === 'static') ? `static ${kind}` : kind,
        line: lineOf(name),
        nodes: [...decorators, member],
        nameable: kind === 'field' ? 'no' : 'yes',
      });
    }
    decorators = [];
  }
  return members;
}

/** The JavaScript grammar calls the name of a field "property". */
export function nameOfMember(member: Node): Node | null {
  return member.childForFieldName('name') ?? member.childForFieldName('property');
}

function kindOfMember(member: Node): string | undefined {
  if (methodDeclarations.has(member.type)) {
    const accessor = member.children.find((child) => child.type === 'get' || child.type === 'set');
    return accessor === undefined ? 'method' : `${accessor.type}ter`;
  }
  if (!fieldDeclarations.has(member.type)) return undefined;
  const value = member.childForFieldName('value');
  return value !== null && functionValues.has(value.type) ? 'method' : 'field';
}

/** The name in 'name', when it could be written without the quotes. */
export function identifierIn(string: Node): string | undefined {
  const text = string.text.slice(1, -1);
  return /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u.test(text) ? text : undefined;
}

function lineOf(node: Node): number {
  return node.startPosition.row + 1;
}

/**
 * The names this file exports of its own. By name: declared with export, listed in export { }, or
 * the default. In another way: export = name, or the default inside an expression, as in
 * export default name satisfies Type.
 */
function exportedNames(program: Node): { byName: Set<string>; inAnotherWay: Set<string> } {
  const byName = new Set<string>();
  const inAnotherWay = new Set<string>();
  for (const statement of program.namedChildren) {
    if (statement.type !== 'export_statement' || statement.childForFieldName('source') !== null) continue;
    const node = declared(statement);
    if (node.type === 'identifier') byName.add(node.text);
    if (variableDeclarations.has(node.type)) variablesOf(node).forEach(({ name }) => byName.add(name));
    const inner = node === statement ? exportedWithEquals(statement) : withoutType(node);
    if (inner?.type === 'identifier') inAnotherWay.add(inner.text);
    for (const clause of statement.namedChildren.filter((child) => child.type === 'export_clause')) {
      for (const specifier of clause.namedChildren) {
        const name = specifier.childForFieldName('name');
        if (name !== null) byName.add(name.text);
      }
    }
  }
  return { byName, inAnotherWay };
}

function exportedWithEquals(statement: Node): Node | undefined {
  const equals = statement.children.findIndex((child) => child.type === '=');
  return equals < 0 ? undefined : statement.children.slice(equals + 1).find((child) => child.isNamed && child.type !== 'comment');
}

/** The f of f satisfies T, f as const, <T>f, f! and (f). */
function withoutType(expression: Node): Node | undefined {
  const parts = expression.namedChildren.filter((child) => child.type !== 'comment');
  switch (expression.type) {
    case 'satisfies_expression':
    case 'as_expression':
    case 'non_null_expression':
    case 'parenthesized_expression':
      return parts[0] && withoutType(parts[0]);
    case 'type_assertion':
      return parts[1] && withoutType(parts[1]);
    default:
      return expression;
  }
}
