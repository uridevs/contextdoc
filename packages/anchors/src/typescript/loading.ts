import ts from 'typescript';
import { bare, type TestCall } from './calls.js';
import { hasModifier, isFunctionValue, scopeOf } from './names.js';

// What runs while a file of tests loads (ADR-0021). These are closed lists: what is not in them
// runs something, and then it counts. Adding to them is a new version of the rules.

const Kind = ts.SyntaxKind;

const hookNames = new Set(['beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'before', 'after']);

/** What the call of a test or a group has outside its function: the title, the table, the condition, the options. */
export function callRunsNothing({ node, given }: TestCall): boolean {
  return [...node.arguments, ...given.flatMap(({ values }) => values)].every(runsNothing);
}

/** The default values of a function, for the one of a group, which runs while the file loads. */
export function parametersRunNothing({ parameters }: ts.ArrowFunction | ts.FunctionExpression): boolean {
  return parameters.every(({ name, initializer }) => patternRunsNothing(name) && runsNothing(initializer));
}

/** beforeEach(f) and test.beforeEach(f), when the call itself runs nothing. A name that the file declares is not a hook. */
export function isQuietHook(statement: ts.Statement, declared: () => ReadonlySet<string>): boolean {
  if (!ts.isExpressionStatement(statement)) return false;
  const call = bare(statement.expression);
  if (!ts.isCallExpression(call) || !call.arguments.every(runsNothing)) return false;
  const callee = bare(call.expression);
  if (ts.isIdentifier(callee)) return hookNames.has(callee.text) && !declared().has(callee.text);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const object = bare(callee.expression);
  return ts.isIdentifier(object) && object.text === 'test' && hookNames.has(callee.name.text);
}

/** The names of the variables, parameters, functions, classes and enums of a file, wherever they are. An import is not one. */
export function declaredNamesIn(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const left: ts.Node[] = [file];
  for (let node = left.pop(); node !== undefined; node = left.pop()) {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isBindingElement(node) ||
        ts.isParameter(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isEnumDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, (child) => {
      left.push(child);
    });
  }
  return names;
}

/** A declaration beside the tests of a group that runs nothing. using is not one: it runs something when the group ends. */
export function isQuietDeclaration(statement: ts.Statement): boolean {
  if (ts.isVariableStatement(statement)) {
    const { declarationList } = statement;
    const scope = scopeOf(declarationList);
    if (scope === ts.NodeFlags.Using || scope === ts.NodeFlags.AwaitUsing) return false;
    return declarationList.declarations.every(({ name, initializer }) => patternRunsNothing(name) && runsNothing(initializer));
  }
  if (ts.isClassDeclaration(statement)) return classRunsNothing(statement);
  if (ts.isEnumDeclaration(statement)) return statement.members.every(({ name, initializer }) => nameRunsNothing(name) && runsNothing(initializer));
  return ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);
}

const valueKinds = new Set([
  Kind.Identifier,
  Kind.PrivateIdentifier,
  Kind.ThisKeyword,
  Kind.SuperKeyword,
  Kind.StringLiteral,
  Kind.NoSubstitutionTemplateLiteral,
  Kind.NumericLiteral,
  Kind.BigIntLiteral,
  Kind.RegularExpressionLiteral,
  Kind.TrueKeyword,
  Kind.FalseKeyword,
  Kind.NullKeyword,
  Kind.OmittedExpression,
]);

/** Whether nothing of an expression runs. The inside of a function runs later, or never. */
function runsNothing(node: ts.Expression | undefined): boolean {
  if (node === undefined || valueKinds.has(node.kind) || isFunctionValue(node)) return true;
  if (ts.isMetaProperty(node)) return node.keywordToken === Kind.ImportKeyword;
  if (ts.isClassExpression(node)) return classRunsNothing(node);
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isExpressionWithTypeArguments(node) ||
    ts.isSpreadElement(node) ||
    ts.isTypeOfExpression(node) ||
    ts.isVoidExpression(node) ||
    ts.isPropertyAccessExpression(node)
  ) {
    return runsNothing(node.expression);
  }
  if (ts.isElementAccessExpression(node)) return runsNothing(node.expression) && runsNothing(node.argumentExpression);
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(runsNothing);
  if (ts.isObjectLiteralExpression(node)) return node.properties.every(propertyRunsNothing);
  if (ts.isTemplateExpression(node)) return node.templateSpans.every(({ expression }) => runsNothing(expression));
  if (ts.isPrefixUnaryExpression(node)) {
    return node.operator !== Kind.PlusPlusToken && node.operator !== Kind.MinusMinusToken && runsNothing(node.operand);
  }
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    return !(kind >= Kind.FirstAssignment && kind <= Kind.LastAssignment) && runsNothing(node.left) && runsNothing(node.right);
  }
  if (ts.isConditionalExpression(node)) return [node.condition, node.whenTrue, node.whenFalse].every(runsNothing);
  return isText(node);
}

