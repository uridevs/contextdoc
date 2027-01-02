# ContextDoc architecture

ContextDoc keeps a verifiable record of what a product does and why, next to the code that implements it. It is built for teams where agents write most of the code: more code is delivered than anyone can document by hand, and documentation that nobody checks stops being true.

Four principles shape the design:

1. **Record only what the code does not say.** Purpose, rules, edge cases, decisions and constraints. What the code does is derived from the code.
2. **Capture intent while the change is made.** The agent and the person who make a change know why. A week later nobody does.
3. **Anchor claims to code and check them.** A claim whose code changed is marked in doubt by a deterministic check. One with no code says so, unless it says what the capability is for.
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
  (a reader for  (directory,     (git, PRs, tickets,  (drafter and judge:
  each language)  Confluence)     wiki; read-only)     the only model use)
```

The core never calls a model and never touches disk or network. Everything else is an adapter.

## Packages

A package is created when the milestone or epic of the [roadmap](#roadmap) that needs it starts.

| Package | Contents | Built in |
|---|---|---|
| `core` | Schemas, routing, `check`, policy, provenance and the generated views | Milestone 1, epics 01 to 08 |
| `store-fs` | Directory store | Milestone 1, epic 02, milestone 7 |
| `anchors` | Anchoring to code and tests, with one reader for each language ([ADR-0023](adr/0023-one-reader-for-each-language.md)). There is one, for TypeScript, TSX and JavaScript, on the TypeScript compiler | Epics 01, 03 and 06 |
| `cli` | Commands and git hooks. Published as `contextdoc`, command `ctxdoc` | Milestone 1, epics 01 to 09, milestone 7 |
| `mcp` and the skill | MCP server with three tools, and the skill that explains them | Epics 05, 06 and 08 |
| `derive` | Derived layer, bootstrapping with `map`, importers | Milestone 5 |
| `drafter` | `AgentRuntime` port, drafter, judge and their adapter | Milestone 6 |
| `agent-hooks` | Hooks per agent that inject context and remind of the record; Claude Code first | Milestone 7 |
| `store-confluence` | Confluence store | Milestone 8 |
| `evals` | Mutation bench, scripted tasks and golden dataset | Epics 01, 05 and 06, milestone 6 |

## Data model

```ts
type ClaimKind = 'purpose' | 'rule' | 'edge-case' | 'decision' | 'constraint';
type ClaimStatus = 'proposed' | 'inferred' | 'confirmed' | 'in-doubt' | 'retired';
type TestStrength = 'none' | 'runs-only' | 'asserts-with-fakes' | 'asserts-real';

interface Capability {
  id: string;                 // slug, e.g. "order-placement"
  title: string;
  summary: string;            // one paragraph, product language
  owners: string[];           // whom to ask about it: it gives no permission to answer (ADR-0024)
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
  answeredIn?: string;        // the change record of the last answer of a person about it (ADR-0024)
  anchors: Anchor[];
  tests?: TestRef[];          // rules and edge cases only
  sources: SourceRef[];       // change, commit, PR, ticket, page, interview
  provenance: {               // who wrote it and who confirmed it: what each answer left is in the change records (ADR-0024)
    recordedBy: Actor;        // { type: 'human' | 'agent', name, model? }
    recordedAt: string;
    changeId: string;
    confirmedBy?: Actor;      // always a human, whom a record of the list ever added
    confirmedAt?: string;
    atCommit: string;
  };
}

interface Anchor {
  target: string;             // "src/orders/placeOrder.ts#placeOrder"
  mode: 'body' | 'signature' | 'file';
  fingerprint: string;        // "<rules>:<sha256>", for example "ts1:9f2c…": the rules of the language that made it (ADR-0023)
}

