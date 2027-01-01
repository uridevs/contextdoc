# ADR-0025: A doubt is worked out, and stored only when a tie changes

- Status: accepted
- Date: 2026-12-25
- Changes: ADR-0006 (when a claim is in doubt), ADR-0012 (what a test does when it holds a rule, and who sets its strength), ADR-0021 (`strengthSource`)

## Context and problem statement

A claim falls into doubt when its code changes. If `check` writes that down, each run changes files, two branches collide, and a claim whose code went back to what it was stays in doubt until a person looks at the same code again.

Two other rules pull the other way. Changing or removing a tie must not clear a doubt, but if the doubt is only a comparison, removing the tie that changed clears it. And ADR-0012 says that a rule held by a test is stamped again, which forgets the code that a person confirmed.

## Considered options

1. The doubt is worked out each time from the values that are stored. Only changing a tie of a claim in doubt stores `in-doubt` in it.
2. The doubt is always worked out. When a tie changes, the claim keeps a list with the old values that nobody resolved, and compares them too. If that code comes back, the doubt goes away also after changing a tie. In exchange, code that was let go puts the claim in doubt again, some claims cannot be reaffirmed, and two branches can mix their lists.
3. `check` writes `in-doubt` in the claim.

## Decision

Option 1.

### What is shown

What is stored in `status` is what somebody did: `inferred`, `confirmed`, `retired`, or `in-doubt` when a tie was changed in doubt. What is shown is the first of these that is true:

| It is shown as | When |
|---|---|
| Retired | It is stored, and a record that counts retires it (ADR-0024) |
| In doubt | It is stored, or the code of a tie has changed and no test holds the claim, or the code is not there, or the claim is not what its records say (ADR-0024). It says which |
| **Not checked** | The code of a tie cannot be read or compared. It says which and why, and who confirmed it last |
| Inferred or confirmed | It is stored, and all its code was read and is the one of its ties, or a test holds it all together |

- **A claim is never shown as confirmed when its code could not be read,** whatever it was before. If it was in doubt, nobody can know now, so "not checked" does not say that it was good.
- **Every command that prints a status works it out in the same way:** `check`, all the forms of `show`, `render`, and `--json`, where `status` is `in-doubt` or `not-checked`. Without the repository, all that is tied to code is "not checked".
- `check` does not end well when something is in doubt or not checked, nor with any error of the store (ADR-0024).
- When the code is again exactly the one of the value, the claim is no longer in doubt, and nobody has to answer. The exception is below, when a tie changes.
- A test that changed, is not there or cannot be read is reported, and by that alone does not change what is shown of the claim.
- A claim with no code is also shown as "not tied", unless its kind is `purpose`: the claim that says what a capability is for never has that mark, also when it had code and somebody let it go. The mark only informs: the claim can be confirmed, no code puts it in doubt, and `check` does not name it and ends the same. A claim that was in doubt when its last tie was let go is still in doubt, and has the mark too if it is not a purpose.

For this, the port that finds code says whether it is the same, has changed, is not there or cannot be read, and not only a sentence.

### What an answer does

Only the answer of a person changes the value of what is already tied. `confirm`, `reaffirm` and `correct` store `confirmed` and take the values of the code that was on the screen.

- `confirm` is for a claim that is shown as inferred. `reaffirm` is for one in doubt or confirmed. `correct` is for any, with another text. The last two also put back what somebody changed by hand in the kind, the audience, the alternatives, the sources or `replaces` (ADR-0024).
- The three are refused when the code of a tie is not there, or cannot be read or compared. When it cannot be compared, the tool is older than the value and has to be updated (ADR-0023): a new value would hide a change that nobody looked at.
- They are also refused **when the claim is in doubt and is tied to no code, unless its last answer left it inferred or confirmed, and already with no code.** So it is with a purpose or a decision that never had any: it is in doubt only because it is not what its records say, and `reaffirm` mends that. If nobody answered, `claim add` counts as the last answer; if that record is missing, `reaffirm` is refused only when the claim has `in-doubt` stored. A claim in doubt that was tied to the wrong code is reaffirmed first and let go after.
- **Every claim in doubt has a command that a person on the list can run, and the message names it.** It is `reaffirm` or `correct`. If its code is not there, before them come `link`, to where it is now, and `unlink`, from where it was; if it is refused for having no code, only `link`, or that tie put back by hand in the claim when one of its answers is lost and `link` refuses it. If its code cannot be read, the file is mended or that code is let go. If a record retires it, it is `retire`, which is also there for all the others but one: a claim that says `retired` and that no record that counts retires is mended by hand, and the message says how.
- `link` adds ties and never changes one. An agent can use it, and it clears no doubt.
- `unlink` also lets go of a tie that is missing. `link` makes a missing tie again only with a value that a record has.

