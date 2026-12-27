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
    case 'get-history':
    case 'restore':
    case 'look':
    case 'take-out':
      break;
  }
  const at = placeOf(way.file, folder);
  // Seen from where they are, the store can be here, and then there is nothing to say.
  const where = folder === '.' ? '' : `, in ${folder}`;
  switch (way.do) {
    case 'get-history': {
      const isPart = 'git has only a part of its history here, and the good version can be in the rest';
      // With no remote, git fetch does nothing and says that all went well.
      if (way.noRemote === true) return [say(`${isPart}. There is no remote to bring it from, so look for this file in another copy of the repository`)];
      const what = `${isPart}. Get all of it`;
      return at === undefined ? [say(`${what}, with git fetch --unshallow${where}`)] : [say(what), { command: `${at.git} fetch --unshallow` }];
    }
    case 'restore': {
      const isInCommit = way.from === 'commit';
      if (at === undefined) return [say(isInCommit ? `put it back from git as commit ${way.commit} has it, which is good${where}` : `put it back as it was added with git add, which is good${where}`)];
      return isInCommit
        ? [say('put back the good version, which git has in a commit'), { command: `${at.git} restore --source=${way.commit} --staged --worktree -- ${at.spec}` }]
        : [say('put back the good version, which is the one that was added with git add'), { command: `${at.git} restore --worktree -- ${at.spec}` }];
    }
    case 'look':
      return [...(way.added === true ? linesToLookAtAdded(way, at, where) : []), ...(way.inCommits ? linesToChoose(way, at, folder) : [])];
    case 'take-out': {
      const first = way.isOnlyCopy ? 'no other copy of it was found, so if somebody changed it by hand, undo that change and do not delete it. If nobody did, ' : '';
      const from = way.added ? ' and of what was added with git add' : '';
      const look = way.inCommits ? '. Before, look at what the commits have of it' : '';
      const log = at !== undefined && way.inCommits ? [{ command: `${at.git} log -- ${at.spec}` }] : [];
      const isPlaced = at === undefined ? where : '';
      // Any other record is what somebody wrote, and nothing can make it again. So no command is given that deletes it.
      if (way.holds === 'other') {
        return [say(`${first}no good version of it was found in git: correct what is wrong in it, and take it out of the store${from} only if it never was a change record${isPlaced}${look}`), ...log];
      }
      const what = `${first}no good version of it was found in git, so take it out of the store${from}${isPlaced}${look}`;
      return at === undefined ? [say(what)] : [say(what), ...log, { command: way.added ? `${at.git} rm -f -- ${at.spec}` : `rm -- ${at.path}` }];
    }
  }
}

type Look = Extract<WayOut, { do: 'look' }>;
type Place = NonNullable<ReturnType<typeof placeOf>>;

function linesToLookAtAdded({ file }: Look, at: Place | undefined, where: string): Line[] {
  const what = `  ${file}: nobody can tell from here whether what was added with git add is good. Look at it before you change or take out anything`;
  if (at === undefined) return [`${what}, and if it is good, put it back as it was added${where}`];
  return [`${what}:`, { command: `${at.git} show ':./${posix.basename(file)}'` }, '  If it is good, put it back:', { command: `${at.git} restore --worktree -- ${at.spec}` }];
}

/**
 * The tool does not choose here: git shows all that it has, and the person writes the id of the good one in the command that puts it back.
 * That is the id of what is in the file, because in that commit the file can have another name or be in another folder. As it is printed,
 * with nothing chosen, or with the id of a commit, the command ends before it writes.
 */
function linesToChoose({ file, change }: Look, at: Place | undefined, folder: string): Line[] {
  const what = `  ${file}: nobody can tell from here which version is the good one. Look at the ones that git has, also in other branches, tags and stashes and in what was undone, before you change or take out anything`;
  const none = '  If none is good, correct the file by hand, or take it out of the store.';
  const its = 'In what the other command shows, it is the one after the two dots, in the line that starts with index';
  // Every change of a stash is in a merge, and git gives no id for a file that only has another name.
  const log = 'log --all --reflog --full-history -m -p --no-renames';
  const git = at?.git ?? gitAt(file, folder);
  if (git === undefined) return [`${what}, with git ${log}, in ${folder}. git cat-file blob, with the id after the two dots in the line that starts with index, prints the good one, to copy it into the file`, none];
  // By the change, in any folder and with any name, and with none, every record that was there. When the name of the file does not say it, all of its folder too.
  const specs = `${change !== undefined && file.includes(change) ? '' : '. '}':(top,glob)**/*${change ?? 'chg-'}*'`;
  const look = [`${what}:`, { command: `${git} ${log} -- ${specs}` }];
  if (at === undefined) return [...look, `  To see the good one whole, write its id in place of ${chosen}. ${its}. Then copy what this prints into the file:`, { command: `${git} cat-file blob ${chosen}` }, none];
  const put = `id=${chosen}; ${git} cat-file -e "$id^{blob}" && ${git} cat-file blob "$id" > ${at.path} && ${git} add -- ${at.spec}`;
  return [...look, `  To put back the good one, write its id in place of ${chosen}. ${its}:`, { command: put }, none];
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

function gitAt(file: string, folder: string): string | undefined {
  const its = posix.join(folder, posix.dirname(file));
  // Between single quotes, a shell can still read a backslash as something else.
  return /[\p{Quotation_Mark}`\\]/u.test(its) || visible(its) !== its ? undefined : `git -C ${quoted(its)}`;
}

function quoted(path: string): string {
  return /^[A-Za-z0-9._/-]+$/.test(path) ? path : `'${path}'`;
}