function propertyRunsNothing(property: ts.ObjectLiteralElementLike): boolean {
  if (ts.isSpreadAssignment(property)) return runsNothing(property.expression);
  return nameRunsNothing(property.name) && (!ts.isPropertyAssignment(property) || runsNothing(property.initializer));
}

function nameRunsNothing(name: ts.PropertyName | undefined): boolean {
  return name === undefined || !ts.isComputedPropertyName(name) || runsNothing(name.expression);
}

function patternRunsNothing(name: ts.BindingName): boolean {
  if (ts.isIdentifier(name)) return true;
  return name.elements.every(
    (element) =>
      ts.isOmittedExpression(element) ||
      (patternRunsNothing(element.name) &&
        runsNothing(element.initializer) &&
        (element.propertyName === undefined || ts.isIdentifier(element.propertyName) || nameRunsNothing(element.propertyName))),
  );
}

function classRunsNothing(node: ts.ClassLikeDeclaration): boolean {
  const bases = (node.heritageClauses ?? []).filter(({ token }) => token === Kind.ExtendsKeyword).flatMap(({ types }) => [...types]);
  return !isDecorated(node) && bases.every(runsNothing) && node.members.every(memberRunsNothing);
}

function memberRunsNothing(member: ts.ClassElement): boolean {
  if (ts.isClassStaticBlockDeclaration(member) || isDecorated(member) || !nameRunsNothing(member.name)) return false;
  return !ts.isPropertyDeclaration(member) || !hasModifier(member, Kind.StaticKeyword) || runsNothing(member.initializer);
}

/** With a decorator of its own, or in one of its parameters. */
function isDecorated(node: ts.Node): boolean {
  if (ts.canHaveDecorators(node) && ts.getDecorators(node) !== undefined) return true;
  return ts.isFunctionLike(node) && node.parameters.some((parameter) => ts.getDecorators(parameter) !== undefined);
}

/** What these methods of a text give is a text, and they run no code when they are given only texts and numbers. */
const methodsThatGiveText = new Set([
  'charAt',
  'concat',
  'normalize',
  'padEnd',
  'padStart',
  'repeat',
  'replace',
  'replaceAll',
  'slice',
  'substring',
  'toLowerCase',
  'toUpperCase',
  'trim',
  'trimEnd',
  'trimStart',
]);

/** A text that is known from what is written: 'a', ['a', b].join(), a constant that is one, and 'a'.trim(). */
function isText(expression: ts.Expression): boolean {
  const node = bare(expression);
  if (ts.isStringLiteralLike(node)) return true;
  if (ts.isTemplateExpression(node)) return runsNothing(node);
  if (ts.isIdentifier(node)) {
    const value = constantBefore(node);
    return value !== undefined && isText(value);
  }
  if (!ts.isCallExpression(node) || !node.arguments.every((argument) => isNumber(bare(argument)) || isText(argument))) return false;
  const callee = bare(node.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const object = bare(callee.expression);
  if (callee.name.text === 'join') return ts.isArrayLiteralExpression(object) && runsNothing(object);
  return methodsThatGiveText.has(callee.name.text) && isText(object);
}

function isNumber(node: ts.Expression): boolean {
  if (ts.isPrefixUnaryExpression(node)) return node.operator === Kind.MinusToken && ts.isNumericLiteral(node.operand);
  return ts.isNumericLiteral(node);
}

/** The value of the const with that name, before it and directly in the same block: nothing can be between them. */
function constantBefore(name: ts.Identifier): ts.Expression | undefined {
  const around = ts.findAncestor(name.parent, isScope);
  if (around === undefined || !(ts.isBlock(around) || ts.isSourceFile(around))) return undefined;
  return around.statements
    .filter((statement) => statement.end <= name.pos)
    .filter(ts.isVariableStatement)
    .filter(({ declarationList }) => scopeOf(declarationList) === ts.NodeFlags.Const)
    .flatMap(({ declarationList }) => [...declarationList.declarations])
    .find((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name.text)?.initializer;
}

/** What can give another meaning to a name: a block, a function, a loop, a switch, a class, an enum, a namespace. */
function isScope(node: ts.Node): boolean {
  return (
    ts.isBlock(node) ||
    ts.isSourceFile(node) ||
    ts.isFunctionLike(node) ||
    ts.isIterationStatement(node, false) ||
    ts.isCaseBlock(node) ||
    ts.isClassLike(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isModuleBlock(node)
  );
}
