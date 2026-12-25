import ts from 'typescript';
import type { TestSearch } from '../reader.js';
import { bare, holds, testCallsIn, type TestCall } from './calls.js';
import { callRunsNothing, declaredNamesIn, isQuietDeclaration, isQuietHook, parametersRunNothing } from './loading.js';
import { isFunctionValue } from './names.js';
import { lineOf } from './parse.js';
import { onlyThatStop, whatStops } from './stops.js';
import type { Cut } from './tokens.js';

/** The tests of a file with a title, which are all of them the target: the file, without the others (ADR-0021). */
export function findTest(file: ts.SourceFile, cut: Cut, title: string): TestSearch | undefined {
  const calls = testCallsIn(file);
  const named = calls.filter((call) => !call.isGroup && call.title === title);
  if (named.length === 0) return undefined;

  const others = calls.filter((call) => !named.some(({ node }) => holds(node, call.node) || holds(call.node, node)));
  const leftOut = leftOutOf(others, file);
  const stopping = named.flatMap((test) => onlyThatStop(test, calls));
  const [stop] = named.flatMap((test) => whatStops(test, calls, file) ?? []);
  return {
    lines: named.map(({ node }) => lineOf(file, node.arguments[0] ?? node)),
    leftOut: leftOut.map((node) => cut.wholeSpanOf(node)),
    marks: stopping.some(({ node }) => leftOut.some((out) => holds(out, node))) ? ['only'] : [],
    ...(stop === undefined ? {} : { stoppedBy: { line: lineOf(file, stop.at), ...(stop.word === undefined ? {} : { word: stop.word.getText(file) }) } }),
  };
}

/** What goes out of the file with the other tests and groups. */
function leftOutOf(others: readonly TestCall[], file: ts.SourceFile): ts.Node[] {
  const leftOut = new Set<ts.Node>();
  let names: ReadonlySet<string> | undefined;
  const declared = (): ReadonlySet<string> => (names ??= declaredNamesIn(file));

  const onlyHasWhatGoesOut = ({ node, body }: TestCall): boolean => {
    if (body === undefined || node.arguments.map(bare).filter(isFunctionValue).length !== 1 || !parametersRunNothing(body)) return false;
    if (!ts.isBlock(body.body)) return leftOut.has(body.body);
    return body.body.statements.every(
      (statement) => leftOut.has(statement) || ts.isEmptyStatement(statement) || isQuietDeclaration(statement) || isQuietHook(statement, declared),
    );
  };

  // From the inside out, as a group goes out when all that it has does.
  for (const call of [...others].reverse()) {
    const whole = unusedCall(call.node);
    if (whole === undefined) continue;
    const isQuiet = callRunsNothing(call);
    if (call.isGroup ? isQuiet && onlyHasWhatGoesOut(call) : isQuiet) leftOut.add(whole);
    // The table of it.each(load())('b', f) runs, with b or without it: only f goes.
    else if (!call.isGroup) call.node.arguments.filter((argument) => isFunctionValue(bare(argument))).forEach((body) => leftOut.add(body));
  }
  return [...leftOut];
}

/**
 * What goes out with a call when nothing uses what it gives back: its statement, when it is only the
 * call, or the body of (r) => it(r.name, f) when that function is given to another call.
 */
function unusedCall(call: ts.CallExpression): ts.Node | undefined {
  let node: ts.Node = outermost(call);
  if (ts.isAwaitExpression(node.parent) || ts.isVoidExpression(node.parent)) node = outermost(node.parent);
  const { parent } = node;
  if (ts.isExpressionStatement(parent)) return parent;
  if (!ts.isArrowFunction(parent) || parent.body !== node) return undefined;
  const holder = outermost(parent);
  return ts.isCallExpression(holder.parent) && holder.parent.arguments.some((argument) => argument === holder) ? node : undefined;
}

/** With the parentheses around it. */
function outermost(node: ts.Node): ts.Node {
  let outer = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  return outer;
}
