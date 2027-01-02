import type * as z from 'zod';
import * as schemas from './schemas.js';

const schemaOf = {
  settings: schemas.settings,
  capability: schemas.capability,
  claim: schemas.claim,
  anchor: schemas.anchor,
  testRef: schemas.testRef,
  sourceRef: schemas.sourceRef,
  actor: schemas.actor,
  changeRecord: schemas.changeRecord,
} as const;

export type ModelKind = keyof typeof schemaOf;
export type ModelOf<K extends ModelKind> = K extends 'changeRecord' ? schemas.ChangeRecord : z.infer<(typeof schemaOf)[K]>;

// A problem reads "<path>: <what is wrong>", for example "claims[2].sources[0].type: ...".
export type Validation<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      problems: string[];
      /** Unknown fields or operations; a record with an unknown operation need not have this version's required fields. */
      onlyUnknown?: true;
    };

const documentKinds: ReadonlySet<ModelKind> = new Set(['settings', 'capability', 'changeRecord']);

export function validateModel<K extends ModelKind>(kind: K, data: unknown): Validation<ModelOf<K>> {
  if (documentKinds.has(kind)) {
    const newer = newerFormat(data);
    if (newer !== undefined) {
      return { ok: false, problems: [`contextdoc: written by a newer ContextDoc (format ${String(newer)}): update ContextDoc to read it`] };
    }
  }
  const result = (kind === 'changeRecord' ? changeSchema(data) : schemaOf[kind]).safeParse(data);
  if (result.success) {
    return { ok: true, value: result.data as ModelOf<K> };
  }
  const { issues } = result.error;
  const hasUnknownOperation = kind === 'changeRecord' && issues.some((issue) => isUnknownOperation(issue, data));
  const onlyUnknown = issues.every((issue) => issue.code === 'unrecognized_keys' || isUnknownOperation(issue, data)
    || (hasUnknownOperation && isMissing(issue.path, data)));
  return { ok: false, problems: issues.flatMap(describeIssue), ...(onlyUnknown && { onlyUnknown: true }) };
}

// Keep the diagnostics of the other record shape, including ones from a later version.
function changeSchema(data: unknown) {
  const delta = (data as { delta?: unknown } | null)?.delta;
  if (Array.isArray(delta)) {
    const ops = delta.map((operation: unknown) => (operation as { op?: unknown } | null)?.op);
    if (ops.includes('no-effect')) return schemas.noEffectRecord;
    if (ops.includes('note')) return schemas.noteRecord;
    if (ops.includes('reason')) return schemas.reasonRecord;
  }
  return schemas.changeRecord;
}

function isUnknownOperation(issue: z.core.$ZodIssue, data: unknown): boolean {
  if (issue.code !== 'invalid_union' || issue.path.at(-1) !== 'op') return false;
  return typeof valueAt(issue.path, data) === 'string';
}

function isMissing(path: readonly PropertyKey[], data: unknown): boolean {
  const key = path.at(-1);
  const parent = valueAt(path.slice(0, -1), data);
  return key !== undefined && typeof parent === 'object' && parent !== null && !Object.hasOwn(parent, key);
}

function valueAt(path: readonly PropertyKey[], data: unknown): unknown {
  return path.reduce<unknown>((value, key) => (value as Record<PropertyKey, unknown> | null | undefined)?.[key], data);
}

// A file from a newer ContextDoc is refused before its fields are read: they may mean other things.
export function newerFormat(data: unknown): number | undefined {
  if (typeof data !== 'object' || data === null || !('contextdoc' in data)) {
    return undefined;
  }
  const format = data.contextdoc;
  return typeof format === 'number' && Number.isInteger(format) && format > schemas.FORMAT_VERSION
    ? format
    : undefined;
}

function describeIssue(issue: z.core.$ZodIssue): string[] {
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key) => withPath([...issue.path, key], 'unknown key'));
  }
  return [withPath(issue.path, issue.message)];
}

function withPath(path: readonly PropertyKey[], message: string): string {
  if (path.length === 0) {
    return message;
  }
  const rendered = path
    .map((segment, index) =>
      typeof segment === 'number' ? `[${String(segment)}]` : `${index === 0 ? '' : '.'}${String(segment)}`,
    )
    .join('');
  return `${rendered}: ${message}`;
}
