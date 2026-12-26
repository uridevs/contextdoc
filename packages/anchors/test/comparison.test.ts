import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Reading, Token } from '../src/reader.js';
import { membersOf, topDeclarations } from '../src/typescript/names.js';
import { parse } from '../src/typescript/parse.js';
import { reader } from '../src/typescript/reader.js';
import { cut } from '../src/typescript/tokens.js';
import { valueOfFile } from '../src/value.js';
import { meaningOf, otherDeclarations, otherTree } from './other-parser.js';

// ADR-0023, "When a language is good enough", in a short form: a part of the comparison with another
// parser that was made to accept the reader. With COMPARE_ALL=1 it is all of it, which takes about
// a minute, in the memory that Node takes by itself: it is there for whoever changes the version of
// the compiler.
const all = process.env['COMPARE_ALL'] === '1';
const timeout = all ? 3_600_000 : 20_000;

/** One of each so many, always the same ones. */
const some = <T>(items: readonly T[], each: number): T[] => (all ? [...items] : items.filter((_, index) => index % each === 0));

describe('the names of published files', () => {
  interface Found {
    name: string;
    line: number;
    kind: string;
    /** Where its last token ends. */
    end: number;
  }

  const packages = join(import.meta.dirname, '../../../node_modules/.pnpm');
  const published = readdirSync(packages, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|mts|cts|tsx|js|mjs|cjs|jsx)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  // pnpm links each package from the ones that use it, so the same file is found by several paths.
  const files = [...new Set(some(published, 40).map((path) => realpathSync(path)))].filter((path) => statSync(path).size < (all ? 1_500_000 : 100_000));

  function namesIn(path: string, code: string): Found[] | undefined {
    const file = parse(basename(path), code);
    if ('error' in file) return undefined;
    const pieces = cut(file);
    return topDeclarations(file, pieces).flatMap((declared) => {
      const members = declared.owner === undefined ? [] : membersOf(declared.owner, file, pieces);
      return [declared, ...members.map((member) => ({ ...member, name: `${declared.name}.${member.name}` }))].map(({ name, line, kind, spans }) => {
        const [from, to] = spans.at(-1) ?? [0, 0];
        const last = pieces.tokens.slice(from, to).findLast(({ start, end }) => end > start);
        return { name, line, kind, end: last?.end ?? 0 };
      });
    });
  }

  /** What one of the two finds and the other does not, or finds with another end. */
  function differences(path: string, code: string, mine: readonly Found[], theirs: readonly Omit<Found, 'kind'>[]): string[] {
    const shown = (list: readonly Omit<Found, 'kind'>[]): string[] =>
      list.map(({ name, line, end }) => `${name}, line ${String(line)}, to ${String(endOfCode(code, end))}`);
    const [a, b] = [shown(mine), shown(theirs)];
    return [...a.filter((one) => !b.includes(one)), ...b.filter((one) => !a.includes(one))].map((one) => `${path}: ${one}`);
  }

  const spoilt: [what: string, spoil: (found: Found[]) => Found[]][] = [
    ['leaves the getters out', (found) => found.filter(({ kind }) => !kind.endsWith('getter'))],
    ['leaves the interfaces and the types out', (found) => found.filter(({ kind }) => kind !== 'type')],
    ['ends a declaration before its end', (found) => found.map((one) => (one.kind === 'function' ? { ...one, end: one.end - 1 } : one))],
    ['finds a name that is not there', (found) => [...found, ...found.slice(0, 1).map((one) => ({ ...one, name: 'other' }))]],
  ];

  /** All the files, once for all the tests. Of each file only the differences are kept. */
  let compared: { names: number; different: string[]; ofSpoilt: number[] } | undefined;
  function compare(): NonNullable<typeof compared> {
    if (compared !== undefined) return compared;
    const result = { names: 0, different: [] as string[], ofSpoilt: spoilt.map(() => 0) };
    for (const path of files) {
      const code = readFileSync(path, 'utf8');
      const tree = otherTree(path, code);
      const mine = namesIn(path, code);
      if (mine === undefined || tree === undefined) {
        if (mine !== tree) result.different.push(`${path}: only one of them reads it`);
        continue;
      }
      const lineAt = linesOf(code);
      const theirs = otherDeclarations(tree, code).map(({ name, start, end }) => ({ name, line: lineAt(start), end }));
      result.names += theirs.length;
      result.different.push(...differences(path, code, mine, theirs));
      result.ofSpoilt = result.ofSpoilt.map((count, index) => count + differences(path, code, spoilt[index]?.[1](mine) ?? [], theirs).length);
    }
    return (compared = result);
  }

  it('are the same for both parsers', { timeout }, () => {
    const { names, different } = compare();
    expect(different).toEqual([]);
    expect(names).toBeGreaterThan(500);
  });

  // Few files have a name like these, and which ones are compared depends on what is installed.
  it.each([
    ["['a b']", "['a b']"],
    ["[ /* c */ 'a  b' ]", "['a  b']"],
    ["[k( 'a // b', \"/* c */\" )]", "[k('a // b',\"/* c */\")]"],
    ['[`a ${ b } c`]', '[`a ${b} c`]'],
    ['[/a b/ . source]', '[/a b/.source]'],
    ['[ Symbol . iterator ]', '[Symbol.iterator]'],
  ])('are the same for both parsers in %s', (written, name) => {
    const code = `class C { ${written}() {} }`;
    const tree = otherTree('x.ts', code);
    expect(tree && otherDeclarations(tree, code).map((one) => one.name)).toEqual(['C', `C.${name}`]);
    expect(namesIn('x.ts', code)?.map((one) => one.name)).toEqual(['C', `C.${name}`]);
  });

  it.each(spoilt.map(([what], index): [string, number] => [what, index]))('are different for a reader that %s', { timeout }, (_, index) => {
    expect(compare().ofSpoilt[index]).toBeGreaterThan(0);
  });
});

