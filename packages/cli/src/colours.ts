import type { CodePart, Passage } from '@contextdoc/core';
import { codeRowsFor } from './lines.js';

export type Colours = 16 | 256;
export type ComparedSide = 'before' | 'now';

const palettes = {
  16: {
    background: { plain: '40', before: '41', now: '44' },
    rest: { plain: '97', changed: '97' },
    plain: { keyword: '96', string: '93', number: '92', comment: '37' },
    changed: { keyword: '97', string: '97', number: '97', comment: '97' },
  },
  256: {
    background: { plain: '48;5;234', before: '48;5;124', now: '48;5;23' },
    rest: { plain: '38;5;252', changed: '38;5;231' },
    plain: { keyword: '38;5;117', string: '38;5;222', number: '38;5;219', comment: '38;5;108' },
    changed: { keyword: '38;5;117', string: '38;5;222', number: '38;5;219', comment: '38;5;151' },
  },
} as const;

/** Paint already visible, wrapped rows. Erase to the edge first so a tab leaves no gap in the background. */
export function codeFor(passages: readonly Passage[], columns: number | undefined, colours: Colours | undefined, side: ComparedSide = 'now', marked?: ReadonlySet<number>, showSpaces?: ReadonlySet<number>): string[] {
  const rows = codeRowsFor(passages, columns, marked, showSpaces, colours !== undefined);
  if (colours === undefined) return rows.map(({ text }) => text);
  const palette = palettes[colours];
  return rows.map(({ text, changed, parts = [] }) => {
    const row = changed ? 'changed' : 'plain';
    const rest = palette.rest[row];
    let writing = `\x1b[${palette.background[changed ? side : 'plain']}m\x1b[K`;
    let last: string | undefined;
    let at = 0;
    const put = (to: number, kind?: CodePart['kind']): void => {
      if (to <= at) return;
      const foreground = kind === undefined ? rest : palette[row][kind];
      if (foreground !== last) writing += `\x1b[${foreground}m`;
      writing += text.slice(at, to);
      last = foreground;
      at = to;
    };
    for (const { start, end, kind } of parts) {
      put(start);
      put(end, kind);
    }
    put(text.length);
    return writing + '\x1b[0m';
  });
}
