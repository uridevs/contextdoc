import { createHash } from 'node:crypto';
import type { Node } from 'web-tree-sitter';
import { fieldDeclarations, identifierIn, nameOfMember } from './symbols.js';

// The fingerprint is stored with each claim. Changing what goes into it makes every stored one
// differ, so a change here needs a new version in front: v2.
export const VERSION = 'v1';

/**
 * The sha256 of the syntax trees of a symbol: the type of every node and the text of every token,
 * in order, without what ADR-0019 lists as layout. Each piece is what the name stands for once, and
 * their order in the file does not count. What a signature leaves out is given by its ids (ADR-0022).
 */
export function fingerprintOf(pieces: readonly (readonly Node[])[], leftOut?: LeftOut): string {
  // A token is written as JSON, so a line break can only be the end of a piece.
  return hashOf(pieces.map((nodes) => textOf(nodes, leftOut)).sort().join('\n'));
}

/** The same, of everything in a file (ADR-0022). */
export function fingerprintOfFile(program: Node): string {
  return hashOf(textOf([program]));
}

/**
 * The same, of a whole file without some of its statements, given by their ids: the other tests
 * (ADR-0021). An only among them counts, because it stops the test from running.
 */
export function fingerprintOfTest(program: Node, leftOut: LeftOut, stopsTheTest: boolean): string {
  // The grammars have no node called like this.
  return hashOf(textOf([program], leftOut) + (stopsTheTest ? token('only elsewhere', '') : ''));
}

