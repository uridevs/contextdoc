import { describe, expect, it } from 'vitest';
import { fingerprintOf } from './repository.js';

// ADR-0019, one group per row of its table. Each case is a whole declaration of f, or the
// statements of its body.
type Pair = [before: string, after: string];

const markup = (children: string): string => `const v = <p>${children}</p>;`;

const same: [row: string, pairs: Pair[]][] = [
  ['white space, line ends and comments', [
    ['a(b);', 'a ( /* c */ b ) // d\n;'],
    ['return a + b;', 'return a +\n  b;'],
    ['return;', 'return\n;'],
    ['return /* c */ a', 'return a'],
    ['class A { x\ny }', 'class A { x;\ny; }'],
    ['class A { x = get\ny() {} }', 'class A { x = get; y() {} }'],
    ["class A { 'get'\nx() {} }", "class A { 'get'; x() {} }"],
    ['class A { #get\nx() {} }', 'class A { #get; x() {} }'],
    ['class A { static\n}', 'class A { static; }'],
    ['class A { static get\nx() {} }', 'class A { static  get \n\n  x() {} }'],
  ]],
  ['the semicolon that ends a statement or a member, and an empty statement in a list', [
    ['a(); b()', 'a()\nb();'],
    ['if (a) {}\n;[b].c();', 'if (a) {}\n[b].c();'],
    ['a();; b();', 'a(); b();'],
    ['a;; b', 'a; b'],
    ["a();; 'b'.c();", "a(); 'b'.c();"],
    [";; 'use strict'; a", ";'use strict'; a"],
    ['switch (a) { case 1: ; b(); }', 'switch (a) { case 1: b() }'],
    ['class A { a = 1; b() {}; }', 'class A { a = 1\nb() {} }'],
    ['do a(); while (b);', 'do a()\nwhile (b)'],
  ]],
  ['the comma after the last element', [
    ['a(b,);', 'a(b);'],
    ['return [a, b,];', 'return [a, b];'],
    ['return [, a,];', 'return [, a];'],
    ['return { a, b: 1, };', 'return { a, b: 1 };'],
    ['const { a, b, } = c, [d,] = e;', 'const { a, b } = c, [d] = e;'],
    ['function g(a, b,) {}', 'function g(a, b) {}'],
    ['a(b, /* c */);', 'a(b);'],
  ]],
  ['the quotes of a string', [
    ["return 'a';", 'return "a";'],
    [String.raw`return 'it\'s "a"\n';`, String.raw`return "it's \"a\"\n";`],
    [String.raw`return '\"';`, `return '"';`],
    [String.raw`return '\\\'';`, String.raw`return "\\'";`],
    [`return <a b='c "d"' />;`.replaceAll('"d"', 'd'), 'return <a b="c d" />;'],
  ]],
  ['the quotes of a name that is an identifier', [
    ["return { 'a': 1, b: 2 };", 'return { a: 1, "b": 2 };'],
    ["return { 'a'() {}, get 'if'() {} };", 'return { a() {}, get if() {} };'],
    ["class A { 'a' = 'a'; 'b'() {} }", "class A { a = 'a'; b() {} }"],
    ["const { 'a': b } = c;", 'const { a: b } = c;'],
    ["return { 'ñ_$1': 1 };", 'return { ñ_$1: 1 };'],
  ]],
  ['the parentheses of the only parameter of an arrow function', [
    ['return (a) => a;', 'return a => a;'],
    ['return async (a,) => a;', 'return async a => a;'],
  ]],
  ['the parentheses around markup', [
    ['return (\n  <a />\n);', 'return <a />;'],
    ['return a && (<b>c</b>);', 'return a && <b>c</b>;'],
    ['return () => (<></>);', 'return () => <></>;'],
  ]],
  ['the parentheses around a whole value', [
    ['const a = (b);', 'const a = b;'],
    ['a = (b); c += (d);', 'a = b; c += d;'],
    ['return (a, b);', 'return a, b;'],
    ['a((b), (c));', 'a(b, c);'],
    ['return [(a)];', 'return [a];'],
    ['return { a: (b) };', 'return { a: b };'],
    ['return (a) ? (b) : (c);', 'return a ? b : c;'],
    ['return <a b={(c)}>{(d)}</a>;', 'return <a b={c}>{d}</a>;'],
    ['return () => (a);', 'return () => a;'],
    ['if ((a)) b();', 'if (a) b();'],
    ['((a)).b;', '(a).b;'],
    ['class A { a = (1); }', 'class A { a = 1; }'],
    ['function g(a = (1)) {}', 'function g(a = 1) {}'],
    ['const { a = (1) } = b, [c = (1)] = d;', 'const { a = 1 } = b, [c = 1] = d;'],
    ['a(/* b */ (c));', 'a(c);'],
  ]],
  ['the parentheses that only repeat the precedence', [
    ['return (a === b) && (c < d);', 'return a === b && c < d;'],
    ['return (a && b) || c;', 'return a && b || c;'],
    ['return (a * b) + c;', 'return a * b + c;'],
    ['return (a + b) - c;', 'return a + b - c;'],
  ]],
  ['the layout of the text between tags', [
    [markup('&amp; x'), markup('&amp;\n  x')],
    [markup('a {b}'), markup("a{' '}\n{b}")],
    [markup('a {b}'), markup('\n\n  a{" "}{/* c */}\n  {b}\n')],
    [markup('a b'), markup('\n\ta \t\n\n  b\n')],
    [markup('{a}{b}'), markup('\n{a}\n{b}\n')],
    [markup('{/* a */}'), markup('')],
    [markup('// a'), markup('\n  // a\n')],
  ]],
];

