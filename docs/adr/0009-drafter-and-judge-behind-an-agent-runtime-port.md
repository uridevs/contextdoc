# ADR-0009: Drafter and judge behind an `AgentRuntime` port

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

Some changes will arrive with no record. For those the tool can draft a proposal from the diff and its sources, and a second pass can judge the draft. This is the only place where the tool itself calls a model, and teams are tied to different providers.

## Considered options

1. An `AgentRuntime` port. The first adapter uses the Vercel AI SDK; a fake adapter serves the tests. An ACP adapter comes after 1.0.
2. Starting with ACP.
3. Using the harness adapters of the AI SDK.

## Decision

The port with the AI SDK adapter first. A delta has to satisfy a schema, and structured output is more reliable through an API than through an agent's terminal session.

## Consequences

- Until an ACP adapter exists, the fallback drafter needs an API key. The main path through MCP does not.
- Nothing the drafter writes is confirmed: its proposals wait for a person like any other.
- Each further adapter is a feature of its own.
