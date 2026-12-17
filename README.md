# ContextDoc

ContextDoc is a local tool that keeps a verifiable record of what a product does and why, next to the code that implements it. It is built for teams where agents write most of the code: every recorded claim is anchored to code and checked, so documentation that falls out of date is flagged instead of trusted.

## Status

Under construction: milestone 0 (repository setup). Nothing usable ships yet. The package will be published on npm as `contextdoc`, with the command `ctxdoc`.

What works today and what each milestone built, in English and Spanish: [progress page](docs/progress.html) (open the file in a browser).

## Design

- [Architecture overview](docs/architecture.md): layers, packages, data model and roadmap.
- [Architecture decision records](docs/adr/README.md): one record per decision.

## Run the tests

Requires Node.js 22.13 or later and pnpm (the version is pinned in `package.json`; `corepack enable` provides it).

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
```

## Repository layout

| Path | Contents |
|---|---|
| `packages/core` | `@contextdoc/core`: model, routing, check and policy. Does no I/O. |
| `packages/store-fs` | `@contextdoc/store-fs`: the store kept in a directory. |
| `fixtures/sample-app` | A small book-order library used as a test bench. |
| `docs/` | Architecture and decision records. |

## License

[MIT](LICENSE)
