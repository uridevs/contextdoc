import { inlineCommand } from '../model/texts.js';
import { capabilityId, type Capability, type ChangeRecord } from '../model/schemas.js';
import { parseDocument } from '../model/serialize.js';
import { sortIds, storeLayout } from '../ports/store.js';

/** What one file has to keep of several that hold the same thing. Never less: what the others have goes with them. */
export const everythingOfThem = 'everything that any of them has: the claims, and of each one its ties to code and to tests';

/** A file of capabilities/ or of changes/, with the name that it must have. */
export interface NamedFile {
  name: string;
  /** The one of what it holds or, when it cannot be read, the one that its name is meant to be. */
  rightName: string;
  /** The capability or the change that it holds. None when it cannot be read. */
  id?: string;
  /** Whether it has a good name already. */
  good: boolean;
}

/** What each line has to say of a name, so that no file is sent over another one, whatever the order they are followed in. */
export interface Names {
  /** `must be called ...`, with what is in the way. */
  mustBeCalled(file: NamedFile, name?: string): string;
  /** The same for a capability whose name is another id. */
  isNotItsId(file: NamedFile, id: string): string;
  /** To be read after a name that a file is to be given or put back with: what to do first, if another thing has it. */
  ifTaken(name: string): string;
  /** Of a file that cannot be read, the ones that would take the same name, if there are any. */
  sameNameAs(file: NamedFile): string | undefined;
}

export function namesOf(kind: 'capability' | 'change', files: readonly NamedFile[]): Names {
  const { folder, extension } = storeLayout[kind];
  const pathOf = (name: string): string => `${folder}/${name}`;
  const byName = new Map(files.map((file) => [file.name, file]));
  const byId = new Map<string, NamedFile[]>();
  for (const file of files) {
    if (file.id !== undefined) byId.set(file.id, [...(byId.get(file.id) ?? []), file]);
  }
  // One name for all the files of one thing, also when their days are not the same.
  const nameFor = new Map<string, string>();
  for (const [id, group] of byId) {
    const first = group.find(({ good }) => good) ?? group[0];
    if (first !== undefined) nameFor.set(id, first.good ? first.name : first.rightName);
  }

  /** What has the name of another thing, and so has to leave it first. */
  const inTheWayOf = (id: string): string | undefined => {
    const there = byName.get(nameFor.get(id) ?? '')?.id;
    return there === id ? undefined : there;
  };
  const goesAside = new Map<string, string>();
  const looked = new Set<string>();
  for (const start of sortIds(byId.keys())) {
    const path: string[] = [];
    let id: string | undefined = start;
    for (; id !== undefined && !looked.has(id); id = inTheWayOf(id)) {
      looked.add(id);
      path.push(id);
    }
    // It ends in one of its own only when each one waits for the next: then one leaves its name before it has the other.
    if (id === undefined || !path.includes(id)) continue;
    const wanted = new Set(path.slice(path.indexOf(id)).map((one) => nameFor.get(one)));
    const name = nameFor.get(id) ?? '';
    let aside = `aside-${name}`;
    for (let n = 2; byName.has(aside); n += 1) aside = `aside-${String(n)}-${name}`;
    for (const file of byId.get(id) ?? []) if (wanted.has(file.name)) goesAside.set(file.name, aside);
  }

  const andTheyAreThere = (others: readonly NamedFile[]): string => areThereToo(others.map(({ name }) => pathOf(name)));
  const othersOf = (file: NamedFile): NamedFile[] => (byId.get(file.id ?? '') ?? []).filter((other) => other !== file);
  const holds = ({ name, id }: NamedFile): string => `But ${pathOf(name)} holds another ${kind}, ${id ?? ''}`;

  function inTheWay(name: string, file?: NamedFile): string {
    const notRead = files.filter((other) => other.id === undefined && other.rightName === name);
    const there = byName.get(name);
    const said: string[] = [];
    if (there?.id !== undefined && there.id !== file?.id) {
      const aside = goesAside.get(file?.name ?? '');
      said.push(
        aside === undefined
          ? `${holds(there)}: give that one its own name first, as its line says`
          : `${holds(there)}, and their names go round: call this one ${aside} first, which no file has, and ${name} when that name is free`,
      );
    }
    if (notRead.length > 0) {
      const [are, its] = notRead.length === 1 ? ['is', 'its line says'] : ['are', 'their lines say'];
      said.push(`But ${notRead.map((other) => pathOf(other.name)).join(' and ')} ${are} there and cannot be read: do first what ${its}, and then run ${inlineCommand('ctxdoc lint')} again`);
    }
    return said.map((one) => `. ${one}`).join('');
  }

  return {
    mustBeCalled(file, words) {
      const name = nameFor.get(file.id ?? '') ?? file.rightName;
      const others = othersOf(file);
      const same = others.length === 0 ? '' : `, and ${andTheyAreThere(others)}: compare them and keep one, with that name and ${everythingOfThem}`;
      return `must be called ${words ?? ''}${name}${same}${inTheWay(name, file)}`;
    },
    isNotItsId(file, id) {
      const name = file.name.slice(0, -extension.length);
      const others = othersOf(file);
      // Another one that has to take this name would find it here still.
      const canKeepIt = capabilityId.safeParse(name).success && files.every((other) => other === file || other.rightName !== file.name);
      const taken = inTheWay(file.rightName, file);
      const wrong = `id ${id} is not the file name ${name}`;
      if (others.length > 0) {
        const keepIt = canKeepIt ? `give this one the id ${name}, or ` : '';
        return `${wrong}, and ${andTheyAreThere(others)}: ${keepIt}compare them and keep one, called ${file.rightName}, with ${everythingOfThem}${taken}`;
      }
      if (!canKeepIt) return `${wrong}: call it ${file.rightName}${taken}`;
      return taken === '' ? `${wrong}: change one of the two` : `${wrong}: give it the id ${name}, or call it ${file.rightName}${taken}`;
    },
    ifTaken: (name) => inTheWay(name),
    sameNameAs(file) {
      const others = files.filter((other) => other !== file && other.rightName === file.rightName);
      if (others.length === 0) return undefined;
      return `would take the same name, ${file.rightName}, as ${others.map((other) => pathOf(other.name)).join(' and ')}: compare them before you take one out`;
    },
  };
}

