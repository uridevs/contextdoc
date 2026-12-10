# ADR-0012: Few claims, and tests as evidence

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

If the tool records every behavior of the code as a claim, people face thousands of items to confirm and confirm none. This decision was informed by a private audit workbench that keeps an agent-written catalog of behaviors for a real project. Its name and figures are left out until its author agrees to be cited.

## Considered options

1. Claims record only what the code does not say: purpose, rules, edge cases, decisions and constraints. A rule can be linked to the tests that are about it, each with a strength: `none`, `runs-only`, `asserts-with-fakes` or `asserts-real`.
2. Confirming every behavior by hand.
3. Trusting line coverage.

## Decision

Few claims, with tests as evidence. When the code under a rule changes but a test of strength `asserts-real` is intact and `check` is told the suite passed, the rule does not fall into doubt: it is stamped again and the log records that the test holds it.

## Consequences

- People are asked about intent, which only they know.
- What the code does lives in a separate layer of behaviors, imported or derived, that nobody confirms.
- A test cannot say why. Purpose, decision and constraint claims never take this path.
- The strength of a test is set by a person or arrives with an import.