interface TestRef {
  target: string;             // "src/orders/placeOrder.test.ts#reserves stock before charging"
  fingerprint: string;
  strength?: TestStrength;
  strengthSource?: 'person' | 'import' | 'probe';  // read in files that have it; new ties do not store it (ADR-0025)
  acceptedIn?: string;        // the change record of the answer in which a person accepted it as it is here (ADR-0025)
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
  delta: DeltaOp[];           // one per claim: add | link | confirm | unlink | reaffirm | correct | retire; or one people, for the list; or one note, for what somebody noted; or one reason, written later for a note (ADR-0028); or one no-effect, for a change that the user does not notice (ADR-0028). Built: add, link, confirm, reaffirm, correct, retire, unlink, people, note, reason and no-effect (ADR-0024)
  status: 'open' | 'applied' | 'discarded';
}
```

Every field has a writer who must fill it, a consumer that depends on it and a check. A field without a consumer is removed.

## Store layout

```
<store>/
  contextdoc.yaml           # policy profile and settings
  capabilities/<id>.yaml    # canonical model: capability, claims, anchors
  changes/<date>-<id>.yaml  # change records with their deltas, also those of the answers, of the list of who can answer and of what is noted: they are the log, and nothing edits one
  views/                    # generated Markdown, never edited by hand
  .lock/                    # only while a command writes: empty folders, which git does not see (ADR-0024)
