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

/** @type {string[][]} */
const commands = [
  ['init'],
  [
    'capability',
    'add',
    'order-pricing',
    '--title',
    'Order price',
    '--summary',
    'How the price of a book order is computed: discounts, tax and rounding.',
    '--path',
    'fixtures/sample-app/src/pricing.ts',
    '--path',
    'fixtures/sample-app/src/money.ts',
  ],
  [
    'claim',
    'add',
    'order-pricing',
    '--kind',
    'rule',
    '--audience',
    'both',
    '--text',
    'Five or more copies of the same title get 10% off that title.',
    '--source',
    readme,
  ],
  [
    'claim',
    'add',
    'order-pricing',
    '--kind',
    'rule',
    '--audience',
    'both',
    '--text',
    'The tax is applied after the discount.',
    '--source',
    readme,
  ],
  [
    'claim',
    'add',
    'order-pricing',
    '--kind',
    'rule',
    '--audience',
    'both',
    '--text',
    'Amounts are rounded to the cent, half up.',
    '--source',
    readme,
  ],
  ['render'],
  ['lint'],
];

/**
 * Creates the sample store in a folder that does not exist yet.
 * @param {string} storeFolder
 * @returns {Promise<void>}
 */
export async function writeSampleStore(storeFolder) {
  let counter = 0;
  for (const command of commands) {
    let stderr = '';
    const code = await runCli([...command, '--store', storeFolder], {
      // init names the project after the current directory.
      cwd: join(repository, 'fixtures', 'sample-app'),
      env: { CONTEXTDOC_ACTOR_NAME: 'Sample Author', CONTEXTDOC_ACTOR_EMAIL: 'author@example.com' },
      stdout: () => undefined,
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
      },
    });
    if (code !== 0) {
      throw new Error(`ctxdoc ${command.join(' ')} exited ${String(code)}: ${stderr}`);
    }
  }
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
