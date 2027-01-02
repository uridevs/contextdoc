import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// One inline project per workspace package, named after the package. Inline projects inherit
// this file, so every package resolves its workspace dependencies from their sources
// (the @contextdoc/source export condition) and needs no build before its tests run.
function packageProjects(folder: string): { test: { name: string; include: string[] } }[] {
  const root = import.meta.dirname;
  return readdirSync(join(root, folder), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, folder, entry.name, 'package.json')))
    .map((entry) => {
      const directory = `${folder}/${entry.name}`;
      const manifest = JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8')) as { name: string };
      return { test: { name: manifest.name, include: [`${directory}/test/**/*.test.ts`] } };
    });
}

// git gives its GIT_* variables to what it runs, in a hook or in git rebase --exec, and with them the
// git of a test would write in the repository of whoever runs the tests, and not in its own folder.
// Taken out here, before any test starts, no test gets them. One that needs one sets it itself.
// The configuration of each package comes from this file, so it is so from inside a package too.
// So are the variables of the tool.
for (const name of Object.keys(process.env)) {
  if (/^(GIT|CONTEXTDOC)_/i.test(name) || /^(CLAUDE_CODE_CHILD_SESSION|CLAUDECODE|CODEX_CI)$/.test(name)) {
    Reflect.deleteProperty(process.env, name);
  }
}
// Nor do they get the settings of git of this computer: a test that needs a name in git, and does not say so, fails here as in the CI.
process.env['GIT_CONFIG_GLOBAL'] = join(import.meta.dirname, 'no-such-config');
process.env['GIT_CONFIG_NOSYSTEM'] = '1';
// After a commit git goes on in the background, with a lock in .git that goes away when it ends: a test that compares a folder with how
// it was would see it. By the environment, so that it reaches the git of every test and the one that the program runs.
process.env['GIT_CONFIG_COUNT'] = '1';
process.env['GIT_CONFIG_KEY_0'] = 'maintenance.auto';
process.env['GIT_CONFIG_VALUE_0'] = 'false';

const ssr = {
  resolve: {
    conditions: ['@contextdoc/source', 'import', 'default'],
  },
};

// On Windows a test that starts git and the tool many times can take longer than the 5 s that vitest gives by default. Everywhere else
// that limit stays, so that a test that hangs or gets slow is seen there. One that sets its own limit keeps it.
const limit = process.platform === 'win32' ? { testTimeout: 20_000 } : {};

/** For vitest run from the folder of a package, which reads only the configuration that is there. */
export const insidePackage = defineConfig({ ssr, test: { ...limit, include: ['test/**/*.test.ts'] } });

export default defineConfig({
  ssr,
  test: {
    ...limit,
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
