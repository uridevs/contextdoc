import { oneInEachLine, type LintProblem, type ShownPeople } from '@contextdoc/core';

/** Something that is wrong in the store, with each name that it is about in a line of its own. */
export function linesOfProblem({ file, problem, names = [] }: LintProblem): string[] {
  return [`${file}: ${problem}`, ...oneInEachLine(names)];
}

/** The list of who can answer, as people prints it. */
export function linesOfPeople({ list, last, lastDiffer, toMend, inGit }: ShownPeople): string[] {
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
    lineOfWho(inGit, list),
  ];
}

function lineOfWho(inGit: ShownPeople['inGit'], list: readonly string[]): string {
  if ('problem' in inGit) return `Nobody can tell whether you are on it: ${inGit.problem}`;
  if (inGit.onTheList) return `You are on it as ${inGit.name}, the name in git config user.name.`;
  if (list.length === 0) return `The name in git config user.name is ${inGit.name}.`;
  return `You are not on it: git config user.name is ${inGit.name}. If you are on it with a name that you had before in git, put that one back. If not, ask one of them to answer.`;
}
