/**
 * Money is handled in whole cents to avoid floating point errors.
 */

/**
 * Divides two non-negative integers and rounds the result to the nearest
 * integer, with halves rounded up: 999.5 becomes 1000.
 */
export function divideRoundingHalfUp(numerator: number, denominator: number): number {
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

/**
 * Takes a percentage of an amount in cents, rounded to the cent, half up.
 */
export function percentOf(amountCents: number, percent: number): number {
  return divideRoundingHalfUp(amountCents * percent, 100);
}

