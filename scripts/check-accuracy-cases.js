// @ts-check
// Small changes of fixtures/sample-app, for scripts/check-accuracy.js to measure how often
// ctxdoc check is right.
//
// Whether a change alters what the code does was written before check was run on it. Do not move
// one to the other side because of what check says. test/check-accuracy.test.ts runs the sample
// app with each change, and fails when what is written here is not so.

/**
 * @typedef {object} Edit
 * @property {string} file from fixtures/sample-app
 * @property {string} from a text that is in the file once
 * @property {string} to what takes its place
 */

/**
 * @typedef {object} Case
 * @property {string} name
 * @property {string} why why it changes what the code does, or why it does not
 * @property {Edit[]} edits
 * @property {string} [claim] Only when it changes what the code does: the claim that a person has
 *   to look at again. The change is detected when check names this one, and not when it names others.
 * @property {string} [missed] Why check does not name that claim, when it is known that it does not.
 *   Without it, not naming it makes the pull request fail.
 */

const bulkDiscount = 'Five or more copies of the same title get 10% off that title.';
const taxAfterDiscount = 'The tax is applied after the discount.';
const roundedHalfUp = 'Amounts are rounded to the cent, half up.';
const stockFirst = 'Stock is reserved before charging.';
const releasedOnFailure = 'A failed charge releases the reservation.';
const sameIdTwice = 'Placing the same order id twice does not create a second order.';
const throughGateway = 'The notice is sent through the injected mail gateway.';
const retriedTwice = 'A failed notice is retried twice.';
const neverFailsPlacement = 'A failed notice never fails the placement.';

const pricing = 'src/pricing.ts';
const money = 'src/money.ts';
const placement = 'src/placement.ts';
const notification = 'src/notification.ts';

const bulkQuantity = `/** From this many copies of the same title, the title gets the bulk discount. */
export const BULK_QUANTITY = 5;
`;
const bulkDiscountPercent = `/** The bulk discount, as a percentage of the title's subtotal. */
export const BULK_DISCOUNT_PERCENT = 10;
`;
const percentOf = `/**
 * Takes a percentage of an amount in cents, rounded to the cent, half up.
 */
export function percentOf(amountCents: number, percent: number): number {
  return divideRoundingHalfUp(amountCents * percent, 100);
}
`;
const divideRoundingHalfUpComment = `/**
 * Divides two non-negative integers`;

