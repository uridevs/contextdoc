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
