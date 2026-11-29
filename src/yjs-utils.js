/**
 * Shared Yjs CRDT text synchronization helpers.
 */

/**
 * Applies a minimal UTF-16 prefix/suffix diff to update a `Y.Text` to `nextContent`.
 *
 * Preserves unchanged regions and remote collaborator cursors. Call inside a
 * `ydoc.transact(...)` block when grouping with other document mutations.
 *
 * @param {import('yjs').Text} ytext
 * @param {string} nextContent
 * @returns {boolean} `true` if `ytext` was modified, `false` if already identical.
 */
export function syncYTextContent(ytext, nextContent) {
  const target = typeof nextContent === 'string' ? nextContent : String(nextContent ?? '');
  const current = ytext.toString();
  if (current === target) return false;

  let start = 0;
  const minLen = Math.min(current.length, target.length);
  while (start < minLen && current.charCodeAt(start) === target.charCodeAt(start)) {
    start++;
  }

  let currentEnd = current.length;
  let nextEnd = target.length;
  while (
    currentEnd > start &&
    nextEnd > start &&
    current.charCodeAt(currentEnd - 1) === target.charCodeAt(nextEnd - 1)
  ) {
    currentEnd--;
    nextEnd--;
  }

  const deleteCount = currentEnd - start;
  if (deleteCount > 0) {
    ytext.delete(start, deleteCount);
  }
  if (nextEnd > start) {
    ytext.insert(start, target.slice(start, nextEnd));
  }
  return true;
}
