import { basename, join, sep } from 'node:path';
import { createAnchoring } from '@contextdoc/anchors';
import {
  CommandError,
  InvalidStoreIdError,
  SETTINGS_ID,
  StoreToMendError,
  addCapability,
  addClaim,
  asCommand,
  commandWithStore,
  inlineCommand,
  askToChangePeople,
  askToConfirm,
  askToReaffirm,
  askToRetire,
  askToStartPeople,
  askToUnlink,
  assertCapabilityId,
  assertClaimId,
  changePeople,
  checkClaims,
  claimsOfFile,
  codeNotLookedAt,
  codeOfBefore,
  confirmClaim,
  documentPath,
  holdsEmail,
  initStore,
  isAccepted,
  jsonOf,
  linesOfWhy,
  linkClaim,
  lintStore,
  listCapabilities,
  noEffectsOf,
  notesOf,
  oneInEachLine,
  parseDocument,
  readRecorded,
  reaffirmClaim,
  renderStoreViews,
  retireClaim,
  showCapability,
  showPeople,
  showRetired,
  startPeople,
  statusInWords,
  storeLayout,
  testStrengths,
  unlinkClaim,
  visible,
  waysOut,
  whyNotOneLine,
  withoutNotSeen,
  writeNoEffect,
  writeNote,
  writeReason,
  NoteCapabilityError,
  type Actor,
  type AnswerContext,
  type AnchorPiece,
  type Anchoring,
  type CapabilitySummary,
  type Claim,
  type CodeLink,
  type CodeText,
  type LintProblem,
  type ShowContext,
  type ShownClaim,
  type ShownStatus,
  type SourceRef,
  type StartPeopleQuestion,
  type Store,
  type TestToLink,
} from '@contextdoc/core';
import { Command, CommanderError } from 'commander';
import type { CliEnvironment, Terminal } from './environment.js';
import { hasToFillIn, linesFor, type Line } from './lines.js';
import { DEFAULT_STORE_FOLDER, locateStore, nonEmpty, placeForStore, shownPath } from './locate-store.js';
import { linesOfNoEffect, linesOfNote } from './note-lines.js';
import { openDirectory, reported, type OpenedStore } from './open-directory.js';
import { linesOfPeople, linesOfProblem } from './people-lines.js';
import { changePrompt, confirmPrompt, countOfTies, modeNames, printChangeQuestion, printQuestion, printRetireQuestion, printStartQuestion, printUnlinkQuestion, retirementIsFinal, retirePrompt, startPrompt, unlinkPrompt } from './question.js';
import { lookingInGit, printReaffirmQuestion, reaffirmPrompt, tiesToLookFor } from './reaffirm-question.js';
import { openRepository, placeIn } from './repository-files.js';
import { inheritedStoreConflict } from './system.js';
import { linesOfWaysOut } from './way-out-lines.js';

// Exit codes everywhere: 0 done, 1 problems found, 2 bad usage or a store that cannot be read or
// written, 70 a bug in ContextDoc (EX_SOFTWARE in sysexits.h). A command that the person stops while it
// has the store ends its change first, and then with the code that its environment gives: 130 for Ctrl-C.
// A command that asks a person ends with 0 only when the answer was saved, and with 1 for a no.
const DONE = 0;
const PROBLEMS_FOUND = 1;
const BAD_USAGE = 2;
const BUG = 70;
const STOPPED = 130;

const statusOrder: readonly ShownStatus[] = ['proposed', 'inferred', 'confirmed', 'in-doubt', 'not-checked', 'retired'];
const noteKindFirst = 'ctxdoc: put change, decision, reason or no-effect first, right after note. Nothing was saved';
const noteTextOptionWithValue = /^--(?:text|why|alternative)=/;

class InheritedStoreError extends CommandError {
  constructor(message: string, readonly advice: readonly Line[]) {
    super(message);
  }
}

