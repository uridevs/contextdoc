import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/*',
      'fixtures/*',
      {
        test: {
          name: 'repo',
          include: ['test/**/*.test.ts'],
        },
      },
    ],
  },
});
