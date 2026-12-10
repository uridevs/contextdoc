# ADR-0001: TypeScript monorepo with an I/O-free core

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

ContextDoc is a local developer tool. People use it from a command line and from CI, coding agents use it through a server, and git hooks call it without anyone watching. All three entry points must apply the same rules. The tool has to run on Windows, macOS and Linux without a build step, and its rules have to be testable without touching disk or network.

## Considered options

1. A pnpm monorepo on Node 22 or later, ESM only, with a core package that does no I/O and reaches the outside through ports. The CLI and the MCP server are adapters.
2. A NestJS service.
3. A single package.

## Decision

The monorepo with an I/O-free core. There is no server to justify NestJS: everything runs on the developer's machine. A single package would tie the rules to the CLI and make the MCP server import command-line code.

## Consequences

- The core is tested with in-memory adapters, so its tests need no disk, network or model.
- Each adapter carries its own dependencies; a team that does not use Confluence never installs its client.
- More packages to version and release. A package is created when the milestone that needs it starts, not before.