export async function runCli(argv: readonly string[], environment: CliEnvironment): Promise<number> {
  let exitCode = DONE;
  let stopCode: number | undefined;
  let opened: OpenedStore | undefined;
  const openFolder = (folder: string): OpenedStore => {
    opened = openDirectory(folder, environment, (code) => {
      stopCode = code;
    });
    return opened;
  };
  // Everything printed goes through one of these two, which mark or escape what is not seen in a text.
  const out = (line: Line): void => {
    environment.stdout(textOfLines(linesFor(line, environment.terminal?.columns('stdout'), true, storeOption())));
  };
  const outJson = (value: unknown): void => {
    environment.stdout(`${jsonOf(value, withoutEmail, storeOption())}\n`);
  };

  // And what goes wrong, through this one, each line with its own indent.
  const outError = (...lines: Line[]): void => {
    // How to fill in what is between quotes is said once, after the last command that has it.
    const last = lines.findLastIndex(hasToFillIn);
    environment.stderr(textOfLines(lines.flatMap((line, index) => linesFor(line, environment.terminal?.columns('stderr'), index === last, storeOption()))));
  };

  const printProblem = (problem: LintProblem): void => {
    linesOfProblem(problem).forEach(out);
  };

  const program = new Command('ctxdoc')
    .description('Keep a verifiable record of what a product does and why, next to its code.')
    .option('--store <dir>', 'the store to use (default: CONTEXTDOC_STORE, then the nearest .contextdoc/)')
    .exitOverride()
    .configureOutput({
      writeOut: environment.stdout,
      writeErr: environment.stderr,
      outputError: outputUsageError,
    })
    .showHelpAfterError(false);

  const storeOption = (): string | undefined => program.opts<{ store?: string }>().store;

  function outputUsageError(message: string): void {
    // A text option before note prevents dispatch. This advice does not echo the option.
    const firstOther = program.args.findIndex((arg) => !noteTextOptionWithValue.test(arg));
    if (firstOther > 0 && program.args[firstOther] === 'note' && message.startsWith('error: unknown option')) {
      outError(noteKindFirst);
      return;
    }
    // Commander's opening quote is not part of the argument: '@types/node' starts with @.
    if (holdsEmail(withoutNotSeen(message.replace("'", ' ')))) {
      outError('ctxdoc: an argument looks like an e-mail. Nothing was saved: leave it out and check the command and its options. For help, run:', { command: 'ctxdoc --help' });
    } else {
      outError(...usageError(message));
    }
  }

  async function findStore(use: 'read' | 'write'): Promise<string> {
    return locateStore(environment, storeOption(), async (folder) => {
      const conflict = await inheritedStoreConflict(environment, folder);
      if (conflict === undefined) return;
      const shown = shownPath(environment.cwd, folder);
      const problem = conflict.why === undefined
        ? `${shown} belongs to another worktree of this project.`
        : `cannot tell whether ${shown} belongs to another worktree of this project. ${conflict.why.replace(/\.?$/, '.')}`;
      if (use === 'read') {
        outError(`ctxdoc: Warning: ${problem}`);
        return;
      }

      const whole = folder.split(sep).join('/');
      const path = visible(whole) === whole ? whole : shown;
      throw new InheritedStoreError(`${problem} Nothing was saved.`, [
        ...(conflict.why === undefined ? ['Bring a commit that contains .contextdoc/ into this worktree.'] : []),
        'To save there instead, put the rest of your command after:',
        { command: commandWithStore('ctxdoc', path, (environment.platform ?? process.platform) === 'win32') },
      ]);
    });
  }

  // Every command but init and lint needs a store whose settings can be read.
  async function openStore(use: 'read' | 'write'): Promise<OpenedStore> {
    const store = openFolder(await findStore(use));
    const read = parseDocument('settings', (await store.read('settings', SETTINGS_ID)) ?? '');
    if (!read.ok) {
      throw new CommandError(`${documentPath('settings', SETTINGS_ID)} cannot be read`, read.problems);
    }
    return store;
  }

  /** What to do with each file that stops the commands that store a name, an owner or an answer. */
  async function whatToMend(store: OpenedStore): Promise<Line[]> {
    const ways = await waysOut({ store, history: environment.git.history(store.folder) });
    return linesOfWaysOut(ways, shownPath(environment.cwd, store.folder));
  }

  function answerContext(store: Store): AnswerContext {
    return { store, clock: environment.clock, ids: environment.ids, nameInGit: () => environment.git.config('user.name') };
  }

  /** Whether the person says yes. If not, the exit code says how they left. */
  async function saidYes(terminal: Terminal, prompt: string): Promise<boolean> {
    const answer = await terminal.ask(prompt);
    if (answer.is === 'typed' && (answer.text === 'y' || answer.text === 'yes')) return true;
    exitCode = answer.is === 'stopped' ? STOPPED : PROBLEMS_FOUND;
    return false;
  }

  /** Which tests an answer accepted. */
  function sayTests({ tests = [] }: Claim, change: string): void {
    tests.forEach(({ target, acceptedIn }) => {
      out(`  Test ${acceptedIn === change ? 'accepted' : 'not accepted'}: ${target}`);
    });
  }

  function startIsAccepted(terminal: Terminal, question: StartPeopleQuestion, folder: string): Promise<boolean> {
    printStartQuestion(question, shownPath(environment.cwd, folder), out);
    return saidYes(terminal, startPrompt(question));
  }

  /** Gives the file of the record. */
  async function saveStart(context: AnswerContext, question: StartPeopleQuestion): Promise<string> {
    const { changeFile } = await startPeople(context, question);
    out(`Started the list of who can answer, with ${question.name}, through ${changeFile}`);
    return changeFile;
  }

  // To show a claim, git is not needed: without a repository, only its code is not looked at.
  async function codeToShow(store: Store): Promise<{ context: ShowContext; notLookedAt?: string }> {
    try {
      return { context: { store, anchoring: openCode(await environment.git.root()) } };
    } catch (error) {
      if (error instanceof CommandError) return { context: { store }, notLookedAt: error.message };
      throw error;
    }
  }

  program
    .command('init')
    .description(`create a store: contextdoc.yaml in --store, or in ${DEFAULT_STORE_FOLDER}/ here. Then it asks the person at the terminal whether to start the list of who can answer for the claims, with them alone on it`)
    .action(async () => {
      const folder = await placeForStore(environment, storeOption());
      const store = openFolder(folder);
      await initStore(store, { project: basename(environment.cwd) || 'project' });
      out(`Created a ContextDoc store in ${shownPath(environment.cwd, folder)}`);
      // A folder with no contextdoc.yaml can have all the rest.
      const { list, toMend } = await showPeople(answerContext(store));
      if (toMend.length > 0) {
        out(`Nobody can tell who can answer for the claims until this is mended. ${inlineCommand('ctxdoc lint')} says what to do:`);
        toMend.forEach(({ file, problem }) => { out(`  ${file}: ${problem}`); });
        return;
      }
      if (list.length > 0) {
        out('It already has a list of who can answer for the claims:');
        oneInEachLine(list).forEach(out);
        return;
      }
      const sayNobody = (why: string, problems: readonly string[] = []): void => {
        out(`Nobody is on the list of who can answer for the claims: ${why}`);
        problems.forEach((problem) => { out(`  ${problem}`); });
        out(`Until somebody is, no claim can be confirmed. To start the list, a person runs ${inlineCommand('ctxdoc people start')} in a terminal that no agent opened.`);
      };
      const at = personAt(environment, 'init');
      if ('why' in at) {
        sayNobody(`${at.why}.`);
        return;
      }
      // Stopped while it made the store: whoever stopped it is not there to be asked.
      if (stopCode !== undefined) return;
      const context = answerContext(store);
      let question: StartPeopleQuestion;
      try {
        question = await askToStartPeople(context);
      } catch (error) {
        if (!(error instanceof CommandError)) throw error;
        // The store was saved, and it is there.
        sayNobody(`${error.message.replace('. Nothing was saved', '')}.`, error.problems);
        if (error instanceof StoreToMendError) out(`${inlineCommand('ctxdoc lint')} says what to do first.`);
        return;
      }
      out('');
      if (!(await startIsAccepted(at.terminal, question, folder))) {
        sayNobody('nobody said yes.');
        // The store is what was asked for, and it is there.
        if (exitCode !== STOPPED) exitCode = DONE;
        return;
      }
      try {
        const changeFile = await saveStart(context, question);
        out(whatToCommit([documentPath('settings', SETTINGS_ID), changeFile].map((file) => shownPath(environment.cwd, join(folder, file)))));
      } catch (error) {
        if (!(error instanceof CommandError)) throw error;
        throw new CommandError(error.message, [...error.problems, `The store was created. Run ${inlineCommand('ctxdoc people')} to see who is on the list and, while nobody is, ${inlineCommand('ctxdoc people start')}`]);
      }
    });

  const people = program
    .command('people')
    .description('show the list of who can answer for the claims, whether its last records say the same, and whether the name in git config user.name is on it. Changes no file')
    .option('--json', 'print JSON')
    .action(async (options: { json?: boolean }) => {
      const shown = await showPeople(answerContext(await openStore('read')));
      if (options.json === true) outJson(shown);
      else linesOfPeople(shown, environment.platform ?? process.platform).forEach(out);
    });
  people
    .command('start')
    .description('start the list of who can answer for the claims, with you alone, while nobody is on it: shows it whole and asks. A person has to answer, in a terminal. Only y or yes starts it; exit 1 with any other answer, which saves nothing. Being on the list is a name in git: whoever has that name in git config user.name can answer')
    .action(async () => {
      const terminal = whereAPersonIs(environment, 'people start');
      const store = await openStore('write');
      const context = answerContext(store);
      const question = await askToStartPeople(context);
      if (!(await startIsAccepted(terminal, question, store.folder))) {
        out('Nothing was saved: the list of who can answer was not started.');
        return;
      }
      const changeFile = await saveStart(context, question);
      out(whatToCommit([shownPath(environment.cwd, join(store.folder, changeFile))]));
    });

  const isANameInGit = 'Being on the list is a name in git: whoever has that name in git config user.name can answer';
  const howItAsks = 'Shows the whole list as it will be and asks. A person who is on the list has to answer, in a terminal';
  for (const { change, description } of [
    {
      change: 'add',
      description: `add one or more people to the list of who can answer for the claims. ${howItAsks}. Only y or yes adds them; exit 1 with any other answer, which saves nothing. ${isANameInGit}`,
    },
    {
      change: 'remove',
      description: `take one or more people out of the list of who can answer for the claims, but not the last one. ${howItAsks}. Only y or yes takes them out; exit 1 with any other answer, which saves nothing. What they confirmed stays confirmed. ${isANameInGit}`,
    },
  ] as const) {
    people
      .command(change)
      .description(description)
      .argument('<name...>', 'the name and surname of each person, as they have it in git config user.name, never an e-mail: between double quotes when it has spaces, because each argument is one person')
      .action(async (names: string[]) => {
        const terminal = whereAPersonIs(environment, `people ${change}`);
        const store = await openStore('write');
        const context = answerContext(store);
        const question = await askToChangePeople(context, { change, names });
        printChangeQuestion(question, shownPath(environment.cwd, store.folder), out);
        if (!(await saidYes(terminal, changePrompt(question)))) {
          out('Nothing was saved: the list of who can answer did not change.');
          return;
        }
        const { changeFile } = await changePeople(context, question);
        out(`Changed the list of who can answer, as ${question.name}, through ${changeFile}`);
        out(whatToCommit([shownPath(environment.cwd, join(store.folder, changeFile))], 'the change'));
      });
  }

  const capability = program.command('capability').description('work with capabilities');
  capability
    .command('add')
    .description('add a capability: one thing the product does')
    .argument('<id>', 'kebab-case id, also the file name: order-pricing')
    .requiredOption('--title <title>', 'its name, as a person would say it')
    .requiredOption('--summary <summary>', 'one paragraph, in product language')
    .option('--owner <owner>', 'whom to ask about it: a name or a team such as @acme/payments, never an e-mail (repeatable)', collect, [])
    .option('--path <glob>', 'code it lives in, relative to the repository root (repeatable)', collect, [])
    .action(async (id: string, options: { title: string; summary: string; owner: string[]; path: string[] }) => {
      const added = await addCapability(await openStore('write'), {
        id,
        title: options.title,
        summary: options.summary,
        owners: options.owner,
        paths: options.path,
      });
      out(`Created ${documentPath('capability', added.id)}`);
    });

  const note = program.command('note').description('record a change or a decision and why, or a change that does not affect users')
    .configureOutput({ outputError: () => { outError(noteKindFirst); } });
  for (const kind of ['change', 'decision'] as const) {
    const decision = kind === 'decision';
    const command = note.command(kind)
      .description(`note a ${kind} in a capability without changing its claims or asking for an answer`)
      .addHelpText('after', [
        '',
        'Use either --why or --why-unknown.',
        decision ? 'Use up to 2,000 characters together for text, reason and discarded options.' : 'The text and reason may have up to 2,000 characters together.',
        decision ? 'Leave e-mails out of the text, reason and discarded options.' : 'Leave e-mails out of the text and reason.',
        'Text that looks like an e-mail, such as react@19, is also refused.',
        'A person leaves --agent out.',
      ].join('\n'))
      .configureOutput({ outputError: (message) => { outError(...noteUsage(kind, message)); } })
      .argument('<capability>', 'the capability id');
    noteOptionsOnce(command, decision ? decisionOptions : singleNoteOptions, decision);
    command
      .requiredOption('--text <text>', decision ? 'what was decided, on one line' : 'what changed, on one line', (value) => noteTextValue('--text', value, decision))
      .option('--why <text>', decision ? 'why it was decided, on one line' : 'why it changed, on one line', (value) => noteTextValue('--why', value, decision))
      .option('--why-unknown', 'say that the reason is not known (instead of --why)')
      .option('--agent <name>', 'the agent that noted it, or unknown if nobody knows its name', (value) => noteTextValue('--agent', value, decision));
    if (decision) {
      command.option('--alternative <text>', 'a discarded option, on one line (repeatable)', (value, previous?: string[]) =>
        collect(noteTextValue('--alternative', value, true), previous ?? []));
      command.option('--replaces <id>', 'the id of the noted decision this one replaces (from journal --decisions)', (value) => {
        if (value === '' || value.startsWith('-')) throw new CommandError(replacesValueNeeded);
        return value;
      });
    }
    command.action(async (capability: string, options: { text: string; why?: string; whyUnknown?: boolean; agent?: string; alternative?: string[]; replaces?: string }) => {
      const { text, why, whyUnknown, agent, alternative, replaces } = options;
      if ((why !== undefined) === (whyUnknown === true)) {
        throw new CommandError('give either --why <text> or --why-unknown, not both. Nothing was saved');
      }
      const store = await openStore('write');
      const actor = await actorOfNote(environment, agent);
      const saved = await writeNote({ store, clock: environment.clock, ids: environment.ids }, {
        kind, capability, text, ...(why === undefined ? {} : { why }),
        ...(alternative?.length ? { alternatives: alternative } : {}),
        ...(replaces === undefined ? {} : { replaces }),
      }, actor);
      out(`Noted in ${capability}:`);
      linesOfNote(saved).forEach(out);
    });
  }

  const noEffect = note.command('no-effect')
    .description('note a change that does not affect users of the application; it takes no capability and no reason')
    .requiredOption('--text <text>', 'what was done, on one line', (value) => noteTextValue('--text', value, false))
    .option('--agent <name>', 'the agent that noted it, or unknown if nobody knows its name', (value) => noteTextValue('--agent', value, false))
    .addHelpText('after', '\nThe text may have up to 2,000 characters.\nLeave out e-mails and text that looks like one, such as react@19.\nA person leaves --agent out.')
    .configureOutput({ outputError: (message) => { outError(...noteUsage('no-effect', message)); } })
    .action(async ({ text, agent }: { text: string; agent?: string }) => {
      const store = await openStore('write');
      const actor = await actorOfNote(environment, agent);
      const saved = await writeNoEffect({ store, clock: environment.clock, ids: environment.ids }, text, actor);
      out('Noted:');
      linesOfNoEffect(saved).forEach(out);
    });
  noteOptionsOnce(noEffect, ['--text', '--agent'], false);

  const reason = note.command('reason')
    .description('add a missing reason to a note without editing the note')
    .argument('<id>', 'the note id shown on its first line in journal or show')
    .requiredOption('--why <text>', 'why it changed or was decided, on one line, up to 2,000 characters', (value) => noteTextValue('--why', value, 'reason'))
    .option('--agent <name>', 'the agent that wrote the reason, or unknown if nobody knows its name', (value) => noteTextValue('--agent', value, 'reason'))
    .addHelpText('after', '\nLeave out e-mails and text that looks like one, such as react@19.\nA person leaves --agent out.')
    .configureOutput({ outputError: (message) => { outError(...noteUsage('reason', message)); } })
    .action(async (id: string, { why, agent }: { why: string; agent?: string }) => {
      const store = await openStore('write');
      const actor = await actorOfNote(environment, agent);
      const saved = await writeReason({ store, clock: environment.clock, ids: environment.ids }, id, why, actor);
      out(`Added a reason in ${saved.capability}:`);
      linesOfNote(saved).forEach(out);
    });
  noteOptionsOnce(reason, reasonOptions, false);

  const claim = program.command('claim').description('work with claims');
  claim
    .command('add')
    .description('add a claim to a capability, through a change record of origin manual')
    .argument('<capability>', 'the capability id')
    .requiredOption('--kind <kind>', 'purpose, rule, edge-case, decision or constraint')
    .requiredOption('--audience <audience>', 'product, technical or both')
    .requiredOption('--text <text>', 'the claim, one sentence')
    .option('--source <type:ref>', 'where it comes from: change, commit, pr, ticket, page or interview (repeatable, at least one)', collect, [])
    .option('--alternative <alternative>', 'for a decision: an option that was rejected, and why (repeatable)', collect, [])
    .action(
      async (
        capabilityId: string,
        options: { kind: string; audience: string; text: string; source: string[]; alternative: string[] },
      ) => {
        if (options.source.length === 0) {
          throw new CommandError('at least one --source <type>:<ref> is required');
        }
        if (options.alternative.length > 0 && options.kind !== 'decision') {
          throw new CommandError('--alternative is accepted only for --kind decision');
        }
        const sources = options.source.map(parseSource);
        const store = await openStore('write');
        // Before git is read, so that a wrong id is never reported as a problem of git.
        assertCapabilityId(capabilityId);
        const actor = await currentActor(environment);
        const atCommit = await environment.git.head();
        const { claim: added, changeRecord } = await addClaim(
          { store, clock: environment.clock, ids: environment.ids },
          {
            capability: capabilityId,
            kind: options.kind as Claim['kind'],
            audience: options.audience as Claim['audience'],
            text: options.text,
            sources,
            alternatives: options.alternative,
            actor,
            atCommit,
          },
        );
        const changeFile = documentPath('change', `${added.provenance.recordedAt.slice(0, 10)}-${changeRecord.id}`);
        out(`Added claim ${added.id} to ${documentPath('capability', capabilityId)} through ${changeFile}`);
      },
    );

  program
    .command('link')
    .description('tie a claim to the code that fulfils it and to its tests, through a change record of origin manual')
    .argument('<claim>', 'the claim id, as show prints it')
    .argument(
      '[target...]',
      'a function, class, method, type or exported constant: src/cart.ts#total, src/cart.ts#Cart.add; or a whole file: src/cart.ts (path from the repository root)',
    )
    .option(
      '--signature',
      'only the signature of every target counts: its name, what it receives and what it returns (default: the whole piece)',
    )
    .option(
      '--test <strength:path#title>',
      `a test of a rule or an edge case, by its title as it is in the file, and how much it proves: ${listOr(testStrengths)} (repeatable)`,
      collect,
      [],
    )
    .action(async (claimId: string, targets: string[], options: { signature?: boolean; test: string[] }) => {
      if (targets.length === 0 && options.test.length === 0) {
        throw new CommandError('give at least one <path>#<symbol> or the <path> of a whole file, or a test with --test <strength>:<path>#<title>');
      }
      const signature = options.signature === true;
      if (signature && targets.length === 0) {
        throw new CommandError('--signature needs at least one <path>#<symbol>');
      }
      const testsToLink = options.test.map(parseTest);
      const store = await openStore('write');
      // Before git is read, so that a wrong id is never reported as a problem of git.
      assertClaimId(claimId);
      const anchoring = openCode(await environment.git.root());
      const actor = await currentActor(environment);
      const { capability: capabilityId, changeFile, links, tests } = await linkClaim(
        { store, clock: environment.clock, ids: environment.ids, anchoring },
        { claim: claimId, targets, signature, tests: testsToLink, actor },
      );
      out(`Linked ${claimId} of ${documentPath('capability', capabilityId)} through ${changeFile}:`);
      links.forEach(({ target, mode }) => {
        out(`  Code (${modeNames[mode]}): ${target}`);
      });
      testsToLink.forEach(({ target, strength }) => {
        out(`  Test (${strength}): ${target}`);
      });
      [...links, ...tests].filter(({ pieces }) => pieces.length > 1 && !isGetterWithSetter(pieces)).forEach(({ target, pieces }) => {
        const list = pieces.map(({ kind, line }) => `a ${kind} (line ${String(line)})`).join(', ');
        out(`${target} is ${String(pieces.length)} things in that file, and the claim is tied to all of them: ${list}`);
      });
      links.flatMap(notesOnSignature).forEach(out);
    });

  program
    .command('confirm')
    .description('confirm that a claim is right, when nobody has yet: shows it with its sources, its code and its tests, and asks. A person has to answer, in a terminal, with a name that is on the list of who can answer, which people shows. Only y or yes confirms it, and then its tests are accepted too, but for those that the question says are not; exit 1 with any other answer, which saves nothing. The answer is kept with the name in git config user.name and the date')
    .argument('<claim>', 'the claim id, as show prints it')
    .action(async (claimId: string) => {
      const terminal = whereAPersonIs(environment, 'confirm');
      const store = await openStore('write');
      // Before git is read, so that a wrong id is never reported as a problem of git.
      assertClaimId(claimId);
      const context = { ...answerContext(store), anchoring: openCode(await environment.git.root()) };
      const question = await askToConfirm(context, claimId);
      printQuestion(question, {
        line: out,
        code: (lines) => { environment.stdout(textOfLines(lines)); },
        columns: terminal.columns('stdout'),
      }, terminal.colours?.('stdout'));
      if (!(await saidYes(terminal, confirmPrompt(question)))) {
        out(`Nothing was saved: ${claimId} is not confirmed.`);
        return;
      }
      const { claim: confirmed, changeRecord, changeFile } = await confirmClaim(context, question);
      out(`Confirmed ${claimId} of ${documentPath('capability', question.capability)} as ${question.name} through ${changeFile}`);
      sayTests(confirmed, changeRecord.id);
    });

  const reaffirm = program
    .command('reaffirm')
    .description('say that a claim in doubt, or a confirmed one, is still true with its text and its code as they are now: shows the claim, each thing that it is tied to, with the code that was confirmed before when it is another and git has it, what was let go since and what a yes puts back, and asks. A person has to answer, in a terminal, with a name that is on the list of who can answer, which people shows. Only y or yes does it, and then its tests are accepted too, but for those that the question says are not; exit 1 with any other answer, which saves nothing. The answer is kept with the reason, the name in git config user.name and the date')
    .argument('<claim>', 'the claim id, as show prints it')
    .requiredOption('--reason <text>', 'why it is still true, in one line and without an e-mail or anything that looks like one, to be kept with the answer. It is needed')
    .configureOutput({
      outputError: (message) => {
        if (message.startsWith('error: too many arguments')) {
          outError('ctxdoc: give one claim id and put the reason between quotes. Nothing was saved. To see the options, run:', { command: 'ctxdoc reaffirm --help' });
        } else {
          outputUsageError(message);
        }
      },
    });

  const correct = program
    .command('correct')
    .description("replace a claim's text and confirm it with its code and tests, after asking a person on the list of who can answer. Shows the text before and the new text. A yes saves the new text and the reason; the previous answer stays in the history. Use reaffirm if the claim is confirmed or in doubt and its text is still true. Who can answer and the exit codes are the same as for reaffirm")
    .argument('<claim>', 'the claim id, as show prints it')
    .requiredOption('--text <text>', 'the new text of the claim, in one line. It is needed', correctValue('--text'))
    .requiredOption('--reason <text>', 'why it changed, in one line and without an e-mail or anything that looks like one. It is needed', correctValue('--reason'))
    .configureOutput({ outputError: correctUsageError });

  function correctUsageError(message = ''): void {
    const printed = message.trimEnd();
    const missing = /^error: required option '(--text|--reason) <text>' not specified$/.exec(printed)?.[1];
    const missingValue = /^error: option '(--text|--reason) <text>' argument missing$/.exec(printed)?.[1];
    const advice = missing !== undefined ? `give ${missing}` : missingValue !== undefined ? `give a value for ${missingValue}` : 'give one claim id and put the new text and reason between quotes';
    outError(`ctxdoc: ${advice}. Nothing was saved. To see the options, run:`, { command: 'ctxdoc correct --help' });
  }

  function correctValue(flag: '--text' | '--reason'): (value: string) => string {
    return (value) => {
      if (/^(?:--text|--reason|--help)(?:=|$)|^-h$/.test(value)) {
        throw new CommandError(`give a value for ${flag}. Nothing was saved: put the new text and reason between quotes`);
      }
      return value;
    };
  }

  reaffirm.action((claimId: string, { reason }: { reason: string }) => reviewClaim('reaffirm', claimId, reason));
  correct.action((claimId: string, options: { reason: string; text: string }) => reviewClaim('correct', claimId, options.reason, options.text));

  async function reviewClaim(command: 'reaffirm' | 'correct', claimId: string, reason: string, newText?: string): Promise<void> {
    if (newText?.startsWith('--') === true) {
      correctUsageError();
      exitCode = BAD_USAGE;
      return;
    }
    const terminal = whereAPersonIs(environment, command);
    const store = await openStore('write');
    // Before git is read, so that a wrong id is never reported as a problem of git.
    assertAnswerClaimId(claimId);
    const context = { ...answerContext(store), anchoring: openCode(await environment.git.root()) };
    const question = await askToReaffirm(context, { claim: claimId, reason, ...(newText !== undefined && { newText }) });
    const looked = tiesToLookFor(question);
    if (looked.length > 0) out(lookingInGit);
    // With the store free: it can last longer than another command waits.
    const answers = await codeOfBefore(environment.git.past, looked);
    const found = new Map(looked.flatMap((tie, index) => { const its = answers[index]; return its === undefined ? [] : [[tie, its.code] as const]; }));
    printReaffirmQuestion(question, found, {
      line: out,
      code: (lines) => { environment.stdout(textOfLines(lines)); },
      columns: terminal.columns('stdout'),
    }, terminal.colours?.('stdout'));
    if (!(await saidYes(terminal, reaffirmPrompt(question, found)))) {
      out(`Nothing was saved: ${claimId} is as it was.`);
      return;
    }
    const { claim: confirmed, changeRecord, changeFile } = await reaffirmClaim(context, question);
    out(`${command === 'correct' ? 'Corrected' : 'Reaffirmed'} ${claimId} of ${documentPath('capability', question.capability)} as ${question.name} through ${changeFile}`);
    sayTests(confirmed, changeRecord.id);
  }

  program
    .command('unlink')
    .description('let go of some of the code and the tests that a claim is tied to: shows the claim, what is let go of and what it is still tied to, and asks. A person has to answer, in a terminal, with a name that is on the list of who can answer, which people shows. Only y or yes does it; exit 1 with any other answer, which saves nothing. It confirms nothing and clears no doubt: a claim that is in doubt stays in doubt. The answer is kept with the reason, the name in git config user.name and the date')
    .argument('<claim>', 'the claim id, as show prints it')
    .argument('[target...]', 'the code to let go of, as show prints it: src/cart.ts#total, or src/cart.ts for a whole file. One that starts with a hyphen goes last, after --')
    .option('--test <path#title>', 'a test to let go of, as show prints it (repeatable)', collect, [])
    .requiredOption('--reason <text>', 'why they are let go of, in one line and without an e-mail or anything that looks like one, to be kept with the answer. It is needed')
    .action(async (claimId: string, targets: string[], options: { test: string[]; reason: string }) => {
      const terminal = whereAPersonIs(environment, 'unlink');
      const store = await openStore('write');
      // Before git is read, so that a wrong id is never reported as a problem of git.
      assertAnswerClaimId(claimId);
      const context = { ...answerContext(store), anchoring: openCode(await environment.git.root()) };
      const question = await askToUnlink(context, { claim: claimId, targets, tests: options.test, reason: options.reason });
      printUnlinkQuestion(question, out);
      if (!(await saidYes(terminal, unlinkPrompt(question)))) {
        out(`Nothing was saved: ${claimId} is tied to the same as before.`);
        return;
      }
      const { changeFile } = await unlinkClaim(context, question);
      const { capability: capabilityId, goes, name } = question;
      out(`Let go of ${countOfTies(goes)} of ${claimId} of ${documentPath('capability', capabilityId)} as ${name} through ${changeFile}:`);
      goes.code.forEach(({ target, mode }) => { out(`  Code (${modeNames[mode]}): ${target}`); });
      goes.tests.forEach(({ target }) => { out(`  Test: ${target}`); });
      question.leaves.corrections?.forEach((file) => { out(`  ${claimId} stays in doubt: it does not have the correction recorded in ${file}.`); });
    });

  program
    .command('retire')
    .description(`retire a claim after asking a person on the list of who can answer. Keeps the claim and records who retired it, when and why. ${retirementIsFinal} Does not confirm anything or require the code. A yes saves the answer; any other answer saves nothing`)
    .argument('<claim>', 'the claim id, as show prints it')
    .requiredOption('--reason <text>', 'why it is retired, in one line and without an e-mail or anything that looks like one. It is needed')
    .configureOutput({ outputError: (message) => {
      const advice = message.startsWith("error: required option '--reason") || message.startsWith("error: option '--reason")
        ? 'give --reason with the reason between quotes'
        : 'give one claim id and a reason between quotes';
      outError(`ctxdoc: ${advice}. Nothing was saved. For help, run:`, { command: 'ctxdoc retire --help' });
    } })
    .action(async (claimId: string, { reason }: { reason: string }) => {
      const terminal = whereAPersonIs(environment, 'retire');
      const store = await openStore('write');
      assertAnswerClaimId(claimId);
      const context = { ...answerContext(store), anchoring: async () => (await codeToShow(store)).context.anchoring };
      const question = await askToRetire(context, { claim: claimId, reason });
      printRetireQuestion(question, out);
      if (!(await saidYes(terminal, retirePrompt(question)))) {
        out(`Nothing was saved: ${claimId} is as it was.`);
        return;
      }
      const { changeFile } = await retireClaim(context, question);
      out(`Retired ${claimId} of ${documentPath('capability', question.capability)} as ${question.name} through ${changeFile}`);
    });

  program
    .command('check')
    .description('compare active claims with the code and the tests they are tied to, and name what lint names; a claim is in doubt when its code changed or is no longer there, when it is not what its change records say, or when it was left in doubt by unlink, and not checked when its code cannot be read or compared; exit 1 when some of it changed, is no longer there, or cannot be read or compared, when a claim is in doubt, and when something of the store is missing or wrong. When contextdoc.yaml itself is not valid or cannot be opened it is refused, with exit 2, and only lint names the rest. Changes no file and runs no test')
    .action(async () => {
      const store = await openStore('read');
      const { checked, toReview, problems, notRead } = await checkClaims({ store, anchoring: openCode(await environment.git.root()) });
      problems.forEach(printProblem);
      toReview.forEach(({ capability: capabilityId, claim: claimId, text, status, lastConfirmed, records, letGo, code, tests, whatToDo }) => {
        out(`${documentPath('capability', capabilityId)}: ${claimId}: ${text}`);
        if (status === 'in-doubt') out('  Status: in doubt');
        if (status === 'not-checked') out('  Status: not checked');
        if (records.length > 0) out('  Records: it is not what its change records say, as named above');
        if (letGo !== undefined) out(`  Records: ${letGo}`);
        code.forEach(({ target, problem }) => {
          out(`  Code: ${target}: ${problem}`);
        });
        if (lastConfirmed !== undefined) out(`  ${lastConfirmed}`);
        tests.forEach(({ target, problem }) => {
          out(`  Test: ${target}: ${problem}`);
        });
        if (whatToDo !== undefined) out(`  What to do: ${whatToDo}`);
      });
      const claims = `${String(checked)} ${checked === 1 ? 'claim' : 'claims'}`;
      if (toReview.length > 0) {
        out(`${String(toReview.length)} of ${claims} to review.`);
      } else if (problems.length > 0) {
        out(checked === 0 ? 'No claim was checked.' : `${claims} checked, and no code or test of ${checked === 1 ? 'it' : 'them'} has changed.`);
      } else {
        out(`Nothing to review: ${checked === 0 ? 'no claim is tied to code or tests yet' : `${claims} checked`}.`);
      }
      notRead.forEach((file) => {
        out(`The claims of ${file} were not checked, because it cannot be read.`);
      });
      if (problems.length > 0) out(`${String(problems.length)} ${problems.length === 1 ? 'problem' : 'problems'} in the store, named above.`);
      if (problems.length > 0) (await whatToMend(store)).forEach(out);
      if (toReview.length > 0 || problems.length > 0) exitCode = PROBLEMS_FOUND;
    });

  program
    .command('show')
    .description('list the capabilities with their claim counts, print one with its active claims and notes, or print the claims that depend on a file. Says which claims are in doubt now and which ones are not checked, because their code cannot be read or compared, and why. Changes no file')
    .argument('[capability]', 'the capability id')
    .option(
      '--file <path>',
      'only the claims tied to that file, to the code or to the tests in it: src/cart.ts (path from the repository root)',
    )
    .option('--json', 'print JSON')
    .option('--retired', 'list only the retired claims of one capability, with who retired them, when and why')
    .action(async (capabilityId: string | undefined, options: { file?: string; json?: boolean; retired?: boolean }) => {
      if (capabilityId !== undefined && options.file !== undefined) {
        throw new CommandError('give a capability or --file <path>, not both');
      }
      if (options.retired === true && (capabilityId === undefined || options.file !== undefined)) {
        throw new CommandError('--retired needs a capability id and cannot be used with --file');
      }
      const store = await openStore('read');
      if (options.retired === true && capabilityId !== undefined) {
        const retired = await showRetired({ store }, capabilityId);
        if (options.json === true) {
          outJson(retired);
        } else {
          out(`${retired.id}: ${retired.title}`);
          out(retired.claims.length === 0 ? 'Retired claims: none' : 'Retired claims:');
          for (const { id, text, retiredBy, recordedAt, why, retiredText } of retired.claims) {
            out(`- ${id}: ${text}`);
            if (retiredBy === undefined) out(`  No record that counts says who retired it. To see what to repair, run ${inlineCommand('ctxdoc lint')}.`);
            else out(`  Retired by ${retiredBy} on ${recordedAt?.slice(0, 10) ?? ''}: ${why ?? ''}`);
            if (retiredText !== undefined) out(`  The text has changed since retirement. Text when retired: ${retiredText}`);
          }
        }
        return;
      }
      if (options.file !== undefined) {
        const root = await environment.git.root();
        const capabilities = await claimsOfFile({ store, files: openRepository(root), anchoring: openCode(root) }, options.file);
        if (options.json === true) {
          outJson(capabilities);
          return;
        }
        capabilities.forEach(({ id, title, claims }) => {
          out(`${id}: ${title}`);
          claims.flatMap(claimLines).forEach(out);
        });
        const count = capabilities.reduce((sum, { claims }) => sum + claims.length, 0);
        out(`${count === 0 ? 'No claim depends' : count === 1 ? '1 claim depends' : `${String(count)} claims depend`} on ${options.file}.`);
        return;
      }
      const { context, notLookedAt } = await codeToShow(store);
      const sayNotLookedAt = (claims: number): void => {
        if (notLookedAt === undefined || claims === 0) return;
        const line = `${codeNotLookedAt}: ${notLookedAt}`;
        // Beside the JSON, which stays whole for who reads it.
        if (options.json === true) outError(`ctxdoc: ${line}`);
        else out(line);
      };
      if (capabilityId !== undefined) {
        const shown = await showCapability(context, capabilityId);
        const command = asCommand(`ctxdoc show ${shown.id} --retired`, true);
        if (options.json === true) {
          outJson(shown.retiredCount === undefined ? shown : { ...shown, retiredCommand: command });
          sayNotLookedAt(shown.claims.length);
          return;
        }
        out(`${shown.id}: ${shown.title}`);
        out(`Summary: ${shown.summary}`);
        out(`Owners: ${listOrNone(shown.owners)}`);
        out(`Paths: ${listOrNone(shown.paths)}`);
        out(shown.claims.length === 0 ? 'Claims: none' : 'Claims:');
        shown.claims.flatMap(claimLines).forEach(out);
        if (shown.retiredCount !== undefined) out(`Retired claims: ${String(shown.retiredCount)}. To list ${shown.retiredCount === 1 ? 'it' : 'them'}: ${command}`);
        sayNotLookedAt(shown.claims.length);
        if (shown.notes !== undefined) {
          out('Notes:');
          shown.notes.flatMap(linesOfNote).forEach(out);
        }
        return;
      }
      const summaries = await listCapabilities(context);
      if (options.json === true) {
        outJson(summaries);
      } else if (summaries.length === 0) {
        out('No capabilities yet.');
      } else {
        summaries.forEach((summary) => {
          out(`${summary.id} (${claimCounts(summary)}): ${summary.title}`);
        });
      }
      sayNotLookedAt(summaries.reduce((sum, summary) => sum + totalOf(summary), 0));
    });

  program
    .command('journal')
    .description("read change and decision notes, newest first, with their local day. Changes noted as having no effect on users are left out: read them with --no-effect. The capability line shows the title and id, or just the id if the title cannot be read. Changes no file. Exits 1 if a record cannot be read or a note's capability is missing or unreadable. Also exits 1 if the requested capability file or the capabilities folder cannot be read. An invalid id or more than one id exits 2 without reading records. If a capability has neither a file nor readable notes, the journal lists the available ids. It exits 2 if all records could be read and 1 if any could not.")
    .usage('[capability] [--decisions] | --no-effect')
    .argument('[capability...]', 'the id of one capability; omit it to read the whole journal')
    .option('--decisions', 'show only noted decisions, not decision claims')
    .option('--no-effect', 'show only the changes noted as having no effect on users; not with a capability or --decisions')
    .configureOutput({
      outputError: () => { outError('ctxdoc: journal accepts one optional capability id and --decisions, or --no-effect with neither. Run:', { command: 'ctxdoc journal --help' }); },
    })
    .action(async (ids: string[], { decisions, effect }: { decisions?: boolean; effect: boolean }) => {
      if (!effect && (ids.length > 0 || decisions === true)) {
        outError('ctxdoc: --no-effect cannot be used with a capability or with --decisions: these changes belong to no capability and are not decisions. Run:',
          { command: 'ctxdoc journal --no-effect', indent: '  ' });
        exitCode = BAD_USAGE;
        return;
      }
      const store = await openStore('read');
      const [capability] = ids;
      const refusal = ids.length > 1 ? 'journal accepts only one capability id'
        : capability !== undefined && !validCapabilityId(capability) ? 'the capability id is not valid' : undefined;
      const problems = new Set<string>();
      const recorded = refusal === undefined ? await readRecorded(store).catch((error: unknown) => {
        if (!(error instanceof CommandError)) throw error;
        problems.add(error.message);
        return undefined;
      }) : undefined;
      for (const { file } of recorded?.notRead ?? []) problems.add(`${file} cannot be read as a change record`);
      const records = recorded?.records ?? [];
      const allNotes = effect ? notesOf(records) : [];
      const notes = capability === undefined ? allNotes : allNotes.filter((note) => note.capability === capability);
      let shown = 0;
      if (!effect) {
        const changes = noEffectsOf(records);
        shown = changes.length;
        changes.forEach((change) => { linesOfNoEffect(change).forEach(out); });
      } else if (capability !== undefined || notes.length > 0) {
        const files = await store.files('capability').catch((error: unknown) => {
          if (!(error instanceof CommandError)) throw error;
          problems.add(error.message);
          return undefined;
        });
        const byName = new Map(files?.map((file) => [file.name, file]));
        const capabilityChoices = (): string => {
          const { extension } = storeLayout.capability;
          const available = (files ?? []).flatMap(({ name }) => name.endsWith(extension)
            ? [name.slice(0, -extension.length)].filter(validCapabilityId) : []);
          return files === undefined ? 'Available capability ids could not be read.'
            : available.length === 0 ? 'There are no capabilities.' : `Available capability ids: ${available.join(', ')}`;
        };
        const refuseCapability = (message: string): void => {
          outError(`ctxdoc: ${message}.`, capabilityChoices(), 'For usage, run:', { command: 'ctxdoc journal --help' });
          exitCode = BAD_USAGE;
        };
        if (refusal !== undefined) {
          refuseCapability(refusal);
          return;
        }
        const labels = new Map<string, string>();
        const labelOf = (id: string): string => {
          const known = labels.get(id);
          if (known !== undefined) return known;
          const path = documentPath('capability', id);
          const file = byName.get(basename(path));
          const read = file?.ok === true ? parseDocument('capability', file.text) : undefined;
          const readable = read?.ok === true && read.value.id === id;
          const label = readable ? `${read.value.title} (${id})` : id;
          if (!readable && files !== undefined) {
            problems.add(`${path} ${file === undefined ? 'is missing' : 'cannot be read as this capability'}`);
          }
          labels.set(id, label);
          return label;
        };
        if (capability !== undefined && notes.length === 0) {
          const hasFile = byName.has(basename(documentPath('capability', capability)));
          if (hasFile) {
            labelOf(capability);
          } else if (problems.size === 0) {
            refuseCapability(`capability ${capability} does not exist`);
            return;
          }
          if (!hasFile && files !== undefined) {
            problems.add(`capability ${capability} has no file`);
            problems.add(capabilityChoices());
          }
        }
        for (const note of notes) {
          const label = labelOf(note.capability);
          if (decisions === true && note.kind !== 'decision') continue;
          shown += 1;
          const lines = linesOfNote(note);
          lines.splice(1, 0, `  Capability: ${label}`);
          lines.forEach(out);
        }
      }
      if (problems.size > 0) {
        outError(...[...problems].map((problem) => `ctxdoc: ${problem}`), 'ctxdoc: to see what to fix, run:', { command: 'ctxdoc lint' });
        exitCode = PROBLEMS_FOUND;
      } else if (shown === 0) {
        if (!effect) {
          out('No change has been noted as having no effect on users. To note one, run:');
          out({ command: 'ctxdoc note no-effect --help', indent: '  ' });
          return;
        }
        if (capability === undefined && decisions !== true && noEffectsOf(records).length > 0) {
          out('The only changes noted so far are marked as having no effect on users. To read them, run:');
          out({ command: 'ctxdoc journal --no-effect', indent: '  ' });
          return;
        }
        const scope = capability === undefined ? '' : ` for ${capability}`;
        out(decisions === true ? `No decisions noted${scope} yet. To note one, run:` : `No notes${scope} yet. To add one, run:`);
        out(decisions === true ? { command: 'ctxdoc note decision --help' } : { command: 'ctxdoc note --help' });
      }
    });

  program
    .command('render')
    .description('write the product and technical views of one capability, or of all, with the claims that are in doubt now or not checked, and why')
    .argument('[capability]', 'the capability id')
    .action(async (capabilityId: string | undefined) => {
      const { context, notLookedAt } = await codeToShow(await openStore('write'));
      const { views, claims } = await renderStoreViews(context, capabilityId);
      for (const view of views) out(`Wrote ${documentPath('view', view)}`);
      if (notLookedAt !== undefined && claims > 0) out(`${codeNotLookedAt}: ${notLookedAt}`);
    });

  program
    .command('lint')
    .description('check every file of the store, and name what is wrong in it or missing from it, with what to do; exit 1 on an error, not on notes about retired claims. Changes no file')
    .option('--json', 'print JSON')
    .action(async (options: { json?: boolean }) => {
      const store = openFolder(await findStore('read'));
      const problems = await lintStore(store);
      const hasErrors = problems.some(({ note }) => note !== true);
      if (options.json === true) {
        outJson(problems);
      } else {
        problems.forEach(printProblem);
        if (hasErrors) (await whatToMend(store)).forEach(out);
      }
      exitCode = hasErrors ? PROBLEMS_FOUND : DONE;
    });

  try {
    await program.parseAsync([...argv], { from: 'user' });
    return stopCode ?? exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      // Commander has already printed its message or the help.
      return error.exitCode === 0 ? DONE : BAD_USAGE;
    }
    if (error instanceof InheritedStoreError) {
      outError(`ctxdoc: ${error.message}`, ...error.advice);
      return BAD_USAGE;
    }
    if (error instanceof CommandError) {
      const message = `ctxdoc: ${error.message}`;
      const problems = error.problems.map((problem) => `  ${problem}`);
      if (error instanceof NoteCapabilityError) {
        outError(...problems, message, { command: 'ctxdoc capability add --help' });
      } else {
        outError(message, ...problems);
      }
      if (error instanceof StoreToMendError && opened !== undefined) outError(...(await whatToMend(opened).catch(notWhatToMend)));
      return stopCode ?? BAD_USAGE;
    }
    if (error instanceof InvalidStoreIdError) {
      outError(`ctxdoc: ${error.message}`);
      return BAD_USAGE;
    }
    outError('ctxdoc: unexpected error. This is a bug in ContextDoc, not in your store or in how you called it.', ...detailsOf(error));
    return BUG;
  }
}

