# ADR-0024: Who resolves a claim, and what is kept of the answer

- Status: accepted
- Date: 2026-12-25
- Changes: ADR-0006 (where the answers are kept). Extends ADR-0017

## Context and problem statement

ADR-0006 says that only an identified person confirms a claim. It does not say who that can be, how the tool knows that a person answered, or what is stored.

The tool runs on the computer of whoever uses it, with no server and no passwords. An agent on that computer can do all that the person can.

## Considered options

1. One list for each project, inside the store. A person on it answers a question in a terminal, and the answer is a change record.
2. The `owners` of each capability. A person who joins or leaves has to be changed in every file, and the first question of a new team would be about permissions.
3. Signed answers, with a key for each person. An agent on the same computer can use the same key, so it proves little more.

## Decision

Option 1.

### The list

**It is in the change records, and nowhere else.** Each change of the list writes a `people` record with the whole list as it leaves it: names, sorted, none twice, at least one. `owners` stays in a capability to say whom to ask, and gives no permission.

- **On the list is whoever is in the last `people` record:** the one that no other comes after, by `after` and not by date. When two branches that changed the list are joined there are two last ones, or more, and only whoever is in all of them (with roles, see below) is on the list.
- **If the last ones do not say the same, `check` and `lint` fail** and name who is in one and not in another, until somebody on the list changes it again. So two branches that add different people need one more command after joining them: `people add` with both names. The question of each change shows the whole list as it will be, and who stays out.
- **It always starts with an answer.** `init` asks the person at the terminal whether they are the first on it. If nobody can answer, `init` makes the store without a list and says so, and `people start` asks the same later. Until then nobody can resolve anything.
- **`people start` works only while nobody is on the list:** in a store that has none, and when the branches that were joined have nobody in common. In the second case it takes only somebody who is in one of the last records, also if another branch removed them. The list is that person alone, until they add others. `init` follows the same rule.
- **Anyone on it adds or removes others,** one or more at a time. The last one cannot be removed. While the last records do not say the same, or one of the records of the list is not there, somebody who is already on it can be added again, to leave it as it is.
- **Anyone can read it,** with `people`, which also says what to do when somebody's name in git has changed.
- Whoever leaves it keeps their name on what they answered.

### Who somebody is

The name in `git config user.name`, read at that moment and shown in the question. `CONTEXTDOC_ACTOR_NAME` says who writes a claim, and does not count for an answer.

Two names are the same when they are written the same, capital letters included, after Unicode NFC and with every run of spaces as one. A name follows the rule of texts below. One with an e-mail in it is refused, also in the list, and the message does not repeat it. Two people with one name cannot be told apart.

### Texts

**What a command stores takes one line.** A new text with a line break or a control character is refused in every field: the text of a claim, its alternatives and its sources, a title, a summary, a reason, an owner, a name, a role. The message says where it is, and nothing is saved. The reason of an answer is also refused when it holds an e-mail, or something that looks like one, such as `react@19`: the message says that it is in the reason and does not repeat it. The text of a claim can hold one. Invisible characters, and those that change the direction in which a text is read, are accepted, because some languages need them. A text already stored is read as it is, and a command that copies it keeps it as it is.

**What is shown never looks like something else.** Everywhere that the tool shows a text that it did not write itself, also in the views, the text takes one line, and its line breaks and its control, direction and invisible characters are made visible, wherever it comes from: a file, the command or git. Code keeps its lines, each behind a margin, and its tabs. In a terminal, code can have colours. The tool puts them once all that is not seen is visible, and never takes one from a text. Nothing is said by colour alone, and there is none in a file or a pipe, or when the person has turned colours off. `--json` gives the text as it is stored.

### What needs an answer

| Needs | Commands |
|---|---|
| A person on the list | `confirm`, `reaffirm`, `correct`, `retire`, `relink`, `unlink`, `accept`, `people add`, `people remove`, `people roles`, `owners` |
| A person | `init` for the list, `people start` |
| Nobody | `capability add`, `claim add`, `link`, `check`, `show`, `trace`, `people`, `render`, `lint` |

### How a person answers

