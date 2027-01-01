// Finding a piece of code and taking its fingerprint is done outside the core (ADR-0004):
// the core decides what a claim may be tied to and never reads a source file itself.

/** A symbol in a file: "src/pricing.ts#priceOrder", or "src/cart.ts#Cart.add" for a method. */
export interface AnchorTarget {
  /** Relative to the repository root, with forward slashes. */
  path: string;
  symbol: string;
}

/** One of the things a name stands for: a type and a constant can share it. */
export interface AnchorPiece {
  /** What it is, as a noun without its article: "type", "static method". */
  kind: string;
  /** The line of its name, or of the first one when it is declared in parts. */
  line: number;
}

/** Why there is no value for a target. Who compares a stored one chooses by this, and never by the words of the problem. */
export type UnresolvedReason =
  /** There is no such file, no such name in it, or no test with that title. */
  | 'not-there'
  /**
   * It gives no value and nobody can say that it is gone: the file has a syntax error or is not
   * UTF-8, a link leads nowhere or outside, no reader has its language, or the name is a constant
   * that is not exported in a way that is read. The problem says which one.
   */
  | 'cannot-be-read'
  /**
   * The name is there, or for "Cart.add" the one of Cart, and is something that cannot be tied to:
   * a variable, a field, an object whose members are not read. The code that had that name may be
   * another thing now, or gone. The problem says only that nothing with that name can be tied to.
   */
  | 'cannot-be-tied'
  /** The value that is stored was made with rules that this version does not have. */
  | 'cannot-be-compared';

export interface Unresolved {
  ok: false;
  reason: UnresolvedReason;
  /** A sentence that names the target, for the person who writes it. */
  problem: string;
}

export type AnchorResolution =
  /** The fingerprint covers every piece. They come in the order of the file. */
  | { ok: true; fingerprint: string; pieces: readonly AnchorPiece[] }
  | Unresolved;

export type SignatureResolution =
  | {
      ok: true;
      /** Covers every piece without what ADR-0022 leaves out. */
      fingerprint: string;
      pieces: readonly AnchorPiece[];
      /** False for a name that is only types or constants: then any change in it counts. */
      leavesOut: boolean;
      /** The lines of the functions that do not write the type they return: a change in it is not seen. */
      returnsNotWritten: readonly number[];
    }
  | Unresolved;

export type FileResolution =
  /** Covers all of the file but its layout and its comments. */
  | { ok: true; fingerprint: string }
  | Unresolved;

/** A test in a file: "test/pricing.test.ts#rounds half a cent up". */
export interface TestTarget {
  /** Relative to the repository root, with forward slashes. */
  path: string;
  /** As it is written in the file (ADR-0021). The title of its group is not part of it. */
  title: string;
}

export type TestResolution =
  | {
      ok: true;
      /** Covers the whole file without the other tests. */
      fingerprint: string;
      /** One for each test with that title, in the order of the file. */
      pieces: readonly AnchorPiece[];
      /** The word that keeps one of them from running, such as skip, and its line. With no word, it has no code to run. */
      stoppedBy?: { word?: string; line: number };
    }
  | Unresolved;

/** Some lines of a file in a row, whole and as they are written. Only the line breaks of Windows are given as the others. */
export interface Passage {
  /** The line of the first one. */
  line: number;
  text: string;
  /** Optional, ordered UTF-16 ranges relative to text. Only for display. */
  parts?: readonly CodePart[];
}

export interface CodePart {
  start: number;
  end: number;
  kind: 'keyword' | 'string' | 'number' | 'comment';
}

export type TextResolution = { ok: true; passages: readonly Passage[] } | Unresolved;

/**
 * The text that a value is made from, for a person to look at. It is asked for apart, because to compare is all that
 * most commands need. A change that no value sees, as in a comment, is a change in it.
 */
export interface CodeText {
  /** The whole piece, also when only its signature counts, or all of the file when no symbol is given. */
  textOf(path: string, symbol?: string): Promise<TextResolution>;
  /** All that counts of a test: its file, without the lines that are only of other tests (ADR-0021). */
  textOfTest(path: string, title: string): Promise<TextResolution>;
}

/**
 * All of them reject with a CommandError when the file is there and cannot be read.
 *
 * However many things of one file are asked for at the same time, the file is read once for all of them.
 *
 * A fingerprint is "<rules>:<value>" (ADR-0023). To compare a stored one, the value is asked for
 * under its own rules: with others it would differ with no change in the code. When there is no
 * reader with those rules, the answer is that it cannot be compared, whatever is there now.
 * With no rules given, the value is made with the newest ones.
 */
export interface Anchoring {
  /** The whole piece. */
  resolve(target: AnchorTarget, rules?: string): Promise<AnchorResolution>;
  /** Only what is seen of it from outside. */
  resolveSignature(target: AnchorTarget, rules?: string): Promise<SignatureResolution>;
  /** Everything in a file, given by its path from the repository root. */
  resolveFile(path: string, rules?: string): Promise<FileResolution>;
  /** Reads the test and never runs it. */
  resolveTest(target: TestTarget, rules?: string): Promise<TestResolution>;
}
