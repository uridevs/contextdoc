import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import type { AnchorPiece, AnchorResolution, Anchoring, FileResolution, SignatureResolution, TestResolution } from '@contextdoc/core';
import { Language, Parser, type Node } from 'web-tree-sitter';
import { fingerprintOf, fingerprintOfFile, VERSION } from './fingerprint.js';
import { insideOfPieces } from './signature.js';
import { errorOf, errorTouching, findSymbol, type Piece } from './symbols.js';
import { findTest } from './tests.js';

type Lang = 'typescript' | 'tsx' | 'javascript';

const langOfExtension: Readonly<Record<string, Lang>> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript',
};

/** Finds and fingerprints symbols, tests and whole files, in the files of a repository, given by its root folder. */
export function createTreeSitterAnchoring(repository: string): Anchoring {
  return {
    resolve: ({ path, symbol }, rules) => readTree(repository, path, rules, (program, lang) => resolveIn(program, path, symbol, lang)),
    resolveSignature: ({ path, symbol }, rules) =>
      readTree(repository, path, rules, (program, lang) => resolveSignatureIn(program, path, symbol, lang)),
    resolveFile: (path, rules) => readTree(repository, path, rules, (program, lang) => resolveFileIn(program, path, lang)),
    resolveTest: ({ path, title }, rules) => readTree(repository, path, rules, (program, lang) => resolveTestIn(program, path, title, lang)),
  };
}

/** What is found in the syntax tree of a file, or why there is no tree. The tree is gone afterwards. */
async function readTree<T>(
  repository: string,
  path: string,
  rules: string | undefined,
  find: (program: Node, lang: Lang) => T,
): Promise<T | { ok: false; problem: string }> {
  const lang = langOfExtension[extname(path)];
  const code = await readSource(repository, path);
  if (code === 'outside') {
    return { ok: false, problem: `${path} leads outside the repository through a symbolic link` };
  }
  if (code === 'nowhere') {
    return { ok: false, problem: `${path} leads nowhere: a symbolic link on the way is broken or goes round in a loop` };
  }
  if (code === 'missing') {
    return {
      ok: false,
      problem: `there is no file ${path} in the repository (write its path from the root, with the same capital letters)`,
    };
  }
  if (lang === undefined) {
    return { ok: false, problem: `${path} is not TypeScript, TSX or JavaScript` };
  }

  if (rules !== undefined && rules !== VERSION) {
    return { ok: false, problem: `cannot be compared: it was linked with rules (${rules}) that this version does not have` };
  }

  const grammar = await grammarOf(lang);
  const parser = new Parser();
  try {
    const tree = parser.setLanguage(grammar).parse(code.text);
    // Without a language or with a cancelled parse there is no tree; neither can happen here.
    if (tree === null) throw new Error(`tree-sitter gave no tree for ${path}`);
    try {
      return find(tree.rootNode, lang);
    } finally {
      tree.delete();
    }
  } finally {
    parser.delete();
  }
}

function resolveTestIn(program: Node, path: string, title: string, lang: Lang): TestResolution {
  // Its value is of the whole file, so an error anywhere can have hidden something of it (ADR-0021).
  const error = errorOf(program);
  if (error !== undefined) return { ok: false, problem: `"${title}" in ${path} cannot be read: ${whyUnreadable(error, lang)}` };
  return (
    findTest(program, title) ?? {
      ok: false,
      problem: `${path} has no test titled "${title}" (write the title as it is in the file, with the same capital letters and spaces)`,
    }
  );
}

function resolveFileIn(program: Node, path: string, lang: Lang): FileResolution {
  const error = errorOf(program);
  if (error !== undefined) return { ok: false, problem: `${path} cannot be read: ${whyUnreadable(error, lang)}` };
  return { ok: true, fingerprint: fingerprintOfFile(program) };
}

function resolveIn(program: Node, path: string, symbol: string, lang: Lang): AnchorResolution {
  const found = piecesIn(program, path, symbol, lang);
  if (!found.ok) return found;
  return { ok: true, fingerprint: fingerprintOf(nodesOf(found.pieces)), pieces: withoutNodes(found.pieces) };
}