1. **Before anything is shown,** the command is refused when its input or its output is not a terminal, when a tool that runs agents says that it started the command, or when the name is not on the list. The message says who can do it and that nothing was saved. If it is because of an agent, it says to open a terminal that no agent opened. **That mark goes with whoever opened the terminal:** an agent that types in one that a person opened gets to the question, and a person in one that an agent opened is refused.
2. The question starts by saying: "A person has to answer this. If you are an agent, stop and ask them to run it." Then it shows what the command needs, and nothing is cut. As whom you answer and the question itself come last.
3. Only `y` or `yes` is a yes. Enter, any other text, the end of the input and Ctrl-C change nothing. The program writes the question and takes nothing of what arrives as an answer until nothing comes for a moment. So what was typed before the question does not answer it, but in one case a key gets through. The program knows when a key reaches it, and not when it was pressed, and a connection, such as SSH, can take longer than that moment to show the question and to deliver the key. No option, variable or file answers in place of the person. What will be stored, such as the text or the reason, can come in the command, so an agent can prepare it for a person to run.
4. **What is stored is what was shown.** After the answer, the claim, its code, its tests, the list, the roles and the name of who answers are read again, with the lock that the write uses. If any of them is not what was on the screen, nothing is saved and the command says to start again.
5. The exit code is 0 only when the answer was saved: 1 for a no, 2 for a refusal, 130 for Ctrl-C at the question. Only `init` also ends with 0 after a no or with nobody to ask, because its code says whether the store was made (`docs/architecture.md`, "How a person answers").

In the core this is two steps: one gives the question as data, and the other takes the answer with what was shown. The core checks the list and that nothing changed. Whoever calls it knows whether a person is there. So the panel can use the same two steps, and the tools for agents offer neither.

### What is kept of an answer

One change record of origin `manual` for each answer (`owners` has none, see below), with who answered (`actor`, always a person) and an `intent` that the tool writes, with no name in it. It has one operation. In all that are about a claim, it has:

| Field | What it is |
|---|---|
| `claim`, `recordedAt` | Which claim, and when |
| `after` | The record of the answer before this one, if there was one. It gives the order without trusting the clocks |
| `status`, `text`, `anchors`, `tests` | The claim as this answer leaves it, with the value of each tie |
| `why` | The reason. `confirm` and `accept` have none |
| `from` | What the answer replaced, let go or accepted: the old text in `correct`, the tie as it was in `relink` and `accept`, the ties let go in `unlink` |
| `lost` | In `confirm`, `reaffirm` and `correct`: the records about this claim that are not there, which the question named |

The operation has the name of the command. Two more are not answers about a claim:

- `people` has `recordedAt`, `list`, and what it changed, in `add` and `remove`. Whoever starts the list or turns roles on is in `add`. Its `after` is a list: the `people` records that were the last ones when it was written. With roles it also has `anonymize: true`. It has `lost` too, for the records of the list that are not there.
- `hold` is written by `check` (ADR-0025), also with origin `manual`. It has the claim, `recordedAt`, the value of all its code, tie by tie, and the test that held it with its acceptance. It has no `after`.

An operation never copies the name of another person: it is in the record of that person.

In the claim, **`answeredIn` is the id of the record of its last answer.** Every answer changes that line, whatever it is about. A test that was accepted has `acceptedIn` (ADR-0025). All the new fields are optional.

**There is no `provenance.jsonl`.** The change records are the log: nothing edits or deletes one. One file for all makes two branches collide each time that both add a line.

### Every answer has its record

`lint` reads the files of the store and not the code, and asks git only to say how to put a file back: what it names and how it ends do not depend on git. **`check` compares the code, and also names every error that `lint` reports:** it does not end well with any of them. When `contextdoc.yaml` cannot be read, `check` is refused: it names that alone, and `lint` names the rest. A claim has to be what its last answer left, plus the ties that `link` added. These are errors, and those of the table in the next section:

