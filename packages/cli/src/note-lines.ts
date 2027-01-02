import type { ShownNoEffect, ShownNote } from '@contextdoc/core';

const localDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

function authorOf(actor: ShownNote['actor']): string {
  return actor.type === 'agent' ? `${actor.name} (agent, not validated)` : actor.name;
}

export function linesOfNoEffect({ id, actor, recordedAt, text }: ShownNoEffect): string[] {
  return [
    `- Change ${id}, no effect on users, ${localDay.format(new Date(recordedAt))} — ${authorOf(actor)}`,
    `  ${text}`,
  ];
}

/** Used both when a note is saved and when it is read back. Output is escaped by the CLI. */
export function linesOfNote({ id, kind, actor, recordedAt, text, why, alternatives, reasons, replaces, replacedBy }: ShownNote): string[] {
  const day = localDay.format(new Date(recordedAt));
  return [
    `- ${kind === 'change' ? 'Change' : 'Decision'} ${id}, ${day} — ${authorOf(actor)}`,
    `  ${text}`,
    ...(why === undefined ? (reasons === undefined ? ['  Reason unknown'] : []) : [`  Reason: ${why}`]),
    ...(reasons ?? []).map((reason) => `  Reason: ${reason.why} — ${authorOf(reason.actor)}, ${localDay.format(new Date(reason.recordedAt))}`),
    ...(alternatives ?? []).map((alternative) => `  Discarded: ${alternative}`),
    ...(replaces === undefined ? [] : [`  Replaces ${replaces}`]),
    ...(replacedBy ?? []).map((replacement) => `  Replaced by ${replacement}`),
  ];
}
