# ADR-0007: A store port: a directory or Confluence

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

Teams keep documentation in different places, and some cannot add files to their repository at all. Where the documents live is configuration, not design.

## Considered options

1. A `Store` port with two adapters. The directory adapter works in four placements: inside the repository and versioned; inside the repository but excluded through `.git/info/exclude`, never touching `.gitignore`; at the root of a separate documentation repository; or in a folder under the user's home. The Confluence adapter keeps one page per capability, with the canonical model stored next to the page.
2. Confluence only as a place to publish to.
3. An own service with a database.

## Decision

The port with the two adapters. A service of our own would break two requirements at once: local, and free to operate.

## Consequences

- All stores pass the same contract tests.
- A local or excluded store leaves no trace in the repository; its knowledge is shared only when it is published somewhere else.
- The directory name is `.contextdoc/` and the settings file is `contextdoc.yaml`.
