import { posix } from 'node:path';
import { inlineCommand, changeInName, visible, type WayOut } from '@contextdoc/core';
import type { Line } from './lines.js';

// What to do with git with each file that stops the commands (ADR-0024, "What is missing, and what cannot be read"). A command is
// printed to be copied, so it has only what a shell and git cannot read as anything else: a file with the name that the tool gives, and
// a folder between single quotes when it has more than letters. For any other, it is said in words. No command deletes a file.

type Way<Do extends WayOut['do']> = Extract<WayOut, { do: Do }>;

const heading = 'These files stop every command that stores a name, an owner or an answer. What to do with each one:';
/** What a person changes for the id of the version that they choose. A shell reads it as a word, and git as no id. */
export const chosen = 'PUT_THE_ID_HERE';
const again = `Then run ${inlineCommand('ctxdoc lint')} again: it can name something that this was hiding.`;

/** The folder is the one of the store, as the person sees it from where they are. None when there is nothing to do. */
export function linesOfWaysOut(ways: readonly WayOut[], folder: string): Line[] {
  if (ways.length === 0) return [];
  return [heading, ...ways.flatMap((way) => linesOf(way, folder)), again];
}

function linesOf(way: WayOut, folder: string): Line[] {
  const say = (what: string): string => `  ${way.file}: ${what}`;
  switch (way.do) {
    case 'update':
      return [say('update ContextDoc, because a newer version wrote it. Leave the file as it is')];
    case 'let-open':
      return [say('give the permission to read it back')];
    case 'mend-git':
      return [say(`nobody can tell what git has of it until git can be read, so leave it as it is: ${way.why.join('. ')}. If that cannot be corrected, look for this file in another copy of the repository, and if nobody has a good one, correct it by hand or take it out of the store`)];
    case 'get-history':
      return linesToGetHistory(way, folder);
    case 'choose':
      return linesToChoose(way, folder);
    case 'take-out':
      return linesToTakeOut(way, folder);
  }
}

function linesToGetHistory(way: Way<'get-history'>, folder: string): Line[] {
  const isPart = `  ${way.file}: git has only a part of its history here, and`;
  // With no remote, git fetch does nothing and says that all went well.
  if (way.noRemote === true) {
    return [
      ...linesToSearch(`${isPart} there is no remote to bring the rest from.`, way, folder),
      ...linesToPutBack(way, folder),
      '  If it finds no good one, look for this file in another copy of the repository.',
    ];
  }
  const what = `${isPart} the good version can be in the rest. Get all of it`;
  const at = placeOf(way.file, folder);
  return at === undefined ? [`${what}, with git fetch --unshallow${inFolder(folder)}`] : [what, { command: `${at.git} fetch --unshallow` }];
}

const unnamed = 'git can still keep one that nothing names any more, such as one that was added and then written over';

function linesToTakeOut(way: Way<'take-out'>, folder: string): Line[] {
  const last = whatToTakeOut(way, folder);
  if (way.noGit === true) return [`  ${way.file}: the store is in no git repository, so there is nowhere to look for another version of it: ${last}.`];
  const looked = `not in a branch, a tag or a stash, nor in what was undone${way.merging === true ? ', nor in the other side of the merge that is not finished' : ''}, nor in what was added with git add`;
  return [
    ...linesToSearch(`  ${way.file}: no other version of it was found in git: ${looked}. ${unnamed.replace('git', 'Git')}.`, way, folder),
    ...linesToPutBack(way, folder),
    `  Only if it finds no good one: ${last}.`,
  ];
}

function whatToTakeOut({ holds, before }: Way<'take-out'>, folder: string): string {
  const where = inFolder(folder);
  // This one can be right, and be the only copy.
  if (before.length > 0) return `if ${changedBefore(before)}. If they are as they were too, take this one out of the store${where}`;
  if (holds === 'nothing') return `take it out of the store${where}`;
  const isOnlyCopy = 'no other copy of it was found, so if somebody changed it by hand, undo that change and do not delete it. If nobody did,';
  // Any record that is not of the list is what somebody wrote, and nothing can make it again.
  if (holds === 'other') return `${isOnlyCopy} correct what is wrong in it, and take it out of the store${where === '' ? '' : `${where},`} only if it never was a change record`;
  return `${isOnlyCopy} take it out of the store${where}`;
}

