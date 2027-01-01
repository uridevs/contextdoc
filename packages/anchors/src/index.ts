import { basename, extname } from 'node:path';
import type { AnchorResolution, Anchoring, CodeText, FileResolution, SignatureResolution, TestResolution, TextResolution, Unresolved, UnresolvedReason } from '@contextdoc/core';
import { readSource, sourceOf, type Source } from './files.js';
import { linesIn, linesWithout, stretchesOf } from './passages.js';
import type { Language, NameSearch, Reader, Reading, Unreadable } from './reader.js';
import { typescript } from './typescript/index.js';
import { lostText, piecesOf, valueOfDeclarations, valueOfFile } from './value.js';

const languages: readonly Language[] = [typescript];
const names = languages.flatMap((language) => language.names);
/** What files can be read, for a message: "TypeScript, TSX or JavaScript". */
export const readableFiles = `${names.slice(0, -1).join(', ')} or ${names.at(-1) ?? ''}`;

/** Finds and gives a value to symbols, whole files and tests, in the files of a repository, given by its root folder. */
export function createAnchoring(repository: string): Anchoring & CodeText {
  return anchoringIn((path) => readSource(repository, path));
}

/** The same in one version of a file, given by its path from the root and by its bytes, as git keeps it. No other file is there. */
export function anchoringOf(path: string, bytes: Buffer): Anchoring & CodeText {
  const source = sourceOf(bytes);
  return anchoringIn((asked) => Promise.resolve(asked === path ? source : 'missing'));
}

function anchoringIn(sourceAt: (path: string) => Promise<Source>): Anchoring & CodeText {
  const ask = askIn(sourceAt);
  return {
    resolve: ({ path, symbol }, rules) =>
      ask(path, rules, `${symbol} in ${path}`, (reading, language): AnchorResolution => {
        const search = reading.find(symbol);
        if (!search.found) return notFound(search, path, symbol, language);
        const { declarations } = search;
        return { ok: true, fingerprint: valueOfDeclarations(language.rules, reading, declarations), pieces: piecesOf(declarations) };
      }),

    resolveSignature: ({ path, symbol }, rules) =>
      ask(path, rules, `${symbol} in ${path}`, (reading, language): SignatureResolution => {
        const search = reading.find(symbol);
        if (!search.found) return notFound(search, path, symbol, language);
        const { declarations } = search;
        const { leftOut, returnsNotWritten } = search.inside();
        return {
          ok: true,
          fingerprint: valueOfDeclarations(language.rules, reading, declarations, { leftOut }),
          pieces: piecesOf(declarations),
          leavesOut: leftOut.length > 0,
          returnsNotWritten,
        };
      }),

    resolveFile: (path, rules) =>
      ask(path, rules, path, (reading, language): FileResolution => ({ ok: true, fingerprint: valueOfFile(language.rules, reading) })),

    resolveTest: ({ path, title }, rules) =>
      ask(path, rules, `"${title}" in ${path}`, (reading, language): TestResolution => {
        const test = reading.findTest(title);
        if (test === undefined) return noTest(path, title);
        const { lines, leftOut, marks, stoppedBy } = test;
        return {
          ok: true,
          fingerprint: valueOfFile(language.rules, reading, { leftOut, marks }),
          pieces: lines.map((line) => ({ kind: 'test', line })),
          ...(stoppedBy === undefined ? {} : { stoppedBy }),
        };
      }),

    textOf: (path, symbol) =>
      ask(path, undefined, symbol === undefined ? path : `${symbol} in ${path}`, (reading, language, written): TextResolution => {
        if (symbol === undefined) return { ok: true, passages: linesWithout(written, [], reading) };
        const search = reading.find(symbol);
        if (!search.found) return notFound(search, path, symbol, language);
        return { ok: true, passages: linesIn(written, stretchesOf(reading, search.declarations.flatMap(({ spans }) => spans)), reading) };
      }),

    textOfTest: (path, title) =>
      ask(path, undefined, `"${title}" in ${path}`, (reading, _language, written): TextResolution => {
        const test = reading.findTest(title);
        return test === undefined ? noTest(path, title) : { ok: true, passages: linesWithout(written, stretchesOf(reading, test.leftOut), reading) };
      }),
  };
}

