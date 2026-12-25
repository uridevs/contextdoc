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

// git gives its GIT_* variables to what it runs, in a hook or in git rebase --exec, and with them the
// git of a test would write in the repository of whoever runs the tests, and not in its own folder.
// Taken out here, before any test starts, no test gets them. One that needs one sets it itself.
for (const name of Object.keys(process.env)) {
  if (name.toUpperCase().startsWith('GIT_')) Reflect.deleteProperty(process.env, name);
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
