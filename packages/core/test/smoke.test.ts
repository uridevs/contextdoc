import { describe, expect, it } from 'vitest';

describe('@contextdoc/core', () => {
  it('loads its entry module, which has no product logic yet', async () => {
    const core: Record<string, unknown> = await import('../src/index.js');

    expect(Object.keys(core)).toEqual([]);
  });
});
