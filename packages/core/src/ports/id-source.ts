// New ids come from a port (ADR-0016): the core never calls a random source itself.
export type IdPrefix = 'clm' | 'chg';

export interface IdSource {
  /** A new id: the prefix, "-" and 8 characters of lowercase Crockford base32. */
  next(prefix: IdPrefix): string;
}

// Lowercase Crockford base32: digits and letters without i, l, o and u.
const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';

/** Five bytes (40 bits) as an id: the prefix, "-" and 8 base32 characters. */
export function encodeId(prefix: IdPrefix, bytes: ArrayLike<number>): string {
  if (bytes.length !== 5) {
    throw new RangeError('an id needs 5 bytes');
  }
  let bits = 0n;
  for (let index = 0; index < 5; index += 1) {
    bits = (bits << 8n) | BigInt((bytes[index] ?? 0) & 0xff);
  }
  let characters = '';
  for (let shift = 35n; shift >= 0n; shift -= 5n) {
    characters += alphabet[Number((bits >> shift) & 31n)] ?? '';
  }
  return `${prefix}-${characters}`;
}
