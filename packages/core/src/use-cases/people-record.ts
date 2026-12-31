import { intentOfPeople } from '../model/person-names.js';
import type { ChangeRecord } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import { timestampOf } from '../ports/clock.js';
import { documentPath, sortIds } from '../ports/store.js';
import type { Recorded } from './lint.js';
import { storedAsLost } from './lost.js';
import type { LostOfTheList } from './people.js';
import type { AnswerContext } from './two-steps.js';

/** The last records of the list, which the next one comes after, each with its file. */
export type LastRecords = readonly { change: string; file: string }[];

export function lastRecordsOf({ people, changeFiles }: Recorded): LastRecords {
  return people.last.map((change) => ({ change, file: changeFiles.get(change) ?? '' }));
}

export interface PeopleChange {
  /** Who answered. */
  name: string;
  /** The whole list as the change leaves it. */
  list: readonly string[];
  add?: readonly string[];
  remove?: readonly string[];
  last: LastRecords;
  /** The records of the list that are not there, which the question named. */
  lost: readonly LostOfTheList[];
}

/** The only place that writes a record of the list. To be called with the store taken. */
export async function writePeople({ store, clock, ids }: AnswerContext, { name, list, add, remove, last, lost }: PeopleChange): Promise<{ changeRecord: ChangeRecord; changeFile: string }> {
  const recordedAt = timestampOf(clock);
  const changeRecord: ChangeRecord = {
    contextdoc: 1,
    id: ids.next('chg'),
    origin: 'manual',
    actor: { type: 'human', name },
    intent: intentOfPeople,
    decisions: [],
    rules: [],
    refs: { commits: [] },
    files: [],
    delta: [
      {
        op: 'people',
        recordedAt,
        ...(last.length > 0 && { after: last.map((one) => one.change) }),
        list: sortIds(list),
        ...(add !== undefined && { add: sortIds(add) }),
        ...(remove !== undefined && { remove: sortIds(remove) }),
        ...storedAsLost(lost),
      },
    ],
    status: 'applied',
  };
  // Change records are kept as <date>-<id>, the layout of docs/architecture.md.
  const changeName = `${recordedAt.slice(0, 10)}-${changeRecord.id}`;
  await store.write('change', changeName, serializeDocument('changeRecord', changeRecord));
  return { changeRecord, changeFile: documentPath('change', changeName) };
}
