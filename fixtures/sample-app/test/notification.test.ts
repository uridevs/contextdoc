import { describe, it } from 'vitest';
import { notifyCustomer } from '../src/notification.js';

// Intended strength: runs-only. The test runs the code and checks nothing.
// The retry rule (two retries) has no test on purpose.
describe('customer notice', () => {
  it('sends the confirmation email', async () => {
    await notifyCustomer(
      { send: () => Promise.resolve() },
      { to: 'reader@example.com', subject: 'Order order-1 confirmed', body: 'Total: 20.00' },
    );
  });
});
