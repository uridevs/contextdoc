/** The files of the repository, by their path from its root. Nothing of what they hold is read. */
export interface RepositoryFiles {
  /** Rejects with a CommandError when a folder on the way is there and cannot be read. */
  find(path: string): Promise<FoundFile>;
}

export type FoundFile =
  /** Where the path leads once symbolic links are followed: the same for two paths of one file. */
  | { ok: true; file: string }
  /** Why there is no such file, as a sentence that names the path. */
  | { ok: false; problem: string };
