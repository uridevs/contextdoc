// @ts-check
// Writes fixtures/sample-store with the ctxdoc commands, the way a person would, but with a
// fixed clock, fixed ids, a fixed author and a fixed commit, so every run gives the same bytes.
// test/sample-store.test.ts compares a fresh run with the files in the repository.
//
// To regenerate it after a change to the commands: pnpm build, then pnpm sample-store.

import { mkdtemp, rename, rm } from 'node:fs/promises';
import { argv, stdout } from 'node:process';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encodeId } from '@contextdoc/core';
import { runCli } from 'contextdoc';

const repository = join(import.meta.dirname, '..');

/** The commit that added fixtures/sample-app, the code this store describes. */
const sampleAppCommit = '54dea85c22836bd0642b708d7e4460210794e63e';

const readme = 'page:fixtures/sample-app/README.md';

const app = 'fixtures/sample-app';
const priceOrder = `${app}/src/pricing.ts#priceOrder`;
const percentOf = `${app}/src/money.ts#percentOf`;
const createOrderPlacement = `${app}/src/placement.ts#createOrderPlacement`;
const notifyCustomer = `${app}/src/notification.ts#notifyCustomer`;

/**
 * The table of fixtures/sample-app/README.md, with the code that fulfils each rule: every piece
 * that could make the sentence false by a change in what that piece is for, and no other.
 * What is inside createOrderPlacement has no name that a claim can be tied to, so it counts whole.
 * @type {{ id: string, title: string, summary: string, paths: string[], rules: { text: string, code: string[], tests: string[] }[] }[]}
 */
const capabilities = [
  {
    id: 'order-pricing',
    title: 'Order price',
    summary: 'How the price of a book order is computed: discounts, tax and rounding.',
    paths: [`${app}/src/pricing.ts`, `${app}/src/money.ts`],
    rules: [
      {
        text: 'Five or more copies of the same title get 10% off that title.',
        code: [
          priceOrder,
          `${app}/src/pricing.ts#BULK_QUANTITY`,
          `${app}/src/pricing.ts#BULK_DISCOUNT_PERCENT`,
          percentOf,
        ],
        tests: [
          `asserts-real:${app}/test/pricing.test.ts#takes 10 % off from five copies of the same title`,
          `asserts-real:${app}/test/pricing.test.ts#charges full price below five copies of a title`,
          `asserts-real:${app}/test/pricing.test.ts#adds up copies of the same title across lines`,
          `asserts-real:${app}/test/pricing.test.ts#does not add up copies of different titles`,
        ],
      },
      {
        text: 'The tax is applied after the discount.',
        code: [priceOrder],
        tests: [`asserts-real:${app}/test/pricing.test.ts#applies the tax after the discount`],
      },
      {
        text: 'Amounts are rounded to the cent, half up.',
        // priceOrder too: it decides that every amount goes through percentOf.
        code: [`${app}/src/money.ts#divideRoundingHalfUp`, percentOf, priceOrder],
        tests: [`asserts-real:${app}/test/pricing.test.ts#rounds half a cent up`],
      },
    ],
  },
  {
    id: 'order-placement',
    title: 'Order placement',
    summary: 'What happens when a book order is placed: stock, charge and repeated requests.',
    paths: [`${app}/src/placement.ts`],
    rules: [
      {
        text: 'Stock is reserved before charging.',
        code: [createOrderPlacement],
        tests: [`asserts-with-fakes:${app}/test/placement.test.ts#reserves stock before charging`],
      },
      {
        text: 'A failed charge releases the reservation.',
        code: [createOrderPlacement],
        tests: [`asserts-with-fakes:${app}/test/placement.test.ts#releases the reservation when the charge fails`],
      },
      {
        text: 'Placing the same order id twice does not create a second order.',
        code: [createOrderPlacement],
        tests: [`asserts-with-fakes:${app}/test/placement.test.ts#does not create a second order for the same id`],
      },
    ],
  },
  {
    id: 'customer-notice',
    title: 'Customer notice',
    summary: 'How the customer is told that an order was placed, and what happens when that fails.',
    paths: [`${app}/src/notification.ts`],
    rules: [
      {
        text: 'The notice is sent through the injected mail gateway.',
        // createOrderPlacement too: it asks for the notice, and with which gateway.
        code: [notifyCustomer, createOrderPlacement],
        tests: [`runs-only:${app}/test/notification.test.ts#sends the confirmation email`],
      },
      {
        text: 'A failed notice is retried twice.',
        code: [notifyCustomer, `${app}/src/notification.ts#NOTICE_RETRIES`],
        // It has no test, on purpose.
        tests: [],
      },
      {
        text: 'A failed notice never fails the placement.',
        code: [notifyCustomer, createOrderPlacement],
        tests: [`asserts-with-fakes:${app}/test/placement.test.ts#places the order even when the notice fails`],
      },
    ],
  },
];