/** @type {Case[]} */
const changesOfBehaviour = [
  {
    name: 'The bulk discount starts at six copies, not five',
    why: 'Five copies pay full price',
    claim: bulkDiscount,
    edits: [{ file: pricing, from: 'BULK_QUANTITY = 5', to: 'BULK_QUANTITY = 6' }],
  },
  {
    name: 'The bulk discount is 15%, not 10%',
    why: 'The customer pays less',
    claim: bulkDiscount,
    edits: [{ file: pricing, from: 'BULK_DISCOUNT_PERCENT = 10', to: 'BULK_DISCOUNT_PERCENT = 15' }],
  },
  {
    name: 'The bulk discount needs more than the quantity, not at least it',
    why: 'Five copies pay full price',
    claim: bulkDiscount,
    edits: [{ file: pricing, from: '>= BULK_QUANTITY', to: '> BULK_QUANTITY' }],
  },
  {
    name: 'Copies of one title in several lines are not added up',
    why: 'Three copies and two of the same title get no discount',
    claim: bulkDiscount,
    edits: [{ file: pricing, from: 'title.quantity += line.quantity', to: 'title.quantity = line.quantity' }],
  },
  {
    name: 'Only the last title with a discount gets it',
    why: 'With two titles of five copies, one pays full price',
    claim: bulkDiscount,
    edits: [{ file: pricing, from: 'discountCents += percentOf', to: 'discountCents = percentOf' }],
  },
  {
    name: 'The total does not take off the discount',
    why: 'The discount is shown and not applied',
    claim: bulkDiscount,
    edits: [{ file: pricing, from: 'totalCents: subtotalCents - discountCents + taxCents', to: 'totalCents: subtotalCents + taxCents' }],
  },
  {
    name: 'The tax is taken before the discount',
    why: 'The tax is higher when there is a discount',
    claim: taxAfterDiscount,
    edits: [{ file: pricing, from: 'percentOf(subtotalCents - discountCents, taxRatePercent)', to: 'percentOf(subtotalCents, taxRatePercent)' }],
  },
  {
    name: 'The tax is not rounded',
    why: 'The tax can have parts of a cent',
    claim: roundedHalfUp,
    edits: [
      {
        file: pricing,
        from: 'percentOf(subtotalCents - discountCents, taxRatePercent)',
        to: '((subtotalCents - discountCents) * taxRatePercent) / 100',
      },
    ],
  },
  {
    name: 'Half a cent is rounded down',
    why: '999.5 becomes 999',
    claim: roundedHalfUp,
    edits: [
      {
        file: money,
        from: 'Math.floor((2 * numerator + denominator) / (2 * denominator))',
        to: 'Math.ceil((2 * numerator - denominator) / (2 * denominator))',
      },
    ],
  },
  {
    name: 'The helper of percentages divides by 1000',
    why: 'The discount is 1%, and the tax a tenth of what it was',
    claim: bulkDiscount,
    edits: [{ file: money, from: 'amountCents * percent, 100)', to: 'amountCents * percent, 1000)' }],
  },
  {
    name: 'The division behind the helper of percentages gives half',
    why: 'The discount is 5%, and the tax half of what it was',
    claim: bulkDiscount,
    missed: 'The claim is tied to percentOf, and not to the division that percentOf calls. Only the claim on rounding is',
    edits: [{ file: money, from: '/ (2 * denominator)', to: '/ (4 * denominator)' }],
  },
  {
    name: 'The stock is reserved after the charge',
    why: 'The customer can pay for copies that there are not',
    claim: stockFirst,
    edits: [
      {
        file: placement,
        from: '    const reservationId = await inventory.reserve(request.lines);\n',
        to: "    let reservationId = '';\n",
      },
      {
        file: placement,
        from: 'amountCents: price.totalCents }));\n',
        to: 'amountCents: price.totalCents }));\n      reservationId = await inventory.reserve(request.lines);\n',
      },
    ],
  },
  {
    name: 'A failed charge does not release the stock',
    why: 'The copies stay reserved for nobody',
    claim: releasedOnFailure,
    edits: [{ file: placement, from: '      await inventory.release(reservationId);\n', to: '' }],
  },
  {
    name: 'The orders already placed are not kept',
    why: 'The same id twice places two orders',
    claim: sameIdTwice,
    edits: [{ file: placement, from: '      orders.set(request.orderId, placing);\n', to: '' }],
  },
  {
    name: 'A failed order is not forgotten',
    why: 'Placing it again gives the old failure, and does not try',
    claim: sameIdTwice,
    edits: [{ file: placement, from: '      placing.catch(() => orders.delete(request.orderId));\n', to: '' }],
  },
  {
    name: 'The customer is charged the price before the discount',
    why: 'The discount is computed and not given',
    claim: bulkDiscount,
    missed: 'The claim is tied to how the price is computed, and not to createOrderPlacement, which charges it',
    edits: [{ file: placement, from: 'amountCents: price.totalCents', to: 'amountCents: price.subtotalCents' }],
  },
  {
    name: 'The notice is not asked for',
    why: 'The customer is told nothing',
    claim: throughGateway,
    edits: [{ file: placement, from: '    await notifyCustomer(mailer, confirmationEmail(order));\n', to: '' }],
  },
  {
    name: 'An order whose notice fails is refused',
    why: 'It is paid for, and the caller is told that it failed',
    claim: neverFailsPlacement,
    edits: [
      {
        file: placement,
        from: '    await notifyCustomer(mailer, confirmationEmail(order));\n',
        to: "    if (!(await notifyCustomer(mailer, confirmationEmail(order)))) throw new Error('The notice was not sent.');\n",
      },
    ],
  },
  {
    name: 'The notice is not given to the mail gateway',
    why: 'Nothing is sent, and it says that it was',
    claim: throughGateway,
    edits: [{ file: notification, from: '      await mailer.send(email);\n', to: '' }],
  },
  {
    name: 'The retries stop one before',
    why: 'A failed notice is retried once',
    claim: retriedTwice,
    edits: [{ file: notification, from: 'attempt <= NOTICE_RETRIES', to: 'attempt < NOTICE_RETRIES' }],
  },
  {
    name: 'A failed notice is retried three times, not two',
    why: 'There is one attempt more',
    claim: retriedTwice,
    edits: [{ file: notification, from: 'NOTICE_RETRIES = 2', to: 'NOTICE_RETRIES = 3' }],
  },
  {
    name: 'A notice that is not sent throws',
    why: 'The placement fails with it',
    claim: neverFailsPlacement,
    edits: [{ file: notification, from: '  return false;\n', to: "  throw new Error('The notice was not sent.');\n" }],
  },
  {
    name: 'Writing the email throws when there is no address',
    why: 'The placement fails, already paid for',
    claim: neverFailsPlacement,
    missed: 'No claim is tied to confirmationEmail, which writes the email',
    edits: [
      {
        file: notification,
        from: '  const lines = order.lines.map(',
        to: "  if (order.customerEmail === '') throw new Error('There is no address.');\n  const lines = order.lines.map(",
      },
    ],
  },
];