/** Those are never in a command: what is printed writes only over a file that is named as spoiled. */
function changedBefore(before: readonly string[]): string {
  return `this file is as it was, what somebody changed can be in what it comes after: ${before.join(' and ')}. Compare that with what git has of it, and do not change this one`;
}

/** Seen from where the person is, the store can be here, and then there is nothing to say. */
const inFolder = (folder: string): string => (folder === '.' ? '' : `, in ${folder}`);

/**
 * The tool does not choose: git shows the versions that it has, each one with its id, and the person looks at one and writes its id in the
 * command that puts it back. It is the id of what was in the file, because in that commit the file can have another name or be in another
 * folder. It is whole: in a clone made with --filter, git brings what is missing only for a whole one.
 */
function linesToChoose(way: Way<'choose'>, folder: string): Line[] {
  const { file, change, inCommits, merging, added, before } = way;
  const places = `also in other branches, tags and stashes${merging === true ? ', in what was undone and in the other side of the merge that is not finished' : ' and in what was undone'}`;
  // Every change of a stash is in a merge, and git gives no id for a file that only has another name.
  const log = `log --all --reflog${merging === true ? ' MERGE_HEAD' : ''} --full-history -m --root --no-renames`;
  // The newest is the wrong one when it is in a commit.
  const firstCanBe = '  The first id can be the one of the spoiled version itself: then what it prints is empty, or is what the file has now.';
  const addedOnly = 'a version was added with git add and is in no commit';
  const git = gitAt(file, folder);
  const lines: Line[] = [];
  if (git === undefined) {
    if (inCommits) lines.push(`  ${file}: look at the versions that git has of it, ${places}, with git ${log} --raw --no-abbrev, in ${folder}. In the lines that start with a colon, the id is the one just before the letter`, firstCanBe);
    if (added) lines.push(`  ${file}: ${addedOnly}. git ls-files --stage, in ${folder}, shows its id, which is the second number of its line`);
  } else {
    // By the change, in any folder and with any name, and with none, every record that was there. When the name of the file does not say it, all of its folder too.
    const specs = `${change !== undefined && file.includes(change) ? '' : '. '}':(top,glob)**/*${change ?? 'chg-'}*'`;
    if (inCommits) lines.push(`  ${file}: these are the versions that git has of it, ${places}, from the newest, each one with its id:`, { command: `${git} ${log} --raw --no-abbrev --no-color --date=iso --format='%n%ad, %an: %s' -- ${specs} | ${onlyIds}` }, firstCanBe);
    if (added) {
      const its = inCommits ? `  Besides, ${addedOnly}, so it is not there` : `  ${file}: ${addedOnly}`;
      lines.push(...(placeOf(file, folder) === undefined ? [`${its}. git ls-files --stage shows its id, which is the second number of its line.`] : [`${its}. This gives its id:`, { command: `${git} rev-parse ':./${posix.basename(file)}'` }]));
    }
  }
  return [
    ...lines,
    ...linesToPutBack(way, folder, before.length === 0 ? [] : [`  If ${changedBefore(before)}.`]),
    ...linesToSearch(`  If none is good, ${unnamed}.`, way, folder, ', for the same commands'),
    '  If none of those is good either, correct the file by hand, or take it out of the store.',
  ];
}

/** From the lines of --raw, ":<mode> <mode> <before> <after> <what>" and the path, the id of what was left, and nothing where it was taken out. */
const onlyIds = `sed -E -e '/^:([^ ]+ ){3}0+ /d' -e 's/^:([^ ]+ ){3}([^ ]+) [A-Z][0-9]*[[:space:]]+/  id \\2  /'`;

interface Wanted {
  file: string;
  change?: string;
}

