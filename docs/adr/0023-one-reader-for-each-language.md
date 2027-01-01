# ADR-0023: One reader for each language, and a value that does not name it

- Status: accepted
- Date: 2026-12-25
- Replaces: the reader of ADR-0004 (web-tree-sitter) and all of ADR-0020
- Changes: ADR-0019 (line breaks and parentheses). ADR-0021 and ADR-0022 keep their rules

## Context and problem statement

The tree-sitter grammars do not know all of TypeScript. After code they do not know they can lose a declaration, sometimes with no error at all, and then a claim is tied to less code than it says. Each rule that closed one of these holes left another.

ADR-0004 discarded the TypeScript compiler because it only covers TypeScript and JavaScript. The tool has to be ready for the main languages, so the answer cannot be another single reader for all of them. And fingerprints are stored with each claim: they cannot depend on who reads the file.

## Considered options

1. One reader for each language, behind one contract. TypeScript, TSX and JavaScript are read with the TypeScript compiler, and with nothing else. The value is made of the pieces of the text, in words of this project.
2. The compiler only for the list of names, and the grammar for the fingerprint. The grammar still loses code, so a name could be found and refused; it installs both, 51 MB; and one file has two readings that can disagree.
3. The compiler for both, with its tree in the value. It is the least work today. TypeScript 7 gives another number to 205 of the 346 kinds of node that keep their name, and drops 16: leaving version 6 would put claims in doubt.
4. The grammars for every language, with more rules. It is what failed.

## Decision

Option 1.

### What is shared and what each language brings

| Shared by all: written once | Brought by each language |
|---|---|
| The path, links and capital letters of a file | Its file extensions |
| The text before `#`, and the three modes | What the text after `#` means, and the names a file declares, each with its kind, its line and the pieces it covers |
| Refusing a file with an error, and the message | The first error of the file: its line and the words of the parser |
| Every declaration of a name counts; one piece for each kind, in any order (ADR-0019) | Its closed list of what is layout |
| Taking out what a signature leaves out, and the other tests | Which pieces are the inside of a declaration (ADR-0022); what is a test, a group, a hook and a declaration beside them, and which words stop a test (ADR-0021) |
| The hash, and the check that no text was lost | The text cut in pieces, and the comments |

The core, the store and the commands see only a target, a value and a sentence that says why there is none. No language is named there. To show code, they also get its lines and, when the reader can tell, which parts are words of the language, texts, numbers and comments. Those parts are only for colour: they are in no value, and a reader without them is good.

A reader gets the text of **one file** and nothing else: no disk, no project, no configuration, and it never runs the code. It is loaded the first time a file needs it. An extension belongs to one reader. `.h` and `.sql` could belong to several, and neither the path nor the text says which: they stay out until the project can say it.

### What the value is made of

The pieces of the text in their order, each one with a kind: `word` (a name or a keyword), `number`, `sign`, `string`, `template`, `regex`, `text` (between tags), `angle` (the `<` and `>` that are not an operator: those of types and of markup), `start` (the first `#!` line), `empty` (an empty statement that counts), `end` and `mark`. A language can add kinds (Python needs the start and the end of a block). The name of a node of a parser is never written.

- **`end`** goes after every statement of a list of statements and every member of a class, an interface or an object type, with or without a `;` or a `,`. An empty statement that is layout has none, and neither has the inside of a mapped type, `{ [K in T]: X; }`. The `end` of the declaration itself is not in its value. A statement or a member that is left out takes its `end` with it; a body that is left out does not.
- **`mark`** says something that the text left out does to the rest. There is one: `only`, when an `only` that is left out stops the tied test (ADR-0021).

The text that is hashed is the same for every language:

1. A piece of the text is `["kind","text"]`, as `JSON.stringify` writes it. An `end` and an `empty` have `;` as their text.
2. A declaration is its pieces one after another, then its marks, as `["mark","only"]`, then `|`. So is a whole file, and a test.
3. The declarations of one kind go together, in the order of the file. The kinds are sorted by that text, by UTF-16 units, and joined with a line feed.
4. The hash is the SHA-256 of that in UTF-8, in lowercase hexadecimal.

The aim is that any reader that reads the text in the same way gives the same value. It is not proven: there is only one.

