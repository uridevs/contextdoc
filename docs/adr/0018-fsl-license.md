# ADR-0018: Functional Source License instead of MIT

- Status: accepted
- Date: 2026-12-18
- Supersedes: ADR-0011

## Context and problem statement

ADR-0011 chose MIT to ask as little as possible of an adopter. MIT also lets anyone take the code, sell it or build a closed competing product on it, with no obligation to the author. The owner wants the code to stay public and free to use, may charge companies for it or for work around it later, and does not want others to commercialize it without him. Nothing has been published on npm yet and there are no outside contributors, so the license can still change cleanly.

## Considered options

1. FSL-1.1-MIT: any use is allowed except offering a competing product or service; each version becomes MIT two years after its release.
2. Staying on MIT.
3. AGPL-3.0: still open source, and a competitor would have to publish its changes, but selling it is allowed and many companies forbid AGPL tools.
4. A license that forbids all commercial use: it would also stop a team from using the tool at work, which is who the tool is for.
5. Business Source License with a limit on the number of users: closest to charging by company size, but the owner has no number yet.

## Decision

FSL-1.1-MIT. It stops the one thing the owner does not want and leaves every team free to use the tool. The package is still published on npm as `contextdoc`, command `ctxdoc`, with version 0.1 after milestone 4.

## Consequences

- The project is source available, not open source by the usual definition, and is never described as open source.
- A company can use it internally at no cost. Charging by size would need a different license for later versions, or paid extras.
- The owner is the only copyright holder and can change the license of future versions. Released versions keep the license they were released under.
- Contributions from other people will need a written grant of rights before they are merged, so that this stays true.
- Commits published before this record remain available under MIT.
