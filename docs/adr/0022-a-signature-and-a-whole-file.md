# ADR-0022: What a signature and a whole file cover

- Status: accepted
- Date: 2026-12-25
- Refines: ADR-0004, ADR-0019, ADR-0020

## Context and problem statement

ADR-0004 names three modes for an anchor: `body`, `signature` and `file`. ADR-0019 says what the fingerprint of `body` covers. Nothing says it for the other two, and their fingerprints are stored with each claim, so it has to be fixed before the first one.

A signature is what is seen from outside: the name, what it receives and what it returns. Code does not always write that down. In published packages, 89 of 700 functions and methods in TypeScript files have no written return type, and 1,960 of 2,055 in JavaScript files.

## Considered options

1. The signature is the whole piece without a closed list of inside parts. Everything else counts.
2. The signature is a closed list of what is seen. Whatever the list forgets is a change that nobody is told about.
3. The declaration that the TypeScript compiler would write. It knows the types that are not written, but it needs the whole project and its dependencies to be read, and every version of the compiler can change the stored values.

## Decision

Option 1, with the rules of ADR-0019 for what is layout and for what a name takes.

### What a signature leaves out

| Piece | Left out | Still counts, among others |
|---|---|---|
| Function, also a variable that holds one | Its body | Parameters with their names, types and default values, the return type, `async`, `*`, the type of the variable, every overload and the header of the implementation |
| Method, getter, setter, constructor, also a field that holds a function | Its body | The same, with its modifiers and decorators |
| Class, also a variable that holds one | The body of each member, static blocks, and the members that are `private` or `#name`, with their decorators | Its name, type parameters, `extends`, `implements`, decorators, public and protected members, the values of fields, and the constructor, also a private one |
| Type, interface, enum | Nothing | |
| Constant that does not hold a function or a class | Nothing: its value is what is seen | |

- A function inside something else, as in `memo(() => ...)`, an object of functions or a default value, is part of a value and counts whole.
- A private member can be a target itself, and then it is a method like any other.
- When a name takes several pieces, each one follows its own row. What only comes along with the name, such as a namespace, counts whole.

`link` accepts a signature in these two cases and tells the person:

- **the return type is not written**, in a function, a method or a getter with no overloads and no type in its variable: a change in what it returns will not be noticed;
- **nothing is left out**, because the name is only types or constants: any change in it will be noticed, as without the option.

### What a whole file covers

The syntax tree of the file, with the rules of ADR-0019: imports, exports, every declaration and every loose statement, in their order. It is the rule of ADR-0021 with nothing left out. An empty statement directly in the file is layout, as in any other list of statements.

- The target is the path alone, `src/pricing.ts`. A target without `#` is always `file`, and one with `#` never is. The schema checks it.
- A file that is not TypeScript, TSX or JavaScript is refused, as today: without its grammar, layout and comments cannot be told apart from the rest.

### Code that cannot be read

ADR-0020 holds for a signature as it is, also when the error is in a part that is left out: after an error the parser guesses where the body ends. For `file`, an error anywhere means that it cannot be read.

### One mode for each target

A claim has a target once, with one mode. Whatever changes a signature also changes the whole piece, so a second mode would add nothing. `link` refuses a target that the claim already has, whatever the mode, and says which mode it has.

The mode is chosen when linking: `--signature` holds for every target of the command and is refused with a target that has no `#`. With no option, a target with `#` is `body`.

## Consequences

- In the history of this repository, 345 times a name was in a file that was edited. Its whole piece changed in 62 and its signature in 23. A whole file changed in 56 of 58 edits; the other two were only layout or comments.
- With a signature, a person is not told of: what the function does, throws or logs; what it returns, when the type is not written; a change **inside a type that it names**, such as a new field in the type of a parameter, unless the claim is also tied to that type; and an `export` that is taken away, as with `body`.
- With a whole file, a person is not told of a change in what the file imports, nor in a comment that gives orders to a tool, such as `// @ts-ignore`. Moving a function or sorting the imports is a warning, because order counts.
- Another language can be added to `file` later. It is not a `v2`: what was refused has no stored value.
- Once a value is stored, changing what is left out is a `v2`.
