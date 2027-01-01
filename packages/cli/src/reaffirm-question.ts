import {
  isNotTied,
  oneInEachLine,
  searchLimit,
  statusInWords,
  type Anchor,
  type AnchorMode,
  type ChangeSince,
  type CodeOfBefore,
  type CodeToReaffirm,
  type LetGoSince,
  type NotInClaim,
  type Passage,
  type PutBack,
  type ReaffirmQuestion,
  type TestRef,
  type TestToReaffirm,
  type TieBefore,
  type WhyNoCode,
  type WhyNoValue,
  unlinkIt,
} from '@contextdoc/core';
import { changedLines } from './changed-lines.js';
import { codeFor, type Colours, type ComparedSide } from './colours.js';
import { hiddenSpaces } from './lines.js';
import { andStoresLost, compareClaimTexts, linesOfLostCorrections, linesOfLostRecords, lookalikeTexts, lostCorrectionCount, type ClaimTextComparison } from './lost-lines.js';
import { answersAs, forAgents, modeNames, printClaim, promptOf, testsAccepted, whatIsAccepted, whatItProves, type QuestionPrinter } from './question.js';

// The question of reaffirm (ADR-0025, "What an answer does" and "The code of before"). Whether something changed is said against what the
// last answer that confirms left, and never against the tie of the claim, which can have been made again since.

/** The code of before of each tie that was looked for. */
export type FoundBefore = ReadonlyMap<TieBefore, CodeOfBefore>;

/** One thing that the claim is tied to, or was, as the question tells it. */
interface Place {
  kind: 'code' | 'test';
  target: string;
  isLetGo: boolean;
  /** Whether the claim is not tied to it, and a yes puts it back. */
  isPutBack: boolean;
  /** `again`: it changed and is as before. */
  is: ChangeSince | 'again';
  before: TieBefore;
  /** Only of one whose code of before was looked for. */
  found?: CodeOfBefore;
}

interface ReaffirmPrinter extends QuestionPrinter {
  colours: Colours | undefined;
  differences: (showSpaces: boolean) => void;
}

const inWords: Readonly<Record<Place['is'], string>> = {
  same: 'has not changed',
  again: 'changed and is again as before',
  changed: 'has changed',
  'not-there': 'is not there',
  'not-known': 'nobody knows whether it changed',
};

/** What git is asked for. Of what is the same, the code of now is the one of before. */
export function tiesToLookFor({ code, tests, letGo }: ReaffirmQuestion): TieBefore[] {
  return [...code, ...tests, ...letGo].filter(({ change }) => change !== 'same').map(({ before }) => before);
}

/** It can take a while, and nothing else is on the screen yet. */
export const lookingInGit = `Looking in git for the code of before. It takes ${String(searchLimit.milliseconds / 1_000)} s at the most.`;

function placesOf({ code, tests, letGo }: ReaffirmQuestion, found: FoundBefore): Place[] {
  const placeOf = (its: CodeToReaffirm | TestToReaffirm | LetGoSince, kind: Place['kind'], isLetGo: boolean): Place => {
    const { before, change } = its;
    const looked = found.get(before);
    // Only the signature of before is known, so of a part that counts more now nobody can say that it is the same.
    const onlySignature = change === 'same' && 'mode' in its && modeOf(before) === 'signature' && its.mode !== 'signature';
    const is = 'changedSinceTied' in its ? ('mode' in its && its.mode !== modeOf(before) ? 'changed' : 'again') : onlySignature ? 'not-known' : change;
    return { kind, target: before.target, isLetGo, isPutBack: 'notInClaim' in its, is, before, ...(looked !== undefined && { found: looked }) };
  };
  return [...code.map((its) => placeOf(its, 'code', false)), ...tests.map((its) => placeOf(its, 'test', false)), ...letGo.map((its) => placeOf(its, its.before.kind, true))];
}