### Code that nobody has looked at

**Once somebody has confirmed a claim, code that is tied to it later is shown as "not looked at",** whoever tied it. The mark goes when somebody on the list answers with that code in view: with `reaffirm` or `correct`, which show all of it, or with `accept` for that code alone. It only informs: the claim stays as it was, and `check` does not name it and ends the same.

- **It is worked out from the records, and not stored.** Going back from the last answer to the last `confirm`, `reaffirm` or `correct`, the first record that says something of that code counts. If it looked at it, there is no mark. If it let it go, or none says anything, there is.
- **What each record says:** `confirm`, `reaffirm` and `correct` look at all the code in `anchors`. `accept` of code looks only at the tie in `from`. `unlink` lets go of those in `from`. No other record says anything.
- **`relink` leaves the mark as it was, and its question shows the code of now that the tie will cover.** While only the signature counts, the code inside can change with no doubt, and going back to `body` takes it as it is.
- **`accept` changes no value of the code.** It is only for a claim that is shown as confirmed, and for code that is still the one of its tie. Otherwise it is refused, and the message names the command that looks at the whole claim, such as `reaffirm`. So it clears no doubt, and no change that nobody saw passes as good.
- After joining two branches there is nothing to mend: code tied in one has the mark, whatever was answered in the other. Two answers collide, as always (ADR-0024), and if the one that looked at the code is left out, the mark is back.

### Changing a tie does not clear a doubt

When `relink`, `unlink`, or `accept` of a test, is used on a claim that is in doubt, `in-doubt` is stored in it. **From then on, only `reaffirm` or `correct` makes it good again:** not a test, and not the old code coming back. The question of that `accept` says that it will stay in doubt, and that `reaffirm` accepts its tests too, so that nobody answers twice. Two more cases store it:

- **`unlink` of code that cannot be read or compared.** Nobody can know whether it had changed.
- **`relink` of code when only a test makes the claim good.** The tie would take a value that nobody confirmed, next to others that somebody did.

**While some code of a claim cannot be read or compared, the only change to its ties is to let go of that code, or to add with `link`.** The rest is refused, and the message says to mend the file first. So a syntax error, once mended, leaves no doubt behind.

`relink` changes how much a test proves, or `body` for `signature` and back. A whole file is another target: it is tied, and the old one is let go.

### When a test holds a rule

Anyone can tie a test and propose how much it proves. **It protects nothing until a person on the list accepts it,** by confirming, reaffirming or correcting the claim with the test in view, by changing its strength, or with `accept`. The test then gets `acceptedIn`, the id of that record.

- **An answer touches only the tests that it asks about.** `confirm`, `reaffirm` and `correct` ask about all of them. `accept`, `relink` or `unlink` of a test asks about that one, and leaves the others as they were, also one that changed and waits to be accepted. The same three of code ask about none.
- **Of each test it asks about, it renews the acceptance or takes it away.** A test that is not there, cannot be read or is written not to run is left without `acceptedIn`, and the question says so. `accept`, which does nothing else, is refused.
- With `check --suite-passed`, a rule or an edge case whose code changed is not in doubt when one of its tests is accepted with strength `asserts-real` and is the one that was accepted. It does not hold code that is not there, nor a claim with `in-doubt` stored.
- If the test changes, it stops protecting until the new one is accepted. If the change is undone, it is again the test that was accepted.