const sameInTypes: [row: string, pairs: Pair[]][] = [
  ['white space, line ends and comments', [
    ['interface f { a: 1\n(): 2 }', 'interface f { a: 1; (): 2 }'],
    ['interface f { get: 1\nx(): 2 }', 'interface f { get: 1; x(): 2 }'],
    ['interface f { a /* c */ (): 1 }', 'interface f { a(): 1 }'],
    ['type f = A /* c */ <B>;', 'type f = A<B>;'],
    ['const f = a\n  .b<T>();', 'const f = a.b<T>();'],
    // The grammar calls the whole declaration "module", like the word after which a line break counts.
    ['module A {}\nb();', 'module A {} b();'],
  ]],
  ['the separators of an interface or an object type', [
    ['interface f { a: 1; b(): 2; }', 'interface f { a: 1, b(): 2 }'],
    ['interface f { a: 1; b(): 2; }', 'interface f { a: 1\nb(): 2 }'],
    ['type f = { a: 1; b: 2; };', 'type f = { a: 1, b: 2 }'],
    ['type f = { [K in A]: B; };', 'type f = { [K in A]: B };'],
  ]],
  ['the comma after the last element', [
    ['enum f { A, B, }', 'enum f { A, B }'],
    ['type f = [A, B,];', 'type f = [A, B];'],
    ['type f<A, B,> = Map<A, B,>;', 'type f<A, B> = Map<A, B>;'],
    ['type f = (a: A,) => B;', 'type f = (a: A) => B;'],
  ]],
  ['the quotes of a name that is an identifier', [
    ["enum f { 'A', 'B' = 'A' }", "enum f { A, B = 'A' }"],
    ["interface f { 'a': 1; 'b'?(): 1 }", 'interface f { a: 1; b?(): 1 }'],
    ["abstract class f { 'a': 1; abstract 'b'(): void }", 'abstract class f { a: 1; abstract b(): void }'],
  ]],
  ['the first | or & of a type', [
    ['type f = | A | B | C;', 'type f = A | B | C;'],
    ['type f = & A & B;', 'type f = A & B;'],
    ['type f = | A;', 'type f = A;'],
    ['type f = {\n a:\n  | A\n  | B }', 'type f = { a: A | B }'],
  ]],
  ['the parentheses around a whole value', [
    ['const f = (a as B);', 'const f = a as B;'],
    ['enum f { A = (1) }', 'enum f { A = 1 }'],
  ]],
];