```

`<store>` can be `.contextdoc/` inside the repository and versioned; `.contextdoc/` inside the repository but excluded through `.git/info/exclude`; the root of a separate documentation repository; or a folder under the user's home. In Confluence each capability is a page: the body is the generated view and the canonical model travels with it.

A command uses the store that `--store` or `CONTEXTDOC_STORE` names or, with neither, the nearest `.contextdoc/` going up from the folder where it runs. When going up leaves a git worktree and ends in another worktree of the same repository, a command that writes in the store is refused before it saves or asks anything, because what it saved would not go into git with its change. One that only reads goes on, with a warning. It is the same when git cannot tell whether it is another worktree. A store that is named is used as it is.

## Life of a claim

| From | To | When |
|---|---|---|
| `proposed` | `inferred` | The delta that carries it is applied: it is written down, and no person stands behind it yet |
| `inferred` | `confirmed` | A person whose name is on the list of [who can answer](#who-can-answer) confirms or corrects it |
| `inferred`, `confirmed` | `in-doubt` | Its code is not the one a person last saw, and no accepted test holds it; or its code is not there; or it is not what its change records say. It is worked out each time a claim is shown, and stored only when a tie of a claim in doubt is changed, or code that cannot be read or compared is let go of ([ADR-0025](adr/0025-a-doubt-is-worked-out.md)) |
| `in-doubt` | `inferred`, `confirmed`, as it was | Its code and its change records are again as they were, and `in-doubt` was not stored |
| `in-doubt` | `confirmed` | A person reaffirms or corrects it |
| `inferred`, `confirmed`, `in-doubt` | `retired` | A person on the list retires it, with a reason. Nothing leaves this state |

A claim is also shown as `not-checked`, which is never stored, while some of its code cannot be read or compared and nothing puts it in doubt, whatever it was before. Without the repository, that is every claim tied to code.

A claim with no code is also shown as `not tied`, next to its status, unless it is a purpose. A test is not code, so a rule that has only tests is shown so too. The mark is worked out each time and never stored, and it only informs: `check` does not name it and ends the same.

**Saying that a claim is still true** is an answer of a person, with `reaffirm`, for a claim in doubt or a confirmed one. The question shows each piece of code and each test as it is now and, when it has changed, as the last `confirm`, `reaffirm` or `correct` left it, looked for in the history of git. A yes confirms the claim with the values of what was on the screen, accepts its tests, takes out a doubt that was stored and puts back the ties that are not there. Its record has the reason. It is refused while some code of the claim is not there or cannot be read, and the message names what comes first. When a command can take a claim out of doubt, or has to come first, the messages about the claim name it.

**Correcting what a claim says** is an answer of a person too, with `correct`, for a claim that is inferred, confirmed or in doubt. It takes the new text and a reason, and its question shows the text of before next to the new one and, if somebody changed the text of the claim by hand, that one too. A yes stores the new text and does all that a yes to `reaffirm` does: what this section says of that question and that yes holds for this one too. It is refused when `reaffirm` would be, but not for being inferred, and also when the new text is empty or is the one that the claim has now. Its record has the text that it replaced. If somebody had confirmed the claim before, the text that they confirmed, and their name, stay in the record of that answer. When a claim goes back to an answer that a correction comes after in its records, directly or through others, because its file was put back or was kept whole in a conflict about another claim, it is in doubt, and `check` and `lint` name the record of that correction, until somebody reaffirms, corrects or retires the claim or the file has the correction again.

**Retiring a claim** is an answer of a person too, with `retire`, for any claim that is not retired yet. It takes a reason and does not need the code, and its question says that it cannot be undone. The claim stays in its file, with its text, its ties and who confirmed it, but `show` and the views leave it out and `check` does not compare it. `show <capability>` says how many are retired, and with `--retired` it lists them. Every command that would change a retired claim is refused: if it was a mistake, a new one is written. What this document says of doubts, code, ties and lost records is not for a retired claim: `check` and `lint` fail when no record that counts retires it, and then it is shown in doubt, and any other way in which it is not what its records say is a note of `lint`. When such a record retires a claim that does not say so, as can happen after joining two branches, the claim is in doubt, the other commands that would change it are refused too, and `retire` mends it.

**A record about a claim that is lost for ever** does not leave `check` failing for ever, unless it is the one that retired the claim: the question of `confirm`, for a claim that nobody has confirmed and is not in doubt, or of `reaffirm`, for one that is confirmed or in doubt, names it, and a yes stores it in `lost`. Then it is not named any more. When a yes can store that the record of `claim add` is lost, `check` names `confirm` or `reaffirm`, whichever the claim takes, and `lint`, which does not read the code, sends to `check`. While a change record has to be mended or nobody can answer, `check` says that this comes first and names neither. While some code of the claim is not there or cannot be read, `check` says that this comes first too, and for a claim that nothing else puts in doubt it names neither of the two until then.

**A tie that is not there** puts the claim in doubt too: one that its change records have and the claim does not, such as one taken out by hand. Going back from the last answer, the first one that has the tie or let go of it decides. When none does, the claim has to have it if a record of `link` or `claim add` has it, also when an `unlink` that was left out in a conflict let go of it. `check` and `lint` name the claim, the tie and the file that has it. `check`, `show` and the views say that a yes to `reaffirm` puts it back only while `reaffirm` can be done; while it cannot, they send to what to do with the claim. `lint` never says it, because it does not read the code, and sends to `check`, as `show` and the views do without a repository. A person can let go of it with `unlink`, and the claim stays in doubt. `link` puts it back only with a value and, of a test, a strength that a record has: a new value would hide that the code changed. `reaffirm` puts it back with the code of now, which its question shows. While the record of an answer is missing, nobody can tell whether it let go of a tie that another record has, so `link` takes no new value for that one either, and `reaffirm` puts all of them back. Once an answer has that record in `lost`, `check` and `lint` name a tie that a `link` or `claim add` has and the claim lacks; `link` still takes no new value for it, and `unlink` lets go of it.

**Letting go of a tie** is an answer of a person, with `unlink`. It confirms nothing and clears no doubt. Who confirmed the claim and when do not change, and its record has the ties let go of, with their values, and why. When the claim is in doubt, or some of the code let go of cannot be read or compared, `in-doubt` is stored, and the claim stays so, also when its code is again as it was, until a person reaffirms, corrects or retires it. The rest of the claim is taken as it is, also what somebody had changed by hand. So after it, a text or a tie can be the one that the `unlink` left or the one of before: the one of the last `confirm`, `reaffirm` or `correct` or, if there is none, of `claim add` and `link`. Neither is an error, and neither clears the doubt.

**Who confirmed a claim, and which tests were accepted,** is shown only while the claim is what its records say and is as the person confirmed it, with `confirm`, `reaffirm` or `correct`, but for the ties let go of or made with `link` since. When the code changes or cannot be read, both are still shown, with the claim in doubt or not checked. In any other case, that name would stand next to something that this person never saw.

Only a person confirms a claim, with a name that is on the list. While its code is not the one a person last saw, only a person, or a test that a person accepted, takes it out of doubt.

## What is noted

A person or an agent can note a change of what the product does, or a decision, in a capability, with the reason and, in a decision, what was discarded ([ADR-0028](adr/0028-what-is-noted.md)). Each note is a change record with one `note`, which nothing edits, and of the fields of `ChangeRecord` it has only `id`, `actor` and `delta`. It is no claim: it is tied to no code, nobody confirms it, and it is in no view. One of an agent is shown as not validated. `show` gives the notes of a capability, and `journal` all of them by date. A reason that was missing is another record, with one `reason` that names the note by its id, and it is shown in that note with who wrote it and when. A new decision can name the one that it replaces, and the old one is shown as replaced, with its text, its reason and its date. That a change makes no difference to whoever uses the application is a record with one `no-effect`: a line with no capability and no reason, which `journal` shows only when it is asked for.

An agent notes without being asked when the project has the instructions of `agents/claude-code/contextdoc.md`, copied to `.claude/rules/`. They are guidance and not a barrier: what an agent forgets is not detected, and that it leaves out secrets and personal data depends on them, but for e-mails, which the command refuses.

## Who can answer

Each project has one list of who can answer for its claims ([ADR-0024](adr/0024-who-resolves-a-claim.md)). It is in the change records and nowhere else: each change of the list writes a `people` record with the whole list as it leaves it. `owners` says whom to ask about a capability, and gives no permission.

- **On the list is whoever is in its last record:** the one that no other comes after, by `after` and not by date. When two branches that changed the list are joined there can be several last ones, and only whoever is in all of them can answer. If they do not say the same, `check` and `lint` fail and name who is not in all of them.
- **It starts with an answer.** `init` makes the store, and then asks the person at the terminal whether to start the list, with them alone on it. `people start` asks the same later. Until somebody says yes, nobody can confirm, reaffirm, correct or retire a claim, nor let go of a tie.
- **`people start` works only while nobody is on the list:** in a store that has none, and when its last records have nobody in common, as can happen after joining branches. Then it takes only somebody who is in one of them.
- **After that, somebody who is on the list changes it** with `people add` or `people remove`, with one or more names. The record has the whole list as it is left, who was added or removed, and in `after` all the last records, so it is the only last one. If one name is refused nothing is saved, and nobody can leave the list empty.
- **When the last records do not say the same,** whoever is in all of them can change the list, and any change settles it. Whoever is not in all of them stays out, unless `people add` names them, and the question says who. Of those who come in, it names apart whoever any record of the list took out, or left out, before.
- **When a record of the list is not there** and another one comes after it, `check` and `lint` fail and name it, and the ones before it count again as last ones. Any change of the list, also `people start`, names it in the question, says how to put it back from git, and stores it in `lost`: then it is not named any more. Meanwhile somebody who is already on the list can be added again, to leave it as it is. `lost` gives no order: if the record comes back while the one that came after it is missing too, it can be a last one again. One change of the list settles that.
- **A change counts where its record is.** On another computer the list is the one of before until the record gets there through git, also when the change took somebody out.
- **Who somebody is** is the name in `git config user.name`, read at that moment and shown in the question. `CONTEXTDOC_ACTOR_NAME` says who writes a claim, and does not count here. Two names are the same when they are written the same, capital letters included, after Unicode NFC and with every run of spaces as one. When only capital letters or characters that are not seen tell two names apart, `people add` and `people remove` warn before they ask. Whoever changes their name in git is another person for the list: with the old name they add the new one, and `people` says how.
- **An answer counts if a record of the list ever added who gave it,** also if they are not on the list now. If none did, the claim is in doubt, also when it was confirmed before there was a list. When a record comes after one that is not there, everybody on its list, or taken out by it, counts as added too: they were on the list by then. Somebody whom one lost record added and another lost one took out is in no record, so their answers are in doubt until somebody adds them again.
- **While a change record cannot be read, or the last one of the list is not what its change left,** no command stores a name, an owner or an answer: that record may be the one that says who is on the list. `check` and `lint` name the file and say what to do with git. They do not say which version is good: they give the commands that show those that git has in any place that it names, the one that looks for that record in everything that git keeps, for when none of those is good, and the one that puts back the version that a person chooses. No command deletes a file: that is said in words, for when nothing good is found.

### How a person answers

`init`, `confirm`, `reaffirm`, `correct`, `retire`, `unlink`, `people start`, `people add` and `people remove` ask in a terminal. They ask nothing when the input or the output is not one, when a tool that runs agents says that it started the command, or when git has no name for the person. The refusal says that a person has to run the command and, for those that need it, one who is on the list. The question shows all that the answer will store, and only `y` or `yes` is a yes. What was typed before the question, or just as it appears, does not answer it, but for a key that a very slow connection, such as SSH, delivers late. When something was typed too soon, the program says so and asks again. After a yes all is read again, with the lock that the write uses, and if anything is not what was on the screen, nothing of the answer is saved.

| What happens | `init` | `confirm`, `reaffirm`, `correct`, `retire`, `unlink`, `people start`, `people add` and `people remove` |
|---|---|---|
| A yes, and it was saved | 0 | 0 |
| Any other answer | 0, and the store has no list | 1 |
| Nobody can be asked, or the person cannot answer | 0, and the store has no list | 2 |
| Something changed while it asked | 2, and the store is there | 2 |
| Ctrl-C at the question | 130, and the store is there | 130 |

The exit code of `init` says whether the store was made, and not whether there is a list: that is why a no is 0 there. The last two rows are the exception, because somebody stopped it or a yes could not be saved.

### What the list does not do

The list avoids slips and shortcuts. It does not prove who answered, and it does not stop somebody, or an agent, who wants to cheat.

- Whoever has in git a name that is on the list can answer.
- When all the records of the list are missing, anybody can start it again. So a change in them has to be looked at in the pull request.
- The names go into git with the store. After somebody leaves the list, their name stays in the files of `changes/` and in the history of git.

## Policy profiles

A profile is configuration, validated against a schema. Two ship as examples.

| Profile | For | Behavior |
|---|---|---|
| `open` | Teams that can add files and CI jobs to the repository | The check runs as a CI job and blocks the merge while claims are in doubt |
| `strict` | Teams that cannot leave any trace in the repository or its pipelines | Everything runs locally, the check warns and blocks nothing, and `git status` stays clean |

## Roadmap

Every milestone and every epic ends with something that can be shown working.

### Done

| Milestone | Delivers | Demo |
|---|---|---|
| 0. Setup | Repository, CI, these records, sample app | CI green |
| 1. Model and store | Schemas, directory store, basic CLI, Markdown views | Create a capability and see its view |

### Version 0.1

Nine epics, in this order. Version 0.1 is published on npm in the last one.

| Epic | Delivers | Demo |
|---|---|---|
| 01. See which claims have code that changed | Anchoring to code and tests, `link`, `check`, the claims that depend on a file, mutation bench | Break a function and see which claims have to be looked at again, because their code changed |
| 02. Confirm, correct or retire a claim | The `in-doubt` status, tests as evidence, the list of people who can resolve a claim, `trace` | Change the code of a rule, see the claim fall into doubt, correct it and trace its history |
| 03. Explain every change | Change records with a ticket, without one, or stating that nothing changes for the user; routing; a check for changes that nobody explained, also on pull requests | A pull request with an unexplained change fails, and passes once it is explained |
| 04. Read the manuals | Two pages that open in any browser, offline: one for the team, with reasons, sources, history and what is pending; one for users, with only how the product works | Open both, and find no reason, name or ticket in the one for users |
| 05. Work with agents | MCP server, skill, tested permissions | The same change with two agents leaves the same kind of record |
| 06. Document an application that already exists | The parts of the code that no claim explains, with their size; an agent goes through them part by part and proposes claims; a reason that nobody knows is shown as unknown | Start the sample app with no claims and count how many of its rules an agent finds |
| 07. Resolve what is pending in a panel | One list of everything pending in the team manual, resolved from a local page | Correct a claim in doubt from the panel, with no network |
| 08. AI mode | An option for each project, off by default: after a warning, a person lets agents validate claims, which are always shown as validated by AI | An agent is refused with the mode off; with it on, its claim looks different from one that a person confirmed |
| 09. Install it and start | Package on npm, getting started guide, an example that checks pull requests on GitHub, a way to report problems | From installing to a first manual on a clean Windows, macOS or Linux machine |

Some epics change part of the design above, such as 04, 06 and 08. Each change gets its own decision record before it is built. Until then, the sections above stand.

### After 0.1

| Milestone | Delivers | Demo | Version |
|---|---|---|---|
| 5. Derived layer and `map` | Derived sections, `map`, product map, first importer | `map` on a public repository and its views | |
| 6. Drafter and judge | `AgentRuntime` port, fallback drafter, judge, golden dataset | A change with no record gets an inferred proposal with sources | 0.2 |
| 7. Profiles and no-trace mode | Policy profile, global hooks, local or excluded store, Claude Code hooks | The whole cycle with `git status` clean | |
| 8. Confluence store | Confluence adapter, contract tests for all stores | Confirm a claim and see it in Confluence | 0.3 |
| 9. Release | Documentation, real metrics, write-up | A ten-minute demo for a team | 1.0 |

The nine epics replace milestones 2 to 4 of the first plan. Decision records written before them keep the old numbers: milestone 2 is now epic 01, milestone 3 is epics 02 and 03, and milestone 4 is epics 05 and 09.
