import { percentOf } from './money.js';

/** A number of copies of one title, at a unit price in cents. */
export interface OrderLine {
  readonly title: string;
  readonly unitPriceCents: number;
  readonly quantity: number;
}

/** The price of an order. Every amount is in cents. */
export interface PriceBreakdown {
  readonly subtotalCents: number;
  readonly discountCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
}

/** From this many copies of the same title, the title gets the bulk discount. */
export const BULK_QUANTITY = 5;

/** The bulk discount, as a percentage of the title's subtotal. */
export const BULK_DISCOUNT_PERCENT = 10;

/**
 * Prices an order.
 *
 * Copies of the same title are added up across lines. A title with at least
 * BULK_QUANTITY copies gets BULK_DISCOUNT_PERCENT off. The tax is applied
 * after the discount. Every amount is rounded to the cent, half up.
 */
export function priceOrder(lines: readonly OrderLine[], taxRatePercent: number): PriceBreakdown {
  const byTitle = new Map<string, { quantity: number; subtotalCents: number }>();
  for (const line of lines) {
    const title = byTitle.get(line.title) ?? { quantity: 0, subtotalCents: 0 };
    title.quantity += line.quantity;
    title.subtotalCents += line.unitPriceCents * line.quantity;
    byTitle.set(line.title, title);
  }

  let subtotalCents = 0;
  let discountCents = 0;
  for (const title of byTitle.values()) {
    subtotalCents += title.subtotalCents;
    if (title.quantity >= BULK_QUANTITY) {
      discountCents += percentOf(title.subtotalCents, BULK_DISCOUNT_PERCENT);
    }
  }

  const taxCents = percentOf(subtotalCents - discountCents, taxRatePercent);
  return {
    subtotalCents,
    discountCents,
    taxCents,
    totalCents: subtotalCents - discountCents + taxCents,
  };
}

