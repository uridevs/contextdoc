import { visible, type LostOfTheList, type LostRecord, type ReaffirmQuestion } from '@contextdoc/core';
import type { Line } from './lines.js';
import { chosen, gitAt } from './way-out-lines.js';

// What a question says of the records that are not there, before what a yes does (ADR-0024, "What is missing, and what cannot be read"):
// how to look for each one in git, how to put it back, and that a yes stores that it is lost. Git is not asked here.

/** The folder is the one of the store, as the person sees it from where they are. */
export function linesOfLost(lost: readonly LostOfTheList[], folder: string): Line[] {
  if (lost.length === 0) return [];
  const isOne = lost.length === 1;
  const it = isOne ? 'it' : 'them';
  return [
    `${isOne ? 'One' : String(lost.length)} of the records of the list of who can answer ${isOne ? 'is not there, and another one comes' : 'are not there, and others come'} after ${it}:`,
    ...lost.map(({ change, files }) => `  ${change}, which ${files.join(' and ')} ${files.length === 1 ? 'comes' : 'come'} after`),
    `If ${isOne ? 'it' : 'they'} can be found, do not answer yes: press Enter, which saves nothing, and put ${it} back.`,
    ...lost.flatMap(({ change }) => linesToPutBack(change, folder)),
    '  If git gives no id, look for it in another copy of the repository.',
    `A yes stores that ${isOne ? 'it is' : 'they are'} lost, and then check and lint do not name ${it} any more.`,
  ];
}

/** The same of the records about a claim, in the question of an answer. */
export function linesOfLostRecords(lost: readonly LostRecord[]): string[] {
  if (lost.length === 0) return [];
  const [isOne, it] = lost.length === 1 ? [true, 'it'] : [false, 'them'];
  return [
    `${isOne ? 'One of the records of this claim is' : `${String(lost.length)} of the records of this claim are`} not there. If ${isOne ? 'it' : 'they'} can be found, do not answer yes: press Enter, which saves nothing, and put ${it} back.`,
    ...lost.map(({ change, putBack }) => `  ${change}: ${putBack}`),
    ...(lost.some(({ is }) => is === 'add') ? ['Without the record that brought the claim, nobody can tell whether its kind, its audience, its alternatives, its sources and who wrote it are as they were.'] : []),
    `A yes stores that ${isOne ? 'it is' : 'they are'} lost, and then check and lint do not name ${it} any more.`,
    '',
  ];
}

/** The end of the last line of a question, which says all that a yes does. */
export function andStoresLost(lost: readonly unknown[]): string[] {
  return lost.length === 0 ? [] : [`store that ${String(lost.length)} of its records ${lost.length === 1 ? 'is' : 'are'} lost`];
}

export function lostCorrectionCount(count: number, others = false): string {
  return `${String(count)}${others ? ' other' : ''} lost correction${count === 1 ? '' : 's'}`;
}

export const lookalikeTexts = 'The texts differ in characters that look alike.';

// Only these letters have the same form as their Latin counterparts. Keep accents in the comparison.
const sameForm = new Map(Array.from('аеорсхіјѕАВЕКМНОРСТХІЈЅοΑΒΕΖΗΙΚΜΝΟΡΤΥΧ', (letter, index) =>
  [letter, 'aeopcxijsABEKMHOPCTXIJSoABEZHIKMNOPTYX'.charAt(index)] as const,
));

export interface ClaimTextComparison {
  show: (text: string) => string;
  lookalikes: boolean;
  looksAlike: (first: string, second: string) => boolean;
}

/** Give each text one spelling on screen, even if it is printed under more than one label. */
export function compareClaimTexts(values: readonly (string | undefined)[], hasLostCorrection: boolean): ClaimTextComparison {
  const texts = [...new Set(values.filter((value) => value !== undefined))];
  const withoutSpacing = (text: string): string => text.normalize().trim().replace(/\s+/gu, ' ');
  const spaces = (text: string): string[] | null => text.normalize().match(/\s+/gu);
  const otherSpace = /[^\S ]/u;
  const shown = new Map(texts.map((text) => {
    const differentSpaces = texts.some((other) => text !== other && withoutSpacing(text) === withoutSpacing(other) &&
      JSON.stringify(spaces(text)) !== JSON.stringify(spaces(other)) && (hasLostCorrection || otherSpace.test(text) || otherSpace.test(other)));
    if (!differentSpaces) return [text, text];
    const marked = text.replace(/\p{Zs}/gu, (space) => space === ' ' ? space : `{U+${space.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}}`)
      .replace(/^ +| {2,}| +$/g, (run) => '{U+0020}'.repeat(run.length));
    return [text, marked];
  }));
  const onScreen = new Map([...shown].map(([text, marked]) => {
    const printed = visible(marked);
    const key = hasLostCorrection
      ? printed.normalize('NFD').replace(/[\p{Script=Cyrillic}\p{Script=Greek}]/gu, (letter) => sameForm.get(letter) ?? letter)
      : printed.normalize();
    return [text, key];
  }));
  return {
    show: (text) => shown.get(text) ?? text,
    lookalikes: new Set(onScreen.values()).size < texts.length,
    looksAlike: (first, second) => first !== second && onScreen.has(first) && onScreen.get(first) === onScreen.get(second),
  };
}

export function linesOfLostCorrections(
  corrections: NonNullable<ReaffirmQuestion['corrections']>,
  { show, looksAlike }: ClaimTextComparison,
  others: readonly { label: string; text: string }[],
): string[] {
  return [
    corrections.length === 1 ? 'Lost correction, which the claim does not have:' : 'Lost corrections, which the claim does not have:',
    ...corrections.flatMap(({ file, name, recordedAt, text, everAdded }, index) => [
      `  ${file} says that ${name}${everAdded ? '' : ' (no record ever added them to the list of who can answer)'} corrected it on ${recordedAt.slice(0, 10)} to:`,
      `    ${show(text)}`,
      ...[...others, ...corrections.slice(index + 1).map((other) => ({ label: 'another lost correction', text: other.text }))]
        .filter((other) => looksAlike(text, other.text))
        .map(({ label }) => `    This lost correction and ${label} look the same, but some of their characters are different.`),
    ]),
  ];
}

/**
 * By the commit and not by the content, so that git gives the file its name. Any commit that brought it is good, because nothing changes a
 * record. With no id chosen, or with one of nothing, git changes nothing and says so.
 */
function linesToPutBack(change: string, folder: string): Line[] {
  const git = gitAt(`changes/${change}`, folder);
  if (git === undefined) return [`  Look for ${change} with git log --all --full-history, in ${folder}/changes, and put it back with git checkout, but not over another file.`];
  const its = `'*${change}*'`;
  return [
    `  This looks for ${change} in git, and gives the id of each commit that has it:`,
    { command: `${git} --no-pager log --all --reflog --full-history -m --root --no-renames --diff-filter=AM --no-color --date=iso --format='  id %H  %ad, %an: %s' -- ${its}` },
    `  This puts it back, with one of those ids in place of ${chosen}. Do not run it if a file there already has that change in its name:`,
    { command: `${git} checkout ${chosen} -- ${its}` },
  ];
}