function tieOf({ tie }: TieBefore): Anchor | TestRef | undefined {
  return 'because' in tie ? undefined : tie;
}
function modeOf(before: TieBefore): AnchorMode | undefined {
  const tie = tieOf(before);
  return tie !== undefined && 'mode' in tie ? tie.mode : undefined;
}
/** The part that counted then, when it is not the one that counts now. */
function otherMode({ mode, before }: CodeToReaffirm): AnchorMode | undefined {
  const its = modeOf(before);
  return its === mode ? undefined : its;
}
function hasOtherStrength({ strength, before }: TestToReaffirm): boolean {
  const tie = tieOf(before) as TestRef | undefined;
  return tie !== undefined && tie.strength !== strength;
}
const hasChanged = ({ is }: Place): boolean => is === 'changed' || is === 'not-there';
const isAsItWas = ({ is }: Place): boolean => is === 'same' || is === 'again';
const hasNoCode = (place: Place): boolean => !isAsItWas(place) && place.found?.found !== true;

const counted = (count: number, one: string, more: string): string => `${String(count)} ${count === 1 ? one : more}`;
const inPlaces = (count: number): string => `in ${counted(count, 'place', 'places')}`;

/** All that a yes does, each part only when it is so. After Ctrl-Z and fg it is the only line that is left. */
export function reaffirmPrompt(question: ReaffirmQuestion, found: FoundBefore): string {
  const { claim, text, newText, code, tests, twice, putBack, lost, corrections = [] } = question;
  const leftOut = corrections.filter((one) => one.text !== newText).length;
  const recovered = leftOut < corrections.length;
  const action = newText === undefined ? `Say that ${claim.id} is still true`
    : `Confirm ${claim.id} with the new text${recovered ? ' (the same as a lost correction)' : ''}`;
  const places = placesOf(question, found);
  // A yes says nothing of what was let go, so it is counted apart, whether it changed or not.
  const [tied, letGo] = [places.filter(({ isLetGo }) => !isLetGo), places.filter(({ isLetGo }) => isLetGo).length];
  const [changed, mayHave] = [tied.filter(hasChanged), tied.filter(({ is }) => is === 'not-known')];
  const told = [...changed, ...mayHave];
  const some = (count: number, words: { one: string; more: string; all: string }): string[] => {
    if (count === 0) return [];
    // "1 place (1 is a test)" reads as two places.
    if (count === told.length) return [count === 1 ? `it ${words.one}` : words.all];
    return [counted(count, words.one, words.more)];
  };
  const details = [
    ...some(told.filter(({ kind }) => kind === 'test').length, { one: 'is a test', more: 'are tests', all: 'all are tests' }),
    ...some(told.filter(hasNoCode).length, { one: 'has no code of before to look at', more: 'have no code of before to look at', all: 'none has code of before to look at' }),
  ];
  const change = [
    ...(changed.length === 0 ? [] : [`changed ${inPlaces(changed.length)}`]),
    ...(mayHave.length === 0 ? [] : [`may have changed ${inPlaces(mayHave.length)}`]),
  ].join(' and ');
  const same = tied.filter(isAsItWas);
  // Of a claim that nobody ever confirmed, that is so of all of it, and the question says it.
  const isNew = places.some(({ before }) => before.confirmed !== undefined) ? same.filter(({ before }) => isNotConfirmed(before)).length : 0;
  const withThese = [
    ...(newText !== undefined || text === undefined ? [] : [`with a text that ${'because' in text ? 'may not be' : 'is not'} the one of before`]),
    ...(tied.length === 0 ? [] : [`${newText === undefined ? 'with ' : ''}the code of now${change === '' ? '' : `, which ${change}`}${details.length === 0 ? '' : ` (${details.join(', ')})`}`]),
  ].join(' and ');
  const withCode = withThese === '' ? '' : `${newText === undefined ? ' ' : ' and '}${withThese}`;
  const again = same.filter(({ is }) => is === 'again').length;
  const others = [
    ...(again === 0 ? [] : [`, with ${counted(again, 'place that changed and is', 'places that changed and are')} again as before`]),
    ...(isNew === 0 ? [] : [`, with ${counted(isNew, 'place', 'places')} that nobody had confirmed`]),
    // "In 2 places, not counting 1": the word is there already.
    ...(letGo === 0 ? [] : [`, not counting ${String(letGo)}${change !== '' ? '' : letGo === 1 ? ' place' : ' places'} that ${letGo === 1 ? 'was' : 'were'} let go`]),
  ].join('');

  const back = tied.filter(({ isPutBack }) => isPutBack).length;
  const parts = code.filter((its) => otherMode(its) !== undefined).length;
  const strengths = tests.filter(hasOtherStrength).length;
  const alsoDoes = [
      ...(back === 0 ? [] : [`put back ${counted(back, 'tie', 'ties')} that the claim does not have`]),
      ...testsAccepted(tests),
      ...(parts === 0 ? [] : [`compare ${counted(parts, 'piece', 'pieces')} of code in another way than before`]),
      ...(strengths === 0 ? [] : [`keep what ${counted(strengths, 'test is', 'tests are')} said to prove, which is not what it was`]),
      ...(twice.length === 0 ? [] : [`leave only one tie to ${counted(twice.length, 'place that is', 'places that are')} tied more than once`]),
      ...(putBack.length === 0 ? [] : [`put back ${listed(putBack.map(({ field }) => `its ${partOfClaim[field].many}`))} as ${putBack.length === 1 && !['sources', 'alternatives'].includes(putBack[0]?.field ?? '') ? 'it was' : 'they were'}`]),
      ...andStoresLost(lost),
      ...(leftOut === 0 ? [] : [`leave out ${lostCorrectionCount(leftOut, recovered)}`]),
  ];
  if (lost.length === 0) return promptOf([`${action}${withCode}${others}`, ...alsoDoes], 'does it');
  // With a record lost it is too long for one sentence: each thing has its own.
  const sure = (which: readonly Place[], one: string, all: string, some: (count: number) => string): string[] => {
    if (which.length === 0) return [];
    if (which.length < told.length) return [some(which.length)];
    return [which.length === 1 ? one : all];
  };
  const ofThem = (count: number, one: string, more: string): string => `${String(count)} of them ${count === 1 ? one : more}.`;
  return [
    `${action}${tied.length === 0 ? '' : newText === undefined ? ' with the code of now' : ' and the code of now'}?`,
    ...(newText !== undefined || text === undefined ? [] : [`The text ${'because' in text ? 'may not be' : 'is not'} the one of before.`]),
    ...(change === '' ? [] : [`The code ${change}.`]),
    ...sure(told.filter(({ kind }) => kind === 'test'), 'That place is a test.', 'All of them are tests.', (count) => ofThem(count, 'is a test', 'are tests')),
    ...sure(told.filter(hasNoCode), 'That place has no code of before to look at.', 'None of them has code of before to look at.', (count) => ofThem(count, 'has no code of before to look at', 'have no code of before to look at')),
    ...(again === 0 ? [] : [`${counted(again, 'place changed and is', 'places changed and are')} again as before.`]),
    ...(isNew === 0 ? [] : [`Nobody had confirmed ${counted(isNew, 'place', 'places')}.`]),
    ...(letGo === 0 ? [] : [`${counted(letGo, 'place that was let go is', 'places that were let go are')} not counted.`]),
    `A yes also does this: ${alsoDoes.length === 1 ? alsoDoes.join('') : `${alsoDoes.slice(0, -1).join(', ')}, and ${alsoDoes.at(-1) ?? ''}`}.`,
    `Only y or yes does ${alsoDoes.length === 1 ? 'both' : 'all of it'}: `,
  ].join(' ');
}

