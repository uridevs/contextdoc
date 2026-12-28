# ADR-0021: A test is its file without the other tests

- Status: accepted
- Date: 2026-12-25
- Refines: ADR-0004, ADR-0012, ADR-0019, ADR-0020
- Amended: 2026-12-25, before the first test was tied: what another group or another test runs while the file loads, more ways to stop a test, and more names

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

A test, a group, a hook and a declaration beside them are ideas that every language has; which words write them is brought by each language (ADR-0023). In TypeScript and JavaScript:

- **A test** is a call to `it`, `test`, `specify`, `fit`, `xit`, `xtest` or `xspecify`, alone or with any of these forms: `only`, `skip`, `todo`, `fixme`, `concurrent`, `sequential`, `serial`, `parallel`, `shuffle`, `fail`, `fails`, `failing`, `each`, `for`, `if`, `skipIf`, `runIf`, `todoIf`. A type before the table changes nothing: ``it.each<Row>`table`('adds', f)``.
- **A group** is the same with `describe`, `context`, `suite`, `fdescribe`, `xdescribe`, `xcontext`, `test.describe` or `test.suite`.
- **A hook** is a call to `beforeEach`, `afterEach`, `beforeAll`, `afterAll`, `before` or `after`, alone or after `test.`.

They are found anywhere in the file, also inside a loop or a condition.

The call needs a title written there as a string or a template, or a function written there after its first argument. A group may have only the function. So `test.skip(condition, 'why')`, which turns off the group it is in, is not a test: it counts as part of what is around.

### How it is named

`<path>#<title>`, with the title as it is written in the file, and the same capital letters and spaces:

- a string is compared by its value, so `'it\'s'` is `it's`;
- a template with `${}`, and the title of a table of cases, are compared as written: `adds %i and %i`, not `adds 1 and 2`;
- a title that is not a string or a template, such as `it(name, ...)`, cannot be named;
- the title of a group is not part of the name, and a group cannot be a target.

When several tests of the file have the same title, the name takes **all of them**, as in ADR-0019, and `link` says so with the line of each.

### What its fingerprint covers

The whole file, with the rules of ADR-0019, without the other tests:

1. **Another test goes out whole** when nothing uses what its call gives back: it is a statement of its own, with or without `await` or `void` before it, or the body without braces of a function given as an argument, as in `rows.forEach((r) => it(r.name, f))`. If something uses it, it stays: `const r = test('x', 1)`, `it('b', f).timeout(5)`. If its call runs something while the file loads, as in `it.each(load())('b', f)`, only the functions written as its arguments go out.
2. **Another group goes out whole** when, in the same way, nothing uses what its call gives back, and **nothing of it runs while the file loads**. That is: its call runs nothing; its function is written there, and is the only one; and in that function there are only tests and groups that go out whole, hooks, declarations that run nothing, and a stray `;`. If not, the group stays and only the tests in it go out, by point 1.
3. **What is inside the tied test counts,** also when it is another test.
4. **An `only` that is left out** counts when it is one of those that stop the tied test, by the rule below: the value gets the mark `only` of ADR-0023, once. One that does not stop it gives no warning.

A test declared in a helper, a function that several groups call, needs no rule of its own: the group that calls it runs something, so it stays.

The groups around the tied test always stay, without the other tests in them.

Parentheses follow the list of ADR-0023, also around the call of a test, its arguments or its function. Those of a test or a group that goes out whole go out with it.

A syntax error anywhere in the file means that the test cannot be read (ADR-0020): the value depends on the whole file.

### What runs while the file loads

- **The call** of a test, a group or a hook is all that is written in it outside its function: the title, the table, the condition, the options, and the default values of the function of a group.
- **These run nothing,** when their parts run nothing: a name, `this`, `super`, `import.meta`, a value written there, a function (its inside runs later, or never), an array, an object, `...`, reading a property, an operator, `a ? b : c`, parentheses, types, as in `x as T` and `f<T>`, a class as below, and a text.
- **A text** is one of these, with or without parentheses around it. When it has parts, they run nothing. So `['a', 'b'].join('\n')` runs nothing.
  - A string or a template written there.
  - `join` of an array written there, given only texts and numbers.
  - One of these methods of a text, given only texts and numbers: `charAt`, `concat`, `normalize`, `padEnd`, `padStart`, `repeat`, `replace`, `replaceAll`, `slice`, `substring`, `toLowerCase`, `toUpperCase`, `trim`, `trimEnd`, `trimStart`. Any other method runs something, also `split` and `at`: what they give is not a text, and `P.pop()` on it can change what others see.
  - The name of a `const` whose value is a text, when the `const` comes before it and both are directly in the same block, or directly in the file. "Directly" is with no function, loop, `switch`, class, enum, `namespace` or other block between. So in `const t = 'a'; o.forEach((t) => it.each([t.go(1)])('d', f))` the second `t` is not a text.
- **A number** given to them is written there, with or without `-` before it. The name of a constant is not one.
- **Everything else runs something:** any other call, `new`, an assignment, `++`, `--`, `delete`, `await`, `yield`, `import()`, a template with a tag, markup.
- **A declaration** is `const`, `let`, `var`, a function, a class, an interface, a type or an enum. It runs what is in its values, in its default values, in its names in brackets and, in a class, in what it extends and in its static fields. A static block or a decorator always runs something. All of them have the same rule: `const n = add(1)` runs something, and so do `let`, `enum` and `static`.
- **Nothing else is a declaration.** `using`, `namespace`, `import a = b`, and an `if`, a loop or a block, also when it only has tests, make the group stay.
- **A hook** is a statement of its own. `beforeAll(reset)` runs nothing while the file loads, and `beforeAll(make(1))` does. `after(1)` is not a hook when the file itself declares `after`, anywhere: a variable, a parameter, a function, a class or an enum. An import is taken as the hook, wherever it comes from, and `test.after(…)` always is.

