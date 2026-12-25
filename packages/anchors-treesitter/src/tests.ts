import type { AnchorPiece, TestResolution } from '@contextdoc/core';
import type { Node } from 'web-tree-sitter';
import { childrenOf, fingerprintOfTest } from './fingerprint.js';
import { functionValues, lineOf } from './symbols.js';

// The closed lists of ADR-0021. They decide what is left out of a stored fingerprint, so adding a
// name or a form is a new version of it: v2.
const testNames = new Set(['it', 'test', 'fit', 'xit', 'xtest']);
const groupNames = new Set(['describe', 'suite', 'fdescribe', 'xdescribe']);
/** These are called with a table or a condition, and give back what takes the title: it.each(table)('a', f). */
const formsWithArguments = new Set(['each', 'for', 'skipIf', 'runIf']);
const forms = new Set([
  'only',
  'skip',
  'todo',
  'fixme',
  'concurrent',
  'sequential',
  'serial',
  'parallel',
  'shuffle',
  'fail',
  'fails',
  'failing',
  ...formsWithArguments,
]);
const stopsItself = new Set(['skip', 'todo', 'fixme', 'xit', 'xtest', 'xdescribe']);
const stopsTheOthers = new Set(['only', 'fit', 'fdescribe']);

/** The call of a test or of a group. */
interface Call {
  node: Node;
  /** Its name and its forms: it, only, each. */
  words: readonly Node[];
  isGroup: boolean;
  /** Undefined when it is worked out when the file runs: it('a' + b, f). */
  title?: { text: string; line: number };
}

/** The tests of a file with a title, which are all of them the target. The file has no syntax errors. */
export function findTest(program: Node, title: string): Extract<TestResolution, { ok: true }> | undefined {
  const calls = program.descendantsOfType('call_expression').flatMap((node) => callIn(node) ?? []);
  const named = calls.filter((call) => !call.isGroup && call.title?.text === title);
  if (named.length === 0) return undefined;

  const leftOut = calls
    .filter((call) => !named.some(({ node }) => holds(call.node, node)))
    .flatMap((call) => statementOf(call.node) ?? []);
  const stopsTheTests = calls.some(
    (call) => wordOf(call, stopsTheOthers) !== undefined && leftOut.some((statement) => holds(statement, call.node)),
  );
  const [word] = named.flatMap((test) => wordThatStops(test, calls) ?? []);
  return {
    ok: true,
    fingerprint: fingerprintOfTest(program, new Set(leftOut.map(({ id }) => id)), stopsTheTests),
    pieces: named.map(({ node, title: written }): AnchorPiece => ({ kind: 'test', line: written?.line ?? lineOf(node) })),
    ...(word === undefined ? {} : { stoppedBy: { word: word.text, line: lineOf(word) } }),
  };
}

function callIn(node: Node): Call | undefined {
  const callee = node.childForFieldName('function');
  const words = callee === null ? undefined : wordsOf(callee);
  const [name, second] = words ?? [];
  // With a template in the place of its arguments, it is the table of it.each`...`.
  const list = node.childForFieldName('arguments');
  if (words === undefined || name === undefined || list?.type !== 'arguments') return undefined;

  const isGroup = groupNames.has(name.text) || second?.text === 'describe';
  const [first, ...others] = childrenOf(list).filter((child) => child.isNamed);
  if (first === undefined) return undefined;
  const text = titleIn(first);
  const holdsFunction = (isGroup ? [first, ...others] : others).some(({ type }) => functionValues.has(type));
  // Without either it is not a test: test.skip(condition, 'why') turns off the group it is in.
  if (text === undefined && !holdsFunction) return undefined;
  return { node, words, isGroup, ...(text === undefined ? {} : { title: { text, line: lineOf(first) } }) };
}

/** The name and the forms of what is called, or undefined when it does not declare a test or a group. */
function wordsOf(callee: Node): Node[] | undefined {
  // it.each(table) on its own is not a test: it gives back what declares one.
  if (callee.type === 'member_expression' && formsWithArguments.has(wordAfterDot(callee)?.text ?? '')) return undefined;
  const words: Node[] = [];
  let node: Node | null = callee;
  while (node !== null && node.type !== 'identifier') {
    const member: Node | null = node.type === 'call_expression' ? node.childForFieldName('function') : node;
    const word = wordAfterDot(member);
    if (word === undefined) return undefined;
    const object: Node | null = member?.childForFieldName('object') ?? null;
    const isGroupOfTest = node === member && word.text === 'describe' && object?.type === 'identifier' && object.text === 'test';
    if (!isGroupOfTest && !(node === member ? forms : formsWithArguments).has(word.text)) return undefined;
    words.unshift(word);
    node = object;
  }
  return node !== null && (testNames.has(node.text) || groupNames.has(node.text)) ? [node, ...words] : undefined;
}

function wordAfterDot(node: Node | null): Node | undefined {
  return (node?.type === 'member_expression' && node.childForFieldName('property')) || undefined;
}

/** A string by its value, and a template with ${} as it is written. */
function titleIn(node: Node): string | undefined {
  if (node.type !== 'string' && node.type !== 'template_string') return undefined;
  const text = node.text.slice(1, -1);
  return node.namedChildren.some(({ type }) => type === 'template_substitution') ? text : valueOf(text);
}

const escapes: Readonly<Record<string, string>> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0' };
// A backslash at the end of a line joins it with the next one.
const joinedLines = new Set(['\n', '\u2028', '\u2029']);

function valueOf(text: string): string {
  return text.replace(
    /\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|([^]))/gu,
    (escape: string, braces?: string, four?: string, two?: string, character: string = '') => {
      const code = braces ?? four ?? two;
      if (code === undefined) return joinedLines.has(character) ? '' : (escapes[character] ?? character);
      const point = parseInt(code, 16);
      return point > 0x10ffff ? escape : String.fromCodePoint(point);
    },
  );
}

/** The statement that is only this call, if there is one. */
function statementOf(call: Node): Node | undefined {
  const statement = call.parent;
  if (statement?.type !== 'expression_statement') return undefined;
  return childrenOf(statement).every(({ id, type }) => id === call.id || type === ';') ? statement : undefined;
}

/** Whether a node is the other one or has it inside. */
function holds(outer: Node, inner: Node): boolean {
  return outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex;
}

/** The word because of which a test is written not to run: its own, of a group around it, or an only elsewhere. */
function wordThatStops(test: Call, calls: readonly Call[]): Node | undefined {
  const around = calls.filter((call) => call.isGroup && holds(call.node, test.node));
  const [itself] = [test, ...around].flatMap((call) => wordOf(call, stopsItself) ?? []);
  if (itself !== undefined || wordOf(test, stopsTheOthers) !== undefined) return itself;
  const [another] = calls.filter((call) => call !== test && !around.includes(call)).flatMap((call) => wordOf(call, stopsTheOthers) ?? []);
  return another;
}

function wordOf({ words }: Call, among: ReadonlySet<string>): Node | undefined {
  return words.find(({ text }) => among.has(text));
}