function listed(items: readonly string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
}

function isNotConfirmed({ tie, confirmed, notAccepted }: TieBefore): boolean {
  return confirmed === undefined && notAccepted === undefined && !('because' in tie);
}

/** All that a person has to see before saying that a claim is still true. Nothing is cut, and as whom they answer comes last here too. */
export function printReaffirmQuestion(question: ReaffirmQuestion, found: FoundBefore, printer: QuestionPrinter, colours?: Colours): void {
  const { capability, claim, status, why, code, tests, letGo, putBack, reason, name, list, newText, corrections } = question;
  const before = question.text;
  const beforeText = before !== undefined && 'text' in before ? before.text : undefined;
  const comparison = compareClaimTexts([claim.text, newText, beforeText, ...(corrections ?? []).map(({ text }) => text)], corrections !== undefined);
  const { show, lookalikes } = comparison;
  const { line } = printer;
  const places = placesOf(question, found);
  const isIn = (its: { before: TieBefore }): Place => {
    const place = places.find(({ before }) => before === its.before);
    if (place === undefined) throw new Error('a tie is not in the question');
    return place;
  };
  line(forAgents);
  line('');
  printClaim(capability, { ...claim, text: show(claim.text) }, line, newText === undefined);
  line(`  Status now: ${statusInWords({ status, ...(isNotTied(claim) && { notTied: true }) })}`);
  why.forEach((one) => { line(`  ${one}`); });
  if (corrections === undefined) {
    linesOfText(question, comparison).forEach(line);
    if (newText === undefined && lookalikes) line(lookalikeTexts);
  }
  line('');
  // Choose the notes from what the question actually shows.
  const sections: (string | readonly string[])[] = [];
  const foundLines = { differences: false, showSpaces: false };
  const body: ReaffirmPrinter = {
    columns: printer.columns,
    colours,
    line: (text) => { sections.push(text); },
    code: (lines) => { sections.push(lines); },
    differences: (showSpaces) => {
      foundLines.differences = true;
      foundLines.showSpaces ||= showSpaces;
    },
  };
  if (code.length === 0) body.line('Code: none');
  code.forEach((its) => {
    printCode(its, isIn(its), question, body);
    body.line('');
  });
  if (tests.length === 0) ['Tests: none', ''].forEach(body.line);
  tests.forEach((its) => {
    printTest(its, isIn(its), question, body);
    body.line('');
  });
  letGo.forEach((its) => {
    printLetGo(its, isIn(its), body);
    body.line('');
  });
  if (foundLines.differences) {
    const compared = places.every(({ before }) => before.confirmed !== undefined) ? 'what was confirmed' : 'what was confirmed or first tied';
    line(`Comments and layout were not compared with ${compared}: they may have changed in any of the code below, also under "Before".`);
    line('Where a piece is shown before and now, a * marks each line that differs between the two, also in comments and layout.');
    if (foundLines.showSpaces) line('Character codes such as {U+0009} for a tab and {U+0020} for a space show differences in whitespace that would look the same.');
    line('');
  } else if (places.some((place) => place.found?.found === true || isAsItWas(place))) {
    line('Comments and layout are never compared: they may have changed, also in code that has not.');
    line('');
  }
  for (const section of sections) {
    if (typeof section === 'string') line(section);
    else printer.code(section);
  }
  linesPutBack(putBack).forEach(line);
  linesOfLostRecords(question.lost).forEach(line);
  if (newText === undefined) {
    line(`Why it is still true, as it will be kept: ${reason}`);
    line('');
  }
  const those = linesOfPlaces(places, claim.id);
  [...those, ...(those.length === 0 ? [] : [''])].forEach(line);
  line('Who can answer:');
  oneInEachLine(list).forEach(line);
  if (newText !== undefined || corrections !== undefined) {
    line('');
    if (corrections !== undefined) {
      linesOfLostCorrections(corrections, comparison, [
        { label: 'the text in the claim now', text: claim.text },
        ...(beforeText === undefined || beforeText === claim.text ? [] : [{ label: newText === undefined ? 'the text of before' : 'the text before', text: beforeText }]),
        ...(newText === undefined ? [] : [{ label: 'the new text', text: newText }]),
      ]).forEach(line);
      line('');
      if (newText === undefined) line(`Text in the claim now: ${show(claim.text)}`);
    }
    if (newText !== undefined) line('Correction:');
    linesOfText(question, comparison).forEach(line);
    if (corrections === undefined && lookalikes) line(lookalikeTexts);
    if (newText !== undefined) line(`  Reason: ${reason}`);
    line('');
  }
  const withText = newText === undefined
    ? `its text${places.length === 0 ? ' as it is' : ' and its code as they are'} now`
    : `the new text${places.length === 0 ? '' : ' and the code shown'}`;
  line(`A yes confirms this claim with ${withText}${whatIsAccepted(tests).replace(/^ and/, ', and')}, with your name, the date and that reason.`);
  // What check then still names is a test, which leaves no claim in doubt, and it is said with that test.
  if (status === 'in-doubt') line('After a yes the claim is not in doubt any more.');
  line(answersAs(name));
}