/** The line of a position. The \r\n of a file is read as \n, and here it is read as it is. */
function linesOf(code: string): (position: number) => number {
  const starts = [0, ...[...code.matchAll(/\r\n?|[\n\u2028\u2029]/g)].map((found) => found.index + found[0].length)];
  return (position) => starts.findLastIndex((start) => start <= position) + 1;
}

/** A parser may take the ; and what is around it as part of a declaration. */
function endOfCode(code: string, end: number): number {
  let at = end;
  while (at > 0 && /[\s;,]/.test(code[at - 1] ?? '')) at -= 1;
  return at;
}

const statements = [
  'a', 'a()', 'a.b', 'return', 'return a', 'break l', 'continue l', 'throw a', 'debugger', 'let a', 'let', 'var a', 'const a = b', 'const a = b<C>', 'const a = b<C>()',
  'a<b', 'a<b>', 'a as B', 'a as B<C>', 'a as typeof b', 'a as keyof B', 'a!', 'a++', 'a--', '-a', '/a/', 'a = 1', 'a = b +', 'type', 'type A = B', 'type A = typeof b',
  'type A = B<C>', 'type A = B |', 'type A = keyof', 'type A = import("a")', 'type A = asserts', 'interface A {}', 'namespace A {}', 'module', 'namespace', 'declare',
  'declare let a', 'declare function a()', 'abstract', 'abstract class A {}', 'class A {}', 'class A { b }', 'function a() {}', 'function a()', 'async', 'async function a() {}',
  'using', 'using a = b', 'await', 'await a', 'yield', 'yield a', 'enum A {}', '{}', '{ a }', 'if (a) b', 'if (a) {} else b', 'if (a) {}', 'if (a)', 'else', 'while (a)',
  'for (;;)', 'for (a of b) c', 'do a; while (b)', 'l: a', 'l:', "'a'", "'use strict'", '`a`', '(a)', '(a, b)', '[a]', '[', '<b/>', '<B>a', '<T>(a) => b', '=> a', 'a => a',
  'a => {}', '(a): b => c', '...', '? b : c', ': c', '. b', '?.b', '!b', '+ b', '* b', 'in b', 'instanceof b', 'of', 'as B', 'satisfies B', 'extends B', '| B', '& B', 'is B',
  'get', 'set', 'static', 'accessor', 'readonly', 'import a = B.C', 'import "a"', 'import { a } from "b"', 'import a from "b" with { c: "d" }', 'export { a }',
  'export { a as b }', 'export * from "a"', 'export default a', 'export default class {}', 'export = a', 'export let a', 'export', '@a class B {}', '@a', '#a', 'new a', 'new a()',
  'import("a")', 'import.meta', 'super.a', 'this', 'null', '1', '1.', '.5', '{ a: b }', ', b', ';', '',
];

