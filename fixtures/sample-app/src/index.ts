export { BULK_DISCOUNT_PERCENT, BULK_QUANTITY, priceOrder } from './pricing.js';
export type { OrderLine, PriceBreakdown } from './pricing.js';
export { createOrderPlacement, PaymentFailedError } from './placement.js';
export type {
  Inventory,
  Order,
  OrderPlacement,
  OrderPlacementDependencies,
  PaymentGateway,
  PlaceOrderRequest,
} from './placement.js';
export { confirmationEmail, NOTICE_RETRIES, notifyCustomer } from './notification.js';
export type { Email, Mailer } from './notification.js';
