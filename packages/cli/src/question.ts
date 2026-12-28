import { documentPath, oneInEachLine, storeLayout, type AnchorMode, type ChangePeopleQuestion, type Claim, type ConfirmQuestion, type StartPeopleQuestion, type TestInQuestion } from '@contextdoc/core';
import { linesOfCodeFor } from './lines.js';

/** What counts of the code that a claim is tied to (ADR-0022). */
export const modeNames: Readonly<Record<AnchorMode, string>> = { body: 'whole piece', signature: 'signature', file: 'whole file' };

/** How a question is printed: a line of the tool, and code, which is ready to print as it is. */
export interface QuestionPrinter {
  line: (line: string) => void;
  code: (lines: readonly string[]) => void;
  columns: number | undefined;
}

// Each one is one line and is understood alone: after Ctrl-Z and fg it is written again, and what was printed before it is not.
export const confirmPrompt = (claim: string): string => `Confirm ${claim}? Only y or yes confirms it: `;
export const startPrompt = 'Start the list of who can answer? Only y or yes starts it: ';
/** It says how many people, also of those who stay out without being named, because it is what is read, and a name given without quotes is several. */
export function changePrompt({ change, names, now, out }: ChangePeopleQuestion): string {
  const others = `, and leave ${String(out.length)} ${out.length === 1 ? 'other' : 'others'} out of it? Only y or yes does both: `;
  if (change === 'remove') return `Remove ${countOfPeople(names)} from the list of who can answer${out.length === 0 ? '? Only y or yes removes them: ' : others}`;
  const comeIn = names.filter((one) => !now.includes(one));
  // While the last records do not say the same, a change that adds nobody can still settle them.
  if (comeIn.length === 0) return `Settle the list of who can answer as it is shown, and leave ${countOfPeople(out)} out of it? Only y or yes does both: `;
  return `Add ${countOfPeople(comeIn)} to the list of who can answer${out.length === 0 ? '? Only y or yes adds them: ' : others}`;
}

const countOfPeople = (names: readonly string[]): string => `${String(names.length)} ${names.length === 1 ? 'person' : 'people'}`;

const whatTheListIs =
  'Whoever is on it can confirm claims. Being on it is a name in git: whoever has that name in git config user.name can answer. It avoids slips and shortcuts, and does not prove who answered.';
const wholeList = 'The whole list of who can answer for the claims, as a yes leaves it:';

const forAgents = 'A person has to answer this. If you are an agent, stop and ask them to run it.';

/**
 * All that a person has to see before confirming a claim (ADR-0024, "How a person answers"). Nothing is cut. As whom
 * they answer comes last, right before what is asked, so that it is on the screen however long the rest is.
 */
export function printQuestion({ capability, claim, code, tests, name, list }: ConfirmQuestion, { line, code: codeOut, columns }: QuestionPrinter): void {
  line(forAgents);
  line('');
  line(`Claim ${claim.id} of ${documentPath('capability', capability)}: ${claim.text}`);
  line(`  Kind: ${claim.kind}`);
  line(`  Audience: ${claim.audience}`);
  claim.alternatives?.forEach((alternative) => { line(`  Rejected: ${alternative}`); });
  line(`  Written by: ${writtenBy(claim)}`);
  claim.sources.forEach(({ type, ref, note }) => {
    line(`  Source: ${type}:${ref}`);
    if (note !== undefined) line(`  Note of that source: ${note}`);
  });
  line('');
  if (code.length === 0) line('Code: none');
  code.forEach(({ target, mode, passages }) => {
    line(`Code (${modeNames[mode]}): ${target}`);
    if (mode === 'signature') line('  Only the signature counts: a later change in the rest of it will not be noticed.');
    codeOut(linesOfCodeFor(passages, columns));
    line('');
  });
  if (tests.length === 0) line('Tests: none');
  tests.forEach((test) => {
    const { target, strength, changed, passages, whyNotAccepted } = test;
    const proves = strength === undefined ? 'nobody said how much it proves' : `said to prove: ${strength}`;
    line(`Test (${proves}): ${target}${whyNotAccepted === undefined ? '' : `: ${whyNotAccepted}`}`);
    if (whyNotAccepted !== undefined) line('  A yes does not accept this test.');
    if (changed) line('  This test, or something around it in its file, has changed since it was linked. A yes accepts it as it is here.');
    codeOut(linesOfCodeFor(passages, columns));
    line('');
  });
  line('Who can answer:');
  oneInEachLine(list).forEach(line);
  line(`A yes confirms this claim${whatIsAccepted(tests)}, with your name and the date.`);
  line(answersAs(name));
}

