import type { Language, Reader } from '../reader.js';

let reader: Promise<Reader> | undefined;

/** TypeScript, TSX and JavaScript. The compiler is loaded with the reader, the first time that a file needs it. */
export const typescript: Language = {
  rules: 'ts1',
  extensions: ['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs', '.jsx'],
  names: ['TypeScript', 'TSX', 'JavaScript'],
  nameable: 'function, class, method, type or exported constant',
  load: () => (reader ??= import('./reader.js').then((module) => module.reader)),
};