const different: [row: string, pairs: Pair[]][] = [
  ['the line break after a word that can end there', [
    ['return -a', 'return\n-a'],
    ['return a', 'return /*\n*/ a'],
    ['return -a', 'return // c\n-a'],
    ['return (a)', 'return\n(a)'],
  ]],
  ['the line break after a member called static, get or set', [
    ['class A { static\nx() {} }', 'class A { static; x() {} }'],
    ['class A { get\nx() {} }', 'class A { get; x() {} }'],
    ['class A { set\nx(a) {} }', 'class A { set; x(a) {} }'],
    ['class A { static // c\nx() {} }', 'class A { static; x() {} }'],
    ['class A { @a get\nx() {} }', 'class A { @a get; x() {} }'],
    ['class A { static get\nx() {} }', 'class A { static get; x() {} }'],
  ]],
  ['the empty statement before a string, which is then no directive', [
    ["'use strict'; a", ";'use strict'; a"],
    ["'a'; 'use strict'; b", "'a';; 'use strict'; b"],
    ["'use strict'; a", "; /* c */ 'use strict'\na"],
  ]],
  ['white space inside a string, a template or a regular expression', [
    ["return 'a b';", "return 'a  b';"],
    ['return `${a}\n${b}`;', 'return `${a}${b}`;'],
    ['return ` a`;', 'return `a`;'],
    ['return / a/;', 'return /a/;'],
    ['return <a b="&lt;\n&gt;" />;', 'return <a b="&lt;&gt;" />;'],
  ]],
  ['the semicolon that is a body, or is in the header of a for', [
    ['if (a);b();', 'if (a) b();'],
    ['if (a) b(); else ; c();', 'if (a) b(); else c();'],
    ['while (a); b();', 'while (a) b();'],
    ['for (;;); a();', 'for (;;) a();'],
    ['for (; a;) {}', 'for (a;;) {}'],
    ['for (a;;) {}', 'for (;;a) {}'],
    ['do ; while (a);', 'do {} while (a);'],
    ['a: ; b();', 'a: b();'],
  ]],
  ['the comma that makes a hole', [
    ['return [,];', 'return [];'],
    ['return [1,,];', 'return [1,];'],
    ['return [,,];', 'return [,];'],
    ['return [1,/* a */,];', 'return [1,];'],
  ]],
  ['any other escape, and a template', [
    [String.raw`return '\x61';`, "return 'a';"],
    [String.raw`return '\\n';`, String.raw`return '\n';`],
    ['return `a`;', "return 'a';"],
    [String.raw`return <a b='x\n' />;`, String.raw`return <a b={'x\n'} />;`],
    [String.raw`return <a b="\'" />;`, `return <a b="'" />;`],
  ]],
  ['a computed name, and one that is not an identifier', [
    ["return { ['a']: 1 };", 'return { a: 1 };'],
    ["return { '1': 1 };", 'return { 1: 1 };'],
    ["return { a: 'b' };", 'return { a: b };'],
    ["class A { a = 'b' }", 'class A { a = b }'],
  ]],
  ['the parameter of an arrow function that is not a plain name', [
    ['return (a = 1) => a;', 'return (a) => a;'],
    ['return (...a) => a;', 'return (a) => a;'],
    ['return ({ a }) => a;', 'return (a) => a;'],
    ['return ([a]) => a;', 'return (a) => a;'],
  ]],
  ['the parentheses anywhere else', [
    ['return (a?.b).c;', 'return a?.b.c;'],
    ['return m => ({ a: m });', 'return m => { a: m };'],
    ['return m => (({ a: m }));', 'return m => { a: m };'],
    ['return m => ({ a: m }[0]);', 'return m => { a: m }\n[0];'],
    ["('use strict');", "'use strict';"],
    ['return (a ?? b) || c;', 'return a ?? b;'],
    ['return (a + b) * c;', 'return a + b * c;'],
    ['return a - (b - c);', 'return a - b - c;'],
    ['return a && (b || c);', 'return a && b || c;'],
    ['return a > (b < c);', 'return a > b < c;'],
    ['a((b, c));', 'a(b, c);'],
    ['return [(a, b)];', 'return [a, b];'],
    ['a = (b, c);', 'a = b, c;'],
    ['return (a = b) ? c : d;', 'return a = b ? c : d;'],
    ['return (a ? b : c) ? d : e;', 'return a ? b : c ? d : e;'],
    ['new (a().b)();', 'new a().b();'],
  ]],
  ['the text between tags', [
    [markup('&amp;\n  x'), markup('&amp;x')],
    [markup('x\n  &amp;'), markup('x&amp;')],
    [markup('&lt;\n&gt;'), markup('&lt;&gt;')],
    [markup('&nbsp;\n  items'), markup('&nbsp;items')],
    [markup('x\n{/*c*/}\ny'), markup('x\ny')],
    [markup("a{' '}{b}"), markup('a{b}')],
    [markup("a{'  '}{b}"), markup("a{' '}{b}")],
    // Only spaces and tabs are layout around a line break, and only spaces are joined from a string.
    [markup('\n\u00a0a\n'), markup('\na\n')],
    [markup('\na\u00a0\n'), markup('\na\n')],
    [markup("a{'\t'}{b}"), markup('a\t{b}')],
    [markup(' {a}'), markup('{a}')],
    [markup('// a'), markup('')],
  ]],
  ['what always counts', [
    ['return 1.50;', 'return 1.5;'],
    ['if (a) { b(); }', 'if (a) b();'],
    ['return { a: a };', 'return { a };'],
    ['return new A();', 'return new A;'],
    ['return <a b="c" />;', "return <a b={'c'} />;"],
    ['a(); b();', 'b(); a();'],
    ['class A { a = 1; b = 2 }', 'class A { b = 2; a = 1 }'],
  ]],
];

