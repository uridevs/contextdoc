# ADR-0013: Validation on write, and cheap context

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

Agents make mistakes when they write structured records, and they stop reading context that is long. This decision was informed by a private audit workbench that keeps an agent-written catalog of behaviors for a real project. Its name and figures are left out until its author agrees to be cited.

## Considered options

1. `record_change` and `propose_delta` reject invalid input and name each problem, so the agent retries in the same turn. `context_for_files` returns one line per claim, eight at most, limited to the range being edited and never repeated within a session.
2. Accepting everything and cleaning up later.
3. Returning whole documents as context.

## Decision

Validation at the door and a small, targeted context.

## Consequences

- Nothing invalid reaches the store.
- The cost of context stays flat as the documents grow.
- An agent that needs more than the eight lines asks for the capability explicitly.