function validCapabilityId(id: string): boolean {
  try {
    assertCapabilityId(id);
    return true;
  } catch (error) {
    if (error instanceof CommandError) return false;
    throw error;
  }
}

/**
 * The terminal to ask in, or why nobody can be asked (ADR-0024, "How a person answers"). An agent is told first that a person has to
 * do it, also when it has no terminal. This stops slips and shortcuts, and not whoever wants to get past it.
 */
function whereAPersonIs(environment: CliEnvironment, command: string): Terminal {
  const at = personAt(environment, command);
  if ('why' in at) throw new CommandError(`${at.why}. Nothing was saved: ${at.todo}`);
  return at.terminal;
}

function knownAgent(env: CliEnvironment['env']): boolean {
  return env['CLAUDE_CODE_CHILD_SESSION'] !== undefined || env['CODEX_CI'] !== undefined;
}

const singleNoteOptions: readonly string[] = ['--text', '--why', '--why-unknown', '--agent'];
const decisionOptions: readonly string[] = [...singleNoteOptions, '--replaces'];
const reasonOptions: readonly string[] = ['--why', '--agent'];
const replacesValueNeeded = `--replaces needs an id. Nothing was saved: run ${inlineCommand('ctxdoc journal --decisions')} and give the id of a noted decision`;