const differentInTypes: [row: string, pairs: Pair[]][] = [
  ['the line break after a member that is only a name', [
    ['class f { public static\nx() {} }', 'class f { public static; x() {} }'],
    ['class f { get?\nx() {} }', 'class f { get?; x() {} }'],
    ['interface f { get\nx(): T }', 'interface f { get; x(): T }'],
    ['interface f { a\n(): T }', 'interface f { a; (): T }'],
    ["interface f { 'a'\n(): T }", "interface f { 'a'; (): T }"],
    ['interface f { readonly a?\n(): T }', 'interface f { readonly a?; (): T }'],
    ['interface f { a?\n<T>(): T }', 'interface f { a?; <T>(): T }'],
    ['type f = { a\n(): T }', 'type f = { a, (): T }'],
  ]],
  ['the line break before type arguments', [
    ['type f = A /*\n*/ <B>;', 'type f = A<B>;'],
    ['const f = a\n<B>(c);', 'const f = a<B>(c);'],
  ]],
  ['the parameter of an arrow function that is not a plain name', [
    ['const f = (a: 1) => a;', 'const f = (a) => a;'],
    ['const f = (a?) => a;', 'const f = (a) => a;'],
  ]],
  ['the parentheses anywhere else', [
    ['const f = a || ({} as R);', 'const f = (a || {}) as R;'],
    ['const f = a - (b * c ** d as R);', 'const f = a - b * c ** d as R;'],
    ['const f = (a && b satisfies R * c) + d;', 'const f = a && b satisfies R * c + d;'],
    ['const f = (a || b satisfies R > c) && d;', 'const f = a || b satisfies R > c && d;'],
    ['type f = (A | B)[];', 'type f = A | B[];'],
    ['type f = (A);', 'type f = A;'],
  ]],
  ['the space inside a template type', [['type f = `${A}\n${B}`;', 'type f = `${A}${B}`;']]],
  ['what always counts', [
    ['type f = Array<A>;', 'type f = A[];'],
    ['type f = A | B;', 'type f = B | A;'],
    ['type f = A | B;', 'type f = A & B;'],
  ]],
];

