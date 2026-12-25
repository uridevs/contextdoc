import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { Language, Parser } from 'web-tree-sitter';

// The adapter stands on this: the installed runtime reads the installed grammars.
const require = createRequire(import.meta.url);

describe('the installed grammars', () => {
  it.each([
    ['typescript', 'export const limit: number = 5;'],
    ['tsx', 'export const Total = (props: { cents: number }) => <b>{props.cents}</b>;'],
    ['javascript', 'export const Total = (props) => <b>{props.cents}</b>;'],
  ])('loads %s and parses with it', async (grammar, code) => {
    await Parser.init();
    const language = await Language.load(require.resolve(`@vscode/tree-sitter-wasm/wasm/tree-sitter-${grammar}.wasm`));
    const parser = new Parser();
    parser.setLanguage(language);
    const tree = parser.parse(code);

    expect(tree?.rootNode.type).toBe('program');
    expect(tree?.rootNode.hasError).toBe(false);
  });
});
