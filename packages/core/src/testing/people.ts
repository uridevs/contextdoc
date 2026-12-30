import { intentOfPeople } from '../model/person-names.js';
import { serializeDocument } from '../model/serialize.js';

export interface PeopleRecordCase {
  /** The last characters of its id. */
  id: string;
  list: string[];
  /** The whole list when it is not given, as in the first record. */
  add?: string[];
  remove?: string[];
  after?: string[];
  lost?: string[];
  by?: string;
  recordedAt?: string;
}

/** A record of the list of who can answer, as the tool writes it: its id in the store and its text. */
export function peopleRecord({ id, list, add = list, remove = [], after = [], lost = [], by = list[0] ?? '', recordedAt = '2026-12-17T08:00:00Z' }: PeopleRecordCase): { name: string; text: string } {
  const change = `chg-${id.padStart(8, '0')}`;
  const text = serializeDocument('changeRecord', {
    ...{ contextdoc: 1, id: change, origin: 'manual', actor: { type: 'human', name: by }, intent: intentOfPeople },
    ...{ decisions: [], rules: [], refs: { commits: [] }, files: [] },
    delta: [
      {
        ...{ op: 'people', recordedAt, list },
        ...(after.length > 0 && { after: after.map((one) => `chg-${one.padStart(8, '0')}`) }),
        ...(add.length > 0 && { add }),
        ...(remove.length > 0 && { remove }),
        ...(lost.length > 0 && { lost: lost.map((one) => `chg-${one.padStart(8, '0')}`) }),
      },
    ],
    status: 'applied',
  });
  return { name: `${recordedAt.slice(0, 10)}-${change}`, text };
}