const cases = (groups: [string, Pair[]][]): [string, string, string][] =>
  groups.flatMap(([row, pairs]) => pairs.map(([before, after]): [string, string, string] => [row, before, after]));

/** A declaration of f is taken as it is, and anything else is put in the body of one. */
const declaring = (code: string): string =>
  /^(abstract class|class|const|enum|interface|type) f\b/.test(code) ? `export ${code}` : `function f() { ${code}\n}`;

const valueOf = (path: string, code: string): Promise<string> => fingerprintOf(path, declaring(code), 'f');

describe('the fingerprint ignores', () => {
  it.each([
    ...cases(same).flatMap(([row, before, after]) => ['code.tsx', 'code.jsx'].map((path) => [path, row, before, after])),
    ...cases(sameInTypes).map(([row, before, after]) => ['code.tsx', row, before, after]),
  ] as [string, string, string, string][])('in %s, %s: %j and %j', async (path, _, before, after) => {
    expect(await valueOf(path, after)).toBe(await valueOf(path, before));
  });

  it('nothing at the cost of the stack, however deep the code is', async () => {
    const sum = Array.from({ length: 20_000 }, () => '1').join(' + ');
    expect(await valueOf('code.ts', `return (${sum});`)).toBe(await valueOf('code.ts', `return ${sum};`));
  });
});

describe('the fingerprint counts', () => {
  it.each([
    ...cases(different).flatMap(([row, before, after]) => ['code.tsx', 'code.jsx'].map((path) => [path, row, before, after])),
    ...cases(differentInTypes).map(([row, before, after]) => ['code.tsx', row, before, after]),
  ] as [string, string, string, string][])('in %s, %s: %j and %j', async (path, _, before, after) => {
    expect(await valueOf(path, after)).not.toBe(await valueOf(path, before));
  });
});

// The words after which the language ends something at a line break, each one as a keyword.
const wordsThatEnd: [word: string, code: string][] = [
  ['return', 'return ⏎ a;'],
  ['break', 'a: for (;;) break ⏎ a;'],
  ['continue', 'a: for (;;) continue ⏎ a;'],
  ['yield', 'function* g() { yield ⏎ a; }'],
  ['async', 'async ⏎ a => a;'],
  ['using', 'using ⏎ a = b;'],
  ['type', 'type ⏎ A = B;'],
  ['interface', 'interface ⏎ A {}'],
  ['namespace', 'namespace ⏎ A {}'],
  ['module', 'module ⏎ A {}'],
  ['declare', 'declare ⏎ let a;'],
  ['abstract', 'abstract ⏎ class A {}'],
  ['asserts', 'function g(a): asserts ⏎ a {}'],
  ['accessor', 'class A { accessor ⏎ a }'],
  ['readonly', 'class A { readonly ⏎ a }'],
  ['override', 'class A { override ⏎ a }'],
  ['public', 'class A { public ⏎ a }'],
  ['private', 'class A { constructor(private ⏎ a) {} }'],
  ['protected', 'class A { protected ⏎ a }'],
];

describe('a line break that counts', () => {
  it.each(wordsThatEnd)('is the one after %s, inside a comment too', async (_, code) => {
    expect(await valueOf('code.ts', code.replace('⏎', '/*\n*/'))).not.toBe(await valueOf('code.ts', code.replace('⏎', '/* */')));
  });

  it.each(['\r', '\r\n', '\u2028', '\u2029', '\n\n  \n'])('is any that the language knows, and any number of them: %j', async (lineBreak) => {
    const once = await valueOf('code.ts', 'return /*\n*/ a;');
    expect(await valueOf('code.ts', `return /*${lineBreak}*/ a;`)).toBe(once);
    expect(await valueOf('code.ts', `return /*${lineBreak}*/ /*\n*/ a;`)).toBe(once);
  });
});

