# ContextDoc architecture

ContextDoc keeps a verifiable record of what a product does and why, next to the code that implements it. It is built for teams where agents write most of the code: more code is delivered than anyone can document by hand, and documentation that nobody checks stops being true.

Four principles shape the design:

1. **Record only what the code does not say.** Purpose, rules, edge cases, decisions and constraints. What the code does is derived from the code.
2. **Capture intent while the change is made.** The agent and the person who make a change know why. A week later nobody does.
3. **Anchor every claim to code and check it.** A claim whose code changed is marked in doubt by a deterministic check.
4. **Spend human review in proportion to risk.** Agents propose. People confirm, and only what a machine cannot check.

The decisions behind this document are in [`docs/adr/`](adr/README.md).

## Three layers per capability

The unit of documentation is the **capability**: a stable thing the product does, such as "order placement". Each capability document has three layers.

| Layer | Holds | Written by | Reviewed by a person |
|---|---|---|---|
| Claims (recorded) | Purpose, rules, edge cases, decisions, constraints | Agents and people, through change records | Yes: only a person confirms |
| Behaviors | What the code does, tied to code and tests | Importers, or derived from the code | No |
| Derived sections | Structure regenerated from the code | The tool | No |

## Entry points, core and ports

```
 CLI (people, CI)      MCP server (agents)      Hooks (git and agent)
        \                      |                      /
         +---------------------+---------------------+
         |   Core: model, routing, check, policy     |   no I/O, no model
         +---------------------+---------------------+
        /            |                  |             \
   Anchoring       Store             Sources       AgentRuntime
  (tree-sitter)  (directory,     (git, PRs, tickets,  (drafter and judge:
                  Confluence)     wiki; read-only)     the only model use)
```

The core never calls a model and never touches disk or network. Everything else is an adapter.

## Packages

A package is created when its milestone starts.

| Package | Contents | Milestones |
|---|---|---|
| `core` | Schemas, routing, `check`, policy and provenance | 1 to 3 |
| `store-fs` | Directory store | 1 and 7 |
| `anchors-treesitter` | Anchoring to code and tests for TypeScript, TSX and JavaScript | 2 |
| `cli` | Commands and git hooks. Published as `contextdoc`, command `ctxdoc` | 1 to 3 and 7 |
| `mcp` and the skill | MCP server with three tools, and the skill that explains them | 4 |
| `derive` | Derived layer, bootstrapping with `map`, importers | 5 |
| `drafter` | `AgentRuntime` port, drafter, judge and their adapter | 6 |
| `agent-hooks` | Hooks per agent that inject context and remind of the record; Claude Code first | 7 |
| `store-confluence` | Confluence store | 8 |
| `evals` | Mutation bench, scripted tasks and golden dataset | 2, 4 and 6 |

## Data model

```ts
type ClaimKind = 'purpose' | 'rule' | 'edge-case' | 'decision' | 'constraint';
type ClaimStatus = 'proposed' | 'inferred' | 'confirmed' | 'in-doubt' | 'retired';
type TestStrength = 'none' | 'runs-only' | 'asserts-with-fakes' | 'asserts-real';

interface Capability {
  id: string;                 // slug, e.g. "order-placement"
  title: string;
  summary: string;            // one paragraph, product language
  owners: string[];           // who confirms product rules
  paths: string[];            // globs, used as routing fallback
  claims: Claim[];            // recorded layer: what the code does not say
  behaviors: Behavior[];      // what the code does: imported or derived, never confirmed
  derived: DerivedSection[];  // regenerated from code, never reviewed
}

interface Claim {
  id: string;
  kind: ClaimKind;
  audience: 'product' | 'technical' | 'both';
  text: string;
  alternatives?: string[];    // decisions only: what was rejected and why
  status: ClaimStatus;
  anchors: Anchor[];
  tests?: TestRef[];          // rules and edge cases only
  sources: SourceRef[];       // change, commit, PR, ticket, page, interview
  provenance: {
    recordedBy: Actor;        // { type: 'human' | 'agent', name, model? }
    recordedAt: string;
    changeId: string;
    confirmedBy?: Actor;      // always a human
    confirmedAt?: string;
    atCommit: string;
  };
}

interface Anchor {
  target: string;             // "src/orders/placeOrder.ts#placeOrder"
  mode: 'body' | 'signature' | 'file';
  fingerprint: string;        // hash of the normalized syntax tree
  lang: string;
}

interface TestRef {
  target: string;             // "src/orders/placeOrder.test.ts#reserves stock before charging"
  fingerprint: string;
  strength?: TestStrength;
  strengthSource?: 'person' | 'import' | 'probe';
}

interface Behavior {
  id: string;                 // kept from the source when imported
  text: string;
  anchors: Anchor[];
  tests: TestRef[];
  origin: 'import' | 'derive';
}

interface ChangeRecord {
  id: string;
  origin: 'session' | 'manual' | 'inferred';
  actor: Actor;
  intent: string;
  decisions: { what: string; why: string; alternatives: string[] }[];
  rules: { text: string; kind: 'rule' | 'edge-case' }[];
  refs: { branch?: string; commits: string[]; pr?: string; ticket?: string };
  files: string[];
  delta: DeltaOp[];           // add | update | retire | reaffirm | link, one per claim
  status: 'open' | 'applied' | 'discarded';
}
```

