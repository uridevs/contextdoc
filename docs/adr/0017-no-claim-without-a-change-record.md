# ADR-0017: No claim without a change record

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

The change is the unit of capture (ADR-0002), but the first commands a person uses add claims by hand, before agents record changes through the MCP server. The model needs one answer to where a claim comes from.

## Considered options

1. Every claim enters a capability through a change record, from the first milestone, including one typed by a person.
2. People edit capability files directly, and change records arrive with the change cycle in milestone 3.

## Decision

Every claim is born from a change record. A claim added by hand writes a record of origin `manual` with one `add` operation and is applied at once.

## Consequences

- There is one way to write a claim, and every claim can be traced to the change that introduced it.
- Milestone 3 extends the delta with more operations instead of migrating files.
- Adding a claim by hand writes two files instead of one.