/** @type {Case[]} */
const otherChanges = [
  {
    name: 'A comment is written again',
    why: 'It is a comment',
    edits: [{ file: pricing, from: 'From this many copies of the same title, the title gets the bulk discount.', to: 'The copies of a title that make it cheaper.' }],
  },
  {
    name: 'A comment inside a function is deleted',
    why: 'It is a comment',
    edits: [{ file: notification, from: '      // Try again until the retries run out.\n', to: '' }],
  },
  {
    name: 'The parameters of a function go one on each line',
    why: 'It is layout',
    edits: [
      {
        file: pricing,
        from: 'priceOrder(lines: readonly OrderLine[], taxRatePercent: number)',
        to: 'priceOrder(\n  lines: readonly OrderLine[],\n  taxRatePercent: number,\n)',
      },
    ],
  },
  {
    name: 'A semicolon is left out',
    why: 'The line ends in the same place without it',
    edits: [{ file: money, from: 'percent, 100);', to: 'percent, 100)' }],
  },
  {
    name: 'Parentheses that change nothing are added',
    why: 'The sum was already done in that order',
    edits: [{ file: pricing, from: 'totalCents: subtotalCents - discountCents + taxCents', to: 'totalCents: (subtotalCents - discountCents) + taxCents' }],
  },
  {
    name: 'Two constants change places',
    why: 'Neither uses the other',
    edits: [
      { file: pricing, from: `${bulkQuantity}\n${bulkDiscountPercent}`, to: `${bulkDiscountPercent}\n${bulkQuantity}` },
    ],
  },
  {
    name: 'Two functions change places',
    why: 'A function can be used above the line where it is written',
    edits: [
      { file: money, from: `\n${percentOf}`, to: '' },
      { file: money, from: divideRoundingHalfUpComment, to: `${percentOf}\n${divideRoundingHalfUpComment}` },
    ],
  },
  {
    name: 'Two imports change places',
    why: 'Neither module does anything when it is loaded',
    edits: [
      { file: placement, from: "import { confirmationEmail, notifyCustomer } from './notification.js';\n", to: '' },
      {
        file: placement,
        from: "import { priceOrder } from './pricing.js';\n",
        to: "import { priceOrder } from './pricing.js';\nimport { confirmationEmail, notifyCustomer } from './notification.js';\n",
      },
    ],
  },
  {
    name: 'A function that nobody uses is added to the file',
    why: 'Nobody calls it',
    edits: [
      {
        file: money,
        from: divideRoundingHalfUpComment,
        to: `/** Whole euros or dollars, in cents. */\nexport function toCents(units: number): number {\n  return units * 100;\n}\n\n${divideRoundingHalfUpComment}`,
      },
    ],
  },
  {
    name: 'A type gets an optional field',
    why: 'Nothing reads it, and types are not there when the code runs',
    edits: [{ file: pricing, from: '  readonly title: string;\n', to: '  readonly title: string;\n  readonly isbn?: string;\n' }],
  },
  {
    name: 'Hard: a parameter has another name',
    why: 'Whoever calls does not see it',
    edits: [
      { file: money, from: 'numerator: number', to: 'dividend: number' },
      { file: money, from: '2 * numerator', to: '2 * dividend' },
    ],
  },
  {
    name: 'Hard: a local constant has another name',
    why: 'It is not seen outside its function',
    edits: [
      {
        file: placement,
        from: 'const existing = orders.get(request.orderId);\n      if (existing !== undefined) {\n        return existing;',
        to: 'const known = orders.get(request.orderId);\n      if (known !== undefined) {\n        return known;',
      },
    ],
  },
  {
    name: 'Hard: the account of the rounding is written in another way',
    why: 'Above and below are divided by two, so the result is the same',
    edits: [
      {
        file: money,
        from: '(2 * numerator + denominator) / (2 * denominator)',
        to: '(numerator + denominator / 2) / denominator',
      },
    ],
  },
  {
    name: 'Hard: += is written in full',
    why: 'It is the same sum',
    edits: [{ file: pricing, from: 'subtotalCents += title.subtotalCents', to: 'subtotalCents = subtotalCents + title.subtotalCents' }],
  },
  {
    name: 'Hard: a comparison is written the other way round',
    why: 'a >= b is b <= a',
    edits: [{ file: pricing, from: 'title.quantity >= BULK_QUANTITY', to: 'BULK_QUANTITY <= title.quantity' }],
  },
  {
    name: 'Hard: a part of an account gets a name',
    why: 'The same account, in two lines',
    edits: [
      {
        file: money,
        from: '  return divideRoundingHalfUp(amountCents * percent, 100);',
        to: '  const hundredths = amountCents * percent;\n  return divideRoundingHalfUp(hundredths, 100);',
      },
    ],
  },
  {
    name: 'Hard: two sums that do not depend on each other change places',
    why: 'Neither uses the result of the other',
    edits: [
      {
        file: pricing,
        from: '    title.quantity += line.quantity;\n    title.subtotalCents += line.unitPriceCents * line.quantity;\n',
        to: '    title.subtotalCents += line.unitPriceCents * line.quantity;\n    title.quantity += line.quantity;\n',
      },
    ],
  },
  {
    name: 'Hard: the attempts are counted down',
    why: 'There are as many as before',
    edits: [
      {
        file: notification,
        from: 'let attempt = 0; attempt <= NOTICE_RETRIES; attempt += 1',
        to: 'let left = NOTICE_RETRIES; left >= 0; left -= 1',
      },
    ],
  },
  {
    name: 'Hard: the braces around one statement are left out',
    why: 'An if takes one statement without them',
    edits: [
      {
        file: placement,
        from: 'if (existing !== undefined) {\n        return existing;\n      }',
        to: 'if (existing !== undefined) return existing;',
      },
    ],
  },
  {
    name: 'Hard: a function goes to the file that uses it',
    why: 'It does the same from there, and nobody else used it',
    edits: [
      { file: money, from: `\n${percentOf}`, to: '' },
      { file: pricing, from: "import { percentOf } from './money.js';\n", to: `import { divideRoundingHalfUp } from './money.js';\n\n${percentOf}` },
    ],
  },
];

export const cases = [...changesOfBehaviour, ...otherChanges];

/**
 * The files with one change made. A text that is not in its file, or is there twice, is an error:
 * a change that is not made would be measured as one that check does not see.
 * @param {Case} one
 * @param {ReadonlyMap<string, string>} files the text of each file, by its path from fixtures/sample-app
 * @returns {Map<string, string>}
 */
export function applyCase({ name, edits }, files) {
  const changed = new Map(files);
  for (const { file, from, to } of edits) {
    const parts = (changed.get(file) ?? '').split(from);
    if (parts.length !== 2) {
      const found = parts.length === 1 ? 'is not in it' : `is in it ${String(parts.length - 1)} times`;
      throw new Error(`"${name}" cannot be applied to ${file}: this text has to be there once, and ${found}: ${JSON.stringify(from)}`);
    }
    changed.set(file, parts.join(to));
  }
  return changed;
}
