import ts from 'typescript';
import { holds, isTestName, type TestCall } from './calls.js';
import { isFunctionValue } from './names.js';

const Kind = ts.SyntaxKind;

const wordsThatStop = new Set(['skip', 'todo', 'fixme', 'xit', 'xtest', 'xspecify', 'xdescribe', 'xcontext']);
const wordsThatStopTheOthers = new Set(['only', 'fit', 'fdescribe']);

/** What says that a test does not run: a name, or the one of an option, which may have quotes. */
type Word = ts.MemberName | ts.StringLiteral;

/**
 * Why a test is written not to run (ADR-0021): the word that says it, which is its own, of what is
 * around it or of the file, or the title of a test that has nothing to run.
 */
export function whatStops(test: TestCall, calls: readonly TestCall[], file: ts.SourceFile): { word?: Word; at: ts.Node } | undefined {
  const [title, ...others] = test.node.arguments;
  if (title === undefined) return undefined;
  const around = calls.filter((call) => call !== test && holds(call.node, test.node));
  for (const call of [test, ...around]) {
    const word = wordIn(call, wordsThatStop) ?? optionThatStops(call) ?? conditionThatStops(call) ?? (call.body && skipIn(statementsOf(call.body), call.body));
    if (word !== undefined) return { word, at: word };
  }
  if (others.every((other) => isWrittenValue(plain(other)))) return { at: title };
  const word = skipIn(file.statements) ?? onlyThatStop(test, calls).map(onlyOf).at(0);
  return word && { word, at: word };
}

/** The tests and groups whose only keeps this one from running. */
export function onlyThatStop(test: TestCall, calls: readonly TestCall[]): TestCall[] {
  if (onlyOf(test) !== undefined) return [];
  const isAround = (call: TestCall): boolean => holds(call.node, test.node);
  const closest = calls.filter((call) => isAround(call) && onlyOf(call) !== undefined).at(-1);
  return calls.filter(
    (call) =>
      !isAround(call) && !holds(test.node, call.node) && (closest === undefined || holds(closest.node, call.node)) && onlyOf(call) !== undefined,
  );
}

function wordIn({ words }: TestCall, among: ReadonlySet<string>): Word | undefined {
  return words.find(({ text }) => among.has(text));
}

/** only, fit, fdescribe, and the option { only } with anything but false. */
function onlyOf(call: TestCall): Word | undefined {
  const option = optionOf(call, 'only');
  return wordIn(call, wordsThatStopTheOthers) ?? (option?.value?.kind === Kind.FalseKeyword ? undefined : option?.name);
}

function optionThatStops(call: TestCall): Word | undefined {
  return ['skip', 'todo'].map((name) => optionOf(call, name)).find((option) => option?.value !== undefined && isTrueOrString(option.value))?.name;
}

/** { skip: value } among what a call is given. */
function optionOf({ node }: TestCall, wanted: string): { name: Word; value?: ts.Expression } | undefined {
  for (const property of node.arguments.map(plain).filter(ts.isObjectLiteralExpression).flatMap(({ properties }) => [...properties])) {
    const { name } = property;
    if (name === undefined || !(ts.isIdentifier(name) || ts.isStringLiteral(name)) || name.text !== wanted) continue;
    return ts.isPropertyAssignment(property) ? { name, value: plain(property.initializer) } : { name };
  }
  return undefined;
}

/** skipIf(true) and todoIf(true), or runIf(false) and if(false). */
function conditionThatStops({ given }: TestCall): Word | undefined {
  return given.find(({ form: { text }, values: [first] }) => {
    if (first === undefined) return false;
    const condition = plain(first);
    if (text === 'skipIf' || text === 'todoIf') return isTrueOrString(condition);
    return (text === 'runIf' || text === 'if') && condition.kind === Kind.FalseKeyword;
  })?.form;
}

/** The statements of a function. One without braces has one, which is what it gives back. */
function statementsOf({ body }: ts.ArrowFunction | ts.FunctionExpression): readonly (ts.Statement | ts.Expression)[] {
  return ts.isBlock(body) ? body.statements : [body];
}

/** The skip, fixme or todo that is called with no condition, directly among these. */
function skipIn(statements: readonly (ts.Statement | ts.Expression)[], holder?: ts.ArrowFunction | ts.FunctionExpression): Word | undefined {
  const parameter = holder?.parameters[0]?.name;
  const own = parameter !== undefined && ts.isIdentifier(parameter) ? parameter.text : undefined;
  for (const statement of statements) {
    const call = calledIn(statement);
    const callee = call && plain(call.expression);
    if (call === undefined || callee === undefined || !ts.isPropertyAccessExpression(callee)) continue;
    if (!['skip', 'fixme', 'todo'].includes(callee.name.text)) continue;
    const object = plain(callee.expression);
    const isOwn = object.kind === Kind.ThisKeyword || (ts.isIdentifier(object) && object.text === own);
    if (!isOwn && !(ts.isIdentifier(object) && isTestName(object.text))) continue;
    // t.skip('b', f) is another test, that is skipped.
    const [condition, ...others] = call.arguments.map(plain);
    if (others.some(isFunctionValue)) continue;
    if (condition === undefined || condition.kind === Kind.TrueKeyword || (isOwn && isString(condition))) return callee.name;
  }
  return undefined;
}

/** What a statement calls: f(), return f(), await f() and void f(). */
function calledIn(statement: ts.Statement | ts.Expression): ts.CallExpression | undefined {
  let node: ts.Node | undefined = statement;
  if (ts.isExpressionStatement(statement) || ts.isReturnStatement(statement)) node = statement.expression;
  while (node !== undefined && (ts.isAwaitExpression(node) || ts.isVoidExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
  return node !== undefined && ts.isCallExpression(node) ? node : undefined;
}

/** The expression without the parentheses and the types around it, which change nothing when it runs. */
function plain(node: ts.Expression): ts.Expression {
  let inner = node;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isTypeAssertionExpression(inner) ||
    ts.isNonNullExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}

/** Written there. The name of a constant is not one. */
function isString(node: ts.Expression): boolean {
  return ts.isStringLiteralLike(node) || ts.isTemplateExpression(node);
}

function isTrueOrString(node: ts.Expression): boolean {
  return node.kind === Kind.TrueKeyword || isString(node);
}

/** What cannot be the function of a test. Anything else may give one. */
function isWrittenValue(node: ts.Expression): boolean {
  if (isString(node) || ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) || ts.isRegularExpressionLiteral(node)) return true;
  if (node.kind === Kind.TrueKeyword || node.kind === Kind.FalseKeyword || node.kind === Kind.NullKeyword) return true;
  if (ts.isIdentifier(node)) return node.text === 'undefined';
  if (ts.isPrefixUnaryExpression(node)) return node.operator !== Kind.PlusPlusToken && node.operator !== Kind.MinusMinusToken;
  return ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node);
}