function linesOfText({ text, newText, claim, corrections }: ReaffirmQuestion, { show, looksAlike }: ClaimTextComparison): string[] {
  if (newText !== undefined) {
    const before = text !== undefined && 'text' in text ? text : undefined;
    return [
      before !== undefined ? `  Text before: ${show(before.text)} (${whoConfirmedText(before)})` : `  Text before: unknown${text !== undefined && 'because' in text ? `, because ${whyNoCode[text.because]}` : ''}.`,
      ...(before?.text === claim.text && corrections === undefined ? [] : [`  Text in the claim now: ${show(claim.text)}`]),
      `  New text: ${show(newText)}`,
      ...(corrections !== undefined && looksAlike(newText, claim.text) ? ['    The new text and the text in the claim now look the same, but some of their characters are different.'] : []),
    ];
  }
  if (text === undefined) return [];
  if ('because' in text) return [`  Nobody knows whether the text of the claim is the one of before, because ${whyNoCode[text.because]}. A yes takes it as it is now.`];
  return [`  The text of the claim is not the one of before. A yes takes it as it is now. Before, ${whoConfirmedText(text)}, it was:`, `    ${show(text.text)}`];
}

function whoConfirmedText({ confirmed }: { confirmed?: Parameters<typeof asConfirmed>[0] }): string {
  return confirmed === undefined ? 'as the claim was written, which nobody has confirmed' : asConfirmed(confirmed);
}

