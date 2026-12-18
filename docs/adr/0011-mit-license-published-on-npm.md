# ADR-0011: MIT license, published on npm

- Status: superseded by ADR-0018
- Date: 2026-12-10

## Context and problem statement

The project is public and meant to be adopted by teams and read as a portfolio piece.

## Considered options

1. MIT.
2. Apache-2.0.
3. A restrictive license.

## Decision

MIT. It is the license of the main dependencies and the one that asks least of an adopter. The package is published on npm as `contextdoc` and its command is `ctxdoc`. Version 0.1 is published after milestone 4, without waiting for 1.0.

## Consequences

- Anyone can use, fork and embed the tool.
- No patent grant, which Apache-2.0 would add.
