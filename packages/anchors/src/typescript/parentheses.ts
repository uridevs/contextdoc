import ts from 'typescript';

const Kind = ts.SyntaxKind;

/** Where all of what is written between the parentheses is taken, also with a comma. */
const takesAll = new Set([
  Kind.ReturnStatement,
  Kind.JsxExpression,
  Kind.IfStatement,
  Kind.WhileStatement,
  Kind.DoStatement,
  Kind.SwitchStatement,
  Kind.WithStatement,
]);

/**
 * Whether some parentheses are only layout, by the closed list of ADR-0023: in each of its places
 * the program is the same without them. Everywhere else they count.
 */
export function areLayout(parentheses: ts.ParenthesizedExpression, inner: ts.Expression, file: ts.SourceFile): boolean {
  const { parent } = parentheses;
  if (ts.isJsxElement(inner) || ts.isJsxSelfClosingElement(inner) || ts.isJsxFragment(inner)) return true;
  if (takesAll.has(parent.kind) && 'expression' in parent && parent.expression === parentheses) return true;
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === Kind.CommaToken) return false;

  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return parent.expression !== parentheses;
  if (ts.isArrayLiteralExpression(parent)) return true;
  // A variable, a parameter, a name in a pattern, a property, a field, an enum member, and the first part of a for.
  if ('initializer' in parent && parent.initializer === parentheses) return true;
  // Without them, the { of an object would open a body.
  if (ts.isArrowFunction(parent)) return file.text[inner.getStart(file)] !== '{';
  if (ts.isConditionalExpression(parent)) return parent.condition !== parentheses || !bindsLessThanCondition(inner);
  return ts.isBinaryExpression(parent) && areLayoutInOperation(parentheses, inner, parent);
}

function bindsLessThanCondition(inner: ts.Expression): boolean {
  if (ts.isConditionalExpression(inner) || ts.isArrowFunction(inner) || ts.isYieldExpression(inner)) return true;
  return ts.isBinaryExpression(inner) && precedenceOf(inner.operatorToken.kind) <= assignment;
}

function areLayoutInOperation(parentheses: ts.Expression, inner: ts.Expression, around: ts.BinaryExpression): boolean {
  const outer = around.operatorToken.kind;
  const isLeft = around.left === parentheses;
  if (precedenceOf(outer) === assignment) return !isLeft;
  if (!ts.isBinaryExpression(inner)) return false;
  const own = inner.operatorToken.kind;
  if (precedenceOf(own) <= assignment || own === Kind.QuestionQuestionToken) return false;
  const isLogical = outer === Kind.AmpersandAmpersandToken || outer === Kind.BarBarToken;
  if (!isLogical && !(isArithmetic(outer) && isArithmetic(own))) return false;
  return isLeft ? precedenceOf(own) >= precedenceOf(outer) : precedenceOf(own) > precedenceOf(outer);
}

const assignment = 1;
const sum = 12;
const product = 13;

/** How tight an operator binds, as the language says: a higher number, tighter. */
const precedences = new Map<ts.SyntaxKind, number>([
  [Kind.CommaToken, 0],
  [Kind.QuestionQuestionToken, 4],
  [Kind.BarBarToken, 4],
  [Kind.AmpersandAmpersandToken, 5],
  [Kind.BarToken, 6],
  [Kind.CaretToken, 7],
  [Kind.AmpersandToken, 8],
  ...[Kind.EqualsEqualsToken, Kind.ExclamationEqualsToken, Kind.EqualsEqualsEqualsToken, Kind.ExclamationEqualsEqualsToken].map(at(9)),
  ...[Kind.LessThanToken, Kind.GreaterThanToken, Kind.LessThanEqualsToken, Kind.GreaterThanEqualsToken, Kind.InstanceOfKeyword, Kind.InKeyword].map(at(10)),
  ...[Kind.LessThanLessThanToken, Kind.GreaterThanGreaterThanToken, Kind.GreaterThanGreaterThanGreaterThanToken].map(at(11)),
  ...[Kind.PlusToken, Kind.MinusToken].map(at(sum)),
  ...[Kind.AsteriskToken, Kind.SlashToken, Kind.PercentToken].map(at(product)),
]);

function at(precedence: number): (operator: ts.SyntaxKind) => [ts.SyntaxKind, number] {
  return (operator) => [operator, precedence];
}

function precedenceOf(operator: ts.SyntaxKind): number {
  if (operator >= Kind.FirstAssignment && operator <= Kind.LastAssignment) return assignment;
  // Only ** is left, which binds the tightest.
  return precedences.get(operator) ?? 14;
}

function isArithmetic(operator: ts.SyntaxKind): boolean {
  return precedenceOf(operator) === sum || precedenceOf(operator) === product;
}
