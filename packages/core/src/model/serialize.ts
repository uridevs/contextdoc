import { parse, stringify, YAMLParseError } from 'yaml';
import { validateModel, type ModelOf, type Validation } from './validate.js';

// The canonical files are written by the tool (ADR-0003), so writing is deterministic:
// the same model always gives the same bytes, on every operating system.

export type DocumentKind = 'settings' | 'capability' | 'changeRecord';

const writeOptions = {
  indent: 2,
  indentSeq: true,
  lineWidth: 0,
  minContentWidth: 0,
  aliasDuplicateObjects: false,
} as const;

export function serializeDocument<K extends DocumentKind>(kind: K, model: ModelOf<K>): string {
  // Validation on write (ADR-0013). Parsing also rebuilds every object with its keys
  // in the order of the schema and drops nothing but what the schema does not know.
  const checked = validateModel(kind, model);
  if (!checked.ok) {
    throw new Error(`${kind} does not pass its schema: ${checked.problems.join('; ')}`);
  }
  return stringify(sortSets(checked.value), writeOptions);
}

export function parseDocument<K extends DocumentKind>(kind: K, text: string): Validation<ModelOf<K>> {
  let data: unknown;
  try {
    data = parse(text, { prettyErrors: true, uniqueKeys: true });
  } catch (error) {
    if (error instanceof YAMLParseError) {
      return { ok: false, problems: [describeYamlError(error)] };
    }
    throw error;
  }
  return validateModel(kind, data);
}

// owners and paths are sets: they are written sorted, so the order a person typed them in
// does not show up as a change. Every other list keeps its order.
function sortSets<T extends object>(model: T): T {
  const sorted: Record<string, unknown> = { ...(model as Record<string, unknown>) };
  for (const key of ['owners', 'paths']) {
    const value = sorted[key];
    if (Array.isArray(value)) {
      sorted[key] = value.map(String).sort(byCodeUnits);
    }
  }
  return sorted as T;
}

// The same order on every machine, whatever its locale.
function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function describeYamlError(error: YAMLParseError): string {
  // yaml repeats the position at the end of its first line; the problem names the line once.
  const firstLine = (error.message.split('\n', 1)[0] ?? error.message).replace(/ at line \d+, column \d+:?$/, '');
  const position = error.linePos?.[0];
  return position === undefined ? firstLine : `line ${String(position.line)}: ${firstLine}`;
}
