import { inlineCommand } from '@contextdoc/core';
import {
  documentPath,
  isNotTied,
  oneInEachLine,
  statusInWords,
  storeLayout,
  type AnchorMode,
  type ChangePeopleQuestion,
  type Claim,
  type ConfirmQuestion,
  type LostOfTheList,
  type RetireQuestion,
  type StartPeopleQuestion,
  type TestInQuestion,
  type TestStrength,
  type TiesInQuestion,
  type TieNow,
  type UnlinkQuestion,
} from '@contextdoc/core';
import { codeFor, type Colours } from './colours.js';
import type { Line } from './lines.js';
import { andStoresLost, compareClaimTexts, linesOfLost, linesOfLostCorrections, linesOfLostRecords, lookalikeTexts, lostCorrectionCount } from './lost-lines.js';

/** What counts of the code that a claim is tied to (ADR-0022). */
export const modeNames: Readonly<Record<AnchorMode, string>> = { body: 'whole piece', signature: 'signature', file: 'whole file' };

/** How a question is printed: a line of the tool, and code, which is ready to print as it is. */
export interface QuestionPrinter {
  line: (line: string) => void;
  code: (lines: readonly string[]) => void;
  columns: number | undefined;
}

// Each one is one line and is understood alone: after Ctrl-Z and fg it is written again, and what was printed before it is not.
export const confirmPrompt = ({ claim: { id }, tests, lost }: ConfirmQuestion): string =>
  lost.length === 0 ? `Confirm ${id}? Only y or yes confirms it: ` : promptOf([`Confirm ${id}`, ...testsAccepted(tests), ...andStoresLost(lost)], 'confirms it');
export const startPrompt = ({ lost }: StartPeopleQuestion): string => promptOf(['Start the list of who can answer', ...andStoresLost(lost)], 'starts it');
/** It says how many people, also of those who stay out without being named, because it is what is read, and a name given without quotes is several. */
export function changePrompt({ change, names, now, out, lost }: ChangePeopleQuestion): string {
  const others = out.length === 0 ? [] : [`leave ${String(out.length)} ${out.length === 1 ? 'other' : 'others'} out of it`];
  const isLost = andStoresLost(lost);
  if (change === 'remove') return promptOf([`Remove ${countOfPeople(names)} from the list of who can answer`, ...others, ...isLost], 'removes them');
  const comeIn = names.filter((one) => !now.includes(one));
  if (comeIn.length > 0) return promptOf([`Add ${countOfPeople(comeIn)} to the list of who can answer`, ...others, ...isLost], 'adds them');
  // A change that adds nobody can still settle the last records, or store that one is lost and nothing more.
  if (out.length === 0) return `Leave the list of who can answer as it is, and ${isLost.join('')}? Only y or yes does it: `;
  return promptOf(['Settle the list of who can answer as it is shown', `leave ${countOfPeople(out)} out of it`, ...isLost], 'does it');
}

/** All that a yes does, one thing after another. Alone, the first one says what it does in its own words. */
export function promptOf(does: readonly string[], alone: string): string {
  const [last = '', before] = [does.at(-1), does.slice(0, -1)];
  if (before.length === 0) return `${last}? Only y or yes ${alone}: `;
  return `${before.join(', ')}, and ${last}? Only y or yes ${before.length === 1 ? 'does both' : 'does all of it'}: `;
}

/** What a yes does with the tests, to be said with the rest that it does. */
export function testsAccepted(tests: readonly Pick<TestInQuestion, 'whyNotAccepted'>[]): string[] {
  const [all, accepted] = [tests.length, tests.filter(({ whyNotAccepted }) => whyNotAccepted === undefined).length];
  if (all === 0) return [];
  const its = all === 1 ? 'its test' : `its ${String(all)} tests`;
  if (accepted === 0) return [`leave ${its} not accepted`];
  return [accepted === all ? `accept ${its}` : `accept only ${String(accepted)} of ${its}`];
}

/** It says all that a yes does. */
export function unlinkPrompt({ claim, goes, leaves }: UnlinkQuestion): string {
  const left = [...(leaves.inDoubt ? ['in doubt'] : []), ...(leaves.noCode ? ['tied to no code'] : [])].join(' and ');
  return `Let go of ${countOfTies(goes)} of ${claim.id}${left === '' ? '' : `, and leave it ${left}`}? Only y or yes does it: `;
}

/** 2 pieces of code and 1 test */
export function countOfTies({ code, tests }: TiesInQuestion): string {
  return [
    ...(code.length === 0 ? [] : [`${String(code.length)} ${code.length === 1 ? 'piece' : 'pieces'} of code`]),
    ...(tests.length === 0 ? [] : [`${String(tests.length)} ${tests.length === 1 ? 'test' : 'tests'}`]),
  ].join(' and ');
}