function noteUsage(kind: 'change' | 'decision' | 'reason' | 'no-effect', message: string): Line[] {
  const help = { command: `ctxdoc note ${kind} --help` };
  if (kind === 'change' && message.startsWith("error: unknown option '--alternative'")) {
    return ['ctxdoc: --alternative is not accepted by note change. Nothing was saved'];
  }
  if (kind === 'change' && /^error: unknown option '--replaces['=]/.test(message)) {
    return [`ctxdoc: --replaces is not accepted by note change. Nothing was saved: use ${inlineCommand('ctxdoc note decision')} to replace a decision`];
  }
  if (kind === 'decision' && message.startsWith("error: option '--replaces <id>' argument missing")) {
    return [`ctxdoc: ${replacesValueNeeded}`];
  }
  if (message.startsWith('error: too many arguments') || message.startsWith('error: unknown option')) {
    if (kind === 'no-effect') {
      return ['ctxdoc: note no-effect takes no capability and no reason, and its text goes between quotes. Nothing was saved. For the options, run:',
        { ...help, indent: '  ' }];
    }
    return ['ctxdoc: put each text between quotes. Nothing was saved. For the options, run:', help];
  }
  return kind === 'reason' ? [...usageError(message), 'Nothing was saved. For the options, run:', help] : usageError(message);
}

