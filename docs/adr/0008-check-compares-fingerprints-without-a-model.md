# ADR-0008: `check` compares fingerprints and uses no model

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

The check that decides whether documentation is still valid runs on every pull request and in local hooks. It has to give the same answer every time.

## Considered options

1. `check` compares the stored fingerprint of each anchor with the code as it is now. No model is involved.
2. Asking a model on every check whether a diff affects a claim.

## Decision

The deterministic comparison. It is free, fast and reproducible in CI.

## Consequences

- A change that alters an anchored symbol without altering what the claim says still raises a doubt. Tests as evidence reduce this (ADR-0012).
- Triage with a model ("does this diff affect this claim?") stays a later, optional feature.