function printCode(its: CodeToReaffirm, place: Place, { twice }: ReaffirmQuestion, printer: ReaffirmPrinter): void {
  const { target, mode, passages, before } = its;
  const { line } = printer;
  line(`Code (${modeNames[mode]}, ${inWords[place.is]}): ${target}`);
  if (mode === 'signature') line('  Only the signature counts: a later change in the rest of it will not be noticed.');
  linesOfNotInClaim(its.notInClaim).forEach(line);
  const goes = twice.find((one) => one.kind === 'code' && one.target === target)?.goes ?? [];
  if (goes.length > 0) line(linesOfTwice(goes.map((tie) => modeNames[(tie as Anchor).mode])));
  linesOfLetGo(before).forEach(line);
  const other = otherMode(its);
  if (other !== undefined) line(`  Before, ${other === 'signature' ? 'only ' : ''}the ${modeNames[other]} counted, and now ${mode === 'signature' ? 'only ' : ''}the ${modeNames[mode]} does. A yes keeps it so.`);
  if (its.changedSinceTied === true && other !== undefined) {
    // What is told as changed is only the rest: what counted before is the same, and no record has the value of the rest as it was confirmed.
    line(`  The ${modeNames[other]} is ${asBefore(before)}. The rest changed after it was linked, and nobody knows which one was confirmed.`);
    line('');
    printPassages('  Now:', passages, printer);
    return;
  }
  if (place.is === 'not-known' && its.change === 'same') {
    line(`  The signature is ${asBefore(before)}. Nobody knows whether the rest changed.`);
    line('');
    printPassages('  Now:', passages, printer);
    return;
  }
  printBeforeAndNow(place, passages, printer);
}

