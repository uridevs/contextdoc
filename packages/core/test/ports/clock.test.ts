import { describe, expect, it } from 'vitest';
import { timestampOf } from '../../src/index.js';

describe('timestampOf', () => {
  it('gives the time in UTC with seconds and no fraction', () => {
    const clock = { now: () => new Date(Date.UTC(2026, 11, 17, 9, 5, 7, 999)) };

    expect(timestampOf(clock)).toBe('2026-12-17T09:05:07Z');
  });
});