Every field has a writer who must fill it, a consumer that depends on it and a check. A field without a consumer is removed.

## Store layout

```
<store>/
  contextdoc.yaml           # policy profile and settings
  capabilities/<id>.yaml    # canonical model: capability, claims, anchors
  changes/<date>-<id>.yaml  # change records with their deltas
  provenance.jsonl          # append-only audit log
  views/                    # generated Markdown, never edited by hand
```

`<store>` can be `.contextdoc/` inside the repository and versioned; `.contextdoc/` inside the repository but excluded through `.git/info/exclude`; the root of a separate documentation repository; or a folder under the user's home. In Confluence each capability is a page: the body is the generated view and the canonical model travels with it.

## Life of a claim

| From | To | When |
|---|---|---|
| `proposed` | `inferred` | The delta that carries it is applied: it is written down, and no person stands behind it yet |
| `inferred` | `confirmed` | A person confirms it |
| `inferred`, `confirmed` | `in-doubt` | The code under its anchor changes, no delta of the change mentions it and no test of strength `asserts-real` still holds it |
| `in-doubt` | `confirmed` | A person reaffirms or corrects it |
| `confirmed`, `in-doubt` | `retired` | It no longer applies |

Only a person confirms a claim or takes it out of doubt.

## Policy profiles

A profile is configuration, validated against a schema. Two ship as examples.

| Profile | For | Behavior |
|---|---|---|
| `open` | Teams that can add files and CI jobs to the repository | The check runs as a CI job and blocks the merge while claims are in doubt |
| `strict` | Teams that cannot leave any trace in the repository or its pipelines | Everything runs locally, the check warns and blocks nothing, and `git status` stays clean |

## Roadmap

Each milestone fits a weekend and ends with a demo.

| Milestone | Delivers | Demo | Version |
|---|---|---|---|
| 0. Setup | Repository, CI, these records, sample app | CI green | |
| 1. Model and store | Schemas, directory store, basic CLI, Markdown views | Create a capability and see its view | |
| 2. Anchors and `check` | tree-sitter anchoring, `link`, `check`, mutation bench | Break a function and see which sentence falls into doubt | |
| 3. Change cycle | Change records, routing, deltas, confirmation, provenance | The whole cycle by hand, with `trace` of one claim | |
| 4. MCP and skill | MCP server, skill, tested permissions, README | The same change with two agents leaves the same record | 0.1 on npm |
| 5. Derived layer and bootstrap | Derived sections, `map`, product map, first importer | `map` on a public repository and its views | |
| 6. Drafter and judge | `AgentRuntime` port, fallback drafter, judge, golden dataset | A change with no record gets an inferred proposal with sources | 0.2 |
| 7. Profiles and no-trace mode | Policy profile, global hooks, local or excluded store, Claude Code hooks | The whole cycle with `git status` clean | |
| 8. Confluence store | Confluence adapter, contract tests for all stores | Confirm a claim and see it in Confluence | 0.3 |
| 9. Release | Documentation, real metrics, write-up | A ten-minute demo for a team | 1.0 |