function assertAnswerClaimId(claimId: string): void {
  if (holdsEmail(withoutNotSeen(claimId))) {
    throw new CommandError(`the claim id is not valid. Nothing was saved: give the claim id as ${inlineCommand('ctxdoc show')} prints it, and put the reason between quotes`);
  }
  assertClaimId(claimId);
}

function noteOptionsOnce(command: Command, flags: readonly string[], decision: boolean): void {
  const seen = new Set<string>();
  for (const flag of flags) {
    command.on(`option:${flag.slice(2)}`, () => {
      if (seen.has(flag)) {
        const advice = decision ? ' Only --alternative can be repeated.' : ' Give it only once.';
        throw new CommandError(`${flag} was given twice. Nothing was saved.${advice}`);
      }
      seen.add(flag);
    });
  }
}

function noteTextValue(option: '--text' | '--why' | '--alternative' | '--agent', value: string, decision: boolean | 'reason'): string {
  const flag = decision === true ? /^--(?:agent|why|text|alternative|help)|^-h$/ : /^--(?:agent|why|text)/;
  const [name = ''] = value.split('=', 1);
  const options = decision === 'reason' ? reasonOptions : decision ? decisionOptions : singleNoteOptions;
  const isOption = options.includes(name) || name === '--help' || name === '-h' || (decision === true && name === '--alternative');
  const consumed = option === '--agent' || decision === 'reason' || (decision && name === '--replaces')
    ? (isOption ? name : undefined) : flag.exec(value)?.[0];
  if (consumed !== undefined) {
    throw new CommandError(`missing a value for ${option} before ${consumed}. Nothing was saved: give each text between quotes`);
  }
  return value;
}

