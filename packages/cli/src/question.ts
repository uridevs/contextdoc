import { documentPath, oneInEachLine, storeLayout, type AnchorMode, type Claim, type ConfirmQuestion, type StartPeopleQuestion, type TestInQuestion } from '@contextdoc/core';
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
  line('The whole list of who can answer for the claims, as a yes leaves it:');
  oneInEachLine(list).forEach(line);
  if (out.length > 0) line('Not on it, and they are in one of its last records:');
  oneInEachLine(out).forEach(line);
  line('');
  line('Whoever is on it can confirm claims. Being on it is a name in git: whoever has that name in git config user.name can answer. It avoids slips and shortcuts, and does not prove who answered.');
  line('The names are kept in the files of the store, and go into git with them.');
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
