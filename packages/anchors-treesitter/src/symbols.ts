import type { Node } from 'web-tree-sitter';

// Which node types declare each kind of symbol. The TypeScript, TSX and JavaScript grammars share them.
const functionDeclarations = new Set(['function_declaration', 'generator_function_declaration', 'function_signature']);
const classDeclarations = new Set(['class_declaration', 'abstract_class_declaration']);
const typeDeclarations = new Set(['interface_declaration', 'type_alias_declaration', 'enum_declaration']);
const variableDeclarations = new Set(['lexical_declaration', 'variable_declaration']);
const methodDeclarations = new Set(['method_definition', 'method_signature', 'abstract_method_signature']);
const fieldDeclarations = new Set(['public_field_definition', 'field_definition']);
const functionValues = new Set(['arrow_function', 'function_expression', 'generator_function']);

export type SymbolSearch =
  /** Every node that belongs to the symbol, in the order of the file: overloads, a getter and its setter, decorators. */
  | { found: true; nodes: Node[] }
  | { found: false; hiddenConstant: boolean };

interface Declaration {
  name: string;
  nodes: Node[];
  constant: boolean;
  /** Where its methods are, for a class or an interface. */
  body: Node | null;
}

/** Finds "name", declared at the top of the file, or "Owner.method". */
export function findSymbol(program: Node, symbol: string): SymbolSearch {
  const declarations = declarationsOf(program);
  const dot = symbol.indexOf('.');
  if (dot >= 0) {
    const nodes = declarations
      .filter((declaration) => declaration.name === symbol.slice(0, dot))
      .flatMap((declaration) => methodsOf(declaration.body, symbol.slice(dot + 1)));
    return nodes.length > 0 ? { found: true, nodes } : { found: false, hiddenConstant: false };
  }
  const named = declarations.filter((declaration) => declaration.name === symbol);
  const exported = exportedNames(program);
  const usable = named.filter((declaration) => !declaration.constant || exported.has(symbol));
  return usable.length > 0
    ? { found: true, nodes: usable.flatMap((declaration) => declaration.nodes) }
    : { found: false, hiddenConstant: named.length > 0 };
}

/** The name in 'name', when it could be written without the quotes. */
export function identifierIn(string: Node): string | undefined {
  const text = string.text.slice(1, -1);
  return /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u.test(text) ? text : undefined;
}

function declarationsOf(program: Node): Declaration[] {
  return program.namedChildren.flatMap((statement) => {
    const node = declared(statement);
    // The decorators of an exported class hang from the export, not from the class.
    const decorators = statement.namedChildren.filter((child) => child.type === 'decorator' && node !== statement);
    if (variableDeclarations.has(node.type)) return variablesOf(node);
    const name = node.childForFieldName('name')?.text;
    if (name === undefined) return [];
    if (functionDeclarations.has(node.type)) return [{ name, nodes: [node], constant: false, body: null }];
    if (classDeclarations.has(node.type) || typeDeclarations.has(node.type)) {
      return [{ name, nodes: [...decorators, node], constant: false, body: node.childForFieldName('body') }];
    }
    return [];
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
  return statement;
}

// A variable that holds a function is a function, and one that holds a class is a class. Any other
// is a constant, when it cannot be given another value.
function variablesOf(declaration: Node): Declaration[] {
  const fixed = declaration.childForFieldName('kind')?.text === 'const';
  return declaration.namedChildren.flatMap((node) => {
    const name = node.type === 'variable_declarator' ? node.childForFieldName('name') : null;
    if (name?.type !== 'identifier') return [];
    const value = node.childForFieldName('value');
    const isFunction = value !== null && functionValues.has(value.type);
    const body = value?.type === 'class' ? value.childForFieldName('body') : null;
    const constant = !isFunction && body === null;
    return constant && !fixed ? [] : [{ name: name.text, nodes: [node], constant, body }];
  });
}

function methodsOf(body: Node | null, name: string): Node[] {
  const found: Node[] = [];
  // The TypeScript grammar puts the decorators of a method before it, as its siblings.
  let decorators: Node[] = [];
  for (const member of body?.namedChildren ?? []) {
    if (member.type === 'comment') continue;
    if (member.type === 'decorator') {
      decorators.push(member);
      continue;
    }
    if (isMethod(member) && nameOfMember(member) === name) found.push(...decorators, member);
    decorators = [];
  }
  return found;
}

function isMethod(member: Node): boolean {
  if (methodDeclarations.has(member.type)) return true;
  const value = fieldDeclarations.has(member.type) ? member.childForFieldName('value') : null;
  return value !== null && functionValues.has(value.type);
}

function nameOfMember(member: Node): string | undefined {
  // The JavaScript grammar calls the name of a field "property".
  return (member.childForFieldName('name') ?? member.childForFieldName('property'))?.text;
}

/** The names this file exports of its own: declared with export, listed in export { }, or the default. */
function exportedNames(program: Node): Set<string> {
  const names = new Set<string>();
  for (const statement of program.namedChildren) {
    if (statement.type !== 'export_statement' || statement.childForFieldName('source') !== null) continue;
    const node = declared(statement);
    if (node.type === 'identifier') names.add(node.text);
    if (variableDeclarations.has(node.type)) variablesOf(node).forEach(({ name }) => names.add(name));
    for (const clause of statement.namedChildren.filter((child) => child.type === 'export_clause')) {
      for (const specifier of clause.namedChildren) {
        const name = specifier.childForFieldName('name');
        if (name !== null) names.add(name.text);
      }
    }
  }
  return names;
}
