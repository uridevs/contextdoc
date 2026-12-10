# ADR-0015: Interoperate with external behavior catalogs through importers

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

Other tools already describe what a codebase does as lists of behaviors tied to code and tests. Their content overlaps with the derived layer of ContextDoc. This decision was informed by a private audit workbench that keeps an agent-written catalog of behaviors for a real project. Its name and figures are left out until its author agrees to be cited.

## Considered options

1. An importer per external format. Imported cards become behaviors, with their anchors, tests and test strength. Only what a person promotes becomes a claim.
2. Integrating the other tool's code.
3. Importing the cards as claims.

## Decision

Importers, with no shared code. A behavior written by an agent from the code says what the code does, not what the product is supposed to do, so it never arrives as a claim.

## Consequences

- The two tools evolve independently; a format change on the other side only touches the importer.
- Line ranges are converted to symbol anchors on import. What cannot be resolved is listed and not imported.
- The first importer targets a format that is still changing, so it ships after the core, in milestone 5.