### A test that does not run

A test proves nothing while it is written not to run, and then it can be tied only with strength `none`. If several tests have the title, one that does not run is enough. In this section **a string** is a string or a template written there: the name of a constant is not one, so `{ skip: WHY }` is accepted. A test does not run when:

- it, or a group or a test around it, has `skip`, `todo`, `fixme`, `xit`, `xtest`, `xspecify`, `xdescribe` or `xcontext`, or the option `{ skip }` or `{ todo }` with `true` or a string;
- it has no function: after the title there is nothing, or only values written there. Those are a string, a number, a regular expression, `true`, `false`, `null`, `undefined`, an object or an array with anything inside, as in `it('a', { timeout: T })`, and anything with `-`, `+`, `!` or `~` before it. Any other thing may give a function and is accepted, also `10 * 1000`;
- it, or a group or a test around it, has `skipIf` or `todoIf` with `true` or a string, or `runIf` or `if` with `false`;
- `skip()`, `fixme()` or `todo()` is called with no condition, on `this`, on `test` or `it`, or on the first parameter of its function (`t.skip()`), directly in its body, in the body of a group around it or in the file. "Directly" is a statement of that body, not inside an `if` or a block, also after `return`, `await` or `void`, or the whole body when it has no braces: `(t) => t.skip()`. "No condition" is no argument, `true`, or, on `this` and the parameter, a string;
- an `only` stops it. `only`, `fit`, `fdescribe` and the option `{ only }` with anything but `false` are the same. A test with its own `only` runs. If not, the closest group around it with `only` decides: the test runs if there is no other `only` inside that group. With no such group, any `only` in the file stops it.

A condition depends on the machine and is accepted: `skipIf`, `{ skip: isWindows }`, `test.skip(isWindows, 'why')`, `if (isWindows) t.skip()`, `(isWindows ? describe.skip : describe)('g', f)`. Only `true`, `false` and a string are read as fixed.

### How it is stored

In the claim, a `TestRef` in `tests`, with the strength. A new one has no `strengthSource`, because `acceptedIn` says who accepted the test (ADR-0025); files that have it are read. In the change record, the `link` operation has `anchors`, `tests` or both, and at least one. A test never goes into `anchors`: what changed is told apart by where it is stored.

## Consequences

- An edit to another test, or adding, removing or moving one, gives no warning when its call runs nothing and nothing uses what it gives back. Nor does what another group declares or prepares for itself, while nothing of it runs when the file loads.
- **Another test does give a warning** when its call runs something. With `it.each([new Date(0)])('b', f)`, adding it, removing it or editing its table warns, and editing its function does not. With a wrapper, `it('b', fakeAsync(() => …))`, the function belongs to the call of the wrapper, so editing the body warns too. **In a project that wraps every test, this is the whole file (option 4):** any edit to any test warns for every tied test of the file. With a wrapper put on every test in the history of this repository, the 556 warnings below become 1,329 of 1,329. A project like that can keep the tests it ties in files of their own.
- An edit to a helper, a constant, an import or the setup, outside the other groups, gives one for **every tied test of the file**, also for the tests that do not use it. The message says that the test changed, or something around it in its file.
- In the history of this repository, 774 times a test was in a file that was edited. Option 1 warns in 304 of them, option 3 in 266, option 2 in 14 and option 4 in 774. In 252 of the 304, something that the test uses had changed and its own call had not.
- The amendment does not add warnings in that history, measured again with more edits and with the reader of ADR-0023: 1,329 times a test was in a file that was edited, counting each title once in each edit, and 556 warnings before and after it. In 370 of them, something that the test runs or reads had changed. Counting the code of every group, always, would give 808. Counting the methods of a text as any other call would give 664: the 108 more come from two edits that added a group with a text made by `join`.
- **Not told, because it is in another file:** an imported helper or table, the setup files and the configuration of the runner, stored snapshots and data files. Epic 02 has to take this into account before a test holds a rule.
- **Not told, because it is in something that is left out:**
  - what another test, or a hook of another group, leaves behind for the next one;
  - what runs with no call written, in a value of another group or in the call of another test: for example a getter, an iterator, `toString`, `valueOf`, `Symbol.hasInstance`, or a method of `String.prototype` that somebody changed;
  - a `vi.mock` written inside another test, or in a hook or a function of another group, which some runners move to the top of the file;
  - with `node:test`, a test written in a helper that the tied test calls, or a helper with the tied test that another test calls. Of the runners looked at, only this one takes it as part of the test. `t.test(...)` is told.
- **Not told, because the file does not say it:** whether a condition skipped the test in a given run; a `skip` in a hook, in a helper, in `({ skip }) => skip()` or in options kept in a variable; and, when a test in a helper is tied, that its group is skipped already or that nobody calls the helper. If that group changes later, it is told.
- **Accepted, although it runs nothing:** a test with an empty table, `it.each([])('a', f)`. A table usually comes from somewhere else, and if one written in the file becomes empty after the test is tied, it is told.
- **Refused, although it runs:** `it.skipIf('')('a', f)`, which nobody has a reason to write; a test in a helper, when the group that calls the helper has `only`; and any test, when there is an `only` in a helper that nobody calls or under `if (false)`. The file does not say who calls a helper, and an `only` is not there to stay.
- A test declared with another name, such as `const check = test.extend(...)`, cannot be tied, and counts as part of what is around the others. The same for `t.test(...)`.
- Once a value is stored, changing what is left out is a new version of the rules. That includes adding a name or a form to the lists: the tests of a file that uses it would all change.
