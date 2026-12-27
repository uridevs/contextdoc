import { posix, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { expectOwnRepository, fileUrlOf, isSameFolder } from './own-repository.js';

describe('the folder of a test and the one that git answers', () => {
  const folder = 'C:\\Users\\Ada\\AppData\\Local\\Temp\\contextdoc-1\\my $HOME project';

  it.each([
    ['as git writes it', 'C:/Users/Ada/AppData/Local/Temp/contextdoc-1/my $HOME project'],
    ['with the letter of the drive in the other case', 'c:/Users/Ada/AppData/Local/Temp/contextdoc-1/my $HOME project'],
  ])('are the same on Windows %s', (_, answer) => {
    expect(isSameFolder(answer, folder, win32)).toBe(true);
    expect(isSameFolder(folder, answer, win32)).toBe(true);
  });

  it.each([
    ['the one above', 'C:/Users/Ada/AppData/Local/Temp/contextdoc-1'],
    ['one inside', 'C:/Users/Ada/AppData/Local/Temp/contextdoc-1/my $HOME project/src'],
    ['one beside it, whose name starts the same', 'C:/Users/Ada/AppData/Local/Temp/contextdoc-1/my $HOME project 2'],
    ['the same in another drive', 'D:/Users/Ada/AppData/Local/Temp/contextdoc-1/my $HOME project'],
  ])('are not the same on Windows when it is %s', (_, answer) => {
    expect(isSameFolder(answer, folder, win32)).toBe(false);
  });

  it('are the same on the others only when they are written the same', () => {
    expect(isSameFolder('/tmp/contextdoc-1/project', '/tmp/contextdoc-1/project', posix)).toBe(true);
    for (const answer of ['/tmp/contextdoc-1', '/tmp/contextdoc-1/Project', '/tmp\\contextdoc-1\\project']) {
      expect(isSameFolder(answer, '/tmp/contextdoc-1/project', posix)).toBe(false);
    }
  });

  it('stop the test when they are not the same, and say both', () => {
    const [root, above] = [import.meta.dirname, posix.join(import.meta.dirname, '..')];
    expect(() => { expectOwnRepository(root, root); }).not.toThrow();
    expect(() => { expectOwnRepository(above, root); }).toThrow(root);
  });
});

it('a repository is cloned by an address that has only /', () => {
  expect(fileUrlOf('C:\\Users\\Ada\\my $HOME project', win32)).toBe('file://C:/Users/Ada/my $HOME project');
  expect(fileUrlOf('/tmp/my $HOME project', posix)).toBe('file:///tmp/my $HOME project');
});