const countOfPeople = (names: readonly string[]): string => `${String(names.length)} ${names.length === 1 ? 'person' : 'people'}`;

const whatTheListIs =
  'Whoever is on it can confirm claims and let go of what they are tied to. Being on it is a name in git: whoever has that name in git config user.name can answer. It avoids slips and shortcuts, and does not prove who answered.';
const wholeList = 'The whole list of who can answer for the claims, as a yes leaves it:';
const addedByNoneThatIsThere = 'No record that is there says who added these, and what they answered counts:';

export const forAgents = 'A person has to answer this. If you are an agent, stop and ask them to run it.';

/** What the claim says, who wrote it and where it comes from. */
export function printClaim(capability: string, claim: Claim, line: (line: string) => void, showText = true): void {
  line(`Claim ${claim.id} of ${documentPath('capability', capability)}${showText ? `: ${claim.text}` : ':'}`);
  line(`  Kind: ${claim.kind}`);
  line(`  Audience: ${claim.audience}`);
  claim.alternatives?.forEach((alternative) => { line(`  Rejected: ${alternative}`); });
  line(`  Written by: ${writtenBy(claim)}`);
  claim.sources.forEach(({ type, ref, note }) => {
    line(`  Source: ${type}:${ref}`);
    if (note !== undefined) line(`  Note of that source: ${note}`);
  });
}

/**
 * All that a person has to see before confirming a claim (ADR-0024, "How a person answers"). Nothing is cut. As whom
 * they answer comes last, right before what is asked, so that it is on the screen however long the rest is.
 */
export function printQuestion({ capability, claim, code, tests, lost, name, list }: ConfirmQuestion, { line, code: codeOut, columns }: QuestionPrinter, colours?: Colours): void {
  line(forAgents);
  line('');
  printClaim(capability, claim, line);
  line('');
  if (code.length === 0) line('Code: none');
  code.forEach(({ target, mode, passages }) => {
    line(`Code (${modeNames[mode]}): ${target}`);
    if (mode === 'signature') line('  Only the signature counts: a later change in the rest of it will not be noticed.');
    codeOut(codeFor(passages, columns, colours));
    line('');
  });
  if (tests.length === 0) line('Tests: none');
  tests.forEach((test) => {
    const { target, strength, changed, passages, whyNotAccepted } = test;
    line(`Test (${whatItProves(strength)}): ${target}${whyNotAccepted === undefined ? '' : `: ${whyNotAccepted}`}`);
    if (whyNotAccepted !== undefined) line('  A yes does not accept this test.');
    if (changed) line('  This test, or something around it in its file, has changed since it was linked. A yes accepts it as it is here.');
    codeOut(codeFor(passages, columns, colours));
    line('');
  });
  linesOfLostRecords(lost).forEach(line);
  line('Who can answer:');
  oneInEachLine(list).forEach(line);
  line(`A yes confirms this claim${whatIsAccepted(tests)}, with your name and the date.`);
  line(answersAs(name));
}

const nowInWords: Readonly<Record<TieNow['is'], string>> = {
  same: 'has not changed',
  changed: 'has changed',
  'not-there': 'is not there',
  'cannot-be-read': 'cannot be read or compared',
};

export function retirePrompt({ claim: { id }, corrections }: RetireQuestion): string {
  return `Retire ${id}${corrections === undefined ? '' : `, leaving out ${lostCorrectionCount(corrections.length)}`}? Only y or yes retires it: `;
}

export const retirementIsFinal = 'Retiring cannot be undone. If it was a mistake, write a new claim.';

