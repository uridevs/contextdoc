/** What git has of the files of the store. It only reads: neither the files nor what was added with git add change. */
export interface History {
  /**
   * What git has that can be one file, given by its path in the store, or undefined when the store is in no repository. Rejects with a
   * CommandError when git cannot be read: then nobody knows what it has.
   */
  of(file: string): Promise<FileHistory | undefined>;
}

export interface FileHistory {
  /** False in a clone that has only the last part of the history: a good version can be in the part that is missing. */
  whole: boolean;
  /** When it is not whole: the repository has no remote to bring the rest from. */
  noRemote?: boolean;
  /**
   * What the commits left in the folder of the file, and in any other file that can hold a record, wherever it is: in any branch, tag or
   * stash, and in what was undone. What is in them is not read.
   */
  inCommits: readonly VersionInGit[];
  /** The id of what git add left of the file. None when it is not added, or while a merge is not finished. */
  added?: string;
}

export interface VersionInGit {
  /** From the root of the repository. */
  path: string;
  /** The one that git gives to what the file had. */
  id: string;
}
