import type { Node } from 'web-tree-sitter';
import { childrenOf, hasLineBreakThatCounts, insideOf, type LeftOut } from './fingerprint.js';
import { fieldDeclarations, functionValues, identifierIn, lineOf, memberParts, membersOf, nameOfMember, type Piece } from './symbols.js';

// What ADR-0022 leaves out of a signature. It decides what a stored fingerprint covers, so leaving
// out one thing more or one less is a new version of it: v2.
const functionDeclarations = new Set(['function_declaration', 'generator_function_declaration', 'method_definition']);
const classDeclarations = new Set(['class_declaration', 'abstract_class_declaration']);
/** The headers that are written before the one with the body. */
const overloads = new Set(['function_signature', 'method_signature']);

export interface Inside {
  /** The bodies, and the members of a class that are not seen from outside. */
  leftOut: LeftOut;
  /** The lines of the functions with a body that say nowhere what type they return. */
  returnsNotWritten: number[];
}

/** What is inside the pieces of a name. Everything else is their signature. */
export function insideOfPieces(pieces: readonly Piece[]): Inside {
  const leftOut = new Set<number>();
  const lines = new Set<number>();

  const leaveOutBody = (declaration: Node, isOverloaded: boolean): void => {
    const holder = functionIn(declaration);
    const body = holder?.childForFieldName('body') ?? null;
    if (holder === undefined || body === null) return;
    leftOut.add(body.id);
    if (!isOverloaded && !saysWhatItReturns(declaration, holder)) lines.add(lineOf(nameOfMember(declaration) ?? declaration));
  };
  const leaveOutMembers = (body: Node): void => {
    const members = membersOf(body);
    const overloaded = new Set(members.filter(({ nodes }) => hasOverload(nodes)).map(keyOf));
    const keys = new Map(members.map((member) => [member.nodes.at(-1)?.id, keyOf(member)]));
    const before = previousIn(body);
    for (const { node, nodes } of memberParts(body)) {
      const isSeen = node.type !== 'class_static_block' && !isPrivate(node);
      if (isSeen || isReadWithPrevious(nodes[0] ?? node, before, body)) {
        leaveOutBody(node, overloaded.has(keys.get(node.id) ?? ''));
      } else {
        nodes.forEach(({ id }) => leftOut.add(id));
      }
    }
  };

  for (const { nodes } of pieces) {
    for (const node of nodes) {
      const members = classBodyIn(node);
      if (members === undefined) leaveOutBody(node, hasOverload(nodes));
      else leaveOutMembers(members);
    }
  }
  return { leftOut, returnsNotWritten: [...lines].sort((a, b) => a - b) };
}

function keyOf({ kind, name }: { kind: string; name: string }): string {
  return `${kind} ${name}`;
}

function hasOverload(nodes: readonly Node[]): boolean {
  return nodes.some(({ type }) => overloads.has(type));
}

/** The function that a declaration or a member is, or the one that it holds. */
function functionIn(declaration: Node): Node | undefined {
  if (functionDeclarations.has(declaration.type)) return declaration;
  const value = isVariable(declaration) || fieldDeclarations.has(declaration.type) ? valueOf(declaration) : undefined;
  return value !== undefined && functionValues.has(value.type) ? value : undefined;
}

/** The members of a class, also of one that a variable holds. */
function classBodyIn(declaration: Node): Node | undefined {
  const holder = isVariable(declaration) ? valueOf(declaration) : declaration;
  const isClass = holder !== undefined && (classDeclarations.has(holder.type) || holder.type === 'class');
  return (isClass && holder.childForFieldName('body')) || undefined;
}

/** A variable with a name of its own: const { a } = b has only a pattern. */
function isVariable(node: Node): boolean {
  return node.type === 'variable_declarator' && node.childForFieldName('name')?.type === 'identifier';
}

/** Its value without the parentheses around it, which are layout (ADR-0019). */
function valueOf(declaration: Node): Node | undefined {
  let value = declaration.childForFieldName('value') ?? undefined;
  while (value?.type === 'parenthesized_expression') value = insideOf(value);
  return value;
}

function saysWhatItReturns(declaration: Node, holder: Node): boolean {
  if (holder.childForFieldName('return_type') !== null) return true;
  // const f: Handler = () => {}
  if (holder !== declaration && declaration.childForFieldName('type') !== null) return true;
  return isConstructor(declaration) || declaration.children.some(({ type }) => type === 'set');
}

function isConstructor(member: Node): boolean {
  if (!overloads.has(member.type) && member.type !== 'method_definition') return false;
  const name = nameOfMember(member);
  const text = name?.type === 'string' ? identifierIn(name) : name?.text;
  return text === 'constructor' && !member.children.some(({ type }) => type === 'static');
}

/** With #, or with the word private. A private constructor is seen: nobody else can make one. */
function isPrivate(member: Node): boolean {
  if (nameOfMember(member)?.type === 'private_property_identifier') return true;
  const parts = childrenOf(member);
  const isMarked = parts.some(({ type, text }) => type === 'accessibility_modifier' && text === 'private');
  if (!isMarked || isConstructor(member)) return false;
  // After a line break that ends a word, the language reads another member: private⏎a is public.
  return !parts.some((part, index) => {
    const previous = parts[index - 1];
    return previous !== undefined && hasLineBreakThatCounts(previous, part, member);
  });
}

/** What comes right before each member of a class. */
function previousIn(body: Node): Map<number, Node> {
  const parts = childrenOf(body);
  return new Map(parts.slice(1).map(({ id }, index) => [id, parts[index] as Node]));
}

/** Whether the language reads a member as the rest of the one before: get⏎#a() {} is a getter. */
function isReadWithPrevious(member: Node, before: ReadonlyMap<number, Node>, body: Node): boolean {
  const previous = before.get(member.id);
  return previous !== undefined && hasLineBreakThatCounts(previous, member, body);
}
