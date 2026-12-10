# ADR-0005: Capture through an MCP server and a skill

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

The reason behind a change is known while the change is being made, usually by the coding agent that makes it and the person directing it. After the merge it has to be reconstructed. Teams use different agents and switch between them.

## Considered options

1. An MCP server over stdio, built with the official TypeScript SDK, plus a skill in the open Agent Skills format that tells the agent when to call it.
2. An adapter per agent as the only way in.
3. The Agent Client Protocol (ACP) as the main way in.

## Decision

The MCP server with three tools: `context_for_files` returns what is recorded about the files being edited, `record_change` stores the intent and decisions of the change, and `propose_delta` proposes the edits to the capability documents. One integration point serves every agent that speaks MCP.

## Consequences

- No per-agent code is needed for the main path.
- Capture depends on the agent calling the tools. Hooks reinforce it where an agent supports them (ADR-0014) and a fallback drafter covers changes that left no record (ADR-0009).
- The SDK and protocol versions are checked against the current documentation when the server is built in milestone 4.