export function printRetireQuestion(question: RetireQuestion, line: (line: string) => void): void {
  const { capability, claim, statusWords, why, code, tests, confirmed, textBefore, reason, name, corrections } = question;
  const comparison = compareClaimTexts([claim.text, textBefore?.text, ...(corrections ?? []).map(({ text }) => text)], corrections !== undefined);
  const { show, lookalikes } = comparison;
  const aboutTies = (cause: string): boolean => /^In doubt: it is (?:not )?tied /.test(cause);
  const recordTies = why.filter(aboutTies);
  const state = (is: RetireQuestion['code'][number]['is']): string =>
    is === 'not-looked-at' ? 'not checked: no repository' : nowInWords[is];
  line(forAgents);
  line('');
  printClaim(capability, claim, line, false);
  if (confirmed !== undefined) line(`  Last confirmed by ${confirmed.name}${confirmed.date === undefined ? '' : ` on ${confirmed.date}`}`);
  line('');
  line(`What it is tied to:${code.length + tests.length === 0 ? ' nothing' : ''}`);
  code.forEach(({ target, mode, is }) => { line(`  Code (${modeNames[mode]}, ${state(is)}): ${target}`); });
  tests.forEach(({ target, is }) => { line(`  Test (${state(is)}): ${target}`); });
  recordTies.forEach((cause) => { line(`  ${cause}`); });
  if (code.length > 0 && code.every(({ is }) => is === 'same')) {
    line(code.some(({ mode }) => mode === 'signature') ? 'The tied code is there and what the ties cover has not changed.' : 'Its code is there and has not changed.');
  }
  line('');
  if (textBefore !== undefined) {
    line('The text in the claim is not the text that was confirmed:');
    line(`  Confirmed text: ${show(textBefore.text)}`);
  }
  line(`Claim text: ${show(claim.text)}`);
  line(`Status now: ${statusWords}`);
  const ties = [...code, ...tests];
  const changed = ties.filter(({ is }) => is === 'changed' || is === 'not-there').length;
  const unreadable = ties.filter(({ is }) => is === 'cannot-be-read').length;
  if (changed > 0) line(changed === 1 ? '  One tie changed or is not there: see above.' : `  ${String(changed)} of its ties changed or are not there: see above.`);
  if (unreadable > 0) line(`  ${String(unreadable)} of its ties cannot be read or compared: see above.`);
  const notChecked = ties.some(({ is }) => is === 'not-looked-at');
  if (notChecked) line('  Its ties were not checked because there is no repository.');
  const otherReasons = why.filter((cause) => !aboutTies(cause));
  if (recordTies.length > 0) {
    const also = changed > 0 || unreadable > 0 || notChecked || otherReasons.length > 0 ? ' also' : '';
    line(`  Its records${also} disagree about its ties: see above.`);
  }
  otherReasons.forEach((one) => { line(`  ${one}`); });
  if (corrections !== undefined) linesOfLostCorrections(corrections, comparison, [
    { label: 'the text in the claim now', text: claim.text },
    ...(textBefore === undefined || textBefore.text === claim.text ? [] : [{ label: 'the confirmed text', text: textBefore.text }]),
  ]).forEach(line);
  else if (lookalikes) line(lookalikeTexts);
  line(`Reason: ${reason}`);
  line(`A yes takes this claim out of show, and out of the views the next time ${inlineCommand('ctxdoc render')} runs. check no longer looks at its code. It stays in the list of retired claims.`);
  line(retirementIsFinal);
  line(answersAs(name));
}

/** All that a person has to see before letting go of what a claim is tied to (ADR-0025, "Changing a tie does not clear a doubt"). As whom they answer comes last here too. */
export function printUnlinkQuestion(question: UnlinkQuestion, line: (line: string) => void): void {
  const { capability, claim, status, why, goes, stays, reason, name, list } = question;
  line(forAgents);
  line('');
  line(`Claim ${claim.id} of ${documentPath('capability', capability)}: ${claim.text}`);
  line(`  Kind: ${claim.kind}`);
  line(`  Audience: ${claim.audience}`);
  line(`  Status now: ${statusInWords({ status, ...(isNotTied(claim) && { notTied: true }) })}`);
  why.forEach((one) => { line(`  ${one}`); });
  line('');
  line('What is let go of:');
  linesOfCodeTies(goes).forEach(line);
  if (goes.code.length > 0) line(`  No change in ${goes.code.length === 1 ? 'it' : 'them'} counts any more, also one already made in another branch.`);
  whatStillCounts(question).forEach(line);
  linesOfTestTies(goes).forEach(line);
  line('');
  const left = [...linesOfCodeTies(stays), ...linesOfTestTies(stays)];
  line(`What it is still tied to:${left.length === 0 ? ' nothing' : ''}`);
  left.forEach(line);
  line('');
  line(`Why, as it will be kept: ${reason}`);
  line('');
  const after = whatIsLeft(question);
  after.forEach(line);
  if (after.length > 0) line('');
  line('Who can answer:');
  oneInEachLine(list).forEach(line);
  line('A yes lets go of those ties, with your name, the date and that reason. It does not confirm the claim.');
  line(answersAs(name));
}

/** The code that stays and has in it some of the one that goes, or is in it: a file and its pieces, a class and its methods. */
function whatStillCounts({ goes, stays }: UnlinkQuestion): string[] {
  const isIn = (one: string, other: string): boolean => one.startsWith(`${other}${other.includes('#') ? '.' : '#'}`);
  const its = stays.code.filter(({ target }) => goes.code.some((gone) => isIn(gone.target, target) || isIn(target, gone.target)));
  return [...new Set(its.map(({ target, mode }) => `  But ${mode === 'signature' ? 'the signature of ' : ''}${target} stays, so a change in it still counts.`))];
}

function linesOfCodeTies({ code }: TiesInQuestion): string[] {
  return code.flatMap(({ target, mode, is, onlyIn }) => [`  Code (${modeNames[mode]}, ${nowInWords[is]}): ${target}`, ...notInTheClaim(onlyIn)]);
}

