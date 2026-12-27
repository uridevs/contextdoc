import { posix } from 'node:path';
import { changeInName, visible, type WayOut } from '@contextdoc/core';
import type { Line } from './lines.js';

// What to do with git with each file that stops the commands (ADR-0024, "What is missing, and what cannot be read"). A command is
// printed to be copied, so it has only what a shell and git cannot read as anything else: a file with the name that the tool gives, and
// a folder between single quotes when it has more than letters. For any other, it is said in words.

const heading = 'These files stop every command that stores a name, an owner or an answer. What to do with each one:';
/** What a person changes for the id of the version that they choose. A shell reads it as a word, and git as no id. */
const chosen = 'PUT_THE_ID_HERE';
const again = 'Then run ctxdoc lint again: it can name something that this was hiding.';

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
    case 'choose':
      return linesToChoose(way, folder);
    case 'get-history':
    case 'take-out':
      break;
  }
  const at = placeOf(way.file, folder);
  // Seen from where they are, the store can be here, and then there is nothing to say.
  const where = folder === '.' ? '' : `, in ${folder}`;
  if (way.do === 'get-history') {
    const isPart = 'git has only a part of its history here, and the good version can be in the rest';
    // With no remote, git fetch does nothing and says that all went well.
    if (way.noRemote === true) return [say(`${isPart}. There is no remote to bring it from, so look for this file in another copy of the repository`)];
    const what = `${isPart}. Get all of it`;
    return at === undefined ? [say(`${what}, with git fetch --unshallow${where}`)] : [say(what), { command: `${at.git} fetch --unshallow` }];
  }
  const none = 'no other version of it was found in git';
  // This one can be right, and be the only copy. So no command is given that deletes it.
  if (way.before.length > 0) return [say(`${none}. ${changedBefore(way.before)}. Only if they are as they were, take this one out of the store${where}`)];
  const first = way.holds === 'nothing' ? '' : 'no other copy of it was found, so if somebody changed it by hand, undo that change and do not delete it. If nobody did, ';
  // Any other record is what somebody wrote, and nothing can make it again.
  if (way.holds === 'other') return [say(`${first}correct what is wrong in it, and take it out of the store only if it never was a change record${at === undefined ? where : ''}`)];
  const what = `${first === '' ? `${none}, so ` : first}take it out of the store`;
  return at === undefined ? [say(`${what}${where}`)] : [say(what), { command: `rm -- ${at.path}` }];
}

/** Those are never in a command: what is printed writes only over a file that is named as spoiled. */
function changedBefore(before: readonly string[]): string {
  return `If this file is as it was, what somebody changed can be in what it comes after: ${before.join(' and ')}. Compare that with what git has of it, and do not change this one`;
}

/**
 * The tool does not choose: git shows the versions that it has, each one with its id, and the person looks at one and writes its id in the
 * command that puts it back. It is the id of what was in the file, because in that commit the file can have another name or be in another
 * folder. With nothing chosen, or with an id that is not of a version of this file, that command ends before it writes, and says so.
 */
function linesToChoose({ file, change, inCommits, merging, added, before }: Extract<WayOut, { do: 'choose' }>, folder: string): Line[] {
  const comesAfter = before.length === 0 ? [] : [`  ${changedBefore(before)}.`];
  const none = '  If none is good, correct the file by hand, or take it out of the store.';
  const places = `also in other branches, tags and stashes${merging === true ? ', in what was undone and in the other side of the merge that is not finished' : ' and in what was undone'}`;
  // Every change of a stash is in a merge, and git gives no id for a file that only has another name.
  const log = `log --all --reflog${merging === true ? ' MERGE_HEAD' : ''} --full-history -m --root --no-renames`;
  const at = placeOf(file, folder);
  const git = at?.git ?? gitAt(file, folder);
  if (git === undefined) {
    return [
      ...(inCommits ? [`  ${file}: look at the versions that git has of it, ${places}, with git ${log} --raw --no-abbrev, in ${folder}. In the lines that start with a colon, the id is the one just before the letter`] : []),
      ...(added ? [`  ${file}: a version was added with git add and is in no commit. git ls-files --stage, in ${folder}, shows its id, which is the second number of its line`] : []),
      '  git cat-file blob, with that id, prints one whole. Look at it before you copy it into the file.',
      ...comesAfter,
      none,
    ];
  }
  // By the change, in any folder and with any name, and with none, every record that was there. When the name of the file does not say it, all of its folder too.
  const specs = `${change !== undefined && file.includes(change) ? '' : '. '}':(top,glob)**/*${change ?? 'chg-'}*'`;
  const addedOnly = 'a version was added with git add and is in no commit';
  const lines: Line[] = [];
  if (inCommits) lines.push(`  ${file}: these are the versions that git has of it, ${places}, from the newest, each one with its id:`, { command: `${git} ${log} --raw --abbrev=12 --no-color --date=iso --format='%n%ad, %an: %s' -- ${specs} | ${onlyIds}` });
  if (added) {
    const its = inCommits ? `  Besides, ${addedOnly}, so it is not there` : `  ${file}: ${addedOnly}`;
    lines.push(...(at === undefined ? [`${its}. git ls-files --stage shows its id, which is the second number of its line.`] : [`${its}. This gives its id:`, { command: `${git} rev-parse --short=12 ':./${posix.basename(file)}'` }]));
  }
  lines.push(`  Look at one whole before you put it back, with its id in place of ${chosen}:`, { command: `${git} cat-file blob ${chosen}` }, ...comesAfter);
  if (at === undefined) return [...lines, '  To put back the good one, copy what that prints into the file.', none];
  const hasIt = `${git} ${log} --format=%h --find-object="$id" -- ${specs}`;
  const isAdded = `${git} ls-files --stage -- ${at.spec} | grep " $(${git} rev-parse "$id") "`;
  const isOfIt = `${git} cat-file -e "$id^{blob}" 2>/dev/null && ${added ? `{ ${hasIt}; ${isAdded}; }` : hasIt} | grep -q .`;
  const put = `${git} cat-file blob "$id" > ${at.path} && ${git} add -- ${at.spec}`;
  return [...lines, '  Put back the good one, with the same id:', { command: `id=${chosen}; if ${isOfIt}; then ${put}; else echo 'Nothing was changed: that is not the id of a version of this file'; fi` }, none];
}

/** From the lines of --raw, ":<mode> <mode> <before> <after> <what>" and the path, the id of what was left, and nothing where it was taken out. */
const onlyIds = `sed -E -e '/^:([^ ]+ ){3}0+ /d' -e 's/^:([^ ]+ ){3}([^ ]+) [A-Z][0-9]*[[:space:]]+/  id \\2  /'`;

/**
 * How a command names a file, from where the person is, or undefined when none can. Git is run in the folder of the file, which is where its
 * history was read: the person can be in another repository, or in none.
 */
function placeOf(file: string, folder: string): { git: string; spec: string; path: string } | undefined {
  const git = gitAt(file, folder);
  if (changeInName(file) === undefined || git === undefined) return undefined;
  return { git, spec: `':(literal)${posix.basename(file)}'`, path: quoted(posix.join(folder, file)) };
}

function gitAt(file: string, folder: string): string | undefined {
  const its = posix.join(folder, posix.dirname(file));
  // Between single quotes, a shell can still read a backslash as something else.
  return /[\p{Quotation_Mark}`\\]/u.test(its) || visible(its) !== its ? undefined : `git -C ${quoted(its)}`;
}

function quoted(path: string): string {
  return /^[A-Za-z0-9._/-]+$/.test(path) ? path : `'${path}'`;
}
