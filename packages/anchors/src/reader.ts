import type { AnchorPiece, CodePart } from '@contextdoc/core';

// What each language brings, and the words it is said in (ADR-0023). No reader writes here the name
// that its parser gives to something: a stored value is made of this, and has to outlive the parser.

/** A language, or some that are read together. It costs nothing until a file needs its reader. */
export interface Language {
  /** The version of its rules, which goes in front of every value: "ts1". */
  rules: string;
  /** With the dot. An extension belongs to one language. */
  extensions: readonly string[];
  /** What a person calls its files. */
  names: readonly string[];
  /** What can be named after the #, for the message that says that there is none. */
  nameable: string;
  /** Loads the parser. It is called once for each file, so it has to give the same one back. */
  load(): Promise<Reader>;
}

export interface Reader {
  /** Gets the text of one file and nothing else: no disk, no project, no configuration. The code is never run. */
  read(fileName: string, source: string): Reading | Unreadable;
}

/** The first error of a file, which makes all of it unreadable. */
export interface Unreadable {
  error: { line: number; words: string };
}

export type TokenKind =
  /** A name or a keyword. */
  | 'word'
  | 'number'
  | 'sign'
  | 'string'
  | 'template'
  | 'regex'
  /** Between tags. */
  | 'text'
  /** The < and > that are not an operator: those of types and of markup. */
  | 'angle'
  /** The first line, when it starts with #! */
  | 'start'
  /** An empty statement that counts. */
  | 'empty'
  /** The end of a statement or of a member. It takes no text of the file. */
  | 'end'
  /** Text that is never part of a value. */
  | 'layout';

/** A stretch of the text, by its positions. */
export interface Stretch {
  start: number;
  end: number;
}

/** A piece of the text. */
export interface Token extends Stretch {
  kind: TokenKind;
  /** What is compared, which is not always as it is written. */
  text: string;
}

/** Some tokens in a row: the first one, and the one after the last. */
export type Span = readonly [from: number, to: number];

/** What a file says, cut in tokens. */
export interface Reading {
  /** In the order of the text. */
  tokens: readonly Token[];
  comments: readonly Stretch[];
  /** Display ranges in the whole file, not used to make a value. */
  parts?(): readonly CodePart[];
  /** Looks for what the text after the # names. */
  find(symbol: string): NameSearch;
  /** Looks for the tests with a title. Undefined when there is none. */
  findTest(title: string): TestSearch | undefined;
}

export type NameSearch =
  | {
      found: true;
      /** Every declaration of the name, in the order of the file. */
      declarations: readonly Declaration[];
      /** What a signature leaves out of them (ADR-0022). */
      inside(): Inside;
    }
  | {
      found: false;
      /**
       * Whether the file has something with that name all the same, which cannot be tied to. Also when
       * it has what is before the dot and its members are not read: then nobody knows if one is there.
       */
      isThere: boolean;
      /** What it is, when there is more to say than that no such name can be tied to. */
      because?: string;
    };

/** One of the declarations of a name. The ones of the same kind are one piece. */
export interface Declaration extends AnchorPiece {
  /** What it covers, without what is written around it, such as "export". */
  spans: readonly Span[];
}

/** What the text that is left out does to the rest: an only that is left out stops the tied test. */
export type Mark = 'only';

/** The tests with one title, which are the file without the others (ADR-0021). */
export interface TestSearch {
  /** Where the title of each one is. */
  lines: readonly number[];
  /** The other tests, and the groups that have nothing else. */
  leftOut: readonly Span[];
  marks: readonly Mark[];
  /** The word because of which one of them is written not to run. With no word, it has no code to run. */
  stoppedBy?: { word?: string; line: number };
}

export interface Inside {
  leftOut: readonly Span[];
  /** The lines of the functions with a body that say nowhere what type they return. */
  returnsNotWritten: readonly number[];
}
