# ADR-0027: Languages that one file does not explain, and what a reader does when it is not sure

- Status: accepted
- Date: 2026-12-26
- Extends: ADR-0023, for C, C++, SQL, PHP, Rust and Kotlin
- Changes, only for those six: in ADR-0023, "one file and nothing else", `.h` and `.sql`, and the test for a language; in ADR-0021, what the file of a test is
- Does not change: the rules `ts1`, nor any stored value

## Context and problem statement

ADR-0023 left C, C++ and SQL out. In C, what a file declares depends on macros and options that are in other files. In SQL, a later file can replace what a claim is tied to, and the text does not say which SQL it is. It did not look at PHP, Rust and Kotlin.

This record fixes only what the six share and would be expensive to change later. It does not say which one comes, nor when. **Each language gets its own record the day it comes,** with its names, its layout, its lists, its tests and its gaps.

The fault to avoid is code that is lost in silence. A tool that says "I cannot read this" is a nuisance. One that says "nothing to review" when there is something is worse than none.

## Considered options

1. **The text as it is written.** No build option is asked for, and what is not understood is said and counts. Where a later file can replace a piece, the text is a folder.
2. **What the compiler of each project sees.** It knows every name, but the value depends on the computer: of 2,024 functions in C, 125 have another text only because the options are those of a release.
3. **Asking a database that has run the migrations.** It is exact, and it needs a database running wherever `check` runs.

## Decision

Option 1.

### Which reader is chosen

- **When a claim is tied,** the extension chooses it, if it belongs to one language. If not, as in `.sql`, whoever ties says which one it is. Each dialect of SQL is a language.
- **After that, the rules in front of the value choose it** (`pg1:9f2c…`), and not the extension. So there is no new field and no configuration file. A new value for the same tie keeps its language, with the newest rules of it.
- **A version that does not have those rules says so before it looks for the file.** If not, it would say that a folder it does not know is not there.

### Three kinds of stretch

Each stretch of a text is one of these, and there is no fourth:

1. **a declaration** that the reader understands;
2. **something that declares nothing,** from a closed list, such as `#include`;
3. **not understood:** everything that does not have one of the forms that the record of the language lists.

What is not understood counts for every name written in it, also inside a string. The record says which spellings are the same name; in doubt, they are. A name that is only there cannot be tied, and `link` says in which line it is. If the reader is not sure where a stretch ends, the file is refused.

### What counts with a piece

1. **What is around it.** The conditions, the attributes and the header of everything that it is inside of count with it, in all the modes, because they decide whether it exists or what it is: `#if`, `#[cfg]`, `impl Display for Cart`. What else is inside there does not.
2. **What reaches it without writing its name.** `DROP INDEX one_per_email` changes a table, and `#pragma pack` the size of what follows. It counts for every piece that it can reach. If the reader cannot say how far that is, it is the whole text, or the file is refused.

A record can leave something out of these two only by naming it, with its reason, such as the guard of a header.

What is not understood could also reach a name that it does not write. Counting it for the whole file would put it in 1,072 of 2,951 functions of published C, and by the names written in it, in 92. So it goes by the names, and the rest is a gap that each record measures.

**What a piece uses does not count,** in the same file or in another: a constant, a macro, a type. It is so in TypeScript too, and it can be tied itself.

### A folder as a target

`db/migrations#app.total` takes the name in all the files of that language under the folder, as one text. A new migration that replaces the function changes the value, and somebody is told. It is only for a language whose record says that a later file can replace a piece: of the six, SQL. A folder without a name is refused. While one of its files cannot be read, no claim of the folder can be checked, and `check` says the file and the line.

### The six, and what each record has to answer

| | Does it fit? | Most likely to break it | Its record answers |
|---|---|---|---|
| **C** | Yes | Macros and `#if` | Is `.h` read with one set of rules for C and C++, or does whoever ties say it? What is `NAME(x) {…}` with no type? What if the branches of an `#if` leave different brackets open? |
| **C++** | Yes, the most expensive | The same, and templates | How are `Rate<Gold>` and `Rate<Basic>` named? What does `Basket::add` declare, when `Basket` is another name for `Cart`? |
| **SQL** | Yes, one reader for each dialect | A later file that changes a piece | What do `CASCADE`, and a function that changes tables, reach? Which capitals and quotes make another name? Does `orders` take the `orders_new` that is renamed to it? And the open points below |
| **PHP** | Yes | HTML, and doc comments that give orders | What does `declare(strict_types=1)` reach? Which `@` words count? What is done with `<?` alone? |
| **Rust** | Yes | Tests in the file of the code | What is the file of a test, and what of the helpers outside it? How are two `impl` with a method of one name told apart? |
| **Kotlin** | The design does, no parser yet | Its compiler is a Java program | Which parser passes the test without Java? The grammar tried gave an error in 5 of 8 correct files |

### What changes in ADR-0021 and ADR-0023

- **One file and nothing else:** a reader gets the text of one file, or of the files of the folder that is the target. The rest stays: no disk, no project, no configuration, and the code is never run.
- **The file of a test** is what the record of the language says, where tests are kept with the code: of the six, Rust. TypeScript can keep them there too, and it stays as it is: the whole file.
- **The test for a language:** where the parser alone cannot tell what is declared, the judge is the compiler or the database. A name that is only in something not understood is not missing if `link` says so, and the record gives the share of them. Point 2 also changes what is around a piece and what reaches it.

`ts1` does not have the first rule above. Its gap is written in ADR-0023, and stays.

### Open

None of these needs anything of the design now: they touch only values that nobody has stored.

- **The order of the migrations.** If `V10__b.sql` becomes `V1__b.sql`, another one runs last and the value is the same. The rules of the dialect can put the order in the value.
- **An applied migration that cannot be read.** Nobody may edit it, so it would list every claim of the folder for ever. It could count whole for every piece, and then each claim is looked at once. Not tried.
- **A folder with two dialects.** Each file is read with the dialect of the value, and those of the other are refused. Today the way out is to tie a folder inside it, or one file. If they are mixed, it needs a new form of target, which changes none that is stored.
- **The tests of Rust:** a helper outside the module of the tests can change without a word.

## Consequences

- **Nothing is built for these languages now,** and no stored field is added. With the first one comes choosing the reader by the rules. With SQL, the folder as a target, `show --file` finding its claims, and looking for the code of before in the folder (ADR-0025).
- **One thing is mended before 0.1 is published,** because a published version cannot be mended later: today the reader looks for the file and its extension before the rules.
- **Each language costs a reader.** That of C and C++ has to be written here.
- **Tried in C and C++,** with a small reader and against `gcc`. Of 11,729 functions of C, none was cut or lost without a word. Of 5,114 of C++, most of them of the standard library, 14 were lost in silence, by macros that put a name together. With SQL, only written cases.
- **The two rules were tried only on ten written cases** of C++, Rust and SQL in which nobody was told, and now somebody is. Those of Rust and two of SQL were not run. How many warnings the rules add in real code was not measured.
- **Not tried:** PHP, Rust and Kotlin with their own parsers, and any real folder of migrations.
- **Gaps that the six share.** The code does something else, the value is the same, and nobody is told: a name put together from pieces, what a piece uses, and what is in another file.
