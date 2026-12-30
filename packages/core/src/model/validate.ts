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
      /** Only when each problem is a field or an operation that this version does not know: a newer one may have written it. */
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
  const result = (kind === 'changeRecord' && hasNote(data) ? schemas.noteRecord : schemaOf[kind]).safeParse(data);
  if (result.success) {
    return { ok: true, value: result.data as ModelOf<K> };
  }
  const { issues } = result.error;
  return { ok: false, problems: issues.flatMap(describeIssue), ...(issues.every((issue) => isUnknown(issue, data)) && { onlyUnknown: true }) };
}

// Keep the diagnostics of the other record shape, including ones from a later version.
function hasNote(data: unknown): boolean {
  const delta = (data as { delta?: unknown } | null)?.delta;
  return Array.isArray(delta) && delta.some((operation: unknown) => (operation as { op?: unknown } | null)?.op === 'note');
}

function isUnknown(issue: z.core.$ZodIssue, data: unknown): boolean {
  if (issue.code === 'unrecognized_keys') return true;
  if (issue.code !== 'invalid_union' || issue.path.at(-1) !== 'op') return false;
  const operation = issue.path.reduce<unknown>((value, key) => (value as Record<PropertyKey, unknown>)[key], data);
  return typeof operation === 'string';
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