function hashOf(text: string): string {
  return `${VERSION}:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/** The ids of the nodes that are not part of the value. */
export type LeftOut = ReadonlySet<number>;

/** A node still to be written, or text that is ready. */
type Part = Node | string;

// Written with a list of what is left and not by recursion, so a very deep expression cannot
// exhaust the stack.
function textOf(nodes: readonly Node[], leftOut: LeftOut = new Set()): string {
  let text = '';
  const left: Part[] = [...nodes].reverse();
  for (let part = left.pop(); part !== undefined; part = left.pop()) {
    if (typeof part === 'string') {
      text += part;
    } else if (part.childCount === 0 && part.type !== 'program') {
      // In JavaScript, static get⏎ is a single token that holds its white space.
      text += token(part.type, part.type === 'static get' ? part.type : part.text);
    } else {
      text += `${JSON.stringify(part.type)}(`;
      left.push(')', ...partsOf(part, leftOut).reverse());
    }
  }
  return text;
}

function token(type: string, text: string): string {
  return JSON.stringify([type, text]);
}

function partsOf(node: Node, leftOut: LeftOut): Part[] {
  switch (node.type) {
    case 'string':
      return [token('string', textOfString(node))];
    // Taken whole, since white space counts inside it.
    case 'regex':
      return [token('regex', node.text)];
    case 'jsx_element':
      return partsOfMarkup(node);
    default: {
      const written = childrenOf(node);
      const children = written.filter(({ id }) => !leftOut.has(id));
      // A line break is between two neighbors of the source, also when one of them is left out.
      const before = leftOut.size === 0 ? undefined : new Map(written.slice(1).map(({ id }, index) => [id, written[index]]));
      return children.flatMap((child, index) => {
        const [previous, next] = [children[index - 1], children[index + 1]];
        if (isSeparator(child, node, previous, next)) return [];
        const part = withoutLayout(child, node, previous, next);
        const neighbor = before === undefined ? previous : before.get(child.id);
        return neighbor !== undefined && hasLineBreakThatCounts(neighbor, child, node) ? [lineBreak, part] : [part];
      });
    }
  }
}

/** The children that are not comments. */
export function childrenOf(node: Node): Node[] {
  return node.children.filter((child) => child.type !== 'comment' && child.type !== 'html_comment');
}

const statementLists = new Set(['program', 'statement_block', 'switch_case', 'switch_default']);
const typeMemberLists = new Set(['interface_body', 'object_type']);
const openers = new Set(['(', '[', '{', '<']);
const closers = new Set([')', ']', '}', '>']);

/** Rows 2, 3 and 4 of ADR-0019: a semicolon or a comma that only ends something. */
function isSeparator(child: Node, parent: Node, previous: Node | undefined, next: Node | undefined): boolean {
  if (child.type === ';') return parent.type !== 'for_statement';
  // Anywhere else it is a body: if (a);
  if (child.type === 'empty_statement') return statementLists.has(parent.type) && !isOnlyString(next);
  if (child.type !== ',') return false;
  if (typeMemberLists.has(parent.type)) return true;
  // After an opening bracket or another comma it makes a hole: [,] and [1,,].
  const endsAnElement = previous !== undefined && previous.type !== ',' && !openers.has(previous.type);
  return endsAnElement && next !== undefined && closers.has(next.type);
}

/** Whether a statement could be a directive: with an empty statement before it, 'use strict' is not one. */
function isOnlyString(statement: Node | undefined): boolean {
  return statement?.type === 'expression_statement' && childrenOf(statement)[0]?.type === 'string';
}

// The grammars have no node called like this.
const lineBreak = token('line break', '');
// After these, the language ends a statement or a member at a line break.
const wordsThatEnd = new Set([
  'return',
  'break',
  'continue',
  'yield',
  'async',
  'using',
  'type',
  'interface',
  'namespace',
  'module',
  'declare',
  'abstract',
  'asserts',
  'accessor',
  'readonly',
  'override',
  'public',
  'private',
  'protected',
]);
// The grammar gives these words a node of their own.
const modifiers = new Set(['accessibility_modifier', 'override_modifier']);

/**
 * The line breaks of ADR-0019 that are not layout: where the language ends something and the grammar
 * does not, or the other way round. The two nodes are neighbors, with only comments between them.
 */
export function hasLineBreakThatCounts(previous: Node, node: Node, parent: Node): boolean {
  const canCount =
    (node.type !== ';' && isWordThatEnds(previous)) || node.type === 'type_arguments' || isReadWithNext(previous, node, parent);
  if (!canCount) return false;
  const between = parent.text.slice(previous.endIndex - parent.startIndex, node.startIndex - parent.startIndex);
  return /[\n\r\u2028\u2029]/.test(between);
}

/** A name that is one of the words, as in { type: 1 }, is another kind of node. */
function isWordThatEnds(node: Node): boolean {
  return modifiers.has(node.type) || (!node.isNamed && wordsThatEnd.has(node.type));
}

/** Whether the language reads a member that is only a name as the start of the next one: get⏎x() {}. */
function isReadWithNext(member: Node, next: Node, parent: Node): boolean {
  if (!fieldDeclarations.has(member.type) || next.type === '}') return false;
  const parts = childrenOf(member).filter((part) => part.type !== '?');
  // A type or a value would come after the name.
  const name = parts.at(-1);
  if (name === undefined || name.id !== nameOfMember(member)?.id) return false;
  if (name.type === 'property_identifier' && ['static', 'get', 'set'].includes(name.text)) return true;
  return typeMemberLists.has(parent.type) && /^[(<]/.test(next.text);
}

/** Rows 6 to 9: what stands for a child once the layout around it is gone. */
function withoutLayout(child: Node, parent: Node, previous: Node | undefined, next: Node | undefined): Part {
  switch (child.type) {
    case 'string': {
      const isName = namedByString.has(parent.type) && previous?.type !== '=' && previous?.type !== ':';
      const name = isName ? identifierIn(child) : undefined;
      return name === undefined ? child : token('property_identifier', name);
    }
    case 'formal_parameters':
      return (parent.type === 'arrow_function' ? onlyPlainParameter(child) : undefined) ?? child;
    // The grammar gives the first | or & a node of its own, with a single type in it.
    case 'union_type':
    case 'intersection_type': {
      const [, type, ...others] = childrenOf(child);
      return type !== undefined && others.length === 0 ? type : child;
    }
    case 'parenthesized_expression':
      return withoutParentheses(child, parent, next);
    default:
      return child;
  }
}

// The nodes with a name that can be a string. In them, any other string comes after a = or a :
const namedByString = new Set([
  'pair',
  'pair_pattern',
  'method_definition',
  'method_signature',
  'abstract_method_signature',
  'property_signature',
  'public_field_definition',
  'field_definition',
  'enum_body',
  'enum_assignment',
]);

/** The name of a => b, written as (a) => b. */
function onlyPlainParameter(parameters: Node): Node | undefined {
  const [parameter, ...others] = childrenOf(parameters).filter((child) => child.isNamed);
  if (parameter === undefined || others.length > 0) return undefined;
  if (parameter.type === 'identifier') return parameter;
  // In TypeScript, a type, a default value or a ? would be another child.
  const [name, ...rest] = parameter.type === 'required_parameter' ? childrenOf(parameter) : [];
  return name?.type === 'identifier' && rest.length === 0 ? name : undefined;
}

// Where any expression between parentheses is a whole value, and where only the last child is one.
const holdsWholeValues = new Set(['return_statement', 'arguments', 'array', 'ternary_expression', 'jsx_expression']);
const endsInWholeValue = new Set([
  'variable_declarator',
  'assignment_expression',
  'augmented_assignment_expression',
  'assignment_pattern',
  'object_assignment_pattern',
  'required_parameter',
  'optional_parameter',
  'public_field_definition',
  'field_definition',
  'enum_assignment',
  'pair',
  'arrow_function',
]);
const markup = new Set(['jsx_element', 'jsx_self_closing_element']);
const arithmetic = new Set(['+', '-', '*', '/', '%']);

/** What is between the parentheses, where they can go, or else the innermost ones: ((a)) is (a). */
function withoutParentheses(parenthesized: Node, parent: Node, next: Node | undefined): Node {
  let outer = parenthesized;
  let inner = insideOf(outer);
  while (inner?.type === 'parenthesized_expression') {
    outer = inner;
    inner = insideOf(outer);
  }
  if (inner === undefined) return outer;
  return markup.has(inner.type) || isWholeValue(inner, parent, next) || repeatsPrecedence(inner, parent) ? inner : outer;
}

/** What is between two parentheses, or undefined for a node that could not be read. */
export function insideOf(parenthesized: Node): Node | undefined {
  const [, inner, ...rest] = childrenOf(parenthesized);
  return rest.length === 1 ? inner : undefined;
}

function isWholeValue(inner: Node, parent: Node, next: Node | undefined): boolean {
  if (holdsWholeValues.has(parent.type)) return true;
  if (!endsInWholeValue.has(parent.type) || next !== undefined) return false;
  // m => ({ a: m }) gives an object and m => { a: m } runs a block, but the grammar reads an object
  // in both. The same goes for anything that starts with one: m => { a: m }⏎[0].
  return parent.type !== 'arrow_function' || !inner.text.startsWith('{');
}

/** (a && b) || c and (a * b) + c. Not every operator: the grammar groups a > b < c the wrong way. */
function repeatsPrecedence(inner: Node, parent: Node): boolean {
  const [operator, around] = [operatorOf(inner), operatorOf(parent)];
  if (operator === undefined || around === undefined || holdsCast(inner)) return false;
  if (around === '&&' || around === '||') return operator !== '??';
  return arithmetic.has(around) && arithmetic.has(operator);
}

/** Whether there is an "as" or a "satisfies" among the operands: the grammar gives it the wrong ones in b * c ** d as R. */
function holdsCast(operation: Node): boolean {
  const left: Node[] = [operation];
  for (let node = left.pop(); node !== undefined; node = left.pop()) {
    if (node.type === 'as_expression' || node.type === 'satisfies_expression') return true;
    if (node.type === 'binary_expression') left.push(...childrenOf(node));
  }
  return false;
}

function operatorOf(node: Node): string | undefined {
  return node.type === 'binary_expression' ? node.childForFieldName('operator')?.type : undefined;
}

/** Row 5: what is between the quotes, without the backslash that only a quote needs. */
function textOfString(node: Node): string {
  const text = node.text.slice(1, -1);
  // In the attributes of the markup a backslash is one more character.
  if (node.parent?.type === 'jsx_attribute') return text;
  return text.replace(/\\([^])/g, (escape, character: string) => (character === "'" || character === '"' ? character : escape));
}

/**
 * Row 10: the text between tags as it is shown. It is cut from the source by position, because the
 * grammar has no node for the line break of &lt;⏎&gt;, which is shown as a space.
 */
function partsOfMarkup(element: Node): Part[] {
  const source = element.text;
  const parts: Part[] = [];
  let shown = '';
  let end: number | undefined;
  for (const child of element.children) {
    if (isTextOfMarkup(child)) continue;
    if (end !== undefined) shown += shownText(source.slice(end, child.startIndex - element.startIndex));
    end = child.endIndex - element.startIndex;
    const spaces = child.type === 'jsx_expression' ? spacesIn(child) : undefined;
    if (spaces !== undefined) {
      shown += spaces;
      continue;
    }
    if (shown !== '') parts.push(token('jsx_text', shown));
    shown = '';
    parts.push(child);
  }
  return parts;
}

function isTextOfMarkup(node: Node): boolean {
  return node.type === 'jsx_text' || node.type === 'html_character_reference';
}

/** The spaces that {' '} adds between two tags, none for a comment, and undefined for any other expression. */
function spacesIn(expression: Node): string | undefined {
  const [value, ...others] = childrenOf(expression).slice(1, -1);
  if (value === undefined) return '';
  if (value.type !== 'string' || others.length > 0) return undefined;
  const text = textOfString(value);
  return /^ +$/.test(text) ? text : undefined;
}

/** A line break and the white space around it are layout, and are shown as one space between words. */
function shownText(text: string): string {
  const lines = text.split('\n');
  return lines
    .map((line, index) => {
      const start = index === 0 ? line : line.replace(/^[ \t]+/, '');
      return index === lines.length - 1 ? start : start.replace(/[ \t]+$/, '');
    })
    .filter((line) => line !== '')
    .join(' ');
}
