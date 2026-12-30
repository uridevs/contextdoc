# sample-app

A small TypeScript library that places book orders. It is the test bench for ContextDoc: anchoring, `check`, and telling strong tests from weak ones. The [sample store](../sample-store) holds the rules below, tied to their code and, all but one, to their tests.

A change in the code of a rule puts it in doubt in that store. When the rule is still true, a person can [say so](../../README.md#say-that-a-claim-is-still-true) with `reaffirm`, on a copy of the store.

It has no dependencies. Its source is under 250 lines, without tests.

## Capabilities

The tests have different strengths on purpose. Do not "fix" the weak ones: the tool has to tell them apart.

| Capability | Files | Rules | Tests | Intended strength |
|---|---|---|---|---|
| Order price | `src/pricing.ts`, `src/money.ts` | 10 % off from 5 copies of the same title | `test/pricing.test.ts`: *takes 10 % off from five copies of the same title*, *charges full price below five copies of a title*, *adds up copies of the same title across lines*, *does not add up copies of different titles* | `asserts-real` |
| | | The tax is applied after the discount | *applies the tax after the discount* | `asserts-real` |
| | | Amounts are rounded to the cent, half up | *rounds half a cent up* | `asserts-real` |
| Order placement | `src/placement.ts` | Stock is reserved before charging | `test/placement.test.ts`: *reserves stock before charging* | `asserts-with-fakes` |
| | | A failed charge releases the reservation | *releases the reservation when the charge fails* | `asserts-with-fakes` |
| | | Placing the same order id twice does not create a second order | *does not create a second order for the same id* | `asserts-with-fakes` |
| Customer notice | `src/notification.ts` | The notice is sent through the injected mail gateway | `test/notification.test.ts`: *sends the confirmation email* | `runs-only` |
| | | A failed notice is retried twice | none | `none` |
| | | A failed notice never fails the placement | `test/placement.test.ts`: *places the order even when the notice fails* | `asserts-with-fakes` |

Strengths follow `TestStrength` in [`docs/architecture.md`](../../docs/architecture.md#data-model):

- `asserts-real`: checks real results of the real code.
- `asserts-with-fakes`: checks results, but through fake collaborators (payment gateway, inventory, mailer).
- `runs-only`: runs the code and checks nothing.
- `none`: no test.

## Known limits

The sample app is a test bench, and its flaws are useful to it. These four are known and kept on purpose: they are not oversights, so do not fix them.

- The customer notice has no timeout, and its retries have no backoff.
- An error while the reservation is released can mask the `PaymentFailedError` that explains the failed charge.
- Sharing one in-flight placement between two requests with the same order id, and the forget-on-failure that lets a failed id be placed again, are not tested.
- Idempotency is by `orderId` only: a second request with the same id and other lines gets the first order.

## Run the tests

From the repository root:

```sh
pnpm vitest run --project @contextdoc/sample-app
```