function actorOfNote(environment: CliEnvironment, name: string | undefined): Promise<Actor> | Actor {
  if (name !== undefined) return { type: 'agent', name };
  const { env, terminal } = environment;
  const inTerminal = terminal?.input === true || terminal?.columns('stdout') !== undefined;
  if (knownAgent(env) || (env['CLAUDECODE'] !== undefined && !inTerminal)) {
    throw new CommandError('an agent started this, or it runs in a terminal that an agent opened, and it does not say which one. Nothing was saved: give its name with --agent <name>, or --agent unknown if nobody knows it. A person can run it in a terminal that no agent opened');
  }
  return currentActor(environment, '; an agent gives its name with --agent <name>');
}

function personAt({ env, terminal }: CliEnvironment, command: string): { terminal: Terminal } | { why: string; todo: string } {
  if (knownAgent(env)) {
    return {
      why: 'a person has to answer this, and it was started by an agent, or in a terminal that an agent opened',
      todo: 'a person can run it in a terminal that no agent opened',
    };
  }
  const missing = [
    ...(terminal?.input === true ? [] : ['its input']),
    ...(terminal?.columns('stdout') === undefined ? ['its output'] : []),
  ];
  if (terminal === undefined || missing.length > 0) {
    // With no terminal it is most often a script or an agent that reads this, and it could put one there by itself. So it says who
    // has to run it: all but the command that starts the list are only for somebody who is on it.
    const who = command === 'people start' ? 'a person' : `a person who is on the list of who can answer, which ${inlineCommand('ctxdoc people')} shows,`;
    return {
      why: `${command} asks a question and waits for the answer in a terminal, and ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not one`,
      todo: `${who} has to run it in a terminal, with no pipe and no file`,
    };
  }
  return { terminal };
}