/** What is found in a file, or why it cannot be read. What is asked for is named as the message has to say it. */
type Ask = <T>(path: string, rules: string | undefined, asked: string, answer: (reading: Reading, language: Language, written: string) => T) => Promise<T | Unresolved>;

function askIn(sourceAt: (path: string) => Promise<Source>): Ask {
  // Only the last file, so that a big repository is not kept whole. Who asks for many goes file by file.
  let last: { path: string; text: string; reading: Reading | Unreadable } | undefined;
  // Those that ask while a file is being read wait for the same text: however many they are, it is opened once and
  // there is one copy of it. Whoever asks later has it read again.
  const beingRead = new Map<string, Promise<Source>>();
  const read = (path: string): Promise<Source> => {
    const started = beingRead.get(path);
    if (started !== undefined) return started;
    const reading = sourceAt(path).finally(() => beingRead.delete(path));
    beingRead.set(path, reading);
    return reading;
  };

  return async (path, rules, asked, answer) => {
    // Before looking for the file: only the version that has those rules knows what the target may be.
    if (rules !== undefined && !languages.some((language) => language.rules === rules)) {
      const which =
        rules === ''
          ? 'it does not say with which rules it was made. ContextDoc may have to be updated'
          : `it was made with rules (${rules}) that this version does not have. Update ContextDoc to check it`;
      return unresolved('cannot-be-compared', `cannot be compared with how it was linked: ${which}`);
    }

    const source = await read(path);
    if (source === 'outside') return unresolved('cannot-be-read', `${path} leads outside the repository through a symbolic link`);
    if (source === 'nowhere') return unresolved('cannot-be-read', `${path} leads nowhere: a symbolic link on the way is broken or goes round in a loop`);
    if (source === 'missing') {
      return unresolved('not-there', `there is no file ${path} in the repository (write its path from the root, with the same capital letters)`);
    }
    const language = languages.find(({ extensions }) => extensions.includes(extname(path)));
    if (language === undefined) return unresolved('cannot-be-read', `${path} is not ${readableFiles}`);

    const unreadable = (line: number, words: string): Unresolved => unresolved('cannot-be-read', `${asked} cannot be read: line ${String(line)}: ${words}`);
    if ('notUtf8' in source) return unreadable(source.notUtf8, 'the file is not UTF-8. Save it as UTF-8');
    const { text, written } = source;
    const reader = await language.load();
    try {
      if (last?.path !== path || last.text !== text) {
        last = undefined;
        last = { path, text, reading: readWhole(reader, path, text) };
      }
      const { reading } = last;
      return 'error' in reading ? unreadable(reading.error.line, reading.error.words) : answer(reading, language, written);
    } catch (error) {
      // Wherever the stack ends, nothing is said of the file: part of it was not looked at.
      if (error instanceof RangeError) return unreadable(1, tooDeep);
      throw error;
    }
  };
}

const tooDeep = 'the code of the file is nested too deep';

/** A file is read whole or not at all: with a part that the reader loses, nothing of it is good. */
function readWhole(reader: Reader, path: string, text: string): Reading | Unreadable {
  let reading: Reading | Unreadable;
  let lost: number | undefined;
  try {
    reading = reader.read(basename(path), text);
    if ('error' in reading) return reading;
    lost = lostText(text, reading);
  } catch (error) {
    // Given as the error of the file, so that it is not cut again for each thing that is asked of it.
    if (error instanceof RangeError) return { error: { line: 1, words: tooDeep } };
    throw error;
  }
  if (lost === undefined) return reading;
  return { error: { line: text.slice(0, lost).split('\n').length, words: 'this version does not know how to read what is written there' } };
}

function notFound({ isThere, because }: Extract<NameSearch, { found: false }>, path: string, symbol: string, { nameable }: Language): Unresolved {
  if (because !== undefined) return unresolved('cannot-be-read', `${symbol} in ${path} ${because}`);
  return unresolved(isThere ? 'cannot-be-tied' : 'not-there', `${path} has no ${nameable} named ${symbol}`);
}

function noTest(path: string, title: string): Unresolved {
  return unresolved('not-there', `${path} has no test titled "${title}" (write the title as it is in the file, with the same capital letters and spaces)`);
}

function unresolved(reason: UnresolvedReason, problem: string): Unresolved {
  return { ok: false, reason, problem };
}
