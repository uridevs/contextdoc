# ADR-0006: Agents propose, people confirm

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

Agents write most of the code and can write most of the documentation. What they cannot do is say what the product is supposed to do. Human review is the scarce resource and must not be spent on what a machine can check.

## Considered options

1. Agents can only propose. Every confirmation is made by an identified person.
2. Confirming automatically what an agent writes.
3. Approving every change by hand.

## Decision

A claim starts as `proposed`, inside the delta of a change record. When the delta is applied it enters the capability document as `inferred`: written down, with no person behind it yet. Only a person moves it to `confirmed`. A claim is shown as `in-doubt` while its code is not the one a person last saw, unless an accepted test holds it (ADR-0025), and a claim that no longer applies is `retired`.

## Consequences

- Every view shows the status of each claim, so a reader knows what a person stands behind.
- Who recorded and who confirmed each claim is kept in the change records, which nothing edits.
- People review a short list: proposals and claims in doubt.