/** Said after starting the list or changing it. Files are given as the person sees them from where they are. */
function whatToCommit(files: readonly string[], what = 'the list'): string {
  const [these, they] = files.length === 1 ? ['this file', 'it is'] : ['these files', 'they are'];
  return `Add ${these} to a commit: ${files.length === 1 ? files.join('') : listWith('and', files)}. Until ${they} there, ${what} does not count on the other computers.`;
}

/** What was refused has been said, so when what to do cannot be found out, lint is what says why. */
function notWhatToMend(error: unknown): Line[] {
  if (error instanceof CommandError) return [`${inlineCommand('ctxdoc lint')} says what to do.`];
  throw error;
}

function textOfLines(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join('');
}

/** An error of commander, which repeats what was typed. Its suggestion is the only line break that is its own. */
function usageError(message: string): string[] {
  const [suggestion = '\n'] = /\n\(Did you mean [^\n]*\)\n$/.exec(message) ?? [];
  return [message.slice(0, -suggestion.length), suggestion.trim()].filter((line) => line !== '');
}

/** An unexpected error and where it happened. The line breaks of its message are marked later, and those of its stack are kept. */
function detailsOf(error: unknown): string[] {
  if (!(error instanceof Error)) return [String(error)];
  const { name, message, stack = '' } = error;
  const calls = stack.slice(stack.indexOf(message) + message.length).split('\n').slice(1);
  return [`${name}: ${message}`, ...calls];
}

