import { createHash } from 'node:crypto';
import type { Node, TreeCursor } from 'web-tree-sitter';

// The fingerprint is stored with each claim. Changing what goes into it makes every stored one
// differ, so a change here needs a new version in front: v2.
const VERSION = 'v1';

/**
 * The sha256 of the syntax trees of a symbol: the type of every node and the text of every token,
 * in order. White space and comments are in no token, so they do not count.
 */
export function fingerprintOf(nodes: readonly Node[]): string {
  const hash = createHash('sha256');
  for (const node of nodes) {
    writeTree(node, (text) => hash.update(text, 'utf8'));
  }
  return `${VERSION}:${hash.digest('hex')}`;
}

// Walked with a cursor and not by recursion, so a very deep expression cannot exhaust the stack.
function writeTree(node: Node, write: (text: string) => void): void {
  const cursor = node.walk();
  try {
    for (;;) {
      if (!isComment(cursor)) {
        const type = cursor.nodeType;
        if (cursor.gotoFirstChild()) {
          write(`${JSON.stringify(type)}(`);
          continue;
        }
        const token = type === 'jsx_text' ? shownText(cursor.nodeText) : cursor.nodeText;
        if (type !== 'jsx_text' || token !== '') write(JSON.stringify([type, token]));
      }
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return;
        write(')');
      }
    }
  } finally {
    cursor.delete();
  }
}

function isComment(cursor: TreeCursor): boolean {
  const type = cursor.nodeType;
  if (type === 'comment' || type === 'html_comment') return true;
  // {/* a comment */}, the only way to write one between two tags.
  return type === 'jsx_expression' && cursor.currentNode.namedChildren.every((child) => child.type === 'comment');
}

// The text between two tags as it is shown: a line break and the indentation around it are layout.
function shownText(text: string): string {
  const lines = text.split('\n');
  return lines
    .map((line, index) => {
      const start = index === 0 ? line : line.replace(/^[ \t]+/, '');
      return index === lines.length - 1 ? start : start.replace(/[ \t]+$/, '');
    })
    .filter((line) => line !== '')
    .join(' ');
}