| Error | What is read |
|---|---|
| A text, a status, a tie, a value, a strength or an acceptance that is not the one of the last answer. A tie that is not in that answer has to be, with its value, in a record of `link` or `claim add`. After an `unlink`, which takes the claim as it is, a text, or a tie with its value, its strength and its acceptance, can also be the one of before: of the last `confirm`, `reaffirm` or `correct` or, if there is none, of `claim add` and `link`. The status is the one of the `unlink`, so a claim that it left in doubt stays in doubt. | The claim and the record in `answeredIn` or, if nobody answered, the one of `claim add` |
| A tie that is not there. Going back from the last answer, the first one that has it or let it go counts. If none does, it has to be there when a record of `link` or `claim add` has it, also when an answer that is not on that way let it go | The claim and the record that has the tie |
| A doubt that was left out. The claim has a tie that no answer on the way back from the last one has, or that the first of them to speak of it let go. And an answer that is not on that way has that tie or let it go, left the claim in doubt, and no `confirm`, `reaffirm` or `correct` comes after it, by `after` or `lost`. It does not count for a tie that a `confirm`, `reaffirm` or `correct` on that way has, unless the doubt comes after that one, or a record behind the doubt is not there and nobody can tell. It is not looked at while an answer on that way is not there | The claim and all its answers |
| A correction that was left behind. A `correct` comes after the last answer of the claim, by `after` or `lost`, directly or through other answers, and the claim does not go back to it. If that last answer is an `unlink`, a `relink` or an `accept` that left the claim in doubt, a `correct` that comes after the answer before it counts too, and so on back to the first answer that is not one of those. If the claim names no answer, or there is none before those, any `correct` of it counts | The claim and all its answers |
| Who confirmed and when, if it is not in the last record that confirms, reaffirms or corrects | The claim and the records behind `answeredIn`, by `after` |
| An answer from somebody whom no `people` record ever added, back to the last one that confirms, reaffirms or corrects | The same, and all the `people` records, also those from before the roles |
| Another kind, audience, alternatives, sources or `replaces` (ADR-0026), or another author or date in who wrote it and when. Of the author, the type, the name and the model count, and not an e-mail that an older version stored | The claim and the record of `claim add`, if it is there |
| A `held` that no `hold` record of the claim gives | The claim and its `hold` records, which are found by the claim and not by `after` |
| A claim that a record retires and is not retired, or the other way round | All the records of the claim |
| A claim tied twice to the same code or test | The claim |

**A last `people` record is what its change left when its `list` is the list before it, with what is in its `add` and without what is in its `remove`.** The list before it is whoever is in all the records of its `after` (with roles, in all of those with roles). And:

- The first one has nothing before it: its `list` is its `add`. It is the same for `people start` after a join, because nobody was in all of them.
- The one that turns roles on has `anonymize`, and none of its `after` has it. Its `list` is its `add` too, because the list starts again.
- A record that comes after one with roles has `anonymize` too. If not, it is not what its change left.
- If a record of its `after` is not there, this is not looked at, and nobody is stopped for it. Then whoever is in its `list` or in its `remove` counts as added, because they were on the list by then. So a list changed by hand there can make an old answer count.

**Of a retired claim, the only error is that no record retires it.** Any other difference is a note of `lint`, which does not fail: what it is tied to counts for nothing any more, and no command could mend it. So **a missing record that only a retired claim or its records name is a note.**

**`check`, `show` and `render` ask the same of each claim.** One that is not what its records say is shown as in doubt, and they say why and which command mends it (ADR-0025). So is one that lacks a record without which nobody can tell: its last answer, those behind it back to the last one that confirms, reaffirms or corrects, or `claim add` if nobody has answered. If an older one is missing, the claim is shown as it is, and only `check` and `lint` fail. A record that is there and cannot be read counts here as one that is missing, because nobody knows what it says of the claim.

`reaffirm` and `correct` mend it, because they write the whole claim again, with the ties that are missing, with the kind, the audience, the alternatives, the sources and the `replaces`, and who wrote it and when, of the record of `claim add`, and the question shows what they put back. Of a correction that was left behind, it shows the text and who gave it. `retire` does when the error is that a record retires it. Of a tie that is there twice they keep one, with the value of now: the one that covers more code or, of a test, the one that proves less.

### What is missing, and what cannot be read

