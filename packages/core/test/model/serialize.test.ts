import { describe, expect, it } from 'vitest';
import { parseDocument, serializeDocument, type Capability, type ChangeRecord, type Claim } from '../../src/index.js';

const ada = { type: 'human', name: 'Ada Lovelace', email: 'ada@example.com' } as const;
const longText =
  'Five or more copies of one title get ten percent off that title, and the discount is applied before tax so the customer never pays tax on money they do not pay.';

// Keys are given out of order on purpose: the writer puts them in the order of the schema.
const capability = {
  claims: [
    {
      provenance: {
        atCommit: '1234567890123456789012345678901234567890',
        changeId: 'chg-0000000a',
        recordedAt: '2026-12-17T10:00:00Z',
        recordedBy: ada,
        confirmedBy: ada,
        confirmedAt: '2026-12-17T11:00:00Z',
      },
      sources: [
        { type: 'ticket', ref: 'SHOP-12' },
        { type: 'interview', ref: 'Pricing call', note: 'With sales' },
      ],
      anchors: [
        { target: 'src/pricing.ts#priceOrder', mode: 'body', fingerprint: 'sha256:2' },
        { target: 'src/money.ts#percentOf', mode: 'body', fingerprint: 'sha256:1' },
      ],
      status: 'confirmed',
      text: longText,
      audience: 'both',
      kind: 'rule',
      id: 'clm-0000000b',
    },
    {
      id: 'clm-0000000a',
      kind: 'purpose',
      audience: 'product',
      text: 'Price an order.',
      status: 'inferred',
      anchors: [],
      sources: [{ type: 'change', ref: 'chg-0000000a' }],
      provenance: {
        recordedBy: ada,
        recordedAt: '2026-12-17T10:00:00Z',
        changeId: 'chg-0000000a',
        atCommit: '1234567890123456789012345678901234567890',
      },
    },
  ],
  paths: ['src/pricing.ts', 'src/money.ts'],
  owners: ['zoe@example.com', 'ada@example.com'],
  summary: 'How the price of an order is computed.',
  title: 'Order pricing',
  id: 'order-pricing',
  contextdoc: 1,
} as Capability;

const expected = `contextdoc: 1
id: order-pricing
title: Order pricing
summary: How the price of an order is computed.
owners:
  - ada@example.com
  - zoe@example.com
paths:
  - src/money.ts
  - src/pricing.ts
claims:
  - id: clm-0000000b
    kind: rule
    audience: both
    text: ${longText}
    status: confirmed
    anchors:
      - target: src/pricing.ts#priceOrder
        mode: body
        fingerprint: sha256:2
      - target: src/money.ts#percentOf
        mode: body
        fingerprint: sha256:1
    sources:
      - type: ticket
        ref: SHOP-12
      - type: interview
        ref: Pricing call
        note: With sales
    provenance:
      recordedBy:
        type: human
        name: Ada Lovelace
        email: ada@example.com
      recordedAt: 2026-12-17T10:00:00Z
      changeId: chg-0000000a
      confirmedBy:
        type: human
        name: Ada Lovelace
        email: ada@example.com
      confirmedAt: 2026-12-17T11:00:00Z
      atCommit: "1234567890123456789012345678901234567890"
  - id: clm-0000000a
    kind: purpose
    audience: product
    text: Price an order.
    status: inferred
    anchors: []
    sources:
      - type: change
        ref: chg-0000000a
    provenance:
      recordedBy:
        type: human
        name: Ada Lovelace
        email: ada@example.com
      recordedAt: 2026-12-17T10:00:00Z
      changeId: chg-0000000a
      atCommit: "1234567890123456789012345678901234567890"
`;

const [ruleClaim, purposeClaim] = capability.claims as [Claim, Claim];

const changeRecord: ChangeRecord = {
  contextdoc: 1,
  id: 'chg-0000000a',
  origin: 'manual',
  actor: ada,
  intent: 'Add a claim to order-pricing.',
  decisions: [],
  rules: [],
  refs: { commits: [] },
  files: [],
  delta: [{ op: 'add', claim: purposeClaim }],
  status: 'applied',
};

