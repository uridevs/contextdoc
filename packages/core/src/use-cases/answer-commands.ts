import { asOneName, whyNotName } from '../model/person-names.js';
import { asCommand, visible } from '../model/texts.js';

export const why = "--reason '<why>'";
export const retireIt = (id: string, inStore = false): string => asCommand(`ctxdoc retire ${id} ${why}`, inStore);
export const reaffirmIt = (id: string, inStore = false): string => asCommand(`ctxdoc reaffirm ${id} ${why}`, inStore);
export const replacementText = '<new text>';
export const correctIt = (id: string, inStore = false): string => asCommand(`ctxdoc correct ${id} --text '${replacementText}' ${why}`, inStore);

const quoted = (its: string): string => `'${its.replaceAll("'", String.raw`'\''`)}'`;

/** A shell command only when the name in the record can be given to people add as written. */
export function addToList(name: string): string | undefined {
  const person = asOneName(name);
  if (whyNotName(person) !== undefined || visible(person) !== person) return undefined;
  return asCommand(`ctxdoc people add ${person.startsWith('-') ? '-- ' : ''}${quoted(person)}`, true);
}

/**
 * The command that lets go of those, to be copied. Between single quotes a shell reads nothing but a single quote, so what cannot
 * be seen is all that is left for the person to write. A target that starts with a hyphen would be read as an option, so it goes after --.
 */
export function unlinkIt(id: string, { code = [], tests = [] }: { code?: readonly string[]; tests?: readonly string[] }, inStore = false): string {
  const named = (target: string, inWords: string): string => {
    if (visible(target) !== target) return quoted(inWords);
    return /^[\w./@+][\w./@+#-]*$/.test(target) ? target : quoted(target);
  };
  const last = code.filter((target) => target.startsWith('-')).map((target) => quoted(visible(target) === target ? target : '<that code>'));
  const those = [...code.filter((target) => !target.startsWith('-')).map((target) => named(target, '<that code>')), ...tests.map((target) => `--test ${named(target, '<that test>')}`)];
  return asCommand(['ctxdoc unlink', id, ...those, why, ...(last.length === 0 ? [] : ['--', ...last])].join(' '), inStore);
}
