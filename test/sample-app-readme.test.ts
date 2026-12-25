import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'sample-app', 'README.md'), 'utf8');

describe('fixtures/sample-app/README.md', () => {
  it('lists the four known limits of the sample app, and says they are kept on purpose', () => {
    const section = /^## Known limits\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(readme)?.[1] ?? '';
    const limits = section.split(/\r?\n/).filter((line) => line.startsWith('- '));

    expect(limits).toEqual([
      expect.stringMatching(/notice.*no timeout.*no backoff/),
      expect.stringMatching(/release.*mask.*`PaymentFailedError`/),
      expect.stringMatching(/in-flight.*forget.*not tested/),
      expect.stringMatching(/[Ii]dempoten.*`orderId` only/),
    ]);
    expect(section).toMatch(/on purpose/);
  });
});
