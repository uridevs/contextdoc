import { holdsEmail } from '../model/person-names.js';
import type { Actor, NoEffectOp, NoEffectRecord, NoteOp, NoteRecord, ReasonOp, ReasonRecord } from '../model/schemas.js';
import { serializeDocument } from '../model/serialize.js';
import { inlineCommand, problemsOfNewTexts, withoutNotSeen, whyNotOneLine } from '../model/texts.js';
import { timestampOf } from '../ports/clock.js';
import { documentPath } from '../ports/store.js';
import type { KeptRecord } from './as-recorded.js';
import { authorToStore } from './author.js';
import { assertCapabilityId, readListedCapability } from './capabilities.js';
import type { ClaimContext } from './claims.js';
import { CommandError } from './command-error.js';
import { assertNamesCanBeStored, readRecorded } from './lint.js';

type NoteInput = Omit<NoteOp, 'op' | 'recordedAt'>;
type ShownReason = Pick<ReasonOp, 'recordedAt' | 'why'> & Pick<ReasonRecord, 'id' | 'actor'>;
export type ShownNote = NoteOp & Pick<NoteRecord, 'id' | 'actor'> & { reasons?: ShownReason[]; replacedBy?: string[] };
export type ShownNoEffect = NoEffectOp & Pick<NoEffectRecord, 'id' | 'actor'>;
export class NoteCapabilityError extends CommandError {}

const noteLimit = 2000;
const noteNumbers = new Intl.NumberFormat('en-US');

/** Counts Unicode code points, not UTF-16 code units. A record already in the store has no size limit. */
function checkedAuthor(input: Omit<Partial<NoteInput>, 'kind' | 'capability'> & { kind: NoteInput['kind'] | 'reason' | 'no-effect' }, given: Actor): Actor {
  const texts = [['--text', input.text], ['--why', input.why], ...(input.alternatives ?? []).map((value) => ['--alternative', value] as const)] as const;
  for (const [option, value] of texts) {
    if (value !== undefined && withoutNotSeen(value).trim() === '') throw new CommandError(`${option} must not be empty. Nothing was saved: give it a text`);
  }
  const problems = problemsOfNewTexts({ text: input.text, why: input.why, alternatives: input.alternatives });
  if (problems.length > 0) {
    throw new CommandError(`the ${input.kind === 'reason' ? 'reason' : 'note'} must use one line for each text. Nothing was saved: remove line breaks and control characters`, problems);
  }
  const looksLikeEmail = (value: string): boolean => holdsEmail(withoutNotSeen(value));
  const parts: string[] = [];
  if (input.text !== undefined && looksLikeEmail(input.text)) parts.push('the text');
  if (input.why !== undefined && looksLikeEmail(input.why)) parts.push('the reason');
  if (input.alternatives?.some(looksLikeEmail)) parts.push('what was discarded');
  const last = parts.pop();
  if (last !== undefined) {
    const where = parts.length === 0 ? last : `${parts.join(', ')} and ${last}`;
    throw new CommandError(`e-mail or something that looks like one in ${where}. A quote or backtick just before @ counts too. Nothing was saved: remove the e-mail. For other text, leave out @ or put a space before it`);
  }
  const length = texts.reduce((sum, [, value]) => sum + Array.from(value ?? '').length, 0);
  if (length > noteLimit) {
    const count = noteNumbers.format(length);
    const limit = noteNumbers.format(noteLimit);
    throw new CommandError(input.kind === 'reason'
      ? `the reason has ${count} characters and can have at most ${limit}. Nothing was saved: say it in fewer words`
      : input.kind === 'no-effect'
        ? `the text has ${count} characters and can have at most ${limit}. Nothing was saved: say it in fewer words`
        : `the text, the reason and what was discarded have ${count} characters together, and a note can have ${limit}. Nothing was saved: say it in fewer words, or note each ${input.kind} on its own`);
  }
  const nameProblem = whyNotOneLine(given.name);
  if (nameProblem !== undefined) throw new CommandError(`the name of the author ${nameProblem}. Nothing was saved: give the name on one line`);
  if (withoutNotSeen(given.name).trim() === '') {
    throw new CommandError('the name of the author must not be empty. Nothing was saved: give a name, or use --agent unknown if nobody knows it');
  }
  const { type, name } = authorToStore(given);
  return { type, name };
}

export async function writeNote(context: ClaimContext, input: NoteInput, given: Actor): Promise<ShownNote> {
  const { store, clock } = context;
  const actor = checkedAuthor(input, given);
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
    const recorded = await readRecorded(store);
    assertNamesCanBeStored(recorded);
    if (input.replaces !== undefined && (input.kind !== 'decision' || !recorded.records.some(({ record }) =>
      record.id === input.replaces && !('status' in record) && record.delta[0].op === 'note' && record.delta[0].kind === 'decision'
    ))) {
      throw new CommandError(`only a noted decision can replace another noted decision. Nothing was saved: run ${inlineCommand('ctxdoc journal --decisions')} and use the id on the first line of the decision`);
    }
    const operation: NoteOp = { op: 'note', ...input, recordedAt: timestampOf(clock) };
    const id = await saveNoteOperation(context, actor, operation);
    return { id, actor, ...operation };
  });
}

