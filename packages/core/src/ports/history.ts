/** What git has of the files of the store. It only reads: neither the files nor what was added with git add change. */
export interface History {
  /**
   * What git has of one file, given by its path in the store, or undefined when the store is in no repository. Rejects with a
   * CommandError when git cannot be read: then nobody knows what it has.
   */
  of(file: string): Promise<FileHistory | undefined>;
  /**
   * The path, from the root of the repository, of every other file that can hold a change record and that a commit has or had, in any
   * folder. A record is there when the store was moved, or the file was given another name. Rejects as of() does.
   */
  elsewhere(file: string): Promise<readonly string[]>;
}

export interface FileHistory {
  /** False in a clone that has only the last part of the history: a good version can be in the part that is missing. */
  whole: boolean;
  /** When it is not whole: the repository has no remote to bring the rest from. */
  noRemote?: boolean;
  /**
   * Each version that a commit left: first the one of the current commit, and then all of them, the newest first, also of commits that no
   * branch has any more. The last one is the first that git had. One that came back is there each time.
   */
  versions: readonly ({ commit: string } & VersionText)[];
  /** What git add left. None when the file is not added. */
  added?: VersionText;
}

export interface VersionText {
  /** None when it is not text in UTF-8, or when git cannot take one version from there, as while a merge is not finished. */
  text?: string;
}
