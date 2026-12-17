import { describe, it } from 'vitest';
import { createMemoryStore } from '../../src/index.js';
import { storeContract } from '../../src/testing/index.js';

describe('in-memory store', () => {
  for (const { name, run } of storeContract) {
    it(name, async () => {
      await run(createMemoryStore());
    });
  }
});