**No text is lost in silence.** The shared part checks, in every file, that each character is in a piece, in what was declared layout, in a comment, or is white space. If not, the file cannot be read.

### What is stored

`fingerprint` is `<rules>:<sha256>`, for example `ts1:9f2c…`. `ts1` is the first version of the rules for TypeScript, TSX and JavaScript; another language has its own, such as `py1`, so changing one never touches the claims of the others.

- **The reader and its version are not stored.** Nobody could act on them: another version either gives the same values, or it is not accepted without new rules.
- **`check` asks for the value under the rules that are written before the `:`,** and compares the whole text. The core does not know what `ts1` is. A reader that does not have those rules says so, as a result of its own: the value cannot be compared, and the tool may have to be updated. It never says that the code changed, and `check` then never ends as "nothing to review".
- `lang` leaves the anchor. Nothing reads it, and the path and the rules already say it.

A new version of a parser, or another parser, is accepted only when the written-down values stay the same and every file of the comparison below gives the same value with both. If one differs, the old one stays or the rules become `ts2`.

**The day the rules change,** nobody has to do anything. The version that brings `ts2` keeps `ts1`, only to compare: a value is compared under its own rules, so a change made meanwhile is told as always. What is tied or reaffirmed from then on gets `ts2`. A claim that is not touched keeps `ts1`, with whatever `ts1` did not see.

`ts1` can leave the tool only when the values that are left can be renewed. That has to exist first, also when the two versions need two parsers that cannot be installed together. It is not decided here.

### TypeScript, TSX and JavaScript

- **Package:** `typescript`, exactly `6.0.3`, with no range. Apache-2.0, no dependencies, no install script, Node 14.17 or later, 24.4 MB installed (4.5 MB to download). `web-tree-sitter` and `@vscode/tree-sitter-wasm`, 26.8 MB, leave the product.
- **Only its published interface** is used: `createSourceFile`, `getChildren`, and the `getSyntacticDiagnostics` of a program that holds that one file. The errors come only from that call: the list inside the tree is not published, and does not have the types written in a `.js`.
- **6.0 is the last line written in JavaScript**, and 6.0.3 its newest version. Microsoft announced fixes only for security, serious regressions and compatibility with 7, with no end date. TypeScript 7 does not have this interface: its own starts a native program for each system (35 MB in all). Code that only a later TypeScript knows is refused until the reader changes, and the values can stay.

**Errors.** A file in which the compiler finds a syntax error is refused whole, whatever the name, with the line and the words of the compiler. This replaces the cases of ADR-0020: the compiler knows the language, so an error is no longer valid code that the tool does not know. What `link` and `check` do with a refusal does not change: `link` stores nothing; `check` gives a third result, goes on with the rest and never ends as "nothing to review". A file nested too deep to read is refused in the same way, wherever the stack ends.

**What other tools accept and TypeScript does not** is refused: Flow, types in a `.js` file, proposals that are not in the language, `.vue` and `.svelte`. An error of types is not a syntax error, and does not count.

**Code that Node runs and is refused,** always with the line:

- what TypeScript has as an error: `010`, `09`, `"\07"`, `"\8"`, `-->` at the start of a line, some uses of a variable called `await`, `yield` or `static`, and `await !a` outside a function in a file with no `import` or `export`;
- `#!` after a byte order mark, which Node accepts in a module;
- `<!--` written together as three signs. In an old script it starts a comment, and TypeScript reads it as code. The file does not say if it is one, so it is refused in all of them. Inside a string, a comment, a template or a regular expression it is only text.

**How the text is cut.** As the language does, and each piece is compared as it is written, but for this:

- the text of a `string` goes without its quotes, and with `\'` and `\"` without the backslash (in an attribute of markup, as it is written). A name whose quotes are layout (row 6 of ADR-0019) is a `word`;
- a `template` is cut at its values and keeps its signs: `` `a${ `` and `` }b` ``;
- in types, each `>` is a piece. In markup, `</` and `/>` are two pieces, an `angle` and the `sign` `/`, and a name with hyphens is one `word`;
- `#total` is one `word`, a regular expression has its flags, and `10n` is a `number`.

**Declarations of one kind,** which go together:

