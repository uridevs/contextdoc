import type { Anchoring, CodeText } from './anchoring.js';

/** How far one file is looked for. */
export interface SearchLimit {
  milliseconds: number;
  /** How many versions are read, each content once. */
  versions: number;
}

/** Why a version that was looked for can be one that nobody looked at. */
export type Gap =
  /** The clone has only the last part of the history, or git goes through it only with what the repository gives in place of the real one. */
  | 'history-not-whole'
  /** Git knows of a version and does not have it in this clone, as in a partial one. It is not brought from anywhere. */
  | 'version-not-here'
  | 'version-too-big'
  /** It came to its limit. */
  | 'stopped';

/** The code as it was in one version, asked for with the path that the file has in it, or why there is one that is not read. */
export type PastVersion = { code: Anchoring & CodeText } | { gap: Gap };

/** What git has of the files of the repository. It only reads, runs nothing of the project and brings nothing from another repository. */
export interface PastFiles {
  /**
   * The versions of a file, given by its path from the root, from the newest to the oldest, each content once: also what git add left, and what
   * is in another branch or was undone. What the file had under another path is not among them. With none, git has none.
   * It rejects with a CommandError when git cannot be read, or there is no repository.
   */
  versionsOf(path: string, limit: SearchLimit): AsyncIterable<PastVersion>;
  /** A clock that only goes forward, in milliseconds, whatever somebody does to that of the computer. */
  now(): number;
}