const members = [
  'a', 'a?', 'a!: B', 'a: B', 'a = 1', 'a: B = 1', 'a()', 'a() {}', 'a(): B', 'a?(): B', 'static', 'static a', 'static a() {}', 'static {}', 'get', 'get a() {}', 'get a(): B',
  'set', 'set a(b) {}', 'static get', 'static get a() {}', 'async', 'async a() {}', '*a() {}', '*', 'async *a() {}', 'readonly', 'readonly a', 'public', 'public a', 'private',
  'private a', 'private #a', '#a', '#a() {}', 'protected', 'declare', 'declare a', 'abstract', 'abstract a', 'abstract a()', 'override', 'override a', 'accessor', 'accessor a',
  "'a'", "'a'() {}", '1', '[a]', '[a]: B', '[a: B]: C', '[a]() {}', '(): A', '<T>(): A', 'new (): A', 'new', 'constructor()', 'constructor() {}', 'constructor(private a) {}',
  '@a', '@a b', '@a() b', 'in', 'a in b', 'a = b', 'a = b<C>', 'a = () => {}', 'a: B | C', 'a: B[]', 'a: typeof b', 'a: () => B', ';', ',', '',
];

const expressions = [
  'a', 'a, b', 'a = b', 'a += b', 'a ? b : c', 'a => b', '(a) => b', 'async a => b', 'a => ({})', 'a => {}', 'yield a', 'yield', 'await a', '-a', '!a', 'typeof a', 'void a',
  'a++', '--a', 'a ** b', 'a * b', 'a / b', 'a % b', 'a + b', 'a - b', 'a << b', 'a < b', 'a > b', 'a in b', 'a instanceof b', 'a === b', 'a & b', 'a ^ b', 'a | b', 'a && b',
  'a || b', 'a ?? b', 'a.b', 'a?.b', 'a?.b.c', 'a!', 'a()', 'a?.()', 'new a', 'new a()', 'new a.b()', 'a`b`', '{}', '{ a: b }', '{ a }', '{ a: b }[c]', '[a]', '[, a]',
  'function () {}', 'function a() {}', 'class {}', 'class a {}', '/a/g', "'use strict'", '1', '`a`', 'import("a")', '...a', 'let', 'async', 'a as B', 'a as B<C>', 'a as B < c',
  'a satisfies B', '<B>a', 'a<B>', 'a<B>(c)', 'a as B * c', 'a * b as C', 'a as () => B', 'a as B | C', '<b/>', '<b>c</b>', '<></>', 'a, b as C', 'a !== b as C', 'a < b > c',
];

