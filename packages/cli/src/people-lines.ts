import { inlineCommand, oneInEachLine, shellQuote, visible, type LintProblem, type ShownPeople } from '@contextdoc/core';
import type { Line } from './lines.js';

/** Something that is wrong in the store, with each name that it is about in a line of its own. */
export function linesOfProblem({ file, problem, names = [], note }: LintProblem): string[] {
  return [`${file}: ${note === true ? 'Note: ' : ''}${problem}`, ...oneInEachLine(names)];
}

/** The list of who can answer, as people prints it. */
export function linesOfPeople({ list, last, lastDiffer, toMend, notInAll, inGit }: ShownPeople, platform: NodeJS.Platform): Line[] {
  const title = toMend.length === 0 ? 'Who can answer for the claims' : 'Who is on the list of who can answer for the claims, by the change records that can be taken as good';
  return [
    ...(list.length > 0 ? [`${title}:`, ...oneInEachLine(list)] : []),
    ...(list.length === 0 && toMend.length > 0 ? [`${title}: nobody`] : []),
    ...(list.length === 0 && toMend.length === 0 && last.length === 0
      ? [`Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ${inlineCommand('ctxdoc people start')}`]
      : []),
    ...(last.length > 0 ? [`${last.length === 1 ? 'Last change' : 'Last changes'} of the list: ${last.map(({ file }) => file).join(', ')}`] : []),
    ...(lastDiffer === undefined ? [] : linesOfProblem(lastDiffer)),
    ...(toMend.length === 0
      ? []
      : [`Nobody can answer until this is mended, and then the list can be another one. ${inlineCommand('ctxdoc lint')} says what to do:`, ...toMend.map(({ file, problem }) => `  ${file}: ${problem}`)]),
    ...linesOfWho(inGit, list, notInAll, toMend.length > 0, platform),
  ];
}

function linesOfWho(inGit: ShownPeople['inGit'], list: readonly string[], notInAll: readonly string[], isToMend: boolean, platform: NodeJS.Platform): Line[] {
  if ('problem' in inGit) return [`Nobody can tell whether you are on it: ${inGit.problem}`];
  const { name, onTheList } = inGit;
  if (onTheList) return [`You are on it as ${name}, the name in git config user.name.`];
  if (list.length === 0) {
    const its = `The name in git config user.name is ${name}`;
    if (isToMend || notInAll.length === 0 || notInAll.includes(name)) return [`${its}.`];
    return [
      `${its}, which is in none of the last records of the list.`,
      'If you are in one of them with a name that you had before in git, only that one can start the list again. To go on with the new one:',
      ...stepsToGoOnAs(name, platform, [{ what: 'Start the list again, and answer y', command: 'ctxdoc people start' }]),
      `If not, take no name of the list: ask one of those who can start it again to do it, and then to add you with ${inlineCommand('ctxdoc people add')}.`,
    ];
  }
  const notOnIt = `You are not on it: git config user.name is ${name}`;
  if (isToMend) return [`${notOnIt}.`];
  if (notInAll.includes(name)) {
    return [`${notOnIt}, which is in one of its last records and not in all of them.`, `To be on it, ask somebody who can answer to add you with ${inlineCommand('ctxdoc people add')}.`];
  }
  return [`${notOnIt}.`, ...linesToGoOnAs(name, platform)];
}

/**
 * For whoever changed their name in git. Nobody can tell whether they did, so it is said as a condition, and anybody else, also whoever was
 * taken out of the list, is told to take no name of it. A command has the name only when a shell and whoever copies it read the same.
 */
function linesToGoOnAs(name: string, platform: NodeJS.Platform): Line[] {
  return [
    'If you are on it with a name that you had before in git, only that one can answer. To go on with the new one:',
    ...stepsToGoOnAs(name, platform),
    `If not, take no name of the list: ask somebody who is on it to answer, or to add you with ${inlineCommand('ctxdoc people add')}. If you were taken out of it, ask them to add you again.`,
  ];
}

/** Every step to the end, with those that go between putting the old name back and adding the new one. */
function stepsToGoOnAs(name: string, platform: NodeJS.Platform, between: readonly { what: string; command: string }[] = []): Line[] {
  const [quoted, quotes, read] = [quotedFor(platform, name), quotesOf(platform), whatAShellReads(platform, name)];
  // No kind of quotes is promised for a name that they cannot write.
  const its = read === undefined ? `the name between ${quotes}` : 'that name';
  // After --, a name that starts with a hyphen is not read as an option. Git needs nothing for that.
  const add = { command: `ctxdoc people add${name.startsWith('-') ? ' --' : ''}` };
  const step = (what: string, line: { command: string }, andThen = ''): Line[] => {
    const { command } = line;
    if (quoted !== undefined) return [`${what}${andThen}:`, { command: `${command} ${quoted}` }];
    return [`${what}, with ${line === add ? inlineCommand(command) : command} and ${its}${andThen}.`];
  };
  const at = (index: number): string => `  ${String(between.length + index)}.`;
  return [
    `  1. Put back the one that you had, with git config user.name and that name between ${quotes}.`,
    ...between.flatMap(({ what, command }, index): Line[] => [`  ${String(index + 2)}. ${what}:`, { command }]),
    ...step(`${at(2)} Add the new one`, add, ', and answer y'),
    ...step(`${at(3)} Set the new one again`, { command: 'git config user.name' }),
    ...(read === undefined ? [] : [`  A shell can read this of that name as something else, also between ${quotes}: ${read}. How to write it is not the same in cmd, PowerShell and Git Bash.`]),
    ...(platform === 'win32' && name.startsWith('-') ? ['  PowerShell can take away the --, so add the new one in cmd or in Git Bash.'] : []),
    `  The one that you had stays on the list until somebody on it takes it out with ${inlineCommand('ctxdoc people remove')}.`,
  ];
}

/** In cmd, single quotes are letters like any other. */
function quotesOf(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'double quotes' : 'quotes';
}

/** What cmd, PowerShell or Git Bash can read as something else in a name between double quotes. PowerShell takes the curved ones as double quotes too. */
function whatAShellReads(platform: NodeJS.Platform, name: string): string | undefined {
  if (platform !== 'win32') return undefined;
  const its = [...new Set(name.match(/["$`%!\\\u201C\u201D\u201E]/g) ?? [])];
  // Git Bash takes it for a folder.
  if (name.startsWith('/')) its.push('the / that it starts with');
  return its.length < 2 ? its[0] : `${its.slice(0, -1).join(', ')} and ${its.at(-1) ?? ''}`;
}

/** The name for a command, or none when some shell of that system could read another one. */
function quotedFor(platform: NodeJS.Platform, name: string): string | undefined {
  if (name.includes('\\') || visible(name) !== name) return undefined;
  if (platform !== 'win32') return shellQuote(name);
  // Nobody knows if it is cmd, PowerShell or Git Bash, so only what is a plain character between double quotes in the three.
  // Not with a hyphen first: PowerShell can take away the -- that it needs before.
  return /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'-]*$/u.test(name) ? `"${name}"` : undefined;
}
