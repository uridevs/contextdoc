# ADR-0016: Collision-free ids behind a port

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

Claims and change records are referred to by id from other files, from the command line and from views. Several branches add claims to the same capability at the same time, and the files are merged by git.

## Considered options

1. A short random id from an `IdSource` port: a prefix (`clm-` for claims, `chg-` for change records) and 8 characters of lowercase Crockford base32.
2. Sequential ids per capability.
3. Ids derived from the text of the claim.

## Decision

Random ids behind a port. With sequential ids, two branches that each add a claim produce the same id, and git merges both without a conflict. An id derived from the text changes when a typo is fixed, which breaks every reference to it.

## Consequences

- Two branches can add claims to the same capability and merge cleanly.
- Ids carry no meaning and are harder to read aloud; views show them next to the text.
- The core never calls a random source: tests inject a fixed `IdSource`, so generated files are reproducible.
- `lint` still reports an id used twice.