// Stored fingerprints must not change. A new version of the grammars is accepted only if these stay
// as they are (ADR-0019), so a difference here is never fixed by writing the new value.
const writtenDown: [row: string, path: string, code: string, fingerprint: string][] = [
  ['1, white space and comments', 'code.ts', 'return a + /* b */ b; // c', 'v1:21f257e8aecaf4ab03560637a99f48ef9f2b3551c618efc63e2f62256e15a367'],
  ['1, white space inside a token', 'code.ts', 'return [`a\n${b} `, / c/, " d"];', 'v1:93ac2650dc1a1946ae5f24f630fd35fc6ee3f1e0f850033d02217fc921224351'],
  ['2, semicolons', 'code.ts', 'a();; if (b); for (;;) c()', 'v1:fcabaa47c9f3bfa9a3ebc3c32fd1823474d3027f796a6e6eea35bf35755d9c76'],
  ['2, semicolons of a class', 'code.js', 'class A { a = 1; static b() {}; }', 'v1:b154a0c991f6e45b0c1ce52593773b23229b9871c8a629e68dbbe6e7e427bbe5'],
  ['2, the empty statement before a string', 'code.ts', "'a';; 'use strict'; b;", 'v1:2eb1f8f38295b11211222c3329a0656352d7540135838d2d4ab85173b485560e'],
  ['3, separators of a type', 'code.ts', 'type f = { a: 1; b(): 2, };', 'v1:ca164ee9eab4c151eb0b53094d25dc4ddcd9078798e0cd6bd3bb28a3d2112dee'],
  ['4, commas', 'code.ts', 'a([1, 2,], [1,,],);', 'v1:1221283b897076f9c93d869a563fe2171b0e3b383187600be4e05a188f483af1'],
  ['5, quotes', 'code.ts', String.raw`return 'it\'s "a"\n';`, 'v1:6518ae44d88712c077366e14eb5ed5c2bfb1ea2c10299dfecdd6088a9f81721b'],
  ['6, quoted names', 'code.ts', "return { 'a': 1, ['b']: 2, 'c-d': 3 };", 'v1:f7a2db1bf9659e4e77aebf9e666660bee2be8d847cbcf73f9cab29680224a411'],
  ['6, quoted names of an enum', 'code.ts', "enum f { 'A' = 1, B }", 'v1:04275955e122f70d46ad8a548ac944bfffd7f3b459c86540e11eccffd501d624'],
  ['7, an arrow function in TypeScript', 'code.ts', 'return (a) => (b: 1) => a;', 'v1:72b52bdfa809f16c06911ce5f061f91d3fde86106705ad733fdca5f21487fdab'],
  ['7, an arrow function in JavaScript', 'code.js', 'return (a) => a;', 'v1:054372c700f6cb3c79b2bcc7796b2fcaa977cea899ed53e19c92531bcff06384'],
  ['8, the first | and &', 'code.ts', 'type f = | A | (& B & C);', 'v1:748a29fb72b32aa231af0502dba9d34c47b64a7df337c71beef348e8038cbfb6'],
  ['9, parentheses', 'code.ts', 'return ((a * b) + (c), (d && e) || (f ?? g), (h?.i).j, () => ({}));', 'v1:4fef2e30b3ff46e419cda43aac760ad3dcb7bbfb735a9c9b0206846ea586e1e2'],
  ['9, parentheses around markup', 'code.jsx', 'return (<a b="c" />);', 'v1:19e071eacdab28278ea4386757e44636922fdced0ab2aee085601b40804a36d7'],
  ['10, the text between tags in TypeScript', 'code.tsx', "return <p>\n  a &amp;\n  b{' '}\n  {/* c */}\n  <b>d</b>\n</p>;", 'v1:cac6bbd00142288e32deab00de0c22b79d3987abf47fd78eb27685106b12eca2'],
  ['10, the text between tags in JavaScript', 'code.jsx', "return <p>\n  a &amp;\n  b{' '}\n  {/* c */}\n  <b>d</b>\n</p>;", 'v1:cac6bbd00142288e32deab00de0c22b79d3987abf47fd78eb27685106b12eca2'],
];