function printTest(its: TestToReaffirm, place: Place, { twice }: ReaffirmQuestion, printer: ReaffirmPrinter): void {
  const { target, strength, passages, before, whyNotAccepted, staysToReview } = its;
  const { line } = printer;
  line(`Test (${whatItProves(strength)}, ${inWords[place.is]}): ${target}`);
  if (whyNotAccepted !== undefined) line(`  A yes does not accept this test: ${whyNotAccepted.replace(/\.$/, '')}.`);
  if (staysToReview === true) line('  After a yes, check goes on naming it.');
  linesOfNotInClaim(its.notInClaim).forEach(line);
  const goes = twice.find((one) => one.kind === 'test' && one.target === target)?.goes ?? [];
  if (goes.length > 0) line(linesOfTwice(goes.map((tie) => whatItProves((tie as TestRef).strength))));
  linesOfLetGo(before).forEach(line);
  linesOfSource(its.sourceAfterAYes).forEach(line);
  if (hasOtherStrength(its)) {
    const was = (tieOf(before) as TestRef | undefined)?.strength;
    line(`  Before, ${was === undefined ? '' : 'it was '}${whatItProves(was)}. A yes keeps what it is said to prove now.`);
  }
  printBeforeAndNow(place, passages.length === 0 ? undefined : passages, printer);
}

function linesOfSource(after: TestToReaffirm['sourceAfterAYes']): string[] {
  if (after === undefined) return [];
  if (after.becomes === undefined) return ['  A yes takes its strengthSource out: no record of this test has it.'];
  return [`  A yes puts its strengthSource back to "${after.becomes}", as the records of this test have it.`];
}

function printLetGo({ before, now }: LetGoSince, place: Place, printer: ReaffirmPrinter): void {
  const { line } = printer;
  const tie = tieOf(before);
  const what = tie === undefined ? '' : `${'mode' in tie ? modeNames[tie.mode] : whatItProves(tie.strength)}, `;
  line(`${titleOf(place)} (${what}${inWords[place.is]}): ${place.target}`);
  linesOfLetGo(before).forEach(line);
  line('  A yes does not tie the claim to it again.');
  if (now.ok) printBeforeAndNow(place, now.passages, printer);
  else printBeforeAndNow(place, undefined, printer, now.reason === 'not-there' || now.reason === 'cannot-be-tied' ? 'Now it is not there.' : `Now it cannot be shown: ${now.problem}`);
}

function linesOfNotInClaim(notInClaim: NotInClaim | undefined): string[] {
  if (notInClaim === undefined) return [];
  const { files, letGoIn, mayBeLetGoIn, inRing } = notInClaim;
  return [
    `  The claim is not tied to it: ${files.join(' and ')} ${files.length === 1 ? 'has it' : 'have it, not in the same way'}. A yes puts it back.`,
    ...(letGoIn === undefined ? [] : [`  ${letGoIn} let go of it, but the claim as it is does not come from that answer.`]),
    ...(mayBeLetGoIn === undefined ? [] : [`  Whoever answered in ${mayBeLetGoIn} may have let go of it, and that answer is not there.`]),
    ...(inRing === true ? ['  Its answers come one after another in a ring, so nobody knows whether one let go of it.'] : []),
  ];
}

const titleOf = ({ kind, isLetGo }: Place): string => `${kind === 'code' ? 'Code' : 'Test'}${isLetGo ? ' let go' : ''}`;

const linesOfTwice = (goes: readonly string[]): string => `  The claim is tied to it ${String(goes.length + 1)} times. A yes leaves this one, and takes out: ${goes.join('; ')}.`;

function linesOfLetGo({ letGo }: TieBefore): string[] {
  return letGo.map(({ name, recordedAt, why }) => `  ${name} let go of it on ${dayOf(recordedAt)}: ${why}`);
}

