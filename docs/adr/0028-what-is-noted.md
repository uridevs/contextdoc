# ADR-0028: What is noted is a change record of its own

- Status: accepted
- Date: 2026-12-28
- Extends: ADR-0017 and ADR-0024 (one more operation in a change record)

## Context and problem statement

A person who works alone wants their agents to note each change of what the product does, and each decision, with the reason, and to read them by date weeks later. Nobody answers anything, and a note is tied to no code. Several agents note in one capability in different branches, and git has to join them with nothing mended by hand.

A claim does not serve. It asks for a source and has a life: it is confirmed, falls in doubt and is retired. And two branches that each add a claim to one capability file collide: 40 of 40 times with the commands of today.

## Considered options

1. One change record for each note, in `changes/`, with one operation `note`. What is said of it later is another record that names it.
2. A claim with a reason, in the capability file. Two branches collide in that file.
3. A folder of its own, `notes/`. A second log, with its own names, checks and lock.
4. The fields `intent` and `decisions` of a change record. They have no capability, no time, and no way to say that nobody knows the reason.

## Decision

Option 1.

- **A note is one file that nothing edits,** with the id and the name of any change record (ADR-0016). Its record has only `contextdoc`, `id`, `actor` and `delta`, with that one operation. It has no other field of a change record, because nothing would read it.
- **The operation `note` has** `kind` (`change` or `decision`), `capability`, `recordedAt` and `text`; `why` when the reason is known; and `alternatives`, only in a decision. A note with no `why` is one whose reason nobody knew, and no text is stored in its place. Together, `text`, `why` and `alternatives` have 2,000 characters at most: a command refuses more, and one that is already stored is read as it is. A command also refuses an e-mail in any of the three, and in a reason that is written later: the message says in which of them it is and does not repeat it. What only looks like an e-mail, such as `react@19`, is refused too. A note that is already stored with one is read as it is. Names, telephones and secrets are not looked for.
- **That a change makes no difference to whoever uses the application is another operation, `no-effect`,** in a record with the same four fields as a note. It has only `recordedAt` and `text`, which says what was done: no capability, and no reason. What is said above of the length, the e-mails and the author counts for it too, and one of an agent is shown as not validated. `journal` does not show it unless it is asked for. Nobody checks that it is true, and nothing edits it: if it was wrong, the change is noted. A version from before this point names the file as one that a newer version wrote, and stores no name, owner or answer until it is updated.
- **Who noted it is the `actor` of the record:** a person, by the rule of who writes a claim (ADR-0024), or an agent, with the name that it gives. When an agent is known to run the command and no name was given, nothing is saved, and the message asks for the name, or for `unknown` when nobody knows it. It is known when a tool that runs agents says that it started the command, and also when `CLAUDECODE` is set and neither the input nor the output is a terminal. An editor sets `CLAUDECODE` too for a person who types in its terminal, so there it tells nothing. It counts only for what is noted, and not for who answers (ADR-0024). An agent that is not known to be one, and that gives no name, is stored as the person, and nothing in the note tells it afterwards. So the actor is who the note says that it is from, and it proves nothing.
- **A note of an agent is shown as not validated, and nothing is stored for it.** A note asks for no source, no ticket and no answer.
- **The capability file does not change.** The capability has to be there when the note is written.
- **What comes later is another record that names the note by its id:** the reason that was missing (`reason`), and a decision that replaces another (`replaces`, only in the new one). None of them corrects, deletes or retires a note. Only one that holds a secret or somebody's data is taken out: a person deletes its file by hand, and check and lint do not fail because a note is not there. If it was already in a commit, it stays in the history of git, and a secret has to be replaced.
- `note` and `journal` need nobody (ADR-0024, "What needs an answer"). `note` is refused while a record cannot be read, as every command that stores a name.
- `lint` and `check` name a note whose capability is not there, and compare no code for it. `show` gives the notes of a capability after its claims, and `journal` all of them by date, the newest first. The views do not have them.

## Consequences

- A version from before this record cannot read a note, and does not know that a newer one wrote it: its `check` and `lint` name the file as one that cannot be read, its `show` and `render` go on without the notes, and it stores no name, owner or answer until it is updated.
- A noted decision is no claim: `confirm`, `correct` and `retire` do not reach it. A claim that is written from one can name it as its source.
- The time of a note is stored in UTC, as every date that is stored. The day that `show` and `journal` give of a note is the one of the computer where they run.
- Every command reads all the records, so its time grows with them. With three records each one took about 0.1 seconds; with 3,000 notes, about one second or less; and with 10,000, between one and three, depending on the run.
- Each note takes a block of the disk: 3,000 took 12 MB, and 10,000 took 41. In git, once packed, they took less than 5 MB and less than 15. Before git packs it holds much more: with a commit for each note, it got to about 150 MB with 3,000 and about 350 with 10,000. A folder for each month would lower that, and can come later for new notes.
- In `docs/architecture.md` change, with the code: the comment of `delta`, the row of `changes/` in the layout of the store, and a new section, "What is noted".
