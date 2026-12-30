import type { ShownNote } from '@contextdoc/core';

const localDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** Used both when a note is saved and when it is read back. Output is escaped by the CLI. */
export function linesOfNote({ kind, actor, recordedAt, text, why, alternatives }: ShownNote): string[] {
  const author = actor.type === 'agent' ? `${actor.name} (agent, not validated)` : actor.name;
  const day = localDay.format(new Date(recordedAt));
  return [
    `- ${kind === 'change' ? 'Change' : 'Decision'}, ${day} — ${author}`,
    `  ${text}`,
    why === undefined ? '  Reason unknown' : `  Reason: ${why}`,
    ...(alternatives ?? []).map((alternative) => `  Discarded: ${alternative}`),
  ];
}
