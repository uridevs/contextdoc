import { posix } from 'node:path';
import { changeInName, visible, type WayOut } from '@contextdoc/core';
import type { Line } from './lines.js';

// What to do with git with each file that stops the commands (ADR-0024, "What is missing, and what cannot be read"). A command is
// printed to be copied, so it has only what a shell and git cannot read as anything else: a file with the name that the tool gives, and
// a folder between single quotes when it has more than letters. For any other, it is said in words.

const heading = 'These files stop every command that stores a name, an owner or an answer. What to do with each one:';
/** Also those that no branch has any more, where the good version can be too. */
const everyCommit = '--all --reflog';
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
      return [say(`nobody can tell what git has of it until git can be read, so leave it as it is: ${way.why.join('. ')}`)];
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
    case 'look': {
      const what = way.inCommits
        ? 'nobody can tell from here which version is the good one, and commits have some that can be. Look at them before you change or take out anything'
        : 'nobody can tell from here whether what was added with git add is good. Look at it before you change or take out anything';
      // By the change, in any folder and with any name, and with none, every record that was there. So the name of the file does not count.
      const git = way.inCommits ? gitAt(way.file, folder) : at?.git;
      if (git === undefined) return [say(`${what}${where}`)];
      const command = way.inCommits ? `log ${everyCommit} --name-status -- ':(top,glob)**/*${way.change ?? 'chg-'}*'` : `show ':./${posix.basename(way.file)}'`;
      return [say(what), { command: `${git} ${command}` }];
    }
    case 'take-out': {
      const first = way.isOnlyCopy ? 'there is no other copy of it, so if somebody changed it by hand, undo that change and do not delete it. If nobody did, ' : '';
      const from = way.added ? ' and of what was added with git add' : '';
      const look = way.inCommits ? '. Before, look at what the commits have of it' : '';
      const log = at !== undefined && way.inCommits ? [{ command: `${at.git} log ${everyCommit} -- ${at.spec}` }] : [];
      const isPlaced = at === undefined ? where : '';
      // Any other record is what somebody wrote, and nothing can make it again. So no command is given that deletes it.
      if (way.holds === 'other') {
        return [say(`${first}git never had it good: correct what is wrong in it, and take it out of the store${from} only if it never was a change record${isPlaced}${look}`), ...log];
      }
      const what = `${first}git never had it good, so take it out of the store${from}${isPlaced}${look}`;
      return at === undefined ? [say(what)] : [say(what), ...log, { command: way.added ? `${at.git} rm -f -- ${at.spec}` : `rm -- ${at.path}` }];
    }
  }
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