/** All that a person has to see before starting the list of who can answer. As whom they answer comes last here too. */
export function printStartQuestion({ name, list, out, last, answered }: StartPeopleQuestion, line: (line: string) => void): void {
  line(forAgents);
  line('');
  if (answered.length > 0) {
    if (last.length === 0) {
      line(`Somebody has already answered here, and there is no list. If the project had one, do not start another: put its change record back from git, in ${storeLayout.change.folder}/, and run this again if it is still needed.`);
    }
    line('Who has answered:');
    oneInEachLine(answered).forEach(line);
    line('');
  }
  line(wholeList);
  oneInEachLine(list).forEach(line);
  if (out.length > 0) line('Not on it, and they are in one of its last records:');
  oneInEachLine(out).forEach(line);
  line('');
  line(whatTheListIs);
  line('The names are kept in the files of the store, and go into git with them.');
  line(answersAs(name));
}

/** All that a person has to see before adding people to the list of who can answer, or taking them out. As whom they answer comes last here too. */
export function printChangeQuestion({ change, names, name, now, list, takenOutBefore, answered, out, youStayOut, alike, nothingSeen }: ChangePeopleQuestion, line: (line: string) => void): void {
  const those = (title: string, its: readonly string[]): void => {
    if (its.length > 0) [title, ...oneInEachLine(its)].forEach(line);
  };
  line(forAgents);
  line('');
  those(wholeList, list);
  if (change === 'add') {
    those('Who comes in:', names.filter((one) => !now.includes(one)));
    those(`Look well at ${takenOutBefore.length === 1 ? 'this one' : 'these'}, because a change of the list took them out before:`, takenOutBefore);
    those('Already answered here, and what they answered counts after a yes:', answered);
    those('Named, and already in all its last records:', names.filter((one) => now.includes(one)));
  } else {
    those('Who is taken out:', names);
  }
  those('Who stays out because they are not in all its last records, and this command does not name them:', out);
  alike.forEach((two) => { those('Look well at these two, because only capital letters or characters that are not seen tell them apart:', [two.name, two.like]); });
  those(`Look well at ${nothingSeen.length === 1 ? 'this one, because nothing of it' : 'these, because nothing of them'} is seen:`, nothingSeen);
  line('');
  line(change === 'add' ? whatTheListIs : 'What was confirmed stays confirmed, with the name of whoever did it.');
  line(`The names stay in the files of ${storeLayout.change.folder}/ and in the history of git, also after somebody leaves the list.`);
  if (youStayOut) line('You are one of those who go out: after a yes you will not be able to answer any more.');
  line(answersAs(name));
}

function answersAs(name: string): string {
  return `You answer as ${name}, the name in git config user.name.`;
}

function writtenBy({ provenance: { recordedBy, recordedAt } }: Claim): string {
  const { type, name, model } = recordedBy;
  const on = `on ${recordedAt.slice(0, 10)}`;
  if (type === 'human') return `${name} ${on}`;
  return `an agent, ${name}${model === undefined ? '' : ` (${model})`}, ${on}`;
}

function whatIsAccepted(tests: readonly TestInQuestion[]): string {
  const [all, accepted] = [tests.length, tests.filter(({ whyNotAccepted }) => whyNotAccepted === undefined).length];
  if (all === 0) return '';
  if (accepted === 0) return all === 1 ? ' and does not accept its test' : ` and accepts none of its ${String(all)} tests`;
  if (accepted === all) return all === 1 ? ' and accepts its test' : ` and accepts its ${String(all)} tests`;
  return ` and accepts ${String(accepted)} of its ${String(all)} tests`;
}