/** The whole code of before, when it is another, and then the whole code of now. With no code of now, what is said in its place. */
function printBeforeAndNow({ is, before, found }: Place, now: readonly Passage[] | undefined, printer: ReaffirmPrinter, notNow = 'Now there is nothing of it to show.'): void {
  const { line } = printer;
  const { tie } = before;
  // Only what is seen from outside has a value, so the rest can be of another version.
  const notes = modeOf(before) === 'signature' ? ['  Only its signature is known to be the one of before. The rest may be another, that nobody confirmed.'] : [];
  const nowTitled = (title: string, its: readonly string[] = [], marked?: ReadonlySet<number>, showSpaces?: ReadonlySet<number>): void => {
    if (now === undefined) line(`  ${notNow}`);
    else printPassages(title, now, printer, its, 'now', marked, showSpaces);
  };
  if (is === 'same' || is === 'again') {
    const isNew = before.confirmed === undefined && before.notAccepted === undefined;
    const title = is === 'again' ? '  It changed after it was linked, and now it is again' : isNew ? '  Nobody has confirmed it yet. Now,' : '  Now,';
    nowTitled(`${title} ${is !== 'again' && isNew ? 'as it was first tied' : asBefore(before)}:`, notes);
    return;
  }
  if (!('because' in tie) && found?.found === true && now !== undefined) {
    const marks = changedLines(found.passages, now);
    const spaces = hiddenSpaces(found.passages, now, marks);
    if (marks.before.size > 0 || marks.now.size > 0) printer.differences(spaces.before.size > 0 || spaces.now.size > 0);
    printPassages(`  Before, ${asBefore(before)}:`, found.passages, printer, notes, 'before', marks.before, spaces.before);
    line('');
    nowTitled('  Now:', [], marks.now, spaces.now);
    return;
  }
  if ('because' in tie) {
    line(`  Nobody knows how it was before, because ${whyNoCode[tie.because]}.`);
  } else if (found?.found === true) {
    printPassages(`  Before, ${asBefore(before)}:`, found.passages, printer, notes);
  } else {
    line(`  Before, ${asBefore(before)}: it cannot be shown: ${[...new Set((found?.because ?? []).map(whyItIsNotFound))].join('; ')}.`);
  }
  line('');
  nowTitled('  Now:');
}

function printPassages(title: string, passages: readonly Passage[], { line, code, columns, colours }: ReaffirmPrinter, notes: readonly string[] = [], side: ComparedSide = 'before', marked?: ReadonlySet<number>, showSpaces?: ReadonlySet<number>): void {
  line(title);
  notes.forEach(line);
  code(codeFor(passages, columns, colours, side, marked, showSpaces));
}

const dayOf = (recordedAt: string): string => recordedAt.slice(0, 10);
const asConfirmed = ({ name, recordedAt }: { name: string; recordedAt: string }): string => `as ${name} confirmed it on ${dayOf(recordedAt)}`;
const notAcceptedInWords: Readonly<Record<NonNullable<TieBefore['notAccepted']>, string>> = {
  'by-nobody': 'in a version that nobody accepted',
  'by-that-answer': 'in a version that the last answer did not accept',
};
function asBefore({ confirmed, notAccepted }: TieBefore): string {
  if (notAccepted !== undefined) return notAcceptedInWords[notAccepted];
  return confirmed === undefined ? 'as it was first tied, which nobody has confirmed' : asConfirmed(confirmed);
}

const whyNoCode: Readonly<Record<WhyNoValue | Exclude<WhyNoCode['is'], 'git-cannot-be-read'>, string>> = {
  'record-not-there': 'the record of an answer is not there or cannot be read',
  'records-in-a-ring': 'its answers come one after another in a ring',
  'records-differ': 'the record that says it is in several files, which do not say the same',
  'answer-not-named': 'the claim says that somebody confirmed it, and not in which record',
  'order-not-known': 'it was tied, let go and tied again, and its records do not say which tie came last',
  'no-record-of-tie': 'no record that can be read made this tie',
  'history-not-whole': 'this copy of the repository does not have the whole history',
  'version-not-here': 'git knows of a version of this file that is not in this copy of the repository',
  'version-too-big': 'a version of this file is too big to be read',
  stopped: 'the search came to its limit before it had looked at every version of this file',
  'in-no-version': 'git has no copy of the code as it was then',
  'cannot-be-compared': 'the value that was kept of that code has rules that this version of ContextDoc does not have',
};

