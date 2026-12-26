import { LineCounter, parse, parseDocument as parseYamlDocument, stringify, visit, YAMLParseError } from 'yaml';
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
  const yaml = parseYaml(text);
  return yaml.ok ? validateModel(kind, yaml.value) : yaml;
}

/** The plain data of a YAML text, before any schema, or its syntax error with its line. */
export function parseYaml(text: string): Validation<unknown> {
  try {
    // 'error': the errors are thrown, and the library prints nothing by itself. With 'silent' it would not throw them.
    return { ok: true, value: parse(text, { prettyErrors: true, uniqueKeys: true, logLevel: 'error' }) as unknown };
  } catch (error) {
    if (error instanceof YAMLParseError) {
      return { ok: false, problems: [describeYamlError(error)] };
    }
    if (error instanceof ReferenceError) {
      // yaml throws this one, without a position, for an alias it cannot resolve.
      return { ok: false, problems: [describeAliasError(text, error)] };
    }
    throw error;
  }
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

function describeAliasError(text: string, error: ReferenceError): string {
  const lineCounter = new LineCounter();
  const document = parseYamlDocument(text, { lineCounter });
  let line: number | undefined;
  visit(document, {
    Alias(_, alias) {
      if (alias.resolve(document) !== undefined || !alias.range) return undefined;
      line = lineCounter.linePos(alias.range[0]).line;
      return visit.BREAK;
    },
  });
  return line === undefined ? error.message : `line ${String(line)}: ${error.message}`;
}