/** For jsonOf: an author in a file of an earlier version may have an e-mail, which is not printed. */
function withoutEmail(key: string, value: unknown): unknown {
  return key === 'email' ? undefined : value;
}

/** A claim as show prints it: whether it is tied to no code, why it is in doubt or not checked, what else has to be reviewed, and the code and the tests it is tied to. */
function claimLines(claim: ShownClaim): string[] {
  const { id, kind, audience, text, anchors, tests = [] } = claim;
  return [
    `- ${id} [${statusInWords(claim)}] ${kind}, ${audience}: ${text}`,
    ...linesOfWhy(claim).map((line) => `  - ${line}`),
    ...anchors.map(({ target, mode }) => `  - Code (${modeNames[mode]}): ${target}`),
    ...tests.map((test) => {
      const said = [test.strength ?? [], isAccepted(test) ? 'accepted' : []].flat().join(', ');
      return `  - Test${said === '' ? '' : ` (${said})`}: ${test.target}`;
    }),
  ];
}

/** What a person has to know of a signature: a change that it does not see, or that it sees them all. */
function notesOnSignature({ target, leavesOut, returnsNotWritten = [] }: CodeLink): string[] {
  const notes: string[] = [];
  if (leavesOut === false) notes.push(`${target}: its signature is all of it, so any change in it will be noticed, as without --signature`);
  const [only, ...others] = returnsNotWritten.map(String);
  if (only !== undefined) {
    notes.push(
      others.length === 0
        ? `${target}: line ${only} does not write the type it returns, so a change in what it returns will not be noticed`
        : `${target}: lines ${listWith('and', [only, ...others])} do not write the type they return, so a change in what they return will not be noticed`,
    );
  }
  return notes;
}

/** The two halves of one property, which nobody would call two things. */
function isGetterWithSetter(pieces: readonly AnchorPiece[]): boolean {
  const kinds = pieces.map(({ kind }) => kind).sort().join();
  return kinds === 'getter,setter' || kinds === 'static getter,static setter';
}

/** The code of a repository. A file that cannot be read is reported as such, not as a bug. */
function openCode(root: string): Anchoring & CodeText {
  const anchoring = createAnchoring(root);
  const fromRoot = async <T>(asked: Promise<T>): Promise<T> => {
    try {
      return await asked;
    } catch (error) {
      throw reported(error, (path) => placeIn(root, path));
    }
  };
  return {
    resolve: (target, rules) => fromRoot(anchoring.resolve(target, rules)),
    resolveSignature: (target, rules) => fromRoot(anchoring.resolveSignature(target, rules)),
    resolveFile: (path, rules) => fromRoot(anchoring.resolveFile(path, rules)),
    resolveTest: (target, rules) => fromRoot(anchoring.resolveTest(target, rules)),
    textOf: (path, symbol) => fromRoot(anchoring.textOf(path, symbol)),
    textOfTest: (path, title) => fromRoot(anchoring.textOfTest(path, title)),
  };
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseSource(value: string): SourceRef {
  const colon = value.indexOf(':');
  if (colon <= 0 || colon === value.length - 1) {
    throw new CommandError(`--source must be <type>:<ref>, for example ticket:SHOP-12; got ${JSON.stringify(value)}`);
  }
  return { type: value.slice(0, colon) as SourceRef['type'], ref: value.slice(colon + 1) };
}

/** The strength comes first and is never assumed: only a person knows what a test proves (ADR-0012). */
function parseTest(value: string): TestToLink {
  const colon = value.indexOf(':');
  const strength = testStrengths.find((name) => name === value.slice(0, colon));
  if (strength === undefined || colon === value.length - 1) {
    throw new CommandError(
      `--test must be <strength>:<path>#<title>, and the strength is ${listOr(testStrengths)}; got ${JSON.stringify(value)}`,
    );
  }
  return { target: value.slice(colon + 1), strength };
}

// The person is the actor: CONTEXTDOC_ACTOR_NAME when set, else the name in git config. Nothing else is asked.
async function currentActor(environment: CliEnvironment, noteAdvice = ''): Promise<Actor> {
  const variable = environment.env['CONTEXTDOC_ACTOR_NAME'];
  const fromVariable = nonEmpty(variable) === undefined ? undefined : variable;
  const given = fromVariable ?? (await environment.git.config('user.name'));
  if (given === undefined) {
    throw new CommandError(`no name to record you as the author: set git config user.name, or CONTEXTDOC_ACTOR_NAME${noteAdvice}`);
  }
  // The core refuses both too, but only here is it known which setting to correct.
  const setting = fromVariable === undefined ? 'git config user.name' : 'CONTEXTDOC_ACTOR_NAME';
  const why = whyNotOneLine(given);
  if (why !== undefined) {
    throw new CommandError(`${setting} ${why}. Nothing was saved`);
  }
  // Only the spaces around it: trim() would also take away an invisible character.
  const name = given.replace(/^\p{Zs}+|\p{Zs}+$/gu, '');
  if (holdsEmail(name)) {
    throw new CommandError(`${setting} holds an e-mail, and only names are stored. Nothing was saved: set it to your name and surname`);
  }
  return { type: 'human', name };
}

function totalOf(summary: CapabilitySummary): number {
  return statusOrder.reduce((sum, status) => sum + summary.claims[status], 0);
}

function claimCounts(summary: CapabilitySummary): string {
  const total = totalOf(summary);
  if (total === 0) {
    return 'no claims';
  }
  const byStatus = statusOrder
    .filter((status) => summary.claims[status] > 0)
    .map((status) => `${String(summary.claims[status])} ${status}`)
    .join(', ');
  return `${String(total)} ${total === 1 ? 'claim' : 'claims'}: ${byStatus}`;
}

/** a, b or c */
function listOr(items: readonly string[]): string {
  return listWith('or', items);
}

function listWith(word: 'and' | 'or', items: readonly string[]): string {
  return `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1) ?? ''}`;
}

function listOrNone(items: readonly string[]): string {
  return items.length === 0 ? 'none' : items.join(', ');
}