// One for each kind of line break that counts, and for each way the grammars write it.
const writtenDownLineBreaks: [kind: string, path: string, code: string, fingerprint: string][] = [
  ['after a word that can end there', 'code.ts', 'return // a\n-a;', 'v1:9269c32895755201d6f4997bf1e2cdd581c3e9c49011782e27825b3ebdf7115f'],
  ['after a word that can end there', 'code.js', 'return\n(a);', 'v1:0a605db0fd84d8b91ef274a42cb93abea1943b9ecb77a227df2f99bb6243ea51'],
  ['after a modifier with a node of its own', 'code.ts', 'class A { public /*\n*/ a; }', 'v1:582c1c243f296ee2f2d367ec9122ddd2c4d963a51e9f99f1d9db5a0dae0c9364'],
  ['after a member called static', 'code.ts', 'class A { static\na() {} }', 'v1:261c94a4bffc8ae53517f0f66f362d1fce36faf6456e96b1e9447b0632567abb'],
  ['after static get in one token', 'code.js', 'class A { static get\na() {} }', 'v1:e3909c31bb9cbac4a5793d4d9fb7478b874bcda11fd52db0de821821d2028f99'],
  ['between a name and the ( of the next member', 'code.ts', 'interface f { a?\n(): 1 }', 'v1:db49c87c26d63184bb3dd656c2f37cb62771919297b9eaac3c87804e0fc96eb9'],
  ['before type arguments', 'code.ts', 'a\n<B>(c);', 'v1:8609764ca2b2d2e0cf54ced787ae7ee55641bafa8a5b493a7e13025625307b6b'],
];

// A string is written as a name only where it is one. That it differs from the name is not enough to
// see it: a name used as a value is another kind of node, so the two would differ in any case.
const stringsAsValues: [after: string, path: string, string: string, name: string, fingerprint: string][] = [
  [':', 'code.ts', "return { a: 'b' };", 'return { a: b };', 'v1:f008348ecf0e32ec4986ed5659d90b85d990c314434758aac37703d53d2f1e39'],
  ['=', 'code.ts', "class A { a = 'b' }", 'class A { a = b }', 'v1:2ad9cb57ed08299803d55e19be14db531b8612b4709df57f131d23bafba47727'],
  ['= in JavaScript', 'code.js', "class A { a = 'b' }", 'class A { a = b }', 'v1:89486debd8bf409e16f1d8d05c42c17223a5bd7ccf9c21a4a9d9a3b63538b888'],
  ['= in an enum', 'code.ts', "enum f { A = 'b' }", 'enum f { A = b }', 'v1:55a5d2deab562e2d91b45dc5f0ded9efbcdae74e09d8c1c83bcd3373a67a9528'],
];

describe('the written-down fingerprint', () => {
  it.each(stringsAsValues)('of a string after %s, in %s, which is not the one of a name', async (_, path, string, name, fingerprint) => {
    expect(await valueOf(path, string)).toBe(fingerprint);
    expect(await valueOf(path, name)).not.toBe(fingerprint);
  });

  it.each(writtenDown)('of row %s, in %s', async (_, path, code, fingerprint) => {
    expect(await valueOf(path, code)).toBe(fingerprint);
  });

  it.each(writtenDownLineBreaks)('of the line break %s, in %s', async (_, path, code, fingerprint) => {
    expect(await valueOf(path, code)).toBe(fingerprint);
  });

  it('of a name that is two things', async () => {
    expect(await fingerprintOf('code.ts', 'export type f = 1;\nconst f = 2;', 'f')).toBe('v1:43f85b397e4c2a9ee85cc6052c00aef7267257f0068985735d52c780a69e848e');
  });
});
