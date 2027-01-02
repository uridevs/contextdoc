import { describe, expect, it } from 'vitest';
import { intentOfPeople, validateModel, type ModelKind } from '../../src/index.js';

const human = { type: 'human', name: 'Ada Lovelace', email: 'ada@example.com' };
const agent = { type: 'agent', name: 'drafter', model: 'claude-opus-5-5' };
const source = { type: 'ticket', ref: 'SHOP-12', note: 'Agreed with sales' };
const anchor = { target: 'src/pricing.ts#priceOrder', mode: 'body', fingerprint: 'sha256:abc' };
const testRef = {
  target: 'test/pricing.test.ts#applies the bulk discount from five copies',
  fingerprint: 'sha256:def',
  strength: 'asserts-real',
  strengthSource: 'person',
};
const atCommit = '0123456789abcdef0123456789abcdef01234567';

const rule = {
  id: 'clm-0a1b2c3d',
  kind: 'rule',
  audience: 'both',
  text: 'Five or more copies of one title get 10% off that title.',
  status: 'inferred',
  anchors: [anchor],
  tests: [testRef],
  sources: [source],
  provenance: {
    recordedBy: human,
    recordedAt: '2026-12-17T10:00:00Z',
    changeId: 'chg-4e5f6g7h',
    atCommit,
  },
};

const decision = {
  id: 'clm-9z8y7x6w',
  kind: 'decision',
  audience: 'technical',
  text: 'Tax is computed after the discount.',
  alternatives: ['Tax before the discount: the customer pays tax on money they never pay.'],
  status: 'confirmed',
  anchors: [],
  sources: [{ type: 'interview', ref: 'Pricing call 2026-12-01' }],
  provenance: {
    recordedBy: agent,
    recordedAt: '2026-12-17T10:00:00Z',
    changeId: 'chg-4e5f6g7h',
    confirmedBy: human,
    confirmedAt: '2026-12-17T11:30:00Z',
    atCommit,
  },
};

const capability = {
  contextdoc: 1,
  id: 'order-pricing',
  title: 'Order pricing',
  summary: 'How the price of an order is computed.',
  owners: ['ada@example.com'],
  paths: ['src/pricing.ts', 'src/money.ts'],
  claims: [rule, decision],
};

const changeRecord = {
  contextdoc: 1,
  id: 'chg-4e5f6g7h',
  origin: 'manual',
  actor: human,
  intent: 'Record the bulk discount rule.',
  decisions: [{ what: 'Tax after discount', why: 'Customers pay tax on what they pay', alternatives: ['Tax first'] }],
  rules: [{ text: 'Five or more copies get 10% off.', kind: 'rule' }],
  refs: { branch: 'main', commits: [atCommit], pr: '#7', ticket: 'SHOP-12' },
  files: ['src/pricing.ts'],
  delta: [{ op: 'add', claim: rule }],
  status: 'applied',
};

const settings = { contextdoc: 1, project: 'sample-app' };

const examples: [ModelKind, unknown][] = [
  ['settings', settings],
  ['capability', capability],
  ['claim', rule],
  ['claim', decision],
  ['anchor', anchor],
  ['testRef', testRef],
  ['sourceRef', source],
  ['actor', human],
  ['actor', agent],
  ['changeRecord', changeRecord],
];

function problemsOf(kind: ModelKind, data: unknown): string[] {
  const result = validateModel(kind, data);
  return result.ok ? [] : result.problems;
}