**What a test held is the code of the whole claim at once, and not of each tie.** When the test leaves the whole claim out of doubt, and all its code could be read, the claim gets one line, `held`. It is a single value, the SHA-256 of all its code, tie by tie, with the target, the mode and the whole value of now (ADR-0023), and of the test with its acceptance. Its `hold` record has the same parts, so `lint` works out the value from it.

The confirmed values stay in their ties, untouched. **The claim is good when all its code is the one of its ties, or when all of it, together, gives `held` with a test that is tied and accepted now.** Half of one and half of the other is neither, and git cannot join two halves of one value.

- **It names one test,** the first of the claim that could hold it. If that one is let go, accepted again or changed in what it proves, what it held falls, and the claim is in doubt until the next `check --suite-passed`, where another accepted test can hold it. Letting go of the others changes nothing. A change in the test alone does not make it fall.
- **It also falls** when code is tied to the claim. `confirm`, `reaffirm`, `correct`, and `relink` or `unlink` of code take the line out. `accept` of code does not touch it.
- **When the code goes back in part,** or two branches bring one half each, the claim is in doubt until the next `check --suite-passed`. No person has to answer, unless the test has changed. It is not one warning too many: nobody has seen that code together, and no test has run with it.

One change record for each run has an operation `hold` for each claim, with whoever ran it as its actor. If nothing new is held, nothing is written. It is the only case in which `check` writes. With `--no-save`, for a pull request, the result is the same and no file changes. When git has no name, or the project uses roles and there is none, it is the same as `--no-save`, and it says so. The tool does not run the tests: it trusts whoever says that they passed.

### The code of before

**"Before" is what the last `confirm`, `reaffirm` or `correct` left,** read from its record (ADR-0024), and not the value that the tie has now. So the question also shows what was let go since, and a change that somebody covered by tying only the signature. Of what was tied later, or when nobody has confirmed yet, it is the value with which it was first tied.

`reaffirm` and `correct` show the code of before and the code of now. The value does not contain the code, so it is looked for in the history that git has of that file, from the newest version to the oldest, until one gives the stored value. So what is shown is always the right code. If none does, because it was never committed or the history is not complete, the command says so and shows only the code of now.

No commit is stored: a commit can disappear when branches are squashed, and the code that is tied is often not committed yet.

## Consequences

- Words that change in the accepted records:
  - ADR-0006: "A claim whose anchored code changes without a delta or a strong test becomes `in-doubt`" becomes "A claim is shown as `in-doubt` while its code is not the one a person last saw, unless an accepted test holds it".
  - ADR-0012: "it is stamped again and the log records that the test holds it" becomes "the value of the new code is kept next to the confirmed one, and a change record says which test holds it". "The strength of a test is set by a person or arrives with an import" becomes "Anyone proposes the strength of a test, and it counts when a person on the list accepts it".
  - ADR-0021: a new test is stored without `strengthSource`, because `acceptedIn` says who accepted it. Files that have it are read.
  - `docs/architecture.md`, with the code: the life of a claim, `Claim`, `Anchor` and `TestRef`.
- A test with no `acceptedIn` is not accepted, whenever it was tied, so it holds no rule.
- **What option 1 loses:** after changing a tie of a claim in doubt, putting the old code back does not clear the doubt. A person has to reaffirm it, once.
- After a `check --suite-passed` that saved, a `check` without it also gives the claim as good, also if the test changes later and the code does not. With `--no-save`, the claim is still in doubt without the option.
- **An agent can tie more code to a confirmed claim, or tie again what a person let go, and the claim is still shown as confirmed, unless only a test made it good.** The mark says which code nobody has looked at, and nothing makes anybody look. It is there to be tried, and looked at again once it has been used.
- With two tests, accepting the second one while the code is changed stores `in-doubt` if what the first one holds was not saved before. It errs on the safe side.
- **A test can hold a rule and prove nothing, when what changed is in another file:** a helper it imports, the setup, a snapshot (ADR-0021). The same when a condition skipped it that day. The question that accepts a test says that only its own file is watched.
- If the way of making `held` ever changes, what a test held is in doubt until the next `check --suite-passed`.
