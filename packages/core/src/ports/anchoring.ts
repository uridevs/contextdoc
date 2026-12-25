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

export type AnchorResolution =
  /** The fingerprint covers every piece. They come in the order of the file. */
  | { ok: true; fingerprint: string; lang: string; pieces: readonly AnchorPiece[] }
  /** Why the target cannot be tied to, as a sentence that names it. */
  | { ok: false; problem: string };

export interface Anchoring {
  /** Rejects with a CommandError when the code is there and cannot be read. */
  resolve(target: AnchorTarget): Promise<AnchorResolution>;
}
