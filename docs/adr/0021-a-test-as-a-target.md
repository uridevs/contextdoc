# ADR-0021: A test is its file without the other tests

- Status: accepted
- Date: 2026-12-25
- Refines: ADR-0004, ADR-0012, ADR-0019, ADR-0020

## Context and problem statement

ADR-0004 says that a test is anchored by its title. It does not say which calls are a test, or what its fingerprint covers. ADR-0012 gives that fingerprint a second use: while a test of strength `asserts-real` is intact and the suite passes, a rule does not fall into doubt when its code changes.

What a test proves is often written outside its call: in a helper that asserts, a table of cases, the setup of its group, a `vi.mock` or a `describe.skip`. If one of them changes and the test is taken for intact, it hides a doubt.

## Considered options

1. The test is its file without the other tests.
2. The test is only its own call. It gives the fewest warnings, and says nothing when a helper stops asserting or the group is skipped.
3. The call, and what it uses in the file, followed by name. It avoids few warnings compared with option 1, and has to work out what each name refers to.
4. The whole file. Every edit to any test is a warning for all of them.

## Decision

Option 1.

### What is a test

A call to `it`, `test`, `fit`, `xit` or `xtest`, alone or with any of these forms: `only`, `skip`, `todo`, `fixme`, `concurrent`, `sequential`, `serial`, `parallel`, `shuffle`, `fail`, `fails`, `failing`, `each`, `for`, `skipIf`, `runIf`. A group is the same with `describe`, `suite`, `fdescribe`, `xdescribe` or `test.describe`. They are found anywhere in the file, also inside a loop or a condition.

The call needs a title written there as a string or a template, or a function written there after its first argument. A group may have only the function. So `test.skip(condition, 'why')`, which turns off the group it is in, is not a test: it counts as part of what is around.

### How it is named

`<path>#<title>`, with the title as it is written in the file, and the same capital letters and spaces:

- a string is compared by its value, so `'it\'s'` is `it's`;
- a template with `${}`, and the title of a table of cases, are compared as written: `adds %i and %i`, not `adds 1 and 2`;
- a title that is not a string or a template, such as `it(name, ...)`, cannot be named;
- the title of a group is not part of the name, and a group cannot be a target.

When several tests of the file have the same title, the name takes **all of them**, as in ADR-0019, and `link` says so with the line of each.

### What its fingerprint covers

The syntax tree of the whole file, with the rules of ADR-0019, leaving out each statement that is only the call of another test or group. The groups around the test stay, without the other tests in them. If there is an `only`, a `fit` or an `fdescribe` anywhere in what is left out, that is part of the value too, because it stops the others from running.

A syntax error anywhere in the file means that the test cannot be read (ADR-0020): the value depends on the whole file.

### A test that does not run

A test proves nothing while it is written not to run: `skip`, `todo`, `fixme`, `xit` or `xtest` in it, the same in a group around it, or `only` in another test, or in a group that is not around it, when the test itself does not have it. It can be tied only with strength `none`. `skipIf` and `runIf` depend on the machine and are accepted.

### How it is stored

In the claim, a `TestRef` in `tests`, with the strength and `strengthSource: person`. In the change record, the `link` operation has `anchors`, `tests` or both, and at least one. A test never goes into `anchors`: what changed is told apart by where it is stored.

## Consequences

- An edit to another test, or adding, removing or moving one, gives no warning. An edit to a helper, a constant, an import or the setup gives one for **every tied test of the file**, also for the tests that do not use it. The message says that the test changed, or something around it in its file.
- In the history of this repository, 774 times a test was in a file that was edited. Option 1 warns in 304 of them, option 3 in 266, option 2 in 14 and option 4 in 774. In 252 of the 304, something that the test uses had changed and its own call had not.
- Not told, because it is in another file: an imported helper or table, the setup files and the configuration of the runner, stored snapshots and data files. Epic 02 has to take this into account before a test holds a rule.
- Not told either, because it is in a test that is left out: a value that one test leaves for the next, and a `vi.mock` written inside another test, which Vitest moves to the top of the file. Nor whether a condition, as in `skipIf`, skipped the test in a given run.
- A test declared with another name, such as `const check = test.extend(...)`, cannot be tied, and counts as part of what is around the others.
- Once a value is stored, changing what is left out is a `v2`. That includes adding a name or a form to the lists: the tests of a file that uses it would all change.