| What is wrong | `check` and `lint` | The commands that write |
|---|---|---|
| A folder of ContextDoc is a link that leads nowhere | Refused, and the message says which one. A store further out is never used in its place | Refused too |
| A record is in a file with another name, such as one that ends in `.yml` | They name it, with the name it must have, and do not end well. It counts like any other | They go on |
| A record is empty, cannot be opened, is not valid or was written by a newer version | They name it and do not end well | None that stores a name, an owner or an answer runs |
| A last record of the list is not what its change left, as said above | The same | The same |
| A record was deleted, and a claim, an answer on the way back from its last one, or a record of the list names it | They name it and do not end well, until the file is back or an answer has it in `lost`. If only a retired claim or its records name it, it is a note | They go on |
| A record was deleted, and nothing names or needs it | **Nobody sees it** (see below) | They go on |
| The claim of a record is in no capability, and the record was not discarded | They name both, and do not end well | They go on |
| Two branches collided, and a person kept one side whole | They end well, unless the side left out retired the claim (ADR-0026), tied it to something that the other does not have, or left it in doubt and speaks of a tie that the side kept has only from `link`, and that doubt still counts for it (see "A doubt that was left out"), or corrected the claim, and that correction was left behind (see "A correction that was left behind"). Then they name that tie or that record, and the claim is in doubt | They go on |
| ... and chose only in the lines that collide | The claim is in doubt, if the mix with what git joined by itself is not what its last answer left, or if it has a tie from `link` that an answer left out speaks of, and that answer left the claim in doubt and still counts for that tie, or if a correction was left behind | They go on, and `reaffirm` mends it |
| The last records of the list do not say the same | They do not end well, as said in "The list" | They go on, but only whoever is in all of them can answer |

**A record that cannot be read stops the names and the answers because it may be the last one of the list,** or the one that turned roles on. A false last one stops them because the next change would take it as good, and nothing would be left to report. The price is that one file stops everybody until it is mended. `check` still runs, and saves nothing.

The message names the file, and those of its `after` when the changed one may be one of them. It says how to put back the good one from git, whenever git has it. A file is deleted only when git never had it good. Then, if it was the last one of the list, the list is the one of the records before it, and the change is made again with its command.

**A record that is lost for ever does not leave `check` failing for ever, unless it is the one that retired a claim:** `confirm`, `reaffirm`, `correct` or a change of the list names it in the question and stores it in `lost`. When a `people` record is not there, the ones before it count again as last ones. So, if nobody is in all of them, somebody who had been removed can start the list.

Neither `check` nor `lint` sees:

- A doubt that was stored in the side left out of a conflict, when the claim has no tie from `link` that its answer has or let go. The claim is then as keeping the other side whole leaves it, with at most ties made after that doubt. Nor any doubt left out while an answer on the way back from the last one is lost. Nor one that speaks of a tie with which somebody had confirmed the claim in the side kept, if that side let go of it later: the records do not tell whether that person had seen the doubt.
- A correction that was left behind, when a record that is needed to tell what it comes after is not there.
- A `reaffirm` or a `correct` that took the place of another answer, lost or left out in a conflict, when the file of the claim is put back to that other one. For example, somebody settled a lost correction with a new text, and later the file with the lost one is put back: the lost text is shown again as confirmed.
- A tie that was let go once and that somebody puts back, or takes out by hand before an answer has it again when the answer that let it go is the last one or one behind it, or a change by hand in the claim and also in its records.
- A last `people` record changed by hand in more than its `list`, or in its `after` or its `anonymize`: not always.
- A last `people` record that is missing, because somebody deleted it or did not add it to the commit: **whoever it removed can answer again, and if it was the one that turned roles on, names are stored again.** If all are missing, anybody can start the list.
- Another record that is missing and that nothing names or needs: a `link` whose tie a later answer has or let go, or whose claim is retired, a `hold` that no longer counts, or an answer left out in a conflict, and what only such an answer names. The claim is still shown right, unless that answer had left it in doubt or corrected its text, and its history has a hole.
- A claim moved by hand to another capability, with all that it has: no record says which capability a claim is in, so it keeps its answers. A copy left in the first one is an error, because the claim is there twice.

### A role in place of the name

When a last `people` record has `anonymize: true`, the project uses roles: whatever would store the name of a person stores their role, in the same field, and the list holds roles. Only the owner of a capability is chosen apart, as said below. All that writes or compares a name goes through one function.

- Each person says their role once, on their computer: `git config --global contextdoc.role "Developer"`. With no role, with an e-mail in it, or with their own name as the role, in capital letters or not, nothing is saved and the message says how to set it. `CONTEXTDOC_ACTOR_NAME` does not count in these projects.
- People with the same role have the same permission. Each person says their own role and nobody checks it. So whoever was removed by name can answer again with a role that is on the list, and `lint` does not say it, except with two branches, as below.
- `people roles` turns it on, and needs a person on the list. The list starts again with their role alone, and the question shows who leaves it. The record has that role as its actor too, and does not name who leaves.
- If one branch turns it on and another changes the list by name, only the records with roles say who is on it, and `check` fails, because somebody removed by name may have a role that is on it.
- **It keeps the name out of what the tool writes from then on, and no more.** The names already stored stay, and every commit, old or new, has the name and the e-mail of whoever made it. The question that turns it on and the README say so.
- Nothing turns it off.

