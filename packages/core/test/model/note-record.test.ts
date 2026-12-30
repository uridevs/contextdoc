import { describe, expect, it } from 'vitest';
import { parseDocument, serializeDocument, validateModel } from '../../src/index.js';

const operation = {
  op: 'note', kind: 'change', capability: 'order-pricing', recordedAt: '2027-01-12T17:41:09Z',
  text: 'El descuento empieza en seis ejemplares', why: 'con cinco se perdía dinero',
};
const record = {
  contextdoc: 1, id: 'chg-4t7m2x9k', actor: { type: 'agent', name: 'Claude Code' }, delta: [operation],
};

describe('the note record', () => {
  it('reads and writes the four fields in canonical order', () => {
    const yaml = `contextdoc: 1
id: chg-4t7m2x9k
actor:
  type: agent
  name: Claude Code
delta:
  - op: note
    kind: change
    capability: order-pricing
    recordedAt: 2027-01-12T17:41:09Z
    text: El descuento empieza en seis ejemplares
    why: con cinco se perdía dinero
`;
    const read = parseDocument('changeRecord', yaml);
    expect(read).toEqual({ ok: true, value: record });
    if (read.ok) expect(serializeDocument('changeRecord', read.value)).toBe(yaml);
  });

  it('reads a decision with alternatives and no known reason, even beyond the command limit', () => {
    const decision = { ...record, delta: [{
      op: 'note', kind: 'decision', capability: 'order-pricing', recordedAt: operation.recordedAt,
      text: 'a'.repeat(2001), alternatives: ['Five copies'],
    }] };
    expect(validateModel('changeRecord', decision)).toEqual({ ok: true, value: decision });
  });

  it.each(Object.keys(record))('requires the record field %s', (key) => {
    const missing = Object.fromEntries(Object.entries(record).filter(([field]) => field !== key));
    expect(validateModel('changeRecord', missing).ok).toBe(false);
  });

  it.each(Object.keys(operation).filter((key) => key !== 'why'))('requires the operation field %s', (key) => {
    const missing = Object.fromEntries(Object.entries(operation).filter(([field]) => field !== key));
    expect(validateModel('changeRecord', { ...record, delta: [missing] }).ok).toBe(false);
  });

  it.each(Object.entries({
    origin: 'manual', intent: 'A note', decisions: [], rules: [], refs: { commits: [] }, files: [], status: 'applied',
  }))('refuses the old record field %s', (key, value) => {
    expect(validateModel('changeRecord', { ...record, [key]: value })).toMatchObject({
      ok: false, problems: [`${key}: unknown key`],
    });
  });

  it.each([
    { kind: 'claim' }, { capability: '../outside' }, { recordedAt: '2027-01-12' }, { text: '' },
    { why: '' }, { alternatives: ['Only for a decision'] }, { kind: 'decision', alternatives: [] },
    { kind: 'decision', alternatives: [''] }, { replaces: 'chg-00000001' },
  ])('refuses a bad operation: %j', (fields) => {
    expect(validateModel('changeRecord', { ...record, delta: [{ ...operation, ...fields }] }).ok).toBe(false);
  });

  it.each([
    [], [operation, operation], [{ op: 'people', list: ['Pedro Example'], recordedAt: operation.recordedAt }, operation],
  ].map((delta) => ({ delta })))('refuses a record without exactly one note: %j', ({ delta }) => {
    expect(validateModel('changeRecord', { ...record, delta }).ok).toBe(false);
  });
});