describe('validateModel', () => {
  it.each(examples)('accepts a valid %s', (kind, data) => {
    expect(validateModel(kind, data)).toEqual({ ok: true, value: data });
  });

  it('names an invalid field by its path', () => {
    const third = { ...rule, sources: [{ type: 'email', ref: 'x', note: 'n' }] };
    const data = { ...capability, claims: [rule, decision, third] };

    expect(problemsOf('capability', data)).toEqual([
      'claims[2].sources[0].type: Invalid option: expected one of "change"|"commit"|"pr"|"ticket"|"page"|"interview"',
    ]);
  });

  it('rejects an unknown key, naming it', () => {
    expect(problemsOf('capability', { ...capability, behaviors: [] })).toEqual(['behaviors: unknown key']);
    expect(problemsOf('anchor', { ...anchor, hash: 'x' })).toEqual(['hash: unknown key']);
    expect(problemsOf('changeRecord', { ...changeRecord, refs: { commits: [], sha: 'x' } })).toEqual([
      'refs.sha: unknown key',
    ]);
  });

  it.each(['settings', 'capability', 'changeRecord'] as const)('requires contextdoc: 1 at the top of a %s file', (kind) => {
    const data: Record<string, unknown> = { ...{ settings, capability, changeRecord }[kind] };
    delete data['contextdoc'];

    expect(problemsOf(kind, data)).toEqual(['contextdoc: Invalid input: expected 1']);
  });

  it.each([2, 17])('refuses a file of format %i, written by a newer ContextDoc', (format) => {
    expect(problemsOf('capability', { ...capability, contextdoc: format, unknownLaterField: true })).toEqual([
      `contextdoc: written by a newer ContextDoc (format ${String(format)}): update ContextDoc to read it`,
    ]);
  });

  it.each(['Order-Pricing', 'order_pricing', '-order', 'order-', 'order--pricing', 'a'.repeat(65), ''])(
    'refuses the capability id %j',
    (id) => {
      expect(problemsOf('capability', { ...capability, id })).toEqual([
        'id: must be a kebab-case slug of at most 64 characters',
      ]);
    },
  );

  it('accepts a capability id of 64 characters', () => {
    expect(problemsOf('capability', { ...capability, id: 'a'.repeat(64) })).toEqual([]);
  });

  it.each([
    ['clm-0a1b2c3', 'too short'],
    ['clm-0a1b2c3d4', 'too long'],
    ['clm-0A1B2C3D', 'upper case'],
    ['clm-0a1b2c3i', 'i is not Crockford base32'],
    ['clm-0a1b2c3l', 'l is not Crockford base32'],
    ['clm-0a1b2c3o', 'o is not Crockford base32'],
    ['clm-0a1b2c3u', 'u is not Crockford base32'],
    ['chg-0a1b2c3d', 'wrong prefix'],
  ])('refuses the claim id %s (%s)', (id) => {
    expect(problemsOf('claim', { ...rule, id })).toEqual(['id: must be clm- and 8 characters of lowercase Crockford base32']);
  });

  it('refuses a change id without the chg- prefix', () => {
    expect(problemsOf('changeRecord', { ...changeRecord, id: 'clm-4e5f6g7h' })).toEqual([
      'id: must be chg- and 8 characters of lowercase Crockford base32',
    ]);
    expect(
      problemsOf('claim', { ...rule, provenance: { ...rule.provenance, changeId: 'clm-4e5f6g7h' } }),
    ).toEqual(['provenance.changeId: must be chg- and 8 characters of lowercase Crockford base32']);
  });

  it('accepts a source without a note and refuses one without a ref', () => {
    expect(problemsOf('sourceRef', { type: 'pr', ref: '#7' })).toEqual([]);
    expect(problemsOf('sourceRef', { type: 'pr' })).toEqual(['ref: Invalid input: expected string, received undefined']);
  });

  it('gives a model only to an agent', () => {
    expect(problemsOf('actor', { ...human, model: 'claude-opus-5-5' })).toEqual(['model: only an agent has a model']);
  });

  it('accepts an actor with only a type and a name', () => {
    expect(problemsOf('actor', { type: 'human', name: 'Ada' })).toEqual([]);
  });

  it('gives alternatives only to a decision', () => {
    expect(problemsOf('claim', { ...rule, alternatives: ['Something else'] })).toEqual([
      'alternatives: only a decision has alternatives',
    ]);
  });

  it('gives tests only to a rule or an edge case', () => {
    expect(problemsOf('claim', { ...decision, tests: [testRef] })).toEqual([
      'tests: only a rule or an edge case has tests',
    ]);
    expect(problemsOf('claim', { ...rule, kind: 'edge-case' })).toEqual([]);
  });

  it('has a claim confirmed only by a person', () => {
    expect(
      problemsOf('claim', { ...decision, provenance: { ...decision.provenance, confirmedBy: agent } }),
    ).toEqual(['provenance.confirmedBy: only a person confirms a claim']);
  });

  it.each(['2026-12-17T10:00:00.123Z', '2026-12-17T10:00Z', '2026-12-17T11:00:00+01:00', '2026-12-17'])(
    'refuses the timestamp %s: ISO 8601 in UTC with seconds',
    (recordedAt) => {
      expect(problemsOf('claim', { ...rule, provenance: { ...rule.provenance, recordedAt } })).toEqual([
        'provenance.recordedAt: must be an ISO 8601 time in UTC with seconds, like 2026-12-17T10:00:00Z',
      ]);
    },
  );

  it.each(['src\\pricing.ts#priceOrder', '/src/pricing.ts#priceOrder', 'C:/src/pricing.ts#priceOrder', '../src/pricing.ts#priceOrder'])(
    'refuses the anchor target %s: forward slashes, relative to the repository root',
    (target) => {
      expect(problemsOf('anchor', { ...anchor, target })).toEqual([
        'target: must be relative to the repository root and use forward slashes',
      ]);
    },
  );

  it('takes a whole file without a #, and a signature or a whole piece with the name of something in it', () => {
    const problems = (mode: string, target: string): string[] => problemsOf('anchor', { ...anchor, mode, target });
    expect(problems('file', 'src/pricing.ts')).toEqual([]);
    expect(problems('signature', 'src/pricing.ts#priceOrder')).toEqual([]);
    expect(problems('file', 'src/pricing.ts#priceOrder')).toEqual(['target: a whole file is a path without #']);
    for (const mode of ['body', 'signature']) {
      for (const target of ['src/pricing.ts', 'src/pricing.ts#']) {
        expect(problems(mode, target)).toEqual([`target: must be <path>#<symbol> when its mode is ${mode}`]);
      }
    }
  });

  it('allows slashes in the test name after the # of a test target', () => {
    expect(problemsOf('testRef', { ...testRef, target: 'test/pricing.test.ts#prices 1/2 copies' })).toEqual([]);
  });

  it('refuses a capability path or a change record file with a backslash', () => {
    expect(problemsOf('capability', { ...capability, paths: ['src\\pricing.ts'] })).toEqual([
      'paths[0]: must be relative to the repository root and use forward slashes',
    ]);
    expect(problemsOf('changeRecord', { ...changeRecord, files: ['src\\pricing.ts'] })).toEqual([
      'files[0]: must be relative to the repository root and use forward slashes',
    ]);
  });

  it('lists every known operation when it finds one it does not know', () => {
    expect(problemsOf('changeRecord', { ...changeRecord, delta: [{ op: 'future-answer', claim: rule }] })).toEqual([
      'delta[0].op: must be add, link, confirm, reaffirm, correct, unlink, retire, people, note, reason or no-effect',
    ]);
  });

  it('reads a correction as one human answer and requires the replaced text', () => {
    const operation = { op: 'correct', claim: rule.id, recordedAt: rule.provenance.recordedAt, status: 'confirmed', text: 'Six copies qualify.', why: 'New threshold.', anchors: [] };
    const saved = { ...changeRecord, delta: [{ ...operation, from: 'Five copies\nqualify.' }] };
    expect(problemsOf('changeRecord', saved)).toEqual([]);
    expect(problemsOf('changeRecord', { ...saved, delta: [operation] })[0]).toContain('delta[0].from');
    expect(problemsOf('changeRecord', { ...saved, actor: agent })).toEqual(['actor.type: only a person answers for a claim']);
    expect(problemsOf('changeRecord', { ...saved, origin: 'session' })).toEqual(['origin: must be manual in the record of an answer']);
    expect(problemsOf('changeRecord', { ...saved, delta: [...saved.delta, ...changeRecord.delta] })).toEqual(['delta: must have only the answer']);
  });

  describe('a retirement record', () => {
    const operation = { op: 'retire', claim: rule.id, recordedAt: rule.provenance.recordedAt, status: 'retired', text: rule.text, why: 'The application no longer does this.', anchors: [] };
    const saved = { ...changeRecord, delta: [operation] };

    it('saves only the retired status, without from or lost', () => {
      expect(problemsOf('changeRecord', saved)).toEqual([]);
      for (const change of [{ status: 'confirmed' }, { from: rule.text }, { lost: [changeRecord.id] }]) {
        expect(problemsOf('changeRecord', { ...saved, delta: [{ ...operation, ...change }] })).not.toEqual([]);
      }
    });

    it('refuses an agent as the author', () => {
      expect(problemsOf('changeRecord', { ...saved, actor: agent })).toEqual(['actor.type: only a person answers for a claim']);
    });

    it('refuses an origin other than manual', () => {
      expect(problemsOf('changeRecord', { ...saved, origin: 'session' })).toEqual(['origin: must be manual in the record of an answer']);
    });

    it('refuses a second operation', () => {
      expect(problemsOf('changeRecord', { ...saved, delta: [...saved.delta, ...changeRecord.delta] })).toEqual(['delta: must have only the answer']);
    });
  });

  it('tells apart what is only unknown to this version from what is wrong', () => {
    const unknown = (change: object): boolean | undefined => {
      const read = validateModel('changeRecord', { ...changeRecord, ...change });
      return read.ok ? undefined : read.onlyUnknown === true;
    };
    const link = { op: 'link', claim: rule.id, anchors: [anchor], recordedAt: '2026-12-17T10:00:00Z' };
    expect(unknown({ delta: [link] })).toBeUndefined();
    expect(unknown({ lost: [] })).toBe(true);
    expect(unknown({ delta: [{ ...link, lost: [] }] })).toBe(true);
    expect(unknown({ delta: [{ op: 'future-answer', claim: rule.id }] })).toBe(true);
    expect(unknown({ lost: [], delta: [{ op: 'future-answer' }, { ...link, lost: [] }] })).toBe(true);
    expect(unknown({ lost: [], intent: '' })).toBe(false);
    expect(unknown({ delta: [{ claim: rule.id }] })).toBe(false);
    expect(unknown({ delta: [{ op: 3 }] })).toBe(false);
    expect(unknown({ delta: [{ ...link, claim: 'R1', lost: [] }] })).toBe(false);
  });

  describe('a link operation', () => {
    const link = { op: 'link', claim: rule.id, anchors: [anchor], recordedAt: '2026-12-17T10:00:00Z' };
    const problemsOfLink = (change: object): string[] =>
      problemsOf('changeRecord', { ...changeRecord, delta: [{ ...link, ...change }] });

    it('names the claim, its new anchors and when they were recorded', () => {
      expect(problemsOfLink({})).toEqual([]);
      expect(problemsOfLink({ claim: 'R1' })).toEqual([
        'delta[0].claim: must be clm- and 8 characters of lowercase Crockford base32',
      ]);
      expect(problemsOfLink({ recordedAt: '2026-12-17' })).toEqual([
        'delta[0].recordedAt: must be an ISO 8601 time in UTC with seconds, like 2026-12-17T10:00:00Z',
      ]);
    });

    it('takes no language in an anchor: its path and its value already say it', () => {
      expect(problemsOfLink({ anchors: [{ ...anchor, lang: 'typescript' }] })).toEqual([expect.stringMatching(/^delta\[0\]\.anchors\[0\].*lang/)]);
    });

    it('needs at least one anchor', () => {
      expect(problemsOfLink({ anchors: [] })).toEqual(['delta[0].anchors: must have at least one anchor']);
    });

    it('has anchors, tests or both, and at least one', () => {
      const test = { target: 'test/pricing.test.ts#a', fingerprint: 'v1:a', strength: 'asserts-real', strengthSource: 'person' };
      const { anchors, ...without } = link;
      const problems = (operation: object): string[] => problemsOf('changeRecord', { ...changeRecord, delta: [operation] });
      expect(problems({ ...without, tests: [test] })).toEqual([]);
      expect(problems({ ...without, anchors, tests: [test] })).toEqual([]);
      expect(problems({ ...without, tests: [] })).toEqual(['delta[0].tests: must have at least one test']);
      expect(problems(without)).toEqual(['delta[0]: must have anchors, tests or both']);
    });
  });

  describe('the record of an answer', () => {
    const confirm = { op: 'confirm', claim: rule.id, recordedAt: '2026-12-26T09:30:00Z', status: 'confirmed', text: 'A rule.', anchors: [anchor] };
    const answer = { ...changeRecord, origin: 'manual', actor: human, delta: [confirm] };

    it('is of a person, manual, and has nothing else', () => {
      expect(problemsOf('changeRecord', answer)).toEqual([]);
      expect(problemsOf('changeRecord', { ...answer, actor: agent })).toEqual(['actor.type: only a person answers for a claim']);
      expect(problemsOf('changeRecord', { ...answer, origin: 'session' })).toEqual(['origin: must be manual in the record of an answer']);
      expect(problemsOf('changeRecord', { ...answer, delta: [confirm, confirm] })).toEqual(['delta: must have only the answer']);
    });

    it('leaves the claim confirmed, and names each record by its id', () => {
      expect(problemsOf('changeRecord', { ...answer, delta: [{ ...confirm, status: 'inferred' }] })).toEqual(['delta[0].status: must be confirmed']);
      const wrong = 'must be chg- and 8 characters of lowercase Crockford base32';
      expect(problemsOf('claim', { ...rule, answeredIn: 'Pedro' })).toEqual([`answeredIn: ${wrong}`]);
      expect(problemsOf('testRef', { ...testRef, acceptedIn: 'Pedro' })).toEqual([`acceptedIn: ${wrong}`]);
    });

    describe('that lets go of ties', () => {
      const unlink = { op: 'unlink', claim: rule.id, recordedAt: '2026-12-27T09:30:00Z', status: 'in-doubt', text: 'A rule.', anchors: [], why: 'A slip.', from: { anchors: [anchor] } };
      const problems = (operation: object, change: object = {}): string[] => problemsOf('changeRecord', { ...answer, delta: [{ ...unlink, ...operation }], ...change });

      it('is of a person, manual, and has nothing else', () => {
        expect(problems({})).toEqual([]);
        expect(problems({}, { actor: agent })).toEqual(['actor.type: only a person answers for a claim']);
        expect(problems({}, { origin: 'session' })).toEqual(['origin: must be manual in the record of an answer']);
        expect(problems({}, { delta: [unlink, unlink] })).toEqual(['delta: must have only the answer']);
      });

      it('has a reason and what was let go, and leaves the claim with any status but retired', () => {
        expect(problems({ why: undefined })).toEqual([expect.stringMatching(/^delta\[0\]\.why: /)]);
        expect(problems({ from: {} })).toEqual(['delta[0].from: must have anchors, tests or both']);
        expect(problems({ from: { tests: [testRef] } })).toEqual([]);
        expect(problems({ from: { anchors: [] } })).toEqual(['delta[0].from.anchors: must have at least one anchor']);
        for (const status of ['inferred', 'confirmed']) expect(problems({ status })).toEqual([]);
        expect(problems({ status: 'retired' })).toEqual([expect.stringMatching(/^delta\[0\]\.status: /)]);
      });

      it('names the answer before it, as the one that confirms does', () => {
        expect(problems({ after: 'chg-00000001' })).toEqual([]);
        expect(problems({ after: 'Pedro' })).toEqual(['delta[0].after: must be chg- and 8 characters of lowercase Crockford base32']);
        expect(problemsOf('changeRecord', { ...answer, delta: [{ ...confirm, after: 'chg-00000001' }] })).toEqual([]);
      });
    });
  });

  describe('the record of an answer that reaffirms', () => {
    const reaffirm = { op: 'reaffirm', claim: rule.id, recordedAt: '2026-12-27T09:30:00Z', status: 'confirmed', text: 'A rule.', anchors: [anchor], why: 'It is the same.' };
    const problems = (operation: object, change: object = {}): string[] => problemsOf('changeRecord', { ...changeRecord, origin: 'manual', actor: human, delta: [{ ...reaffirm, ...operation }], ...change });

    it('is of a person, manual, and has nothing else', () => {
      expect(problems({})).toEqual([]);
      expect(problems({}, { actor: agent })).toEqual(['actor.type: only a person answers for a claim']);
      expect(problems({}, { origin: 'session' })).toEqual(['origin: must be manual in the record of an answer']);
      expect(problems({}, { delta: [reaffirm, reaffirm] })).toEqual(['delta: must have only the answer']);
    });

    it('leaves the claim confirmed, has a reason, and names by their id the answer before it and the records that were lost', () => {
      expect(problems({ status: 'in-doubt' })).toEqual(['delta[0].status: must be confirmed']);
      expect(problems({ why: undefined })).toEqual([expect.stringMatching(/^delta\[0\]\.why: /)]);
      expect(problems({ after: 'chg-00000001', lost: ['chg-00000001', 'chg-00000002'] })).toEqual([]);
      expect(problems({ lost: [] })).toEqual(['delta[0].lost: must have at least one, or not be there']);
      expect(problems({ lost: ['Pedro'] })).toEqual(['delta[0].lost[0]: must be chg- and 8 characters of lowercase Crockford base32']);
    });
  });

  describe('the record of the list of who can answer', () => {
    const people = { op: 'people', recordedAt: '2026-12-27T09:30:00Z', list: ['Ada Example', 'Pedro Example'], add: ['Pedro Example'], after: ['chg-00000001'] };
    const record = { ...changeRecord, origin: 'manual', actor: human, intent: 'Add one more to the list.', delta: [people], status: 'applied' };
    const problems = (change: object, operation: object = {}): string[] => problemsOf('changeRecord', { ...record, delta: [{ ...people, ...operation }], ...change });
    const listOf = (...list: unknown[]): string[] => problems({}, { list });

    it('is of a person, manual, applied, and has nothing else', () => {
      expect(problems({})).toEqual([]);
      expect(problems({ actor: agent })).toEqual(['actor.type: only a person changes the list of who can answer']);
      expect(problems({ origin: 'session' })).toEqual(['origin: must be manual in a record of the list of who can answer']);
      expect(problems({ status: 'discarded' })).toEqual(['status: must be applied in a record of the list of who can answer']);
      expect(problems({ delta: [people, people] })).toEqual(['delta: must have only the change of the list']);
    });

    it('has what it adds, takes out, comes after and says to be lost only when there is something, and not yet the one that turns roles on', () => {
      expect(problems({ delta: [{ op: 'people', recordedAt: people.recordedAt, list: ['Pedro Example'] }] })).toEqual([]);
      expect(problems({}, { remove: ['Marta Example'] })).toEqual([]);
      for (const field of ['after', 'add', 'remove', 'lost']) expect(problems({}, { [field]: [] })).toEqual([`delta[0].${field}: must have at least one, or not be there`]);
      expect(problems({}, { after: ['Pedro'] })).toEqual(['delta[0].after[0]: must be chg- and 8 characters of lowercase Crockford base32']);
      expect(problems({}, { lost: ['chg-00000002', 'chg-00000003'] })).toEqual([]);
      expect(problems({}, { lost: ['Pedro'] })).toEqual(['delta[0].lost[0]: must be chg- and 8 characters of lowercase Crockford base32']);
      expect(problems({}, { anonymize: true })).toEqual(['delta[0].anonymize: unknown key']);
    });

    it('has at least one name in the list, in order and none twice, however its letters are written', () => {
      expect(listOf()).toEqual(['delta[0].list: must have at least one name']);
      expect(listOf('Pedro Example', 'Ada Example')).toEqual(['delta[0].list[1]: is not in its place: the names go in the order of the codes of their characters']);
      expect(listOf('Ada', 'Ada')).toEqual(['delta[0].list[1]: is there twice']);
      expect(listOf('Bob', 'Zo\u00EB', 'ana', '\u00C1ngel')).toEqual([]);
      expect(problems({}, { add: ['b', 'a'] })).toEqual(['delta[0].add[1]: is not in its place: the names go in the order of the codes of their characters']);
      // The one with its accent apart comes first by its codes, and is the same name.
      expect(listOf('Zoe\u0308', 'Zo\u00EB')).toEqual([
        'delta[0].list[0]: must be written with its accents joined to their letters (Unicode NFC) and with single spaces',
        'delta[0].list[1]: is there twice',
      ]);
    });

    it.each([['two  spaces'], [' before'], ['after '], ['of another\u00A0kind']])('has single spaces in each name: %j', (name) => {
      expect(listOf(name)).toEqual(['delta[0].list[0]: must be written with its accents joined to their letters (Unicode NFC) and with single spaces']);
    });

    it('has one line in each name, and no e-mail, which it does not repeat', () => {
      expect(listOf('Pedro\nExample')).toEqual(['delta[0].list[0]: has a line break (U+000A) at character 6, and must be one line with no control characters']);
      expect(listOf('')).toEqual(['delta[0].list[0]: must be a name']);
      expect(listOf('pedro@example.com')).toEqual(['delta[0].list[0]: holds an e-mail, and only names are stored']);
      expect(problems({}, { remove: ['Pedro <pedro@example.com>'] })).toEqual(['delta[0].remove[0]: holds an e-mail, and only names are stored']);
      // Not seen, and good: every command shows them marked.
      expect(listOf('Pe\u200Bdro', 'Pe\u202Edro')).toEqual([]);
    });

    it('has no name in its intent, and the sentence of the tool is always good', () => {
      const why = ['intent: must not have a name in it'];
      expect(problems({ intent: 'Add pedro example.' })).toEqual(why);
      expect(problems({ intent: 'For Marta Example.' }, { remove: ['Marta Example'] })).toEqual(why);
      expect(problems({ intent: `By ${human.name}` })).toEqual(why);
      expect(problems({ intent: 'Adapted.' }, { list: ['Ada'], add: ['Ada'] })).toEqual([]);
      expect(problems({ intent: intentOfPeople }, { list: ['Change', 'claims', 'who'], add: ['who'] })).toEqual([]);
    });
  });

  it('lists every problem of a document', () => {
    expect(problemsOf('settings', { contextdoc: 1, project: 3, owner: 'x' })).toEqual([
      'project: Invalid input: expected string, received number',
      'owner: unknown key',
    ]);
  });

  it('refuses a document that is not a mapping', () => {
    expect(problemsOf('settings', ['contextdoc', 1])).toEqual(['Invalid input: expected object, received array']);
  });
});