const places = [
  '$', '$;d', 'd($)', 'd($, e)', 'd(e, $)', 'd?.($)', 'new d($)', 'new $()', 'new $', '$()', '$.d', '$?.d', '$[d]', 'd[$]', '$`d`', '[$]', '[$, d]', '[...$]', '({ d: $ })',
  '({ [$]: d })', '({ ...$ })', 'd = $', 'd += $', '$ = d', 'const d = $', 'const d = $, e = 1', 'const { d = $ } = e', 'return $', 'throw $', 'return $, d', 'if ($) d',
  'while ($) d', 'do d; while ($)', 'switch ($) { case $: }', 'for ($;;) d', 'for (;$;$) d', 'for (d of $) e', 'for (d in $) e', 'for (const d = $;;) e', '$ ? d : e',
  'd ? $ : e', 'd ? e : $', 'd ? $ : e => f', 'd => $', 'async d => $', '(d = $) => e', 'function d(e = $) {}', 'class d { e = $ }', 'class d extends $ {}', 'class d { [$] = e }',
  'class d { @$ e }', 'typeof $', '-$', '- -$', 'await $', 'yield $', 'yield* $', 'delete $', '$++', '$ + d', 'd + $', '$ - d', 'd - $', '$ * d', 'd * $', 'd / $', '$ % d',
  '$ ** d', 'd ** $', '$ && d', 'd && $', '$ || d', 'd || $', '$ ?? d', 'd ?? $', '$ < d', 'd < $', 'd > $', '$ | d', '$ === d', '$ in d', 'd in $', '$, d', 'd, $', '`${$}`',
  '$ as D', '$!', '$ satisfies D', '<D>$', 'd = $ as D', 'd($ as D)', '<d e={$}>{$}</d>', '<d {...$} />', '<d>{...$}</d>', 'enum d { e = $ }', 'export default $', 'd: $',
  '(($))', '!($)', 'd($)($)', '$\n[d]', '$\n(d)', '$\n`d`', 'd = $\n++e',
];

type Pair = [path: string, one: string, other: string];

/** In every place, with one more pair of parentheses and without it. */
function parentheses(): Pair[] {
  const pairs: Pair[] = [];
  for (const path of ['x.ts', 'x.tsx', 'x.jsx']) {
    for (const around of ['function* g() { $ }', 'async function g() { $ }']) {
      for (const place of places) {
        const written = (text: string): string => around.replace('$', () => place.replaceAll('$', () => text));
        for (const expression of expressions) {
          pairs.push([path, written(`(${expression})`), written(expression)], [path, written(`((${expression}))`), written(`(${expression})`)]);
        }
      }
    }
  }
  return pairs;
}

/** Each one and the next, with a line break, a semicolon and a space between them. */
function ends(paths: readonly string[], arounds: readonly string[], pieces: readonly string[], after: readonly string[]): Pair[] {
  const pairs: Pair[] = [];
  for (const path of paths) {
    for (const around of arounds) {
      for (const one of pieces) {
        for (const next of pieces) {
          for (const last of after) {
            const written = (between: string): string => around.replace('$', () => `${one}${between}${next}${last}`);
            pairs.push([path, written('\n'), written(' ')], [path, written(';'), written(' ')], [path, written(';'), written('\n')]);
            if (after.length > 1) pairs.push([path, written(','), written(';')]);
          }
        }
      }
    }
  }
  return pairs;
}

const groups = {
  parentheses: some(parentheses(), 31),
  statements: [
    ...some(ends(['x.ts', 'x.tsx', 'x.jsx'], ['$', 'async function* g() { l: for (;;) { $ } }'], statements, ['']), 53),
    ...ends(['x.ts', 'x.jsx'], ['$', 'function g() { $ }'], ["'use strict'", ''], ['']),
  ],
  members: some(ends(['x.ts', 'x.jsx'], ['class g { $ }', 'abstract class g { $ }', 'interface g { $ }', 'type g = { $ }'], members, ['', '\nz']), 97),
};

type Spoil = (reading: Reading) => Reading;
const changing = (change: (tokens: readonly Token[]) => Token[]): Spoil => (reading) => ({ ...reading, tokens: change(reading.tokens) });
const without = (...kinds: string[]): Spoil => changing((tokens) => tokens.filter(({ kind }) => !kinds.includes(kind)));

const spoiltReaders: [what: string, group: keyof typeof groups, spoil: Spoil][] = [
  ['has no end of a statement', 'statements', without('end')],
  ['has no end of a member', 'members', without('end')],
  ["takes a ; before 'use strict' as layout", 'statements', changing((tokens) => tokens.filter(({ kind }, index) => kind !== 'empty' && tokens[index - 1]?.kind !== 'empty'))],
  ['takes every parenthesis as layout', 'parentheses', changing((tokens) => tokens.filter(({ kind, text }) => kind !== 'sign' || !['(', ')'].includes(text)))],
];