function resolveSignatureIn(program: Node, path: string, symbol: string, lang: Lang): SignatureResolution {
  const found = piecesIn(program, path, symbol, lang);
  if (!found.ok) return found;
  const { leftOut, returnsNotWritten } = insideOfPieces(found.pieces);
  return {
    ok: true,
    fingerprint: fingerprintOf(nodesOf(found.pieces), leftOut),
    pieces: withoutNodes(found.pieces),
    leavesOut: leftOut.size > 0,
    returnsNotWritten,
  };
}

function nodesOf(pieces: readonly Piece[]): Node[][] {
  return pieces.map(({ nodes }) => nodes);
}

function withoutNodes(pieces: readonly Piece[]): AnchorPiece[] {
  return pieces.map(({ kind, line }) => ({ kind, line }));
}

/** What a name stands for, or why it cannot be tied to. */
function piecesIn(program: Node, path: string, symbol: string, lang: Lang): { ok: true; pieces: Piece[] } | { ok: false; problem: string } {
  const error = errorTouching(program, symbol);
  if (error !== undefined) return { ok: false, problem: `${symbol} in ${path} cannot be read: ${whyUnreadable(error, lang)}` };

  const search = findSymbol(program, symbol);
  if (!search.found) {
    if (search.constant === 'not exported') {
      return {
        ok: false,
        problem: `${symbol} in ${path} is a constant that is not exported: only an exported one can be named`,
      };
    }
    if (search.constant === 'exported in another way') {
      return {
        ok: false,
        problem: `${symbol} in ${path} is a constant exported in a way that cannot be read yet: use "export const", "export { ${symbol} }" or "export default ${symbol}"`,
      };
    }
    return {
      ok: false,
      problem: `${path} has no function, class, method, type or exported constant named ${symbol}`,
    };
  }
  return { ok: true, pieces: search.pieces };
}

/** The grammars do not know all valid code, so this never says that the code is wrong. */
function whyUnreadable(error: Node, lang: Lang): string {
  const line = String(error.startPosition.row + 1);
  // The usual one: browsers and compilers take a & that starts no entity, and the grammars do not.
  const advice = lang !== 'typescript' && error.text.startsWith('&') ? '; between tags and in attributes, write & as &amp;' : '';
  return `line ${line} has a syntax error, or valid code that this version does not know${advice}`;
}

/**
 * The text of a file, unless there is none with exactly that path, or a symbolic link on the way
 * leads nowhere or out of the repository: nothing is listed or read there. Windows and macOS open
 * src/Pricing.ts when the file is src/pricing.ts and Linux does not, so every name on the way is
 * compared with what the folder lists: a target is good on every system or on none.
 */
async function readSource(repository: string, path: string): Promise<{ text: string } | 'missing' | 'nowhere' | 'outside'> {
  const root = await realpath(repository);
  let folder = root;
  for (const name of path.split('/')) {
    if (!(await isFolder(folder)) || !(await readdir(folder)).includes(name)) return 'missing';
    const next = await followed(join(folder, name));
    if (next === undefined) return 'nowhere';
    folder = next;
    if (!isInside(root, folder)) return 'outside';
  }
  if (await isFolder(folder)) return 'missing';
  // Line ends depend on how git checked the file out, and they would count inside a template.
  return { text: (await readFile(folder, 'utf8')).replace(/\r\n?/g, '\n') };
}

// What systems answer for a link to nothing, to something inside a file, and to itself.
const leadsNowhere = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);

/** The real path of something that its folder lists, or undefined for a link that leads nowhere. */
async function followed(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && leadsNowhere.has(String(error.code))) return undefined;
    throw error;
  }
}

/** Whether a real path is under a real folder. Between two drives of Windows it stays absolute. */
function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

async function isFolder(path: string): Promise<boolean> {
  return (await stat(path)).isDirectory();
}

const require = createRequire(import.meta.url);
const grammars = new Map<Lang, Promise<Language>>();

/** Each grammar is loaded once, the first time a file needs it. */
function grammarOf(lang: Lang): Promise<Language> {
  let grammar = grammars.get(lang);
  if (grammar === undefined) {
    grammar = loadGrammar(lang);
    grammars.set(lang, grammar);
  }
  return grammar;
}

async function loadGrammar(lang: Lang): Promise<Language> {
  await Parser.init();
  return Language.load(await readFile(require.resolve(`@vscode/tree-sitter-wasm/wasm/tree-sitter-${lang}.wasm`)));
}
