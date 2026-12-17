// New ids come from a port (ADR-0016): the core never calls a random source itself.
export type IdPrefix = 'clm' | 'chg';

export interface IdSource {
  /** A new id: the prefix, "-" and 8 characters of lowercase Crockford base32. */
  next(prefix: IdPrefix): string;
}