/** A program as the other parser reads it, and its value for the reader and for each spoilt one. */
interface Program {
  meaning: string;
  values: readonly string[];
}

function programOf(path: string, code: string, spoils: readonly Spoil[]): Program | undefined {
  const reading = reader.read(path, code);
  const tree = 'error' in reading ? undefined : otherTree(path, code);
  if ('error' in reading || tree === undefined) return undefined;
  const meaning = createHash('sha256').update(JSON.stringify(meaningOf(tree))).digest('base64');
  return { meaning, values: [reading, ...spoils.map((spoil) => spoil(reading))].map((one) => valueOfFile('x', one)) };
}

interface Compared {
  compared: number;
  /** For the reader, and then for each spoilt one: the pairs with the same value, and which of them are not the same program for the other parser. */
  readers: { same: number; hidden: string[] }[];
}

/** The same program is in many pairs. Of each one two hashes are kept, as with its tree they would not fit in memory. */
function compare(pairs: readonly Pair[], spoils: readonly Spoil[] = []): Compared {
  const programs = new Map<string, Program | undefined>();
  const read = (path: string, code: string): Program | undefined => {
    const key = `${path} ${code}`;
    if (!programs.has(key)) programs.set(key, programOf(path, code, spoils));
    return programs.get(key);
  };
  const result: Compared = { compared: 0, readers: [undefined, ...spoils].map(() => ({ same: 0, hidden: [] })) };
  for (const [path, ...both] of pairs) {
    const [one, other] = both.map((code) => read(path, code));
    if (one === undefined || other === undefined) continue;
    result.compared += 1;
    result.readers.forEach((found, index) => {
      if (one.values[index] !== other.values[index]) return;
      found.same += 1;
      if (one.meaning !== other.meaning) found.hidden.push(`${path}: ${both.map((code) => JSON.stringify(code)).join(' and ')}`);
    });
  }
  return result;
}

/** Each group once, for the reader and for the ones spoilt on purpose. */
const comparedGroups = new Map<keyof typeof groups, Compared>();
function compareGroup(group: keyof typeof groups): Compared {
  const result = comparedGroups.get(group) ?? compare(groups[group], spoiltReaders.filter(([, of]) => of === group).map(([, , spoil]) => spoil));
  comparedGroups.set(group, result);
  return result;
}

/** The two gaps that ADR-0023 writes down, where TypeScript reads something else than the other tools. */
const isKnownGap = (pair: string): boolean => /"await\\nusing a|<b\/>\\n[`([]/.test(pair);

describe('two programs with the same value are the same one for the other parser', () => {
  it.each(Object.keys(groups) as (keyof typeof groups)[])('for %s', { timeout }, (group) => {
    const { compared, readers: [mine] } = compareGroup(group);
    expect(mine?.hidden.filter((pair) => !isKnownGap(pair))).toEqual([]);
    expect(compared).toBeGreaterThan(100);
    expect(mine?.same).toBeGreaterThan(50);
  });

  // When one of them closes, the record changes with it.
  it.each<Pair>([
    ['x.ts', 'await\nusing a = b', 'await using a = b'],
    ['x.jsx', '<b/>\n(a)', '<b/>;(a)'],
    ['x.jsx', '<b/>\n[a]', '<b/>;[a]'],
    ['x.jsx', '<b/>\n`a`', '<b/>;`a`'],
  ])('but in a gap that is known, in %s: %j and %j', (...pair) => {
    const [mine] = compare([pair]).readers;
    expect(mine?.hidden).toHaveLength(1);
    expect(mine?.hidden.every(isKnownGap)).toBe(true);
  });

  it.each(spoiltReaders)('and a reader that %s does not pass', { timeout }, (_, group, spoil) => {
    const index = spoiltReaders.filter(([, of]) => of === group).findIndex(([, , other]) => other === spoil) + 1;
    expect(compareGroup(group).readers[index]?.hidden).not.toEqual([]);
  });
});
