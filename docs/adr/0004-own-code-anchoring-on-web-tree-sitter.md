# ADR-0004: Own code anchoring on web-tree-sitter

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

A claim is only trustworthy while the code it describes has not changed under it. The tool needs to tie each claim to a piece of code and notice, without reading anything twice, when that code changes.

## Considered options

1. Own anchors built on web-tree-sitter (WASM). An anchor is `path#Symbol`; its fingerprint is a hash of the symbol's normalized syntax tree. Modes: `body`, `signature` and `file`. Tests are anchored by their title.
2. Integrating drift, a Zig binary under the MIT license.
3. The TypeScript compiler API.

## Decision

Own anchors on web-tree-sitter, with an anchor syntax compatible with drift's. drift binds whole documents rather than individual claims and requires shipping a binary. The compiler API only covers TypeScript and JavaScript.

## Consequences

- Formatting and comments do not change a fingerprint; a change in behavior does.
- WASM is slower than a native binding, but nothing has to be compiled on Windows or macOS.
- TypeScript, TSX and JavaScript come first. Each further language is a grammar plus the queries that find its symbols.
