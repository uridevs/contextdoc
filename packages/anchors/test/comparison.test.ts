import { readFileSync, readdirSync, statSync } from 'node:fs';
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
// parser that was made to accept the reader. With COMPARE_ALL=1 it is all of it, which takes about a
// minute of several processors: it is there for the day when the version of the compiler changes.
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
  const files = some(published, 40)
    .filter((path) => statSync(path).size < (all ? 1_500_000 : 100_000))
    .map((path) => ({ path, code: readFileSync(path, 'utf8') }));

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

  /** What each parser finds, once for all the tests. */
  let found: { path: string; code: string; mine?: Found[] | undefined; theirs?: Omit<Found, 'kind'>[] | undefined }[] | undefined;
  const read = (): NonNullable<typeof found> =>
    (found ??= files.map(({ path, code }) => {
      const tree = otherTree(path, code);
      const lineAt = linesOf(code);
      const theirs = tree && otherDeclarations(tree, code).map(({ name, start, end }) => ({ name, line: lineAt(start), end }));
      return { path, code, mine: namesIn(path, code), theirs };
    }));

  /** What one of the two finds and the other does not, or finds with another end. */
  function differences(spoil: (found: Found[]) => Found[] = (found) => found): { names: number; different: string[] } {
    const different: string[] = [];
    let names = 0;
    for (const { path, code, mine, theirs } of read()) {
      if (mine === undefined || theirs === undefined) {
        if (mine !== theirs) different.push(`${path}: only one of them reads it`);
        continue;
      }
      names += theirs.length;
      const shown = (list: readonly Omit<Found, 'kind'>[]): string[] =>
        list.map(({ name, line, end }) => `${name}, line ${String(line)}, to ${String(endOfCode(code, end))}`);
      const [a, b] = [shown(spoil(mine)), shown(theirs)];
      different.push(...[...a.filter((one) => !b.includes(one)), ...b.filter((one) => !a.includes(one))].map((one) => `${path}: ${one}`));
    }
    return { names, different };
  }

  it('are the same for both parsers', { timeout }, () => {
    const { names, different } = differences();
    expect(different).toEqual([]);
    expect(names).toBeGreaterThan(500);
  });

  it.each<[string, (found: Found[]) => Found[]]>([
    ['leaves the getters out', (found) => found.filter(({ kind }) => !kind.endsWith('getter'))],
    ['leaves the interfaces and the types out', (found) => found.filter(({ kind }) => kind !== 'type')],
    ['ends a declaration before its end', (found) => found.map((one) => (one.kind === 'function' ? { ...one, end: one.end - 1 } : one))],
    ['finds a name that is not there', (found) => [...found, ...found.slice(0, 1).map((one) => ({ ...one, name: 'other' }))]],
  ])('are different for a reader that %s', { timeout }, (_, spoil) => {
    expect(differences(spoil).different).not.toEqual([]);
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

const spoilt = (change: (tokens: readonly Token[]) => Token[]) => (reading: Reading): Reading => ({ ...reading, tokens: change(reading.tokens) });
const without = (...kinds: string[]): ((reading: Reading) => Reading) => spoilt((tokens) => tokens.filter(({ kind }) => !kinds.includes(kind)));

/** What each parser reads. The same program is in many pairs, and every spoilt reader asks for the same ones. */
const looked = new Map<string, { reading: Reading; meaning: string } | undefined>();

function look(path: string, code: string): { reading: Reading; meaning: string } | undefined {
  const key = `${path} ${code}`;
  if (looked.has(key)) return looked.get(key);
  const reading = reader.read(path, code);
  const tree = 'error' in reading ? undefined : otherTree(path, code);
  const both = 'error' in reading || tree === undefined ? undefined : { reading, meaning: JSON.stringify(meaningOf(tree)) };
  looked.set(key, both);
  return both;
}

/** The pairs with the same value that are not the same program for the other parser. */
function hidden(pairs: readonly Pair[], spoil: (reading: Reading) => Reading = (reading) => reading): { compared: number; same: number; hidden: string[] } {
  const found: string[] = [];
  let compared = 0;
  let same = 0;
  for (const [path, ...both] of pairs) {
    const [one, other] = both.map((code) => look(path, code));
    if (one === undefined || other === undefined) continue;
    compared += 1;
    if (valueOfFile('x', spoil(one.reading)) !== valueOfFile('x', spoil(other.reading))) continue;
    same += 1;
    if (one.meaning !== other.meaning) found.push(`${path}: ${both.map((code) => JSON.stringify(code)).join(' and ')}`);
  }
  return { compared, same, hidden: found };
}

/** The two gaps that ADR-0023 writes down, where TypeScript reads something else than the other tools. */
const isKnownGap = (pair: string): boolean => /"await\\nusing a|<b\/>\\n[`([]/.test(pair);

describe('two programs with the same value are the same one for the other parser', () => {
  it.each(Object.entries(groups))('for %s', { timeout }, (_, pairs) => {
    const result = hidden(pairs);
    expect(result.hidden.filter((pair) => !isKnownGap(pair))).toEqual([]);
    expect(result.compared).toBeGreaterThan(100);
    expect(result.same).toBeGreaterThan(50);
  });

  // When one of them closes, the record changes with it.
  it.each<Pair>([
    ['x.ts', 'await\nusing a = b', 'await using a = b'],
    ['x.jsx', '<b/>\n(a)', '<b/>;(a)'],
    ['x.jsx', '<b/>\n[a]', '<b/>;[a]'],
    ['x.jsx', '<b/>\n`a`', '<b/>;`a`'],
  ])('but in a gap that is known, in %s: %j and %j', (...pair) => {
    const result = hidden([pair]);
    expect(result.hidden).toHaveLength(1);
    expect(result.hidden.every(isKnownGap)).toBe(true);
  });

  it.each<[string, keyof typeof groups, (reading: Reading) => Reading]>([
    ['has no end of a statement', 'statements', without('end')],
    ['has no end of a member', 'members', without('end')],
    ["takes a ; before 'use strict' as layout", 'statements', spoilt((tokens) => tokens.filter(({ kind }, index) => kind !== 'empty' && tokens[index - 1]?.kind !== 'empty'))],
    ['takes every parenthesis as layout', 'parentheses', spoilt((tokens) => tokens.filter(({ kind, text }) => kind !== 'sign' || !['(', ')'].includes(text)))],
  ])('and a reader that %s does not pass', { timeout }, (_, group, spoil) => {
    expect(hidden(groups[group], spoil).hidden).not.toEqual([]);
  });
});
