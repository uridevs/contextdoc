import { holdsEmail } from '../model/person-names.js';
import type { Actor, NoteOp, NoteRecord } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import { problemsOfNewTexts, withoutNotSeen, whyNotOneLine } from '../model/texts.js';
import { timestampOf } from '../ports/clock.js';
import { documentPath } from '../ports/store.js';
import type { KeptRecord } from './as-recorded.js';
import { authorToStore } from './author.js';
import { assertCapabilityId, readListedCapability } from './capabilities.js';
import type { ClaimContext } from './claims.js';
import { CommandError } from './command-error.js';
import { assertNamesCanBeStored, readRecorded } from './lint.js';

type NoteInput = Omit<NoteOp, 'op' | 'recordedAt'>;
export type ShownNote = NoteOp & Pick<NoteRecord, 'id' | 'actor'>;
export class NoteCapabilityError extends CommandError {}

const noteLimit = 2000;
const noteNumbers = new Intl.NumberFormat('en-US');

/** Counts Unicode code points, not UTF-16 code units. A record already in the store has no size limit. */
function assertNoteLength({ kind, text, why, alternatives = [] }: NoteInput): void {
  const length = [text, why ?? '', ...alternatives].reduce((sum, value) => sum + Array.from(value).length, 0);
  if (length > noteLimit) {
    throw new CommandError(`the text, the reason and what was discarded have ${noteNumbers.format(length)} characters together, and a note can have ${noteNumbers.format(noteLimit)}. Nothing was saved: say it in fewer words, or note each ${kind} on its own`);
  }
}

export async function writeNote({ store, clock, ids }: ClaimContext, input: NoteInput, given: Actor): Promise<ShownNote> {
  const texts = [['--text', input.text], ['--why', input.why], ...(input.alternatives ?? []).map((value) => ['--alternative', value] as const)] as const;
  for (const [option, value] of texts) {
    if (value !== undefined && withoutNotSeen(value).trim() === '') throw new CommandError(`${option} must not be empty. Nothing was saved: give it a text`);
  }
  const problems = problemsOfNewTexts({ text: input.text, why: input.why, alternatives: input.alternatives });
  if (problems.length > 0) {
    throw new CommandError('the note must use one line for each text. Nothing was saved: remove line breaks and control characters', problems);
  }
  const looksLikeEmail = (value: string): boolean => holdsEmail(withoutNotSeen(value));
  const parts: string[] = [];
  if (looksLikeEmail(input.text)) parts.push('the text');
  if (input.why !== undefined && looksLikeEmail(input.why)) parts.push('the reason');
  if (input.alternatives?.some(looksLikeEmail)) parts.push('what was discarded');
  const last = parts.pop();
  if (last !== undefined) {
    const where = parts.length === 0 ? last : `${parts.join(', ')} and ${last}`;
    throw new CommandError(`e-mail or something that looks like one in ${where}. A quote or backtick just before @ counts too. Nothing was saved: remove the e-mail. For other text, leave out @ or put a space before it`);
  }
  assertNoteLength(input);
  const nameProblem = whyNotOneLine(given.name);
  if (nameProblem !== undefined) throw new CommandError(`the name of the author ${nameProblem}. Nothing was saved: give the name on one line`);
  if (withoutNotSeen(given.name).trim() === '') {
    throw new CommandError('the name of the author must not be empty. Nothing was saved: give a name, or use --agent unknown if nobody knows it');
  }
  const { type, name } = authorToStore(given);
  const actor = { type, name };
  return store.exclusively(async () => {
    const capabilities = await store.list('capability');
    const unavailable = (problems?: readonly string[]): CommandError => {
      const available = capabilities.length === 0 ? 'none' : capabilities.join(', ');
      return new NoteCapabilityError(`capability ${input.capability} does not exist. Nothing was saved. Available capabilities: ${available}. Use one of them or create one:`, problems);
    };
    try {
      assertCapabilityId(input.capability);
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      throw unavailable(error.problems);
    }
    if (!capabilities.includes(input.capability)) throw unavailable();
    await readListedCapability(store, input.capability);
    assertNamesCanBeStored(await readRecorded(store));
    const recordedAt = timestampOf(clock);
    const id = ids.next('chg');
    const operation: NoteOp = { op: 'note', ...input, recordedAt };
    const file = `${recordedAt.slice(0, 10)}-${id}`;
    if (await store.read('change', file) !== undefined) {
      throw new CommandError(`${documentPath('change', file)} already exists. Nothing was saved: run the command again`);
    }
    await store.write('change', file, serializeDocument('changeRecord', { contextdoc: 1, id, actor, delta: [operation] }));
    return { id, actor, ...operation };
  });
}

export function notesOf(records: readonly KeptRecord[]): ShownNote[] {
  return records.flatMap(({ record }) => 'status' in record ? [] : [{ id: record.id, actor: record.actor, ...record.delta[0] }])
    .sort((a, b) => {
      if (a.recordedAt !== b.recordedAt) return a.recordedAt < b.recordedAt ? 1 : -1;
      return a.id < b.id ? -1 : b.id < a.id ? 1 : 0;
    });
}
