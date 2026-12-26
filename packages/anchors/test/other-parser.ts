import { parseSync } from 'vite';

// What another parser, oxc, reads in the same text. It is written by other people, so it does not
// share the mistakes of the reader (ADR-0023). It comes with vite, which the tests already need.

/** A node of its tree. What each kind has is not declared here: it is looked at as it comes. */
export interface OtherNode {
  type: string;
  start: number;
  end: number;
  [part: string]: unknown;
}

/** The tree of a program, or undefined when it does not accept the text. */
export function otherTree(path: string, code: string): OtherNode | undefined {
  const lang = /\.d\.[mc]?ts$/.test(path) ? 'dts' : /tsx$/.test(path) ? 'tsx' : /ts$/.test(path) ? 'ts' : 'jsx';
  const { program, errors } = parseSync(path, code, { lang, astType: lang === 'jsx' ? 'js' : 'ts', preserveParens: false });
  return errors.length > 0 ? undefined : (program as unknown as OtherNode);
}

const isNode = (value: unknown): value is OtherNode => typeof value === 'object' && value !== null && typeof (value as OtherNode).type === 'string';
const nodesIn = (value: unknown): OtherNode[] => (Array.isArray(value) ? value.filter(isNode) : []);
const textIn = (node: OtherNode, part: string): string => (typeof node[part] === 'string' ? node[part] : '');
const isString = (node: unknown): boolean => isNode(node) && node.type === 'Literal' && typeof node['value'] === 'string';
const isIdentifier = (text: string): boolean => /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(text);

/** The tree with no positions and nothing of what ADR-0019 calls layout: two programs have the same one when they are the same. */
export function meaningOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(meaningOf);
  if (value instanceof RegExp || typeof value === 'bigint') return String(value);
  if (!isNode(value)) {
    return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value).map(([key, part]) => [key, meaningOf(part)])) : value;
  }
  const node = value;
  // | A and & A are A.
  if (node.type === 'TSUnionType' || node.type === 'TSIntersectionType') {
    const [only, another] = nodesIn(node['types']);
    if (only !== undefined && another === undefined) return meaningOf(only);
  }
  const meaning: Record<string, unknown> = {};
  for (const [key, part] of Object.entries(node)) {
    if (['start', 'end', 'range', 'loc', 'parent'].includes(key)) continue;
    if ((key === 'body' || key === 'consequent') && Array.isArray(part)) {
      const statements = nodesIn(part);
      meaning[key] = statements.filter((one, index) => one.type !== 'EmptyStatement' || isStringAlone(statements[index + 1])).map(meaningOf);
    } else if ((key === 'key' || (key === 'id' && node.type === 'TSEnumMember')) && node['computed'] !== true && isNode(part)) {
      const name = part.type === 'Identifier' ? part['name'] : part['value'];
      meaning[key] = typeof name === 'string' && isIdentifier(name) ? { name } : meaningOf(part);
    } else if (key === 'children' && node.type.startsWith('JSX')) {
      meaning[key] = shownIn(nodesIn(part));
    } else {
      meaning[key] = meaningOf(part);
    }
  }
  if (isString(node)) {
    const raw = textIn(node, 'raw');
    meaning['raw'] = /^['"]/.test(raw) ? raw.slice(1, -1).replace(/\\(['"])/g, '$1') : raw;
  }
  if (typeof node['directive'] === 'string') meaning['directive'] = 'yes';
  return meaning;
}

function isStringAlone(statement: OtherNode | undefined): boolean {
  return statement?.type === 'ExpressionStatement' && isString(statement['expression']);
}

