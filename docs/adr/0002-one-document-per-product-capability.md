# ADR-0002: One document per product capability

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

The questions the tool answers arrive weeks or months after the code was written: how does this work, and why was it done this way? The person asking is looking for a capability of the product ("order placement"), while the knowledge is produced one change at a time, in commits, pull requests and tickets.

## Considered options

1. A document per capability, kept up to date by the changes that touch it.
2. A document per feature or pull request.
3. A document per source file.

## Decision

The capability is the unit of documentation and the change is the unit of capture. A change leaves a record; the record becomes a delta on the capabilities it touches.

## Consequences

- Knowledge about one capability stays in one place instead of being spread over the changes that built it.
- The tool needs routing from changed files to capabilities, done with path globs and anchors.
- Capability boundaries are a product judgement: the tool proposes them and a person names them (ADR-0010).
