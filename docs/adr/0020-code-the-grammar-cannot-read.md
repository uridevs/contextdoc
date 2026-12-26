# ADR-0020: Code that the grammar cannot read is refused, never guessed

- Status: superseded by ADR-0023
- Date: 2026-12-25
- Refines: ADR-0004, ADR-0019

## Context and problem statement

The grammars do not know all the code that TypeScript accepts. `<p>R&D</p>`, `<a href="?a=1&b=2"/>`, `interface A<in T>` and `const a: import("b").C<D> = e` are valid and give a syntax error. Among published files that TypeScript accepts, this happens in 5 of 689 source files and in 147 of 2,500 declaration files.

After an error the parser guesses how to go on, and what it guesses can hide code:

- it can lose a declaration: with `interface Price` and `function Price() { return <p>&nbsp</p>; }`, it finds only the interface;
- it can cut one short: in `const a: import("b").C<D> = e`, the constant ends at `C` and its value is left out.

The symbol that is left has no error in it, so looking for errors only inside it accepts a fingerprint that does not cover the code.

## Considered options

1. Refuse a name when an error can have hidden or cut something of it.
2. Refuse every name of a file with an error. It is the simplest, but one `R&D` in a component refuses about nine of every ten names in its file.
3. Change the source before parsing it, for example a bare `&` for another character. It has to be done for each construct, and it needs the position in the markup, which is what the parser has lost.
4. Read with the TypeScript compiler. It knows all the code, but it reopens ADR-0004, is a heavy dependency and changes every fingerprint.

## Decision

Option 1. A name **cannot be read** when the file has an error in one of these places:

1. inside one of the declarations that the name takes;
2. outside every declaration, or directly in the body of the owner, outside every member, for `Owner.member`. It includes a file whose root is itself an error. An `import` or an `export` that names another file does not count here: it declares nothing of its own;
3. inside another declaration, or an `import` or an `export` that names another file, in whose text the name is written as a whole word. For `Owner.member`: inside another member with the name of the member in it, or inside another declaration with the name of the owner in it.

A declaration here is a function, a class, an interface, a type, an enum, a namespace or **one** variable with its value. An error directly in the `const` or the `export` around it is outside.

The answer is the same whether the name is found or not. A name that is not found is reported as absent only when none of the three holds.

What the commands do with it:

- `link` refuses, stores nothing and says that the code **cannot be read**, with the line. It does not say that the code is wrong, because the tool does not know: "line 2 has a syntax error, or valid code that this version does not know".
- `check` treats it as a third result, apart from "changed" and "no longer there". It names the claim, the file and the line, goes on with the rest, and does not end as "nothing to review": nobody has checked that claim.
- The stored fingerprint is never touched. When the code can be read again, it is compared as always.

## Consequences

- With this rule no hidden or cut declaration was accepted in 9,106 files: 1,864 published ones, and copies of them with one of these constructs put in. Looking only inside the symbol accepted 38 names of the published files with code missing, all in declaration files.
- Some names that could be read are refused: in the published files, 4 of 4,234 in source files and 205 of 9,350 in declaration files.
- Whoever has a bare `&` in the markup has to write `&amp;`, which shows the same, to tie a claim to that component. The message says so when the error starts at a `&`.
- Reading more code later, with a new grammar or with option 3 for one construct, is not a `v2`: what was refused has no stored value. Accepting less would not be one either, but the values stored in between could be incomplete and nothing would tell which. That is why this rule comes before the first stored fingerprint.
