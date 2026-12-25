import ts from 'typescript';
import type { Unreadable } from '../reader.js';

const scriptKinds: Readonly<Record<string, ts.ScriptKind>> = {
  tsx: ts.ScriptKind.TSX,
  js: ts.ScriptKind.JS,
  mjs: ts.ScriptKind.JS,
  cjs: ts.ScriptKind.JS,
  jsx: ts.ScriptKind.JSX,
};

/** The tree of a file, or its first syntax error, in the words of the compiler. */
export function parse(fileName: string, source: string): ts.SourceFile | Unreadable {
  // Of the name, only its endings change how the code is read: .d.ts and .mts are not .ts. A sign in it would change the path.
  const name = fileName.replace(/[^\w.]/g, '_');
  const file = ts.createSourceFile(
    name,
    source,
    { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone },
    true,
    scriptKinds[name.split('.').at(-1) ?? ''] ?? ts.ScriptKind.TS,
  );
  const [first] = [...syntaxErrors(name, file)].sort((a, b) => a.start - b.start);
  return first === undefined ? file : { error: { line: lineAt(file, first.start), words: ts.flattenDiagnosticMessageText(first.messageText, ' ') } };
}

/**
 * The list inside the tree is not part of what the package publishes, and it does not have what is
 * TypeScript in a file of JavaScript. So they are asked for to a program that holds only this file.
 */
function syntaxErrors(name: string, file: ts.SourceFile): readonly ts.DiagnosticWithLocation[] {
  const host: ts.CompilerHost = {
    getSourceFile: (asked) => (asked === name ? file : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => undefined,
    getCurrentDirectory: () => '',
    getCanonicalFileName: (asked) => asked,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (asked) => asked === name,
    readFile: () => undefined,
  };
  const options: ts.CompilerOptions = { noResolve: true, noLib: true, allowJs: true, jsx: ts.JsxEmit.Preserve, types: [] };
  return ts.createProgram({ rootNames: [name], options, host }).getSyntacticDiagnostics(file);
}

export function lineAt(file: ts.SourceFile, position: number): number {
  return file.getLineAndCharacterOfPosition(position).line + 1;
}

export function lineOf(file: ts.SourceFile, node: ts.Node): number {
  return lineAt(file, node.getStart(file));
}
