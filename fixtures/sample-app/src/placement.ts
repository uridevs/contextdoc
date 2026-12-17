import { confirmationEmail, notifyCustomer } from './notification.js';
import type { Mailer } from './notification.js';
import { priceOrder } from './pricing.js';
import type { OrderLine, PriceBreakdown } from './pricing.js';

/** Holds stock for an order until it is paid for, or gives it back. */
export interface Inventory {
  /** Reserves the copies of every line and returns the reservation id. */
  reserve(lines: readonly OrderLine[]): Promise<string>;
  /** Gives back the copies of a reservation. */
  release(reservationId: string): Promise<void>;
}

/** Charges the customer. Rejects when the charge fails. */
export interface PaymentGateway {
  charge(request: { readonly orderId: string; readonly amountCents: number }): Promise<{ readonly chargeId: string }>;
}

export interface PlaceOrderRequest {
  /** Chosen by the caller, so that a retried request can be recognised. */
  readonly orderId: string;
  readonly customerEmail: string;
  readonly lines: readonly OrderLine[];
  readonly taxRatePercent: number;
}

/** A placed order: its stock is reserved and it is paid for. */
export interface Order {
  readonly id: string;
  readonly customerEmail: string;
  readonly lines: readonly OrderLine[];
  readonly price: PriceBreakdown;
  readonly reservationId: string;
  readonly chargeId: string;
}

/** The charge failed. The stock reserved for the order was given back. */
export class PaymentFailedError extends Error {
  readonly orderId: string;

  constructor(orderId: string, options: { cause: unknown }) {
    super(`The payment for order ${orderId} failed.`, options);
    this.name = 'PaymentFailedError';
    this.orderId = orderId;
  }
}

export interface OrderPlacement {
  placeOrder(request: PlaceOrderRequest): Promise<Order>;
}

export interface OrderPlacementDependencies {
  readonly inventory: Inventory;
  readonly payments: PaymentGateway;
  readonly mailer: Mailer;
}

/**
 * Creates the order placement.
 *
 * Placing an order reserves its stock before charging. When the charge fails,
 * the reservation is released. Placing again an order id that was already
 * placed, or is being placed, returns the same order instead of a second one.
 * Once paid for, the customer is notified; a failed notice does not fail the order.
 */
export function createOrderPlacement(dependencies: OrderPlacementDependencies): OrderPlacement {
  const { inventory, payments, mailer } = dependencies;
  const orders = new Map<string, Promise<Order>>();

  async function place(request: PlaceOrderRequest): Promise<Order> {
    const price = priceOrder(request.lines, request.taxRatePercent);
    const reservationId = await inventory.reserve(request.lines);

    let chargeId: string;
    try {
      ({ chargeId } = await payments.charge({ orderId: request.orderId, amountCents: price.totalCents }));
    } catch (cause) {
      await inventory.release(reservationId);
      throw new PaymentFailedError(request.orderId, { cause });
    }

    const order: Order = {
      id: request.orderId,
      customerEmail: request.customerEmail,
      lines: request.lines,
      price,
      reservationId,
      chargeId,
    };
    await notifyCustomer(mailer, confirmationEmail(order));
    return order;
  }

  return {
    placeOrder(request) {
      const existing = orders.get(request.orderId);
      if (existing !== undefined) {
        return existing;
      }
      const placing = place(request);
      orders.set(request.orderId, placing);
      // A failed placement is forgotten, so the same id can be placed again.
      placing.catch(() => orders.delete(request.orderId));
      return placing;
    },
  };
}
