# ContextDoc

ContextDoc is a local tool that keeps a verifiable record of what a product does and why, next to the code that implements it. It is built for teams where agents write most of the code: claims are anchored to code and checked, so documentation that falls out of date is flagged instead of trusted.

## Status

Under construction. The command line runs from a clone: it records capabilities and claims with their sources, ties each claim to the code that fulfils it and to its tests, shows them, and writes them as documents. `ctxdoc check` names the claims whose code or tests changed since they were tied, or are no longer there. A claim whose code changed or is gone, or that is not what its change records say, is shown as [in doubt](#when-a-claim-is-in-doubt) by `check`, by `show` and in the documents, with why, and one whose code cannot be read or compared, as not checked. It only informs. When a claim in doubt is still true, `ctxdoc reaffirm` [lets a person say so](#say-that-a-claim-is-still-true), with why. If the claim no longer says what the code does, `ctxdoc correct` [lets a person change its text](#correct-what-a-claim-says), with why. `ctxdoc confirm` shows a claim that nobody has confirmed, with its code and its tests, and asks a person in the terminal if it is right. `ctxdoc unlink` [lets go of code or a test](#let-go-of-a-tie) that a claim should not be tied to, and asks a person too. `ctxdoc retire` [takes a claim out of use for good](#retire-a-claim), with a reason. These commands take the answer only with a name in git that is on the project's [list of who can answer](#who-can-answer): `ctxdoc init` or `ctxdoc people start` starts that list with one person, and then `ctxdoc people add` and `ctxdoc people remove` change it. It cannot be installed yet: on npm the name `contextdoc` is only reserved, with a version that does nothing. Version 0.1 will be there, with the command `ctxdoc`.

What works today, what each milestone built and the nine epics of version 0.1, in English and Spanish: [progress page](docs/progress.html) (open the file in a browser).

## Design

- [Architecture overview](docs/architecture.md): layers, packages, data model and roadmap.
- [Architecture decision records](docs/adr/README.md): one record per decision.

## Run the tests

Requires Node.js 22.13 or later and pnpm (the version is pinned in `package.json`; `corepack enable` provides it).

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
```

## Use the command line

On npm only the name is reserved, with a version that does nothing, so build it and run it from a clone, inside a git repository that has at least one commit:

```sh
pnpm build
node packages/cli/dist/bin.js init
```

Run `init` by itself, as here: it asks a question, and would take what is pasted after it. Then these, with the ids that `show` prints in place of `<first claim id>` and `<second claim id>`, and with code and a test of your own in place of those of `src/pricing.ts`. `confirm` and `unlink` ask a question too, so run each of them by itself. So does `reaffirm`, which is for [a claim in doubt](#say-that-a-claim-is-still-true) or a confirmed one:

```sh
node packages/cli/dist/bin.js people
node packages/cli/dist/bin.js capability add order-pricing --title "Order pricing" --summary "How the price of an order is computed." --owner "Ada Example" --path src/pricing.ts
node packages/cli/dist/bin.js claim add order-pricing --kind rule --audience both --text "Five or more copies of one title get 10% off that title." --source ticket:SHOP-12
node packages/cli/dist/bin.js claim add order-pricing --kind rule --audience both --text "An order has twenty books at most." --source ticket:SHOP-15
node packages/cli/dist/bin.js show order-pricing
node packages/cli/dist/bin.js link <first claim id> src/pricing.ts#priceOrder src/pricing.ts#BULK_QUANTITY --test "asserts-real:test/pricing.test.ts#takes 10 % off from five copies of the same title"
node packages/cli/dist/bin.js link <second claim id> src/pricing.ts#priceOrder --signature
node packages/cli/dist/bin.js confirm <first claim id>
node packages/cli/dist/bin.js unlink <second claim id> src/pricing.ts#priceOrder --reason "This claim is not about the price."
node packages/cli/dist/bin.js check
node packages/cli/dist/bin.js show --file src/pricing.ts
node packages/cli/dist/bin.js render
node packages/cli/dist/bin.js lint
```

`init` asks whether to start the list of who can answer, with you alone on it. With no list, `confirm`, `reaffirm`, `correct`, `unlink` and `retire` are refused: to start it later, run `node packages/cli/dist/bin.js people start` in a terminal that no agent opened. To add somebody to the list, run `node packages/cli/dist/bin.js people add "Marta Example"`, with their name as they have it in git. Both ask a question too.

To see a complete example first, run `node packages/cli/dist/bin.js show order-pricing --store fixtures/sample-store`: it prints the rules of the [sample app](fixtures/sample-app/README.md), each with its code and its tests. The other two capabilities are `order-placement` and `customer-notice`. That store has no list of who can answer, so to try `confirm`, `reaffirm`, `correct`, `unlink` or `retire` make a copy of it and start the list there.

An **answer about a claim** is a yes that a person gave in the terminal to `confirm`, `reaffirm`, `correct`, `unlink` or `retire`. Each one is kept in a change record, which is a file in the `changes/` folder of the store.

Notes on the same existing capability can be merged from two Git branches without a conflict. Each note has its own file and leaves the capability file unchanged.

| Command | What it does |
|---|---|
| `ctxdoc init [--store <dir>]` | Creates a store: `contextdoc.yaml` in `.contextdoc/` here, or in `<dir>`. Refuses to overwrite one. Then it asks the person at the terminal whether to start the list of who can answer for the claims, with them alone, as `people start` does. What was typed before the question, or just as it appears, does not answer it, but for a key that a very slow connection, such as SSH, delivers late. When something was typed too soon, the program says so and asks again. When nobody can be asked, for the same reasons as in `confirm`, or the answer is not `y` or `yes`, the store stays with no list, and `init` says why and how to start it. When the folder already has a list, it asks nothing and says who is on it, or which of its files has to be mended first. Exits 0 when the store was created, with a list or without one, 130 with Ctrl-C at the question, and 2 when it is refused or when something changed while it asked: then the store is there, with nothing of that answer. |
| `ctxdoc people start` | Starts the list of who can answer for the claims, with you alone on it. It works only while nobody is on the list: in a store that has none, and when its last records have nobody in common, as can happen after joining branches, and then only for somebody who is in one of them. It shows [a record of the list that is not there](#a-record-of-the-list-that-is-not-there), the whole list as it will be, who stays out of it, who has already answered here and as whom you answer, and asks. Only `y` or `yes`, in lower case, is a yes. What was typed before the question, or just as it appears, does not answer it, but for a key that a very slow connection, such as SSH, delivers late. When something was typed too soon, the program says so and asks again. Being on the list is a name in git: whoever has that name in `git config user.name` can answer. The names are kept in the store and go into git with it, and until the file that the command names is in a commit, the list does not count on the other computers. If the list or your name changes while the question is open, a yes saves nothing and it says to start again. It is refused for the same reasons as `confirm`: without a terminal, when it can tell that an agent started it, and with no name in git or one that holds an e-mail. Exits 0 only when the list was started, 1 with any other answer, 2 when it is refused or something changed while it asked, and 130 with Ctrl-C. |
| `ctxdoc people add <name>...` | Adds one or more people to the list of who can answer. Only somebody who is on it can do it. Like `people start`, it is refused without a terminal, when it can tell that an agent started it, and with no name in git or one that holds an e-mail. Write each name as that person has it in `git config user.name`, and between double quotes when it has spaces: each argument is one person, so `Marta Example` without quotes is two. Before a name that starts with a hyphen, write `--`. It shows [a record of the list that is not there](#a-record-of-the-list-that-is-not-there), the whole list as it will be, who comes in, who stays out without being named, and as whom you answer. Of those who come in, it names apart whoever a change of the list took out, or left out, before, and whoever had already answered here and was never added: what they answered counts after a yes. Then it asks, and the question says how many people. It warns when only capital letters or characters that are not seen tell a name apart from another, and when nothing of a name is seen. When one name is refused, nothing of the command is saved: an empty one, one that holds an e-mail, which is not repeated, one with a line break or a control character, and one that is already on the list. Somebody who was never added cannot be added while a capability cannot be read, because then nobody can tell whether they had answered: it says so, and to run `ctxdoc check`. Only while the last records of the list do not say the same, or a record of the list is not there, can you name somebody who is on it: that settles the list, and stores that the record is lost. It asks and reads the answer as `people start` does, and if the list or your name changes while the question is open, a yes saves nothing and it says to start again. The last line that it prints is the file to add to a commit. Exits 0 only when the list was changed, 1 with any other answer, 2 when it is refused or something changed while it asked, and 130 with Ctrl-C. |
| `ctxdoc people remove <name>...` | Takes one or more people out of the list, yourself too. Who can do it, the question, the answer and the exit codes are those of `people add`. What somebody confirmed stays confirmed, with their name, after they are taken out. When you take yourself out, the question says that you will not be able to answer any more. It is refused with a name that is in none of the last records of the list, and when nobody would be left on it: add somebody else first. |
| `ctxdoc people [--json]` | Shows who can answer for the claims, the last records of the list and whether they say the same, and whether the name in `git config user.name` is on it. When it is not, it says which name it read, and how to go on if you were on the list with a name that you had before in git. When that name holds an e-mail it says so and does not repeat it. It asks nothing, works with a pipe, and shows the list also with no name in git and with no git. While a change record cannot be read, or one of the list is wrong, it says which one, names nobody from it, and says that the list can be another one once that is mended. With `--json`, `toMend` has what has to be mended first, and `inGit` your name and whether it is on the list, or why nobody can tell. Exits 0 whatever the list has. |
| `ctxdoc capability add <id> --title <t> --summary <s> [--owner <o>]... [--path <glob>]...` | Adds a capability. `<id>` is a kebab-case slug; every command refuses an invalid one with the same message. `<o>` is a name or a team such as `@acme/payments`; with an e-mail the command exits 2 and writes nothing. It says whom to ask, and gives no permission to answer. |
| `ctxdoc claim add <capability> --kind <k> --audience <a> --text <t> --source <type>:<ref>... [--alternative <a>]...` | Adds a claim, through a change record of origin `manual`. `--alternative` is for `--kind decision` only. |
| `ctxdoc link <claim> [<path>[#<symbol>]]... [--signature] [--test <strength>:<path>#<title>]...` | Ties a claim to the code that fulfils it and to the tests that are about it, through a change record; it needs at least one of the two. `<symbol>` is a function, class, method (`Cart.add`), type or exported constant of a TypeScript, TSX or JavaScript file; `<path>` starts at the root of the git repository and uses forward slashes. The whole piece counts, unless you say otherwise ([ADR-0022](docs/adr/0022-a-signature-and-a-whole-file.md)): with `--signature`, only what is seen from outside, which is its name, what it receives and what it returns, for every target of the command; with a `<path>` alone, everything in the file but its layout and its comments. When a function does not write the type it returns, `link` accepts its signature and says that a change in what it returns will not be noticed. A claim has each target once, with one of the three. A file with a syntax error anywhere cannot be read, and the message has its line and the words of the compiler; nor can one that is not UTF-8. When one target is not found, its code cannot be read, or the claim already has it, nothing is written. `link` also puts back [a tie that is not there](#a-tie-that-is-not-there), but only with a value and a strength that one of its change records has. When a name is more than one thing in its file, such as a type and a constant, the claim is tied to all of them and the command says so. `--test` is for rules and edge cases only: `<title>` is the title of an `it` or a `test` as it is written in the file, without the one of its group, and `<strength>` is how much you say it proves: `none`, `runs-only`, `asserts-with-fakes` or `asserts-real`. The test is read and never run. One that is written not to run, with `skip`, with no function or because another one has `only`, takes only `none`. |
| `ctxdoc confirm <claim>` | Shows a claim that nobody has confirmed yet and asks a person if it is right. Only somebody on the list of who can answer can do it, with the name in `git config user.name`: anybody else is refused before the question, and told who can. The person sees all of it: the claim, with its kind, its audience and, of a decision, what was rejected; who wrote it and when; its sources; its code; and its tests, with how much each one is said to prove; and who can answer. The code and tests use [terminal colours](#say-that-a-claim-is-still-true); set `NO_COLOR=1` to turn them off. Only `y` or `yes`, in lower case, is a yes. What was typed before the question, or just as it appears, does not answer it, but for a key that a very slow connection, such as SSH, delivers late. When something was typed too soon, the program says so and asks again. A yes confirms the claim, with your name and the date, and accepts its tests as they were shown. A test that is not there, cannot be read or is written not to run is not accepted, and the question says so. If the claim, its code, a test, the list or your name changes while the question is open, a yes saves nothing and `confirm` says to start again. When a record about the claim is not there and it can be confirmed all the same, the question names it, and a yes also [stores that it is lost](#a-record-about-a-claim-that-is-not-there). A claim that is already confirmed, in doubt or not checked is refused, with the reason and, for one in doubt, what to do, and so is every claim while a change record cannot be read, or the last one of the list is not what its change left. The answer is given in a terminal: `confirm` is refused with a pipe or a file, and when it can tell that an agent started it, and the refusal says who has to run it. Those refusals avoid slips and shortcuts, and do not prove who answered. No option answers for you. Exits 0 only when the claim was confirmed, 1 with any other answer, 2 when it is refused or something changed while it asked, and 130 with Ctrl-C. |
| `ctxdoc reaffirm <claim> --reason <text>` | [Says that a claim is still true](#say-that-a-claim-is-still-true), with its text and its code as they are now, after asking a person. It is for a claim in doubt or a confirmed one; one that nobody has confirmed yet and is not in doubt is for `confirm`. The reason is needed, in one line. A reason with an e-mail or something that looks like one (such as `react@19`) is refused before the question without repeating it. The question shows the claim, with its status now and the reasons; each piece of code and each test it is tied to, with the one that was confirmed before when it has changed and git has it; what was let go of since; what a yes puts back; and which records are not there. Looking for the code of before in git takes 10 seconds at the most. A yes confirms the claim, with your name, the date and the reason, and accepts its tests, but for those that the question says it does not accept. Who can answer, how the answer is read and the exit codes are those of `confirm`, and it is refused in the same way without a terminal, when it can tell that an agent started it, and while a change record cannot be read. It is also refused while some of the code of the claim is not there or cannot be read, and then it says what to do first. If anything that the question shows changes while it is open, a yes saves nothing and it says to start again. |
| `ctxdoc correct <claim> --text <text> --reason <text>` | [Changes what a claim says](#correct-what-a-claim-says) and confirms it after asking a person. Shows the text before and the new text alongside the same code and tests as `reaffirm`. Both options are needed. |
| `ctxdoc unlink <claim> [<path>[#<symbol>]]... [--test <path>#<title>]... --reason <text>` | [Lets go of code and tests](#let-go-of-a-tie) that a claim is tied to, or of [a tie that is not there](#a-tie-that-is-not-there), after asking a person. It needs at least one of the two, written as `show` prints them or, when the tie is not there, as `check` does, and why, in one line. A reason with an e-mail or something that looks like one (such as `react@19`) is refused before the question without repeating it. The question shows the claim, with its status now and the reasons; what is let go of and what it is still tied to, and whether each of them has changed; and what a yes leaves. Who can answer, how the answer is read and the exit codes are those of `confirm`, and it is refused in the same way without a terminal, when it can tell that an agent started it, and while a change record cannot be read. If anything that the question shows changes while it is open, a yes saves nothing and it says to start again. It also lets go of a missing tie for which `link` takes no new value. When one target is refused, such as one that the claim is not tied to and that is not missing, nothing of the command is saved. A target that starts with a hyphen goes last, after `--`. |
| `ctxdoc retire <claim> --reason <text>` | [Retires a claim for good](#retire-a-claim), after asking a person. Works without the code or a repository. It keeps the claim and records who retired it, when and why. It does not confirm anything. |
| `ctxdoc check` | Compares the code and the tests each active claim is tied to with how they were when linked, without any AI model and without running a test. Names each claim with something that changed, is no longer there or cannot be read, says which ones are in doubt and which ones are not checked, says what to do about a claim in doubt when the reasons do not say it already, says for each piece whether it is the code or a test, and whether what changed of the code is its signature, the whole piece or the file, and exits 1; a change of layout or comments does not count, nor does another place in the same file. When the file has nothing left with that name, or no test with that title, because it was deleted, has another name or title, or went to another file, `check` says that it is no longer there, with the place where it was, and does not look for where it went. When a name stood for several things, such as a type and a constant, and one of them was deleted, it says that it changed. When the name is still there for something that a claim cannot be tied to, such as a variable, a field or an object, `check` says so, and that the code may be another thing now, or gone: it cannot know which. Of a constant that is not exported any more it says just that. A test changes with anything in its file but the other tests ([ADR-0021](docs/adr/0021-a-test-as-a-target.md)): a helper, a constant or the setup counts, and so does what another test or group runs while the file loads, such as a table made by a call. What was linked by a version of ContextDoc with other rules is named too: it cannot be compared, which does not mean that it changed, and ContextDoc has to be updated to check it. It also names every error that `lint` names, with what to do with git as `lint` prints it, says which claims it could not check because their capability cannot be read, checks the rest and exits 1. When `contextdoc.yaml` itself is not valid or cannot be opened, `check` is refused: it names that alone and exits 2, while `lint` names that and the rest and exits 1. What makes a claim be [in doubt or not checked](#when-a-claim-is-in-doubt) is below. It only informs: it changes no file. |
| `ctxdoc show [<capability>] [--json]` | Lists the capabilities with their claim counts, or prints one with its active claims, the code and tests each one is tied to, and what counts of that code: the signature, the whole piece or the whole file. It compares each claim as `check` does: the status is the one of now, with a line for each reason of the doubt, for each piece of code that cannot be read or compared, and for each test that has to be reviewed. Next to the status it says `not tied` when the claim is tied to no code, unless it is a purpose, which says what the capability is for. That only informs: a rule that has only tests is shown so too, and `check` does not name it. With `--json`, `status` is `in-doubt` or `not-checked`, and `why` has the reasons: `records`, `letGo`, `code` and `tests`. `letGo` is there only when a tie was let go of and that left the claim in doubt, and `whatToDo` when there is something to do that the reasons do not say. In `code`, each reason has `inDoubt`, which is `false` when that code cannot be read or compared. A claim that is shown as `not tied` has `notTied`, which is `true`, and the others do not have that key. Without a git repository the code is not looked at: every claim tied to code is not checked, the others are shown as they were, and a line says why; with `--json`, that line goes to the error output. When there are retired claims, it gives their count and the command to list them (`retiredCount` and `retiredCommand` in JSON). Notes follow the claims, newest first, with their local day, author and reason (or `Reason unknown`). With `--json`, notes appear only when present and include the author’s type. |
| `ctxdoc note change <capability> --text <t> (--why <t> \| --why-unknown) [--agent <name>]` | Records what changed and why, without changing claims or asking for an answer. Use one line for each text; both together may have up to 2,000 characters. Leave out e-mails and text that looks like one, such as `react@19`. With no agent name, it uses your author name unless it can tell an agent started it. In that case give `--agent <name>`, or `--agent unknown` if nobody knows it. Agent notes are marked `not validated`. It needs an existing capability but no source or git commit. Exits 2 without saving when it refuses the note. |
| `ctxdoc note decision <capability> --text <t> (--why <t> \| --why-unknown) [--alternative <t>]... [--replaces <id>] [--agent <name>]` | Records what was decided and why, under the same rules as `note change`. Give one `--alternative` per discarded option, in the order you want to read them in `show`. Leave it out if nothing was discarded. The decision, reason and discarded options may have up to 2,000 characters together. Leave e-mails and text that looks like one out of the discarded options, too. To replace a noted decision, give its id from `journal --decisions` once with `--replaces`. A missing id or one that does not name a noted decision exits 2 and saves nothing. |
| `ctxdoc note reason <id> --why <t> [--agent <name>]` | Adds a missing reason to a change or decision. Use the id on the first line of the note. Give the reason on one line, up to 2,000 characters, with no e-mail or text that looks like one. The same author rules apply as for `note change`. It exits 2 and saves nothing if the id is not of a noted change or decision, the note already has a reason, or the new reason is refused. |
| `ctxdoc note no-effect --text <t> [--agent <name>]` | Records what was done when a change does not affect users, without a capability or a reason. Give the text on one line, up to 2,000 characters, with no e-mail or text that looks like one. The same author rules apply as for `note change`. |
| `ctxdoc journal` | Reads all change and decision notes, newest first, with their local day, capability and author. The capability line shows the title and id, or just the id if the title cannot be read. Changes no file. If a record cannot be read or a note's capability is missing or unreadable, it prints the notes it could read, names the problem and exits 1. Leaves out changes noted as having no effect on users; if there is nothing else, it tells you how to read them. |
| `ctxdoc journal --decisions` | Shows only noted decisions, not claims of kind `decision`. Uses the same order and reports the same problems as `journal`. If there are no noted decisions and no problems, it tells you how to note one and exits 0. |
| `ctxdoc journal --no-effect` | Shows only changes noted as having no effect on users, newest first, with their local day and author. If a record cannot be read, it prints the lines it could read, names the problem and exits 1. Cannot be used with a capability or with `--decisions`. |
| `ctxdoc journal <capability> [--decisions]` | Reads the same journal for one capability. Copy the id from the capability line, and add `--decisions` to see just its decisions. If nothing matches and there are no problems, it tells you how to add a note. An invalid id or more than one id exits 2 without reading records. If a capability has neither a file nor readable notes, the journal lists the available ids and exits 2 if all records could be read, or 1 if any could not. If the capabilities folder cannot be read, it reports that problem without saying the capability is missing. When reading notes, the journal reports unreadable records but not problems with other capabilities. If the requested capability file cannot be read, or is missing but has notes, the journal shows the notes it could read and exits 1. |
| `ctxdoc show --file <path> [--json]` | Prints the active claims that depend on a file, under their capability, each with the pieces of that file it is tied to: code, with what counts of it, and tests. A claim is in doubt or not checked here too when what changed, or what cannot be read, is in another of its files, and the line that says why names it. `<path>` is written as in `link`; one that is not a file of the repository is refused. When no claim depends on the file it says so and exits 0. With `--json`, the capabilities have the shape of `show <capability> --json`, with only those claims and pieces. Notes are not included. |
| `ctxdoc render [<capability>]` | Writes the product and technical views to `views/`, with what `show` says of each active claim at that moment: its status, with `not tied` next to it when that is so, and under it the same lines that say why. When the code changes later, the views stay as they are until the next `render`. Without a git repository every claim tied to code is written as not checked, and both the command and the views say that the code was not looked at. |
| `ctxdoc lint [--json]` | Checks every file of the store. Prints `<file>: <problem>` lines; a YAML syntax error also names its line. A file with problems does not stop the checks across the other files, and each line says what to do. For a claim in doubt, `lint`, which does not read the code, sends to `ctxdoc check` for what to do about it, when `check` has something to say. It sends there too for [a tie that is not there](#a-tie-that-is-not-there) and, when a yes to `confirm` or `reaffirm` can store that it is lost, for [a record about a claim](#a-record-about-a-claim-that-is-not-there). It also says what is missing ([ADR-0024](docs/adr/0024-who-resolves-a-claim.md)): a claim that a change record brought and is in no capability; a change record that a claim or its ties need; a claim whose text, status, kind, audience, alternatives, sources or ties are not the ones of its records, or that has another author or date in who wrote it, or another person or date in its confirmation; [a tie that is not there](#a-tie-that-is-not-there); an answer from somebody whom no record ever added to the list of who can answer; the last records of that list, when they do not say the same or one is not what its change left; [a record of the list that is not there](#a-record-of-the-list-that-is-not-there); and a tie that is there twice. A deleted record that nothing names or needs is not seen, and the last one of the list can be one of those. For each file that stops the commands that store a name, an owner or an answer, it says what to do and, when it can, prints [the commands of git](#when-a-change-record-is-spoiled); with `--json` it gives only the problems. Differences of retired claims are notes (`note: true` in JSON), except when no record that counts says who retired it. Exits 1 on an error, not on notes alone. |

Every command but `init` finds the store through `--store <dir>`, then the `CONTEXTDOC_STORE` variable, then the nearest `.contextdoc/` in the current directory or above it. If that search finds the store of another Git worktree of the same repository, or Git cannot tell, commands that write to the store (including `render`) exit 2 without saving. Commands that only read continue and warn on standard error; their output and exit code stay the same. To use the store on purpose, name it with `--store` or `CONTEXTDOC_STORE`. When that `.contextdoc` is a broken link, a file or a folder that you have no permission to read or enter, every command, `init` too, exits 2 and names it: the store of a folder above is never used in its place. The author of a claim or a link is `git config user.name`, or `CONTEXTDOC_ACTOR_NAME` when it is set. Of the author, only that name is stored; when it holds an e-mail, both commands exit 2, write nothing and ask for a name and surname. Who confirms or reaffirms a claim, retires a claim, lets go of a tie, or starts or changes the list, is always `git config user.name`, and `CONTEXTDOC_ACTOR_NAME` does not count there: when git has no name, or it holds an e-mail or a control character, `confirm`, `reaffirm`, `correct`, `retire`, `unlink`, `people start`, `people add` and `people remove` are refused, and `init` makes the store with no list. A store written by an earlier version may also have the e-mail of an author in the field `email`: it is still read and stays as it is, and `show --json` leaves that field out. When git cannot be read, `claim add`, `link`, `confirm`, `reaffirm`, `correct`, `unlink`, `check` and `show --file` exit 2 and say why and what to do next: not a git repository, git not found or not working, or git's own words. `retire`, `people start`, `people add` and `people remove` need git only for your name, and work outside a repository. Only `claim add` needs a commit: it exits 2 too when the repository has none yet. Something in `capabilities/` that looks like a capability and is not a plain file called `<id>.yaml`, such as a symbolic link, a folder or a file ending in `.yml`, is never left out in silence: every command that reads or writes capabilities names it, exits 2 and writes nothing, but for `check` and `lint`, which name it, go on with the rest and exit 1. All of them exit 2 when `capabilities/` is a symbolic link that leads nowhere or to something that is not a folder; a project with no `capabilities/` yet is a new one, and `check` exits 0. A change record in a file with another name, such as one ending in `.yml`, counts all the same: `check` and `lint` say the name it must have, or that the file with that name is there too and is the one that counts. When two or more files, records or capabilities, would take the same name, each one is named with the others. Those of the same record or capability are to be compared, to keep one with everything that any of them has: the claims, and of each one its ties to code and to tests; the claims of all of them are checked. When another record or capability has the name, the line says so, and to give that one its own name first; when their names go round, one of them goes aside first, with a name that no file has. A change record that is empty, cannot be opened or is not valid is named too, with what to do, and until it is mended no command stores a name, an owner or an answer: `claim add`, `link`, `capability add` with `--owner`, `confirm`, `reaffirm`, `correct`, `retire`, `unlink`, `people start`, `people add` and `people remove` exit 2. A claim that needs that record is [in doubt](#when-a-claim-is-in-doubt) until it is mended. `check`, `lint`, `show`, `people` and the commands that write exit 2 when `changes/` itself is such a link. When it is a file, or a folder that you have no permission to read, `check`, `lint`, `show`, `render` and `people` exit 2 too, say which of the two it is and how to mend it, and write no view. `check` and `lint` also exit 2 when `views/` is a file or a symbolic link that leads nowhere. While `capabilities/`, `changes/` or `views/` is a file, every command that writes in the store exits 2, says the same and saves nothing; `confirm`, `reaffirm`, `correct`, `retire`, `unlink`, `people start`, `people add` and `people remove` say it before they ask. When there is no permission to write in the store or in one of those folders, they exit 2 and name the folder. If `confirm`, `reaffirm`, `correct`, `retire`, `unlink` or `link` had already saved its change record, it also says that the claim did not change, and to run it again. A capability or a change record that is not UTF-8 is one that cannot be read, and no command writes it again. What Emacs and macOS put beside a file, called `.#<name>` and `._<name>`, is left aside, and in `capabilities/` so is anything else that starts with a dot: no id does. Nothing is repaired or renamed for you. Exit codes: 0 done, 1 problems found, 2 bad usage or a store that cannot be read or written, 70 an unexpected error, which is a bug in ContextDoc and is printed as one, 130 when you press Ctrl-C while the command writes, waits for another one to end or asks you, 143 when another program stops it then (SIGTERM), and 129 when its terminal is closed then (SIGHUP). `ctxdoc --help` and `ctxdoc <command> --help` describe every option.

Notes show their id in `note`, `show` and `journal`. A change noted as having no effect on users shows its id only when it is saved and in `journal --no-effect`. A later reason is saved separately: the note keeps its day and place in the journal. Both `show` and `journal` give the reason with its author and local day, and mark an agent as not validated. If two branches each added a reason, both are shown, oldest first. In `show <capability> --json`, later reasons are in the note’s `reasons` array; it is absent when there are none. Each entry has `id`, `actor`, `recordedAt` and `why`.

All `note` commands wait their turn with the other commands that write to the store. If two commands try to add a reason to the same note, only one saves it.

Update older copies of ContextDoc before using a store with a later reason. A version that reads notes but not later reasons makes `lint` and `check` exit 1 and tell you to update ContextDoc and leave the file alone. Its `journal` prints the notes it can read, names the file and exits 1. Its `show` exits 0 without the later reason. While that file is present, commands that store a name, owner or answer, including `note` and `claim add`, exit 2 without saving.

A replacement does not edit the earlier decision. In `show` and `journal`, the earlier decision keeps its date, text and reason and lists its replacements by id, oldest first. The new decision gives the id it replaces, even if the earlier note was deleted by hand. A missing earlier note does not make `lint` or `check` fail. In `show <capability> --json`, `replaces` is the earlier id on the new note and `replacedBy` is an array of replacement ids on the earlier note. These fields are absent on notes with no link in that direction.

Update older copies of ContextDoc before using a store with a replacement, including copies that can read later reasons but do not know `replaces`. Their `lint` and `check` exit 1 and tell you to update ContextDoc. Their `journal` prints the notes it can read, names the file and exits 1. Their `show` leaves out the replacement note and does not mark the earlier one as replaced. While the file is present, commands that store a name, owner or answer exit 2 without saving. None of these commands edits the unreadable file.

Update older copies of ContextDoc before using a store with a change noted as having no effect on users. Their `lint` and `check` exit 1 and tell you to update ContextDoc. Their `journal` prints the notes it can read, names the file and exits 1. While the file is present, commands that store a name, owner or answer exit 2 without saving.

### Retire a claim

When the application no longer does what a claim says, a person on the list can run:

```sh
ctxdoc retire <claim> --reason 'why it no longer applies'
```

The question shows the claim and the state of each tie, without showing the code. Read the text, status and reason before answering. Retirement cannot be undone. If it was a mistake, write a new claim.

You can retire a claim that nobody confirmed, one in doubt, or one whose code or tests are gone or cannot be read. You cannot retire a proposal or a claim that is already retired. The terminal, name, reason and exit-code rules are the same as for `unlink`. If what the question showed changes, a yes saves nothing. A second code edit does not stop a yes when that code was already shown as changed.

The claim stays in its capability file. `show` and `show --file` leave it out of the active claims. The views leave it out the next time `ctxdoc render` runs. `check` skips its code and tests. The commands that would change the retired claim refuse it. Use `ctxdoc show <capability> --retired` to see the id, text, author of the retirement, date and reason. If the text changed after retirement, the listing gives both versions. Add `--json` for JSON.

If a join leaves a retirement record but keeps the active side of the claim, `check` and `lint` name the record. Run the retirement command they give only if somebody meant to retire the claim. If the stored status says retired but no record that counts says who retired it, the claim is shown in doubt. It stays out of the retired count and list. The commands that would change it still refuse it; follow the repair instruction from `lint`. Update older copies of ContextDoc before writing a retirement record.

### Let Claude Code keep the journal

Claude Code can use a rule to read what was decided before editing and to note changes and decisions without being asked. There is no rule for other agents yet.

1. **Keep a clone just for running ContextDoc.** Set `CONTEXTDOC_SOURCE` to the absolute path of a local ContextDoc clone, and `CONTEXTDOC_COMMIT` to an accepted commit that includes [the rule](agents/claude-code/contextdoc.md). Do not develop in this copy: a build would change the tool your agent runs.

   ```sh
   git clone "$CONTEXTDOC_SOURCE" "$HOME/contextdoc-use"
   git -C "$HOME/contextdoc-use" switch --detach "$CONTEXTDOC_COMMIT"
   pnpm --dir "$HOME/contextdoc-use" install --frozen-lockfile
   pnpm --dir "$HOME/contextdoc-use" build
   ```

2. **Put the launcher on your path.** These commands write it to `~/.local/bin` with the absolute paths of Node.js and the built CLI. Keep that folder on the `PATH` Claude Code inherits when it starts.

   ```sh
   mkdir -p "$HOME/.local/bin"
   printf '#!/bin/sh\nexec "%s" "%s/packages/cli/dist/bin.js" "$@"\n' \
     "$(node -p process.execPath)" "$HOME/contextdoc-use" > "$HOME/.local/bin/ctxdoc"
   chmod +x "$HOME/.local/bin/ctxdoc"
   export PATH="$HOME/.local/bin:$PATH"
   ```

3. **Set up the project where Claude Code works.** Start at the root of that Git project with a clean working tree. Check that Git does not ignore `.claude/rules/contextdoc.md`. Run `ctxdoc init` by itself if the project does not have a store. Add the parts your application has; here is one example. Copy the rule and commit it with the store.

   ```sh
   ctxdoc capability add delivery --title 'Delivery' --summary 'How orders arrive.'
   mkdir -p .claude/rules
   cp "$HOME/contextdoc-use/agents/claude-code/contextdoc.md" .claude/rules/contextdoc.md
   git add .contextdoc/ .claude/rules/contextdoc.md
   git commit -m 'docs: set up the project journal'
   ```

Make worktrees from a commit that already contains `.contextdoc/`. If a worktree inside the project was made from an older commit without a store, ContextDoc refuses to save notes in the parent worktree’s store unless you name it explicitly.

Claude Code may ask before running a command. You can choose to allow these four commands in that project: `Bash(ctxdoc show *)`, `Bash(ctxdoc journal *)`, `Bash(ctxdoc note *)` and `Bash(ctxdoc capability add *)`. The rule does not grant those permissions.

The rule is guidance, not a check. ContextDoc does not detect notes Claude Code forgets to write. The note command refuses e-mail addresses; leaving out keys and other personal data depends on the agent following the rule.

### When a claim is in doubt

A claim is in doubt when at least one of these is so:

1. **Its code is not the same.** Some of it changed, is no longer there, or has its name on something else.
2. **Its change records show a problem.** For example, somebody changed its text by hand, [one of its ties is not there](#a-tie-that-is-not-there), or an answer left out of a join still puts the claim in doubt. The check names the tie and the answer. Reaffirm the claim if it is still true, or let go of the tie if the claim should not have it. Letting go alone leaves the claim in doubt.
3. **A change record that it needs is missing or cannot be read.** If nobody has answered about the claim, it needs the record that brought it. If somebody has, it needs the last answer and those before it, back to the last one that confirmed it, with `confirm`, `reaffirm` or `correct`. It also needs the record of a `link` when no other has that tie.
4. **It was answered by somebody that no change record ever added** to the list of [who can answer](#who-can-answer). Only its last answer and those before it, back to the one that confirmed the claim, count for this.
5. **A tie was let go of while the claim was in doubt,** or while the code of that tie could not be read or compared.

The first four are worked out each time and never written: when none of them is so any more, the claim is shown as it was before. The fifth is written in the claim, so [it stays](#let-go-of-a-tie) until a person [says that the claim is still true](#say-that-a-claim-is-still-true), [corrects its text](#correct-what-a-claim-says), or [retires the claim](#retire-a-claim).

**A correction was left behind.** For example, you put back a claim's file from before a correction, but the correction's change record is still there. `check` and `lint` name that record and fail. If a record between the correction and the earlier answer is missing, they may not be able to name the correction. Restore the corrected claim from git if that is the version you want. Otherwise, when the code is ready, use `reaffirm` to keep the current text or `correct` to replace it. The question shows what each lost correction said and who gave it. Letting go of a tie alone does not clear the warning.

When none of the five is so and some of its code cannot be read or compared, the claim is **not checked**: nobody knows whether that code is still the same. A test that changed, or that cannot be read or compared, is named, and by that alone it does not change the status of the claim. The reasons for all of this are in [ADR-0025](docs/adr/0025-a-doubt-is-worked-out.md).

**Who confirmed a claim** is also said when it is in doubt or not checked, but only while points 2, 3 and 4 are not so and the claim is as that person confirmed it. The last confirmation, reaffirmation or correction tells you who confirmed it. The name is still said after `link` adds a tie or `unlink` lets go of one. When it cannot be said, for example because the text was changed by hand, neither the name, nor the date, nor which of its tests were accepted is shown. `show --json` then leaves out `confirmedBy`, `confirmedAt` and `acceptedIn`. The files do not change.

### Say that a claim is still true

The code of a claim can change and the claim still be true, for example when the price is computed in another way and gives the same. Somebody who is on the list of [who can answer](#who-can-answer) can say so, in a terminal that no agent opened:

```sh
ctxdoc reaffirm <claim id> --reason "The total is the same sum, written in another order."
```

- **It shows before and now.** ContextDoc looks in git for a version that matches the fingerprint from the last `confirm`, `reaffirm` or `correct`, or from when the code was tied if nobody has confirmed it. Comments and layout were not compared with what was confirmed or first tied: they may have changed in any of the code that the question shows, also under "Before". When git has no matching version, the question says so and shows the code of now without marks.
- **Where a piece is shown before and now, a `*` marks each line that differs between the two, also in comments and layout.** In a terminal with colour, those lines have a different background in each version. Both versions are shown in full, and the mark stays on each part of a line that wraps. A line added is marked only in the code of now, and a line removed only in the code of before. If two marked lines would look the same, character codes such as `{U+0009}` for a tab and `{U+0020}` for a space can make the spacing difference visible. The marks do not decide whether the claim is in doubt.
- **In a terminal with colour, `confirm`, `reaffirm` and `correct` show code and tests on a dark background,** with colours for keywords, strings, numbers and comments. Set `NO_COLOR=1` to turn the colours off and keep the marks.
- **A yes confirms the claim as it is now,** with your name, the date and the reason, and takes it out of doubt, also a doubt that [letting go of a tie](#let-go-of-a-tie) left. A change record keeps the answer. If the code changes again, the claim is in doubt again.
- **It puts back the [ties that are not there](#a-tie-that-is-not-there),** and the question says which. A test that is gone, cannot be read or is written not to run is not accepted. Of those, `check` goes on naming each one that is gone, cannot be read, or has changed since it was linked or last accepted. One that is written not to run and has not changed since then is not named.
- **It is refused while some code of the claim is not there or cannot be read.** If the code is somewhere else now, `link` the claim to it and `unlink` it from where it was. If it cannot be read, mend its file or let go of that code. The refusal gives the commands. It does not look for where the code went.
- **A claim that is in doubt and is tied to no code** has to be tied to code first, so that there is something to compare it with. There is one exception. Look at the claim as the last answer about it left it, or as it was added if nobody has answered about it. If it had no code then and was not in doubt, it does not have to be tied.

It records what a person said. It does not prove that the claim is true, nor who answered.

### Correct what a claim says

When a claim needs different words, run this in the same kind of terminal as for `reaffirm`:

```sh
ctxdoc correct clm-00000002 --text "Six or more copies of the same title get 10% off that title." --reason "The discount starts at six."
```

The question shows the text before, the new text, and the reason. If the text in the claim file was edited by hand, it also shows that text. It shows the same code, tests and other changes as `reaffirm`. Only `y` or `yes` confirms the claim with the new text. The new answer records the text it replaced, and any earlier confirmation keeps its text and author.

The new text must have visible content on one line, with no control characters. Spaces at its ends are ignored: adding only spaces does not change the text. To keep the current text, use `confirm` for a claim shown as inferred, or `reaffirm` for one shown as confirmed or in doubt. The reason is required and must not contain anything that looks like an e-mail. As with `reaffirm`, a yes saves nothing if what was shown changes while the question is open.

### A tie that is not there

An active claim can lose a tie with nobody letting go of it. It happens when somebody takes its lines out of the file by hand, when two branches are joined and only one side is kept, or when a `link` is cut short. The claim is then in doubt. `check` names the claim, the tie and the change record that has it, and says how to go on. For a retired claim, a missing tie is only a note in `lint`. Unless it asks to put the claim back from git, there are three ways:

- **Say that the claim is still true,** with [`reaffirm`](#say-that-a-claim-is-still-true), which puts the tie back with the code of now. If it needs new text, [correct it](#correct-what-a-claim-says) instead; that puts the tie back too.
- **Put it back as that record has it,** with `link`. If the code or the test has changed since then, `link` refuses, because a new tie would hide that change: copy the lines of the tie by hand, from the record to the claim. For the code as it is now, use `reaffirm`, or let go of the tie, `link` it again and, if the claim is in doubt and still true, `reaffirm`. `link` also refuses, and says why, when you ask for another part of the code to count or give the test another strength. If, with the tie back, `check` asks for the status of the claim too, put it back by hand. If `link` finds nothing there, the code or the test was removed, renamed or moved: let go of the old tie and, unless it was removed, `link` the claim to the new one.
- **Let go of it,** with [`unlink`](#let-go-of-a-tie), when the claim should not be tied to it.

**Whether a yes would work now.** `check`, `show` and the views say that a yes to `reaffirm` puts the tie back only while `reaffirm` can be done. While it cannot, for example because other code of the claim is not there, they say so, and what to do with the claim says what comes first. `lint` never says that a yes puts it back, because it does not read the code: it sends to `check`. So do `show` and the views when there is no git repository.

**An `unlink` that was left out of a join does not remove a tie.** If the kept claim still has the tie, `check` names the tie and the answer when the answer still puts the claim in doubt. Reaffirm the claim with that tie to clear the warning. If the answer left no doubt, you can run `unlink` again to let go of the tie. If the kept claim lacks a tie that its other records require, `check` names the missing tie and the answer that let it go.

**When `check` may not name the tie.** While any change record cannot be read, `check` names that record, and until you mend it a claim that has lost a tie may not be named, nor shown in doubt. While the record of an answer about the claim is missing, `check` names that record and may not name the tie, and `link` refuses to tie the claim again to code or a test that has changed since another of its records had it. `reaffirm` then puts back every tie that the claim lacks, also one that only a `link` has, and shows them. Once an answer says that the record is lost, `check` and `lint` name a tie that a `link` or `claim add` has and the claim lacks, and `link` still takes no new value for it: `unlink` lets go of it. A tie that only an older answer had may not be named even then. And one case is not seen: a tie that was let go of, made again with `link`, and lost before the next answer about the claim, also when that `link` was cut short. If `show` does not have the tie, run that `link` again.

### Let go of a tie

A claim can be tied to code that has nothing to do with it. If the rule of a discount is also tied to the function that sends an e-mail, each change in that function puts the rule in doubt. Somebody who is on the list of [who can answer](#who-can-answer) can let go of that tie, in a terminal that no agent opened:

```sh
ctxdoc unlink <claim id> src/notification.ts#notifyCustomer --reason "The discount has nothing to do with the e-mail."
```

- **It confirms nothing.** A claim that was confirmed stays so, with the name and the date of who confirmed it, and one that nobody has confirmed stays unconfirmed.
- **It clears no doubt.** If the discount was in doubt because that function changed, it stays in doubt after letting go of it, also if the function goes back to what it was. So does a claim that lets go of [a tie that is not there](#a-tie-that-is-not-there). [`reaffirm`](#say-that-a-claim-is-still-true) takes it out of that doubt if it is still true. If the text needs to change, use [`correct`](#correct-what-a-claim-says).
- **It takes the rest of the claim as it is,** also a text, or the value or the strength of a tie, that somebody had changed by hand. `check` does not ask to put the old one back any more. You can still put it back by hand, and the claim stays in doubt all the same. If what the tie leads to was changed, the old one is [a tie that is not there](#a-tie-that-is-not-there), and `check` names it.
- **What is let go of does not count any more,** nor does a change already made in another branch. If the claim stays tied to something that has that code inside, such as its whole file, a change there still counts, and the question says so.
- **While some code of the claim cannot be read or compared,** only that code can be let go of, and the claim is left in doubt, because nobody can tell whether it had changed. `check` says which code it is and why. To let go of anything else, first mend its file or, if `check` says so, update ContextDoc.
- **With no code left,** no change in the code puts the claim in doubt any more. The question says that too.
- **A change record keeps** what was let go of, why, your name and the date.

### Who can answer

Each project has one list of who can answer for its claims. It is kept in the change records of the store. Only with a name that is on it is a claim confirmed, reaffirmed, corrected or retired, or a tie let go of. `ctxdoc people` shows it.

**The list avoids slips and shortcuts. It does not prove who answered:**

- Being on it is a name in git. Whoever has that name in `git config user.name` can answer.
- When its records are missing, anybody can start it again. So look at every change in them in the pull request: they are the files of `changes/` with `op: people`.
- The names go into git with the store. After somebody leaves the list, their name stays in the files of `changes/` and in the history of git.

**To change the list,** somebody who is on it runs one of these in a terminal that no agent opened, answers `y`, and adds the file that the command names to a commit:

```sh
ctxdoc people add "Marta Example"
ctxdoc people remove "Marta Example"
```

- Write the name as that person has it in `git config user.name`.
- What somebody confirmed stays confirmed after they leave the list.
- A change does not count on another computer until its file gets there through git. That is so for a removal too: until then, whoever was taken out can go on answering there, and what they answer counts.

**When two branches that changed the list are joined,** only whoever is in the last records of both can answer. If those records do not say the same, `check` and `lint` fail and name who is not in both. What to do depends on who is left:

- **Somebody is in both:** one of them changes the list, and any change settles it. Whoever is in only one of the two stays out, unless `people add` names them. So, to keep them all, name all of them in the same `people add`. Look first at whether one of the branches took somebody out: naming them puts them back. The question says who stays out, and who of those that come in had been taken out, or left out, before.
- **Nobody is in both:** one of those that `check` names runs `ctxdoc people start` again. The list is then that person alone, and they can add the others. What the others had answered still counts.

**When you change your name in git,** you are not on the list with the new one. To go on, in this order:

1. Put the old name back, with `git config user.name`.
2. Add the new one, with `ctxdoc people add`, answer `y`, and add the file that it names to a commit.
3. Set the new name again, with `git config user.name`.

`ctxdoc people` gives you these steps, with your new name written in them when it can go in a command. When nobody is in all the last records of the list, there is one step more, to start it again. When there is no list, a record has to be mended first, or your new name is in only some of the last records, it says what to do instead. The old name stays on the list until somebody takes it out, and what you confirmed with it stays confirmed.

**A store from before the list** is read as always, and none of its files changes. But nobody is on its list, so:

1. Every claim that somebody confirmed is shown as in doubt, `check` and `lint` fail and name who answered, and `confirm`, `reaffirm`, `correct`, `unlink` and `retire` are refused.
2. One person runs `ctxdoc people start` in a terminal that no agent opened, answers `y`, and adds the file that it names to a commit. The best one is whoever confirmed the most claims, with the same name in git as then: those claims are shown as confirmed again, with their date, and nobody has to answer twice.
3. What other people confirmed stays in doubt, and `check` goes on failing for it, until they are added to the list. Whoever started it adds them with `ctxdoc people add`, each one with the name that they had in git then. Their claims are shown as confirmed again too. Somebody who should not answer any more can be taken out after that, and what they confirmed stays confirmed.

### A record of the list that is not there

When a record of the list is not there and another one comes after it, `check` and `lint` fail and name it. Until it is back, or a change of the list stores that it is lost, look well at who can answer: the records before it count again as last ones.

1. **Look for it first.** Run the change of the list that you want or, to leave it as it is, `ctxdoc people add` with a name that is already on it. When nobody can answer, one of those that `check` names runs `ctxdoc people start` in its place. The question names the record, and says how to look for it in git and put it back. Press Enter, which saves nothing, and do it.
2. **If nobody has it,** run the same command again and answer `y`. In `ctxdoc people add`, name too whoever would stay out and has to stay on the list. The change stores that the record is lost, and `check` and `lint` do not name it any more.

If the file comes back after that, there is nothing to do, unless another record of the list is missing too. Then `check` can fail again, and one more change of the list settles it.

### A record about a claim that is not there

When a change record that says something about an active claim is not there, `check` and `lint` fail and name it, and the claim is in doubt if nobody can tell without it how it was. A missing record that concerns only a retired claim is a note in `lint`, unless it is needed to tell who retired it.

1. **Look for it first,** and put it back, for example from git but not over another file. The question of `reaffirm` or of `confirm`, whichever of the two the claim takes, names the record too, and says how. Press Enter, which saves nothing, and do it.
2. **If nobody has it** and the claim is still true, answer `y` to that question. It says that a yes stores that the record is lost, and then `check` and `lint` do not name it any more. Which of the two commands it is depends on the claim:
   - **`confirm`,** for a claim that nobody has confirmed yet and is not in doubt. For example, somebody let go of one of its ties with `unlink`, which left no doubt, and then the record of its `claim add` is lost. `reaffirm` refuses this claim with no question. `check` names `confirm`, and `lint`, which does not read the code, sends to `check`.
   - **`reaffirm`,** for a claim that is confirmed or in doubt. `confirm` refuses it. A claim that nobody has answered about is in doubt as soon as the record of its `claim add` is lost, so it takes this one.

   `check` names the command. While a change record has to be mended or nobody can answer, it says that this comes first, and names neither of the two: run `check` again after that. While some code of the claim is not there or cannot be read, it says that this comes first too. For a claim that nothing else puts in doubt, it names neither of the two until then, because which of them takes it depends on how the code comes back: run `check` again.

What only that record had cannot be checked again. For example, after the record that brought a claim is stored as lost, a kind changed by hand is not seen.

### When a change record is spoiled

A change record that is empty, cannot be opened or is not valid stops every command that stores a name, an owner or an answer, because it may be the one that says who is on the list. So does the last record of the list when it does not have the list that its change left. Not every change by hand is seen: not one that also changes who was added, nor the same name put in every record. `check`, `lint` and the command that was refused name the file and say what to do with it. `show`, `render` and `people` still run.

| What git has of the file | What it says to do |
|---|---|
| Versions of it, in the history of the current commit or in any other place: another branch, a tag, a stash, a commit that was undone, or the other side of a merge that is not finished | Prints three commands. The first shows all those versions, from the newest, each one with its id. The second prints one of them whole, and the third puts it back: in both, write the id of the version in place of `PUT_THE_ID_HERE`. With nothing written there, or with an id that is not of a version of that record, the third changes nothing and says why. The first id can be the one of the spoiled version itself: then what the second prints is empty, or is what the file has now. For when none is good, it also prints the command of the last row. |
| A version that was only added with `git add`, and is not what the file has now | The same, with a command that gives its id, because it is in no commit. |
| Only a part of the history, as in a clone with `--depth` | Prints the command that brings the rest. With no remote to bring it from, the good version has to be looked for in another copy of the repository. |
| No other version of it, in any of those places | Says so, and where it looked. Prints a command that looks for that record in everything that git keeps, and gives the id of each version that it finds, with the two commands that print one and put it back. Git can still keep one that nothing names any more: one that was added and then written over, that only `git fetch` brought, or that was in a stash that was dropped. If the command prints an error, as when git is damaged, it has not looked in everything: do not take the file out of the store until `git fsck` ends well and you have run the command again. Only if none is good, it says to take the file out of the store or, when somebody can have changed it by hand, to undo that change. |
| Nothing, because the store is in no git repository | Says so, and the same about taking it out, with no command. |

No command deletes a file, and the one that looks in everything only reads. It writes only over the file that it names. When the file that somebody changed can be one of those that this one comes after, it names them in words, with no command.

When a newer version of ContextDoc wrote the file, it says to update the tool, and to leave the file as it is. The commands are written for `bash` and `zsh`: another shell can read their quotes in another way. For a file or a folder with an unusual name, it says in words what it cannot give as a command.

**Look at a version before you put it back.** You choose it: ContextDoc does not say which one is good. [A correction was left behind](#when-a-claim-is-in-doubt) explains which earlier versions put a claim in doubt. What git does not have cannot come back, such as a correction that was lost before `git add` and has no change record, or one that nothing named and that git has already cleaned up.

### Texts

A text is one line, and it is shown as what it is.

| Text | What happens |
|---|---|
| Accents, quotes, and the letters of any alphabet | Stored and shown as they are. |
| Invisible characters, those that change the direction of reading, and those with no meaning of their own, also those inside some emoji and some words, such as in Persian | Stored as they are, because some languages need them, and shown marked with their code: `{U+200B}`. |
| Line breaks and control characters, a tab included | Accepted in no new text: a claim, its sources and its alternatives, a title, a summary, an owner, a path, the name of an author, the target of a tie, or the reason to let go of one or to reaffirm, correct or retire a claim. The command exits 2, says the field and the character where the first one is, and writes nothing. |

A store that already has any of them is read, and stays as it is. Every command, every message and every view shows each text on one line with those characters marked, and `--json` gives the same data with them written as `\uXXXX`. In the views, which are read as Markdown, the marks of Markdown in a text are written so that they are read as text.

In a terminal, a line that does not fit goes on below, six spaces in, so that no text looks like a line of the tool. With a pipe, a file or `--json`, nothing is cut.

### Several commands at once

Several people or agents can write in one store at the same time, in the same folder. `init`, `capability add`, `claim add`, `link` and `render` make their whole change with no other command in between, so none loses what another one saved. `confirm`, `reaffirm`, `correct`, `unlink`, `retire`, `people start`, `people add` and `people remove`, and the question of `init`, do the same when you answer yes: while they ask, others can write. When two people start or change the list at once, one change is saved and the other person is told that nothing was saved and to start again. Commands that only read never wait.

| What happens | What the command does |
|---|---|
| Another command is writing | Waits for it, up to 10 seconds. |
| The other one does not end in that time | Exits 2, and says that nothing was saved, that you can run it again, and which folder is in the way: `.lock` in the store, with the process that made it and when. |
| Others write one after another during all that time | Exits 2, and says that the store was in use, that nothing was saved and that you can run it again. |
| A command was cut short while it wrote, and left `.lock` there | The next one that writes says the same. Make sure that no other `ctxdoc` is running and delete that folder. Then run `check`. It names a claim that was saved by half, and says what to do. `check` may name nothing when that command was a `link`, a `confirm`, a `reaffirm` or an `unlink`: if `show` does not have the change, run that command again. If a `correct` or a `retire` was saved by half, `check` names its record. Follow the retirement advice only if a person meant to retire the claim. If a `link` is refused, the way on is in [A tie that is not there](#a-tie-that-is-not-there). ContextDoc never deletes a lock that it did not make. |
| Something else is in the place of `.lock`, such as a file or a symbolic link | Exits 2, says what it is, and touches neither it nor what a link leads to. |
| You press Ctrl-C, another program stops it or its terminal is closed | While it writes, it ends its change and lets go of the store. While it waits for another one, it stops with nothing saved. It exits 130, 143 or 129. |

`.lock` holds only empty folders, so git does not see it and nothing has to be ignored. Changes made in two branches are joined by git, and not by this.

### How often `check` is right

Measured on 43 small changes of the [sample app](fixtures/sample-app/README.md), made one at a time. On 2026-12-26:

| | Figure | Target |
|---|---|---|
| Changes of what the code does that `check` detects | 20 of 23, 87.0% | at least 95% |
| Other changes that `check` warns of all the same | 10 of 20, 50.0% | at most 5% |

- **Neither target is reached yet.** The three changes that are missed are in code that the claim is not tied to.
- `check` stays quiet with comments, layout, and pieces that change places or are added. It warns of the ten that write the code in another way with the same result: another local name, the same sum in other words, a function that goes to another file.
- Half of the second list is of that hard kind on purpose, so the figure is of this list, and not of the changes of a normal week.

A change of what the code does is detected when `check` names the claim that has to be looked at again, and not only another one. CI shows both figures and the whole list on every pull request, which fails when a change that was detected is not any more. To see them here: `pnpm build`, then `pnpm check-accuracy`. The changes are in [`scripts/check-accuracy-cases.js`](scripts/check-accuracy-cases.js).

## Repository layout

| Path | Contents |
|---|---|
| `packages/core` | `@contextdoc/core`: model, routing, check and policy. Does no I/O. |
| `packages/store-fs` | `@contextdoc/store-fs`: the store kept in a directory. |
| `packages/anchors` | `@contextdoc/anchors`: finds a symbol or a test in the code and takes its fingerprint, with one reader for each language. |
| `packages/cli` | `contextdoc`: the `ctxdoc` command line. |
| `fixtures/sample-app` | A small book-order library used as a test bench. |
| `fixtures/sample-store` | A store for the whole sample app, written by the commands: three capabilities with three rules each, tied to their code and, all but one, to their tests. A test rewrites it and compares the bytes, and CI runs `check` on it; after changing the commands, or the code or the tests of the sample app, regenerate it with `pnpm build` and `pnpm sample-store`. |
| `scripts/` | `sample-store.js` writes the sample store; `check-accuracy.js` measures how often `check` is right, with the changes of `check-accuracy-cases.js`; `demo.sh` is the demo CI runs after the build. |
| `docs/` | Architecture and decision records. |

## License

ContextDoc is source available under the [Functional Source License, Version 1.1, MIT Future License](LICENSE) (FSL-1.1-MIT).

- The code is public. Anyone may use, copy and change it, also inside a company, for anything except offering a product or service that competes with ContextDoc.
- Each version becomes available under the MIT license two years after it is released.
- Commits published before this license was adopted, on 2026-12-18, were published under MIT and remain available under it.

The full terms are in [`LICENSE`](LICENSE). The reasons are in [ADR-0018](docs/adr/0018-fsl-license.md).