describe('serializeDocument', () => {
  it('writes UTF-8 YAML with LF, a final newline, two spaces, no folding and keys in schema order', () => {
    expect(serializeDocument('capability', capability)).toBe(expected);
  });

  it('sorts owners and paths and keeps claims, anchors and sources in their order', () => {
    const text = serializeDocument('capability', capability);

    expect(text.indexOf('ada@example.com')).toBeLessThan(text.indexOf('zoe@example.com'));
    expect(text.indexOf('clm-0000000b')).toBeLessThan(text.indexOf('clm-0000000a'));
    expect(text.indexOf('priceOrder')).toBeLessThan(text.indexOf('percentOf'));
    expect(text.indexOf('SHOP-12')).toBeLessThan(text.indexOf('Pricing call'));
  });

  it('keeps the order of the delta', () => {
    const second = { op: 'add', claim: ruleClaim } as const;
    const text = serializeDocument('changeRecord', { ...changeRecord, delta: [...changeRecord.delta, second] });

    expect(text.indexOf('clm-0000000a')).toBeLessThan(text.indexOf('clm-0000000b'));
  });

  it('writes no anchors or aliases, even when one object appears twice', () => {
    const text = serializeDocument('capability', capability);

    expect(text).not.toMatch(/[&*][a-z]+\d/);
  });

  it('does not write absent optional fields', () => {
    const text = serializeDocument('changeRecord', changeRecord);

    expect(text).not.toMatch(/confirmedBy|confirmedAt|alternatives|tests|note|branch|pr:|ticket/);
  });

  it('writes the same bytes twice', () => {
    expect(serializeDocument('capability', capability)).toBe(serializeDocument('capability', capability));
  });

  it('writes again the same bytes it read', () => {
    for (const [kind, model] of [
      ['capability', capability],
      ['changeRecord', changeRecord],
      ['settings', { contextdoc: 1, project: 'sample-app' }],
    ] as const) {
      const written = serializeDocument(kind, model);
      const read = parseDocument(kind, written);

      expect(read.ok).toBe(true);
      expect(read.ok && serializeDocument(kind, read.value)).toBe(written);
    }
  });

  it('refuses to write a model that does not pass its schema', () => {
    expect(() => serializeDocument('settings', { contextdoc: 1, project: '' })).toThrow(
      'settings does not pass its schema: project: Too small: expected string to have >=1 characters',
    );
  });
});

describe('parseDocument', () => {
  it('reads a file with comments and CRLF line endings, and the comments are not written back', () => {
    const text = '# Settings, edited by hand\r\ncontextdoc: 1 # format\r\nproject: sample-app\r\n';
    const read = parseDocument('settings', text);

    expect(read).toEqual({ ok: true, value: { contextdoc: 1, project: 'sample-app' } });
    expect(read.ok && serializeDocument('settings', read.value)).toBe('contextdoc: 1\nproject: sample-app\n');
  });

  it('reports the schema problems of the file', () => {
    expect(parseDocument('settings', 'contextdoc: 1\nproject: sample-app\nowner: ada\n')).toEqual({
      ok: false,
      problems: ['owner: unknown key'],
      onlyUnknown: true,
    });
  });

  it('refuses a file a newer ContextDoc wrote', () => {
    expect(parseDocument('settings', 'contextdoc: 3\nproject: sample-app\n')).toEqual({
      ok: false,
      problems: ['contextdoc: written by a newer ContextDoc (format 3): update ContextDoc to read it'],
    });
  });

  it('reports text that is not YAML, with its line', () => {
    const read = parseDocument('settings', 'contextdoc: 1\nproject: [sample-app\n');

    expect(read.ok).toBe(false);
    expect(!read.ok && read.problems).toEqual([
      'line 3: Flow sequence in block collection must be sufficiently indented and end with a ]',
    ]);
  });

  it('refuses a key written twice', () => {
    const read = parseDocument('settings', 'contextdoc: 1\nproject: a\nproject: b\n');

    expect(!read.ok && read.problems).toEqual([expect.stringMatching(/^line 3: .*unique/i)]);
  });

  it('refuses an alias that names nothing, with its line', () => {
    expect(parseDocument('settings', 'contextdoc: 1\nproject: *other\n')).toEqual({
      ok: false,
      problems: ['line 2: Unresolved alias (the anchor must be set before the alias): other'],
    });
  });
});
