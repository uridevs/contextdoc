import { describe, expect, it } from 'vitest';
import { parseDocument, serializeDocument, validateModel } from '../../src/index.js';
import { noteRecord } from '../../src/model/schemas.js';

const operation = {
  op: 'note', kind: 'change', capability: 'order-pricing', recordedAt: '2027-01-12T17:41:09Z',
  text: 'El descuento empieza en seis ejemplares', why: 'con cinco se perdía dinero',
};
const record = {
  contextdoc: 1, id: 'chg-4t7m2x9k', actor: { type: 'agent', name: 'Claude Code' }, delta: [operation],
};

it('requires a note id rather than arbitrary text in a reason record', () => {
  const reason = { op: 'reason', note: 'chg-00000001', recordedAt: operation.recordedAt, why: operation.why };
  expect(validateModel('changeRecord', { ...record, delta: [reason] }).ok).toBe(true);
  expect(validateModel('changeRecord', { ...record, delta: [{ ...reason, note: 'arbitrary text' }] })).toEqual({
    ok: false, problems: ['delta[0].note: must be chg- and 8 characters of lowercase Crockford base32'],
  });
});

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
    expect(noteRecord.safeParse(missing).success).toBe(false);
    expect(validateModel('changeRecord', missing).ok).toBe(false);
  });

  it.each(Object.keys(operation).filter((key) => key !== 'why'))('requires the operation field %s', (key) => {
    const missing = Object.fromEntries(Object.entries(operation).filter(([field]) => field !== key));
    expect(noteRecord.safeParse({ ...record, delta: [missing] }).success).toBe(false);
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
    { kind: 'claim' }, { capability: '../outside' }, { capability: 'a'.repeat(65) },
    { recordedAt: '2027-01-12' }, { recordedAt: '2027-01-12T18:41:09+01:00' }, { recordedAt: '2027-01-12T17:41:09.100Z' }, { text: '' },
    { why: '' }, { alternatives: ['Only for a decision'] }, { kind: 'decision', alternatives: [] },
    { kind: 'decision', alternatives: [''] }, { kind: 'decision', alternatives: 'Five copies' }, { replaces: 'chg-00000001' },
  ])('refuses a bad operation: %j', (fields) => {
    expect(validateModel('changeRecord', { ...record, delta: [{ ...operation, ...fields }] }).ok).toBe(false);
  });

  it.each([
    [], [operation, operation], [{ op: 'people', list: ['Pedro Example'], recordedAt: operation.recordedAt }, operation],
  ].map((delta) => ({ delta })))('refuses a record without exactly one note: %j', ({ delta }) => {
    expect(noteRecord.safeParse({ ...record, delta }).success).toBe(false);
    expect(validateModel('changeRecord', { ...record, delta }).ok).toBe(false);
  });

  it.each([
    ['an unsupported format', { contextdoc: 0 }],
    ['an invalid id', { id: 'chg-invalid' }],
    ['a non-Crockford id', { id: 'chg-0000000u' }],
    ['an invalid actor type', { actor: { ...record.actor, type: 'service' } }],
    ['a missing actor type', { actor: { name: record.actor.name } }],
    ['a missing actor name', { actor: { type: 'agent' } }],
    ['an empty actor name', { actor: { ...record.actor, name: '' } }],
    ['a stored actor e-mail', { actor: { ...record.actor, email: 'note@example.test' } }],
    ['a stored actor model', { actor: { ...record.actor, model: 'Example' } }],
    ['an operation other than note', { delta: [{ ...operation, op: 'other' }] }],
  ])('refuses %s', (_rule, changed) => {
    expect(noteRecord.safeParse({ ...record, ...changed }).success).toBe(false);
    expect(validateModel('changeRecord', { ...record, ...changed }).ok).toBe(false);
  });
});
