# ADR-0019: What a fingerprint ignores, and what a name takes

- Status: accepted
- Date: 2026-12-25
- Refines: ADR-0004
- Amended: 2026-12-25, before the first fingerprint was stored: the line breaks and the empty statement that count

## Context and problem statement

ADR-0004 says that formatting and comments do not change a fingerprint and that a change in behavior does. It does not say what formatting is. A hash of every token also changes when a formatter adds a trailing comma, a semicolon or other quotes. It does not say either what an anchor takes when one name stands for several declarations, such as a type and a constant.

Fingerprints are stored with each claim, so both answers have to be fixed before the first one is stored.

## Considered options

1. A closed list of differences to ignore, each one safe by the grammar of the language. Everything else counts.
2. Every token counts. It is the simplest, and adopting or upgrading a formatter puts most claims in doubt at once.
3. Running a formatter, or printing the tree with the TypeScript compiler, before hashing. It adds a heavy dependency whose every version can change the stored values.
4. Ignoring all punctuation, since the tree already has the structure. It hides changes: `[,]` and `[]`, `if (a);` and `if (a)`, `(a?.b).c` and `a?.b.c`.

## Decision

Option 1. When it is not certain that a difference is only layout, it counts: a needless warning costs a look, and a hidden change breaks the promise of the tool.

### What is ignored

| # | Ignored | Except, because it changes what the code does |
|---|---|---|
| 1 | White space, line ends and comments between tokens | Inside strings, templates and regular expressions, and the line breaks listed below |
| 2 | A `;` that ends a statement or a class member, and an empty statement in a list of statements | The `;` of a `for` header, and an empty statement that is the body of `if`, `else`, `for`, `while`, `do` or a label. An empty statement right before a statement that is only a string: `;'use strict'` turns the directive off |
| 3 | `;` or `,` between the members of an interface or an object type | |
| 4 | The comma before a closing `)`, `]`, `}` or `>`, when an element comes right before it | After another comma or an opening bracket, where it makes a hole: `[,]`, `[1,,]` |
| 5 | Which quotes a string has, and the backslash of `\'` and `\"` | Any other escape is compared as written. A template is not a string |
| 6 | The quotes of a property, member or enum name that is a valid identifier: `{ 'a': 1 }` | Computed names: `{ ['a']: 1 }` |
| 7 | The parentheses of an arrow function's only parameter, when it is a plain name | With a type, a default value, `?`, `...` or a pattern |
| 8 | A leading `\|` or `&` in a type | |
| 9 | Parentheses in the places listed below | Everywhere else |
| 10 | Layout in the text between tags, as described below | |

**Parentheses** are ignored only:

- around a JSX element;
- around a whole value: what is assigned or returned, an argument, an array element, the value of a property, a part of a conditional, a JSX expression, the body of an arrow function (except an object), or other parentheses;
- around a binary operation inside `&&` or `||`, unless its operator is `??`;
- around `+ - * / %` inside `+ - * / %`.

The tree keeps the grouping, so `(a + b) * c` and `a + b * c` stay different. The list is closed because the grammar does not always group as the language does: in TypeScript it reads `a > b < c` as `a > (b < c)`, and in every file the body of `m => { a: m }` as an object.

**Line breaks that count.** In a few places the language ends a statement or a member at a line break and the grammar does not, or the other way round. There, a line break between two tokens counts, also when it is inside a comment or at the end of one:

- after one of these words, when the grammar reads it as a keyword and something other than `;` follows it in the same node: `return`, `break`, `continue`, `yield`, `async`, `using`, `type`, `interface`, `namespace`, `module`, `declare`, `abstract`, `asserts`, `accessor`, `readonly`, `override`, `public`, `private`, `protected`;
- between two members of a class, an interface or an object type with no `;` or `,` between them, when the first one is only a name, with or without modifiers or `?`, and that name is `static`, `get` or `set`;
- the same, in an interface or an object type, when the first one is only a name, whatever it is, and the next one starts with `(` or `<`;
- before the `<` of type arguments.

A line break is any that the language knows: `\n`, `\r`, U+2028 and U+2029. The hash gets one mark in that place, whatever the number of line breaks. This costs no needless warnings in practice: none of 3,362 published files read has a line break in one of these places.

**Text between tags** is compared as it is shown:

- A run is all the source between two neighbors that are neither text nor a character reference (`&amp;`). It is taken from the source by position and not node by node, because the grammar leaves out white space that contains a line break: in `&lt;⏎&gt;` there is no node for the space that is shown.
- In a run, spaces and tabs around each line break are removed, empty lines are dropped and the rest is joined with one space. Character references are compared as written and never trimmed.
- An expression that holds only a comment adds nothing, and one that holds only a string of spaces, `{' '}`, adds those spaces. The runs on both sides of them are joined, with nothing between.
- An empty result is not written.

### What always counts

Anything not in the list. In particular: numbers as written (`1.50` and `1.5`), braces around a single statement, `Array<A>` and `A[]`, `{ a: a }` and `{ a }`, `new A` and `new A()`, `b="c"` and `b={'c'}`, parentheses in types, and the order of statements and members.

What stands around the symbol is not part of it: `export`, `declare`, and the `const` or `let` before a variable.

### What a name takes

A name takes **every declaration it has in the file**, or in the class or interface for `Owner.member`. If at least one of them can be named, the others come with it, including a constant that is not exported and a variable that can change.

Declarations of the same kind are one piece, in the order of the file: the overloads of a function, or an interface declared twice. Different kinds are different pieces: a type and a constant, a function and a type, a static and an instance method, a getter and a setter. The text of each piece is built separately and the pieces are sorted by that text before hashing, so swapping them in the file changes nothing.

When a name takes more than one piece, `link` succeeds and says so, with the kind and the line of each. A getter with its setter is not reported. The adapter returns the pieces and the command line writes the message:

```
src/price.ts#Price is 2 things in that file, and the claim is tied to all of them: a type (line 3), a constant (line 9)
```

The list is not stored: nothing would read it.

## Consequences

- Adopting a formatter does not put claims in doubt, except for the few differences under "What always counts".
- A claim about one of two things that share a name also gets the warnings of the other. Choosing one would need a new form of target, and can be added later without changing the stored values of the names that are not shared.
- Known gaps. These edits change what the code does and keep the value. They are unlikely edits, and closing them would need a rule for each:
  - a line break that is only inside a comment, before `[`, `!`, `as` or `satisfies`: `let a: T[b]` and `let a: T /*⏎*/ [b]`;
  - a line break after the `>` of `a <b>⏎c`, which the grammar reads as two comparisons;
  - `let⏎a: T` and `let; a: T`, where `let` is a variable, which modules and strict mode do not allow;
  - in a claim about a member, a `static`, `get` or `set` alone on the line above it: the grammar reads it as another member, so removing it does not change the value of `Owner.member`. It does change the value of the class or the interface.
- The value depends on the names the grammar gives to its nodes. A new version of the grammar package is accepted only if a set of written-down fingerprints, with at least one for each row of the table and for each kind of line break that counts, does not change.
- Once a fingerprint is stored, any change to these rules is a `v2`.