/**
 * What looks for a record in every object that git keeps, by the line that each good version of it has. It only reads, and git reads many
 * objects each time that it is run. When a shell can read the name of the folder as something else, it is run from there.
 */
function linesToSearch(why: string, { file, change }: Wanted, folder: string, whatFor = ''): Line[] {
  const at = gitAt(file, folder);
  const git = at ?? 'git';
  const from = at === undefined ? ` First go to the folder of the store, ${folder}.` : '';
  const what = change === undefined ? 'every change record, because nothing says which one this is,' : 'this record';
  return [
    `${why}${from} This looks for ${what} in everything that git keeps here, and gives the id of each one that it finds${whatFor}:`,
    { command: `${git} cat-file --batch-all-objects --batch-check='%(objecttype) %(objectname)' | sed -n 's/^blob //p' | xargs ${git} grep --full-name --no-color -a -G -e ${lineOf(change)} | ${onlyFound}` },
    // Git ends at the first object that it cannot read, and leaves out those that come after it.
    `  If that command prints an error, it has not looked in everything. Do not take the file out of the store until git fsck${folder === '.' ? '' : `${inFolder(folder)},`} ends well and you have run that command again.`,
  ];
}

/** The line that every good version of a record has, for grep. */
const lineOf = (change = 'chg-'): string => `'^id:.*${change}'`;

/** From "<id>:" and the line, with the numbers that git can be set to put between them, the id and the change. */
const onlyFound = `sed -nE 's/^([0-9a-f]{40,}):.*(chg-[0-9a-z]{8}).*/  id \\1  \\2/p'`;

/**
 * How to see one version whole and how to put it back. With nothing chosen, or with an id that is not of a version of that record, the
 * command that puts back ends before it writes, and says so. It looks at what git prints: with -h in the place of the id, git ends well.
 */
function linesToPutBack({ file, change }: Wanted, folder: string, afterLooking: readonly string[] = []): Line[] {
  const git = gitAt(file, folder);
  if (git === undefined) return ['  git cat-file blob, with that id, prints one whole. Look at it before you copy it into the file.', ...afterLooking];
  const look: Line[] = [`  Look at one whole before you put it back, with its id in place of ${chosen}:`, { command: `${git} cat-file blob ${chosen}` }, ...afterLooking];
  const at = placeOf(file, folder);
  if (at === undefined) return [...look, '  To put back the good one, copy what that prints into the file.'];
  const print = `${git} cat-file blob "$id"`;
  const noContent = 'Nothing was changed: git has no file content here with that id. If one of these commands gave it, that content is missing: git fsck says what else is, and another copy of the repository can have it';
  const notGood = `Nothing was changed: what has that id does not have the line "id: ${change ?? ''}", so it is not a good version of this file`;
  const put = `if ! ${print} >/dev/null 2>&1; then echo '${noContent}'; elif ${print} | grep -q ${lineOf(change)}; then ${print} > ${at.path} && ${git} add -- ${at.spec}; else echo '${notGood}'; fi`;
  return [...look, '  Put back the good one, with the same id:', { command: `id=${chosen}; ${put}` }];
}

/**
 * How a command names a file, from where the person is, or undefined when none can. Git is run in the folder of the file, which is where its
 * history was read: the person can be in another repository, or in none.
 */
function placeOf(file: string, folder: string): { git: string; spec: string; path: string } | undefined {
  const git = gitAt(file, folder);
  if (changeInName(file) === undefined || git === undefined) return undefined;
  return { git, spec: `':(literal)${posix.basename(file)}'`, path: quoted(posix.join(folder, file)) };
}

/** Git in the folder of a file of the store, or undefined when a shell could read the name of that folder as something else. */
export function gitAt(file: string, folder: string): string | undefined {
  const its = posix.join(folder, posix.dirname(file));
  // Between single quotes, a shell can still read a backslash as something else.
  return /[\p{Quotation_Mark}`\\]/u.test(its) || visible(its) !== its ? undefined : `git -C ${quoted(its)}`;
}

function quoted(path: string): string {
  return /^[A-Za-z0-9._/-]+$/.test(path) ? path : `'${path}'`;
}
