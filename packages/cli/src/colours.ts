import type { CodeRow } from './lines.js';

export type Colours = 16 | 256;
export type ComparedSide = 'before' | 'now';

const changed = {
  16: { before: ['41', '97'], now: ['44', '97'] },
  256: { before: ['48;5;124', '38;5;231'], now: ['48;5;23', '38;5;231'] },
} as const;

/** Paint already visible, wrapped rows. Erase to the edge first so a tab leaves no gap in the background. */
export function paintChangedRows(rows: readonly CodeRow[], side: ComparedSide, colours: Colours): string[] {
  const [background, foreground] = changed[colours][side];
  const start = `\x1b[${background}m\x1b[K\x1b[${foreground}m`;
  return rows.map(({ text, changed: marked }) => marked ? `${start}${text}\x1b[0m` : text);
}
