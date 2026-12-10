# ADR-0014: Agent hooks as optional reinforcement

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

An agent that is only told to ask for context and to record its change will sometimes do neither. This decision was informed by a private audit workbench that keeps an agent-written catalog of behaviors for a real project. Its name and figures are left out until its author agrees to be cited.

## Considered options

1. Optional hooks per agent. They inject the context before an edit, and warn, or block depending on the policy profile, when a session ends with changes and no record. The first adapter is for Claude Code.
2. Trusting the skill alone.
3. Making hooks mandatory.

## Decision

Optional hooks on top of the MCP server.

## Consequences

- Where hooks are installed, capture no longer depends on the agent remembering.
- Hooks are specific to each agent, so they cannot be the base of the design: the MCP server stays the main path.
- Each further agent is a small adapter of its own.
