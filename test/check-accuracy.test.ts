import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as SampleApp from '../fixtures/sample-app/src/index.js';
import { applyCase, cases } from '../scripts/check-accuracy-cases.js';

const repository = join(import.meta.dirname, '..');
const source = join(repository, 'fixtures', 'sample-app', 'src');

let scratch: string;
let files: Map<string, string>;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'contextdoc-check-accuracy-'));
  files = new Map();
  for (const name of await readdir(source)) {
    // git on Windows may write them with CRLF.
    files.set(`src/${name}`, (await readFile(join(source, name), 'utf8')).replaceAll('\r\n', '\n'));
  }
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** What the sample app does with orders that reach every rule and its limits, as one text. */
async function whatItDoes(app: typeof SampleApp): Promise<string> {
  const seen: unknown[] = [];
  const line = (title: string, unitPriceCents: number, quantity: number): SampleApp.OrderLine => ({ title, unitPriceCents, quantity });
  const orders = [
    [line('Dune', 2000, 4)],
    [line('Dune', 2000, 5)],
    [line('Dune', 1999, 6)],
    [line('Dune', 2000, 3), line('Dune', 2000, 2)],
    [line('Dune', 2000, 5), line('Emma', 1000, 5)],
    [line('Emma', 1225, 1)],
    [line('Dune', 1999, 5)],
    [],
  ];
  for (const lines of orders) {
    for (const tax of [0, 2, 4, 5.5, 21]) seen.push(app.priceOrder(lines, tax));
  }

  const place = async (options: { chargeFails?: boolean; failedMails?: number; customerEmail?: string }): Promise<void> => {
    const calls: unknown[] = [];
    let mails = 0;
    const placing = app.createOrderPlacement({
      inventory: {
        reserve: (lines) => Promise.resolve(calls.push(['reserve', lines])).then(() => 'reservation-1'),
        release: (reservation) => Promise.resolve(calls.push(['release', reservation])).then(() => undefined),
      },
      payments: {
        charge: (request) => {
          calls.push(['charge', request]);
          return options.chargeFails === true ? Promise.reject(new Error('card declined')) : Promise.resolve({ chargeId: 'charge-1' });
        },
      },
      mailer: {
        send: (email) => {
          calls.push(['send', email]);
          mails += 1;
          return mails <= (options.failedMails ?? 0) ? Promise.reject(new Error('mail down')) : Promise.resolve();
        },
      },
    });
    const request = { orderId: 'order-1', customerEmail: options.customerEmail ?? 'reader@example.com', lines: [line('Dune', 1999, 5)], taxRatePercent: 4 };
    // Twice: at the same time, and then again.
    const answers = [...(await Promise.allSettled([placing.placeOrder(request), placing.placeOrder(request)])), ...(await Promise.allSettled([placing.placeOrder(request)]))];
    seen.push(calls, answers.map((answer) => (answer.status === 'fulfilled' ? answer.value : String(answer.reason))));
  };
  await place({});
  await place({ chargeFails: true });
  await place({ failedMails: 1 });
  await place({ failedMails: 100 });
  await place({ customerEmail: '' });
  return JSON.stringify(seen);
}

describe('the changes that measure check', () => {
  it('are at least twenty, with a name each, and from five to six copies is one of them', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
    expect(new Set(cases.map(({ name }) => name)).size).toBe(cases.length);
    expect(cases.flatMap(({ edits }) => edits).map(({ from, to }) => [from, to])).toContainEqual(['BULK_QUANTITY = 5', 'BULK_QUANTITY = 6']);
  });

  it('name claims that are in the sample store', async () => {
    const folder = join(repository, 'fixtures', 'sample-store', 'capabilities');
    const store = (await Promise.all((await readdir(folder)).map((name) => readFile(join(folder, name), 'utf8')))).join('\n');
    expect(cases.flatMap(({ claim }) => (claim === undefined || store.includes(`text: ${claim}\n`) ? [] : [claim]))).toEqual([]);
  });

  it('leave code that compiles, and change what it does only when the list says so', { timeout: 60_000 }, async () => {
    const variants = [files, ...cases.map((one) => applyCase(one, files))];
    await writeFile(join(scratch, 'package.json'), '{ "type": "module" }\n');
    const roots: string[] = [];
    for (const [index, variant] of variants.entries()) {
      for (const [file, text] of variant) {
        const path = join(scratch, String(index), file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, text);
        roots.push(path);
      }
    }
    const program = ts.createProgram(roots, {
      target: ts.ScriptTarget.ES2024,
      lib: ['lib.es2024.d.ts'],
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      types: [],
      strict: true,
      verbatimModuleSyntax: true,
    });
    const problems = ts.getPreEmitDiagnostics(program).map((problem) => `${problem.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(problem.messageText, ' ')}`);
    expect(problems).toEqual([]);
    program.emit();

    const done: string[] = [];
    for (const index of variants.keys()) {
      const app = (await import(pathToFileURL(join(scratch, String(index), 'src', 'index.js')).href)) as typeof SampleApp;
      done.push(await whatItDoes(app));
    }
    const [before, ...after] = done;
    expect(cases.map(({ name }, index) => ({ name, changesWhatItDoes: after[index] !== before }))).toEqual(
      cases.map(({ name, claim }) => ({ name, changesWhatItDoes: claim !== undefined })),
    );
  });

  it('fail with their name when their text is not in the file, or is there twice', () => {
    const one = { name: 'Seven copies', why: '', edits: [{ file: 'src/pricing.ts', from: 'BULK_QUANTITY = 7', to: '' }] };
    expect(() => applyCase(one, files)).toThrow('"Seven copies" cannot be applied to src/pricing.ts: this text has to be there once, and is not in it: "BULK_QUANTITY = 7"');
    expect(() => applyCase({ ...one, edits: [{ file: 'src/pricing.ts', from: 'BULK_QUANTITY', to: '' }] }, files)).toThrow('"Seven copies" cannot be applied to src/pricing.ts: this text has to be there once, and is in it 3 times');
  });
});
