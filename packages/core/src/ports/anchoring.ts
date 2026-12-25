// Finding a piece of code and taking its fingerprint is done outside the core (ADR-0004):
// the core decides what a claim may be tied to and never reads a source file itself.

/** A symbol in a file: "src/pricing.ts#priceOrder", or "src/cart.ts#Cart.add" for a method. */
export interface AnchorTarget {
  /** Relative to the repository root, with forward slashes. */
  path: string;
  symbol: string;
}

export type AnchorResolution =
  | { ok: true; fingerprint: string; lang: string }
  /** Why the target cannot be tied to, as a sentence that names it. */
  | { ok: false; problem: string };

export interface Anchoring {
  resolve(target: AnchorTarget): Promise<AnchorResolution>;
}