| Kind | What it has |
|---|---|
| Function | `function`, and a variable of the file that is given a function: `const f = () => 1` |
| Class | `class`, and a variable of the file that is given a class |
| Type | An interface, a `type` and an `enum` |
| Constant | Any other `const` or `using` |
| Variable | Any other `let` or `var`, and every `var` that is not directly in the file, whatever it is given |
| Namespace; `import A = B.C` | One kind each |
| Method, field, getter, setter | One kind each, and another four when they are `static`. The constructor, and a field that is given a function, are methods |

A variable starts at its name. One that comes out of a pattern, `const { a, b } = c`, takes the whole pattern and its value. `default` is not part of a declaration, as `export` is not.

### What becomes of the other records

- **ADR-0004:** anchors of our own, the form of a target and the three modes stay. The reader does not.
- **ADR-0019:** the ten rows of the table, what always counts and what a name takes stay. "Line breaks that count" goes: `end` says it, with no list of words. The known gaps that are written there are closed. Row 9 is replaced by the list below. What a name takes now includes a `var` **or a function inside a block**, a loop, a condition or a label (not an `async` function nor a generator: the language leaves those in their block), `using`, `import A = B.C`, `namespace A.B`, `['total']() {}` and names with an escape. In a script that is not strict, a function in a block replaces the one of the file; in any other file, taking it is only a warning too many. The name of a member in brackets is its text without comments or the white space between its parts. What is inside a string stays.
- **ADR-0020:** replaced by this one.
- **ADR-0021:** its idea and its lists do not depend on the reader. What it leaves out needs an amendment for other reasons, and goes in it.
- **ADR-0022:** stays as it is. Its "code that cannot be read" is now the rule above.

### Parentheses that are layout

This list is closed. The grouping is no longer in a tree, so `(a + b) * c` keeps them. Of several together, `((a))`, only one can count. They are ignored around:

- markup, anywhere;
- all of what goes after `return`, in the `{}` of markup, or in the header of `if`, `while`, `do`, `switch` or `with`;
- unless what they hold is itself a comma operator, as in `(a, b)` and not in `([(a, b)])`: an argument, an element of an array, the value given to a variable, a parameter, a name in a pattern that declares, a property, a field or an enum member, the first part of a `for`, the right side of an assignment, the two results of `a ? b : c`, and the body of an arrow function that does not start with `{`;
- the condition of `a ? b : c`, unless it is a comma, an assignment, an arrow function, a `yield` or another condition;
- a binary operation inside `&&` or `||`, or one of `+ - * / %` inside another of them, when the language groups the same without them: on the left, if it binds the same or tighter; on the right, only if tighter. Never when it is `??`, an assignment or a comma.

### When a language is good enough

A grammar can still be the reader of a language: for some it is the best there is. No language is offered "with a warning": the warning is seen once, and `check` would say "nothing to review" for years. It is offered when all of this holds, and until then it is refused, as today:

1. **Names and members:** in at least 1,000 published files and 10,000 names, compared with the parser of the language itself, none is missing, added or cut in the files that the reader accepts.
2. **Rare code in real files:** in published files, before a declaration, goes each way that a statement or a member can end, and each place that holds free text (string, comment, markup) with the signs that open another. The name of the declaration is also declared somewhere else. Then the declaration is changed: its body, and each part that a signature keeps. The value of the name, the member, the file and the test changes with all of them, and the value of the signature with each part that it keeps, or the file is refused.
3. **Layout:** in every combination of a statement end with the next start, and in random edits, the value never stays the same when that parser reads something else.
4. **What a parser does not say,** such as which of two functions is the one that runs: small programs are run before and after a change. If the result changes, the value changes.
5. **Refusals:** the share of valid published files that it refuses is 1 % at most.
6. **The comparison is proven:** it finds a reader spoilt on purpose for each of the points 1 to 4.
7. There is a written-down value for each row of its list of layout.

The record of the language has the difference that is accepted in any point, the share of point 5, and what the comparison does not look at.

If the reader is the parser of the language, the comparison is made with another one, written by other people. For TypeScript it is oxc, which comes with `vite`, already a development dependency.

The grammar that this record replaces fails point 2: with an interface `Price`, then `const h = g<string>` or `<p>Q&A at /* the desk</p>`, then a function `Price`, the function changes and the value does not.

