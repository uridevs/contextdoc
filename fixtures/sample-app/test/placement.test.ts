import { describe, expect, it } from 'vitest';
import type { Mailer } from '../src/notification.js';
import { createOrderPlacement, PaymentFailedError } from '../src/placement.js';
import type { Inventory, PaymentGateway, PlaceOrderRequest } from '../src/placement.js';

// Intended strength: asserts-with-fakes. The payment gateway, the inventory and the
// mailer are fakes that record what the placement asked of them.
function fakes(options: { chargeFails?: boolean; mailFails?: boolean } = {}) {
  const calls: string[] = [];
  const inventory: Inventory = {
    reserve: (lines) => {
      calls.push(`reserve ${String(lines.length)}`);
      return Promise.resolve('reservation-1');
    },
    release: (reservationId) => {
      calls.push(`release ${reservationId}`);
      return Promise.resolve();
    },
  };
  const payments: PaymentGateway = {
    charge: ({ orderId, amountCents }) => {
      calls.push(`charge ${orderId} ${String(amountCents)}`);
      return options.chargeFails === true
        ? Promise.reject(new Error('card declined'))
        : Promise.resolve({ chargeId: 'charge-1' });
    },
  };
  const mailer: Mailer = {
    send: () => (options.mailFails === true ? Promise.reject(new Error('mail down')) : Promise.resolve()),
  };
  return { calls, placement: createOrderPlacement({ inventory, payments, mailer }) };
}

const request: PlaceOrderRequest = {
  orderId: 'order-1',
  customerEmail: 'reader@example.com',
  lines: [{ title: 'Dune', unitPriceCents: 2000, quantity: 1 }],
  taxRatePercent: 0,
};

describe('order placement', () => {
  it('reserves stock before charging', async () => {
    const { calls, placement } = fakes();

    await placement.placeOrder(request);

    expect(calls).toEqual(['reserve 1', 'charge order-1 2000']);
  });

  it('releases the reservation when the charge fails', async () => {
    const { calls, placement } = fakes({ chargeFails: true });

    await expect(placement.placeOrder(request)).rejects.toBeInstanceOf(PaymentFailedError);
    expect(calls).toEqual(['reserve 1', 'charge order-1 2000', 'release reservation-1']);
  });

  it('does not create a second order for the same id', async () => {
    const { calls, placement } = fakes();

    const first = await placement.placeOrder(request);
    const second = await placement.placeOrder(request);

    expect(second).toBe(first);
    expect(calls.filter((call) => call.startsWith('charge'))).toHaveLength(1);
  });

  it('places the order even when the notice fails', async () => {
    const { placement } = fakes({ mailFails: true });

    await expect(placement.placeOrder(request)).resolves.toMatchObject({ id: 'order-1', chargeId: 'charge-1' });
  });
});