### The owner of a capability

Each project chooses whether `owners` holds names or roles. **If nobody chooses, they are roles in a project that uses roles, and names in one that does not.** Somebody on the list chooses, with `owners name` or `owners role`, and can choose again at any time.

- **The choice is a line in `contextdoc.yaml`, there only when it is not what the project would do without it.** It has no change record: it says nothing of who can answer, and git says who changed the line.
- With roles, the name of whoever writes is refused, in capital letters or not, and the message asks for a role. Any other text is stored, with a warning that it has to be a role and not somebody's name. An e-mail is always refused.
- Choosing names in a project that uses roles says first that those names will stay in the project. Going over to roles, also with `people roles`, names the capabilities that already have an owner, and changes none.
- When two branches choose different things, git stops at that line, or the result is what one of them had. If one turns roles on and the other goes back to names, which had no line, it is roles: in a project that uses roles, no command stores the name of an owner unless somebody chose it there, after the warning.
- **If one branch turns roles on and the other, still by names, adds a capability, its owner's name stays after joining them, and nobody is told.**

### Two people at once

- **In one folder,** the whole change, from reading a document to writing it, happens with nobody else in between. The store does it with a lock, taken only to write and never while a question is open. A command that finds it waits a little. If it still cannot get it, it saves nothing, and says so and what is in the way. If a command was cut short and left it, the next one says what happened and what to do. None deletes one that it did not make. It holds for every command that writes. Comparing the file just before writing would still lose changes.
- **In two branches,** git joins the files. Two answers about one claim always change the same line, `answeredIn`, so git stops:

| Both branches | Result |
|---|---|
| Answer about the same claim, whatever each answer is | **Always a conflict.** A person keeps one side whole: the one that retires the claim, if there is one |
| An answer in one, and `link` or a `check` that saves in the other | Joined or conflict. When joined, what a test held may fall (ADR-0025) |
| Save what a test held, of the same claim | Joined if the code, the test and its acceptance are the same. If not, conflict: keep either, and the next `check --suite-passed` writes the good one |
| Tie the same code to the same claim | Conflict, or joined with the tie twice, which is an error, and `reaffirm` leaves one |
| One removes a person from the list, that person answers in the other | Joined, and the answer stays |

## What this does not stop

It stops slips and shortcuts. It does not stop somebody, or an agent, who wants to cheat, and no text of the tool may say that it does. "Confirmed by Ada" means that the question was answered in a terminal where git had that name.

| Way around | How hard | Is it noticed |
|---|---|---|
| A program that opens a terminal of its own and answers | One line of shell. Some agents have a tool for it; the ones that are known are refused when they start the command themselves | No |
| An agent that types in a terminal that somebody else opened, as with tmux | An ordinary way to work for some agents. The question asks them to stop, and nothing else does | No |
| Another name in git, or another role | One option | No |
| Editing the files of the store | Easy | `check` reports what is said above, unless the record is written too |
| Saying that the tests passed when they did not (ADR-0025) | One option, and nobody is asked | No |
| A person who says yes without reading | | No |

What protects a team more is reviewing the pull request: each answer is a new file in it, with its name, its text and its reason.

## Consequences

- In ADR-0006, "is kept in an append-only provenance log" becomes "is kept in the change records, which nothing edits". In `docs/architecture.md` change, with the code: the comment of `owners`, `provenance`, the list of operations (`correct` in place of `update`) and the layout of the store, without `provenance.jsonl`.
- An answer writes two files, as `claim add` does. The record goes first, so if the second write fails the record is there to say it.
- Whoever changes their name in git, or has another one on another computer, is refused with it, and the message shows the name that was read. They put the old one back in git, run `people add` with the new one, and set the new one again. **If the only person on the list is gone, whoever goes on has to do the same with that person's name, and the record will say that name.** With two people on the list it does not happen.
- The list of agents that say so has to be kept up to date, and is never complete.
- Until a version is published, the format is 1.
- A mode in which agents validate needs its own record. It changes who may answer, not where the list is or what is kept.
