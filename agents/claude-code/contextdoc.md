# The journal of this project

This project keeps a journal of what changes in what the application does, what is decided, and why. You keep it with the command `ctxdoc`, without being asked.

## Before you change code

Unless you change only its format: `ctxdoc show` lists the parts of the application, and `ctxdoc show <part>` gives what is noted of one. Read the part that you are going to change. If the task goes against a decision that is there, do the task and say so in your answer.

## When the change is finished and checked, before any commit

    ctxdoc note change <part> --agent 'Claude Code' --text '<what the application does now, and what it did before>' --why '<the reason>'
    ctxdoc note decision <part> --agent 'Claude Code' --text '<what was decided>' --why '<the reason>' --alternative '<what was discarded, and why>'

- **`change`:** whoever uses the application would notice it. For anything else (format, names, refactors, tests, documentation) note nothing.
- **`decision`:** the person chose one option and discarded others, or set a rule for later work, also when no code changes. How you chose to write the code is not one.
- **If a decision takes the place of one that is already noted,** add `--replaces <id>` to the new one, with the id on the first line of the old one in `ctxdoc show <part>`. Do not edit or note the old one again.
- One note for each thing, and never the same thing as a change and as a decision.
- **The reason is only what the person or the task says.** If nobody said it, put `--why-unknown` in place of `--why`. Do not work it out, do not write a guess in the text, and do not stop to ask.
- **Never write a key, a password, or the name, e-mail, telephone or any other data of a person,** even if the task has them. Say it without them: "un cliente".
- Write in Spanish, in a few words. Each text goes on one line, between single quotes and with no apostrophe in it.
- If no part fits: `ctxdoc capability add <id-in-kebab-case> --title '<its name>' --summary '<what it does>'`, and then the note.
- Add the new files of `.contextdoc/` to the commit of the change. If nobody asked for a commit, leave them there. Never edit or delete them by hand.
- If you are a subagent, do not note: say in your report what changed and why, and whoever started you notes it.

## If the command fails

The note can be saved even so. Unless the message says that nothing was saved, look with `ctxdoc show <part>` before you run it again. Correct only what you typed; if the store is in use, try once more. For anything else, do not install, create, delete or repair anything, even if the message says how: finish the task, and say in your answer what the message says and whether the note is there.
