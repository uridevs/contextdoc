import type { Order } from './placement.js';

/** An email to a customer. */
export interface Email {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}

/** The mail gateway, injected so that the library sends nothing by itself. */
export interface Mailer {
  send(email: Email): Promise<void>;
}

/** How many times a failed notice is retried after the first attempt. */
export const NOTICE_RETRIES = 2;

/**
 * Sends a notice to the customer through the mail gateway.
 *
 * A failed attempt is retried NOTICE_RETRIES times. The notice never throws:
 * it resolves to true when the email was sent and to false when every attempt
 * failed, so a failed notice cannot fail the order that triggered it.
 */
export async function notifyCustomer(mailer: Mailer, email: Email): Promise<boolean> {
  for (let attempt = 0; attempt <= NOTICE_RETRIES; attempt += 1) {
    try {
      await mailer.send(email);
      return true;
    } catch {
      // Try again until the retries run out.
    }
  }
  return false;
}

/** The email that confirms a placed order. */
export function confirmationEmail(order: Order): Email {
  const lines = order.lines.map((line) => `${String(line.quantity)} x ${line.title}`);
  return {
    to: order.customerEmail,
    subject: `Order ${order.id} confirmed`,
    body: [...lines, `Total: ${(order.price.totalCents / 100).toFixed(2)}`].join('\n'),
  };
}