/** The text between tags as it is shown, with the {' '} in it, and what is between two texts. */
function shownIn(children: readonly OtherNode[]): unknown[] {
  const shown: unknown[] = [];
  let text = '';
  for (const child of children) {
    const inside = child['expression'];
    if (child.type === 'JSXText') text += shownText(textIn(child, 'raw') || textIn(child, 'value'));
    else if (child.type === 'JSXExpressionContainer' && isNode(inside) && inside.type === 'JSXEmptyExpression') continue;
    else if (child.type === 'JSXExpressionContainer' && isNode(inside) && /^['"] +['"]$/.test(textIn(inside, 'raw'))) text += textIn(inside, 'value');
    else {
      shown.push(text, meaningOf(child));
      text = '';
    }
  }
  return [...shown, text].filter((one) => one !== '');
}

function shownText(raw: string): string {
  const lines = raw.split(/\r\n?|\n/);
  return lines
    .map((line, index) => line.slice(index === 0 ? 0 : line.search(/[^ \t]|$/)))
    .map((line, index) => (index === lines.length - 1 ? line : line.replace(/[ \t]+$/, '')))
    .filter((line) => line !== '')
    .join(' ');
}

/** Something declared: its name, where that starts, and where the declaration ends. */
export interface OtherDeclaration {
  name: string;
  start: number;
  end: number;
}

/** What a file declares, and the members of its classes and interfaces as Owner.member. */
export function otherDeclarations(program: OtherNode, code: string): OtherDeclaration[] {
  const all: OtherDeclaration[] = [];
  const add = (id: unknown, end: number): void => {
    if (isNode(id) && id.type === 'Identifier') all.push({ name: textIn(id, 'name'), start: id.start, end });
  };
  const addPattern = (pattern: unknown, end: number): void => {
    if (!isNode(pattern)) return;
    add(pattern, end);
    addPattern(pattern['left'] ?? pattern['argument'], end);
    for (const property of nodesIn(pattern['properties'])) addPattern(property['value'] ?? property['argument'], end);
    for (const element of nodesIn(pattern['elements'])) addPattern(element, end);
  };
  const addVariables = (node: OtherNode): void => {
    for (const declared of nodesIn(node['declarations'])) {
      addPattern(declared['id'], declared.end);
      const [id, value] = [declared['id'], declared['init']];
      if (isNode(id) && id.type === 'Identifier' && isNode(value) && value.type === 'ClassExpression') addMembers(textIn(id, 'name'), value['body']);
    }
  };
  const addMembers = (owner: string, body: unknown): void => {
    if (isNode(body)) all.push(...nodesIn(body['body']).flatMap((member) => membersIn(member, code)).map((one) => ({ ...one, name: `${owner}.${one.name}` })));
  };
  /** A var and a function in a block belong to the file. */
  const addFromInside = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(addFromInside);
    if (!isNode(value)) return;
    if (value.type === 'FunctionDeclaration' && value['async'] !== true && value['generator'] !== true) add(value['id'], value.end);
    if (/Function|^Class|^TSModule/.test(value.type)) return;
    if (value.type === 'VariableDeclaration' && value['kind'] === 'var') {
      for (const declared of nodesIn(value['declarations'])) addPattern(declared['id'], declared.end);
    }
    for (const [key, part] of Object.entries(value)) if (key !== 'parent') addFromInside(part);
  };

  for (const written of nodesIn(program['body'])) {
    let statement = written;
    if (/^Export(Named|Default)Declaration$/.test(statement.type) && isNode(statement['declaration'])) statement = statement['declaration'];
    while (statement.type === 'LabeledStatement' && isNode(statement['body'])) statement = statement['body'];
    const { type, end } = statement;
    const id = statement['id'];
    if (type === 'VariableDeclaration') addVariables(statement);
    else if (/^(FunctionDeclaration|TSDeclareFunction|TSTypeAliasDeclaration|TSEnumDeclaration)$/.test(type)) add(id, end);
    else if (type === 'ClassDeclaration' || type === 'TSInterfaceDeclaration') {
      add(id, end);
      if (isNode(id)) addMembers(textIn(id, 'name'), statement['body']);
    } else if (type === 'TSModuleDeclaration' && statement['kind'] !== 'global') {
      let first = id;
      while (isNode(first) && first.type === 'TSQualifiedName') first = first['left'];
      add(first, end);
    } else if (type === 'TSImportEqualsDeclaration') {
      const from = statement['moduleReference'];
      if (isNode(from) && from.type !== 'TSExternalModuleReference') add(id, end);
    } else if (type !== 'TSGlobalDeclaration') addFromInside(statement);
  }
  return all;
}

function membersIn(member: OtherNode, code: string): OtherDeclaration[] {
  const { key, end } = { key: member['key'], end: member.end };
  if (!isNode(key)) return [];
  if (member['kind'] === 'constructor') {
    const fields = (isNode(member['value']) ? nodesIn(member['value']['params']) : [])
      .filter(({ type }) => type === 'TSParameterProperty')
      .flatMap((parameter) => {
        const inner = parameter['parameter'];
        const id = isNode(inner) && inner.type === 'AssignmentPattern' ? inner['left'] : inner;
        return isNode(id) ? [{ name: textIn(id, 'name'), start: id.start, end: parameter.end }] : [];
      });
    return [{ name: 'constructor', start: member.start, end }, ...fields];
  }
  const text = isString(key) ? textIn(key, 'value') : undefined;
  if (text !== undefined && isIdentifier(text)) return [{ name: text, start: key.start, end }];
  if (member['computed'] !== true) {
    const name = key.type === 'PrivateIdentifier' ? `#${textIn(key, 'name')}` : key.type === 'Identifier' ? textIn(key, 'name') : code.slice(key.start, key.end);
    return [{ name, start: key.start, end }];
  }
  const start = code.lastIndexOf('[', key.start);
  return [{ name: withoutLayout(code, start, code.indexOf(']', key.end) + 1, key), start, end }];
}

/** A text without comments or white space, but for what is inside a string, a template or a regular expression of the node. */
function withoutLayout(code: string, start: number, end: number, node: OtherNode): string {
  const layout = /\/\*[^]*?\*\/|\/\/.*|\s/g;
  let text = '';
  let at = start;
  for (const whole of wholeIn(node).sort((one, other) => one.start - other.start)) {
    text += code.slice(at, whole.start).replace(layout, '') + code.slice(whole.start, whole.end);
    at = whole.end;
  }
  return text + code.slice(at, end).replace(layout, '');
}

function wholeIn(value: unknown): OtherNode[] {
  if (Array.isArray(value)) return value.flatMap(wholeIn);
  if (!isNode(value)) return [];
  if (value.type === 'Literal' || value.type === 'TemplateElement') return [value];
  return Object.entries(value).flatMap(([key, part]) => (key === 'parent' ? [] : wholeIn(part)));
}
