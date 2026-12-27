import { oneInEachLine, visible, type LintProblem, type ShownPeople } from '@contextdoc/core';
import type { Line } from './lines.js';

/** Something that is wrong in the store, with each name that it is about in a line of its own. */
export function linesOfProblem({ file, problem, names = [] }: LintProblem): string[] {
  return [`${file}: ${problem}`, ...oneInEachLine(names)];
}

/** The list of who can answer, as people prints it. */
export function linesOfPeople({ list, last, lastDiffer, toMend, notInAll, inGit }: ShownPeople): Line[] {
  const title = toMend.length === 0 ? 'Who can answer for the claims' : 'Who is on the list of who can answer for the claims, by the change records that can be taken as good';
  return [
    ...(list.length > 0 ? [`${title}:`, ...oneInEachLine(list)] : []),
    ...(list.length === 0 && toMend.length > 0 ? [`${title}: nobody`] : []),
    ...(list.length === 0 && toMend.length === 0 && last.length === 0
      ? ['Nobody is on the list: if the project had one, put its change records back from git, and if not, start it with ctxdoc people start']
      : []),
    ...(last.length > 0 ? [`${last.length === 1 ? 'Last change' : 'Last changes'} of the list: ${last.map(({ file }) => file).join(', ')}`] : []),
    ...(lastDiffer === undefined ? [] : linesOfProblem(lastDiffer)),
    ...(toMend.length === 0
      ? []
      : ['Nobody can answer until this is mended, and then the list can be another one. ctxdoc lint says what to do:', ...toMend.map(({ file, problem }) => `  ${file}: ${problem}`)]),
    ...linesOfWho(inGit, list, notInAll, toMend.length > 0),
  ];
}

function linesOfWho(inGit: ShownPeople['inGit'], list: readonly string[], notInAll: readonly string[], isToMend: boolean): Line[] {
  if ('problem' in inGit) return [`Nobody can tell whether you are on it: ${inGit.problem}`];
  const { name, onTheList } = inGit;
  if (onTheList) return [`You are on it as ${name}, the name in git config user.name.`];
  if (list.length === 0) return [`The name in git config user.name is ${name}.`];
  const notOnIt = `You are not on it: git config user.name is ${name}`;
  if (isToMend) return [`${notOnIt}.`];
  if (notInAll.includes(name)) {
    return [`${notOnIt}, which is in one of its last records and not in all of them.`, 'To be on it, ask somebody who can answer to add you with ctxdoc people add.'];
  }
  return [`${notOnIt}.`, ...linesToGoOnAs(name)];
}

/**
 * For whoever changed their name in git. Nobody can tell whether they did, so it is said as a condition, and whoever never was on the list is
 * not told to take a name of it. A command has the name only when a shell and whoever copies it read the same.
 */
function linesToGoOnAs(name: string): Line[] {
  const quoted = name.includes('\\') || visible(name) !== name ? undefined : `'${name.replaceAll("'", "'\\''")}'`;
  // After --, a name that starts with a hyphen is not read as an option. Git needs nothing for that.
  const add = name.startsWith('-') ? 'ctxdoc people add --' : 'ctxdoc people add';
  const step = (what: string, command: string, andThen = ''): Line[] =>
    quoted === undefined ? [`${what}, with ${command} and the name between quotes${andThen}.`] : [`${what}${andThen}:`, { command: `${command} ${quoted}` }];
  return [
    'If you are on it with a name that you had before in git, only that one can answer. To go on with the new one:',
    '  1. Put back the one that you had, with git config user.name and that name between quotes.',
    ...step('  2. Add the new one', add, ', and answer y'),
    ...step('  3. Set the new one again', 'git config user.name'),
    '  The one that you had stays on the list until somebody on it takes it out with ctxdoc people remove.',
    'If you never were on it, take no name of the list: ask somebody who is on it to answer, or to add you with ctxdoc people add.',
  ];
}
