# ADR-0003: Canonical model in YAML, views generated

- Status: accepted
- Date: 2026-12-10

## Context and problem statement

A claim carries structure: its kind, its status, the code it is anchored to, where it came from and who confirmed it. That structure has to be validated, diffed in a pull request and merged by git.

## Considered options

1. One YAML file per capability, validated against a schema. Markdown views are generated from it.
2. Hand-edited Markdown with a marker per claim.
3. A SQLite database.

## Decision

YAML as the only source of truth. Claims with anchors and provenance are data, and hiding them in Markdown markers creates two sources of truth. SQLite cannot be reviewed in a pull request or merged by git.

## Consequences

- Serialization is deterministic: writing the same model twice produces the same bytes, so diffs show only what changed.
- Nobody edits the generated views by hand. Changes go through the CLI, the MCP tools or a pull request on the YAML.
- A store that is not a directory, such as Confluence, keeps the canonical model next to the generated page (ADR-0007).