function linesOfTestTies({ tests }: TiesInQuestion): string[] {
  return tests.flatMap(({ target, strength, is, onlyIn }) => [`  Test (${whatItProves(strength)}, ${nowInWords[is]}): ${target}`, ...notInTheClaim(onlyIn)]);
}

function notInTheClaim(files: readonly string[] = []): string[] {
  if (files.length === 0) return [];
  return [`    It is not in the claim, and ${files.join(' and ')} ${files.length === 1 ? 'has it' : 'have it, not with the same values'}.`];
}

/** What a yes leaves, besides the ties, and what it means. */
function whatIsLeft({ claim, status, leaves }: UnlinkQuestion): string[] {
  const lines: string[] = [];
  if (leaves.noCode) {
    const mark = isNotTied({ ...claim, anchors: [] }) ? ', and it is shown as "not tied"' : '';
    lines.push(`The claim is left tied to no code: no change in the code will put it in doubt${mark}.`);
  }
  if (leaves.inDoubt) {
    const until = 'until a person on the list of who can answer says that it is still true';
    lines.push(
      status === 'in-doubt'
        ? `The claim is in doubt and stays in doubt ${until}, also if the code goes back to what it was.`
        : `Some of the code that is let go of cannot be read or compared, so nobody can tell whether it had changed. Because of that the claim is left in doubt, and it stays so ${until}, also when that code can be read again.`,
    );
    if (leaves.whatToDo !== undefined) lines.push(`What to do about it after a yes: ${leaves.whatToDo}`);
  }
  return lines;
}

/** All that a person has to see before starting the list of who can answer. As whom they answer comes last here too. */
export function printStartQuestion({ name, list, addedByNone, out, last, lost, answered }: StartPeopleQuestion, folder: string, line: (line: Line) => void): void {
  line(forAgents);
  line('');
  printLost(lost, folder, line);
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
  if (addedByNone.length > 0) line(addedByNoneThatIsThere);
  oneInEachLine(addedByNone).forEach(line);
  if (out.length > 0) line('Not on it, and they are in one of its last records:');
  oneInEachLine(out).forEach(line);
  line('');
  line(whatTheListIs);
  line('The names are kept in the files of the store, and go into git with them.');
  line(answersAs(name));
}

/** All that a person has to see before adding people to the list of who can answer, or taking them out. As whom they answer comes last here too. */
export function printChangeQuestion({ change, names, name, now, list, addedByNone, takenOutBefore, answered, out, youStayOut, lost, alike, nothingSeen }: ChangePeopleQuestion, folder: string, line: (line: Line) => void): void {
  const those = (title: string, its: readonly string[]): void => {
    if (its.length > 0) [title, ...oneInEachLine(its)].forEach(line);
  };
  line(forAgents);
  line('');
  printLost(lost, folder, line);
  those(wholeList, list);
  those(addedByNoneThatIsThere, addedByNone);
  if (change === 'add') {
    those('Who comes in:', names.filter((one) => !now.includes(one)));
    those(`Look well at ${takenOutBefore.length === 1 ? 'this one' : 'these'}, because a change of the list took them out, or left them out, before:`, takenOutBefore);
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

/** Before anything else: whoever can put it back has nothing to answer yet. The folder is the one of the store, as the person sees it. */
function printLost(lost: readonly LostOfTheList[], folder: string, line: (line: Line) => void): void {
  if (lost.length === 0) return;
  linesOfLost(lost, folder).forEach(line);
  line('');
}

export function answersAs(name: string): string {
  return `You answer as ${name}, the name in git config user.name.`;
}

export function whatItProves(strength: TestStrength | undefined): string {
  return strength === undefined ? 'nobody said how much it proves' : `said to prove: ${strength}`;
}

function writtenBy({ provenance: { recordedBy, recordedAt } }: Claim): string {
  const { type, name, model } = recordedBy;
  const on = `on ${recordedAt.slice(0, 10)}`;
  if (type === 'human') return `${name} ${on}`;
  return `an agent, ${name}${model === undefined ? '' : ` (${model})`}, ${on}`;
}

export function whatIsAccepted(tests: readonly Pick<TestInQuestion, 'whyNotAccepted'>[]): string {
  const [all, accepted] = [tests.length, tests.filter(({ whyNotAccepted }) => whyNotAccepted === undefined).length];
  if (all === 0) return '';
  if (accepted === 0) return all === 1 ? ' and does not accept its test' : ` and accepts none of its ${String(all)} tests`;
  if (accepted === all) return all === 1 ? ' and accepts its test' : ` and accepts its ${String(all)} tests`;
  return ` and accepts ${String(accepted)} of its ${String(all)} tests`;
}