export async function writeReason(context: ClaimContext, note: string, why: string, given: Actor): Promise<ShownNote> {
  const { store, clock } = context;
  const actor = checkedAuthor({ kind: 'reason', why }, given);
  return store.exclusively(async () => {
    const recorded = await readRecorded(store);
    assertNamesCanBeStored(recorded);
    const original = notesOf(recorded.records).find(({ id }) => id === note);
    if (original === undefined) {
      throw new CommandError(`that id is not of a note that can have a reason. Nothing was saved: run ${inlineCommand('ctxdoc journal')} and use the id on the first line of a change or decision`);
    }
    if (original.why !== undefined || original.reasons !== undefined) {
      throw new CommandError(`that note already has a reason. Nothing was saved: run ${inlineCommand('ctxdoc journal')} to read it`);
    }
    const recordedAt = timestampOf(clock);
    const id = await saveNoteOperation(context, actor, { op: 'reason', note, recordedAt, why });
    return { ...original, reasons: [{ id, actor, recordedAt, why }] };
  });
}

export async function writeNoEffect(context: ClaimContext, text: string, given: Actor): Promise<ShownNoEffect> {
  const { store, clock } = context;
  const actor = checkedAuthor({ kind: 'no-effect', text }, given);
  return store.exclusively(async () => {
    assertNamesCanBeStored(await readRecorded(store));
    const operation: NoEffectOp = { op: 'no-effect', recordedAt: timestampOf(clock), text };
    const id = await saveNoteOperation(context, actor, operation);
    return { id, actor, ...operation };
  });
}

async function saveNoteOperation({ store, ids }: ClaimContext, actor: Actor, operation: NoteOp | ReasonOp | NoEffectOp): Promise<string> {
  const id = ids.next('chg');
  const file = `${operation.recordedAt.slice(0, 10)}-${id}`;
  if (await store.read('change', file) !== undefined) {
    throw new CommandError(`${documentPath('change', file)} already exists. Nothing was saved: run the command again`);
  }
  const fields = { contextdoc: 1 as const, id, actor };
  const record: NoteRecord | ReasonRecord | NoEffectRecord = operation.op === 'note' ? { ...fields, delta: [operation] }
    : operation.op === 'reason' ? { ...fields, delta: [operation] } : { ...fields, delta: [operation] };
  await store.write('change', file, serializeDocument('changeRecord', record));
  return id;
}

export function notesOf(records: readonly KeptRecord[]): ShownNote[] {
  const notes: ShownNote[] = [];
  const reasons = new Map<string, ShownReason[]>();
  const replacements = new Map<string, ShownNote[]>();
  for (const { record } of records) {
    if ('status' in record) continue;
    const { id, actor, delta: [operation] } = record;
    if (operation.op === 'note') {
      const note = { id, actor, ...operation };
      notes.push(note);
      if (note.replaces !== undefined) {
        const list = replacements.get(note.replaces) ?? [];
        list.push(note);
        replacements.set(note.replaces, list);
      }
    } else if (operation.op === 'reason') {
      const { note, recordedAt, why } = operation;
      const list = reasons.get(note) ?? [];
      list.push({ id, actor, recordedAt, why });
      reasons.set(note, list);
    }
  }
  return notes.map((note) => {
    const later = reasons.get(note.id);
    const newer = replacements.get(note.id);
    return {
      ...note,
      ...(later === undefined ? {} : { reasons: later.sort(oldestFirst) }),
      ...(newer === undefined ? {} : { replacedBy: newer.sort(oldestFirst).map(({ id }) => id) }),
    };
  })
    .sort(newestFirst);
}

export function noEffectsOf(records: readonly KeptRecord[]): ShownNoEffect[] {
  return records.flatMap(({ record }) => {
    if ('status' in record || record.delta[0].op !== 'no-effect') return [];
    return [{ id: record.id, actor: record.actor, ...record.delta[0] }];
  }).sort(newestFirst);
}

function newestFirst(a: { id: string; recordedAt: string }, b: { id: string; recordedAt: string }): number {
  if (a.recordedAt !== b.recordedAt) return a.recordedAt < b.recordedAt ? 1 : -1;
  return byId(a, b);
}

function oldestFirst(a: { id: string; recordedAt: string }, b: { id: string; recordedAt: string }): number {
  return Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || byId(a, b);
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : b.id < a.id ? 1 : 0;
}