function areThereToo(others: readonly string[]): string {
  return `${others.join(' and ')} ${others.length === 1 ? 'is' : 'are'} there too`;
}

/** The name that a file which cannot be read is meant to have, whatever its ending in YAML, or its endings. */
export function nameMeantBy(name: string, extension: string): string {
  return `${name.replace(/(\.ya?ml)+$/i, '')}${extension}`;
}

export function nameOfCapability({ id }: Capability): string {
  return `${id}${storeLayout.capability.extension}`;
}

/** Change records are kept as <date>-<id>, the layout of docs/architecture.md. One that did nothing has no day, and any is good. */
export function nameOfRecord(record: ChangeRecord): string {
  return `${dayOf(record) ?? '2026-12-17'}-${record.id}${storeLayout.change.extension}`;
}

/** The day of a record is in what it did. */
export function dayOf({ delta }: ChangeRecord): string | undefined {
  const first = delta.at(0);
  if (first === undefined) return undefined;
  return (first.op === 'add' ? first.claim.provenance.recordedAt : first.recordedAt).slice(0, 10);
}

/** The name that a file must have for what is in it, or undefined when that cannot be read. */
export function nameForText(kind: 'capability' | 'change', text: string): string | undefined {
  if (kind === 'capability') {
    const read = parseDocument('capability', text);
    return read.ok ? nameOfCapability(read.value) : undefined;
  }
  const read = parseDocument('changeRecord', text);
  return read.ok ? nameOfRecord(read.value) : undefined;
}
