import { describe, expect, it } from 'vitest';
import { priceOrder } from '../src/pricing.js';

// Intended strength: asserts-real. Every test checks real results of the real code.
describe('order price', () => {
  it('charges full price below five copies of a title', () => {
    const price = priceOrder([{ title: 'Dune', unitPriceCents: 1250, quantity: 4 }], 0);

    expect(price).toEqual({ subtotalCents: 5000, discountCents: 0, taxCents: 0, totalCents: 5000 });
  });

  it('takes 10 % off from five copies of the same title', () => {
    const price = priceOrder([{ title: 'Dune', unitPriceCents: 2000, quantity: 5 }], 0);

    expect(price).toEqual({ subtotalCents: 10000, discountCents: 1000, taxCents: 0, totalCents: 9000 });
  });

  it('adds up copies of the same title across lines', () => {
    const price = priceOrder(
      [
        { title: 'Dune', unitPriceCents: 2000, quantity: 3 },
        { title: 'Dune', unitPriceCents: 2000, quantity: 2 },
      ],
      0,
    );

    expect(price.discountCents).toBe(1000);
  });

  it('does not add up copies of different titles', () => {
    const price = priceOrder(
      [
        { title: 'Dune', unitPriceCents: 2000, quantity: 3 },
        { title: 'Emma', unitPriceCents: 2000, quantity: 2 },
      ],
      0,
    );

    expect(price.discountCents).toBe(0);
  });

  it('applies the tax after the discount', () => {
    const price = priceOrder([{ title: 'Dune', unitPriceCents: 2000, quantity: 5 }], 4);

    expect(price).toEqual({ subtotalCents: 10000, discountCents: 1000, taxCents: 360, totalCents: 9360 });
  });

  it('rounds half a cent up', () => {
    // 10 % of 9995 is 999.5; 4 % of 8995 is 359.8.
    const discounted = priceOrder([{ title: 'Dune', unitPriceCents: 1999, quantity: 5 }], 4);
    // 2 % of 1225 is 24.5.
    const taxed = priceOrder([{ title: 'Emma', unitPriceCents: 1225, quantity: 1 }], 2);

    expect(discounted).toEqual({ subtotalCents: 9995, discountCents: 1000, taxCents: 360, totalCents: 9355 });
    expect(taxed).toEqual({ subtotalCents: 1225, discountCents: 0, taxCents: 25, totalCents: 1250 });
  });
});
