import { readdir, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import type { AnchorResolution, Anchoring } from '@contextdoc/core';
import { Language, Parser, type Node } from 'web-tree-sitter';
import { fingerprintOf } from './fingerprint.js';
import { findSymbol } from './symbols.js';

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

/** Finds and fingerprints symbols in the files of a repository, given by its root folder. */
export function createTreeSitterAnchoring(repository: string): Anchoring {
  return {
    async resolve({ path, symbol }): Promise<AnchorResolution> {
      const lang = langOfExtension[extname(path)];
      const code = await readSource(repository, path);
      if (code === undefined) {
        return {
          ok: false,
          problem: `there is no file ${path} in the repository (write its path from the root, with the same capital letters)`,
        };
      }
      if (lang === undefined) {
        return { ok: false, problem: `${path} is not TypeScript, TSX or JavaScript` };
      }

      const grammar = await grammarOf(lang);
      const parser = new Parser();
      try {
        const tree = parser.setLanguage(grammar).parse(code);
        // Without a language or with a cancelled parse there is no tree; neither can happen here.
        if (tree === null) throw new Error(`tree-sitter gave no tree for ${path}`);
        try {
          return resolveIn(tree.rootNode, path, symbol, lang);
        } finally {
          tree.delete();
        }
      } finally {
        parser.delete();
      }
    },
  };
}

function resolveIn(program: Node, path: string, symbol: string, lang: Lang): AnchorResolution {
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
    const line = errorLine(program);
    const doubt = line === undefined ? '' : `; the file has a syntax error at line ${String(line)}, which may hide it`;
    return {
      ok: false,
      problem: `${path} has no function, class, method, type or exported constant named ${symbol}${doubt}`,
    };
  }
  // An error elsewhere in the file does not matter: the grammar does not know every new syntax.
  for (const node of search.pieces.flatMap(({ nodes }) => nodes)) {
    const line = errorLine(node);
    if (line !== undefined) {
      return { ok: false, problem: `${symbol} in ${path} has a syntax error at line ${String(line)}` };
    }
  }
  return {
    ok: true,
    fingerprint: fingerprintOf(search.pieces.map(({ nodes }) => nodes)),
    lang,
    pieces: search.pieces.map(({ kind, line }) => ({ kind, line })),
  };
}

/** The line of the first thing the grammar could not read, or undefined when it read everything. */
function errorLine(node: Node): number | undefined {
  if (!node.hasError) return undefined;
  if (node.isError || node.isMissing) return node.startPosition.row + 1;
  return errorLine(node.children.find((child) => child.hasError) ?? node.child(0) ?? node);
}

/**
 * The text of a file, or undefined when there is none with exactly that path. Windows and macOS
 * open src/Pricing.ts when the file is src/pricing.ts and Linux does not, so every name on the way
 * is compared with what the folder lists: a target is good on every system or on none.
 */
async function readSource(repository: string, path: string): Promise<string | undefined> {
  let folder = repository;
  for (const name of path.split('/')) {
    if (!(await isFolder(folder)) || !(await readdir(folder)).includes(name)) return undefined;
    folder = join(folder, name);
  }
  if (await isFolder(folder)) return undefined;
  // Line ends depend on how git checked the file out, and they would count inside a template.
  return (await readFile(folder, 'utf8')).replace(/\r\n?/g, '\n');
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