### The line, tried on paper

| | How a piece is named | Layout | A test | What does not hold |
|---|---|---|---|---|
| **Python** | `Cart.add`; a function defined twice, as in `if` and `else`, is one piece | Blank lines, comments and line breaks inside brackets. A line end and a change of indentation are **end** and the two marks of a block. Tabs or spaces are not compared | `test_…`, also in a `Test…` class: named by the function. `skip` is a decorator | Nothing of the target or the value. A fixture in `conftest.py` is in another file |
| **Java, C#** | `Order.total`, `Order.Line.total` with nested types | White space and comments. A `;` always counts: it is never optional | A method with `@Test`, or `[Fact]`; `@Disabled` stops it | **Overloads:** a name takes all of them, and a claim about one gets the warnings of the others. A target that chooses one, such as `Order.total(int)`, can come later: the values already stored would stay. In C#, a `partial` class covers only the part in that file |
| **Go** | `Cart.Add`, by its receiver, though it is outside the type | White space, comments, the last comma. The `;` that the language adds is **end** | `TestAdd`, and `t.Run("title")` inside it | A type does not take its methods, which can be in other files |
| **C, C++, SQL** | `Cart::add`, with its overloads | White space and comments, except in a line that starts with `#` | A macro: `TEST(Cart, Adds)` | **The line does not hold.** What a file declares depends on macros and options that are outside it, and the declaration and the body are in two files. A grammar gives an error in 657 of 841 system headers. In SQL, a later file can replace what a claim is tied to, and the dialect is not in the file. They stay out: they need a reader of a project, not of a file |

In every language, a comment that gives orders has to be looked at one by one: `//go:build` in Go, the first lines of a Ruby or a Python file.

Which languages are offered, and when, is not decided here. As a first measure, with the grammars installed today and against the parser of each language: Go, one of 2,500 files refused and none of 38,130 names missing; Python, none of 662 files refused and none of 17,825 names missing, with 39 that end on another line and would have to be explained first.

## Consequences

- For TypeScript, TSX and JavaScript, in 3,517 published files: 35,693 names and 34,183 members, none missing, added or cut against oxc. Four files are refused, and oxc refuses them too. None has `<!--` as code. There was no published `.tsx` or `.jsx` among them: markup was only tried in written cases.
- In 221,852 pairs of short programs that both parsers accept, the value hid 11 differences, all of them in the first two gaps below. In random edits, in rare code put into published files and in old scripts run by Node, none; those scripts never changed what the third gap says.
- `link` and `check` take about 0.1 s more than with the grammars, once in each run. The other commands do not load the compiler and take the same.
- Known gaps: the code changes what it does, and the value stays the same. In the first two, TypeScript reads something else than other tools. The next two are the differences accepted in point 4 of the test for a language, and the last one in point 3:
  - `await` alone on a line before `using a = b`, in a file that is not a module: TypeScript joins them;
  - markup alone in a statement, and the next line starts with `(`, `[` or a template: other tools take it as a call;
  - **when a file declares a name twice, what decides which of the two runs is not in the value.** With `function price() { return 1 }` and then `if (0) { function price() { return 2 } }`, changing the `0` to `1` makes `price()` give 2, and nobody is told. The same with a `switch`, or with a `break` before the second one. With `var` it happens in any file, not only in old scripts, and also when the one in the block and the other change places. `link` says that the name is two things only when they are of two kinds. A claim tied to the whole file is told;
  - a name takes what declares it, not what is given to it later: `price = other`, or `Cart.prototype.add = …`;
  - in an old script with a variable called `let`, the parentheses at the start of a `for`: `for ((let[a]) in b)` uses that variable, and without them it declares another.
- A comment never counts, also when a tool reads it: `// @ts-ignore`, `/** @jsxImportSource preact */`, which changes the code that is made, and the types written in comments of a `.js` file.
- Any syntax error in a file, such as the marks of an unfinished merge, makes `check` name every claim of that file until it is fixed.
- When this is accepted, `docs/architecture.md` changes with the code: the drawing, the package (`anchors` in place of `anchors-treesitter`), and `lang` in `Anchor`.
- Once a value is stored, changing the rules of a language is a new version of them.