/**
 * Creates the sample store in a folder that does not exist yet.
 * @param {string} storeFolder
 * @returns {Promise<void>}
 */
export async function writeSampleStore(storeFolder) {
  let counter = 0;
  /**
   * @param {string[]} command
   * @returns {Promise<string>} what the command printed
   */
  const ctxdoc = async (...command) => {
    let stdout = '';
    let stderr = '';
    const code = await runCli([...command, '--store', storeFolder], {
      // init names the project after the current directory.
      cwd: join(repository, 'fixtures', 'sample-app'),
      env: { CONTEXTDOC_ACTOR_NAME: 'Sample Author' },
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      clock: { now: () => new Date('2026-12-17T10:00:00Z') },
      ids: {
        next(prefix) {
          counter += 1;
          return encodeId(prefix, [0, 0, 0, 0, counter]);
        },
      },
      git: {
        config: () => Promise.resolve(undefined),
        head: () => Promise.resolve(sampleAppCommit),
        root: () => Promise.resolve(repository),
        history: () => ({ of: () => Promise.resolve(undefined), elsewhere: () => Promise.resolve([]) }),
        past: { versionsOf: () => { throw new Error('no command looks for the code of before'); }, now: () => 0 },
      },
    });
    if (code !== 0) {
      throw new Error(`ctxdoc ${command.join(' ')} exited ${String(code)}: ${stderr}`);
    }
    return stdout;
  };

  await ctxdoc('init');
  for (const { id, title, summary, paths, rules } of capabilities) {
    await ctxdoc('capability', 'add', id, '--title', title, '--summary', summary, ...paths.flatMap((path) => ['--path', path]));
    const claims = [];
    for (const { text, code, tests } of rules) {
      const added = await ctxdoc('claim', 'add', id, '--kind', 'rule', '--audience', 'both', '--text', text, '--source', readme);
      const claim = /clm-[0-9a-z]{8}/.exec(added)?.[0];
      if (claim === undefined) {
        throw new Error(`ctxdoc claim add did not say the id of the claim: ${added}`);
      }
      claims.push({ claim, code, tests });
    }
    for (const { claim, code, tests } of claims) {
      await ctxdoc('link', claim, ...code, ...tests.flatMap((test) => ['--test', test]));
    }
  }
  await ctxdoc('render');
  await ctxdoc('lint');
}

/**
 * Writes the store in a temporary folder and puts it in the place of the old one only when it is
 * finished. The temporary folder is next to the store, because a rename cannot cross disks.
 * @param {string} folder
 * @param {(folder: string) => Promise<void>} [write]
 * @returns {Promise<void>}
 */
export async function replaceSampleStore(folder, write = writeSampleStore) {
  const temporary = await mkdtemp(join(dirname(folder), `.${basename(folder)}-`));
  try {
    const finished = join(temporary, 'store');
    await write(finished);
    await rm(folder, { recursive: true, force: true });
    await rename(finished, folder);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(argv[1] ?? '').href) {
  const folder = join(repository, 'fixtures', 'sample-store');
  await replaceSampleStore(folder);
  stdout.write('Wrote fixtures/sample-store\n');
}
