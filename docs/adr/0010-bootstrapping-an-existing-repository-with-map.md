# ADR-0010: Bootstrapping an existing repository with `map`

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

A team adopts the tool on a repository that already has years of code and no capability documents.

## Considered options

1. `map` proposes candidate capabilities from the structure of the repository (folders, modules, routes) and a person names them. The recorded layer starts empty.
2. Filling the documents with a model from the git history.

## Decision

`map`, with an empty recorded layer.

## Consequences

- Adoption costs no tokens and produces nothing a person has to distrust.
- The documents fill up as changes arrive. Old decisions are not recovered unless someone records them.
- Backfilling from history stays an optional feature.
