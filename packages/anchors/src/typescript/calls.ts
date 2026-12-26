import ts from 'typescript';
import { isFunctionValue } from './names.js';

// The closed lists of ADR-0021. They decide what is left out of a stored value, so adding a name or
// a form is a new version of the rules.
const testNames = new Set(['it', 'test', 'specify', 'fit', 'xit', 'xtest', 'xspecify']);
const groupNames = new Set(['describe', 'context', 'suite', 'fdescribe', 'xdescribe', 'xcontext']);
const groupsOfTest = new Set(['describe', 'suite']);
/** These are called with a table or a condition, and give back what takes the title: it.each(table)('a', f). */
const formsWithArguments = new Set(['each', 'for', 'if', 'skipIf', 'runIf', 'todoIf']);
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

/** The call of a test or of a group. */
export interface TestCall {
  node: ts.CallExpression;
  /** Its name and its forms: it, only, each. */
  words: readonly ts.MemberName[];
  /** What is written before the title: the arguments and the templates of its forms. */
  given: readonly Given[];
  isGroup: boolean;
  /** Undefined when it is worked out when the file runs: it('a' + b, f). */
  title?: string;
  /** What it runs, when it is written there. */
  body?: ts.ArrowFunction | ts.FunctionExpression;
}

interface Given {
  form: ts.MemberName;
  values: readonly ts.Expression[];
}

/** Every one of a file, in its order. Written with a list of what is left, as the code of a file can be deep. */
export function testCallsIn(file: ts.SourceFile): TestCall[] {
  const calls: TestCall[] = [];
  const left: ts.Node[] = [file];
  for (let node = left.pop(); node !== undefined; node = left.pop()) {
    const call = ts.isCallExpression(node) ? testCallOf(node, file) : undefined;
    if (call !== undefined) calls.push(call);
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    for (const child of children.reverse()) left.push(child);
  }
  return calls;
}

function testCallOf(node: ts.CallExpression, file: ts.SourceFile): TestCall | undefined {
  const callee = calleeOf(node.expression);
  const [first, ...others] = node.arguments.map(bare);
  if (callee === undefined || first === undefined) return undefined;
  const { words, given } = callee;
  const [name, second] = words;
  const isGroup = groupNames.has(name?.text ?? '') || groupsOfTest.has(second?.text ?? '');
  const title = titleOf(first, file);
  const body = (isGroup ? [first, ...others] : others).filter(isFunctionValue).at(-1);
  // Without either it is not a test: test.skip(condition, 'why') turns off the group it is in.
  if (title === undefined && body === undefined) return undefined;
  return { node, words, given, isGroup, ...(title === undefined ? {} : { title }), ...(body === undefined ? {} : { body }) };
}

/** The name and the forms of what is called, or undefined when it does not declare a test or a group. */
function calleeOf(callee: ts.Expression): Pick<TestCall, 'words' | 'given'> | undefined {
  const words: ts.MemberName[] = [];
  const given: Given[] = [];
  let node = bare(callee);
  // it.each(table) on its own is not a test: it gives back what declares one.
  if (ts.isPropertyAccessExpression(node) && formsWithArguments.has(node.name.text)) return undefined;
  while (!ts.isIdentifier(node)) {
    const values = ts.isCallExpression(node) ? node.arguments : ts.isTaggedTemplateExpression(node) ? [node.template] : undefined;
    const member: ts.Expression = ts.isCallExpression(node) ? bare(node.expression) : ts.isTaggedTemplateExpression(node) ? bare(node.tag) : node;
    if (!ts.isPropertyAccessExpression(member)) return undefined;
    const { name: form } = member;
    const object = bare(member.expression);
    const isGroupOfTest = values === undefined && groupsOfTest.has(form.text) && ts.isIdentifier(object) && object.text === 'test';
    if (!isGroupOfTest && !(values === undefined ? forms : formsWithArguments).has(form.text)) return undefined;
    words.unshift(form);
    if (values !== undefined) given.push({ form, values });
    node = object;
  }
  return testNames.has(node.text) || groupNames.has(node.text) ? { words: [node, ...words], given } : undefined;
}

/** A string by its value, and a template with ${} as it is written. */
function titleOf(node: ts.Expression, file: ts.SourceFile): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  return ts.isTemplateExpression(node) ? node.getText(file).slice(1, -1) : undefined;
}

/** Whether a name is one that a test is declared with: it, and not describe. */
export function isTestName(name: string): boolean {
  return testNames.has(name);
}

/** The expression without the parentheses around it. */
export function bare(node: ts.Expression): ts.Expression {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

/** Whether a node is the other one or has it inside. */
export function holds(outer: ts.Node, inner: ts.Node): boolean {
  return outer.pos <= inner.pos && inner.end <= outer.end;
}
