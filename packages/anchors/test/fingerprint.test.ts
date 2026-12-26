import { describe, expect, it } from 'vitest';
import { fingerprintOf, problemOf } from './repository.js';

// ADR-0019, one group per row of its table, and what ADR-0023 changes in it. Each case is a whole declaration of f, or the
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
    ['if ((a, b)) c();', 'if (a, b) c();'],
    ['while ((a)) b();', 'while (a) b();'],
    ['do a(); while ((b));', 'do a(); while (b);'],
    ['switch ((a)) {}', 'switch (a) {}'],
    ['for ((a); (b); c) {}', 'for (a; (b); c) {}'],
    ['new A((b));', 'new A(b);'],
    ['return [((a, b))];', 'return [(a, b)];'],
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
    ['module A {}\nb();', 'module A {} b();'],
    ['class f { get?\nx() {} }', 'class f { get?; x() {} }'],
    ['const f = a\n<B>(c);', 'const f = a<B>(c);'],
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
  ['the comma that no bracket closes', [
    ['const a = 1,\nconst b = 2', 'const a = 1;\nconst b = 2'],
    ['let a,', 'let a'],
    ['for (let a = 1,;;) b();', 'for (let a = 1;;) b();'],
    ['class A extends B, {}', 'class A extends B {}'],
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
    ['throw (a);', 'throw a;'],
    ['for (; (a);) {}', 'for (; a;) {}'],
    ['return (a = b, c) ? d : e;', 'return a = b, c ? d : e;'],
    ['return (() => a) ? b : c;', 'return () => a ? b : c;'],
    ['return a ** (b ** c);', 'return a ** b ** c;'],
    ['return (a ?? b) ?? c;', 'return a ?? b ?? c;'],
    ['return a / (b * c);', 'return a / b * c;'],
    ['a((b, c), d);', 'a(b, c, d);'],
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
    ['interface f { get\nx(): T }', 'interface f { get; x(): T }'],
    ['interface f { a\n(): T }', 'interface f { a; (): T }'],
    ["interface f { 'a'\n(): T }", "interface f { 'a'; (): T }"],
    ['interface f { readonly a?\n(): T }', 'interface f { readonly a?; (): T }'],
    ['interface f { a?\n<T>(): T }', 'interface f { a?; <T>(): T }'],
    ['type f = { a\n(): T }', 'type f = { a, (): T }'],
  ]],
  // Gaps of the reader before this one, written down in ADR-0019 and closed by the end of ADR-0023.
  ['the line break that ends a statement or a member, also inside a comment', [
    ['class f { m() { let a: T[b]; } }', 'class f { m() { let a: T /*\n*/ [b]; } }'],
    ['class f { m() { a <b> c; } }', 'class f { m() { a <b>\nc; } }'],
    ['class f { m() { a as (b); } }', 'class f { m() { a /*\n*/ as (b); } }'],
  ]],
  ['the comma that no bracket closes', [
    ['class f implements A, {}', 'class f implements A {}'],
    ['interface f extends A, {}', 'interface f extends A {}'],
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

// The words after which the language ends something at a line break. There is no list of them in the
// product: each statement and each member has its end (ADR-0023).
const wordsThatEnd: [word: string, code: string][] = [
  ['return', 'return ⏎ a;'],
  ['break', 'a: for (;;) break ⏎ a;'],
  ['continue', 'a: for (;;) continue ⏎ a;'],
  ['yield', 'function* g() { yield ⏎ a; }'],
  ['async', 'async ⏎ a => a;'],
  ['using', 'using ⏎ a = b;'],
  ['type', 'type ⏎ A = B;'],
  ['declare', 'declare ⏎ let a;'],
  ['abstract', 'abstract ⏎ class A {}'],
  ['accessor', 'class A { accessor ⏎ a }'],
  ['readonly', 'class A { readonly ⏎ a }'],
  ['override', 'class A { override ⏎ a }'],
  ['public', 'class A { public ⏎ a }'],
  ['private', 'class A { private ⏎ a }'],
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

  // There the language does not go on with something else: it has no program for that text.
  it.each([
    ['interface', 'interface ⏎ A {}'],
    ['namespace', 'namespace ⏎ A {}'],
    ['module', 'module ⏎ A {}'],
    ['asserts', 'function g(a): asserts ⏎ a {}'],
    ['the private of a parameter', 'class A { constructor(private ⏎ a) {} }'],
    ['a type, before its arguments', 'type A = B ⏎ <C>;'],
  ])('makes the file unreadable after %s', async (_, code) => {
    expect(await problemOf('code.ts', declaring(code.replace('⏎', '/*\n*/')), 'f')).toMatch(/^f in code\.ts cannot be read: line 2: /);
    expect(await valueOf('code.ts', code.replace('⏎', '/* */'))).toMatch(/^ts1:/);
  });
});

// Stored fingerprints must not change. A new version of the compiler is accepted only if these stay as
// they are (ADR-0023): if one differs, the rules become ts2, and it is never fixed by writing the new
// value here.
const writtenDown: [row: string, path: string, code: string, fingerprint: string][] = [
  ['1, white space and comments', 'code.ts', 'return a + /* b */ b; // c', 'ts1:a974ccab2d73cfbccc28766eadbd8d71d5ecaf3bfc826b59e301cec6d53d6b84'],
  ['1, white space inside a token', 'code.ts', 'return [`a\n${b} `, / c/, " d"];', 'ts1:f8baf241958457d4a19aa67450a1355ae99fc73d9be89fa0d1e5602b6f2eb928'],
  ['2, semicolons', 'code.ts', 'a();; if (b); for (;;) c()', 'ts1:ae634d4c83868f70d46efdc468ae9bf5d57215ca0e017f791b774fa7f510d31b'],
  ['2, semicolons of a class', 'code.js', 'class A { a = 1; static b() {}; }', 'ts1:a84dc0a4a8fbc731ef19cfb5484a6dc4d8a44899adbc4ebaa510ba86441666c5'],
  ['2, the empty statement before a string', 'code.ts', "'a';; 'use strict'; b;", 'ts1:8ae05b0e2dc2d6c87ea2418e168cb2fa54a2a37b7dae512208db01f9be532cb9'],
  ['3, separators of a type', 'code.ts', 'type f = { a: 1; b(): 2, };', 'ts1:bd0bb0f5827a41b373d48c327acc9a81537e58d56513aa0d0a5ab654c0b40a28'],
  ['4, commas', 'code.ts', 'a([1, 2,], [1,,],);', 'ts1:7e5fb1e48f2983a58db6025a3b171a15adfb39b55a14df33cf1c560b7a140fcc'],
  ['5, quotes', 'code.ts', String.raw`return 'it\'s "a"\n';`, 'ts1:82cfe6487b68ddb7d8a4872f0df7a150b9162ac0a18a5d41404e97a0f5369540'],
  ['6, quoted names', 'code.ts', "return { 'a': 1, ['b']: 2, 'c-d': 3 };", 'ts1:cb5451e8af25185e9cbabe1992d44744deb96e9bc0c201103c41e1867296fb4d'],
  ['6, quoted names of an enum', 'code.ts', "enum f { 'A' = 1, B }", 'ts1:aafc824f65c82c5cca8a578b8b6ef95d3e9c88be1d639f35e632f0be33ca1d1a'],
  ['7, an arrow function in TypeScript', 'code.ts', 'return (a) => (b: 1) => a;', 'ts1:de41452712a22b211b50366d345fcc0f9b7f4890bab050f54d32328d5dcc79a9'],
  ['7, an arrow function in JavaScript', 'code.js', 'return (a) => a;', 'ts1:a38917b2e3c2a8fab0dbcf3590380289d72723cdb756fc4353dbd269f5b6c3e0'],
  ['8, the first | and &', 'code.ts', 'type f = | A | (& B & C);', 'ts1:2247361c1bb826eca00d98207f19582d0bc1ddb61a7f9f6f70dced38836c4631'],
  ['9, parentheses', 'code.ts', 'return ((a * b) + (c), (d && e) || (f ?? g), (h?.i).j, () => ({}));', 'ts1:5308cb55948b6b10699b557c675c0471038c1c25b14a48d5375a4c5d4bf55414'],
  ['9, parentheses of the header of a statement', 'code.ts', 'if ((a)) return ((b, c)); for ((a); (b = 1); (c)) {}', 'ts1:69cea2ea65b9fb51e988c5fc118838843e992aa81c38960d6f03a1f7118eee63'],
  ['9, parentheses around markup', 'code.jsx', 'return (<a b="c" />);', 'ts1:2ac511059a7dd469849bb3f69697b8e4c9897177fe0fb682eea08120843ab71d'],
  ['10, the text between tags in TypeScript', 'code.tsx', "return <p>\n  a &amp;\n  b{' '}\n  {/* c */}\n  <b>d</b>\n</p>;", 'ts1:16754921b20d665acb3e49d2dfc50a47c20af5b993b6be8e7cd51772b6dcf33f'],
  ['10, the text between tags in JavaScript', 'code.jsx', "return <p>\n  a &amp;\n  b{' '}\n  {/* c */}\n  <b>d</b>\n</p>;", 'ts1:16754921b20d665acb3e49d2dfc50a47c20af5b993b6be8e7cd51772b6dcf33f'],
];

// One for each kind of line break that counts, and for where it can be.
const writtenDownLineBreaks: [kind: string, path: string, code: string, fingerprint: string][] = [
  ['after a word that can end there', 'code.ts', 'return // a\n-a;', 'ts1:0c1596bd882b7617c5cc5f81cb8c6228db3abf217bbd9e10ecd9c57d7df25592'],
  ['after a word that can end there', 'code.js', 'return\n(a);', 'ts1:0cbc736ad942c00f2514193cd063267b6a7e2db49f42e17b8859ca83cf2328c9'],
  ['after a modifier with a node of its own', 'code.ts', 'class A { public /*\n*/ a; }', 'ts1:711f30a5bd2ae8ec92e3c7c599f9706fb3b0603ecf6af38e8aed0a5197e7538a'],
  ['after a member called static', 'code.ts', 'class A { static\na() {} }', 'ts1:435664d264fdcb91ce82e1c7b1663da43a7812ef556140904f3054b3986691c9'],
  ['after static get in one token', 'code.js', 'class A { static get\na() {} }', 'ts1:c9b1c9d0098dc25914416ea8595cb6ccfbcb8881fa78e44c4dfae565aa456065'],
  ['between a name and the ( of the next member', 'code.ts', 'interface f { a?\n(): 1 }', 'ts1:2890852df36accec0e790dd831653eee8e1adff61f0c7c5af03e917303f696c5'],
  ['after a type', 'code.ts', 'let a: T\n[b];', 'ts1:32b1ac495babcaed3f37495bb7233473f5b265f8e034c722125582414240cfda'],
  ['before type arguments', 'code.ts', 'a\n<B>(c);', 'ts1:13e5ccfd0aa58425f5c251ffafb880f59538ecd3e072b800839bf929d5ff6ce4'],
];

// A string is written as a name only where it is one. That it differs from the name is not enough to
// see it: a name used as a value is another kind of node, so the two would differ in any case.
const stringsAsValues: [after: string, path: string, string: string, name: string, fingerprint: string][] = [
  [':', 'code.ts', "return { a: 'b' };", 'return { a: b };', 'ts1:582a31c49e5a428401a6c359a90b268aaa1b289f2c8e26dc635367c42f10cc6f'],
  ['=', 'code.ts', "class A { a = 'b' }", 'class A { a = b }', 'ts1:40623091769698cc16db4ae0d306f7ba38899546f5bce34226e37d3e6db5a80a'],
  ['= in JavaScript', 'code.js', "class A { a = 'b' }", 'class A { a = b }', 'ts1:40623091769698cc16db4ae0d306f7ba38899546f5bce34226e37d3e6db5a80a'],
  ['= in an enum', 'code.ts', "enum f { A = 'b' }", 'enum f { A = b }', 'ts1:afac7086830ac0d417d166d04659dec101e0e6c24a635a9943a5c709ec6712a3'],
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
    expect(await fingerprintOf('code.ts', 'export type f = 1;\nconst f = 2;', 'f')).toBe('ts1:d3325a9da8708ce5e5111713fa41e4e402bc37714bb779c730df5ce405cf157a');
  });
});
