import { describe, expect, it } from 'vitest';
import { anchoringOf, createAnchoring, readableFiles } from '../src/index.js';
import { repository, resolveFileIn } from './repository.js';

// A file as it was in another version: its bytes are given, and no disk is read.

const path = 'src/pricing.ts';
const code = "// The price.\nexport function price(copies: number): number {\n  return copies * 10;\n}\nit('five', () => { price(5); });\nit('six', () => { price(6); });\n";

describe('the code of a version that is given', () => {
  it('has the values and the texts of the same file in the repository', async () => {
    await resolveFileIn(path, code);
    const [here, given] = [createAnchoring(repository), anchoringOf(path, Buffer.from(code))];

    expect(await given.resolve({ path, symbol: 'price' }, 'ts1')).toEqual(await here.resolve({ path, symbol: 'price' }));
    expect(await given.resolveSignature({ path, symbol: 'price' })).toEqual(await here.resolveSignature({ path, symbol: 'price' }));
    expect(await given.resolveFile(path)).toEqual(await here.resolveFile(path));
    expect(await given.resolveTest({ path, title: 'five' })).toEqual(await here.resolveTest({ path, title: 'five' }));
    expect(await given.textOf(path, 'price')).toMatchObject({ ok: true, passages: [{ line: 2, text: 'export function price(copies: number): number {\n  return copies * 10;\n}' }] });
    expect(await given.textOf(path)).toEqual(await here.textOf(path));
    expect(await given.textOfTest(path, 'five')).toEqual(await here.textOfTest(path, 'five'));
  });

  it('is the same with the line breaks of Windows', async () => {
    const [one, other] = [code, code.replaceAll('\n', '\r\n')].map((text) => anchoringOf(path, Buffer.from(text)));

    expect(await other?.resolveFile(path)).toEqual(await one?.resolveFile(path));
    expect(await other?.textOf(path)).toEqual(await one?.textOf(path));
  });

  it('says why it cannot be read, as of a file of the repository', async () => {
    expect(await anchoringOf(path, Buffer.from([0x61, 0x0a, 0xff])).resolveFile(path)).toEqual({
      ok: false,
      reason: 'cannot-be-read',
      problem: `${path} cannot be read: line 2: the file is not UTF-8. Save it as UTF-8`,
    });
    expect(await anchoringOf(path, Buffer.from('function (')).resolveFile(path)).toMatchObject({ ok: false, reason: 'cannot-be-read' });
    expect(await anchoringOf('notes.md', Buffer.from('a')).resolveFile('notes.md')).toMatchObject({ ok: false, problem: `notes.md is not ${readableFiles}` });
    expect(await anchoringOf(path, Buffer.from(code)).resolveFile(path, 'ts9')).toMatchObject({ ok: false, reason: 'cannot-be-compared' });
  });

  it('has no other file', async () => {
    expect(await anchoringOf(path, Buffer.from(code)).resolveFile('src/other.ts')).toMatchObject({ ok: false, reason: 'not-there' });
  });
});
