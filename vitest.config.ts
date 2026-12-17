import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// One inline project per workspace package, named after the package. Inline projects inherit
// this file, so every package resolves its workspace dependencies from their sources
// (the @contextdoc/source export condition) and needs no build before its tests run.
function packageProjects(folder: string): { test: { name: string; include: string[] } }[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(folder, entry.name, 'package.json')))
    .map((entry) => {
      const directory = `${folder}/${entry.name}`;
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name: string };
      return { test: { name: manifest.name, include: [`${directory}/test/**/*.test.ts`] } };
    });
}

export default defineConfig({
  ssr: {
    resolve: {
      conditions: ['@contextdoc/source', 'import', 'default'],
    },
  },
  test: {
    projects: [
      ...packageProjects('packages'),
      ...packageProjects('fixtures'),
      {
        test: {
          name: 'repo',
          include: ['test/**/*.test.ts'],
        },
      },
    ],
  },
});