function whyItIsNotFound(why: WhyNoCode): string {
  return why.is === 'git-cannot-be-read' ? `git cannot be read: ${'problem' in why ? why.problem : ''}` : whyNoCode[why.is];
}

/** What each thing that no answer changes is called. */
const partOfClaim: Readonly<Record<PutBack['field'], { one: string; many: string }>> = {
  kind: { one: 'Kind', many: 'kind' },
  audience: { one: 'Audience', many: 'audience' },
  alternatives: { one: 'Rejected', many: 'rejected alternatives' },
  sources: { one: 'Source', many: 'sources' },
  recordedBy: { one: 'Written by', many: 'author' },
  recordedAt: { one: 'Written on', many: 'date' },
  changeId: { one: 'Brought by the change', many: 'first change' },
  atCommit: { one: 'Written at the commit', many: 'commit' },
};

function linesPutBack(putBack: readonly PutBack[]): string[] {
  const [first] = putBack;
  if (first === undefined) return [];
  const each = putBack.map((one) => `  ${partOfClaim[one.field].one}: ${valueInWords(one, 'now')} now, and ${valueInWords(one, 'before')} after a yes`);
  return [`What a yes puts back, as ${first.file} has it:`, ...each, ''];
}

function valueInWords(one: PutBack, when: 'now' | 'before'): string {
  switch (one.field) {
    case 'alternatives':
      return one[when].join('; ') || 'none';
    case 'sources':
      return one[when].map(({ type, ref, note }) => `${type}:${ref}${note === undefined ? '' : ` (${note})`}`).join('; ') || 'none';
    case 'recordedBy': {
      const { type, name, model } = one[when];
      return type === 'human' ? name : `an agent, ${name}${model === undefined ? '' : ` (${model})`}`;
    }
    default:
      return one[when];
  }
}

/** One line for each place that changed and, apart, for each one that was let go: two whole files can push their names off the screen. */
function linesOfPlaces(places: readonly Place[], claim: string): string[] {
  const [tied, letGo] = [places.filter(({ isLetGo }) => !isLetGo), places.filter(({ isLetGo }) => isLetGo)];
  const told = tied.filter((place) => !isAsItWas(place));
  const each = (its: readonly Place[]): string[] => its.map((place) => `  ${titleOf(place)} (${inWords[place.is]}${hasNoCode(place) ? ', with no code of before' : ''}): ${place.target}`);
  const back = tied.filter(({ isPutBack }) => isPutBack);
  return [
    ...(tied.length > 0 && told.length === 0 ? ['Nothing that it is tied to has changed.'] : []),
    ...(told.length === 0 ? [] : [told.every(({ is }) => is === 'not-known') ? 'What may have changed:' : 'What changed:', ...each(told)]),
    ...(letGo.length === 0 ? [] : ['What was let go, of which a yes says nothing:', ...each(letGo)]),
    ...(back.length === 0
      ? []
      : [
          'What is put back, which the claim is not tied to now:',
          ...back.map((place) => `  ${titleOf(place)} (${inWords[place.is]}): ${place.target}`),
          // One sentence with every command, each of which is printed in a line of its own.
          `If the claim is not about ${back.length === 1 ? `that ${back[0]?.kind ?? ''}` : 'one of these'} any more, press Enter, which saves nothing, and let go of it: ${back.map(({ kind, target }) => unlinkIt(claim, kind === 'code' ? { code: [target] } : { tests: [target] })).join(' ')}`,
        ]),
  ];
}
